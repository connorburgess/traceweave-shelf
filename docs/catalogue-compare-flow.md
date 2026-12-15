# Catalogue comparison — bounded WEB.3 implementation

This separate tab preserves the existing pasted-text Compare and registration Verify flows. It accepts either two catalogues or a reference catalogue plus candidate source files, with an explicitly selected comparison config. The source path additionally requires exact extraction-config bytes and supports only the five existing frozen Shelf profiles. No profile is promoted, guessed or silently substituted. Candidate IDs follow the pinned engine rule `^[a-z0-9][a-z0-9._-]{0,63}$`; extensions must match the selected extraction configuration. Duplicate source IDs are refused; the engine can separately refuse duplicate content.

The existing WASM `compare` returns a canonical **report body**, not a full provenance-wrapped report document. This flow exports those exact bytes and their `bodySha256`; it never builds a JSON wrapper or reserializes the body. Full report provenance export needs a reviewed engine/WASM API; no JavaScript schema or producer identity is invented here. The source path also offers the exact built candidate catalogue for reproduction. A canonical rejection body is explicitly labelled rejected and remains downloadable; completing a computation is not a match or a verified record. No suppression catalogue input is exposed; a config requiring one receives the engine's ordinary rejection.

Product limits (not frozen WEB.6 budgets): 4,194,304 bytes and 1,000 artifacts/catalogue, 65,536 bytes/config, 32 sources, at most 1,048,576 bytes/source or the lower extraction-config cap, 8,388,608 actual combined input bytes including configs, UTF-8 source IDs and numeric source framing (4+8n bytes). Two catalogues at their individual maxima plus nonempty config exceed the aggregate cap and are refused. Generated candidate bytes are also bounded and the actual compare inputs rechecked. The report-body output cap is 8,388,608 bytes, checked **after** engine construction, not a memory/preallocation guarantee. Reads are chunked at 262,144 bytes. Input metadata is checked before reads; the selected extraction config is read and validated first, then profile identity, extension and lower cap are checked for all sources before any source or unnecessary reference read. Validated catalogues are inspected for entry count; malformed documents go raw to the engine, producing its canonical rejection without trusting their fields.

The synchronous engine runs in a disposable worker. Cancel, leaving the tab while a job runs, and unmount synchronously invalidate the shared F/C/V lease and terminate the owned worker; a finished result and its downloads stay when you leave the tab and return; stale success/error/finally handlers cannot publish or release a successor. Input/path changes and new runs invalidate old downloads. Controls use native labels/buttons/file inputs and existing focus CSS; phase/terminal status and errors are announced. Preview text is escaped by React and truncated to 20,000 characters; the download retains all canonical bytes. No raw HTML insertion or source/report content persistence is added. Network availability is needed for first asset load; this implementation does not certify offline reload, network denial, full accessibility, memory or timing budgets.

Dependency: this branch includes Fingerprint `1dfaf7fb3638cf825c49661e2119677d0d89725f` and its separate FP-1 admission fix `bfa8f5c320d30cda5a7bbdce4766befb4162629c`, reusing its constants and frozen profile registry. The exact grammar fix is also applied at this flow’s source selector before worker creation. Fingerprint including FP-1, Catalogue comparison and report replay received bounded independent acceptance through `99a1a8bce5382a0345fa7e19d9bfd44575f9c016`; subsequent Batch A admission/lifecycle changes were accepted at `ca04e1ab0260774c8663debb6c994538aa887641`. Signing, registration verification, trust, card storage and pasted-text comparison implementation remain unchanged. The separate [Replay report](report-replay-flow.md) flow is implemented; bounded implementation acceptance does not close a spec gate.

See [Batch A admission/lifecycle/observation limits](web6-batch-a.md) for current behavior and measurement boundaries.

## Existing-tool correctness checks

```sh
TRACEWEAVE_PRIVATE_DIR="$(mktemp -d)" \
TRACEWEAVE_CLI=/absolute/path/to/provisioned/stamped/traceweave npm run test:catalogue-compare
npm run lint
npm run typecheck
NEXT_TELEMETRY_DISABLED=1 npm run build
TRACEWEAVE_CLI=/absolute/path/to/provisioned/stamped/traceweave \
CHROME_BIN=/absolute/path/to/existing/chrome \
CATALOGUE_COMPARE_EVIDENCE_DIR=/absolute/path/to/scratch/evidence \
node tests/catalogue-compare/browser.mjs
```

The Node runner fixes synthetic inputs/configs, compares full body bytes (and hashes) with a pinned stamped CLI on both paths/all five profiles, checks deterministic repeats, source-catalogue native equality, malformed input/config, profile mismatch, missing suppression, an unrelated pair, lower extraction cap and product refusals. CLI commands all use an outer temporary `TRACEWEAVE_PRIVATE_DIR` and explicit output filenames; version output is retained there too. Temporary resources are removed by their owning runner. No downloads/dependency installation/corpus are needed.

The optional browser smoke uses an isolated headless Chrome process/profile and loopback-only static server, real workers/downloads, explicit native-key Enter/Tab actions, two CLI-equal paths, unsafe malformed input, input/stale-result refusal and asset-load cancellation/failure/recovery. CDP file injection substitutes for the OS chooser; there is no full native-chooser/AT/physical-device or keyboard-only acceptance claim. Controlled delayed asset response is not an active-core-phase cancellation/timing measurement. This is ordinary implementation correctness, not WEB.6 baseline/conformance or a privacy/network-attempt audit. Source/report body bytes are intentionally not treated as legal, authorship, ownership or time evidence.
