import { observeCall } from "./core-observation";
import type { CoreObservation } from "./core-observation";
import { COMPARE_PROFILES, getExtractionConfigJson } from "./wasm";
import type { CompareProfileId } from "./types";
import type { TraceweaveWasmInstance } from "./wasm";

import { SOURCE_LIMIT, FILE_LIMIT, READ_CHUNK, CATALOGUE_LIMIT, sourceFrameBytes, checkCombined } from "./core-admission";
import type { SourceMetadata } from "./core-admission";
export { SOURCE_LIMIT, FILE_LIMIT, INPUT_LIMIT, OUTPUT_LIMIT, READ_CHUNK, CATALOGUE_LIMIT } from "./core-admission";
export type { SourceMetadata } from "./core-admission";
export const PROFILE_EXTENSIONS: Record<CompareProfileId, readonly string[]> = {
  "go-tokens": [".go"],
  "rs-tokens": [".rs"],
  "ts-tokens": [".ts", ".mts", ".cts"],
  "tsx-tokens": [".tsx", ".jsx", ".js", ".mjs", ".cjs"],
  "py-tokens": [".py"],
  "text-plain": [".txt"],
};
export const EXTENSIONS: Record<CompareProfileId, string> = {
  "go-tokens": ".go",
  "rs-tokens": ".rs",
  "ts-tokens": ".ts,.mts,.cts",
  "tsx-tokens": ".tsx,.jsx,.js,.mjs,.cjs",
  "py-tokens": ".py",
  "text-plain": ".txt",
};
export function hasAllowedExtension(name: string, profile: CompareProfileId): boolean {
  return PROFILE_EXTENSIONS[profile].some(ext => name.endsWith(ext));
}
export function formatExtensions(profile: CompareProfileId): string {
  const exts = PROFILE_EXTENSIONS[profile];
  if (exts.length <= 1) return exts[0] ?? "";
  return `${exts.slice(0, -1).join(", ")} or ${exts[exts.length - 1]}`;
}
export interface FingerprintOutput {
  bytes: Uint8Array;
  config: string;
  catalogueSha256: string;
  configSha256: string;
  outcomes: Array<{ id: string; code: string }>;
}

export function admitSources(files: readonly SourceMetadata[], profile: CompareProfileId): string {
  if (!Object.hasOwn(COMPARE_PROFILES, profile)) throw new Error("Unsupported extraction profile.");
  if (!files.length) throw new Error("Select at least one supported source file.");
  if (files.length > FILE_LIMIT) throw new Error(`At most ${FILE_LIMIT} source files are allowed.`);
  const config = getExtractionConfigJson(profile);
  const names = new Set<string>();

  for (const file of files) {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(file.name)) {
      throw new Error("Rename the file before selecting it: catalogue IDs must be 1–64 lowercase ASCII letters, digits, dots, underscores or hyphens, beginning with a letter or digit. Filenames are used unchanged.");
    }
    if (names.has(file.name)) throw new Error(`Duplicate filename: ${file.name}. Rename one file before selecting it.`);
    names.add(file.name);
    if (!hasAllowedExtension(file.name, profile)) {
      throw new Error(`${file.name}: select ${formatExtensions(profile)} files for this profile. No automatic profile switching is performed.`);
    }
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > SOURCE_LIMIT) {
      throw new Error(`${file.name}: maximum source size is ${SOURCE_LIMIT.toLocaleString("en-US")} bytes.`);
    }
  }
  checkCombined(new TextEncoder().encode(config).length + sourceFrameBytes(files));
  return config;
}

export async function readSource(file: File, observation?: CoreObservation): Promise<Uint8Array> {
  if (file.size > SOURCE_LIMIT) throw new Error("Source exceeds the size limit before reading.");
  observation?.emit("allocation","start",file.size);
  const bytes = new Uint8Array(file.size);
  observation?.emit("allocation","end",file.size);
  for (let offset = 0; offset < file.size; offset += READ_CHUNK) {
    const end=Math.min(offset + READ_CHUNK,file.size);
    observation?.emit("read","start",end-offset);
    const chunk = new Uint8Array(await file.slice(offset,end).arrayBuffer());
    observation?.emit("read","end",chunk.length);
    if(chunk.length!==end-offset)throw new Error("Source read length changed; no catalogue available.");
    bytes.set(chunk, offset);
  }
  return bytes;
}

export function buildFingerprint(
  tw: TraceweaveWasmInstance,
  profile: CompareProfileId,
  sources: Array<{ name: string; bytes: Uint8Array }>,
  observation?: CoreObservation,
): FingerprintOutput {
  const config = admitSources(sources.map(s => ({ name: s.name, size: s.bytes.byteLength })), profile);
  let outputStarted=false;
  try {
    const bytes = observeCall(observation,"build",()=>tw.buildCatalogueFromSources(config, sources.map(s => ({ id: s.name, bytes: s.bytes }))));
    outputStarted=true;
    observation?.emit("output","start",bytes.length);
    if (bytes.byteLength > CATALOGUE_LIMIT) throw new Error(`Catalogue exceeds the ${CATALOGUE_LIMIT.toLocaleString("en-US")} byte catalogue limit. Select fewer or smaller files.`);
    if (!tw.validate("catalogue", bytes).ok) throw new Error("Engine returned an invalid catalogue; no download offered.");
    const catalogue = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const outcomes = catalogue.artifacts.map((entry: { id: string; status: string; error?: { code: string } }) => ({
      id: entry.id, code: entry.error?.code ?? entry.status,
    }));
    return { bytes, config, catalogueSha256: tw.sha256Hex(bytes), configSha256: tw.sha256Hex(config), outcomes };
  } finally {
    if(outputStarted)observation?.emit("output","end");
    tw.clearOutput();
  }
}
