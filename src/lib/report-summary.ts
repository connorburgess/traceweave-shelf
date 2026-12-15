// Display-only readings of an engine-validated canonical report body.
// Nothing here computes a score or verdict: every number is copied from the body.

export interface ModeRow {
  mode: string;
  code: string;
  /** Candidate fingerprints also found in the reference: containment.candidateInReference, as given. */
  shared: { numerator: number; denominator: number } | null;
  /** Engine's regionCounts.reportable, as given. */
  passages: number | null;
}
export interface PairRow {
  reference: string;
  candidate: string;
  status: string;
  /** Only for a pair the engine did not compare. */
  code?: string;
  modes: ModeRow[];
}
export interface ReportSummary {
  pairCount: number;
  rows: PairRow[];
}
export interface Rejection { code: string; side?: string }

/** At most this many pairs are summarised on screen; the report keeps all of them. */
export const SUMMARY_PAIR_LIMIT = 200;

type Fraction = { numerator: number; denominator: number };
const isFraction = (v: unknown): v is Fraction =>
  !!v && typeof v === "object" && Number.isInteger((v as Fraction).numerator) && Number.isInteger((v as Fraction).denominator);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** `body` must already have passed the engine's body validator. */
export function summarizeReportBody(body: unknown): ReportSummary {
  const pairs = Array.isArray((body as { pairs?: unknown })?.pairs) ? (body as { pairs: unknown[] }).pairs : [];
  const rows: PairRow[] = [];
  for (const raw of pairs.slice(0, SUMMARY_PAIR_LIMIT)) {
    const pair = raw as Record<string, unknown>;
    const row: PairRow = {
      reference: str((pair.reference as { id?: unknown })?.id),
      candidate: str((pair.candidate as { id?: unknown })?.id),
      status: str(pair.status),
      modes: [],
    };
    if (pair.status !== "compared") row.code = str((pair.outcome as { code?: unknown })?.code);
    const modes = pair.modes && typeof pair.modes === "object" ? (pair.modes as Record<string, Record<string, unknown>>) : {};
    for (const [mode, m] of Object.entries(modes)) {
      const shared = (m.containment as { candidateInReference?: unknown })?.candidateInReference;
      const reportable = (m.regionCounts as { reportable?: unknown })?.reportable;
      row.modes.push({
        mode,
        code: str((m.outcome as { code?: unknown })?.code),
        shared: isFraction(shared) ? { numerator: shared.numerator, denominator: shared.denominator } : null,
        passages: Number.isInteger(reportable) ? (reportable as number) : null,
      });
    }
    rows.push(row);
  }
  return { pairCount: pairs.length, rows };
}

export function rejectionOf(body: unknown): Rejection | undefined {
  const r = (body as { rejection?: { code?: unknown; side?: unknown } })?.rejection;
  if (!r || typeof r.code !== "string") return undefined;
  return typeof r.side === "string" ? { code: r.code, side: r.side } : { code: r.code };
}

/** Plain words for each engine outcome code in the report schema. Unknown codes get no words. */
export const OUTCOME_WORDS: Record<string, string> = {
  "match": "Shared passages found",
  "no-shared-fingerprints": "No shared fingerprints",
  "below-minimum-evidence": "Some shared fingerprints, too few to make a passage",
  "common-only": "Only fingerprints marked as common are shared",
  "ambiguous": "Not decided: the shared passages are ambiguous",
  "seed-limit-exceeded": "Not decided: too many shared fingerprints to process",
  "reference-extraction-error": "Not compared: the reference file could not be fingerprinted",
  "candidate-extraction-error": "Not compared: the candidate file could not be fingerprinted",
  "insufficient-tokens": "Not compared: a file is too short to fingerprint",
};
export function outcomeWords(code: string): string {
  return Object.prototype.hasOwnProperty.call(OUTCOME_WORDS, code) ? OUTCOME_WORDS[code] : "";
}

const SIDE_WORDS: Record<string, string> = {
  reference: "reference catalogue",
  candidate: "candidate catalogue",
  suppression: "suppression catalogue",
};
function side(rejection: Rejection, fallback: string) {
  return rejection.side && Object.prototype.hasOwnProperty.call(SIDE_WORDS, rejection.side) ? SIDE_WORDS[rejection.side] : fallback;
}

/**
 * Exactly one hint per rejection code in the report schema, and none for a code Shelf
 * does not know, so a hint is never shown for a code it was not written for.
 */
export const REJECTION_HINTS: Record<string, (r: Rejection) => string> = {
  "unsupported-comparison-config": () =>
    "The comparison configuration is not one this engine accepts. Check that you did not pick Fingerprint’s “exact configuration” file: that records how fingerprints were made, not how to compare them.",
  "mode-mismatch": () =>
    "The comparison configuration’s modes do not match the fingerprint channels in these catalogues. Use a comparison configuration made for the catalogues’ profile.",
  "malformed-catalogue": r =>
    `The ${side(r, "catalogue")} is not a valid catalogue file. Use the catalogue downloaded from Fingerprint, unchanged.`,
  "unsupported-catalogue": r =>
    `The ${side(r, "catalogue")} uses a catalogue version this engine does not support. Fingerprint the files again in Shelf.`,
  "unsupported-profile": r =>
    `The ${side(r, "catalogue")} uses a fingerprint profile this engine does not support. Fingerprint the files again in Shelf.`,
  "profile-mismatch": r =>
    `The ${side(r, "catalogue")} was made with a different profile from the reference catalogue (for example Go and Rust). Fingerprint both sets of files with the same profile.`,
  "config-mismatch": r =>
    `The ${side(r, "catalogue")} uses the same profile as the reference catalogue but different fingerprint settings. Fingerprint both sets of files with the same settings.`,
  "suppression-catalogue-mismatch": () =>
    "The comparison configuration needs a suppression catalogue, which Catalogue comparison cannot take. Use a comparison configuration that names none.",
};
export function rejectionHint(rejection: Rejection | undefined): string {
  if (!rejection || !Object.prototype.hasOwnProperty.call(REJECTION_HINTS, rejection.code)) return "";
  return REJECTION_HINTS[rejection.code](rejection);
}
