import { createSignedRegistrationBundle, generateLocalEd25519Key } from "./crypto";
import {
  BACKUP_MAX_CARDS,
  BACKUP_MAX_KEYS,
  BACKUP_MAX_TRUSTED_KEYS,
} from "./input-limits";
import type {
  DeclaredAiUse,
  LocalSigningKey,
  MediaCategory,
  ShelfBackupPayload,
  ShelfCard,
  VerifierPolicy,
} from "./types";
import { runOfflineVerify } from "./page-load";
import type { RestoredBackupMarker } from "./card-display";

const STORAGE_KEYS = {
  cards: "tw_shelf_cards_v1",
  keys: "tw_shelf_keys_v1",
  trustedKeys: "tw_shelf_trusted_keys_v1",
  lookbackDays: "tw_shelf_lookback_days_v1",
  lastBackupAt: "tw_shelf_last_backup_v1",
  restoredBackup: "tw_shelf_restored_backup_v1",
} as const;

/** A null storage event key means another document cleared storage. */
export function isBackupDataKey(key: string | null): boolean {
  return key === null || key === STORAGE_KEYS.keys || key === STORAGE_KEYS.cards ||
    key === STORAGE_KEYS.trustedKeys || key === STORAGE_KEYS.lookbackDays;
}

export function loadStoredCards(): ShelfCard[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.cards);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ShelfCard[]) : [];
  } catch {
    return [];
  }
}

function writeStorageItem(key: string, value: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch (err) {
    if (err instanceof DOMException && (err.name === "QuotaExceededError" || err.code === 22)) {
      throw new Error(
        "Browser local storage quota exceeded. Export a backup or remove older cards before saving.",
      );
    }
    throw new Error("Could not save to browser local storage.");
  }
}

export function saveStoredCards(cards: ShelfCard[]): void {
  writeStorageItem(STORAGE_KEYS.cards, JSON.stringify(cards));
}

export function loadStoredKeys(): LocalSigningKey[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.keys);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LocalSigningKey[]) : [];
  } catch {
    return [];
  }
}

export function saveStoredKeys(keys: LocalSigningKey[]): void {
  writeStorageItem(STORAGE_KEYS.keys, JSON.stringify(keys));
}

export function loadTrustedKeys(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.trustedKeys);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

export function saveTrustedKeys(trustedKeys: string[]): void {
  writeStorageItem(STORAGE_KEYS.trustedKeys, JSON.stringify(trustedKeys));
}

export function loadLookbackDays(): number {
  if (typeof window === "undefined") return 30;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.lookbackDays);
    const n = raw ? Number(raw) : 30;
    return Number.isFinite(n) && n >= 0 && n <= 365 ? n : 30;
  } catch {
    return 30;
  }
}

export function saveLookbackDays(days: number): void {
  writeStorageItem(STORAGE_KEYS.lookbackDays, String(days));
}

export function loadLastBackupAt(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(STORAGE_KEYS.lastBackupAt);
  } catch {
    return null;
  }
}

export function saveLastBackupAt(iso: string): void {
  writeStorageItem(STORAGE_KEYS.lastBackupAt, iso);
}

/** The last restore from a backup file in this browser, or null. Unreadable values are ignored. */
export function loadRestoredBackup(): RestoredBackupMarker | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.restoredBackup);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    const { restoredAt, backupExportedAt, cardIds } = parsed;
    if (
      typeof restoredAt !== "string" ||
      typeof backupExportedAt !== "string" ||
      !Array.isArray(cardIds) ||
      !cardIds.every((id) => typeof id === "string")
    ) {
      return null;
    }
    return { restoredAt, backupExportedAt, cardIds };
  } catch {
    return null;
  }
}

export function saveRestoredBackup(marker: RestoredBackupMarker): void {
  writeStorageItem(STORAGE_KEYS.restoredBackup, JSON.stringify(marker));
}

export function buildVerifierPolicy(
  localKeys: LocalSigningKey[],
  extraTrustedKeys: string[],
  lookbackDays = 30,
): VerifierPolicy {
  const trusted = Array.from(
    new Set([...localKeys.map((k) => k.keySha256), ...extraTrustedKeys]),
  );
  return {
    quorum: 2,
    timeRoots: [],
    trustedKeys: trusted,
    recoveryKeys: [],
    revocationData: [],
    compromiseLookbackSeconds: lookbackDays * 86400,
    verificationTime: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
}

export async function ensureActiveLocalKey(
  existingKeys: LocalSigningKey[],
): Promise<{ activeKey: LocalSigningKey; keys: LocalSigningKey[] }> {
  const existing = existingKeys.find((k) => k.status === "active");
  if (existing) {
    return { activeKey: existing, keys: existingKeys };
  }
  const fresh = await generateLocalEd25519Key("Primary browser key");
  const next = [fresh, ...existingKeys];
  saveStoredKeys(next);
  return { activeKey: fresh, keys: next };
}

export function exportBackupPayload(
  keys: LocalSigningKey[],
  cards: ShelfCard[],
  trustedKeys: string[],
  compromiseLookbackDays: number,
): ShelfBackupPayload {
  return {
    backupVersion: "traceweave-shelf-backup-v1",
    exportedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    keys,
    cards,
    trustedKeys,
    compromiseLookbackDays,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

const VALID_MEDIA_CATEGORIES = new Set<MediaCategory>(["code", "writing", "image", "audio"]);
const VALID_TIME_STATUSES = new Set(["signed-only", "single-source", "quorum-met"]);

function validateLocalSigningKey(value: unknown, index: number): LocalSigningKey {
  if (!isPlainObject(value)) {
    throw new Error(`Backup key entry #${index + 1} is not a valid object.`);
  }
  const {
    keyid,
    keySha256,
    publicKeyHex,
    privateKeyPkcs8Base64,
    label,
    createdAt,
    status,
  } = value;
  if (
    !isNonEmptyString(keyid) ||
    !isNonEmptyString(keySha256) ||
    !/^[0-9a-f]{64}$/i.test(keySha256) ||
    !isNonEmptyString(publicKeyHex) ||
    !/^[0-9a-f]{64}$/i.test(publicKeyHex) ||
    !isNonEmptyString(privateKeyPkcs8Base64) ||
    !isNonEmptyString(label) ||
    !isNonEmptyString(createdAt) ||
    (status !== "active" && status !== "retired")
  ) {
    throw new Error(`Backup key entry #${index + 1} is missing required key fields.`);
  }
  return {
    keyid,
    keySha256: keySha256.toLowerCase(),
    publicKeyHex: publicKeyHex.toLowerCase(),
    privateKeyPkcs8Base64,
    label,
    createdAt,
    status,
  };
}

function validateShelfCard(value: unknown, index: number): ShelfCard {
  if (!isPlainObject(value)) {
    throw new Error(`Backup card entry #${index + 1} is not a valid object.`);
  }
  const {
    id,
    twRef,
    title,
    subjectName,
    mediaCategory,
    contentKind,
    artifactSha256,
    artifactBytes,
    keyid,
    keySha256,
    registeredAt,
    timeStatus,
    bundle,
    renderedText,
  } = value;
  if (
    !isNonEmptyString(id) ||
    !isNonEmptyString(twRef) ||
    typeof title !== "string" ||
    !isNonEmptyString(subjectName) ||
    typeof mediaCategory !== "string" ||
    !VALID_MEDIA_CATEGORIES.has(mediaCategory as MediaCategory) ||
    !isNonEmptyString(contentKind) ||
    !isNonEmptyString(artifactSha256) ||
    typeof artifactBytes !== "number" ||
    !Number.isSafeInteger(artifactBytes) ||
    artifactBytes < 0 ||
    !isNonEmptyString(keyid) ||
    !isNonEmptyString(keySha256) ||
    !isNonEmptyString(registeredAt) ||
    typeof timeStatus !== "string" ||
    !VALID_TIME_STATUSES.has(timeStatus) ||
    !isPlainObject(bundle) ||
    typeof renderedText !== "string"
  ) {
    throw new Error(`Backup card entry #${index + 1} is missing required card fields.`);
  }
  return value as unknown as ShelfCard;
}

export function parseBackupPayload(jsonText: string): ShelfBackupPayload {
  if (!jsonText.trim()) {
    throw new Error("Backup file is empty.");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new Error("Backup file is not valid JSON.");
  }
  if (!isPlainObject(raw)) {
    throw new Error("Backup file must contain a JSON object.");
  }
  const parsed = raw as Partial<ShelfBackupPayload>;
  if (parsed.backupVersion !== "traceweave-shelf-backup-v1") {
    throw new Error("Unrecognized backup format (expected traceweave-shelf-backup-v1).");
  }
  if (!Array.isArray(parsed.keys) || !Array.isArray(parsed.cards)) {
    throw new Error("Backup file is missing keys or cards arrays.");
  }
  if (parsed.keys.length > BACKUP_MAX_KEYS) {
    throw new Error(`Backup file exceeds the maximum of ${BACKUP_MAX_KEYS} keys.`);
  }
  if (parsed.cards.length > BACKUP_MAX_CARDS) {
    throw new Error(`Backup file exceeds the maximum of ${BACKUP_MAX_CARDS} cards.`);
  }
  const validatedKeys = parsed.keys.map((item, idx) => validateLocalSigningKey(item, idx));
  const validatedCards = parsed.cards.map((item, idx) => validateShelfCard(item, idx));

  const rawTrusted = parsed.trustedKeys;
  let validatedTrusted: string[] = [];
  if (rawTrusted !== undefined) {
    if (!Array.isArray(rawTrusted)) {
      throw new Error("Backup file trustedKeys field must be an array.");
    }
    if (rawTrusted.length > BACKUP_MAX_TRUSTED_KEYS) {
      throw new Error(
        `Backup file exceeds the maximum of ${BACKUP_MAX_TRUSTED_KEYS} trusted keys.`,
      );
    }
    const seen = new Set<string>();
    for (let i = 0; i < rawTrusted.length; i++) {
      const entry = rawTrusted[i];
      if (typeof entry !== "string" || !/^[0-9a-f]{64}$/i.test(entry.trim())) {
        throw new Error(`Backup trustedKeys entry #${i + 1} is not a 64-hex SHA-256 digest.`);
      }
      seen.add(entry.trim().toLowerCase());
    }
    validatedTrusted = Array.from(seen);
  }

  const rawDays = parsed.compromiseLookbackDays;
  const lookbackDays =
    typeof rawDays === "number" && Number.isFinite(rawDays)
      ? Math.max(0, Math.min(365, Math.round(rawDays)))
      : 30;

  return {
    backupVersion: "traceweave-shelf-backup-v1",
    exportedAt:
      typeof parsed.exportedAt === "string" && parsed.exportedAt.trim()
        ? parsed.exportedAt
        : new Date().toISOString(),
    keys: validatedKeys,
    cards: validatedCards,
    trustedKeys: validatedTrusted,
    compromiseLookbackDays: lookbackDays,
  };
}

export function inferMediaCategory(filename: string, mimeType = ""): MediaCategory {
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  if (
    mimeType.startsWith("image/") ||
    ["jpg", "jpeg", "png", "webp", "tif", "tiff", "gif", "svg", "avif", "heic"].includes(ext)
  ) {
    return "image";
  }
  if (
    mimeType.startsWith("audio/") ||
    mimeType.startsWith("video/") ||
    ["wav", "flac", "mp3", "m4a", "ogg", "aiff", "mov", "mp4", "webm"].includes(ext)
  ) {
    return "audio";
  }
  if (
    [
      "go",
      "rs",
      "ts",
      "tsx",
      "js",
      "jsx",
      "py",
      "c",
      "h",
      "cpp",
      "java",
      "rb",
      "sh",
      "toml",
      "yaml",
      "yml",
      "json",
      "sql",
      "css",
    ].includes(ext)
  ) {
    return "code";
  }
  return "writing";
}

export function mediaCategoryToContentKind(cat: MediaCategory): string {
  switch (cat) {
    case "code":
      return "source-code";
    case "writing":
      return "text-document";
    case "image":
      return "still-image";
    case "audio":
      return "audio-recording";
  }
}

export function mediaCategoryLabel(cat: MediaCategory): string {
  switch (cat) {
    case "code":
      return "Code";
    case "writing":
      return "Writing";
    case "image":
      return "Still Image";
    case "audio":
      return "Audio";
  }
}

export function specimenImageForCategory(cat: MediaCategory): string {
  switch (cat) {
    case "code":
      return "/card-art/specimen-code.jpg";
    case "writing":
      return "/card-art/specimen-writing.jpg";
    case "image":
      return "/card-art/specimen-image.jpg";
    case "audio":
      return "/card-art/specimen-audio.jpg";
  }
}

interface SampleSpecimenSeed {
  title: string;
  subjectName: string;
  mediaCategory: MediaCategory;
  claimedCreatedAt: string;
  aiUse?: DeclaredAiUse;
  content: string;
}

const SAMPLE_SEEDS: SampleSpecimenSeed[] = [
  {
    title: "Ledger Hash Module (v0.4)",
    subjectName: "ledger_hash.go",
    mediaCategory: "code",
    claimedCreatedAt: "2026-11-18T14:20:00Z",
    aiUse: { declared: "no-generative-ai" },
    content: `package ledger\n\nimport (\n\t"crypto/sha256"\n\t"encoding/hex"\n)\n\nfunc DigestBlock(prefix string, payload []byte) string {\n\th := sha256.New()\n\th.Write([]byte(prefix))\n\th.Write([]byte{0})\n\th.Write(payload)\n\treturn hex.EncodeToString(h.Sum(nil))\n}\n`,
  },
  {
    title: "Field Notes on Archival Rag Stock",
    subjectName: "archival-rag-notes.md",
    mediaCategory: "writing",
    claimedCreatedAt: "2026-11-20T09:15:00Z",
    aiUse: { declared: "no-generative-ai" },
    content: `# Field Notes on Archival Rag Stock\n\nA calm technical record states its method, scope, and limits before its conclusions. Signing exact bytes locally lets the bundle travel beside the manuscript with zero server dependency.\n`,
  },
  {
    title: "North Elevation Cast Study 04",
    subjectName: "north-elevation-04.tiff",
    mediaCategory: "image",
    claimedCreatedAt: "2026-11-22T17:40:00Z",
    aiUse: { declared: "no-generative-ai" },
    content: `TRACEWEAVE-SAMPLE-STILL-IMAGE-PLATE-04\nmedium: 4x5 architectural monochrome plate\nexposure: 1/125s f/11\n`,
  },
  {
    title: "Concrete Hall Impulse Response (24-bit)",
    subjectName: "hall-impulse-24bit.wav",
    mediaCategory: "audio",
    claimedCreatedAt: "2026-11-24T11:05:00Z",
    aiUse: { declared: "modified", tool: "izotope-rx-11" },
    content: `TRACEWEAVE-SAMPLE-AUDIO-MASTER-24BIT\nsampleRate: 96000Hz\nchannels: 2\n`,
  },
];

/**
 * Generates 4 real cryptographically signed sample cards using the user's local Ed25519 key
 * and verifies each one through the real offline WASM engine.
 */
export async function generateSampleShelfCards(
  key: LocalSigningKey,
  policy: VerifierPolicy,
): Promise<ShelfCard[]> {
  const enc = new TextEncoder();
  const cards: ShelfCard[] = [];

  for (const seed of SAMPLE_SEEDS) {
    const bytes = enc.encode(seed.content);
    const { bundle, artifactSha256 } = await createSignedRegistrationBundle({
      subjectName: seed.subjectName,
      artifactBytes: bytes,
      contentKind: mediaCategoryToContentKind(seed.mediaCategory),
      key,
      claimedCreatedAt: seed.claimedCreatedAt,
      aiUse: seed.aiUse,
    });
    const bundleJson = JSON.stringify(bundle);
    const { twRef, renderedText } = await runOfflineVerify({
      bundleJson,
      policyJson: JSON.stringify(policy),
      artifactBytes: bytes,
    });

    cards.push({
      id: `sample-${twRef}`,
      twRef,
      title: seed.title,
      subjectName: seed.subjectName,
      mediaCategory: seed.mediaCategory,
      contentKind: mediaCategoryToContentKind(seed.mediaCategory),
      artifactSha256,
      artifactBytes: bytes.byteLength,
      keyid: key.keyid,
      keySha256: key.keySha256,
      registeredAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      claimedCreatedAt: seed.claimedCreatedAt,
      aiUse: seed.aiUse,
      timeStatus: "signed-only",
      bundle,
      renderedText,
      isSample: true,
      sampleArtifactText: seed.content,
    });
  }

  return cards;
}
