# Stored keys and cards

Shelf keeps signing keys, cards, trusted keys and settings in this browser's local storage. A lost key without a backup cannot be recovered. Code: `src/lib/stored-data.ts`, the only code that saves keys, cards or trusted keys. The formats have not changed.

## Saving

Several Shelf tabs can be open, and what a tab shows is only what it last read. So a tab never saves its own lists. Each save:

1. takes a Web Lock (`tw-shelf-save`), so that no other Shelf tab saves meanwhile;
2. waits until this tab can see the last save (below);
3. reads what is stored, applies its one change and writes the result;
4. puts everything back if any part does not fit.

**Seeing the last save.** Browsers update each tab's copy of local storage a moment after a save, and the lock can be handed over sooner. In Chrome, with 200 kB stored, two tabs that only took the lock lost 99 of 200 saves. So each save counts up `tw_shelf_save_count_v1`, writing it last, and its tab holds a lock named after that number for five seconds. The next tab waits until it sees the highest number named. If that takes more than four seconds it saves nothing and says so.

**Putting things back.** Items that shrink are written first. After a failure the written items are restored in the opposite order, so each step back is a state that was stored a moment before, and fits.

**No Web Locks.** Nothing is saved and the page says why. Every browser that can create a Shelf key has Web Locks, so this affects only browsers that could already not register.

## When two tabs meet

- **Both need a first key:** the second uses the key the first stored.
- **Both switch keys:** the second is refused and shown the new list.
- **One signs while the other removes that key** (by importing a backup): the card is not saved, and the page says why. Undo does not bring back such a card either.
- **One imports while the other saves:** the import is refused if anything changed since its review.
- **Both remove the same card:** the second changes nothing.

A tab shows what others saved when they save, when it is looked at again, and when Back restores it.

A tab still running a version from before this change does not take the lock, and can overwrite newer data until it is reloaded.

## Data that cannot be read

- **A list that cannot be read** (cut short, not a list, or the browser refuses): the page says so, shows no empty Shelf and saves no keys, cards or settings. **Download stored data** gives a JSON file with the exact stored text of each item. It can include private keys.
- **Single bad entries** (such as `null` in the card list): the other entries work as usual. Bad entries stay stored in their place, and the page counts them and offers the same download. Backups leave them out. Importing a backup removes them, and the review says so.

## Test

`node tests/stored-data/browser.mjs` runs each case in headless Chrome, with two real tabs where a case needs two, and compares the stored text byte for byte. `STORED_DATA_EVIDENCE_DIR=<folder>` saves a screenshot of each message. Other browsers are not checked.
