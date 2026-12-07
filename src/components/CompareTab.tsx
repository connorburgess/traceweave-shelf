"use client";

import React, { useMemo, useState } from "react";
import {
  COMPARE_NAME_REGEX,
  COMPARE_TEXT_LIMIT,
  utf8ByteLength,
} from "@/lib/input-limits";
import type { CompareProfileId } from "@/lib/types";
import { COMPARE_PROFILES } from "@/lib/wasm";
import type { OfflineCompareInput, OfflineCompareOutput } from "@/lib/wasm";
import type { CoreJobLease } from "@/lib/core-job";
import { useCoreJob } from "@/lib/use-core-job";
import { ArrowUpRightIcon } from "./Icons";

const PROFILE_ORDER: CompareProfileId[] = [
  "go-tokens",
  "rs-tokens",
  "ts-tokens",
  "py-tokens",
  "text-plain",
];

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
    run<OfflineCompareOutput>(
      () => new Worker(new URL("../workers/text-compare.worker.ts", import.meta.url), { type: "module" }),
      { ...input },
      (out) => setReport(out),
      (message) => {
        setReport(null);
        setError(message);
      },
    );
  };

  const pair = report?.body.pairs?.[0];
  const modes = report?.body.comparison?.modes ?? spec.channels;

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="section-title">Compare</h1>
          <p className="section-lead">
            Run local extraction, catalogue construction, and seed-merge comparison using one of
            five frozen Traceweave profiles via WebAssembly. Complete Shelf parity has not
            been independently verified. Experimental draft. A fingerprint or a match is not
            proof of ownership, authorship or copying. A catalogue made today says nothing
            about when the content existed; timestamped, signed records are M4.
          </p>
        </div>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={running || !refText.trim() || !candText.trim()}
            onClick={handleRunCompare}
          >
            {running ? "Comparing locally…" : "Run offline comparison"}
            <ArrowUpRightIcon size={14} />
          </button>
          <button type="button" className="btn" disabled={!running} onClick={invalidate}>
            Cancel comparison
          </button>
        </div>
      </div>

      {/* Profile selector */}
      <div className="panel-muted" style={{ marginBottom: "1.15rem" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.75rem",
            flexWrap: "wrap",
          }}
        >
          <div className="filter-pills" role="group" aria-label="Select extraction profile">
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
          <span className="mono" style={{ fontSize: "0.75rem", color: "var(--tw-text-muted)" }}>
            k={spec.k} · w={spec.window} · channels: {spec.channels.join(", ")}
          </span>
        </div>
        <div style={{ marginTop: "0.5rem", fontSize: "0.84rem", color: "var(--tw-text-muted)" }}>
          {spec.description}
        </div>
      </div>

      {/* Reference vs Candidate inputs */}
      <div className="workbench-grid" style={{ marginBottom: "1.25rem" }}>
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
            <label htmlFor="cmp-ref" className="field-label" style={{ marginBottom: 0 }}>
              Reference
            </label>
            <input
              type="text"
              className="input mono"
              aria-label="Reference filename"
              style={{ width: "180px", maxWidth: "100%", padding: "0.28rem 0.5rem", fontSize: "0.78rem" }}
              value={refName}
              onChange={(e) => {
                setRefName(e.target.value);
                if (error) setError(null);
              }}
            />
          </div>
          <textarea
            id="cmp-ref"
            className="textarea mono"
            style={{ minHeight: "230px", fontSize: "0.8rem" }}
            value={refText}
            onChange={(e) => {
              setRefText(e.target.value);
              if (error) setError(null);
            }}
          />
          <span className="field-hint mono">
            {refBytes.toLocaleString("en-US")} / {COMPARE_TEXT_LIMIT.toLocaleString("en-US")} UTF-8 bytes
          </span>
        </div>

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
            <label htmlFor="cmp-cand" className="field-label" style={{ marginBottom: 0 }}>
              Candidate
            </label>
            <input
              type="text"
              className="input mono"
              aria-label="Candidate filename"
              style={{ width: "180px", maxWidth: "100%", padding: "0.28rem 0.5rem", fontSize: "0.78rem" }}
              value={candName}
              onChange={(e) => {
                setCandName(e.target.value);
                if (error) setError(null);
              }}
            />
          </div>
          <textarea
            id="cmp-cand"
            className="textarea mono"
            style={{ minHeight: "230px", fontSize: "0.8rem" }}
            value={candText}
            onChange={(e) => {
              setCandText(e.target.value);
              if (error) setError(null);
            }}
          />
          <span className="field-hint mono">
            {candBytes.toLocaleString("en-US")} / {COMPARE_TEXT_LIMIT.toLocaleString("en-US")} UTF-8 bytes
          </span>
        </div>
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

      {report && (
        <div className="panel" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          <div
            role="status"
            aria-live="polite"
            style={{
              display: "flex",
              alignItems: "baseline",
              justifyContent: "space-between",
              gap: "1rem",
              flexWrap: "wrap",
              paddingBottom: "0.75rem",
              borderBottom: "1px solid var(--tw-border)",
            }}
          >
            <div>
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

          <div
            className="mono"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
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
                    <th>Spans (Reference / Candidate)</th>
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

          <div className="limits-block">
            <div className="limits-title">Scope &amp; interpretation</div>
            <p>
              This report records matching k-gram windows under profile{" "}
              <span className="mono">{spec.wasmProfile}</span>; it does not determine authorship or
              direction of copying.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
