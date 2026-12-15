import type { ShelfCard } from "./types";

/**
 * Display helpers for Shelf cards. They read the card's stored fields only; nothing here
 * changes a card, its record or its bundle.
 */

const SHORT_DATE: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };

/** A stored ISO time as a date in this browser's time zone and locale, e.g. "16 Dec 2026". */
export function formatLocalDate(iso: string | undefined, locale?: string): string | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return null;
  return new Date(time).toLocaleDateString(locale, SHORT_DATE);
}

/**
 * The person's own "made" claim as a date. Register stores a date picked on its own as
 * midnight UTC ("2026-11-25T00:00:00Z"), so that is shown as the calendar date they picked,
 * not shifted into the local zone; a claim with a time is shown as its local date.
 */
export function formatClaimedDate(stored: string | undefined, locale?: string): string | null {
  if (!stored) return null;
  const time = Date.parse(stored);
  if (Number.isNaN(time)) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}T00:00:00Z$/.test(stored);
  return new Date(time).toLocaleDateString(locale, dateOnly ? { ...SHORT_DATE, timeZone: "UTC" } : SHORT_DATE);
}

export type CardSort = "newest" | "title";

export const CARD_SORTS: Array<{ id: CardSort; label: string }> = [
  { id: "newest", label: "Newest first" },
  { id: "title", label: "Title (A–Z)" },
];

/** A sorted copy. Cards with equal keys (or unreadable dates) keep their stored order. */
export function sortCards(cards: ShelfCard[], sort: CardSort): ShelfCard[] {
  const indexed = cards.map((card, index) => ({ card, index }));
  const registered = (card: ShelfCard) => {
    const t = Date.parse(card.registeredAt);
    return Number.isNaN(t) ? -Infinity : t;
  };
  const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  indexed.sort((a, b) => {
    const diff =
      sort === "newest"
        ? registered(b.card) - registered(a.card)
        : collator.compare(a.card.title.trim() || a.card.subjectName, b.card.title.trim() || b.card.subjectName);
    return diff || a.index - b.index;
  });
  return indexed.map((entry) => entry.card);
}

/**
 * Download name for a card's record: the file name made safe for a file system, then a
 * short form of the reference, e.g. "audit-test-note.txt.tw1-GA59BND8.bundle.json".
 * Only the name changes; the bytes are the same as before.
 */
export function recordDownloadName(card: Pick<ShelfCard, "subjectName" | "twRef">): string {
  const safeName = card.subjectName
    .normalize("NFKC")
    // Path separators, characters Windows refuses, control characters and spaces.
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f\s]+/g, "-")
    .replace(/-{2,}/g, "-")
    // No leading dots (hidden files) or dashes, no trailing dots or dashes.
    .replace(/^[.-]+/, "")
    .replace(/[.-]+$/, "")
    .slice(0, 80)
    .replace(/[.-]+$/, "");
  const safeRef = card.twRef.replace(/[^A-Za-z0-9-]/g, "");
  const shortRef = safeRef.slice(0, 12) || "record";
  return `${safeName ? `${safeName}.` : ""}${shortRef}.bundle.json`;
}

/** The exact text written to a downloaded record file. Unchanged by the naming above. */
export function recordDownloadText(card: Pick<ShelfCard, "bundle">): string {
  return JSON.stringify(card.bundle, null, 2);
}

/** Saves a card's record file through the browser's download, under recordDownloadName. */
export function downloadRecordFile(card: Pick<ShelfCard, "bundle" | "subjectName" | "twRef">): void {
  const blob = new Blob([recordDownloadText(card)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = recordDownloadName(card);
  a.click();
  URL.revokeObjectURL(url);
}

/** A restore from a backup file, kept so the backup prompt can treat those cards as backed up. */
export interface RestoredBackupMarker {
  restoredAt: string;
  backupExportedAt: string;
  cardIds: string[];
}

/**
 * Cards added since a restore, which no backup holds yet. Sample cards are fictional and
 * re-signed on demand, so they are not counted.
 */
export function cardsAddedSinceRestore(cards: ShelfCard[], marker: RestoredBackupMarker): number {
  const restored = new Set(marker.cardIds);
  return cards.filter((card) => !card.isSample && !restored.has(card.id)).length;
}

/**
 * The backup line. A restore counts as backed up for the cards it brought back; once cards
 * are added after it, the line says how many a backup does not hold yet. An export made
 * after the restore replaces both.
 */
export function backupStatusText(
  lastBackupAt: string | null,
  restoredBackup: RestoredBackupMarker | null,
  cards: ShelfCard[],
): string {
  const exportedSinceRestore =
    lastBackupAt && (!restoredBackup || Date.parse(lastBackupAt) >= Date.parse(restoredBackup.restoredAt));
  if (lastBackupAt && exportedSinceRestore) return `Last backup exported: ${lastBackupAt}`;
  if (restoredBackup) {
    const added = cardsAddedSinceRestore(cards, restoredBackup);
    const from = `Restored from a backup exported ${restoredBackup.backupExportedAt}`;
    if (added === 0) return `${from}. No cards added since.`;
    return `${from}. ${added === 1 ? "1 card added since is" : `${added} cards added since are`} not in a backup yet.`;
  }
  return "No backup exported from this browser yet.";
}
