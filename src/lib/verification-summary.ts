import type { VerificationResultJson } from "./types";
export interface VerificationRow { label: string; outcome: string; detail: string; tone: "ok" | "attention" | "neutral" }
/** Presentation only. Unknown codes remain unestablished, never translated to success. */
export function summarizeVerification(result: VerificationResultJson) {
  const o = result.outcomes;
  const rows: VerificationRow[] = [];
  const add = (label: string, outcome: string, detail: string, tone: VerificationRow["tone"] = "neutral") => rows.push({label,outcome,detail,tone});
  const formatOk = o.envelope === "ok" && o.statement === "ok";
  add("Statement format", formatOk ? "Accepted format" : "Format not established", "Checks the registration structure, not the truth of its claims.", formatOk ? "ok" : "attention");
  if (!o.signatures.length) add("Signature", "No signature result", "No valid signature has been established.", "attention");
  for (const signature of o.signatures) {
    const suffix = o.signatures.length > 1 ? ` ${signature.index + 1}` : "";
    const valid = signature.outcome === "valid";
    add(`Signature${suffix}`, valid ? "Valid signature" : signature.outcome === "invalid" ? "Invalid signature" : "Signature not established",
      valid ? "The signature matches the supplied public key. This does not identify an author." : `Check the bundle and key material. Technical outcome: ${signature.outcome}.`, valid ? "ok" : "attention");
    const trust = o.signerTrust.find(t => t.index === signature.index)?.outcome;
    const labels: Record<string, string> = {trusted:"Trusted by local policy",untrusted:"Not trusted by local policy",disputed:"Key trust disputed","not-evaluated":"Key trust not evaluated"};
    add(`Key trust${suffix}`, Object.hasOwn(labels, trust ?? "") ? labels[trust ?? ""] : "Key trust not established", "Your local policy decides which keys to trust; this is separate from a valid signature.", trust === "trusted" && valid ? "ok" : "neutral");
  }
  if (!o.subjects.length) add("Original file", "No file-check result", "No exact-byte match has been established.");
  for (const subject of o.subjects) {
    const suffix = o.subjects.length > 1 ? ` ${subject.index + 1}` : "";
    const matched = subject.outcome === "match", absent = subject.outcome === "not-supplied";
    add(`Original file${suffix}`, matched ? "Exact bytes match" : absent ? "Not supplied (optional)" : subject.outcome === "mismatch" ? "Different bytes" : "Byte match not established",
      absent ? "Add the original file to check its bytes. The signature can be checked without it." : matched ? "The supplied bytes match the signed SHA-256 digest." : "Use the exact original file; changing even one byte changes its digest.", matched ? "ok" : absent ? "neutral" : "attention");
    const possession = o.possession.find(p => p.index === subject.index)?.outcome;
    if (!absent || (possession && possession !== "not-supplied")) add(`File commitment${suffix}`, possession === "match" ? "Matches supplied bytes" : possession === "not-supplied" ? "No file supplied" : possession === "mismatch" ? "Does not match" : "Not established",
      "Checks the signed salted commitment against supplied bytes, not who created or held the work at a particular time.", possession === "match" ? "ok" : possession === "mismatch" ? "attention" : "neutral");
  }
  const times = o.time ?? [];
  if (!times.length) add("External time evidence", "No validated time result", "A claimed date is not a verified creation time.");
  for (const time of times) {
    const label = times.length > 1 ? `External time evidence ${time.signatureIndex + 1}` : "External time evidence";
    if (result.simulated) add(label, "Simulated result — not time proof", "Test evidence cannot establish an external time bound.");
    else if (time.outcome === "quorum-met") add(label, "Meets local time policy", `Establishes a bound for the signature, not content creation${time.notAfter ? `: no later than ${time.notAfter}` : "."}`, "ok");
    else if (time.outcome === "none-valid") add(label, "No validated external time evidence", "A signed or claimed date does not prove when the content was created.");
    else if (time.outcome === "below-quorum") add(label, "Below local policy threshold", "The evidence does not meet the required number of independent time sources.");
    else add(label, "Time bound not established", `Technical outcome: ${time.outcome}. A claimed date is not a verified creation time.`);
  }
  const allValid = formatOk && o.signatures.length > 0 && o.signatures.every(s => s.outcome === "valid");
  const anyInvalid = o.signatures.some(s => s.outcome === "invalid");
  const anyFailure = o.subjects.some(s => s.outcome === "mismatch") || o.possession.some(p => p.outcome === "mismatch");
  const filesAbsent = o.subjects.length > 0 && o.subjects.every(s => s.outcome === "not-supplied");
  const filesMatch = o.subjects.length > 0 && o.subjects.every(s => s.outcome === "match") &&
    o.possession.every(p => p.outcome === "match" || p.outcome === "not-supplied");
  const signatureWord = o.signatures.length > 1 ? "Signatures" : "Signature";
  const allTrusted = o.signatures.length > 0 && o.signatures.every(s => o.signerTrust.find(t => t.index === s.index)?.outcome === "trusted");
  const keys = o.signatures.map(s => s.keyid).filter(Boolean).join(", ");
  const keyPhrase = keys ? ` by key ${keys}` : "";
  const trustPhrase = allTrusted ? "your browser trusts that key" : "your browser does not trust that key yet";
  let headline: string;
  let lead: string;
  if (anyInvalid) {
    headline = "The signature does not match";
    lead = SIGNATURE_INVALID_DETAIL;
  } else if (!allValid) {
    headline = "Signature validity not established";
    lead = "This record could not be confirmed as signed. Do not rely on it.";
  } else if (anyFailure) {
    headline = `${signatureWord} valid; file checks need attention`;
    lead = "The record is signed, but the file you added is not the one it names.";
  } else if (filesAbsent) {
    headline = `${signatureWord} valid; original file not checked`;
    lead = `This record was signed${keyPhrase}; ${trustPhrase}. Add the original file to check it matches. Time not proved.`;
  } else if (filesMatch) {
    headline = `${signatureWord} valid and file matches`;
    lead = `This exact file was signed${keyPhrase}; ${trustPhrase}. Time not proved.`;
  } else {
    headline = `${signatureWord} valid; review the file checks`;
    lead = "The record is signed, but a file check could not be completed. See the rows below.";
  }
  // Simulated time only qualifies a positive result; a failed signature or file check keeps its own headline.
  if (result.simulated && allValid && !anyInvalid && !anyFailure) {
    headline = "Simulated verification — not external proof";
    lead = "Simulated time fixtures were allowed for testing. This result is not external time proof.";
  }
  return {headline, lead, rows};
}

const SIGNATURE_INVALID_DETAIL = "This bundle was changed after it was signed, or it was not signed by the key it names. Do not rely on it.";

export interface VerificationFailure {
  /** Short plain result, shown as the heading. */
  headline: string;
  /** One or two plain sentences on what it means. */
  detail: string;
  /** The verifier's raw message, shown under Technical details. */
  code: string;
}

const hasCode = (message: string, code: string) => new RegExp(`(^|[^a-z-])${code}([^a-z-]|$)`).test(message);

/** Presentation only: a verifier failure is a result, not an input error. */
export function describeVerificationError(message: string): VerificationFailure {
  if (hasCode(message, "signature-invalid") || hasCode(message, "invalid-signature")) {
    return {headline: "The signature does not match", detail: SIGNATURE_INVALID_DETAIL, code: message};
  }
  if (hasCode(message, "subject-mismatch")) {
    return {headline: "The file does not match this record", detail: "The supplied file does not match this registration. Choose the exact original file, or clear it to check the bundle without a file.", code: message};
  }
  if (hasCode(message, "possession-mismatch")) {
    return {headline: "The file does not match this record", detail: "The supplied file does not match the signed file commitment. Choose the exact original file, or clear it to check the bundle without a file.", code: message};
  }
  // Shelf itself could not run the check (assets failed to load, or another job holds the engine).
  // That says nothing about the record, so it must not read as a damaged record.
  if (message.startsWith("Another core job is active")) {
    return {headline: "The check did not start", detail: "Another check is still running in Shelf. Cancel it or wait for it to finish, then try again. This record has not been checked.", code: message};
  }
  if (message.startsWith("Worker or engine assets failed") || message.startsWith("Core job failed to start")) {
    return {headline: "The check could not run", detail: "Shelf could not load its verifier in this browser, so this record has not been checked. Reload the page and try again.", code: message};
  }
  return {headline: "This record could not be checked", detail: "The file is not a complete Traceweave record, or it is damaged. Do not rely on it. The exact reason is under Technical details.", code: message};
}

/** Kept for callers that need only the sentence. */
export function explainVerificationError(message: string): string {
  return describeVerificationError(message).detail;
}
