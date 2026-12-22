import { formatClaimedDate, formatLocalDate } from "./card-display";
import type { ShelfCard, VerificationResultJson } from "./types";

/**
 * Display helpers for the Verify tab (V1–V10).
 * Read-only presentation: nothing here modifies a record, bundle, or verifier policy.
 */

export interface KeyFingerprintDisplay {
  /** Full 64-hex SHA-256 (lowercase), if available. */
  raw: string | null;
  /** First 16 hex characters (the keyid prefix). */
  keyid: string;
  /** First 16 hex grouped in 4s (e.g. "409c b19b 214f e466"). */
  prefixGrouped: string;
  /** Remaining 48 hex grouped in 4s, or empty string if only a short keyid is available. */
  restGrouped: string;
  /** Full SHA-256 grouped in 4s, or the short keyid if full SHA-256 is unavailable. */
  fullGrouped: string;
}

const HEX_64 = /^[0-9a-f]{64}$/i;

function groupHex4(hex: string): string {
  return hex.replace(/(.{4})(?=.)/g, "$1 ");
}

/**
 * Format a signing key's 64-hex SHA-256 in groups of 4, keeping the 16-hex keyid
 * as its visible prefix (V3). Falls back cleanly when only a short keyid is present.
 */
export function formatKeyFingerprint(
  keySha256: string | undefined | null,
  keyid?: string | undefined | null,
): KeyFingerprintDisplay {
  const cleanSha = (keySha256 ?? "").trim().toLowerCase();
  if (HEX_64.test(cleanSha)) {
    const prefix = cleanSha.slice(0, 16);
    const rest = cleanSha.slice(16);
    const prefixGrouped = groupHex4(prefix);
    const restGrouped = groupHex4(rest);
    return {
      raw: cleanSha,
      keyid: prefix,
      prefixGrouped,
      restGrouped,
      fullGrouped: `${prefixGrouped} ${restGrouped}`,
    };
  }
  const cleanId = (keyid ?? "").trim().toLowerCase();
  const grouped = cleanId.length >= 8 && /^[0-9a-f]+$/.test(cleanId) ? groupHex4(cleanId) : cleanId;
  return {
    raw: null,
    keyid: cleanId || "unknown",
    prefixGrouped: grouped || "unknown",
    restGrouped: "",
    fullGrouped: grouped || "unknown",
  };
}

export interface RecordClaimsSummary {
  /** File names and SHA-256 digests from the signed statement's subject array. */
  subjects: Array<{ name: string; sha256: string | null }>;
  /** Raw claimed creation date ISO string, if stated. */
  claimedCreatedAtRaw: string | null;
  /** Formatted claimed creation date line, clearly labelled as the signer's claim. */
  claimedCreatedAtText: string | null;
  /** Plain-English AI-use declaration line, clearly labelled as the signer's claim. */
  aiUseText: string | null;
  /** Signing keys from the verification result (with full SHA-256 when available). */
  signingKeys: KeyFingerprintDisplay[];
}

function decodeBase64Utf8(b64: string): string | null {
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return null;
  }
}

export function formatAiUseClaim(
  declared: string | undefined,
  tool?: string | undefined,
): string | null {
  if (!declared) return null;
  const toolSuffix = tool ? ` (${tool})` : "";
  if (declared === "no-generative-ai") {
    return "No generative AI used (the signer's claim, not checked)";
  }
  if (declared === "modified") {
    return `Modified with AI${toolSuffix} (the signer's claim, not checked)`;
  }
  if (declared === "generated") {
    return `Generated with AI${toolSuffix} (the signer's claim, not checked)`;
  }
  return `Declared: ${declared}${toolSuffix} (the signer's claim, not checked)`;
}

/**
 * Extract display-only "What this record says" facts from the verified bundle JSON
 * and verification result (V1). Never mutates the bundle or verification result.
 */
export function extractRecordClaims(
  bundleJson: string,
  verification: VerificationResultJson,
  locale?: string,
): RecordClaimsSummary {
  const subjects: Array<{ name: string; sha256: string | null }> = [];
  let claimedCreatedAtRaw: string | null = null;
  let aiDeclared: string | undefined;
  let aiTool: string | undefined;

  try {
    const parsed = JSON.parse(bundleJson) as {
      envelope?: { payload?: unknown };
    };
    if (typeof parsed?.envelope?.payload === "string") {
      const decoded = decodeBase64Utf8(parsed.envelope.payload);
      if (decoded) {
        const statement = JSON.parse(decoded) as {
          subject?: Array<{ name?: unknown; digest?: { sha256?: unknown } }>;
          predicate?: {
            claims?: {
              createdAt?: unknown;
              aiUse?: { declared?: unknown; tool?: unknown };
            };
          };
        };
        if (Array.isArray(statement?.subject)) {
          for (const sub of statement.subject) {
            if (typeof sub?.name === "string" && sub.name) {
              const sha =
                typeof sub.digest?.sha256 === "string" && sub.digest.sha256
                  ? sub.digest.sha256
                  : null;
              subjects.push({ name: sub.name, sha256: sha });
            }
          }
        }
        const claims = statement?.predicate?.claims;
        if (typeof claims?.createdAt === "string" && claims.createdAt) {
          claimedCreatedAtRaw = claims.createdAt;
        }
        if (claims?.aiUse && typeof claims.aiUse.declared === "string") {
          aiDeclared = claims.aiUse.declared;
          if (typeof claims.aiUse.tool === "string" && claims.aiUse.tool.trim()) {
            aiTool = claims.aiUse.tool.trim();
          }
        }
      }
    }
  } catch {
    // Malformed JSON or payload: fall back to whatever verification outcomes provide.
  }

  const outcomes = verification.outcomes as VerificationResultJson["outcomes"] & {
    claimedCreatedAt?: { value?: string | null };
    declaredAiUse?: { declared?: string | null; tool?: string | null };
  };
  if (!claimedCreatedAtRaw && typeof outcomes.claimedCreatedAt?.value === "string") {
    claimedCreatedAtRaw = outcomes.claimedCreatedAt.value;
  }
  if (!aiDeclared && typeof outcomes.declaredAiUse?.declared === "string") {
    aiDeclared = outcomes.declaredAiUse.declared;
    if (typeof outcomes.declaredAiUse.tool === "string" && outcomes.declaredAiUse.tool.trim()) {
      aiTool = outcomes.declaredAiUse.tool.trim();
    }
  }

  const formattedDate = claimedCreatedAtRaw
    ? formatClaimedDate(claimedCreatedAtRaw, locale) ?? claimedCreatedAtRaw
    : null;
  const claimedCreatedAtText = formattedDate
    ? `Claimed made on ${formattedDate} (the signer's claim, not checked)`
    : null;

  const signingKeys = verification.outcomes.signatures.map((sig) =>
    formatKeyFingerprint(sig.keySha256, sig.keyid),
  );

  return {
    subjects,
    claimedCreatedAtRaw,
    claimedCreatedAtText,
    aiUseText: formatAiUseClaim(aiDeclared, aiTool),
    signingKeys,
  };
}

/**
 * Format a Shelf card option for the Verify dropdown (V7):
 * title, local registration date, and short tw1- reference.
 */
export function formatShelfPickerOption(
  card: Pick<ShelfCard, "title" | "subjectName" | "registeredAt" | "twRef">,
  locale?: string,
): string {
  const title = (card.title || card.subjectName || "Untitled record").trim();
  const date = formatLocalDate(card.registeredAt, locale);
  const shortRef = card.twRef.slice(0, 12);
  return [title, date, shortRef].filter(Boolean).join(" · ");
}

/**
 * Whether simulated time fixture controls should be shown (V10).
 * Hidden in normal public UI; enabled only when `?dev` is present in the URL
 * (unless explicitly `?dev=0` or `?dev=false`) or in `NODE_ENV === "test"`.
 */
export function isDevTestingMode(search?: string): boolean {
  if (typeof process !== "undefined" && process.env?.NODE_ENV === "test") {
    return true;
  }
  const query =
    search !== undefined
      ? search
      : typeof window !== "undefined"
        ? window.location.search
        : "";
  if (!query) return false;
  const params = new URLSearchParams(query);
  if (!params.has("dev")) return false;
  const val = (params.get("dev") ?? "").trim().toLowerCase();
  return val !== "0" && val !== "false";
}
