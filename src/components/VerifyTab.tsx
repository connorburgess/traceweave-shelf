"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  BUNDLE_JSON_LIMIT,
  checkByteLengthAfterRead,
  checkFileSizeBeforeRead,
  utf8ByteLength,
  VERIFY_ARTIFACT_LIMIT,
} from "@/lib/input-limits";
import type { ShelfCard, VerificationResultJson, VerifierPolicy } from "@/lib/types";
import { describeVerificationError, summarizeVerification } from "@/lib/verification-summary";
import type { OfflineVerifyInput, OfflineVerifyOutput } from "@/lib/wasm";
import type { CoreJobLease } from "@/lib/core-job";
import { STOPPED_ON_LEAVE, useCoreJob } from "@/lib/use-core-job";
import { ArrowUpRightIcon } from "./Icons";
import { LimitsBlock } from "./LimitsBlock";

const HOW_IT_WORKS_URL = "https://docs.traceweave.org/docs/how-it-works";

/** Plain size for people; exact byte counts stay in errors and tooltips. */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes.toLocaleString("en-US")} bytes`;
  if (bytes < 1_048_576) return `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
  return `${(bytes / 1_048_576).toFixed(bytes < 10_485_760 ? 1 : 0).replace(/\.0$/, "")} MB`;
}

interface VerifyTabProps {
  cards: ShelfCard[];
  policy: VerifierPolicy;
  preloadedCard: ShelfCard | null;
  lease: CoreJobLease;
  /** False while the tab is hidden: the automatic check of a preloaded card waits until it is shown. */
  shown?: boolean;
}

export function VerifyTab({
  cards,
  policy,
  preloadedCard,
  lease,
  shown = true,
}: VerifyTabProps) {
  const [bundleJson, setBundleJson] = useState(() =>
    preloadedCard ? JSON.stringify(preloadedCard.bundle, null, 2) : "",
  );
  const [bundleName, setBundleName] = useState(() =>
    preloadedCard ? `${preloadedCard.twRef}.bundle.json` : "",
  );
  const [preloadedBytes] = useState<Uint8Array | null>(() =>
    preloadedCard?.sampleArtifactText
      ? new TextEncoder().encode(preloadedCard.sampleArtifactText)
      : null,
  );
  const [artifactBytes, setArtifactBytes] = useState<Uint8Array | null>(preloadedBytes);
  const [artifactName, setArtifactName] = useState(() =>
    preloadedCard?.sampleArtifactText ? preloadedCard.subjectName : "",
  );
  const [allowSimulated, setAllowSimulated] = useState(false);
  // The verifier runs in a worker under the app's job lease: one job at a time,
  // Cancel, stale results ignored, and cancelled on tab change or unmount.
  const { busy: running, invalidate, run } = useCoreJob(lease, "");
  const [error, setError] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [checkedResult, setResult] = useState<{
    twRef: string;
    verification: VerificationResultJson;
    renderedText: string;
    checkedBundle: string;
    checkedArtifact: Uint8Array | null;
    checkedSimulated: boolean;
    checkedPolicy: VerifierPolicy;
  } | null>(null);

  // Never describe earlier inputs as the current verification result.
  const result = checkedResult && checkedResult.checkedBundle === bundleJson &&
    checkedResult.checkedArtifact === artifactBytes && checkedResult.checkedSimulated === allowSimulated &&
    checkedResult.checkedPolicy === policy ? checkedResult : null;

  const bundleInputRef = useRef<HTMLInputElement | null>(null);
  const artifactInputRef = useRef<HTMLInputElement | null>(null);

  const handleBundleFileSelected = async (file: File) => {
    setError(null);
    setInputError(null);
    const preReadError = checkFileSizeBeforeRead(file, {
      maxBytes: BUNDLE_JSON_LIMIT,
      label: "Registration bundle file",
    });
    if (preReadError) {
      setInputError(preReadError);
      return;
    }
    try {
      const text = await file.text();
      const postReadError = checkByteLengthAfterRead(utf8ByteLength(text), {
        maxBytes: BUNDLE_JSON_LIMIT,
        label: "Registration bundle file",
      });
      if (postReadError) {
        setInputError(postReadError);
        return;
      }
      setBundleName(file.name);
      setBundleJson(text);
    } catch {
      setInputError("Could not read this registration bundle file. Select it again.");
    }
  };

  const handleArtifactFileSelected = async (file: File) => {
    setError(null);
    setInputError(null);
    const preReadError = checkFileSizeBeforeRead(file, {
      maxBytes: VERIFY_ARTIFACT_LIMIT,
      label: "Original file",
    });
    if (preReadError) {
      setArtifactBytes(null);
      setArtifactName("");
      setInputError(preReadError);
      return;
    }
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const postReadError = checkByteLengthAfterRead(buf.byteLength, {
        maxBytes: VERIFY_ARTIFACT_LIMIT,
        label: "Original file",
      });
      if (postReadError) {
        setArtifactBytes(null);
        setArtifactName("");
        setInputError(postReadError);
        return;
      }
      setArtifactName(file.name);
      setArtifactBytes(buf);
    } catch {
      setArtifactBytes(null);
      setArtifactName("");
      setInputError("Could not read this original file. Select it again.");
    }
  };

  const startVerify = (
    nextBundleJson: string,
    nextArtifactBytes: Uint8Array | null,
    nextAllowSim: boolean,
    checkedPolicy: VerifierPolicy,
    onResult: (out: OfflineVerifyOutput) => void,
    onError: (message: string) => void,
    onStarted?: () => void,
  ) => {
    const input: OfflineVerifyInput = {
      bundleJson: nextBundleJson,
      policyJson: JSON.stringify(checkedPolicy),
      artifactBytes: nextArtifactBytes,
      allowSimulated: nextAllowSim,
    };
    run<OfflineVerifyOutput>(
      () => new Worker(new URL("../workers/verify.worker.ts", import.meta.url), { type: "module" }),
      { ...input },
      onResult,
      onError,
      onStarted,
    );
  };

  const executeVerify = (
    nextBundleJson: string,
    nextArtifactBytes: Uint8Array | null,
    nextAllowSim: boolean,
  ) => {
    if (running) return;
    setInputError(null);
    if (!nextBundleJson.trim()) {
      setInputError("Load or paste a .bundle.json file to verify.");
      return;
    }
    if (utf8ByteLength(nextBundleJson) > BUNDLE_JSON_LIMIT) {
      setInputError(
        `Registration bundle exceeds the ${BUNDLE_JSON_LIMIT.toLocaleString("en-US")}-byte limit.`,
      );
      return;
    }
    if (nextArtifactBytes && nextArtifactBytes.byteLength > VERIFY_ARTIFACT_LIMIT) {
      setInputError(
        `Original file exceeds the ${VERIFY_ARTIFACT_LIMIT.toLocaleString("en-US")}-byte limit.`,
      );
      return;
    }
    const checkedPolicy = policy;
    // A refused start (another job holds the engine) leaves the current result and
    // state as they are and only shows the small "another job" alert.
    let started = false;
    startVerify(
      nextBundleJson,
      nextArtifactBytes,
      nextAllowSim,
      checkedPolicy,
      (out) => setResult({...out, checkedBundle: nextBundleJson, checkedArtifact: nextArtifactBytes, checkedSimulated: nextAllowSim, checkedPolicy}),
      (message) => {
        if (started) setResult(null);
        setError(message);
      },
      () => {
        started = true;
        setError(null);
        setResult(null);
      },
    );
  };

  // The preloaded card and policy the automatic check last ran for. Returning to the tab does
  // not check again unless the policy changed while it was hidden or the check was stopped.
  const autoChecked = useRef<{ card: ShelfCard; policy: VerifierPolicy } | null>(null);
  useEffect(() => {
    if (!preloadedCard || !shown) return;
    if (autoChecked.current?.card === preloadedCard && autoChecked.current.policy === policy) return;
    let cancelled = false;
    const json = JSON.stringify(preloadedCard.bundle, null, 2);
    const bytes = preloadedBytes;
    const checkedPolicy = policy;
    // Start after the effect returns. Any job still running was checked against an
    // earlier policy and its result would not be shown, so it is cancelled first.
    // run and invalidate only touch refs, the lease and state setters, so this
    // render's copies stay valid.
    Promise.resolve().then(() => {
      if (cancelled) return;
      invalidate();
      autoChecked.current = { card: preloadedCard, policy: checkedPolicy };
      startVerify(
        json,
        bytes,
        false,
        checkedPolicy,
        (out) => {
          setResult({...out, checkedBundle: json, checkedArtifact: bytes, checkedSimulated: false, checkedPolicy});
          setError(null);
        },
        (message) => {
          if (message === STOPPED_ON_LEAVE) autoChecked.current = null;
          setError(message);
        },
      );
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preloadedCard, policy, preloadedBytes, shown]);

  const handleLoadCard = (card: ShelfCard) => {
    if (running) return;
    setInputError(null);
    const json = JSON.stringify(card.bundle, null, 2);
    const bytes = card.sampleArtifactText
      ? new TextEncoder().encode(card.sampleArtifactText)
      : null;
    setBundleJson(json);
    setBundleName(`${card.twRef}.bundle.json`);
    setArtifactBytes(bytes);
    setArtifactName(bytes ? card.subjectName : "");
    executeVerify(json, bytes, allowSimulated);
  };

  const summary = result ? summarizeVerification(result.verification) : null;
  // A current result wins; an error with no result is the verifier's answer.
  const failure = error && !result ? describeVerificationError(error) : null;
  // A sample card's bundle (as loaded, or as downloaded) is labelled wherever it is checked.
  const trimmedBundle = bundleJson.trim();
  const sampleCard = trimmedBundle
    ? cards.find((c) => c.isSample && (JSON.stringify(c.bundle, null, 2) === trimmedBundle || JSON.stringify(c.bundle) === trimmedBundle))
    : undefined;

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="section-title">Verify registration bundle</h1>
          <p className="section-lead">
            Check a record: whether its signature is valid, whether this browser trusts the key
            that signed it and, if you add the original file, whether the file is exactly the one
            signed. Processing is local after the verifier assets load.{" "}
            <a href={HOW_IT_WORKS_URL} target="_blank" rel="noopener noreferrer">
              How checking works
            </a>
          </p>
        </div>
      </div>

      {cards.length > 0 && (
        <div
          className="panel-muted"
          style={{
            marginBottom: "1.25rem",
            display: "flex",
            alignItems: "center",
            gap: "0.55rem",
            flexWrap: "wrap",
          }}
        >
          <span
            className="mono"
            style={{ fontSize: "0.74rem", color: "var(--tw-text-muted)", marginRight: "0.25rem" }}
          >
            Quick-load from Shelf:
          </span>
          {cards.slice(0, 6).map((c) => (
            <button
              key={c.id}
              type="button"
              className="btn btn-sm"
              disabled={running}
              onClick={() => handleLoadCard(c)}
            >
              {c.subjectName}
            </button>
          ))}
        </div>
      )}

      {sampleCard && (
        <div
          className="panel-muted"
          role="note"
          style={{ marginBottom: "1.25rem", padding: "0.7rem 0.9rem", fontSize: "0.88rem" }}
        >
          <strong>Sample record — fictional work.</strong> Shelf made this sample with the key in
          this browser to show how records look. It does not describe a real work.
        </div>
      )}

      <div className="workbench-grid">
        <div
          className="panel"
          onChange={(e) => {
            if (e.target instanceof HTMLInputElement && e.target.type === "file") return;
            setError(null);
            setInputError(null);
          }}
          style={{ display: "flex", flexDirection: "column", gap: "1rem" }}
        >
          <div>
            <div className="field-label">1. Record file (.bundle.json)</div>
            <input
              ref={bundleInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void handleBundleFileSelected(f);
              }}
            />
            <div
              className="dropzone"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (e.dataTransfer.files.length > 1) {
                  setInputError("Drop a single .bundle.json file to verify.");
                  return;
                }
                const f = e.dataTransfer.files?.[0];
                if (f) void handleBundleFileSelected(f);
              }}
              onClick={() => bundleInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  bundleInputRef.current?.click();
                }
              }}
            >
              <div style={{ fontWeight: 500, fontSize: "0.9rem", overflowWrap: "anywhere" }}>
                {bundleName || "Drop a .bundle.json record here, or click to select"}
              </div>
              <div className="field-hint">
                Or paste the record below (up to{" "}
                <span title={`${BUNDLE_JSON_LIMIT.toLocaleString("en-US")} bytes`}>{formatSize(BUNDLE_JSON_LIMIT)}</span>).
              </div>
            </div>

            <textarea
              className="textarea mono"
              style={{ marginTop: "0.65rem", minHeight: "140px", fontSize: "0.78rem" }}
              aria-label="Registration bundle JSON"
              placeholder='{"bundleVersion":"traceweave-registration-bundle-draft-5",...}'
              value={bundleJson}
              onChange={(e) => setBundleJson(e.target.value)}
            />
          </div>

          <div>
            <div className="field-label">2. Original file (optional)</div>
            <input
              ref={artifactInputRef}
              type="file"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void handleArtifactFileSelected(f);
              }}
            />
            <div
              className="dropzone"
              style={{ padding: "0.9rem" }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (e.dataTransfer.files.length > 1) {
                  setInputError("Drop a single original file for byte checking.");
                  return;
                }
                const f = e.dataTransfer.files?.[0];
                if (f) void handleArtifactFileSelected(f);
              }}
              onClick={() => artifactInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  artifactInputRef.current?.click();
                }
              }}
            >
              <div style={{ fontSize: "0.86rem", fontWeight: 500, overflowWrap: "anywhere" }}>
                {artifactBytes
                  ? `${artifactName} (${formatSize(artifactBytes.byteLength)})`
                  : `Add the original file to check it matches, byte for byte (optional, up to ${formatSize(VERIFY_ARTIFACT_LIMIT)})`}
              </div>
            </div>
            {artifactBytes && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ marginTop: "0.35rem" }}
                onClick={() => {
                  setArtifactBytes(null);
                  setArtifactName("");
                  // A failure is now shown as the result, so clear it with the file it was for.
                  setError(null);
                }}
              >
                Clear original file
              </button>
            )}
          </div>

          <details className="verify-advanced" style={{ fontSize: "0.82rem" }}>
            <summary style={{ cursor: "pointer", color: "var(--tw-text-muted)" }}>Advanced / testing</summary>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                marginTop: "0.5rem",
                color: "var(--tw-text-muted)",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={allowSimulated}
                onChange={(e) => setAllowSimulated(e.target.checked)}
              />
              Allow simulated time fixtures (testing only; not external time proof)
            </label>
          </details>

          {inputError && (
            <div
              role="alert"
              style={{
                padding: "0.65rem 0.85rem",
                border: "1px solid var(--tw-mismatch)",
                borderRadius: "var(--tw-radius-md)",
                background: "var(--tw-mismatch-bg)",
                color: "var(--tw-mismatch)",
                fontSize: "0.84rem",
              }}
            >
              <div className="error-feedback">
                <span>{inputError}</span>
                <button type="button" className="btn btn-sm" onClick={() => setInputError(null)}>
                  Dismiss error
                </button>
              </div>
            </div>
          )}

          {error && result && (
            // E.g. another check is still running: the result shown is unchanged.
            <div
              role="alert"
              style={{
                padding: "0.65rem 0.85rem",
                border: "1px solid var(--tw-mismatch)",
                borderRadius: "var(--tw-radius-md)",
                background: "var(--tw-mismatch-bg)",
                color: "var(--tw-mismatch)",
                fontSize: "0.84rem",
              }}
            >
              <div className="error-feedback">
                <span>
                  {error.startsWith("Another core job is active")
                    ? "Another check is already running. Cancel it first, or wait for it to finish."
                    : describeVerificationError(error).headline}
                </span>
                <button type="button" className="btn btn-sm" onClick={() => setError(null)}>
                  Dismiss error
                </button>
              </div>
              <details className="verification-details">
                <summary>Technical details</summary>
                <pre className="render-pre">{error}</pre>
              </details>
            </div>
          )}

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.75rem",
              flexWrap: "wrap",
              paddingTop: "0.75rem",
              borderTop: "1px solid var(--tw-border)",
            }}
          >
            <span
              style={{ fontSize: "0.78rem", color: "var(--tw-text-muted)" }}
              title="Your own Shelf keys are trusted automatically. Other people's keys can be added in Keys & Backup."
            >
              Keys this browser trusts: {policy.trustedKeys.length}
            </span>
            <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={running || !bundleJson.trim()}
                onClick={() => executeVerify(bundleJson, artifactBytes, allowSimulated)}
              >
                {running ? "Verifying registration…" : "Verify registration bundle"}
                <ArrowUpRightIcon size={14} />
              </button>
              {/* Shown only while a check runs; kept in the tree so the job lease stays testable. */}
              <button type="button" className="btn" disabled={!running} hidden={!running} onClick={invalidate}>
                Cancel verification
              </button>
            </div>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          {failure ? (
            // A verifier failure is the answer, not a problem with the input.
            <div className="panel" role="alert" style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}>
              <div>
                <h2 className="verification-heading">{failure.headline}</h2>
                <p style={{ margin: "0.35rem 0 0" }}>{failure.detail}</p>
              </div>
              <details className="verification-details">
                <summary>Technical details</summary>
                <div className="field-label">Verifier message (unchanged)</div>
                <pre className="render-pre">{failure.code}</pre>
              </details>
            </div>
          ) : result ? (
            <div className="panel" style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}>
              {summary && <>
                <div role="status" aria-live="polite">
                  <h2 className="verification-heading">{summary.headline}</h2>
                  <p style={{ margin: "0.35rem 0 0" }}>{summary.lead}</p>
                  <p className="field-hint">Signature, local key trust, file bytes and time evidence are separate checks.</p>
                </div>
                <dl className="verification-rows">
                  {summary.rows.map(row => <div key={row.label} className="verification-row">
                    <dt>{row.label}</dt>
                    <dd><strong className={`verification-outcome verification-${row.tone}`}>{row.outcome}</strong><p>{row.detail}</p></dd>
                  </div>)}
                </dl>
              </>}
              <details className="verification-details verification-record">
                <summary>Record text (§11)</summary>
                <p className="field-hint">The verifier’s required wording for this record, word for word.</p>
                <pre className="render-pre" aria-label="Required registration record text">{result.renderedText}</pre>
              </details>
              <details className="verification-details verification-raw">
                <summary>Technical details and raw outcomes</summary>
                <div className="field-label">Raw verification result (unchanged)</div>
                <pre className="render-pre">{JSON.stringify(result.verification, null, 2)}</pre>
              </details>
            </div>
          ) : (
            <div className="panel" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <h2 className="verification-heading">Check a registration</h2>
              <p style={{ margin: 0, color: "var(--tw-text-muted)", fontSize: "0.9rem" }}>
                Load a <span className="mono">.bundle.json</span> record or choose a Shelf card,
                then select Verify registration bundle. You can check the signature without
                supplying the original file.
              </p>
            </div>
          )}
          <p style={{ margin: 0, fontSize: "0.85rem", color: "var(--tw-text-muted)" }}>
            A valid signature does not establish author identity or creation time.
          </p>
          <LimitsBlock />
        </div>
      </div>
    </div>
  );
}
