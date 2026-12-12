"use client";

import React, { useMemo, useState } from "react";
import {
  COMPARE_NAME_REGEX,
  COMPARE_TEXT_LIMIT,
  utf8ByteLength,
} from "@/lib/input-limits";
import type { CompareBodyJson, CompareProfileId, CompareRegion } from "@/lib/types";
import { COMPARE_PROFILES } from "@/lib/wasm";
import type { OfflineCompareInput, OfflineCompareOutput } from "@/lib/wasm";
import type { CoreJobLease } from "@/lib/core-job";
import { useCoreJob } from "@/lib/use-core-job";
import { highlightedSegments } from "@/lib/testing-page";
import { ArrowUpRightIcon } from "./Icons";
import { DraftBadge, MatchingNote } from "./MatchingNote";

const PROFILE_ORDER: CompareProfileId[] = [
  "go-tokens",
  "rs-tokens",
  "ts-tokens",
  "tsx-tokens",
  "py-tokens",
  "text-plain",
];

const MODE_LABELS: Record<string, string> = {
  exact: "Exact wording",
  normalized: "With names ignored",
};

/** Plain name for a comparison channel. */
export function modeLabel(mode: string): string {
  return MODE_LABELS[mode] ?? `The ${mode} channel`;
}

/** One-line meaning of each outcome and region word the report uses. */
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
  reportable: number;
  belowMinimum: number;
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

/**
 * Plain reading of a comparison report body. Uses only fields the engine
 * already returned: pair outcomes and the status of each listed region.
 */
export function summarizeCompare(body: CompareBodyJson, order?: string[]): CompareSummary {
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
  const names = (order ?? body.comparison?.modes ?? Object.keys(pair.modes ?? {})).filter(
    (m) => pair.modes?.[m],
  );
  const modes = names.map((mode): CompareModeSummary => {
    const m = pair.modes![mode];
    const regions = m.regions ?? [];
    const reportable = regions.filter((r) => r.status === "reportable").length;
    const belowMinimum = regions.filter((r) => r.status === "below-minimum-evidence").length;
    const label = modeLabel(mode);
    const parts = [`${passages(reportable)} strong enough to report`];
    if (belowMinimum > 0) parts.push(`${belowMinimum} more too short to count`);
    const other = regions.length - reportable - belowMinimum;
    if (other > 0) parts.push(`${other} other listed`);
    return {
      mode,
      label,
      outcome: m.outcome.code,
      reportable,
      belowMinimum,
      total: regions.length,
      sentence: `${label}: ${parts.join(", ")}.`,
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

type Segment = { text: string; kind: "reportable" | "short" | null };

/** Splits text by the engine's UTF-8 byte spans; reportable spans win over short ones. */
export function regionSegments(
  text: string,
  regions: CompareRegion[],
  side: "reference" | "candidate",
): Segment[] {
  const span = (r: CompareRegion) => (side === "reference" ? r.referenceSpan : r.candidateSpan);
  const strong = regions.filter((r) => r.status === "reportable").map(span);
  const all = regions.map(span);
  const encoder = new TextEncoder();
  let offset = 0;
  try {
    return highlightedSegments(text, all).map((s) => {
      const start = offset;
      offset += encoder.encode(s.text).length;
      if (!s.marked) return { text: s.text, kind: null };
      const isStrong = strong.some(([a, b]) => a <= start && offset <= b);
      return { text: s.text, kind: isStrong ? "reportable" : "short" };
    });
  } catch {
    return [{ text, kind: null }];
  }
}

const markStyles: Record<"reportable" | "short", React.CSSProperties> = {
  reportable: { background: "var(--tw-caution-bg)", color: "var(--tw-caution)", textDecoration: "underline", textUnderlineOffset: "0.2em" },
  short: { background: "var(--tw-surface-raised)", color: "inherit", outline: "1px dashed var(--tw-border-strong)" },
};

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

export function CompareTab({ lease }: { lease: CoreJobLease }) {
  const [profileId, setProfileId] = useState<CompareProfileId>("go-tokens");
  const [refName, setRefName] = useState(COMPARE_PROFILES["go-tokens"].sampleRefName);
  const [refText, setRefText] = useState(COMPARE_PROFILES["go-tokens"].sampleRef);
  const [candName, setCandName] = useState(COMPARE_PROFILES["go-tokens"].sampleCandName);
  const [candText, setCandText] = useState(COMPARE_PROFILES["go-tokens"].sampleCand);
  // The engine runs in a worker under the app's job lease: one job at a time,
  // Cancel, stale results ignored, and cancelled on tab change or unmount.
  const { busy: running, invalidate, run } = useCoreJob(lease, "");
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<OfflineCompareOutput | null>(null);
  // The exact texts the shown report was computed from, for highlighting.
  const [compared, setCompared] = useState<{ ref: string; cand: string } | null>(null);
  const [highlightMode, setHighlightMode] = useState<string | null>(null);

  const spec = COMPARE_PROFILES[profileId];
  const refBytes = useMemo(() => utf8ByteLength(refText), [refText]);
  const candBytes = useMemo(() => utf8ByteLength(candText), [candText]);

  const handleSelectProfile = (nextId: CompareProfileId) => {
    // A running job belongs to the previous profile; its result must not appear.
    invalidate();
    setProfileId(nextId);
    const nextSpec = COMPARE_PROFILES[nextId];
    setRefName(nextSpec.sampleRefName);
    setRefText(nextSpec.sampleRef);
    setCandName(nextSpec.sampleCandName);
    setCandText(nextSpec.sampleCand);
    setReport(null);
    setError(null);
  };

  const handleRunCompare = () => {
    if (running) return;
    setError(null);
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
        "Reference filename must be 1–64 lowercase ASCII letters, digits, dots, underscores, or hyphens, starting with a letter or digit.",
      );
      return;
    }
    if (!COMPARE_NAME_REGEX.test(cleanCandName)) {
      setError(
        "Candidate filename must be 1–64 lowercase ASCII letters, digits, dots, underscores, or hyphens, starting with a letter or digit.",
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
      },
      (message) => {
        setReport(null);
        setError(message);
      },
    );
  };

  const pair = report?.body.pairs?.[0];
  const modes = report?.body.comparison?.modes ?? spec.channels;
  const summary = report ? summarizeCompare(report.body, modes) : null;
  const shownMode =
    summary && summary.modes.length
      ? (summary.modes.find((m) => m.mode === highlightMode) ??
          summary.modes.find((m) => m.reportable > 0) ??
          summary.modes[0]).mode
      : null;
  const shownRegions = (shownMode && pair?.modes?.[shownMode]?.regions) || [];
  const outcomeWords = summary
    ? Array.from(new Set(summary.modes.map((m) => m.outcome).concat(
        summary.modes.flatMap((m) => (pair?.modes?.[m.mode]?.regions ?? []).map((r) => r.status)),
      ))).filter((w) => OUTCOME_MEANINGS[w])
    : [];

  const editor = (
    side: "ref" | "cand",
    title: string,
    name: string,
    setName: (v: string) => void,
    text: string,
    setText: (v: string) => void,
    bytes: number,
  ) => (
    <div className="panel">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "0.5rem",
          flexWrap: "wrap",
          marginBottom: "0.55rem",
        }}
      >
        <label htmlFor={`cmp-${side}`} className="field-label" style={{ marginBottom: 0 }}>
          {title}
        </label>
        <input
          type="text"
          className="input mono"
          aria-label={`${title} filename`}
          style={{ width: "180px", maxWidth: "100%", padding: "0.28rem 0.5rem", fontSize: "0.78rem" }}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (error) setError(null);
          }}
        />
      </div>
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
      <span className="field-hint">
        {bytes > COMPARE_TEXT_LIMIT ? "Over the 1 MB limit" : "Up to 1 MB"} · lowercase filename, no spaces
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
            Paste two texts or two pieces of code to see which passages they share. The
            comparison runs in this browser. Two samples are filled in so you can try it now.
          </p>
        </div>
      </div>

      {/* Language selector */}
      <div className="panel-muted" style={{ marginBottom: "1.15rem" }}>
        <div className="field-label" id="cmp-language-label">
          Language of both inputs
        </div>
        <div className="filter-pills" role="group" aria-labelledby="cmp-language-label">
          {PROFILE_ORDER.map((id) => (
            <button
              key={id}
              type="button"
              className="filter-btn mono"
              aria-pressed={profileId === id}
              onClick={() => handleSelectProfile(id)}
            >
              {id}
            </button>
          ))}
        </div>
        <div style={{ marginTop: "0.5rem", fontSize: "0.84rem", color: "var(--tw-text-muted)" }}>
          Selected: {spec.label}. Choosing a language loads its sample pair.
        </div>
      </div>

      {/* Reference vs Candidate inputs */}
      <div className="workbench-grid" style={{ marginBottom: "1rem" }}>
        {editor("ref", "Reference", refName, setRefName, refText, setRefText, refBytes)}
        {editor("cand", "Candidate", candName, setCandName, candText, setCandText, candBytes)}
      </div>

      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "1.25rem" }}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={running || !refText.trim() || !candText.trim()}
          onClick={handleRunCompare}
        >
          {running ? "Comparing locally…" : "Run offline comparison"}
          <ArrowUpRightIcon size={14} />
        </button>
        <button
          type="button"
          className="btn"
          disabled={!running}
          hidden={!running}
          style={running ? undefined : { display: "none" }}
          onClick={invalidate}
        >
          Cancel comparison
        </button>
      </div>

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
        <div className="panel" style={{ display: "flex", flexDirection: "column", gap: "1rem", minWidth: 0 }}>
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
                  <mark style={markStyles.reportable}>Underlined</mark> passages are strong enough to
                  report; <mark style={markStyles.short}>outlined</mark> ones are too short to count.
                </p>
              </div>
              <div className="workbench-grid">
                {(["reference", "candidate"] as const).map((side) => (
                  <div key={side} style={{ minWidth: 0 }}>
                    <div className="field-label">{side === "reference" ? "Reference" : "Candidate"}</div>
                    <pre style={preStyle}>
                      {regionSegments(side === "reference" ? compared.ref : compared.cand, shownRegions, side).map(
                        (s, i) => (s.kind ? <mark key={i} style={markStyles[s.kind]}>{s.text}</mark> : s.text),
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

          {outcomeWords.length > 0 && (
            <dl style={{ margin: 0, fontSize: "0.82rem", display: "grid", gap: "0.25rem" }}>
              {outcomeWords.map((w) => (
                <div key={w}>
                  <dt className="mono" style={{ display: "inline" }}>{w}</dt>
                  <dd style={{ display: "inline", margin: 0 }}>: {OUTCOME_MEANINGS[w]}</dd>
                </div>
              ))}
            </dl>
          )}

          <details className="verification-details">
            <summary>Technical report: bodySha256, catalogue digests and every span</summary>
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
                            <td className="mono">{modeName}</td>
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
              <p style={{ margin: 0, fontSize: "0.8rem", color: "var(--tw-text-muted)" }}>
                This report records matching k-gram windows under profile{" "}
                <span className="mono">{spec.wasmProfile}</span>; it does not determine authorship or
                direction of copying.
              </p>
            </div>
          </details>
        </div>
      )}

      <MatchingNote docsHref="https://docs.traceweave.org" docsLabel="docs.traceweave.org" bodyBytes />
    </div>
  );
}
