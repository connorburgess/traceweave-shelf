# Report replay — bounded WEB.3 implementation

This separate **Replay report** tab re-runs the existing comparison from explicitly selected comparison configuration, reference/candidate catalogues and optional suppression catalogue. It compares the recomputed canonical body digest with the engine-validated loaded body's digest. This is separate from **Verify registration**, which checks registration signatures under its policy, and from **Catalogue comparison**, which creates a new body.

## Pinned contract and API

The underlying implementation pin is `dcaa0d42e9de63d23aa113d9306134de9b28942c`, spec pin `9cf78eec72d89c4a5383dc0ebf0fa98a4693d191`. The published specification at that pin defines deterministic canonical body equality (§3.3, §6.1), exact-byte input digests (§6.2), and a full `{"body","provenance"}` document whose document bytes are not the equality target (§6.6). The engine's `crates/tw-compare/src/report.rs` has distinct `validate_body_bytes` and `validate_report_document` entry points. The pinned WASM exports them through `validate("body", bytes)` and `validate("report", bytes)`.

A canonical-body input must already use the exact canonical serialization; body whitespace changes are refused. A full report may have arbitrary JSON whitespace/key order, but the engine applies strict JSON, schema/rule and provenance-consistency validation and computes its body's canonical digest. This UI never canonicalizes report JSON or invents a body schema. The pinned validator's successful response contains `bodySha256`; an anchored format check extracts exactly that engine-produced digest, failing closed if the response changes. Recomputed output is also engine-validated. This string response is a pinned API dependency; a future structured digest return could remove the text-format coupling, but is not necessary for this bounded implementation.

The supplied raw config/catalogue bytes are passed to `compare`, including optional suppression. Their exact-byte digests are part of the generated canonical body. Changed config bytes can yield a digest mismatch; in the fixed whitespace-mutation case the noncanonical config is also rejected by the engine. Invalid dependencies remain raw engine inputs and can produce a canonical rejected body. Missing required file selection is refused before worker creation. Missing suppression produces the engine's ordinary result, with no inferred or fetched dependency. A **rejected body can reproduce**: the UI shows digest equality separately from recomputed `compared`/`rejected` status and rejection code. Digest mismatch is not classified as a signature or trust failure.

Only exact recomputed **body** bytes are downloadable. The pinned API does not construct full provenance envelopes. No loaded provenance is copied to new output. Full-report validation checks consistency of claimed fields, not authenticity of the claimed producer/build or generated time. Replay neither re-extracts nor verifies original source bytes, reconstructs the historical build, verifies signatures, establishes signer trust, verifies timestamps, or proves ownership/authorship/copying. A match is not proof of those claims; a failed/insufficient-evidence comparison is not proof that reuse did not occur.

## Bounds and lifecycle

Implementation caps, not WEB.6 budgets: loaded report/body 4,194,304 bytes; catalogue 4,194,304 bytes and 1,000 entries each; comparison config 65,536 bytes; combined loaded document and all dependencies 8,388,608 bytes; recomputed body 8,388,608 bytes, checked after construction. An input at its individual cap can exceed the aggregate cap once dependencies are included. Chunked reads reuse the existing bounded reader. Metadata is checked in the component/worker and raw byte lengths rechecked by the helper. Validated catalogue fields alone are inspected for entry-count limits. The output limit is not an allocation/peak-memory guarantee.

A disposable worker runs the synchronous engine. Cancel, leaving the tab while a job runs, and unmount invalidate the shared F/C/V lease and terminate the owned worker (a finished result stays when you leave and return), identity checks discard stale success/error/finally callbacks, and input/format changes or new runs remove old outputs. Native labelled controls and status/error announcements are used. The escaped text preview is capped at 20,000 characters; downloads retain exact body bytes. No inputs/results are persisted by this flow. First asset loading requires availability; this does not certify offline reload or network-attempt privacy. No baseline, conformance or performance acceptance is claimed.

See [Batch A admission/lifecycle/observation limits](web6-batch-a.md). The 4 MiB loaded-document cap is separate from the unchanged 8 MiB recomputed-body export cap.

## Existing-tool checks

```sh
TRACEWEAVE_PRIVATE_DIR="$(mktemp -d)" \
TRACEWEAVE_CLI=/absolute/path/to/provisioned/stamped/traceweave npm run test:report-replay
npm run lint
npm run typecheck
NEXT_TELEMETRY_DISABLED=1 npm run build
TRACEWEAVE_CLI=/absolute/path/to/provisioned/stamped/traceweave \
REPORT_REPLAY_EVIDENCE_DIR=/absolute/path/to/scratch/evidence \
node tests/report-replay/browser.mjs
```

The Node runner uses five fixed synthetic profiles and native CLI report/body generation, full byte equality and repeated results. Cases include authentic full/body replay, document whitespace, altered config/catalogue/result, malformed dependencies/config, supplied/missing suppression, rejected-body equality, invalid JSON/UTF-8/schema/rules/duplicate keys, wrong format, canonical-body refusal, missing file metadata, caps and fail-closed validator-response drift. Exact per-case input/output hashes are retained in `tests/report-replay/expected.json`; `UPDATE_REPLAY_EXPECTED=1` regenerates it using the same native oracle and assertions. All CLI calls use an outer temporary `TRACEWEAVE_PRIVATE_DIR`; compare/build outputs have explicit filenames and version output is retained in the temporary root. Only owning temporary resources are removed.

The optional browser script uses existing headless Chrome, an isolated temporary profile and loopback-only static server. It checks both formats, actual worker/download bytes against CLI, explicit Enter actions, missing dependency/oversize refusal, changed-config mismatch, rejected dependency, malformed loaded report, stale-output invalidation, controlled asset-load cancellation and failure/retry. CDP file injection substitutes for the OS chooser; no full keyboard-only, assistive-technology, visual or physical-device acceptance is claimed. Cancellation during synchronous core computation is not separately measured. Loopback correctness is not real OS network denial or proof of zero attempted external requests.

Dependency chain: reviewed Shelf `86036c43394e94c1431ca335195a86e7754da6df` → Fingerprint `1dfaf7fb3638cf825c49661e2119677d0d89725f` → FP-1 fix `bfa8f5c320d30cda5a7bbdce4766befb4162629c` → Catalogue comparison `fdac8bc571ac05b9c5a2ed2c338e27e1ae37a824` → report replay `99a1a8bce5382a0345fa7e19d9bfd44575f9c016`. This chain received bounded independent acceptance and was integrated; later Batch A admission/lifecycle changes were accepted at `ca04e1ab0260774c8663debb6c994538aa887641`. Historical review/test asset and limit identities remain those of their recorded revisions. No spec/gate/status change or WEB.3 closure is claimed.
