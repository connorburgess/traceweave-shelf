# Page loading and network use

Shelf fetches everything it can need once, when the page opens. After that it makes no network request of its own until the page is closed or reloaded. Code: `src/lib/page-load.ts`, `scripts/worker-source.ts`, `next.config.ts`.

## What "loaded" means

The line under the header shows one of four states (`data-page-load`):

- **loading**: from opening the page. After the page's own `load` event, or ten seconds if that has not come, Shelf fetches the engine (`/wasm/tw_wasm.wasm`), compiles it, and waits for the fonts and the four card pictures.
- **ready**: the engine is compiled and held by the page, the pictures are held, and every font has loaded, failed or run out of time. A browser does not ask again for a font it has asked for.
- **failed**: the engine did not load. **Try again** loads only what is missing. Starting a job also tries again.
- **pictures-missing**: only a card picture did not load. Every action works. **Try again** asks for it once more.

## Time limit

A connection can stall without ever failing. So each file (the engine, each picture, each font) has 120 seconds for its answer and content together, and then counts as not loaded. A waiting job ends with the reason, and **Try again** makes a new request.

The limit is that long so that it does not cut off slow connections. The engine is about 334 kB as Vercel compresses it, which arrives within 120 seconds at about 22 kbit/s. If the four pictures (about 300 kB) arrive at the same time and take half the connection, that is about 45 kbit/s. Pictures that have arrived are kept, so a second try has less to load.

Nobody has to wait for the limit: cancelling a job that is waiting for the engine and starting again replaces a request that has stalled. Shelf does that once nothing has arrived for three seconds, and allows twice as long for each new request. A request that is still getting data goes on, so editing in How matching works does not restart the download.

## Before the stored keys and cards are read

The page can take a click a moment before it has read the keys, cards and settings kept in the browser. Until then its own lists are empty. So everything that uses them waits (`storedDataRead` in `src/components/ShelfApp.tsx`): the sample cards button is disabled, Register and Verify say that Shelf is reading, and Keys & Backup opens once the keys are there. How saving itself protects stored data is in [stored-data.md](stored-data.md).

## Jobs

- Each job still gets its own worker and its own engine instance. Only the compiled engine is shared; it holds no input. Cancel, leaving the tab and unmounting terminate the worker, which frees the instance and its memory.
- A job started while the engine is loading waits and says so, then says that the engine has loaded. That notice does not travel as a worker message (`onwaiting` in `src/lib/core-job.ts`), so no tab can take it for a result. If the job is cancelled while waiting, no worker starts. If loading fails, the job ends with that reason.
- The checks on the engine are the ones each job made before: a successful response, a file that compiles, and no imports. The import check runs at load and again in each worker. The page has never compared the engine with a pinned digest; the repository tests do.
- Register and the sample cards use one engine instance in the page itself, created on first use, as before.

## What is part of the page instead of a request

- **Worker code.** Next gives each worker a file that is fetched for every job. `next.config.ts` instead joins the workers, the modules they import and the engine loader into one text inside the page, and the page starts workers from it (a `blob:` address). A module that cannot be joined stops the build (`tests/worker-source/check.mjs`). The site sends no content security policy today; one that limits workers would need `worker-src blob:`, or every job would fail. `next dev` needs a restart after a worker or a module it uses changes.
- **The Go comparison configuration**, for automatic use and for its download links.
- **The example files** of How matching works, and the list of them it offers for download.
- **The tab icons.** Chrome fetches them again when the address changes, which every Shelf tab does.
- **Fonts: Latin files only.** The other alphabets used to be fetched when such a letter first appeared, so what a person typed caused a request. Those letters now use the device's own fonts.

## What still uses the network

Only what a person chooses: links to other sites, opening or reloading Shelf, and adding it to a phone's home screen (the phone fetches the large icon). Registration has no network option. There is no service worker and no offline cache: reloading needs a connection, and a new version arrives on the next load.

## Test

`node tests/no-network/browser.mjs` loads the built page, cuts the network once the page says it is ready, and completes each flow, checking downloads byte for byte. It counts what reaches the server and every request Chrome reports for the page and its workers, including ones a cache could answer. It also opens every tab directly while the engine is on its way and starts, cancels and restarts each flow, and covers files that fail, stall or are not the engine. `NETWORK_LIST=1` prints the requests per action instead. Chrome only; it is not a WEB.6 measurement.
