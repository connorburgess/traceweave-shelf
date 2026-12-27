# Stored keys and cards

Shelf keeps signing keys, cards, trusted keys and settings in this browser's local storage. A lost key without a backup cannot be recovered. Code: `src/lib/stored-data.ts`, the only code that saves keys, cards or trusted keys. The formats have not changed.

## Saving

Several Shelf tabs can be open, and what a tab shows is only what it last read. So a tab never saves its own lists. Each save:

1. takes a Web Lock (`tw-shelf-save`), so that no other Shelf tab saves meanwhile;
2. waits until this tab can see the last save (below);
3. reads what is stored, applies its one change and writes the result;
4. puts everything back if any part does not fit.

**Seeing the last save.** Browsers update each tab's copy of local storage a moment after a save, and the lock can be handed over sooner. In Chrome, with 200 kB stored, two tabs that only took the lock lost 99 of 200 saves. So each save counts up `tw_shelf_save_count_v1`, writing it last, and its tab holds a lock named after that number for five seconds. The next tab waits until it no longer sees a lock for a later save than its own count. If that takes more than four seconds it saves nothing and says so.

- **A damaged count** (anything but a whole number from 0 to 999,999,999) counts as 0, and after the highest number comes 0 again. So the count can neither block saving nor stop protecting it.
- **Cleared data.** When the person clears the site's data, a tab that still marks a save sees that its save is gone and lets go of the mark, within a tenth of a second (about a second in a hidden tab). The next save then works.

**Putting things back.** If a write does not fit, the items already written are restored in the opposite order, so each step back is a state that was stored a moment before, and fits. Another tab may still see the half-written state, so this counts as a save too. If there is no room for the count, the save lock is held for five seconds instead.

**A tab that dies halfway.** An import first stores the old and new keys together, then the cards and settings, and drops the old keys last. So a tab that dies at any point leaves every card with its key. On nearly full storage there may be no room for both sets of keys. Then the cards are still written before the old keys go, except when only dropping the old keys makes room for the cards. What remains in that case: a tab that dies between those two writes leaves cards without their keys, or new cards before their new keys. Only data the person agreed to replace is affected, and importing the file again repairs it. After a tab dies during an import, the old private keys can also stay stored next to the new ones until the import is repeated. A power cut or a crash of the whole browser during a save has not been tested.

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

- **A list that cannot be read** (cut short, not a list, or the browser refuses): the page says so, shows no empty Shelf and saves no keys, cards or settings. **Download stored data** gives a JSON file with the exact stored text of each item. It can include private keys, and it is not a backup. The way out is to download it and then clear the site's data, which the page explains.
- **Single bad entries** (such as `null` in the card list): the other entries work as usual. Bad entries stay stored in their place, and the page counts them and offers the same download. Backups leave them out, and a backup that leaves out a key does not count as one, so the reminder to back up stays. Importing a backup removes them, and the review says so.

## Test

`node tests/stored-data/browser.mjs` runs each case in headless Chrome, with two real tabs where a case needs two, and compares the stored text byte for byte. `STORED_DATA_EVIDENCE_DIR=<folder>` saves a screenshot of each message. Other browsers are not checked.
