import { observeCall } from "./core-observation";
import type { CoreObservation } from "./core-observation";
import { COMPARE_PROFILES, getExtractionConfigJson } from "./wasm";
import type { CompareProfileId } from "./types";
import type { TraceweaveWasmInstance } from "./wasm";

import { SOURCE_LIMIT, FILE_LIMIT, READ_CHUNK, CATALOGUE_LIMIT, sourceFrameBytes, checkCombined } from "./core-admission";
import type { SourceMetadata } from "./core-admission";
export { SOURCE_LIMIT, FILE_LIMIT, INPUT_LIMIT, OUTPUT_LIMIT, READ_CHUNK, CATALOGUE_LIMIT } from "./core-admission";
export type { SourceMetadata } from "./core-admission";
export const EXTENSIONS: Record<CompareProfileId, string> = {
  "go-tokens": ".go", "rs-tokens": ".rs", "ts-tokens": ".ts",
  "py-tokens": ".py", "text-plain": ".txt",
};
export interface FingerprintOutput {
  bytes: Uint8Array;
  config: string;
  catalogueSha256: string;
  configSha256: string;
  outcomes: Array<{ id: string; code: string }>;
}

/** Lets the picker explain filename errors without parsing worker messages. `others` holds the refusals for other reasons. */
export class SourceNameError extends Error {
  constructor(message: string, readonly others: string) { super(message); }
}

// Keep line breaks and direction controls in a filename from rearranging the alert.
export function displayFilename(name: string): string {
  return name.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu,
    ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`) || "(empty name)";
}

/** Names files in a refusal: the first five, then how many more there are. A repeated name is given once. */
export function nameFiles(files: readonly { name: string }[]): string {
  const names = [...new Set(files.map(file => displayFilename(file.name)))];
  return names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");
}

/** Refusals that need only names and sizes: one line per reason, each naming every file it is about. */
export function repeatedOrTooLarge(files: readonly SourceMetadata[]): string[] {
  const seen = new Set<string>();
  const repeated = files.filter(file => isSourceName(file.name) && (seen.has(file.name) || !seen.add(file.name)));
  const tooLarge = files.filter(file => !Number.isSafeInteger(file.size) || file.size < 0 || file.size > SOURCE_LIMIT);
  const lines = [];
  if (repeated.length) lines.push(`Same name more than once: ${nameFiles(repeated)}. Rename files so that each name is different.`);
  if (tooLarge.length) lines.push(`Too large (the limit is ${SOURCE_LIMIT.toLocaleString("en-US")} bytes per file): ${nameFiles(tooLarge)}.`);
  return lines;
}

/**
 * Said after a refused choice of source files: none of them is used, and which files still are.
 * The chosen files are named here only when the refusal itself names none of them.
 */
export function afterRefusedSources(message: string, chosen: readonly string[], kept: readonly string[]): string {
  const short = (names: readonly string[]) => names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(" and ");
  const names = chosen.map(displayFilename);
  const named = names.some(name => message.includes(name));
  const none = names.length > 1 ? ` None of the ${names.length} files just chosen${named ? "" : ` (${short(names)})`} is in use.` : "";
  return none + (kept.length ? ` Still selected: ${short(kept)}, chosen earlier.` : "");
}

export function isSourceName(name: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(name);
}

export function admitSources(files: readonly SourceMetadata[], profile: CompareProfileId): string {
  if (!Object.hasOwn(COMPARE_PROFILES, profile)) throw new Error("Unsupported extraction profile.");
  if (!files.length) throw new Error("Select at least one supported source file.");
  if (files.length > FILE_LIMIT) throw new Error(`At most ${FILE_LIMIT} source files are allowed.`);
  const config = getExtractionConfigJson(profile);
  const lines = repeatedOrTooLarge(files);
  if (files.some(file => !isSourceName(file.name))) {
    throw new SourceNameError("Rename the file before selecting it: catalogue IDs must be 1–64 lowercase ASCII letters, digits, dots, underscores or hyphens, beginning with a letter or digit. Filenames are used unchanged.", lines.join("\n"));
  }
  const extension = EXTENSIONS[profile], wrongType = files.filter(file => !file.name.endsWith(extension));
  if (wrongType.length) lines.unshift(`Not ${extension} files: ${nameFiles(wrongType)}. Choose ${extension} files or change the profile.`);
  if (lines.length) throw new Error(lines.join("\n"));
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
