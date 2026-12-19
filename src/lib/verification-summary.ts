import type { VerificationResultJson } from "./types";

export interface VerificationRow {
  label: string;
  outcome: string;
  detail: string;
  tone: "ok" | "attention" | "neutral";
  /** Present on Key trust rows so the UI can show the full SHA-256 fingerprint and next steps (V2/V3). */
  trustKey?: {
    keyid: string;
    keySha256?: string;
    outcome: string;
  };
}

export interface SummarizeVerificationOptions {
  /**
   * Set when checking with a supplied file returned subject-mismatch or possession-mismatch
   * and the bundle itself was then verified without the file (V4).
   */
  fileMismatchCode?: string;
}

/** Presentation only. Unknown codes remain unestablished, never translated to success. */
export function summarizeVerification(
  result: VerificationResultJson,
  options?: SummarizeVerificationOptions,
) {
  const o = result.outcomes;
  const rows: VerificationRow[] = [];
  const add = (
    label: string,
    outcome: string,
    detail: string,
    tone: VerificationRow["tone"] = "neutral",
    trustKey?: VerificationRow["trustKey"],
  ) => rows.push({ label, outcome, detail, tone, ...(trustKey ? { trustKey } : {}) });

  const formatOk = o.envelope === "ok" && o.statement === "ok";
  add(
    "Statement format",
    formatOk ? "Accepted format" : "Format not established",
    "Checks the registration structure, not the truth of its claims.",
    formatOk ? "ok" : "attention",
  );

  if (!o.signatures.length) {
    add("Signature", "No signature result", "No valid signature has been established.", "attention");
  }
  for (const signature of o.signatures) {
    const suffix = o.signatures.length > 1 ? ` ${signature.index + 1}` : "";
    const valid = signature.outcome === "valid";
    add(
      `Signature${suffix}`,
      valid
        ? "Valid signature"
        : signature.outcome === "invalid"
          ? "Invalid signature"
          : "Signature not established",
      valid
        ? "The signature matches the supplied public key. This does not identify an author."
        : `Check the record and key material. Technical outcome: ${signature.outcome}.`,
      valid ? "ok" : "attention",
    );
    const trust = o.signerTrust.find((t) => t.index === signature.index)?.outcome ?? "";
    const labels: Record<string, string> = {
      trusted: "Trusted by local policy",
      untrusted: "Not trusted by local policy",
      disputed: "Key trust disputed",
      "not-evaluated": "Key trust not evaluated",
    };
    const trustOutcome = Object.hasOwn(labels, trust) ? labels[trust] : "Key trust not established";
    const trustDetail =
      trust === "untrusted"
        ? "You haven't told Shelf to trust this key. Ask the sender for their key fingerprint out of band and compare it below."
        : "Your local policy decides which keys to trust; this is separate from a valid signature.";
    add(
      `Key trust${suffix}`,
      trustOutcome,
      trustDetail,
      trust === "trusted" && valid ? "ok" : "neutral",
      { keyid: signature.keyid, keySha256: signature.keySha256, outcome: trust },
    );
  }

  const fileMismatchCode = options?.fileMismatchCode;
  const possessionDetails: string[] = [];

  if (!o.subjects.length) {
    add("Original file", "No file-check result", "No exact-byte match has been established.");
  }
  for (const subject of o.subjects) {
    const suffix = o.subjects.length > 1 ? ` ${subject.index + 1}` : "";
    const possession = o.possession.find((p) => p.index === subject.index)?.outcome;
    if (possession && possession !== "not-supplied") {
      possessionDetails.push(
        `File commitment${suffix}: ${
          possession === "match"
            ? "matches supplied bytes"
            : possession === "mismatch"
              ? "does not match supplied bytes"
              : possession
        }`,
      );
    }

    // V4: When the supplied file failed with subject-mismatch / possession-mismatch,
    // keep the check table visible and mark Original file as "Doesn't match".
    if (fileMismatchCode && subject.index === 0) {
      const isPossession = hasCode(fileMismatchCode, "possession-mismatch");
      add(
        `Original file${suffix}`,
        "Doesn't match",
        isPossession
          ? "The supplied file does not match the signed file commitment. Use the exact original file; changing even one byte changes its digest."
          : "The supplied bytes do not match the signed SHA-256 digest. Use the exact original file; changing even one byte changes its digest.",
        "attention",
      );
      continue;
    }

    const matched = subject.outcome === "match";
    const absent = subject.outcome === "not-supplied";
    const mismatched = subject.outcome === "mismatch" || possession === "mismatch";

    // V9: Fold File commitment into Original file rather than showing two redundant rows.
    if (mismatched) {
      add(
        `Original file${suffix}`,
        "Doesn't match",
        subject.outcome === "match" && possession === "mismatch"
          ? "The supplied bytes matched the SHA-256 digest, but did not match the signed file commitment."
          : "Use the exact original file; changing even one byte changes its digest.",
        "attention",
      );
    } else if (matched) {
      add(
        `Original file${suffix}`,
        "Exact bytes match",
        possession === "match"
          ? "The supplied bytes match the signed SHA-256 digest and salted file commitment."
          : "The supplied bytes match the signed SHA-256 digest.",
        "ok",
      );
    } else if (absent) {
      add(
        `Original file${suffix}`,
        "Not supplied (optional)",
        "Add the original file to check its bytes. The signature can be checked without it.",
        "neutral",
      );
    } else {
      add(
        `Original file${suffix}`,
        "Byte match not established",
        "Use the exact original file; changing even one byte changes its digest.",
        "attention",
      );
    }
  }

  const times = o.time ?? [];
  if (!times.length) {
    add("External time evidence", "No validated time result", "A claimed date is not a verified creation time.");
  }
  for (const time of times) {
    const label = times.length > 1 ? `External time evidence ${time.signatureIndex + 1}` : "External time evidence";
    if (result.simulated) {
      add(label, "Simulated result — not time proof", "Test evidence cannot establish an external time bound.");
    } else if (time.outcome === "quorum-met") {
      add(
        label,
        "Meets local time policy",
        `Establishes a bound for the signature, not content creation${time.notAfter ? `: no later than ${time.notAfter}` : "."}`,
        "ok",
      );
    } else if (time.outcome === "none-valid") {
      add(label, "No validated external time evidence", "A signed or claimed date does not prove when the content was created.");
    } else if (time.outcome === "below-quorum") {
      add(label, "Below local policy threshold", "The evidence does not meet the required number of independent time sources.");
    } else {
      add(label, "Time bound not established", `Technical outcome: ${time.outcome}. A claimed date is not a verified creation time.`);
    }
  }

  const allValid = formatOk && o.signatures.length > 0 && o.signatures.every((s) => s.outcome === "valid");
  const anyInvalid = o.signatures.some((s) => s.outcome === "invalid");
  const anyFailure =
    Boolean(fileMismatchCode) ||
    o.subjects.some((s) => s.outcome === "mismatch") ||
    o.possession.some((p) => p.outcome === "mismatch");
  const filesAbsent =
    !fileMismatchCode && o.subjects.length > 0 && o.subjects.every((s) => s.outcome === "not-supplied");
  const filesMatch =
    !fileMismatchCode &&
    o.subjects.length > 0 &&
    o.subjects.every((s) => s.outcome === "match") &&
    o.possession.every((p) => p.outcome === "match" || p.outcome === "not-supplied");
  const signatureWord = o.signatures.length > 1 ? "Signatures" : "Signature";
  const allTrusted =
    o.signatures.length > 0 &&
    o.signatures.every((s) => o.signerTrust.find((t) => t.index === s.index)?.outcome === "trusted");
  const keys = o.signatures.map((s) => s.keyid).filter(Boolean).join(", ");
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
  } else if (fileMismatchCode) {
    const mismatchInfo = describeVerificationError(fileMismatchCode);
    headline = mismatchInfo.headline;
    lead = mismatchInfo.detail;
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

  return { headline, lead, rows, possessionDetails };
}

const SIGNATURE_INVALID_DETAIL =
  "This record was changed after it was signed, or it was not signed by the key it names. Do not rely on it.";

export interface VerificationFailure {
  /** Short plain result, shown as the heading. */
  headline: string;
  /** One or two plain sentences on what it means. */
  detail: string;
  /** Plain-English explanation of the specific verifier code, shown beside the raw code (V5). */
  reasonSentence: string;
  /** The verifier's raw message, shown under Technical details. */
  code: string;
}

const hasCode = (message: string, code: string) =>
  new RegExp(`(^|[^a-z-])${code}([^a-z-]|$)`).test(message);

/** True when the verifier rejected the supplied file bytes as not matching the record (V4). */
export function isFileMismatchError(message: string): boolean {
  return hasCode(message, "subject-mismatch") || hasCode(message, "possession-mismatch");
}

const CODE_EXPLANATIONS: Array<{ match: (msg: string) => boolean; sentence: string }> = [
  {
    match: (m) => /not strict json|unexpected token|json/i.test(m),
    sentence: "This text is not valid JSON, so it cannot be a Traceweave record.",
  },
  {
    match: (m) => hasCode(m, "envelope-shape"),
    sentence: "This file has no signed envelope, so it isn't a Traceweave record.",
  },
  {
    match: (m) => hasCode(m, "bundle-version") || hasCode(m, "unsupported-bundle-version"),
    sentence: "This file uses an unsupported record bundle version.",
  },
  {
    match: (m) => hasCode(m, "payload-type") || hasCode(m, "unsupported-payload-type"),
    sentence: "The signed envelope does not contain an in-toto registration statement.",
  },
  {
    match: (m) => hasCode(m, "payload-encoding") || hasCode(m, "invalid-base64"),
    sentence: "The signed payload inside this file is not valid Base64.",
  },
  {
    match: (m) =>
      hasCode(m, "statement-shape") ||
      hasCode(m, "predicate-shape") ||
      hasCode(m, "invalid-statement"),
    sentence: "The statement inside this file is missing required Traceweave registration fields.",
  },
  {
    match: (m) => hasCode(m, "subject-name") || hasCode(m, "invalid-subject"),
    sentence: "The file name recorded inside this registration does not match the required format.",
  },
  {
    match: (m) => hasCode(m, "signature-missing") || hasCode(m, "no-signatures"),
    sentence: "This record contains no signature.",
  },
  {
    match: (m) => hasCode(m, "key-missing") || hasCode(m, "unknown-key") || hasCode(m, "public-key"),
    sentence: "The public key needed to check the signature is missing or malformed.",
  },
  {
    match: (m) => hasCode(m, "tsa-signature-invalid") || hasCode(m, "time-evidence"),
    sentence: "The external time evidence attached to this record could not be verified.",
  },
  {
    match: (m) => hasCode(m, "simulated-not-allowed") || hasCode(m, "simulated-time"),
    sentence: "This record contains simulated time test data, which is rejected in normal verification.",
  },
  {
    match: (m) => hasCode(m, "result-mismatch"),
    sentence: "This file does not have the structure of a valid Traceweave record.",
  },
];

/** Presentation only: a verifier failure is a result, not an input error. */
export function describeVerificationError(message: string): VerificationFailure {
  if (hasCode(message, "signature-invalid") || hasCode(message, "invalid-signature")) {
    return {
      headline: "The signature does not match",
      detail: SIGNATURE_INVALID_DETAIL,
      reasonSentence: "The cryptographic signature did not verify against the record payload and public key.",
      code: message,
    };
  }
  if (hasCode(message, "subject-mismatch")) {
    return {
      headline: "The file does not match this record",
      detail:
        "The supplied file does not match this registration. Choose the exact original file, or clear it to check the record without a file.",
      reasonSentence: "The SHA-256 hash of the supplied file does not match the hash recorded in this record.",
      code: message,
    };
  }
  if (hasCode(message, "possession-mismatch")) {
    return {
      headline: "The file does not match this record",
      detail:
        "The supplied file does not match the signed file commitment. Choose the exact original file, or clear it to check the record without a file.",
      reasonSentence: "The supplied file does not match the record's salted file commitment.",
      code: message,
    };
  }
  // Shelf itself could not run the check (assets failed to load, or another job holds the engine).
  // That says nothing about the record, so it must not read as a damaged record.
  if (message.startsWith("Another core job is active")) {
    return {
      headline: "The check did not start",
      detail:
        "Another check is still running in Shelf. Cancel it or wait for it to finish, then try again. This record has not been checked.",
      reasonSentence: "Another engine job is currently holding the verifier.",
      code: message,
    };
  }
  if (
    message.startsWith("Worker or engine assets failed") ||
    message.startsWith("Core job failed to start")
  ) {
    return {
      headline: "The check could not run",
      detail:
        "Shelf could not load its verifier in this browser, so this record has not been checked. Reload the page and try again.",
      reasonSentence: "The browser could not load the local WebAssembly verifier assets.",
      code: message,
    };
  }

  const mapped = CODE_EXPLANATIONS.find((entry) => entry.match(message));
  if (mapped) {
    return {
      headline: "This record could not be checked",
      detail: `${mapped.sentence} Do not rely on it.`,
      reasonSentence: mapped.sentence,
      code: message,
    };
  }

  return {
    headline: "This record could not be checked",
    detail:
      "The file is not a complete Traceweave record, or it is damaged. Do not rely on it. The exact reason is under Technical details.",
    reasonSentence: "The verifier rejected this input as an invalid or incomplete record.",
    code: message,
  };
}

/** Kept for callers that need only the sentence. */
export function explainVerificationError(message: string): string {
  return describeVerificationError(message).detail;
}
