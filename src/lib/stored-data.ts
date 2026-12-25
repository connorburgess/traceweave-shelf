import { generateLocalEd25519Key } from "./crypto";
import {
  STORAGE_KEYS,
  isUsableCard,
  isUsableKey,
  isUsableTrustedKey,
  loadLookbackDays,
  readStoredList,
  writeStorageItem,
  type StoredList,
} from "./storage";
import type { LocalSigningKey, ShelfBackupPayload, ShelfCard } from "./types";

/**
 * The keys, cards and trust settings kept in this browser, and the only code that saves them.
 *
 * Several Shelf tabs can be open, and each one's lists are only what it last read. So no save writes a
 * tab's own lists. Each reads what is stored now, applies its one change and writes that, while a Web
 * Lock keeps every other Shelf tab from saving. See docs/stored-data.md.
 */
export interface ShelfData {
  keys: StoredList<LocalSigningKey>;
  cards: StoredList<ShelfCard>;
  trustedKeys: StoredList<string>;
  lookbackDays: number;
}

const NOTHING = { raw: null, entries: [], items: [], problem: null };
export const NO_SHELF_DATA: ShelfData = { keys: NOTHING, cards: NOTHING, trustedKeys: NOTHING, lookbackDays: 30 };

export const UNREADABLE = "Shelf cannot read some of its stored data, so it cannot save.";
const NO_LOCK = "This browser is too old for Shelf to save safely. Nothing was changed.";
const BUSY = "Another Shelf tab is saving. Nothing was changed. Try again.";
const KEY_GONE = "The key that signed this is no longer in this browser, so nothing was saved. Try again.";
const KEYS_CHANGED = "Your keys changed in another tab. Nothing was changed. Check them and try again.";
export const SHELF_CHANGED = "Your Shelf changed. Choose the backup again to review the new counts.";

/** What is stored now. A list whose text has not changed is the same object as in `previous`. */
export function readShelfData(previous: ShelfData = NO_SHELF_DATA): ShelfData {
  function latest<T>(key: string, usable: (entry: unknown) => entry is T, before: StoredList<T>): StoredList<T> {
    const list = readStoredList(key, usable);
    return list.raw === before.raw && list.problem === before.problem ? before : list;
  }
  const next: ShelfData = {
    keys: latest(STORAGE_KEYS.keys, isUsableKey, previous.keys),
    cards: latest(STORAGE_KEYS.cards, isUsableCard, previous.cards),
    trustedKeys: latest(STORAGE_KEYS.trustedKeys, isUsableTrustedKey, previous.trustedKeys),
    lookbackDays: loadLookbackDays(),
  };
  const same = (Object.keys(next) as Array<keyof ShelfData>).every((name) => next[name] === previous[name]);
  return same ? previous : next;
}

/** Why the stored data as a whole cannot be used, if it cannot. */
export function storedDataProblem({ keys, cards, trustedKeys }: ShelfData): StoredList<unknown>["problem"] {
  return keys.problem ?? cards.problem ?? trustedKeys.problem;
}

/** Entries Shelf cannot use, in lists it can read. They stay stored where they are. */
export function unusableEntryCount({ keys, cards, trustedKeys }: ShelfData): number {
  return [keys, cards, trustedKeys].reduce((sum, list) => sum + list.entries.length - list.items.length, 0);
}

/**
 * Everything Shelf stores, as the exact stored text of each item, for a person to rescue by hand.
 * JSON keeps every character, also the broken ones that a plain text file would replace.
 */
export function storedDataText(): string {
  const stored = Object.values(STORAGE_KEYS).flatMap((key) => {
    try {
      const raw = window.localStorage.getItem(key);
      return raw === null ? [] : [[key, raw]];
    } catch {
      return [];
    }
  });
  return JSON.stringify(Object.fromEntries(stored), null, 2);
}

// ---- Saving ----

const SAVE_LOCK = "tw-shelf-save";
const SAVED_MARK = "tw-shelf-saved-";
const MARK_MS = 5_000;
const WAIT_MS = 4_000;

type Write = [key: string, text: string];

const saveCount = () => Number(window.localStorage.getItem(STORAGE_KEYS.saveCount)) || 0;

/**
 * A browser hands each tab its own copy of localStorage and updates the copies a moment later, so a
 * tab can be given the lock before it sees what the last tab saved. Every save therefore counts up a
 * number in storage, last, and its tab holds a lock named after that number for five seconds. Locks
 * are the same for every tab at once. Until this tab sees the highest number named, it waits.
 */
async function waitForLastSave(): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const { held = [] } = await navigator.locks.query();
    const marks = held.map(({ name = "" }) => (name.startsWith(SAVED_MARK) ? Number(name.slice(SAVED_MARK.length)) : 0));
    if (Math.max(0, ...marks) <= saveCount()) return;
    if (Date.now() > deadline) throw new Error(BUSY);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function markSaved(count: number): Promise<void> {
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(SAVED_MARK + count, () => {
        resolve();
        return new Promise((done) => setTimeout(done, MARK_MS));
      })
      .catch(reject);
  });
}

/**
 * Writes everything or changes nothing. Items that shrink go first, to make room. If one does not fit,
 * the ones already written are put back in the opposite order. Each step back is a state that was
 * stored a moment before, so it fits.
 */
function writeTogether(writes: Write[]): void {
  const steps = writes
    .map(([key, text]) => ({ key, text, before: window.localStorage.getItem(key) }))
    .filter(({ text, before }) => text !== before)
    .sort((a, b) => a.text.length - (a.before?.length ?? 0) - (b.text.length - (b.before?.length ?? 0)));
  // The count goes last: a tab that sees it sees the rest too.
  steps.push({ key: STORAGE_KEYS.saveCount, text: String(saveCount() + 1), before: null });
  const written: typeof steps = [];
  try {
    for (const step of steps) {
      writeStorageItem(step.key, step.text);
      written.push(step);
    }
  } catch (err) {
    for (const { key, before } of written.reverse()) {
      try {
        if (before === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, before);
      } catch {
        // The others are still put back.
      }
    }
    throw err;
  }
}

type Change = Partial<Record<"keys" | "cards" | "trustedKeys", unknown[]>> & { lookbackDays?: number };

/**
 * Runs `change` on what is stored now, with no other Shelf tab saving, and writes what it passes to
 * `save`. If `change` throws, nothing is written.
 */
async function changeShelfData<T>(change: (now: ShelfData, save: (next: Change) => void) => T): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks) throw new Error(NO_LOCK);
  const waiting = new AbortController();
  const timer = setTimeout(() => waiting.abort(), 2 * WAIT_MS);
  try {
    return await navigator.locks.request(SAVE_LOCK, { signal: waiting.signal }, async () => {
      clearTimeout(timer);
      const problem = storedDataProblem(readShelfData());
      if (problem === "blocked") throw new Error("Could not save to browser local storage.");
      await waitForLastSave();
      const now = readShelfData();
      if (storedDataProblem(now)) throw new Error(UNREADABLE);
      const writes: Write[] = [];
      const result = change(now, (next) => {
        for (const name of ["keys", "cards", "trustedKeys"] as const) {
          if (next[name]) writes.push([STORAGE_KEYS[name], JSON.stringify(next[name])]);
        }
        if (next.lookbackDays !== undefined) writes.push([STORAGE_KEYS.lookbackDays, String(next.lookbackDays)]);
      });
      if (writes.length > 0) {
        writeTogether(writes);
        await markSaved(saveCount());
      }
      return result;
    });
  } catch (err) {
    if (waiting.signal.aborted) throw new Error(BUSY);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const activeKeyIn = (now: ShelfData) => now.keys.items.find((key) => key.status === "active");
const holdsKey = (now: ShelfData, keySha256: string) => now.keys.items.some((key) => key.keySha256 === keySha256);

/** The key to sign with. Two tabs that both need a first key end up with the same one. */
export async function ensureActiveLocalKey(): Promise<LocalSigningKey> {
  const existing = await changeShelfData(activeKeyIn);
  if (existing) return existing;
  const fresh = await generateLocalEd25519Key("Primary browser key");
  return changeShelfData((now, save) => {
    const active = activeKeyIn(now);
    // Another tab was first. The fresh key has signed nothing and was never stored.
    if (active) return active;
    save({ keys: [fresh, ...now.keys.entries] });
    return fresh;
  });
}

/** A new active key; the others are kept as retired. Refused if the keys are no longer those `shown`. */
export async function switchToNewKey(shown: ShelfData): Promise<void> {
  const fresh = await generateLocalEd25519Key(`Device key ${shown.keys.items.length + 1}`);
  await changeShelfData((now, save) => {
    if (now.keys.raw !== shown.keys.raw) throw new Error(KEYS_CHANGED);
    const others = now.keys.entries.map((entry) =>
      isUsableKey(entry) && entry.status === "active" ? { ...entry, status: "retired" as const } : entry,
    );
    save({ keys: [fresh, ...others] });
  });
}

/** Adds a card just signed here, unless its key has been removed since. */
export function addCard(card: ShelfCard): Promise<void> {
  return changeShelfData((now, save) => {
    if (!holdsKey(now, card.keySha256)) throw new Error(KEY_GONE);
    save({ cards: [card, ...now.cards.entries] });
  });
}

const isSampleCard = (entry: unknown) => isUsableCard(entry) && Boolean(entry.isSample);

/** Puts these sample cards in place of any there are; an empty list clears them. */
export function replaceSampleCards(samples: ShelfCard[]): Promise<void> {
  return changeShelfData((now, save) => {
    if (!samples.every((card) => holdsKey(now, card.keySha256))) throw new Error(KEY_GONE);
    save({ cards: [...now.cards.entries.filter((entry) => !isSampleCard(entry)), ...samples] });
  });
}

/** A removed card and what Undo needs: its stored place, and whether its key was here. */
export interface RemovedCard {
  card: ShelfCard;
  index: number;
  keyHeld: boolean;
}

/** Removes the card; null if another tab already has. */
export function removeCard(id: string): Promise<RemovedCard | null> {
  return changeShelfData((now, save) => {
    const index = now.cards.entries.findIndex((entry) => isUsableCard(entry) && entry.id === id);
    if (index < 0) return null;
    const card = now.cards.entries[index] as ShelfCard;
    save({ cards: now.cards.entries.filter((_, at) => at !== index) });
    return { card, index, keyHeld: holdsKey(now, card.keySha256) };
  });
}

/**
 * Undo: each card goes back to the place it was removed from. Returns the ones that could not, because
 * their key has been removed since.
 */
export function restoreCards(removed: RemovedCard[]): Promise<RemovedCard[]> {
  return changeShelfData((now, save) => {
    const refused = removed.filter(({ card, keyHeld }) => keyHeld && !holdsKey(now, card.keySha256));
    const next = [...now.cards.entries];
    for (const entry of [...removed].reverse()) {
      if (refused.includes(entry) || next.some((other) => isUsableCard(other) && other.id === entry.card.id)) continue;
      next.splice(Math.min(entry.index, next.length), 0, entry.card);
    }
    if (next.length > now.cards.entries.length) save({ cards: next });
    return refused;
  });
}

/** Replaces everything with the backup. Refused if anything is no longer as `shown` in the review. */
export function importBackup(payload: ShelfBackupPayload, shown: ShelfData): Promise<void> {
  return changeShelfData((now, save) => {
    const unchanged =
      now.keys.raw === shown.keys.raw &&
      now.cards.raw === shown.cards.raw &&
      now.trustedKeys.raw === shown.trustedKeys.raw &&
      now.lookbackDays === shown.lookbackDays;
    if (!unchanged) throw new Error(SHELF_CHANGED);
    save({
      keys: payload.keys,
      cards: payload.cards,
      trustedKeys: payload.trustedKeys,
      lookbackDays: payload.compromiseLookbackDays,
    });
  });
}

export function addTrustedKey(sha256: string): Promise<void> {
  return changeShelfData((now, save) => {
    if (!now.trustedKeys.items.includes(sha256)) save({ trustedKeys: [...now.trustedKeys.entries, sha256] });
  });
}

export function removeTrustedKey(sha256: string): Promise<void> {
  return changeShelfData((now, save) => {
    save({ trustedKeys: now.trustedKeys.entries.filter((entry) => entry !== sha256) });
  });
}

/** One value that nothing else depends on, so it is saved at once, as typed. */
export function setLookbackDays(days: number): void {
  if (storedDataProblem(readShelfData())) throw new Error(UNREADABLE);
  writeStorageItem(STORAGE_KEYS.lookbackDays, String(days));
}
