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
  const anyFailure = o.subjects.some(s => s.outcome === "mismatch") || o.possession.some(p => p.outcome === "mismatch");
  const filesAbsent = o.subjects.length > 0 && o.subjects.every(s => s.outcome === "not-supplied");
  const signatureWord = o.signatures.length > 1 ? "Signatures" : "Signature";
  const headline = !allValid ? "Signature validity not established" : anyFailure ? `${signatureWord} valid; file checks need attention` : filesAbsent ? `${signatureWord} valid; original file not checked` : `${signatureWord} valid; review the file and trust checks`;
  return {headline: result.simulated ? "Simulated verification — not external proof" : headline, rows};
}

export function explainVerificationError(message: string): string {
  if (message === "subject-mismatch") return "The supplied file does not match this registration. Choose the exact original file, or clear it to check the bundle without a file.";
  if (message === "possession-mismatch") return "The supplied file does not match the signed file commitment. Choose the exact original file, or clear it to check the bundle without a file.";
  return "This registration could not be checked. Use a complete draft-5 registration bundle and review the error details before trying again.";
}
