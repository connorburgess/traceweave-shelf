// Local browser safety bounds for non-Batch-A Shelf UI flows
// (Keys/Backup, Register, Verify registration, and legacy pasted-text Compare).
// Batch A core flows (Fingerprint, Catalogue comparison, Replay report) own
// their separate bounds in src/lib/core-admission.ts.

export const BACKUP_FILE_LIMIT = 4_194_304; // 4 MiB
export const BACKUP_MAX_KEYS = 200;
export const BACKUP_MAX_CARDS = 500;
export const BACKUP_MAX_TRUSTED_KEYS = 500;

export const REGISTER_FILE_LIMIT = 16_777_216; // 16 MiB
export const REGISTER_TEXT_LIMIT = 1_048_576; // 1 MiB (retained on cards in localStorage)

export const BUNDLE_JSON_LIMIT = 4_194_304; // 4 MiB
export const VERIFY_ARTIFACT_LIMIT = 16_777_216; // 16 MiB

export const COMPARE_TEXT_LIMIT = 1_048_576; // 1 MiB (matches maxInputBytes in extraction config)
export const COMPARE_NAME_REGEX = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const textEncoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).length;
}

export interface FileLimitOptions {
  maxBytes: number;
  label: string;
  allowEmpty?: boolean;
}

export function checkFileSizeBeforeRead(
  file: { size?: number },
  options: FileLimitOptions,
): string | null {
  if (typeof file.size !== "number") return null;
  if (!Number.isSafeInteger(file.size) || file.size < 0) {
    return `${options.label} has an invalid size and was refused before reading.`;
  }
  if (!options.allowEmpty && file.size === 0) {
    return `${options.label} is empty (0 bytes). Select a non-empty file.`;
  }
  if (file.size > options.maxBytes) {
    return `${options.label} exceeds the ${options.maxBytes.toLocaleString("en-US")}-byte limit; refused before reading.`;
  }
  return null;
}

export function checkByteLengthAfterRead(
  byteLength: number,
  options: FileLimitOptions,
): string | null {
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
    return `${options.label} could not be read cleanly.`;
  }
  if (!options.allowEmpty && byteLength === 0) {
    return `${options.label} is empty (0 bytes). Select a non-empty file.`;
  }
  if (byteLength > options.maxBytes) {
    return `${options.label} exceeds the ${options.maxBytes.toLocaleString("en-US")}-byte limit.`;
  }
  return null;
}
