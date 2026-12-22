# Registration labels and verification explanations

This is a bounded Shelf UI refinement from published `5a9d1688468dfa24a10045aa09f611694f813b20`. The draft-5 schema, signing/serialization, storage, policy evaluation, engine, export formats, accepted F/C/V limits and frozen fixtures are unchanged. Batch B registration Stop/receipt work is separate and remains unimplemented here. No publication or gate decision follows.

## Register

The original selected file name stays visible and its bytes are unchanged. The display title keeps its existing filename-derived default (extension removed), preserving case/spaces, and remains editable local card metadata. It is not an author identity or signed assertion.

The **signed subject label** is the opaque `subject[].name` included in the signed statement. It must match `^[a-z0-9][a-z0-9._-]{0,63}$`. Shelf now presents an editable suggestion before signing when the original filename cannot be used: lowercase ASCII, replace unsupported runs with hyphens, remove combining marks after NFKD, bound to64 characters while preserving a short ASCII extension, and use `artifact` if no usable stem remains. Valid labels stay exact. Suggestions are not unique identity claims; registration subjects are matched by digest, not by name.

For example, `Screenshot 2026-11-27 at 1.07.53 PM.png` suggests `screenshot-2026-11-27-at-1.07.53-pm.png`; the original filename/file and display title do not become that label. Unicode-only stems such as `中文.png` suggest `artifact.png`. The suggestion and constraints are visible before the explicit signing action.

A manually edited label is validated exactly as entered: no silent trimming, case folding, truncation or empty-label fallback at submission. Invalid values focus the field, show linked inline recovery guidance and a dismissible error. Editing clears the form feedback and immediately revalidates a previously touched label. Signing disables the form controls while the reviewed values are being signed; a synchronous form-local guard refuses duplicate pending submissions and releases on success/failure. The same signing guard refuses custom drops, picker callbacks, mode changes, pasted/sample text and field edits while signing owns the form, including callbacks retained before controls were disabled. The visible filename, label and bytes therefore stay with the submitted selection until success or failure. File reads have replacement/unmount guards; a synchronous pending-read guard also refuses submission before a newly started read has rendered. After success or failure, selecting replacement input is available again and signing it requires a new submission. This is not Batch B Stop/receipt behavior or a cessation-time claim.

Keyboard focus is not lost when a control is disabled or removed. A status line under **Sign & save to Shelf** says that signing is running, finished or did not finish, and takes focus when signing starts. **Dismiss error** returns to the field the error is about, or to the sign button after a failed attempt. **Register another work** and **Insert sample text** go to the file picker or text box in use. `tests/text-verify-focus/browser.mjs` checks these.

## When you made it (date picker)

The optional "When you made it" claim is a native date picker with an optional time, empty by default and never filled in automatically. **Clear date** removes both. The stored `claims.createdAt` string is byte-for-byte what the earlier free-text field stored for the same text (`new Date(text).toISOString()` without milliseconds): a date alone is the start of that day in UTC (`2026-11-25` → `2026-11-25T00:00:00Z`); a date with a time is that local time converted to UTC. The form shows the stored value in words below the field. A half-typed date or time, or an impossible date, is refused at the field and never dropped silently. The logic is in `src/lib/claimed-date.ts`.

`node tests/register-verify/claimed-date.mjs` compares the picker with the earlier component (read with `git show` at `CLAIMED_DATE_BASELINE`, default `87e9f35`) in several time zones, checks empty, clearing and half-typed input, and verifies `tests/register-verify/fixtures/claimed-date-before-picker.bundle.json`, a record signed by the earlier code, with the pinned WASM. `SHELF_UX_EVIDENCE_DIR=<dir> node tests/register-verify/browser-claimed-date.mjs` repeats the stored-value, clear and half-typed checks in Chrome against the built `out/`.

## Verify registration

The summary separates accepted statement format, cryptographic signature validity, trust under this browser’s local policy, optional original-byte checks and external time evidence. A valid signature is use of a key, not authenticated author identity, ownership, original creation, creation time or implementation provenance. Without original bytes, the byte check is **Not supplied (optional)**; a signature can still be checked. `none-valid` time is **No validated external time evidence**; simulated and below-quorum results remain distinct. Unknown outcomes never become success.

The complete required §11 renderer text stays unchanged and visible below the explanation, including its exact declaration, time, reference and mandatory limitation lines. Its three mandatory limitation sentences appear once in a successful result rather than being duplicated in a separate limits block; the limits block remains for empty/error states. Complete structured outcome values remain under keyboard-operable **Technical details and raw outcomes** (pretty-printed JSON, not a new wire format). An input/policy change hides results for earlier input snapshots until rechecked.

The pinned combined verifier/renderer can refuse a wrong original file as `subject-mismatch`, rather than return a complete display result. Shelf explains that refusal and offers choosing the exact original or clearing the optional file; it does not fabricate a partial signature-success result. The exact error remains in Error details. No underlying verdict or trust decision is changed.

## Other flows and mandatory wording

Fingerprint uses **Fingerprint profile**; catalogue comparison asks **What are you comparing?** and shortens the source-field label; report replay describes reproducing a saved body digest in plain language. These are copy-only changes. The existing experimental/non-proof/chronology notices, bounds, outcome/download semantics and precise configuration controls are retained. Shelf cards, keys/backups, legacy text Compare and Testing remain unchanged after review: their storage/key disclosures and bounded experimental/named-operation distinctions carry necessary meaning. The shared navigation scroller is bounded at intermediate widths, with room for the existing focus ring; long filename/suggestion text wraps within Register. This pass is not a new claim-map certification or a blanket simplification of contract-bound text.

## Requested author field — recommendation, not implementation

At pinned implementation `dcaa0d42e9de63d23aa113d9306134de9b28942c`, `crates/tw-reg/src/statement.rs` accepts only `claims.createdAt` and `claims.aiUse`; unknown keys fail and authorship keys are explicitly denied. Pinned spec `9cf78eec72d89c4a5383dc0ebf0fa98a4693d191`, `spec/registration-record.md` §4.6–4.7 and §11, has closed claims/rendering rules. Shelf’s `crypto.ts` and `types.ts` expose no author wire field. A new `claims.author`, or hiding an author in the AI tool/subject/key label, is not supported.

**Recommendation:** do not add an author input to the current registration statement. If optional claimed-author metadata is wanted, decide its scope separately: an app-only “Claimed author (unverified; not signed)” would require an explicitly separate metadata/storage/export and claim-rendering review and would not be bound by the existing bundle signature. If the intended requirement is signature-bound attribution, it needs an approved versioned schema/renderer change and migration/compatibility design; it must still say self-declared, not verified identity. Neither option is adopted here. Display title, key trust, signature validity and external time evidence must not be repurposed as authorship verification.

## Ordinary verification

With existing provisioned dependencies:

```sh
node tests/register-verify/check.mjs
npm run lint
npm run typecheck
NEXT_TELEMETRY_DISABLED=1 npm run build
SHELF_UX_EVIDENCE_DIR=/absolute/path/to/scratch/evidence node tests/register-verify/browser.mjs
```

The fixed tests use the existing public synthetic registration fixture key recipe, never a real/user key and never key generation. They cover label grammar/suggestions and recovery, conservative outcome mapping, unchanged signed bundle bytes under a test-only fixed nonce, finite pinned-WASM signature/trust/file/time outcomes, actual browser bundle downloads and desktop/mobile rendering. The browser runner owns a disposable profile and loopback server; its host resolver blocks non-loopback destinations. File selection uses CDP. A640-CSS-pixel viewport at2× output is an equivalent reflow check, not an actual browser-zoom/AT/physical-device study. No native Traceweave invocation, dependencies/corpus acquisition, network/device baseline, performance budget, privacy certification or broader conformance is claimed. WASM remains `3001cdcd5f29412cdf32131b5755364c704ac54915cd1ab397817eb52c18d61c`; loader remains `e694710ab2e5ae648a4445dd0018a9e20df25f01e4f230f704aa07e702afcf5b`.

M3 HOLD; WEB.6 open.

Focused SC-1 regression: `node tests/register-verify/signing-selection.mjs`. Set `REGISTER_BASELINE_REVISION=590672b80f2f7a827fa00dd98152c25314c12944` for the pre-fix sensitivity check (expected failure). The controlled actual-component callbacks cover pending key/sign stages, success/failure recovery, retained submit versus pending reads, supersession and unmount. `SHELF_UX_EVIDENCE_DIR=<new-directory> node tests/register-verify/browser-signing-selection.mjs` checks the built static export with disposable loopback Chrome and the existing public synthetic fixture key; it requires an existing `out/` build and installed Chrome, and is not baseline evidence.
