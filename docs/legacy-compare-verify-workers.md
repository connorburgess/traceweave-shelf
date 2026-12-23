# Pasted Compare and Verify on the job lease

The pasted-text Compare tab and the Verify registration tab run the engine in a worker under the same app-owned job lease as Fingerprint, Catalogue comparison and Replay report (`src/lib/core-job.ts`, `src/lib/use-core-job.ts`):

- one job at a time: Start is disabled while a job runs, and the lease refuses a second start;
- a Cancel control (`Cancel comparison`, `Cancel verification`) terminates the worker;
- results and errors from a cancelled or replaced job are ignored;
- changing tab, unmounting the tab, or changing the Compare profile cancels the job. In Verify, a preloaded Shelf card starts its check through the lease, and a policy change cancels a running check before rechecking the card.

Keyboard focus is not lost when a control is disabled or removed. A status line under the buttons says that the job is running, finished, cancelled or gave no result, and takes focus from Start, Cancel, the Shelf list in Verify, or an earlier Compare result that a failed run removes. Answering the sample question returns to **Try a sample**; **Clear original file** goes to that file's picker; **Dismiss error** goes to the picker the error is about, or to **Verify record**. Focus moves only from the control that is going away.

Workers: `src/workers/text-compare.worker.ts` and `src/workers/verify.worker.ts`. Both call `compareTexts` and `verifyBundle` in `src/lib/wasm.ts`, the same engine calls the main-thread path made. How a worker starts and gets the engine: [page loading](page-loading.md). Size limits and filename checks run in the tab before a job starts, unchanged.

Register still uses the main-thread path (`runOfflineVerify` in `src/lib/page-load.ts`). Its Stop and receipt design is a separate decision.

## Tests

`npm run test:legacy-workers`:

- byte identity: for every frozen profile's sample pair (both directions, self-compare, default names, an oversized input and an unknown profile) and for the public registration fixture across trust, original-file, mismatch, empty-file, simulated and malformed cases, the worker's message serialises identically to the pre-worker `src/lib/wasm.ts` (`BASELINE_REVISION`, default `e3315ff`) on the pinned WASM, errors included;
- component lifecycle with mocked React and Worker: Start acquires the lease, a second Start starts nothing, Cancel terminates the worker and late results are ignored, a tab change (`lease.stopRunning()`, which also shows why the job stopped and keeps finished results) and unmount cancel, a profile change cancels, and limit refusals start no worker.

`node tests/text-verify-focus/browser.mjs` needs only Chrome and a build. It checks focus in both tabs and in Register, that Cancel shows only while a job runs, 320 px width and an axe scan, and that links in running text are underlined in light and dark themes on every tab and in Keys & Backup. Made-up text and the public test key only.

The `test:legacy-workers` checks are code tests, not browser or WEB.6 measurements.
