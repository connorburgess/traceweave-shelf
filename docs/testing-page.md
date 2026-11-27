# WEB.4 interactive testing page

This local implementation extends Shelf's existing visual language: native labelled controls, a six-row outcome ledger, side-by-side source editors on desktop (stacked on narrow screens), and highlighted engine byte regions. It adds only a separate Testing page navigation entry, components/helpers/worker, synthetic fixtures and correctness checks. Registration, signing, storage, other flows, engine assets and dependencies are unchanged.

## Source and expected-result identities

The exact synthetic subset in `public/testing-fixtures/` comes from spec fixture/review commit `cc4fc4d5b3ade41ed754828b418c0f0d027f5e16` (author fixes `e10f33e`, earlier author `d2dd3df`). `provenance.json` records source repository/prefix, Git blob and SHA256 of each of the 44 copied files: 16 source inputs, two configs, recipes/expected metadata and eight retained Rust body/catalogue triples. These bytes were copied directly from that commit's Git objects, not regenerated. Full dual-native records/commands remain upstream. `LICENSE.txt` preserves the upstream Apache-2.0 licence for examples/configuration/test vectors; its source path/hash is in the manifest.

Retained native expected results identify implementation `dcaa0d42e9de63d23aa113d9306134de9b28942c`, spec `9cf78eec72d89c4a5383dc0ebf0fa98a4693d191`, Rust binary SHA256 `5d22a4d37d6403c595f8ccab04172a496ca74368a52d5ee89a3b7e1b918308a3` and Go binary `0219f19b4222ff71733d3709a57116aae0756f2fd0bba0d6f1e9251e025052b1`. Neither native binary is invoked by this implementation or its new checks. These are upstream recorded identities, not newly rebuilt/reverified executables.

Live computation uses the existing Shelf WASM SHA256 `3001cdcd5f29412cdf32131b5755364c704ac54915cd1ab397817eb52c18d61c` and loader `6785a5e2fff23ca4722d419722b7e2f84a52dd9613b3152f7963729d3bc01f7b`. Exact accepted extraction/comparison config bytes are fetched locally: Go tokens draft-1, k=5/window=4, minimum 2 distinct hashes/mergeGap=4, no suppression. Fixed catalogue IDs `sample.go` and `transformed.go` preserve native body/catalogue identity. Dropped filenames are not converted to engine IDs.

## Demonstrations and explicit gaps

The six-row ledger is labelled **native expectation**, while the worker result is labelled **live browser computation**. Unedited byte-identical inputs show whether the native body digest reproduces; edited/custom inputs have no retained native expectation. Exact recomputed canonical body bytes are downloadable. No provenance envelope or signing/time claim is created.

| Recipe | Exact | Normalized |
| --- | --- | --- |
| D1 Reformat | match | match |
| D2 Rename identifiers | no-match | match |
| D3 Reorder declarations | abstain / ambiguous | abstain / ambiguous |
| D4 Insert at evasion interval | no-match | no-match |
| D5 Unrelated replacement | no-match | no-match |
| D6 Tiny fragment in unrelated host | no-match | no-match |

D4–D6 are plainly shown as three misses across both modes. D2's exact-only miss does not inflate that count; D3 ambiguity is not recategorized as a miss. D6's observed result is no-shared-fingerprints, not the originally hoped-for below-minimum-evidence. D4's inserted `break ;` tokens and D6's incomplete fragment do not claim valid programs or functionality preservation.

Separate identity and unrelated controls recompute live. A fixed identity input passes only if both mode outcomes match and distinct-fingerprint containment equals 100% in each direction with nonzero denominators. This does not mean every source byte is highlighted. The unrelated control is separate from D5 and requires both modes to say no-match.

**Named actions load reviewed recipes and reset both sides. They are not generic transforms of arbitrary dropped code.** Either editor also accepts hand edits or one dropped/selected UTF-8 `.go` file. The package combines copy-fragment and embed-in-unrelated-code in D6; it supplies no independently measured standalone fragment/embedding actions, and D5 is an unrelated replacement. The page does not invent separate expected results or claim full generic transformation coverage of the broader WEB.4 wording. Those are explicit remaining criterion/design gaps if separate arbitrary-input actions are required. This implementation closes no gate.

## Live state, regions and bounds

Edits invalidate old output immediately and recompute after 350 ms in a disposable worker. Input/recipe changes, Cancel and unmount terminate old jobs; identity/epoch/active guards refuse late results. Failed asset loads and invalid input show errors with no current export. Retry/reset explicitly reloads reviewed fixture bytes, discarding edits. Recipe loads also carry a separate operation generation and AbortController. Cancel invalidates and aborts pending recipe reads, enables the editors, and leaves computation paused; late success/failure cannot replace inputs, status, results or downloads. Already loaded fixed configs remain available for an explicit edit; cancelling the initial load requires Retry/reset to fetch configuration. Recipe supersession and unmount invalidate old load completions. Asynchronous dropped-file reads retain their existing replacement/unmount guards.

Source inputs are limited to 65,536 UTF-8 bytes each before worker creation; oversized files refuse before reading. Config cap 64 KiB each; worker/helper byte admission repeats. Invalid UTF-8 files refuse; decoding preserves BOM as a character. Editing can change line endings; after an edit only actual encoded editor bytes are compared. Output 8 MiB is checked after construction, not a peak-allocation guarantee. These are implementation caps, not WEB.6 budgets. Fixture fetches are bounded after response construction and are trusted same-origin static package assets, not an untrusted streaming guarantee.

All output bodies are engine-validated. Highlights convert engine UTF-8 byte spans by byte slicing, not JS string indexes, and preserve the text as React text nodes. Listed ambiguous/below-evidence spans are explicitly identified; missing highlights are not an origin verdict. Preview regions are bounded by engine output/source caps. No input/result storage is added. Initial fixture/engine assets need availability; this page does not certify offline reload or zero network attempts.

## Existing-tool correctness checks

```sh
npm run test:testing-page
npm run lint
npm run typecheck
NEXT_TELEMETRY_DISABLED=1 npm run build
TESTING_PAGE_EVIDENCE_DIR=/absolute/path/to/scratch/evidence node tests/testing-page/browser.mjs
```

The Node runner verifies copied-file/config/WASM identities, 8/8 complete retained-native body byte/digest equalities, 16/16 retained-native catalogue bytes and 8 deterministic repeats. It checks observed outcomes/controls, Unicode byte highlighting, input boundary/invalid-UTF8/config refusal and an edited custom result. No native CLI or fixture generator runs. The original upstream acquisition/harness incident remains documented upstream; this flow reads only committed synthetic files and never default-private storage.

The optional browser runner uses existing installed Chrome, its own disposable profile/process and loopback-only static server. It checks actual worker outcomes and full downloaded body bytes on all eight cases, manual live edits, drop, size refusal before read, invalid UTF-8, stale-output removal, held-asset cancellation/late-callback injection and asset failure/retry. A deterministic recipe-response regression holds both source responses, cancels, releases late success/failure and checks no worker/result/export appears; repeats with non-abortable fetch/no-op-abort seams, newer selection supersession, unmount/initial-load cancellation and explicit recovery. Enter smoke covers navigation/recipe/control/download/Cancel. Desktop/narrow-theme screenshots are retained to inspect the scoped layout. CDP substitutes for native file chooser; no full keyboard/AT/physical-device acceptance, active-core cancellation timing, network-denial/privacy, performance/baseline or broad conformance is claimed.
