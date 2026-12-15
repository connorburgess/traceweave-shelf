/**
 * "When you made it": the registrant's own claim, never checked and never filled in
 * automatically.
 *
 * The picker gives a calendar date (YYYY-MM-DD) and an optional time (HH:MM, or HH:MM:SS),
 * both as the person sees them on their own device. The stored value is exactly what the
 * earlier free-text field stored for the same text: `new Date(text).toISOString()` without
 * milliseconds. JavaScript reads a date on its own as the start of that day in UTC, and a
 * date with a time as local time, so:
 *
 * - date only: "2026-11-25" is stored as "2026-11-25T00:00:00Z";
 * - date and time: "2026-11-25" + "09:30" is that local time converted to UTC,
 *   for example "2026-11-25T17:30:00Z" on a device eight hours behind UTC.
 */

export type ClaimedDateField = "date" | "time";
export type ClaimedDateResult =
  | { ok: true; value: string | undefined }
  | { ok: false; field: ClaimedDateField; message: string };

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/;
// Four-digit years only, as the record has always held: no expanded "+012345" years.
const STORED_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export const CLAIMED_DATE_MESSAGES = {
  incompleteDate: "Finish the date, or clear it. The date is optional.",
  invalidDate: "This is not a real calendar date. Pick another, or clear it.",
  incompleteTime: "Finish the time, or clear it. The time is optional.",
  timeWithoutDate: "Pick a date as well, or clear the time.",
} as const;

/** The value signed into the record for a picked date and optional time. */
export function claimedCreatedAtFromPicker(date: string, time = ""): ClaimedDateResult {
  if (!date) {
    return time
      ? { ok: false, field: "date", message: CLAIMED_DATE_MESSAGES.timeWithoutDate }
      : { ok: true, value: undefined };
  }
  if (!DATE_PATTERN.test(date)) {
    return { ok: false, field: "date", message: CLAIMED_DATE_MESSAGES.invalidDate };
  }
  if (time && !TIME_PATTERN.test(time)) {
    return { ok: false, field: "time", message: CLAIMED_DATE_MESSAGES.incompleteTime };
  }
  // Date-only text is read as UTC; date-and-time text as local time (see above).
  const parsed = new Date(time ? `${date}T${time}` : date);
  if (Number.isNaN(parsed.getTime())) {
    return { ok: false, field: "date", message: CLAIMED_DATE_MESSAGES.invalidDate };
  }
  const stored = parsed.toISOString().replace(/\.\d{3}Z$/, "Z");
  // A date alone must come back unchanged ("2026-02-30" would otherwise roll into March).
  if (!STORED_PATTERN.test(stored) || (!time && stored.slice(0, 10) !== date)) {
    return { ok: false, field: "date", message: CLAIMED_DATE_MESSAGES.invalidDate };
  }
  return { ok: true, value: stored };
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** A stored claim in words, for example "25 November 2026, 00:00 UTC". */
export function describeStoredClaim(stored: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(stored);
  if (!m) return stored;
  const seconds = m[6] === "00" ? "" : `:${m[6]}`;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${Number(m[1])}, ${m[4]}:${m[5]}${seconds} UTC`;
}
