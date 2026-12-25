# Fingerprint flow (experimental implementation)

The Fingerprint tab accepts selected or dropped source files, with an explicit Go, Rust, TypeScript, Python or plain-text profile from the existing Shelf profile registry. Supported filename extensions are respectively `.go`, `.rs`, `.ts`, `.py`, `.txt`; no inference, transcoding, newline normalization or profile promotion occurs. Names are used unchanged as catalogue IDs and must match `^[a-z0-9][a-z0-9._-]{0,63}$`: 1–64 lowercase ASCII letters, digits, dots, underscores or hyphens, beginning with a letter or digit. Invalid names (including uppercase, spaces, non-ASCII and 65-character names) and duplicates are refused before readiness or worker creation. A refused choice changes nothing: files selected earlier stay selected, with their finished catalogue and downloads, and the refusal says which. Shelf lists the names it refused and suggests valid ones. Files that are too large, repeat a name or have the wrong extension are named together, by reason (the first five, then how many more). Rename those files yourself and select them again; no lowercasing, truncation or lossy mapping occurs. Files of different profiles require separate jobs.

Selection and worker admission enforce 1,048,576 bytes/source, 32 files and 8,388,608 combined bytes (sources + UTF-8 IDs + exact config + numeric source-frame overhead 4+8n). Config comes from the existing `getExtractionConfigJson`, including its 1 MiB extraction cap. An aggregate of 8 MiB source bytes plus mandatory config/IDs is refused. Read slices are at most 262,144 bytes; the core API still needs complete input buffers. Catalogue output over 4,194,304 bytes is refused after construction; this is not a preallocation/memory guarantee. These are implementation limits, **not frozen WEB.6 budgets**.

The worker starts the unchanged pinned WASM, which the page already holds ([page loading](page-loading.md)), through the observer-capable JS loader, reads raw files, calls `buildCatalogueFromSources`, validates the returned catalogue, and returns those exact bytes for an explicit download. It never serializes the catalogue again. The separate configuration download preserves the exact hashed bytes, including final newline. Downloads are named after the files fingerprinted in that run: `<first file>.<profile>.catalogue.json` and `.config.json` for one file (for example `note-a.txt.text-plain.catalogue.json`), and `<first file>-and-<n>-more.<profile>…` for several. Only the name changes; the bytes are the same. SHA-256 labels are computation digests, not signature or timestamp verification. Error and insufficient-token entries remain in the catalogue and are shown without relabelling them as successful fingerprints. User downloads disclose IDs, digests and fingerprints.

Start is explicit. Cancel, leaving the tab while a job runs, and unmount invalidate ownership and terminate this disposable worker (a finished catalogue stays downloadable when you leave and return); stale success/error/finally callbacks cannot publish or release a newer job. An app-owned F/C/V lease prevents a second concurrent core job and invalidates prior downloads on a new accepted selection, a profile change or a new start. This flow adds no storage, telemetry, upload, service worker or signing. Existing registration keys/cards/trust/storage handlers are unchanged. Assets must load before local processing; no offline reload, cache, complete Shelf privacy or network-denial proof is claimed.

The form uses labelled native file/select controls, native buttons, existing visible-focus CSS, polite phase/terminal status and alert errors. The drop area supplements the native chooser. Status is a coarse phase, never a percentage or engine progress claim. This is not a complete accessibility audit, device/performance budget run or WEB.3/WEB.6 closure. The separate [Catalogue comparison](catalogue-compare-flow.md) and [Replay report](report-replay-flow.md) flows are implemented and independently reviewed within their documented bounds.

See [Batch A admission/lifecycle/observation limits](web6-batch-a.md) for current behavior, asset identities and unperformed measurement checks.

## Fixed implementation correctness checks

With existing dependencies and a provisioned stamped Rust CLI:

```sh
TRACEWEAVE_PRIVATE_DIR="$(mktemp -d)" \
TRACEWEAVE_CLI=/absolute/path/to/stamped/traceweave npm run test:fingerprint
npm run lint
npm run typecheck
NEXT_TELEMETRY_DISABLED=1 npm run build
```

No command installs dependencies or acquires corpora. `tests/fingerprint/check.mjs` generates only nine declared synthetic catalogue cases in temporary storage, uses raw pinned WASM bytes under Node, compares full catalogue bytes to the stamped CLI, repeats each case, and checks input refusals/chunked reads. `expected.json` retains original exact input/config/output identities and CLI/asset identities. The fixed case set covers all five exposed profiles, nonsorted two-file IDs, CRLF plain text, empty input, invalid UTF-8, invalid Go lexing and a grammar-valid exact-1-MiB Go comment envelope. L+1 refusal is tested before any read. This set is ordinary implementation regression evidence; it is not the WEB.6 candidate ledger, baseline or frozen acceptance manifest. Native browser file chooser, physical-device keyboard/AT, active-phase cancellation timing, layout, memory/long-task and comprehensive offline/network observations require separate evidence.

Optional local browser correctness smoke (after build) uses an already installed Chrome executable, a disposable profile and a loopback-only static server; it never uses the shared browser:

```sh
TRACEWEAVE_CLI=/absolute/path/to/stamped/traceweave \
CHROME_BIN=/absolute/path/to/installed/chrome \
FINGERPRINT_EVIDENCE_DIR=/absolute/path/to/scratch/evidence \
node tests/fingerprint/browser.mjs
```

This tests real worker execution, catalogue/config downloads and CLI byte equality, Tab/Enter navigation/start/download actions, a synthetic drop job, over-limit refusal, cancellation of a running job whose input is held back, a worker that cannot run, and recovery. Cancelling and failing while the engine loads are in `tests/no-network/browser.mjs`. The OS chooser is replaced only by CDP file injection. Cancellation is not an active-core phase or deadline measurement; holding a job back supplies no WEB.6 latency evidence. No visual/AT/native-chooser acceptance claim follows. Browser timing/readiness waits in this smoke are not measured budgets. No new browser package is installed.
