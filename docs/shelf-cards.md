# Shelf cards: finding, telling apart, removing

How a card on the Shelf reads and what its actions do. Everything here is display: no record,
bundle, signature, key or limit wording changes.

## What a card shows

- **Status, two lines.** The first line leads with the positive fact: "Signed with your key ·
  registered 16 Dec 2026" when a key held in this browser signed it, otherwise "Signed by key
  <key id> · registered …". The second line keeps the limits word for word and always visible:
  "time not proved · not checked here", or the claimed-time wording when the card has time
  evidence. The registered date is the card's stored `registeredAt`, in this browser's zone.
- **"You said: made <date>"** when the person entered a creation date at Register
  (`claimedCreatedAt`). It is labelled as their claim. A date picked without a time is stored as
  midnight UTC, so it is shown as that calendar date, never shifted a day by the local zone.
- **Sort:** newest first (by `registeredAt`, the default) or by title. Sorting never rewrites
  storage; equal keys keep the stored order.

## Actions

- **Download record** (primary), then **Copy reference** and **Verify**. **More** opens a menu
  with **Copy web badge (HTML)**, **Details** and **Remove from Shelf**. The menu follows the
  WAI-ARIA menu button pattern: Enter, Space or Down opens it on the first item, Up on the last;
  Up, Down, Home and End move; Escape closes it and returns focus to **More**; Tab or a click
  outside closes it.
- **Download name** is the card's file name made safe for a file system, then the first twelve
  characters of the reference: `audit-test-note.txt.tw1-GA59BND8.bundle.json`. The bytes are
  unchanged: the stored bundle as two-space JSON, exactly as before.
- **Details** opens in the grid row directly under its card (the grid uses `row dense`, so the
  card beside it stays in place) and follows the card in reading order. It shows a facts table:
  file name, full SHA-256, reference, registered time (local, and the stored value), the
  "made" claim if any, declared AI use if any, and the signing key id. Escape or Close returns
  focus to the control that opened it.
- **Remove** takes the card off at once and shows "Removed "<title>" from this Shelf" with
  **Undo** and **Download record** for 10 seconds (held while the pointer or focus is on it).
  Focus moves to Undo. Undo puts each removed card back, unchanged, at its stored position.
  If the Shelf tab is closed or left before Undo, the removal stands.

## First visit and backups

- The specimen tiles on the empty Shelf are illustrations (no frame or button look). Register
  asks for the kind of work; the tiles do not pre-select it.
- Step 2, "Back up your key", is greyed out until this browser holds a key.
- Keys & Backup shows key creation and backup times in your local time zone. Hover over a
  time to see the UTC timestamp. The backup filename uses the local date of export.
  Shelf leaves unrecognized timestamps as supplied. The backup retains its original timestamps.
- Choosing a backup file opens a review that compares the current data with the backup.
  **Replace Shelf data** removes cards and signing keys missing from the backup.
- After a restore from a backup file, Keys & Backup says "Restored from a backup exported
  <time>. No cards added since." instead of "No backup exported from this browser yet." Once a
  non-sample card is added that the restored backup did not hold, it says how many are not in
  a backup yet. Exporting a backup afterwards replaces both. The restore is remembered in
  `tw_shelf_restored_backup_v1` (time, the backup's export time and the restored card ids).

## Tests

- `node tests/shelf-cards/check.mjs` (CI: checks): download name and bytes, local and claimed
  dates behind UTC, backup dates on both sides of UTC, sort order, backup wording after
  a restore, card status lines and action order, and the first-run backup step. Renders with
  `react-dom/server`.
- `node tests/shelf-cards/browser.mjs` (CI: browser): the same flows in headless Chrome on the
  static export, with made-up titles and dates: menu keyboard, Details placement and facts,
  downloaded file name and bytes, Remove with Undo (single and double, exact restore, lapse
  after 10 s), restore wording across a reload, and a 375 px phone width.
