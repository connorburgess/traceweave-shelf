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
const BUSY = "Shelf could not save just now. Nothing was changed. Try again in a few seconds.";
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

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** After 999,999,999 the count goes on from 0. */
const COUNTS = 1_000_000_000;

/** How often Shelf has saved. Anything but a whole number in range is damage, and counts as 0. */
function saveCount(): number {
  const text = window.localStorage.getItem(STORAGE_KEYS.saveCount) ?? "";
  return /^\d{1,9}$/.test(text) ? Number(text) : 0;
}

const nextCount = () => String((saveCount() + 1) % COUNTS);

/** Whether `mark` names a later save than `seen`: less than half the way round from it. */
function isLater(mark: number, seen: number): boolean {
  const gap = (mark - seen + COUNTS) % COUNTS;
  return gap > 0 && gap < COUNTS / 2;
}

/**
 * A browser hands each tab its own copy of localStorage and updates the copies a moment later, so a
 * tab can be given the lock before it sees what the last tab saved. Every save therefore counts up a
 * number in storage, last, and its tab holds a lock named after that number for five seconds. Locks
 * are the same for every tab at once. While one names a later save than this tab sees, it waits.
 */
async function waitForLastSave(): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const { held = [] } = await navigator.locks.query();
    const marks = held.flatMap(({ name = "" }) => (name.startsWith(SAVED_MARK) ? [Number(name.slice(SAVED_MARK.length))] : []));
    if (!marks.some((mark) => isLater(mark, saveCount()))) return;
    if (Date.now() > deadline) throw new Error(BUSY);
    await pause(5);
  }
}

/**
 * Holds the mark for this tab's save. It ends early if this tab itself no longer sees its save: then
 * the stored data was cleared or replaced after it, and there is nothing left to wait for.
 */
function markSaved(): Promise<void> {
  const count = saveCount();
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(SAVED_MARK + count, async () => {
        resolve();
        const end = Date.now() + MARK_MS;
        while (Date.now() < end && !isLater(count, saveCount())) await pause(100);
      })
      .catch(reject);
  });
}

/**
 * Writes the items in this order. If one fails, those already written are put back in the opposite
 * order. Each step back is a state that was stored a moment before, so it fits.
 */
function writeInOrder(writes: Write[]): { error?: unknown; putBack: boolean } {
  const written: Array<{ key: string; before: string | null }> = [];
  try {
    for (const [key, text] of writes) {
      const before = window.localStorage.getItem(key);
      if (before === text) continue;
      writeStorageItem(key, text);
      written.push({ key, before });
    }
    return { putBack: false };
  } catch (error) {
    for (const { key, before } of written.reverse()) {
      try {
        if (before === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, before);
      } catch {
        // The others are still put back.
      }
    }
    return { error, putBack: written.length > 0 };
  }
}

/**
 * The orders to try. The tab can die between two writes, so when keys and cards both change, the old
 * and new keys are first stored together, and the old ones go last: no card is ever without its key.
 * If there is no room for that, items that shrink go first, to make room for those that grow. The keys
 * still go after the cards, unless only dropping keys makes room for the cards.
 */
function writeOrders(writes: Write[]): Write[][] {
  const { keys, cards } = STORAGE_KEYS;
  const rank = ([key, text]: Write) => {
    const grows = text.length > (window.localStorage.getItem(key)?.length ?? 0);
    return (grows ? 2 : 0) + (key === keys ? 1 : 0);
  };
  const makingRoom = [...writes].sort((a, b) => rank(a) - rank(b));
  const newKeys = writes.find(([key]) => key === keys);
  if (!newKeys || !writes.some(([key]) => key === cards)) return [makingRoom];
  const incoming = (JSON.parse(newKeys[1]) as unknown[]).map((entry) => JSON.stringify(entry));
  const leaving = readStoredList(keys, isUsableKey).entries.map((entry) => JSON.stringify(entry));
  const together = `[${[...incoming, ...leaving.filter((entry) => !incoming.includes(entry))].join(",")}]`;
  return [[[keys, together], ...writes.filter((write) => write !== newKeys), newKeys], makingRoom];
}

/** Writes everything or changes nothing. Either way, no other tab saves on top of a half-written state. */
async function writeTogether(writes: Write[]): Promise<void> {
  let failure: unknown;
  let putBack = false;
  for (const order of writeOrders(writes)) {
    // The count goes last: a tab that sees it sees the rest too.
    const tried = writeInOrder([...order, [STORAGE_KEYS.saveCount, nextCount()]]);
    if (!tried.error) return markSaved();
    failure = tried.error;
    putBack ||= tried.putBack;
  }
  if (putBack) {
    // Another tab may still see the half-written state, so putting it back counts as a save.
    // With no room to count, the save lock is held for as long as the mark would be.
    if (writeInOrder([[STORAGE_KEYS.saveCount, nextCount()]]).error) await pause(MARK_MS);
    else await markSaved();
  }
  throw failure;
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
      if (writes.length > 0) await writeTogether(writes);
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
