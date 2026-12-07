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
import { explainVerificationError, summarizeVerification } from "@/lib/verification-summary";
import type { OfflineVerifyInput, OfflineVerifyOutput } from "@/lib/wasm";
import type { CoreJobLease } from "@/lib/core-job";
import { useCoreJob } from "@/lib/use-core-job";
import { ArrowUpRightIcon } from "./Icons";
import { LimitsBlock } from "./LimitsBlock";

interface VerifyTabProps {
  cards: ShelfCard[];
  policy: VerifierPolicy;
  preloadedCard: ShelfCard | null;
  lease: CoreJobLease;
}

export function VerifyTab({
  cards,
  policy,
  preloadedCard,
  lease,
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
    setError(null);
    setResult(null);
    const checkedPolicy = policy;
    startVerify(
      nextBundleJson,
      nextArtifactBytes,
      nextAllowSim,
      checkedPolicy,
      (out) => setResult({...out, checkedBundle: nextBundleJson, checkedArtifact: nextArtifactBytes, checkedSimulated: nextAllowSim, checkedPolicy}),
      (message) => {
        setResult(null);
        setError(message);
      },
    );
  };

  useEffect(() => {
    if (!preloadedCard) return;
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
      startVerify(
        json,
        bytes,
        false,
        checkedPolicy,
        (out) => {
          setResult({...out, checkedBundle: json, checkedArtifact: bytes, checkedSimulated: false, checkedPolicy});
          setError(null);
        },
        (message) => setError(message),
      );
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preloadedCard, policy, preloadedBytes]);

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

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="section-title">Verify registration bundle</h1>
          <p className="section-lead">
            Check a registration bundle’s signature and your local key-trust policy.
            Add the original file only if you also want to check its exact bytes.
            Processing is local after the verifier assets load.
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
            <div className="field-label">1. Registration bundle (.bundle.json)</div>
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
                {bundleName || "Drop .bundle.json here, or click to select"}
              </div>
              <div className="field-hint">
                Or paste raw bundle JSON below (up to {BUNDLE_JSON_LIMIT.toLocaleString("en-US")} bytes).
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
            <div className="field-label">2. Original file (optional byte check)</div>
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
                  ? `${artifactName} (${artifactBytes.byteLength.toLocaleString()} bytes)`
                  : `Add the original file to check its bytes (optional, up to ${VERIFY_ARTIFACT_LIMIT.toLocaleString("en-US")} bytes)`}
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
                }}
              >
                Clear original file
              </button>
            )}
          </div>

          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
              fontSize: "0.82rem",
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

          {error && (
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
              <div className="error-feedback"><div><p style={{ margin: 0 }}>{explainVerificationError(error)}</p><details><summary>Error details</summary><pre className="render-pre">{error}</pre></details></div><button type="button" className="btn btn-sm" onClick={() => setError(null)}>Dismiss error</button></div>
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
            <span className="mono" style={{ fontSize: "0.74rem", color: "var(--tw-text-muted)" }}>
              Trusted keys in policy: {policy.trustedKeys.length}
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
              <button type="button" className="btn" disabled={!running} onClick={invalidate}>
                Cancel verification
              </button>
            </div>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          {result ? (
            <>
              <div className="panel" style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}>
                {summary && <>
                  <div role="status" aria-live="polite">
                    <h2 className="verification-heading">{summary.headline}</h2>
                    <p className="field-hint">Signature, local key trust, file bytes and time evidence are separate checks.</p>
                  </div>
                  <dl className="verification-rows">
                    {summary.rows.map(row => <div key={row.label} className="verification-row">
                      <dt>{row.label}</dt>
                      <dd><strong className={`verification-outcome verification-${row.tone}`}>{row.outcome}</strong><p>{row.detail}</p></dd>
                    </div>)}
                  </dl>
                </>}
                <div>
                  <div className="field-label">Verifier’s record text</div>
                  <pre className="render-pre" aria-label="Required registration record text">{result.renderedText}</pre>
                </div>
                <details className="verification-details">
                  <summary>Technical details and raw outcomes</summary>
                  <div className="field-label">Raw verification result (unchanged)</div>
                  <pre className="render-pre">{JSON.stringify(result.verification, null, 2)}</pre>
                </details>
              </div>
            </>
          ) : (
            <div className="panel" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <h2 className="verification-heading">Check a registration</h2>
              <p style={{ margin: 0, color: "var(--tw-text-muted)", fontSize: "0.9rem" }}>
                Load a <span className="mono">.bundle.json</span> file or choose a Shelf card,
                then select Verify registration bundle. You can check the signature without
                supplying the original file. A valid signature does not establish author identity or creation time.
              </p>
              <LimitsBlock />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
