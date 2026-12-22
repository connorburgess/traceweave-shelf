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
import {
  describeVerificationError,
  isFileMismatchError,
  summarizeVerification,
} from "@/lib/verification-summary";
import {
  extractRecordClaims,
  formatKeyFingerprint,
  formatShelfPickerOption,
  isDevTestingMode,
  type KeyFingerprintDisplay,
} from "@/lib/verify-display";
import type { OfflineVerifyInput, OfflineVerifyOutput } from "@/lib/wasm";
import type { CoreJobLease } from "@/lib/core-job";
import { moveFocus, STOPPED_ON_LEAVE, useCoreJob } from "@/lib/use-core-job";
import { ArrowUpRightIcon } from "./Icons";
import { LimitsBlock } from "./LimitsBlock";

const CHECK_FINISHED = "Check finished.";
const HOW_IT_WORKS_URL = "https://docs.traceweave.org/docs/how-it-works";

/** Plain size for people; exact byte counts stay in errors and tooltips. */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes.toLocaleString("en-US")} bytes`;
  if (bytes < 1_048_576) return `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
  return `${(bytes / 1_048_576).toFixed(bytes < 10_485_760 ? 1 : 0).replace(/\.0$/, "")} MB`;
}

function KeyFingerprint({ fp }: { fp: KeyFingerprintDisplay }) {
  return (
    <code
      className="key-fingerprint mono"
      title={
        fp.raw
          ? `Full key SHA-256: ${fp.raw} (keyid prefix: ${fp.keyid})`
          : `keyid: ${fp.keyid}`
      }
    >
      <span className="key-fingerprint-prefix" title={`16-character keyid: ${fp.keyid}`}>
        {fp.prefixGrouped}
      </span>
      {fp.restGrouped ? ` ${fp.restGrouped}` : null}
    </code>
  );
}

interface VerifyTabProps {
  cards: ShelfCard[];
  policy: VerifierPolicy;
  preloadedCard: ShelfCard | null;
  lease: CoreJobLease;
  /** False while the tab is hidden: the automatic check of a preloaded card waits until it is shown. */
  shown?: boolean;
  /** Opens the Keys & Backup drawer so the user can add a sender's key after out-of-band verification. */
  onOpenKeys?: () => void;
}

export function VerifyTab({
  cards,
  policy,
  preloadedCard,
  lease,
  shown = true,
  onOpenKeys,
}: VerifyTabProps) {
  const [bundleJson, setBundleJson] = useState(() =>
    preloadedCard ? JSON.stringify(preloadedCard.bundle, null, 2) : "",
  );
  const [bundleName, setBundleName] = useState(() =>
    preloadedCard ? `${preloadedCard.twRef}.bundle.json` : "",
  );
  const [selectedCardId, setSelectedCardId] = useState(() => preloadedCard?.id ?? "");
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
  const [showSimulatedToggle] = useState(() =>
    isDevTestingMode(typeof window !== "undefined" ? window.location.search : ""),
  );
  // The verifier runs in a worker under the app's job lease: one job at a time,
  // Cancel, stale results ignored, and cancelled on tab change or unmount.
  const { busy: running, startButton, cancelButton, statusMessage, status, setStatus, invalidate, run } = useCoreJob(lease, "");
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
    fileMismatchCode?: string;
  } | null>(null);

  // Never describe earlier inputs as the current verification result.
  const result =
    checkedResult &&
    checkedResult.checkedBundle === bundleJson &&
    checkedResult.checkedArtifact === artifactBytes &&
    checkedResult.checkedSimulated === allowSimulated &&
    checkedResult.checkedPolicy === policy
      ? checkedResult
      : null;

  const bundleInputRef = useRef<HTMLInputElement | null>(null);
  const artifactInputRef = useRef<HTMLInputElement | null>(null);
  const bundlePicker = useRef<HTMLDivElement>(null);
  const artifactPicker = useRef<HTMLDivElement>(null);
  const shelfPicker = useRef<HTMLSelectElement>(null);
  const clearArtifactButton = useRef<HTMLButtonElement>(null);
  /** The picker the shown input error is about; Dismiss error returns there. */
  const inputErrorPicker = useRef(bundlePicker);

  const handleBundleFileSelected = async (file: File) => {
    inputErrorPicker.current = bundlePicker;
    setError(null);
    setInputError(null);
    const preReadError = checkFileSizeBeforeRead(file, {
      maxBytes: BUNDLE_JSON_LIMIT,
      label: "Record file",
    });
    if (preReadError) {
      setInputError(preReadError);
      return;
    }
    try {
      const text = await file.text();
      const postReadError = checkByteLengthAfterRead(utf8ByteLength(text), {
        maxBytes: BUNDLE_JSON_LIMIT,
        label: "Record file",
      });
      if (postReadError) {
        setInputError(postReadError);
        return;
      }
      setBundleName(file.name);
      setSelectedCardId("");
      setBundleJson(text);
    } catch {
      setInputError("Could not read this record file. Select it again.");
    }
  };

  const handleArtifactFileSelected = async (file: File) => {
    inputErrorPicker.current = artifactPicker;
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
    let started = false;
    run<OfflineVerifyOutput>(
      () => new Worker(new URL("../workers/verify.worker.ts", import.meta.url), { type: "module" }),
      { ...input },
      (out) => {
        onResult(out);
        setStatus(CHECK_FINISHED);
      },
      (message) => {
        // Set first: onError may start the second check, which sets its own status.
        if (started) setStatus(CHECK_FINISHED);
        onError(message);
      },
      () => {
        started = true;
        // The Shelf list is disabled while a check runs.
        moveFocus(shelfPicker.current, statusMessage.current);
        setStatus("Checking the record…");
        onStarted?.();
      },
    );
  };

  const executeVerify = (
    nextBundleJson: string,
    nextArtifactBytes: Uint8Array | null,
    nextAllowSim: boolean,
  ) => {
    if (running) return;
    setInputError(null);
    inputErrorPicker.current = bundlePicker;
    if (!nextBundleJson.trim()) {
      setInputError("Load or paste a .bundle.json record to verify.");
      return;
    }
    if (utf8ByteLength(nextBundleJson) > BUNDLE_JSON_LIMIT) {
      setInputError(
        `Record file exceeds the ${BUNDLE_JSON_LIMIT.toLocaleString("en-US")}-byte limit.`,
      );
      return;
    }
    if (nextArtifactBytes && nextArtifactBytes.byteLength > VERIFY_ARTIFACT_LIMIT) {
      inputErrorPicker.current = artifactPicker;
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
      (out) =>
        setResult({
          ...out,
          checkedBundle: nextBundleJson,
          checkedArtifact: nextArtifactBytes,
          checkedSimulated: nextAllowSim,
          checkedPolicy,
        }),
      (message) => {
        // V4: On file mismatch when an original file was supplied, check the record itself
        // without the file so the user sees whether the record's signature is genuine.
        if (started && nextArtifactBytes && isFileMismatchError(message)) {
          startVerify(
            nextBundleJson,
            null,
            nextAllowSim,
            checkedPolicy,
            (bundleOut) => {
              setResult({
                ...bundleOut,
                checkedBundle: nextBundleJson,
                checkedArtifact: nextArtifactBytes,
                checkedSimulated: nextAllowSim,
                checkedPolicy,
                fileMismatchCode: message,
              });
              setError(null);
            },
            (bundleErr) => {
              setResult(null);
              setError(bundleErr);
            },
          );
          return;
        }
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
          setResult({
            ...out,
            checkedBundle: json,
            checkedArtifact: bytes,
            checkedSimulated: false,
            checkedPolicy,
          });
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
    setSelectedCardId(card.id);
    setArtifactBytes(bytes);
    setArtifactName(bytes ? card.subjectName : "");
    executeVerify(json, bytes, allowSimulated);
  };

  const summary = result
    ? summarizeVerification(result.verification, {
        fileMismatchCode: result.fileMismatchCode,
      })
    : null;
  const recordClaims = result
    ? extractRecordClaims(result.checkedBundle, result.verification)
    : null;
  // A current result wins; an error with no result is the verifier's answer.
  const failure = error && !result ? describeVerificationError(error) : null;
  // "Finished" describes the answer on screen, so it goes when the answer does.
  const statusText = status === CHECK_FINISHED && !result && !failure ? "" : status;
  // A sample card's bundle (as loaded, or as downloaded) is labelled wherever it is checked.
  const trimmedBundle = bundleJson.trim();
  const sampleCard = trimmedBundle
    ? cards.find(
        (c) =>
          c.isSample &&
          (JSON.stringify(c.bundle, null, 2) === trimmedBundle ||
            JSON.stringify(c.bundle) === trimmedBundle),
      )
    : undefined;

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="section-title">Verify a record</h1>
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
              ref={bundlePicker}
              className="dropzone"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (e.dataTransfer.files.length > 1) {
                  inputErrorPicker.current = bundlePicker;
                  setInputError("Drop a single .bundle.json record to verify.");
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
                <span title={`${BUNDLE_JSON_LIMIT.toLocaleString("en-US")} bytes`}>
                  {formatSize(BUNDLE_JSON_LIMIT)}
                </span>
                ).
              </div>
            </div>

            {cards.length > 0 && (
              <div style={{ marginTop: "0.65rem" }}>
                <label
                  htmlFor="verify-shelf-select"
                  className="field-label"
                  style={{ marginBottom: "0.3rem" }}
                >
                  Or pick from your Shelf
                </label>
                <select
                  id="verify-shelf-select"
                  ref={shelfPicker}
                  className="select"
                  disabled={running}
                  value={selectedCardId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSelectedCardId(id);
                    const card = cards.find((c) => c.id === id);
                    if (card) handleLoadCard(card);
                  }}
                >
                  <option value="">Pick from your Shelf…</option>
                  {cards.map((c) => (
                    <option key={c.id} value={c.id}>
                      {formatShelfPickerOption(c)}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <textarea
              className="textarea mono"
              style={{ marginTop: "0.65rem", minHeight: "140px", fontSize: "0.78rem" }}
              aria-label="Record JSON (.bundle.json)"
              placeholder='{"bundleVersion":"traceweave-registration-bundle-draft-5",...}'
              value={bundleJson}
              onChange={(e) => {
                const next = e.target.value;
                setBundleJson(next);
                setBundleName(next.trim() ? "Pasted record" : "");
                setSelectedCardId("");
              }}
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
              ref={artifactPicker}
              className="dropzone"
              style={{ padding: "0.9rem" }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (e.dataTransfer.files.length > 1) {
                  inputErrorPicker.current = artifactPicker;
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
                ref={clearArtifactButton}
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ marginTop: "0.35rem" }}
                onClick={() => {
                  moveFocus(clearArtifactButton.current, artifactPicker.current);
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

          {showSimulatedToggle && (
            <details className="verify-advanced" style={{ fontSize: "0.82rem" }}>
              <summary style={{ cursor: "pointer", color: "var(--tw-text-muted)" }}>
                Advanced / testing
              </summary>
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
          )}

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
                <button type="button" className="btn btn-sm" onClick={(e) => {
                  moveFocus(e.currentTarget, inputErrorPicker.current.current);
                  setInputError(null);
                }}>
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
                <button type="button" className="btn btn-sm" onClick={(e) => {
                  moveFocus(e.currentTarget, startButton.current);
                  setError(null);
                }}>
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
                ref={startButton}
                type="button"
                className="btn btn-primary"
                disabled={running || !bundleJson.trim()}
                onClick={() => executeVerify(bundleJson, artifactBytes, allowSimulated)}
              >
                {running ? "Verifying record…" : "Verify record"}
                <ArrowUpRightIcon size={14} />
              </button>
              {/* Shown only while a check runs; kept in the tree so the job lease stays testable. */}
              <button
                ref={cancelButton}
                type="button"
                className="btn"
                disabled={!running}
                hidden={!running}
                style={running ? undefined : { display: "none" }}
                onClick={() => {
                  invalidate();
                  setStatus("Cancelled. No result from this check.");
                }}
              >
                Cancel verification
              </button>
            </div>
          </div>
          {/* Empty, it cancels the panel's gap, so the form keeps its height. */}
          <p ref={statusMessage} tabIndex={-1} role="status" aria-live="polite" style={{ margin: statusText ? 0 : "-1rem 0 0", fontSize: "0.88rem" }}>
            {statusText}
          </p>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          {failure ? (
            // A verifier failure is the answer, not a problem with the input.
            <div
              className="panel"
              role="alert"
              style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}
            >
              <div>
                <h2 className="verification-heading">{failure.headline}</h2>
                <p style={{ margin: "0.35rem 0 0" }}>{failure.detail}</p>
              </div>
              <details className="verification-details">
                <summary>Technical details</summary>
                <p style={{ margin: "0 0 0.5rem", fontSize: "0.84rem" }}>
                  {failure.reasonSentence}
                </p>
                <div className="field-label">Verifier code (unchanged)</div>
                <pre className="render-pre">{failure.code}</pre>
              </details>
            </div>
          ) : result ? (
            <div className="panel" style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}>
              {summary && (
                <>
                  <div
                    role={result.fileMismatchCode ? "alert" : "status"}
                    aria-live={result.fileMismatchCode ? undefined : "polite"}
                  >
                    <h2 className="verification-heading">{summary.headline}</h2>
                    <p style={{ margin: "0.35rem 0 0" }}>{summary.lead}</p>
                    {result.fileMismatchCode ? (
                      <p className="field-hint">
                        The checks below show the record itself — a valid signature with a
                        mismatched file means you supplied a different file, not that the record
                        was forged.
                      </p>
                    ) : (
                      <p className="field-hint">
                        Signature, local key trust, file bytes and time evidence are separate
                        checks.
                      </p>
                    )}
                  </div>

                  {recordClaims && (
                    <section
                      className="record-claims-panel"
                      aria-label="What this record says"
                    >
                      <h3 className="record-claims-heading">What this record says</h3>
                      <dl className="record-claims">
                        {recordClaims.subjects.length > 0 ? (
                          recordClaims.subjects.flatMap((sub, idx) => [
                            <div key={`name-${sub.name}-${idx}`} className="record-claim-row">
                              <dt>
                                {recordClaims.subjects.length > 1
                                  ? `File name ${idx + 1}`
                                  : "File name"}
                              </dt>
                              <dd className="mono">{sub.name}</dd>
                            </div>,
                            ...(sub.sha256
                              ? [
                                  <div key={`sha-${sub.name}-${idx}`} className="record-claim-row">
                                    <dt>
                                      {recordClaims.subjects.length > 1
                                        ? `SHA-256 ${idx + 1}`
                                        : "SHA-256"}
                                    </dt>
                                    <dd className="mono">{sub.sha256}</dd>
                                  </div>,
                                ]
                              : []),
                          ])
                        ) : (
                          <div className="record-claim-row">
                            <dt>File name</dt>
                            <dd>Not stated</dd>
                          </div>
                        )}
                        <div className="record-claim-row">
                          <dt>Claimed creation date</dt>
                          <dd>{recordClaims.claimedCreatedAtText ?? "Not stated"}</dd>
                        </div>
                        <div className="record-claim-row">
                          <dt>AI use</dt>
                          <dd>{recordClaims.aiUseText ?? "Not stated"}</dd>
                        </div>
                        {recordClaims.signingKeys.length > 0 && (
                          <div className="record-claim-row">
                            <dt>
                              {recordClaims.signingKeys.length > 1
                                ? "Signing keys"
                                : "Signing key"}
                            </dt>
                            <dd>
                              {recordClaims.signingKeys.map((fp, i) => (
                                <div key={`${fp.keyid}-${i}`}>
                                  <KeyFingerprint fp={fp} />
                                </div>
                              ))}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </section>
                  )}

                  <dl className="verification-rows">
                    {summary.rows.map((row) => {
                      const fp = row.trustKey
                        ? formatKeyFingerprint(row.trustKey.keySha256, row.trustKey.keyid)
                        : null;
                      return (
                        <div key={row.label} className="verification-row">
                          <dt>{row.label}</dt>
                          <dd>
                            <strong className={`verification-outcome verification-${row.tone}`}>
                              {row.outcome}
                            </strong>
                            <p>{row.detail}</p>
                            {fp && (
                              <div className="trust-next-step">
                                <div className="trust-fingerprint-line">
                                  <KeyFingerprint fp={fp} />
                                </div>
                                {row.trustKey?.outcome === "untrusted" && (
                                  <div className="trust-guidance">
                                    <p>
                                      Ask the sender for their key fingerprint and compare it with
                                      the full SHA-256 above (the highlighted prefix is the{" "}
                                      <span className="mono">keyid</span>). If they match, add that
                                      fingerprint in <strong>Keys &amp; Backup → Trust</strong>.
                                    </p>
                                    {onOpenKeys && (
                                      <button
                                        type="button"
                                        className="btn btn-sm"
                                        onClick={onOpenKeys}
                                      >
                                        Open Keys &amp; Backup → Trust
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </>
              )}
              <details className="verification-details verification-record">
                <summary>What the record says (plain text)</summary>
                <p className="field-hint">
                  The verifier’s required wording for this record, word for word.
                </p>
                <pre className="render-pre" aria-label="Required registration record text">
                  {result.renderedText}
                </pre>
              </details>
              <details className="verification-details verification-raw">
                <summary>Technical details and raw outcomes</summary>
                {result.fileMismatchCode && (
                  <div style={{ marginBottom: "0.75rem" }}>
                    <div className="field-label">File check error (unchanged)</div>
                    <p style={{ margin: "0 0 0.35rem", fontSize: "0.84rem" }}>
                      {describeVerificationError(result.fileMismatchCode).reasonSentence}
                    </p>
                    <pre className="render-pre">{result.fileMismatchCode}</pre>
                  </div>
                )}
                {summary && summary.possessionDetails.length > 0 && (
                  <div style={{ marginBottom: "0.75rem" }}>
                    <div className="field-label">Salted file commitment</div>
                    <p style={{ margin: "0.2rem 0 0", fontSize: "0.84rem" }}>
                      {summary.possessionDetails.join("; ")}. Checks the signed salted commitment
                      against supplied bytes, not who created or held the work at a particular time.
                    </p>
                  </div>
                )}
                <div className="field-label">Raw verification result (unchanged)</div>
                <pre className="render-pre">{JSON.stringify(result.verification, null, 2)}</pre>
              </details>
            </div>
          ) : (
            <div className="panel" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <h2 className="verification-heading">Check a record</h2>
              <p style={{ margin: 0, color: "var(--tw-text-muted)", fontSize: "0.9rem" }}>
                Load a <span className="mono">.bundle.json</span> record or pick one from your
                Shelf, then select Verify record. You can check the signature without supplying the
                original file.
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
