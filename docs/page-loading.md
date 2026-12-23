# Page loading and network use

Shelf fetches everything it can need once, when the page opens. After that it makes no network request of its own until the page is closed or reloaded. Code: `src/lib/page-load.ts`, `scripts/worker-source.ts`, `next.config.ts`.

## What "loaded" means

The line under the header shows one of three states (`data-page-load`):

- **loading**: from opening the page. After the page's own `load` event, Shelf fetches the engine (`/wasm/tw_wasm.wasm`), compiles it, and waits for the fonts and the four card pictures.
- **ready**: the engine is compiled and held by the page, the pictures are held, and every font has loaded or failed. A browser does not ask again for a font that failed.
- **failed**: the engine or a picture did not load. **Try again** loads only what is missing. Starting a job also tries again.

A connection that stalls without failing stays in "loading"; reload the page.

## Jobs

- Each job still gets its own worker and its own engine instance. Only the compiled engine is shared; it holds no input. Cancel, leaving the tab and unmounting terminate the worker, which frees the instance and its memory.
- A job started while the engine is loading waits and says so. If it is cancelled while waiting, no worker starts. If loading fails, the job ends with that reason.
- The checks on the engine are the ones each job made before: a successful response, a file that compiles, and no imports. The import check runs at load and again in each worker. The page has never compared the engine with a pinned digest; the repository tests do.
- Register and the sample cards use one engine instance in the page itself, created on first use, as before.

## What is part of the page instead of a request

- **Worker code.** Next gives each worker a file that is fetched for every job. `next.config.ts` instead joins the workers, the modules they import and the engine loader into one text inside the page, and the page starts workers from it (a `blob:` address). `next dev` needs a restart after a worker or a module it uses changes.
- **The Go comparison configuration**, for automatic use and for its download links.
- **The example files** of How matching works.
- **The tab icons.** Chrome fetches them again when the address changes, which every Shelf tab does.
- **Fonts: Latin files only.** The other alphabets used to be fetched when such a letter first appeared, so what a person typed caused a request. Those letters now use the device's own fonts.

## What still uses the network

Only what a person chooses: links to other sites, the example file list on How matching works, opening or reloading Shelf, and adding it to a phone's home screen (the phone fetches the large icon). Registration has no network option. There is no service worker and no offline cache: reloading needs a connection, and a new version arrives on the next load.

## Test

`node tests/no-network/browser.mjs` loads the built page, cuts the network once the page says it is ready, and completes each flow, checking downloads byte for byte. It counts what reaches the server and every request Chrome reports for the page and its workers, including ones a cache could answer. It also covers waiting, cancelling and failing while the engine loads. `NETWORK_LIST=1` prints the requests per action instead. Chrome only; it is not a WEB.6 measurement.
