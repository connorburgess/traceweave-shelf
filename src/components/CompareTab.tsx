"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  COMPARE_NAME_REGEX,
  COMPARE_TEXT_LIMIT,
  utf8ByteLength,
} from "@/lib/input-limits";
import type { CompareBodyJson, CompareProfileId, CompareRegion } from "@/lib/types";
import { COMPARE_PROFILES } from "@/lib/wasm";
import type { OfflineCompareInput, OfflineCompareOutput } from "@/lib/wasm";
import type { CoreJobLease } from "@/lib/core-job";
import { moveFocus, useCoreJob } from "@/lib/use-core-job";
import { ArrowUpRightIcon } from "./Icons";
import { DraftBadge, MatchingNote } from "./MatchingNote";

const PROFILE_ORDER: CompareProfileId[] = [
  "text-plain",
  "go-tokens",
  "rs-tokens",
  "ts-tokens",
  "py-tokens",
];

/** Plain language names; the profile id is shown in the technical report. */
export const PROFILE_NAMES: Record<CompareProfileId, string> = {
  "text-plain": "Plain text",
  "go-tokens": "Go",
  "rs-tokens": "Rust",
  "ts-tokens": "TypeScript",
  "py-tokens": "Python",
};

const DEFAULT_PROFILE: CompareProfileId = "text-plain";

/**
 * One plain name and one-line meaning per comparison channel, the same for every
 * profile that uses it. Meanings follow the extraction contract (exact, normalized)
 * and the text profile (folded, skeleton). In plain text, spacing and punctuation
 * separate words on every channel.
 */
export const CHANNELS: Record<string, { name: string; meaning: string }> = {
  exact: {
    name: "Exact wording",
    meaning: "the same words or code, spelled exactly the same, capitals included. Spacing and line breaks don\u2019t matter.",
  },
  normalized: {
    name: "With names ignored",
    meaning: "the same code structure, with every name, number and quoted string treated as a blank, so renaming doesn\u2019t hide it.",
  },
  folded: {
    name: "Ignoring capitals",
    meaning: "the same words, ignoring capitals, invisible characters and typographic variants such as ligatures or full-width letters.",
  },
  skeleton: {
    name: "Lookalike letters merged",
    meaning: "as Ignoring capitals, and letters that look alike count as one, such as Cyrillic \u201c\u0430\u201d and Latin \u201ca\u201d. Unrelated words can occasionally match.",
  },
};

/** Plain name for a comparison channel. */
export function modeLabel(mode: string): string {
  return CHANNELS[mode]?.name ?? `The ${mode} channel`;
}

/** What the plain words in the result mean; shown under the result. */
export const RESULT_WORDS = {
  reportable: { name: "Strong enough to report", meaning: "a shared passage long enough to count as evidence of overlap." },
  short: { name: "Too short to count", meaning: "a shared passage below the minimum evidence; shown for context only." },
};

/** One-line meaning of each outcome and region code the engine reports; shown in the technical report. */
export const OUTCOME_MEANINGS: Record<string, string> = {
  match: "the texts share passages strong enough to report.",
  ambiguous: "parts match but in a different order or more than once; read the highlights.",
  "no-shared-fingerprints": "nothing in common was found on this channel.",
  reportable: "a shared passage long enough to count.",
  "below-minimum-evidence": "a shared passage too short to count.",
};

export interface CompareModeSummary {
  mode: string;
  label: string;
  outcome: string;
  /** Visible passages that contain at least one reportable region. */
  reportable: number;
  /** Visible passages made only of regions too short to count. */
  belowMinimum: number;
  /** Regions the engine listed, before joining. */
  total: number;
  sentence: string;
}

export interface CompareSummary {
  headline: string;
  reportable: number;
  modes: CompareModeSummary[];
}

function passages(n: number) {
  return `${n} ${n === 1 ? "passage" : "passages"}`;
}

type Side = "reference" | "candidate";
type ByteSpan = [number, number];

/** A run of highlighted text: engine regions that overlap, touch or are separated only by white space. */
export interface Passage {
  start: number;
  end: number;
  kind: "reportable" | "short";
  /** Byte spans of the reportable regions inside it. */
  strong: ByteSpan[];
}

function validSpan(span: unknown, length: number): span is ByteSpan {
  if (!Array.isArray(span) || span.length !== 2) return false;
  const [a, b] = span;
  return Number.isInteger(a) && Number.isInteger(b) && a >= 0 && a <= b && (length < 0 || b <= length);
}

/**
 * Display only: joins the engine's regions on one side into the passages a reader
 * sees. Regions join when their byte spans overlap or touch, or (when the text is
 * given) when only white space lies between them. The engine's regions and the
 * technical report are not changed.
 */
export function groupPassages(regions: CompareRegion[], side: Side, bytes?: Uint8Array): Passage[] {
  const length = bytes ? bytes.length : -1;
  const spans = regions
    .map((r) => ({ span: side === "reference" ? r.referenceSpan : r.candidateSpan, strong: r.status === "reportable" }))
    .filter((r): r is { span: ByteSpan; strong: boolean } => validSpan(r.span, length) && r.span[1] > r.span[0])
    .sort((x, y) => x.span[0] - y.span[0] || x.span[1] - y.span[1]);
  const onlySpace = (a: number, b: number) => {
    if (!bytes) return false;
    for (let i = a; i < b; i++) {
      const c = bytes[i];
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d && c !== 0x0c) return false;
    }
    return true;
  };
  const out: Passage[] = [];
  for (const { span, strong } of spans) {
    const last = out[out.length - 1];
    if (last && (span[0] <= last.end || onlySpace(last.end, span[0]))) {
      last.end = Math.max(last.end, span[1]);
      if (strong) {
        last.strong.push(span);
        last.kind = "reportable";
      }
    } else {
      out.push({ start: span[0], end: span[1], kind: strong ? "reportable" : "short", strong: strong ? [span] : [] });
    }
  }
  return out;
}

/** Region statuses the summary counts and the highlights show; any other status is listed as "other". */
function isCounted(r: CompareRegion) {
  return r.status === "reportable" || r.status === "below-minimum-evidence";
}

function countPassages(list: Passage[]) {
  const reportable = list.filter((p) => p.kind === "reportable").length;
  return { reportable, short: list.length - reportable };
}

/**
 * Plain reading of a comparison report body. Uses only fields the engine
 * already returned: pair outcomes and the status of each listed region.
 * Passage counts are what the highlights show: regions are joined per side as in
 * groupPassages, using the compared texts when given.
 */
export function summarizeCompare(
  body: CompareBodyJson,
  order?: string[],
  texts?: { reference: string; candidate: string },
): CompareSummary {
  const pair = body.pairs?.[0];
  if ((body.status !== "compared" && body.status !== "ok") || !pair) {
    return {
      headline: body.rejection
        ? "These inputs could not be compared. The reason is in the technical report."
        : "This comparison produced no result for the two texts.",
      reportable: 0,
      modes: [],
    };
  }
  const encoder = new TextEncoder();
  const bytes = texts && { reference: encoder.encode(texts.reference), candidate: encoder.encode(texts.candidate) };
  const names = (order ?? body.comparison?.modes ?? Object.keys(pair.modes ?? {})).filter(
    (m) => pair.modes?.[m],
  );
  const describe = (c: { reportable: number; short: number }, other: number) => {
    const parts = [`${passages(c.reportable)} strong enough to report`];
    if (c.short > 0) parts.push(`${c.short} more too short to count`);
    if (other > 0) parts.push(`${other} other listed`);
    return parts.join(", ");
  };
  const modes = names.map((mode): CompareModeSummary => {
    const m = pair.modes![mode];
    const regions = m.regions ?? [];
    const known = regions.filter(isCounted);
    const other = regions.length - known.length;
    const ref = countPassages(groupPassages(known, "reference", bytes?.reference));
    const cand = countPassages(groupPassages(known, "candidate", bytes?.candidate));
    const label = modeLabel(mode);
    const same = ref.reportable === cand.reportable && ref.short === cand.short;
    let sentence = same
      ? `${label}: ${describe(ref, other)}.`
      : `${label}: in the reference, ${describe(ref, other)}; in the candidate, ${describe(cand, 0)}.`;
    if (m.outcome.code === "ambiguous") sentence += " Some parts match in a different order or more than once.";
    return {
      mode,
      label,
      outcome: m.outcome.code,
      reportable: ref.reportable,
      belowMinimum: ref.short,
      total: regions.length,
      sentence,
    };
  });
  const reportable = modes.reduce((n, m) => n + m.reportable, 0);
  const total = modes.reduce((n, m) => n + m.total, 0);
  const headline =
    reportable > 0
      ? "These two texts share passages strong enough to report."
      : total > 0
        ? "These two texts share only short overlaps, too small to report."
        : "No shared passages were found.";
  return { headline, reportable, modes };
}

export type PassageSegment =
  | { text: string; kind: null }
  | { text: string; kind: "reportable" | "short"; parts: Array<{ text: string; strong: boolean }> };

/**
 * Splits text into plain runs and one segment per visible passage (groupPassages),
 * by the engine's UTF-8 byte spans. Inside a passage, parts covered by a reportable
 * region are marked strong.
 */
export function regionSegments(text: string, regions: CompareRegion[], side: Side): PassageSegment[] {
  regions = regions.filter(isCounted);
  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const slice = (a: number, b: number) => decoder.decode(bytes.subarray(a, b));
  try {
    const out: PassageSegment[] = [];
    let at = 0;
    for (const p of groupPassages(regions, side, bytes)) {
      if (p.start > at) out.push({ text: slice(at, p.start), kind: null });
      const points = new Set([p.start, p.end]);
      for (const [a, b] of p.strong) {
        points.add(a);
        points.add(b);
      }
      const ordered = [...points].sort((a, b) => a - b);
      const parts: Array<{ text: string; strong: boolean }> = [];
      for (let i = 0; i < ordered.length - 1; i++) {
        const [a, b] = [ordered[i], ordered[i + 1]];
        const strong = p.strong.some(([x, y]) => x <= a && b <= y);
        const prev = parts[parts.length - 1];
        if (prev && prev.strong === strong) prev.text += slice(a, b);
        else parts.push({ text: slice(a, b), strong });
      }
      out.push({ text: parts.map((x) => x.text).join(""), kind: p.kind, parts });
      at = p.end;
    }
    if (at < bytes.length) out.push({ text: slice(at, bytes.length), kind: null });
    return out;
  } catch {
    return [{ text, kind: null }];
  }
}

const passageStyles: Record<"reportable" | "short", React.CSSProperties> = {
  reportable: { background: "var(--tw-caution-bg)", color: "var(--tw-caution)", borderRadius: "2px" },
  short: { background: "var(--tw-surface-raised)", color: "inherit", outline: "1px dashed var(--tw-border-strong)" },
};
const strongStyle: React.CSSProperties = { textDecoration: "underline", textUnderlineOffset: "0.2em" };

const preStyle: React.CSSProperties = {
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
  maxHeight: "24rem",
  overflow: "auto",
  margin: 0,
  padding: "0.75rem",
  background: "var(--tw-surface)",
  border: "1px solid var(--tw-border)",
  borderRadius: "var(--tw-radius-md)",
  fontFamily: "var(--tw-font-mono)",
  fontSize: "0.78rem",
};

/** Hex SHA-256 of bytes via Web Crypto, or null where it is unavailable. */
async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  const subtle = (globalThis as { crypto?: Crypto }).crypto?.subtle;
  if (!subtle) return null;
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function CompareTab({ lease }: { lease: CoreJobLease }) {
  // Starts empty on Plain text. Choosing a language never changes either text box;
  // samples load only through "Try a sample".
  const [profileId, setProfileId] = useState<CompareProfileId>(DEFAULT_PROFILE);
  const [refName, setRefName] = useState("");
  const [refText, setRefText] = useState("");
  const [candName, setCandName] = useState("");
  const [candText, setCandText] = useState("");
  const [confirmSample, setConfirmSample] = useState(false);
  // The engine runs in a worker under the app's job lease: one job at a time,
  // Cancel, stale results ignored, and cancelled on tab change or unmount.
  const { busy: running, startButton, cancelButton, statusMessage, status, setStatus, invalidate, run } = useCoreJob(lease, "");
  const resultPanel = useRef<HTMLDivElement>(null);
  const sampleButton = useRef<HTMLButtonElement>(null);
  const sampleQuestion = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReportState] = useState<OfflineCompareOutput | null>(null);
  const currentReport = useRef<OfflineCompareOutput | null>(null);
  // The engine's report body bytes for the shown report, once they hash to its bodySha256.
  const [download, setDownload] = useState<{ report: OfflineCompareOutput; bytes: Uint8Array | null } | null>(null);
  // The exact texts the shown report was computed from, for highlighting.
  const [compared, setCompared] = useState<{ ref: string; cand: string } | null>(null);
  const [highlightMode, setHighlightMode] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const spec = COMPARE_PROFILES[profileId];
  const profileName = PROFILE_NAMES[profileId];
  const refBytes = useMemo(() => utf8ByteLength(refText), [refText]);
  const candBytes = useMemo(() => utf8ByteLength(candText), [candText]);

  function setReport(value: OfflineCompareOutput | null) {
    currentReport.current = value;
    setReportState(value);
    setDownload(null);
    if (!value) return;
    // The download is the engine's canonical body. The worker returns it parsed, so
    // re-encode it and offer it only if it hashes to the engine's own bodySha256.
    const bytes = new TextEncoder().encode(JSON.stringify(value.body));
    sha256Hex(bytes).then(
      (hex) => {
        if (!mounted.current || currentReport.current !== value) return;
        setDownload({ report: value, bytes: hex === value.bodySha256 ? bytes : null });
      },
      () => {
        if (mounted.current && currentReport.current === value) setDownload({ report: value, bytes: null });
      },
    );
  }

  const handleSelectProfile = (nextId: CompareProfileId) => {
    if (nextId === profileId) return;
    // A running job belongs to the previous profile; its result must not appear.
    invalidate();
    setProfileId(nextId);
    setConfirmSample(false);
    setReport(null);
    setError(null);
    setStatus("");
  };

  const isUntouched =
    (!refText.trim() && !candText.trim()) ||
    Object.values(COMPARE_PROFILES).some((p) => p.sampleRef === refText && p.sampleCand === candText);

  const closeSampleQuestion = () => {
    moveFocus(sampleQuestion.current, sampleButton.current);
    setConfirmSample(false);
  };

  const loadSample = () => {
    setRefName(spec.sampleRefName);
    setRefText(spec.sampleRef);
    setCandName(spec.sampleCandName);
    setCandText(spec.sampleCand);
    closeSampleQuestion();
    setError(null);
  };

  const handleTrySample = () => {
    if (isUntouched) loadSample();
    else setConfirmSample(true);
  };

  const handleRunCompare = () => {
    if (running) return;
    setError(null);
    setStatus("");
    if (!refText.trim() || !candText.trim()) {
      setError("Provide both a Reference and a Candidate input to compare.");
      return;
    }
    if (refBytes > COMPARE_TEXT_LIMIT) {
      setError(
        `Reference input exceeds the ${COMPARE_TEXT_LIMIT.toLocaleString("en-US")}-byte limit (${refBytes.toLocaleString("en-US")} UTF-8 bytes). Shorten the input before comparing.`,
      );
      return;
    }
    if (candBytes > COMPARE_TEXT_LIMIT) {
      setError(
        `Candidate input exceeds the ${COMPARE_TEXT_LIMIT.toLocaleString("en-US")}-byte limit (${candBytes.toLocaleString("en-US")} UTF-8 bytes). Shorten the input before comparing.`,
      );
      return;
    }
    const cleanRefName = refName.trim() || "reference";
    const cleanCandName = candName.trim() || "candidate";
    if (!COMPARE_NAME_REGEX.test(cleanRefName)) {
      setError(
        "Reference name must be 1–64 lowercase ASCII letters, digits, dots, underscores, or hyphens, starting with a letter or digit.",
      );
      return;
    }
    if (!COMPARE_NAME_REGEX.test(cleanCandName)) {
      setError(
        "Candidate name must be 1–64 lowercase ASCII letters, digits, dots, underscores, or hyphens, starting with a letter or digit.",
      );
      return;
    }
    const input: OfflineCompareInput = {
      profileId,
      referenceName: cleanRefName,
      referenceText: refText,
      candidateName: cleanCandName,
      candidateText: candText,
    };
    const ranOn = { ref: refText, cand: candText };
    run<OfflineCompareOutput>(
      () => new Worker(new URL("../workers/text-compare.worker.ts", import.meta.url), { type: "module" }),
      { ...input },
      (out) => {
        setReport(out);
        setCompared(ranOn);
        setHighlightMode(null);
        setStatus("Comparison finished. The result is below.");
      },
      (message) => {
        moveFocus(resultPanel.current, statusMessage.current);
        setReport(null);
        setError(message);
        setStatus("No result from this comparison.");
      },
      () => setStatus("Comparing the two texts…"),
    );
  };

  const handleCancel = () => {
    invalidate();
    setStatus("Cancelled. That comparison produced no result.");
  };

  const handleDownload = () => {
    const value = currentReport.current;
    if (!value || !download?.bytes || download.report !== value) return;
    const url = URL.createObjectURL(new Blob([download.bytes as BlobPart], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "comparison.body.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const pair = report?.body.pairs?.[0];
  const modes = report?.body.comparison?.modes ?? spec.channels;
  const summary = report
    ? summarizeCompare(report.body, modes, compared ? { reference: compared.ref, candidate: compared.cand } : undefined)
    : null;
  const shownMode =
    summary && summary.modes.length
      ? (summary.modes.find((m) => m.mode === highlightMode) ??
          summary.modes.find((m) => m.reportable > 0) ??
          summary.modes[0]).mode
      : null;
  const shownRegions = (shownMode && pair?.modes?.[shownMode]?.regions) || [];
  const resultWords = summary
    ? [
        ...summary.modes.filter((m) => CHANNELS[m.mode]).map((m) => ({ key: m.mode, ...CHANNELS[m.mode] })),
        ...(summary.modes.some((m) => m.reportable > 0) ? [{ key: "reportable", ...RESULT_WORDS.reportable }] : []),
        ...(summary.modes.some((m) => m.belowMinimum > 0) ? [{ key: "short", ...RESULT_WORDS.short }] : []),
      ]
    : [];
  const outcomeCodes = summary
    ? Array.from(new Set(summary.modes.map((m) => m.outcome).concat(
        summary.modes.flatMap((m) => (pair?.modes?.[m.mode]?.regions ?? []).map((r) => r.status)),
      ))).filter((w) => OUTCOME_MEANINGS[w])
    : [];

  const editor = (
    side: "ref" | "cand",
    title: string,
    fallbackName: string,
    name: string,
    setName: (v: string) => void,
    text: string,
    setText: (v: string) => void,
    bytes: number,
  ) => (
    <div className="panel">
      <label htmlFor={`cmp-${side}`} className="field-label">
        {title}
      </label>
      <textarea
        id={`cmp-${side}`}
        className="textarea mono"
        style={{ minHeight: "230px", fontSize: "0.8rem" }}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (error) setError(null);
        }}
      />
      <span className="field-hint">{bytes > COMPARE_TEXT_LIMIT ? "Over the 1 MB limit" : "Up to 1 MB"}</span>
      <label htmlFor={`cmp-${side}-name`} className="field-label" style={{ marginTop: "0.75rem" }}>
        Name <span style={{ fontWeight: 400, color: "var(--tw-text-muted)" }}>(optional, shown in the report)</span>
      </label>
      <input
        id={`cmp-${side}-name`}
        type="text"
        className="input mono"
        aria-label={`${title} name (optional, shown in the report)`}
        aria-describedby={`cmp-${side}-name-hint`}
        placeholder={fallbackName}
        autoComplete="off"
        spellCheck={false}
        style={{ width: "100%", maxWidth: "20rem", padding: "0.28rem 0.5rem", fontSize: "0.78rem" }}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          if (error) setError(null);
        }}
      />
      <span className="field-hint" id={`cmp-${side}-name-hint`}>
        Left empty, the report uses &ldquo;{fallbackName}&rdquo;. Lowercase letters, digits, dots, hyphens and
        underscores; no spaces.
      </span>
    </div>
  );

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="section-title">
            Compare text
            <DraftBadge />
          </h1>
          <p className="section-lead">
            Paste two texts or two pieces of code to see which passages they share. The comparison runs in this
            browser. No text to hand? Use &ldquo;Try a sample&rdquo;.
          </p>
        </div>
      </div>

      {/* Language selector */}
      <div className="panel-muted" style={{ marginBottom: "1.15rem" }}>
        <div className="field-label" id="cmp-language-label">
          Language of both inputs
        </div>
        <div style={{ display: "flex", gap: "0.75rem", alignItems: "center", flexWrap: "wrap" }}>
          <div className="filter-pills" role="group" aria-labelledby="cmp-language-label">
            {PROFILE_ORDER.map((id) => (
              <button
                key={id}
                type="button"
                className="filter-btn"
                aria-pressed={profileId === id}
                onClick={() => handleSelectProfile(id)}
              >
                {PROFILE_NAMES[id]}
              </button>
            ))}
          </div>
          <button ref={sampleButton} type="button" className="btn btn-sm" onClick={handleTrySample} aria-describedby="cmp-sample-hint">
            Try a sample
          </button>
        </div>
        <div id="cmp-sample-hint" style={{ marginTop: "0.5rem", fontSize: "0.84rem", color: "var(--tw-text-muted)" }}>
          Changing the language keeps your text. &ldquo;Try a sample&rdquo; fills both boxes with a {profileName}{" "}
          example.
        </div>
        {confirmSample && (
          <div
            ref={sampleQuestion}
            role="group"
            aria-label="Replace your text with the sample?"
            style={{ marginTop: "0.65rem", display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap", fontSize: "0.86rem" }}
          >
            <span>This replaces the text in both boxes with the {profileName} sample.</span>
            <button type="button" className="btn btn-sm" onClick={loadSample}>
              Replace with sample
            </button>
            <button type="button" className="btn btn-sm btn-ghost" onClick={closeSampleQuestion}>
              Keep my text
            </button>
          </div>
        )}
      </div>

      {/* Reference vs Candidate inputs */}
      <div className="workbench-grid" style={{ marginBottom: "1rem" }}>
        {editor("ref", "Reference", "reference", refName, setRefName, refText, setRefText, refBytes)}
        {editor("cand", "Candidate", "candidate", candName, setCandName, candText, setCandText, candBytes)}
      </div>

      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "1.25rem" }}>
        <button
          ref={startButton}
          type="button"
          className="btn btn-primary"
          disabled={running || !refText.trim() || !candText.trim()}
          onClick={handleRunCompare}
        >
          {running ? "Comparing locally…" : "Run offline comparison"}
          <ArrowUpRightIcon size={14} />
        </button>
        <button
          ref={cancelButton}
          type="button"
          className="btn"
          disabled={!running}
          hidden={!running}
          style={running ? undefined : { display: "none" }}
          onClick={handleCancel}
        >
          Cancel comparison
        </button>
      </div>
      <p ref={statusMessage} tabIndex={-1} role="status" aria-live="polite" style={{ margin: status ? "0 0 1rem" : 0, fontSize: "0.88rem" }}>
        {status}
      </p>

      {error && (
        <div
          role="alert"
          style={{
            marginBottom: "1rem",
            padding: "0.7rem 0.9rem",
            border: "1px solid var(--tw-mismatch)",
            borderRadius: "var(--tw-radius-md)",
            background: "var(--tw-mismatch-bg)",
            color: "var(--tw-mismatch)",
            fontSize: "0.84rem",
          }}
        >
          {error}
        </div>
      )}

      {report && summary && (
        <div ref={resultPanel} className="panel" style={{ display: "flex", flexDirection: "column", gap: "1rem", minWidth: 0 }}>
          <div role="status" aria-live="polite">
            <h2 style={{ margin: 0, fontSize: "1.05rem" }}>{summary.headline}</h2>
            {summary.modes.length > 0 && (
              <ul style={{ margin: "0.5rem 0 0", paddingLeft: "1.1rem", fontSize: "0.88rem" }}>
                {summary.modes.map((m) => (
                  <li key={m.mode}>{m.sentence}</li>
                ))}
              </ul>
            )}
          </div>

          <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn"
              disabled={!download?.bytes || download.report !== report}
              onClick={handleDownload}
              aria-describedby="cmp-download-hint"
            >
              Download report
            </button>
            <span id="cmp-download-hint" style={{ fontSize: "0.8rem", color: "var(--tw-text-muted)" }}>
              {download && download.report === report && !download.bytes
                ? "This browser could not confirm the report body against its bodySha256, so it is not offered for download."
                : "Saves comparison.body.json, the engine’s report body: the same file Catalogue comparison downloads."}
            </span>
          </div>

          {pair && shownMode && compared && (
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", gap: "0.75rem", alignItems: "end", flexWrap: "wrap", marginBottom: "0.6rem" }}>
                <div>
                  <label className="field-label" htmlFor="cmp-highlight-mode">
                    Highlight passages found by
                  </label>
                  <select
                    id="cmp-highlight-mode"
                    className="input"
                    value={shownMode}
                    onChange={(e) => setHighlightMode(e.target.value)}
                  >
                    {summary.modes.map((m) => (
                      <option key={m.mode} value={m.mode}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
                <p style={{ margin: 0, fontSize: "0.8rem", color: "var(--tw-text-muted)" }}>
                  <mark style={passageStyles.reportable}>
                    <span style={strongStyle}>Underlined</span>
                  </mark>{" "}
                  text is strong enough to report; <mark style={passageStyles.short}>outlined</mark> passages are
                  too short to count. Highlights can stop a few words short of the full shared text.
                </p>
              </div>
              <div className="workbench-grid">
                {(["reference", "candidate"] as const).map((side) => (
                  <div key={side} style={{ minWidth: 0 }}>
                    <div className="field-label">{side === "reference" ? "Reference" : "Candidate"}</div>
                    <pre style={preStyle} data-side={side}>
                      {regionSegments(side === "reference" ? compared.ref : compared.cand, shownRegions, side).map(
                        (s, i) =>
                          s.kind ? (
                            <mark key={i} style={passageStyles[s.kind]} data-passage={s.kind}>
                              {s.parts.map((p, j) => (p.strong ? <span key={j} style={strongStyle}>{p.text}</span> : p.text))}
                            </mark>
                          ) : (
                            s.text
                          ),
                      )}
                    </pre>
                  </div>
                ))}
              </div>
              <p style={{ fontSize: "0.8rem", color: "var(--tw-text-muted)", marginBottom: 0 }}>
                Unhighlighted text is not a verdict about origin.
              </p>
            </div>
          )}

          {resultWords.length > 0 && (
            <dl style={{ margin: 0, fontSize: "0.82rem", display: "grid", gap: "0.25rem" }} aria-label="What these words mean">
              {resultWords.map((w) => (
                <div key={w.key}>
                  <dt style={{ display: "inline", fontWeight: 600 }}>{w.name}</dt>
                  <dd style={{ display: "inline", margin: 0 }}>: {w.meaning}</dd>
                </div>
              ))}
            </dl>
          )}

          <details className="verification-details">
            <summary>Technical report: profile, bodySha256, catalogue digests and every span</summary>
            <div style={{ display: "flex", flexDirection: "column", gap: "0.85rem", minWidth: 0 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "baseline",
                  justifyContent: "space-between",
                  gap: "1rem",
                  flexWrap: "wrap",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    className="mono"
                    style={{
                      fontSize: "0.72rem",
                      textTransform: "uppercase",
                      letterSpacing: "0.05em",
                      color: "var(--tw-text-muted)",
                    }}
                  >
                    Comparison Report Body ({spec.wasmProfile})
                  </div>
                  <div className="mono" style={{ fontSize: "0.82rem", marginTop: "0.25rem", wordBreak: "break-all" }}>
                    bodySha256: <span style={{ color: "var(--tw-accent)" }}>{report.bodySha256}</span>
                  </div>
                </div>
                <span
                  className={
                    report.body.status === "compared" || report.body.status === "ok"
                      ? "chip chip-ok"
                      : "chip chip-mismatch"
                  }
                >
                  status: {report.body.status}
                </span>
              </div>
              {report.body.rejection && (
                <div className="mono" style={{ fontSize: "0.78rem" }}>
                  rejection: {report.body.rejection.code}
                </div>
              )}
              <div className="mono" style={{ fontSize: "0.75rem", color: "var(--tw-text-muted)" }}>
                profile: {spec.wasmProfile} ({spec.profileVersion}) · language: {profileName}
                <br />
                {spec.description} k={spec.k} · w={spec.window} · channels: {spec.channels.join(", ")}
              </div>

              <div
                className="mono"
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(min(240px, 100%), 1fr))",
                  gap: "0.65rem",
                  fontSize: "0.75rem",
                  color: "var(--tw-text-muted)",
                }}
              >
                <div className="panel-muted" style={{ padding: "0.6rem 0.75rem" }}>
                  <div>referenceCatalogueSha256</div>
                  <div style={{ color: "var(--tw-text)", marginTop: "0.2rem", wordBreak: "break-all" }}>
                    {report.referenceCatalogueSha256}
                  </div>
                </div>
                <div className="panel-muted" style={{ padding: "0.6rem 0.75rem" }}>
                  <div>candidateCatalogueSha256</div>
                  <div style={{ color: "var(--tw-text)", marginTop: "0.2rem", wordBreak: "break-all" }}>
                    {report.candidateCatalogueSha256}
                  </div>
                </div>
              </div>

              {pair && (
                <div className="table-scroll">
                  <table className="ledger-table">
                    <thead>
                      <tr>
                        <th>Channel</th>
                        <th>Outcome</th>
                        <th>Matched Regions</th>
                        <th>Byte spans (Reference / Candidate)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {modes.map((modeName) => {
                        const m = pair.modes?.[modeName];
                        if (!m) return null;
                        const regions = m.regions ?? [];
                        return (
                          <tr key={modeName}>
                            <td>
                              <span className="mono">{modeName}</span>
                              {CHANNELS[modeName] && (
                                <div style={{ fontSize: "0.74rem", color: "var(--tw-text-muted)" }}>
                                  {CHANNELS[modeName].name}
                                </div>
                              )}
                            </td>
                            <td>
                              <span
                                className={
                                  m.outcome.code === "match" ? "chip chip-ok" : "chip chip-neutral"
                                }
                              >
                                {m.outcome.code}
                              </span>
                            </td>
                            <td className="mono tabular">{regions.length}</td>
                            <td className="mono" style={{ fontSize: "0.76rem" }}>
                              {regions.length === 0 ? (
                                <span style={{ color: "var(--tw-text-muted)" }}>No overlapping spans</span>
                              ) : (
                                regions.map((rg, idx) => (
                                  <div key={idx} style={{ marginBottom: "0.2rem" }}>
                                    ref [{rg.referenceSpan[0]}..{rg.referenceSpan[1]}] / cand [
                                    {rg.candidateSpan[0]}..{rg.candidateSpan[1]}] ({rg.status})
                                  </div>
                                ))
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {outcomeCodes.length > 0 && (
                <dl style={{ margin: 0, fontSize: "0.78rem", display: "grid", gap: "0.2rem" }} aria-label="Engine codes">
                  {outcomeCodes.map((w) => (
                    <div key={w}>
                      <dt className="mono" style={{ display: "inline" }}>{w}</dt>
                      <dd style={{ display: "inline", margin: 0 }}>: {OUTCOME_MEANINGS[w]}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <p style={{ margin: 0, fontSize: "0.8rem", color: "var(--tw-text-muted)" }}>
                The table lists each region exactly as the engine reported it; the highlights above join regions
                that overlap, touch or are separated only by spaces into one passage. This report records matching
                k-gram windows under profile <span className="mono">{spec.wasmProfile}</span>; it does not
                determine authorship or direction of copying.
              </p>
            </div>
          </details>
        </div>
      )}

      <MatchingNote docsHref="https://docs.traceweave.org" docsLabel="docs.traceweave.org" bodyBytes />
    </div>
  );
}
