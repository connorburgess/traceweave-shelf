// Product admission dimensions; not frozen WEB.6 budgets.
export const SOURCE_LIMIT = 1_048_576;
export const FILE_LIMIT = 32;
export const INPUT_LIMIT = 8_388_608;
export const OUTPUT_LIMIT = 8_388_608;
export const CATALOGUE_LIMIT = 4_194_304;
export const REPORT_LIMIT = 4_194_304;
export const CONFIG_LIMIT = 65_536;
export const ENTRY_LIMIT = 1000;
export const READ_CHUNK = 262_144;
export interface SourceMetadata { name: string; size: number }
export function requireDocument(file: SourceMetadata | null, label: string): asserts file is SourceMetadata {
  if (!file) throw new Error(`Select ${label}.`);
}
export function checkDocument(file: SourceMetadata | null, limit: number, label: string): asserts file is SourceMetadata {
  requireDocument(file, label);
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > limit) throw new Error(`${label}: maximum ${limit.toLocaleString("en-US")} bytes; refused before reading.`);
}
/** Call after ALL individual metadata predicates; IDs occur once in the frame. */
export function sourceFrameBytes(sources: readonly SourceMetadata[]): number {
  const sourceBytes = sources.reduce((n, f) => n + f.size, 0);
  if (sourceBytes > INPUT_LIMIT) throw new Error("Source aggregate exceeds 8,388,608 bytes.");
  return 4 + sources.reduce((n, f) => n + 8 + new TextEncoder().encode(f.name).length + f.size, 0);
}
export function checkCombined(bytes: number, message = "Combined input bytes exceed 8,388,608 (including configurations, source IDs and numeric framing).") {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > INPUT_LIMIT) throw new Error(message);
}
