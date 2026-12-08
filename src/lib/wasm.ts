import type { LoaderObservation } from "./core-observation";
import type { CompareBodyJson, CompareProfileId, CompareProfileSpec, VerificationResultJson } from "./types";

export interface TraceweaveLoader {
  loadTraceweave(source: string | Uint8Array, options?: {observer?: ((event: LoaderObservation) => void) | null}): Promise<TraceweaveWasmInstance>;
}
export interface TraceweaveWasmInstance {
  readonly observationCoverage?: "disabled" | "partial" | "incomplete";
  imports: WebAssembly.ModuleImportDescriptor[];
  exports: string[];
  extract(
    config: string | Uint8Array,
    input: string | Uint8Array | null,
    opts?: { resultOnly?: boolean; oversized?: boolean },
  ): Uint8Array;
  extractText(
    config: string | Uint8Array,
    input: string | Uint8Array | null,
    opts?: { resultOnly?: boolean; oversized?: boolean },
  ): string;
  buildCatalogueFromSources(
    config: string | Uint8Array,
    items: Array<{ id: string; bytes: string | Uint8Array }>,
  ): Uint8Array;
  compare(
    comparisonConfig: string | Uint8Array,
    referenceCatalogue: Uint8Array,
    candidateCatalogue: Uint8Array,
    opts?: { suppression?: Uint8Array | null; allowTestOnly?: boolean },
  ): Uint8Array;
  validate(
    kind: string,
    data: string | Uint8Array,
    opts?: { allowTestOnly?: boolean },
  ): { ok: boolean; status: number; message: string };
  sha256Hex(data: string | Uint8Array): string;
  verifyRegistration(request: Record<string, unknown>): Uint8Array;
  renderRegistration(request: Record<string, unknown>): string;
  twRef(request: Record<string, unknown>): string;
  clearOutput(): void;
}

export const COMPARE_PROFILES: Record<CompareProfileId, CompareProfileSpec> = {
  "go-tokens": {
    id: "go-tokens",
    label: "Go (go-tokens)",
    wasmProfile: "go-tokens",
    contract: "traceweave-token-winnow-draft-1",
    profileVersion: "draft-1",
    channels: ["exact", "normalized"],
    k: 5,
    window: 4,
    description: "Go lexical token winnowing (k=5, w=4, exact + normalized identifier channels).",
    sampleRefName: "ledger_hash.go",
    sampleCandName: "adapted_hash.go",
    sampleRef: `package ledger

import (
\t"crypto/sha256"
\t"encoding/hex"
)

func DigestBlock(prefix string, payload []byte) string {
\th := sha256.New()
\th.Write([]byte(prefix))
\th.Write([]byte{0})
\th.Write(payload)
\tsum := h.Sum(nil)
\treturn hex.EncodeToString(sum)
}

func VerifyChain(items [][]byte, expected string) bool {
\tvar acc []byte
\tfor _, item := range items {
\t\td := DigestBlock("tw-block", item)
\t\tacc = append(acc, []byte(d)...)
\t}
\treturn DigestBlock("tw-root", acc) == expected
}
`,
    sampleCand: `package audit

import (
\t"crypto/sha256"
\t"encoding/hex"
)

// Renamed symbols but preserved token structure
func HashSegment(tag string, data []byte) string {
\thasher := sha256.New()
\thasher.Write([]byte(tag))
\thasher.Write([]byte{0})
\thasher.Write(data)
\tout := hasher.Sum(nil)
\treturn hex.EncodeToString(out)
}

func CheckSequence(chunks [][]byte, target string) bool {
\tvar buf []byte
\tfor _, chunk := range chunks {
\t\tdigest := HashSegment("tw-block", chunk)
\t\tbuf = append(buf, []byte(digest)...)
\t}
\treturn HashSegment("tw-root", buf) == target
}
`,
  },
  "rs-tokens": {
    id: "rs-tokens",
    label: "Rust (rs-tokens)",
    wasmProfile: "rust2024-tokens",
    contract: "traceweave-token-winnow-draft-1",
    profileVersion: "draft-1",
    channels: ["exact", "normalized"],
    k: 5,
    window: 4,
    description: "Rust 2024 lexical token winnowing (k=5, w=4, exact + normalized channels).",
    sampleRefName: "winnow.rs",
    sampleCandName: "selector.rs",
    sampleRef: `pub fn select_minima(hashes: &[u64], window: usize) -> Vec<(usize, u64)> {
    if window == 0 || hashes.len() < window {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut last_idx = usize::MAX;
    for start in 0..=hashes.len() - window {
        let mut min_val = u64::MAX;
        let mut min_pos = start;
        for (offset, &val) in hashes[start..start + window].iter().enumerate() {
            if val <= min_val {
                min_val = val;
                min_pos = start + offset;
            }
        }
        if min_pos != last_idx {
            out.push((min_pos, min_val));
            last_idx = min_pos;
        }
    }
    out
}
`,
    sampleCand: `pub fn pick_windows(values: &[u64], width: usize) -> Vec<(usize, u64)> {
    if width == 0 || values.len() < width {
        return Vec::new();
    }
    let mut selected = Vec::new();
    let mut prev_pos = usize::MAX;
    for begin in 0..=values.len() - width {
        let mut best = u64::MAX;
        let mut best_idx = begin;
        for (delta, &item) in values[begin..begin + width].iter().enumerate() {
            if item <= best {
                best = item;
                best_idx = begin + delta;
            }
        }
        if best_idx != prev_pos {
            selected.push((best_idx, best));
            prev_pos = best_idx;
        }
    }
    selected
}
`,
  },
  "ts-tokens": {
    id: "ts-tokens",
    label: "TypeScript (ts-tokens)",
    wasmProfile: "ts-tokens",
    contract: "traceweave-token-winnow-draft-1",
    profileVersion: "draft-2",
    channels: ["exact", "normalized"],
    k: 5,
    window: 4,
    description: "TypeScript lexical token winnowing (draft-2, k=5, w=4, exact + normalized channels).",
    sampleRefName: "pae.ts",
    sampleCandName: "envelope.ts",
    sampleRef: `export function buildPae(payloadType: string, payload: Uint8Array): Uint8Array {
  const encoder = new TextEncoder();
  const typeBytes = encoder.encode(payloadType);
  const header = encoder.encode(
    \`DSSEv1 \${typeBytes.length} \${payloadType} \${payload.length} \`
  );
  const out = new Uint8Array(header.length + payload.length);
  out.set(header, 0);
  out.set(payload, header.length);
  return out;
}

export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}
`,
    sampleCand: `export function encodePreAuth(mime: string, body: Uint8Array): Uint8Array {
  const enc = new TextEncoder();
  const mimeBuf = enc.encode(mime);
  const prefix = enc.encode(
    \`DSSEv1 \${mimeBuf.length} \${mime} \${body.length} \`
  );
  const combined = new Uint8Array(prefix.length + body.length);
  combined.set(prefix, 0);
  combined.set(body, prefix.length);
  return combined;
}

export function bytesToHex(input: Uint8Array): string {
  let hex = "";
  for (let idx = 0; idx < input.length; idx++) {
    hex += input[idx].toString(16).padStart(2, "0");
  }
  return hex;
}
`,
  },
  "tsx-tokens": {
    id: "tsx-tokens",
    label: "TSX / JSX / JS (tsx-tokens)",
    wasmProfile: "tsx-tokens",
    contract: "traceweave-token-winnow-draft-1",
    profileVersion: "draft-2",
    channels: ["exact", "normalized"],
    k: 5,
    window: 4,
    description: "TSX, JSX, and JavaScript lexical token winnowing (experimental draft, k=5, w=4, exact + normalized channels).",
    sampleRefName: "status_badge.tsx",
    sampleCandName: "badge_view.tsx",
    sampleRef: `import React from "react";

export interface StatusBadgeProps {
  label: string;
  count: number;
  verified: boolean;
  onSelect?: (label: string) => void;
}

export function StatusBadge({ label, count, verified, onSelect }: StatusBadgeProps) {
  const tone = verified ? "badge-ok" : "badge-neutral";
  const summary = \`\${label}: \${count} \${count === 1 ? "item" : "items"}\`;
  return (
    <button type="button" className={tone} onClick={() => onSelect?.(label)}>
      <span className="badge-label">{summary}</span>
      {verified && <strong className="badge-mark">verified</strong>}
    </button>
  );
}
`,
    sampleCand: `import React from "react";

export interface BadgeViewProps {
  title: string;
  total: number;
  trusted: boolean;
  onChoose?: (title: string) => void;
}

export function BadgeView({ title, total, trusted, onChoose }: BadgeViewProps) {
  const styleName = trusted ? "badge-ok" : "badge-neutral";
  const text = \`\${title}: \${total} \${total === 1 ? "item" : "items"}\`;
  return (
    <button type="button" className={styleName} onClick={() => onChoose?.(title)}>
      <span className="badge-label">{text}</span>
      {trusted && <strong className="badge-mark">trusted</strong>}
    </button>
  );
}
`,
  },
  "py-tokens": {
    id: "py-tokens",
    label: "Python (py-tokens)",
    wasmProfile: "py-tokens",
    contract: "traceweave-token-winnow-draft-1",
    profileVersion: "draft-1",
    channels: ["exact", "normalized"],
    k: 5,
    window: 4,
    description: "Python lexical token winnowing (k=5, w=4, exact + normalized channels).",
    sampleRefName: "canonical.py",
    sampleCandName: "serialize.py",
    sampleRef: `import hashlib

def salted_possession(nonce: bytes, data: bytes) -> str:
    if len(nonce) != 32:
        raise ValueError("nonce must be 32 bytes")
    h = hashlib.sha256()
    h.update(b"Traceweave-Possession-v1\\x00")
    h.update(nonce)
    h.update(len(data).to_bytes(8, "big"))
    h.update(data)
    return h.hexdigest()

def digest_chunks(chunks: list[bytes]) -> list[str]:
    results = []
    for item in chunks:
        results.append(hashlib.sha256(item).hexdigest())
    return results
`,
    sampleCand: `import hashlib

def compute_possession(salt: bytes, payload: bytes) -> str:
    if len(salt) != 32:
        raise ValueError("salt must be 32 bytes")
    digest = hashlib.sha256()
    digest.update(b"Traceweave-Possession-v1\\x00")
    digest.update(salt)
    digest.update(len(payload).to_bytes(8, "big"))
    digest.update(payload)
    return digest.hexdigest()

def hash_blocks(blocks: list[bytes]) -> list[str]:
    out = []
    for block in blocks:
        out.append(hashlib.sha256(block).hexdigest())
    return out
`,
  },
  "text-plain": {
    id: "text-plain",
    label: "Plain Text (text-plain)",
    wasmProfile: "text-plain",
    contract: "traceweave-text-winnow-draft-1",
    profileVersion: "draft-1",
    channels: ["exact", "folded", "skeleton"],
    k: 8,
    window: 8,
    description: "Plain prose word-shingle winnowing (k=8, w=8, exact + folded + skeleton channels).",
    sampleRefName: "field-notes-2026.txt",
    sampleCandName: "excerpt-draft.txt",
    sampleRef: `A verifiable public record does not need a central registry to remain legible over time. When a writer or studio signs the exact bytes of a draft locally, the resulting bundle travels alongside the work without sending the underlying text to any external service. Later, an independent reader can check the cryptographic signature, inspect the declared creation notes, and confirm whether the supplied bytes match the signed digest under their own verifier policy.`,
    sampleCand: `An opening note on archival practice. A verifiable public record does not need a central registry to remain legible over time. When a writer or studio signs the exact bytes of a draft locally, the resulting bundle travels alongside the work without sending the underlying text to any external service. Independent verification keeps the boundary between signed evidence and legal claims completely explicit.`,
  },
};

let wasmPromise: Promise<TraceweaveWasmInstance> | null = null;

export function getExtractionConfigJson(profileId: CompareProfileId): string {
  const spec = COMPARE_PROFILES[profileId];
  return (
    JSON.stringify({
      contract: spec.contract,
      profile: spec.wasmProfile,
      profileVersion: spec.profileVersion,
      channels: spec.channels,
      k: spec.k,
      window: spec.window,
      hash: "sha256-first8-u64be",
      maxInputBytes: 1048576,
    }) + "\n"
  );
}

export function getComparisonConfigJson(profileId: CompareProfileId): string {
  const spec = COMPARE_PROFILES[profileId];
  return (
    JSON.stringify({
      comparison: "traceweave-seed-merge-draft-2",
      modes: spec.channels,
      minRegionDistinctHashes: 2,
      mergeGap: 4,
      maxSeedsPerMode: 100000,
      maxRegionsPerMode: 1000,
      suppressionCatalogueSha256: "none",
    }) + "\n"
  );
}

export async function getTraceweaveWasm(): Promise<TraceweaveWasmInstance> {
  if (typeof window === "undefined") {
    throw new Error("Traceweave WASM can only be loaded in the browser.");
  }
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const loaderUrl = "/wasm/tw-wasm.js";
      const mod = (await import(/* webpackIgnore: true */ loaderUrl)) as {
        loadTraceweave: (url: string) => Promise<TraceweaveWasmInstance>;
      };
      return mod.loadTraceweave("/wasm/tw_wasm.wasm");
    })();
  }
  return wasmPromise;
}

export interface OfflineCompareInput {
  profileId: CompareProfileId;
  referenceName: string;
  referenceText: string;
  candidateName: string;
  candidateText: string;
}
export interface OfflineCompareOutput {
  body: CompareBodyJson;
  bodySha256: string;
  referenceCatalogueSha256: string;
  candidateCatalogueSha256: string;
  extractionConfigSha256: string;
}
export interface OfflineVerifyInput {
  bundleJson: string;
  policyJson: string;
  artifactBytes?: Uint8Array | null;
  allowSimulated?: boolean;
}
export interface OfflineVerifyOutput {
  twRef: string;
  verification: VerificationResultJson;
  renderedText: string;
}

/** Pasted-text comparison on a loaded engine; shared by the main-thread wrapper and the worker. */
export function compareTexts(tw: TraceweaveWasmInstance, input: OfflineCompareInput): OfflineCompareOutput {
  const extractCfg = getExtractionConfigJson(input.profileId);
  const compareCfg = getComparisonConfigJson(input.profileId);

  const refCat = tw.buildCatalogueFromSources(extractCfg, [
    { id: input.referenceName || "reference", bytes: input.referenceText },
  ]);
  const candCat = tw.buildCatalogueFromSources(extractCfg, [
    { id: input.candidateName || "candidate", bytes: input.candidateText },
  ]);
  const bodyBytes = tw.compare(compareCfg, refCat, candCat);
  const bodySha256 = tw.sha256Hex(bodyBytes);
  const decoder = new TextDecoder("utf-8");
  const body = JSON.parse(decoder.decode(bodyBytes)) as CompareBodyJson;

  return {
    body,
    bodySha256,
    referenceCatalogueSha256: tw.sha256Hex(refCat),
    candidateCatalogueSha256: tw.sha256Hex(candCat),
    extractionConfigSha256: tw.sha256Hex(extractCfg),
  };
}

/** Registration verification on a loaded engine; shared by the main-thread wrapper and the worker. */
export function verifyBundle(tw: TraceweaveWasmInstance, params: OfflineVerifyInput): OfflineVerifyOutput {
  const twRef = tw.twRef({ bundleJson: params.bundleJson });

  const req: Record<string, unknown> = {
    bundleJson: params.bundleJson,
    policyJson: params.policyJson,
  };
  if (params.artifactBytes && params.artifactBytes.length > 0) {
    req.artifacts = [{ index: 0, data: params.artifactBytes }];
  }
  if (params.allowSimulated) {
    req.simulated = true;
    req.allowSimulated = true;
  }

  const verBytes = tw.verifyRegistration(req);
  const verification = JSON.parse(new TextDecoder("utf-8").decode(verBytes)) as VerificationResultJson;
  const renderedText = tw.renderRegistration(req);

  return { twRef, verification, renderedText };
}

// Main-thread path, kept for Register and sample cards. Compare and Verify run
// compareTexts/verifyBundle in workers under the shared job lease.
export async function runOfflineCompare(
  profileId: CompareProfileId,
  referenceName: string,
  referenceText: string,
  candidateName: string,
  candidateText: string,
): Promise<OfflineCompareOutput> {
  const tw = await getTraceweaveWasm();
  return compareTexts(tw, { profileId, referenceName, referenceText, candidateName, candidateText });
}

export async function runOfflineVerify(params: OfflineVerifyInput): Promise<OfflineVerifyOutput> {
  const tw = await getTraceweaveWasm();
  return verifyBundle(tw, params);
}
