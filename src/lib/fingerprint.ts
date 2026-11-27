import { COMPARE_PROFILES, getExtractionConfigJson } from "./wasm";
import type { CompareProfileId } from "./types";
import type { TraceweaveWasmInstance } from "./wasm";

// Product admission limits only; not frozen WEB.6 budgets.
export const SOURCE_LIMIT = 1_048_576;
export const FILE_LIMIT = 32;
export const INPUT_LIMIT = 8_388_608;
export const OUTPUT_LIMIT = 8_388_608;
export const READ_CHUNK = 262_144;
export const EXTENSIONS: Record<CompareProfileId, string> = {
  "go-tokens": ".go", "rs-tokens": ".rs", "ts-tokens": ".ts",
  "py-tokens": ".py", "text-plain": ".txt",
};
export interface SourceMetadata { name: string; size: number }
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
  let total = new TextEncoder().encode(config).length;
  for (const file of files) {
    const idBytes = new TextEncoder().encode(file.name).length;
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(file.name)) {
      throw new Error("Rename the file before selecting it: catalogue IDs must be 1–64 lowercase ASCII letters, digits, dots, underscores or hyphens, beginning with a letter or digit. Filenames are used unchanged.");
    }
    if (names.has(file.name)) throw new Error(`Duplicate filename: ${file.name}. Rename one file before selecting it.`);
    names.add(file.name);
    if (!file.name.endsWith(EXTENSIONS[profile])) {
      throw new Error(`${file.name}: select ${EXTENSIONS[profile]} files for this profile. No automatic profile switching is performed.`);
    }
    if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > SOURCE_LIMIT) {
      throw new Error(`${file.name}: maximum source size is ${SOURCE_LIMIT.toLocaleString("en-US")} bytes.`);
    }
    total += file.size + idBytes;
    if (total > INPUT_LIMIT) throw new Error(`Combined source, filename and config bytes exceed ${INPUT_LIMIT.toLocaleString("en-US")} bytes.`);
  }
  return config;
}

export async function readSource(file: File): Promise<Uint8Array> {
  if (file.size > SOURCE_LIMIT) throw new Error("Source exceeds the size limit before reading.");
  const bytes = new Uint8Array(file.size);
  for (let offset = 0; offset < file.size; offset += READ_CHUNK) {
    const chunk = new Uint8Array(await file.slice(offset, Math.min(offset + READ_CHUNK, file.size)).arrayBuffer());
    bytes.set(chunk, offset);
  }
  return bytes;
}

export function buildFingerprint(
  tw: TraceweaveWasmInstance,
  profile: CompareProfileId,
  sources: Array<{ name: string; bytes: Uint8Array }>,
): FingerprintOutput {
  const config = admitSources(sources.map(s => ({ name: s.name, size: s.bytes.byteLength })), profile);
  try {
    const bytes = tw.buildCatalogueFromSources(config, sources.map(s => ({ id: s.name, bytes: s.bytes })));
    if (bytes.byteLength > OUTPUT_LIMIT) throw new Error(`Catalogue exceeds the ${OUTPUT_LIMIT.toLocaleString("en-US")} byte download limit. Select fewer or smaller files.`);
    if (!tw.validate("catalogue", bytes).ok) throw new Error("Engine returned an invalid catalogue; no download offered.");
    const catalogue = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const outcomes = catalogue.artifacts.map((entry: { id: string; status: string; error?: { code: string } }) => ({
      id: entry.id, code: entry.error?.code ?? entry.status,
    }));
    return { bytes, config, catalogueSha256: tw.sha256Hex(bytes), configSha256: tw.sha256Hex(config), outcomes };
  } finally {
    tw.clearOutput();
  }
}
