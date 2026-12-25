# Batch A: bounded core admission and observation seams

This implementation covers Fingerprint (F), both catalogue Compare paths (C) and report replay (V). It is not a WEB.6 baseline, numerical freeze or conformance result. Registration/Verify registration (R), legacy pasted-text Compare and the accepted Testing page are separate; no signing, consent, trust or storage behavior is added here.

## Release/change note — accepted implementation, publication pending

The bounded Fingerprint, Catalogue comparison and Replay report implementation chain was independently accepted through `99a1a8bce5382a0345fa7e19d9bfd44575f9c016`; Batch A and its corrections were independently accepted at `ca04e1ab0260774c8663debb6c994538aa887641`. This note describes that source, not a deployment receipt or WEB.6 certification.

Admission compatibility changes are intentional: generated Fingerprint catalogues and loaded replay bodies/reports tighten from8 MiB to4 MiB. Derived Compare catalogues are also bounded at4 MiB. Whole combined input/request admission remains8 MiB, separately from the8 MiB generated Compare/Replay body export cap. Exact config bytes, UTF-8 source IDs (once each) and numeric source framing `4+sum(8+UTF8(ID)+sourceBytes)` count toward combined admission; passing individual caps does not imply the combined request fits. Generated-output caps are checked after construction and do not bound peak memory.

Completed current results remain downloadable until an accepted selection, new Start or unmount invalidates their authority (leaving the tab keeps them; see below); already downloaded files remain unchanged. Optional bounded local observation uses a null default and supplies no baseline, privacy, performance, accessibility or WEB.6 certification. The exact current loader/WASM and historical loader identities are retained below; original fixed-case records keep their historical pins. Registration Batch B is outside this change and remains unapproved/unimplemented. M3 HOLD; WEB.6 open.

## Input, derived document and export dimensions

Product limits: source1,048,576 B,32 source files, source-only aggregate8,388,608 B, config65,536 B, catalogue/loaded report/body4,194,304 B,1,000 entries per validated C/V catalogue, whole core input8,388,608 B, report-body export8,388,608 B. F can admit at most32 source artifacts, so its source count already dominates1,000 entries. Generated F/C catalogues use the4 MiB document cap. These are implementation dimensions, not frozen budgets or browser-capacity promises. Output caps are checked after construction and do not bound peak memory.

With E/K the exact extraction/comparison configuration bytes, R/C catalogues, U optional suppression, L loaded report/body, and S/I source/UTF-8 identifier bytes, actual source frame size is `4+sum(8+I+S)`. IDs occur once; numeric length/count fields count as auxiliary bytes. No filename normalization, config reserialization, whitespace removal or cap increase occurs.

| Path | Combined byte ledger |
|---|---|
| F | E + source frame |
| C two catalogues | K + R + C |
| C catalogue+files | K + R + E + source frame |
| V | L + K + R + C + U |

C-files additionally bounds the generated candidate catalogue and checks the derived comparison request K+R+generated-candidate separately. Two full4 MiB catalogues plus config, or8 MiB source-only input plus config/auxiliary, cannot complete integrated8 MiB admission. Boundary tests must distinguish a passed individual predicate from a combined refusal. V now admits loaded documents only up to4 MiB, independently of8 MiB recomputed-body export; F’s catalogue cap also tightens from8 to4 MiB. Numeric source framing slightly reduces the admissible payload remainder.

At Start, F validates profile/count and **all** source ID/duplicate/selected extension/safe individual sizes before source aggregate and combined sums. C/V first complete Q1 required-field checks (and C-files source count), then Q2 document metadata in the named reference/config/candidate or loaded/config/reference/candidate/suppression order. C-files metadata does not guess extensions: it reads bounded extraction config first, loads the pinned engine, validates config/profile identity, then checks **every** extension/effective cap before any source content or unnecessary reference content read. Sources retain immutable selection order. Actual lengths are checked again; incomplete reads fail rather than silently zero-fill. File readers use slices no larger than262,144 B and still allocate full input buffers.

Entry counts are inspected only for engine-valid catalogues. Malformed dependencies/configs retain the pinned engine’s canonical comparison rejection. Invalid loaded body/report is a replay refusal; invalid source may remain an error entry; digest mismatch, rejected body and ambiguity stay distinct. No engine-internal rejection precedence is invented.

## Lifecycle and truthful status

The app owns one F/C/V lease. Visited tabs stay mounted but hidden. Leaving a tab calls `stopRunning()`, which synchronously ends any job still running and terminates its worker, and the tab then says it was stopped because you left; unmount and Cancel also terminate the owned disposable worker. Session identity protects phase/result/error/cleanup callbacks, including synchronous construction/post failures and callbacks from older jobs. An old finish cannot release a successor. Input changes/new Start clear result identity synchronously, and download handlers check both current result identity and live operation ownership at invocation. Completed current results remain downloadable until input invalidation, a new job in the same tab or unmount revokes that authority; leaving the tab and other tabs' jobs do not; retained stale callbacks cannot export afterward. Already downloaded copies are not revoked or deleted. This is not a cross-tab or whole-Shelf semaphore.

Busy state is set immediately; phase updates coalesce on a250ms timer. A visual1s heartbeat describes elapsed waiting/working, never engine percentage/progress; it is outside the polite live region. Unchanged phases are coalesced; actual terminal status is announced once. There is no fabricated coarse progress speech. Timer delay, state-setting and ARIA attributes do not establish presentation latency, cadence or spoken accessibility results. No browser or physical keyboard/AT experiment is part of these checks.

## Optional local seams and their limits

`CoreJobLease` accepts a trusted injected sink; production uses the null default. Null creates no event buffer or collector. Opt-in records whitelist operation/sequence/context(main/worker), fixed stage/edge, numeric byte lengths and raw timeOrigin/now only. No filenames, content, keys, URLs or arbitrary message properties are forwarded. The worker and the page each permit512 records per job (`CORE_EVENT_LIMIT`), then disable with incomplete coverage, which the worker reports at once. The loader permits256 of its own records; reaching that also reads as incomplete. Callback/clock/reentrancy failure also disables observation without changing product work. Raw clocks are uncalibrated; main/worker context is explicit. No telemetry, persistence, global journal or trace-download UI is added.

A test build can record these events: `SHELF_TEST_COLLECTOR=1 npm run build` writes `out-test-collector/`, where the page keeps the events and each job's coverage in `window.__shelfTestCollector`. The switch is fixed when the page is built. The normal build in `out/` contains no collector, its workers never record, and no address, stored value or console setting changes that. `node tests/core-collector/browser.mjs` checks both builds. It is an instrument check, not a measurement.

The limit is512 because the largest allowed job, a catalogue comparison with32 source files that fills the8 MiB input limit, makes349 records. Recording fewer events instead would lose the size of each read and copy and would need a loader edit. The loader's records do not grow with the number of files, so its limit stays as it is.

Workers mark actual reads, config validation, build/compare/validation calls and output/publication boundaries. The loader optionally marks known frame/allocation/copy lengths and linear-memory byteLength around calls. Reentrant engine/clear-output calls from its observer are refused within the observer callback; observation failure does not replace a product error. Default bytes/errors remain covered by fixed-case tests. An observation or output cap is not memory/cessation proof: internal temporaries, string/preview/Blob copies, whole-context peak, clock calibration, terminated-worker final samples and external activity coverage remain unestablished. Phase-start delivery is not evidence that a later Cancel occurred during a synchronous call. Missing/overflowed data is incomplete/unavailable, never zero/pass.

Superseded: when this patch was written, each new worker fetched the engine again. The page now loads the engine once and hands it to each job's worker ([page loading](page-loading.md)). In a test build, `assets` therefore covers starting the engine in the worker, not fetching it. This patch itself added no engine reuse, offline reload, service worker, header/cache/permission change, full observer collector, LCP/paint estimator or device/network/privacy certification.

Engine/WASM SHA-256 remains `3001cdcd5f29412cdf32131b5755364c704ac54915cd1ab397817eb52c18d61c`. Observer-capable loader SHA-256 is `e694710ab2e5ae648a4445dd0018a9e20df25f01e4f230f704aa07e702afcf5b` (previous loader `6785a5e2fff23ca4722d419722b7e2f84a52dd9613b3152f7963729d3bc01f7b`). Retained expected JSON and accepted Testing-page fixture/config/result bytes are unchanged; their historical loader identity remains historical, not rewritten to imply a prior run used this loader.

## Ordinary correctness verification

Using provisioned dependencies/binary, no acquisition:

```sh
npm run test:web6-core
node tests/web6-core/review-regressions.mjs
TRACEWEAVE_PRIVATE_DIR="$(mktemp -d)" TRACEWEAVE_CLI=/absolute/path/to/provisioned/stamped/traceweave npm run test:fingerprint
TRACEWEAVE_PRIVATE_DIR="$(mktemp -d)" TRACEWEAVE_CLI=/absolute/path/to/provisioned/stamped/traceweave npm run test:catalogue-compare
TRACEWEAVE_PRIVATE_DIR="$(mktemp -d)" TRACEWEAVE_CLI=/absolute/path/to/provisioned/stamped/traceweave npm run test:report-replay
npm run lint
npm run typecheck
NEXT_TELEMETRY_DISABLED=1 npm run build
```

All retained native invocations require outer private-dir isolation, set their own private scratch directory and route native outputs explicitly (`--out`, or file descriptor for version JSON). `CORE_NATIVE_AUDIT_DIR` can retain invocation counts/statuses. Use real OS network denial around the process tree where provisioned; record an EPERM denial proof separately from code correctness. Runners materialize only their existing declared fixed recipes and remove only their own temporary scratch. No new output-limit/performance workload is generated.

The core suite tests metadata/read ordering, integrated scalar limits, worker/lease races, mocked hook/component downloads and opt-in observation failure/redaction/overflow/reentry. A fixed Go WASM case compares default versus observed/failing observer bytes/errors; a mocked allocation exception tests cleanup, not real OOM feasibility. The retained suites compare F9/C17/V20 fixed cases plus repeats; V also refuses9 invalid-loaded inputs, and F has a separate64-byte-ID case. Body/report remain cases within the same profile/config group. These are finite implementation regressions, not the candidate cancellation allocation, baseline workloads or full profile/config coverage.

Physical Windows/Android identities, availability and suitability remain pending verified facts. Code tests do not replace the required physical cells or prove task/paint/memory/network/AT targets. Batch B (R Stop/transient receipts) is unimplemented and requires separate authorization. No gate status, publication or deployment follows from this patch.
