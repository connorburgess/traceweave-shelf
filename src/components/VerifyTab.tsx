"use client";

import React, { useEffect, useRef, useState } from "react";
import type { ShelfCard, VerificationResultJson, VerifierPolicy } from "@/lib/types";
import { runOfflineVerify } from "@/lib/wasm";
import { ArrowUpRightIcon } from "./Icons";
import { LimitsBlock } from "./LimitsBlock";

interface VerifyTabProps {
  cards: ShelfCard[];
  policy: VerifierPolicy;
  preloadedCard: ShelfCard | null;
}

export function VerifyTab({
  cards,
  policy,
  preloadedCard,
}: VerifyTabProps) {
  const [bundleJson, setBundleJson] = useState(() =>
    preloadedCard ? JSON.stringify(preloadedCard.bundle, null, 2) : "",
  );
  const [bundleName, setBundleName] = useState(() =>
    preloadedCard ? `${preloadedCard.twRef}.bundle.json` : "",
  );
  const [artifactBytes, setArtifactBytes] = useState<Uint8Array | null>(() =>
    preloadedCard?.sampleArtifactText
      ? new TextEncoder().encode(preloadedCard.sampleArtifactText)
      : null,
  );
  const [artifactName, setArtifactName] = useState(() =>
    preloadedCard?.sampleArtifactText ? preloadedCard.subjectName : "",
  );
  const [allowSimulated, setAllowSimulated] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    twRef: string;
    verification: VerificationResultJson;
    renderedText: string;
  } | null>(null);

  const bundleInputRef = useRef<HTMLInputElement | null>(null);
  const artifactInputRef = useRef<HTMLInputElement | null>(null);

  const executeVerify = async (
    nextBundleJson: string,
    nextArtifactBytes: Uint8Array | null,
    nextAllowSim: boolean,
  ) => {
    if (!nextBundleJson.trim()) {
      setError("Load or paste a .bundle.json file to verify.");
      return;
    }
    setError(null);
    setRunning(true);
    try {
      const out = await runOfflineVerify({
        bundleJson: nextBundleJson,
        policyJson: JSON.stringify(policy),
        artifactBytes: nextArtifactBytes,
        allowSimulated: nextAllowSim,
      });
      setResult(out);
    } catch (err) {
      setResult(null);
      setError(err instanceof Error ? err.message : "Verification failed.");
    } finally {
      setRunning(false);
    }
  };

  useEffect(() => {
    if (!preloadedCard) return;
    let cancelled = false;
    const json = JSON.stringify(preloadedCard.bundle, null, 2);
    const bytes = preloadedCard.sampleArtifactText
      ? new TextEncoder().encode(preloadedCard.sampleArtifactText)
      : null;
    runOfflineVerify({
      bundleJson: json,
      policyJson: JSON.stringify(policy),
      artifactBytes: bytes,
      allowSimulated: false,
    })
      .then((out) => {
        if (!cancelled) {
          setResult(out);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Verification failed.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [preloadedCard, policy]);

  const handleLoadCard = (card: ShelfCard) => {
    const json = JSON.stringify(card.bundle, null, 2);
    const bytes = card.sampleArtifactText
      ? new TextEncoder().encode(card.sampleArtifactText)
      : null;
    setBundleJson(json);
    setBundleName(`${card.twRef}.bundle.json`);
    setArtifactBytes(bytes);
    setArtifactName(bytes ? card.subjectName : "");
    void executeVerify(json, bytes, allowSimulated);
  };

  const outcomeChipClass = (outcome: string) => {
    if (["ok", "valid", "trusted", "match", "quorum-met"].includes(outcome)) {
      return "chip chip-ok";
    }
    if (
      ["invalid", "mismatch", "untrusted", "disputed", "compromised", "revoked"].includes(outcome)
    ) {
      return "chip chip-mismatch";
    }
    return "chip chip-neutral";
  };

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="section-title">Verify registration bundle</h1>
          <p className="section-lead">
            Inspect any <span className="mono">.bundle.json</span> registration offline using the
            Traceweave WASM verifier and your local trust policy. Optionally supply the artifact
            file to check exact byte digest and salted possession.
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
              onClick={() => handleLoadCard(c)}
            >
              {c.subjectName}
            </button>
          ))}
        </div>
      )}

      <div className="workbench-grid">
        <div className="panel" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          <div>
            <div className="field-label">1. Registration bundle (.bundle.json)</div>
            <input
              ref={bundleInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: "none" }}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setBundleName(f.name);
                  setBundleJson(await f.text());
                }
              }}
            />
            <div
              className="dropzone"
              onDragOver={(e) => e.preventDefault()}
              onDrop={async (e) => {
                e.preventDefault();
                const f = e.dataTransfer.files?.[0];
                if (f) {
                  setBundleName(f.name);
                  setBundleJson(await f.text());
                }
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
              <div style={{ fontWeight: 500, fontSize: "0.9rem" }}>
                {bundleName || "Drop .bundle.json here, or click to select"}
              </div>
              <div className="field-hint">
                Or paste raw bundle JSON below.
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
            <div className="field-label">2. Artifact file (optional, for byte-match check)</div>
            <input
              ref={artifactInputRef}
              type="file"
              style={{ display: "none" }}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setArtifactName(f.name);
                  setArtifactBytes(new Uint8Array(await f.arrayBuffer()));
                }
              }}
            />
            <div
              className="dropzone"
              style={{ padding: "0.9rem" }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={async (e) => {
                e.preventDefault();
                const f = e.dataTransfer.files?.[0];
                if (f) {
                  setArtifactName(f.name);
                  setArtifactBytes(new Uint8Array(await f.arrayBuffer()));
                }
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
              <div style={{ fontSize: "0.86rem", fontWeight: 500 }}>
                {artifactBytes
                  ? `${artifactName} (${artifactBytes.byteLength.toLocaleString()} bytes)`
                  : "Drop artifact file to check digest & possession (optional)"}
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
                Clear artifact file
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
            Allow simulated placeholder time fixtures (marked explicitly in §11 output)
          </label>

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
              {error}
            </div>
          )}

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.75rem",
              paddingTop: "0.75rem",
              borderTop: "1px solid var(--tw-border)",
            }}
          >
            <span className="mono" style={{ fontSize: "0.74rem", color: "var(--tw-text-muted)" }}>
              Trusted keys in policy: {policy.trustedKeys.length}
            </span>
            <button
              type="button"
              className="btn btn-primary"
              disabled={running || !bundleJson.trim()}
              onClick={() => void executeVerify(bundleJson, artifactBytes, allowSimulated)}
            >
              {running ? "Verifying registration…" : "Verify registration bundle"}
              <ArrowUpRightIcon size={14} />
            </button>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          {result ? (
            <>
              <div className="panel" style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}>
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
                    Computed Reference (WASM)
                  </div>
                  <div
                    className="mono"
                    style={{
                      marginTop: "0.25rem",
                      fontSize: "0.95rem",
                      fontWeight: 500,
                      color: "var(--tw-accent)",
                      wordBreak: "break-all",
                    }}
                  >
                    {result.twRef}
                  </div>
                </div>

                <div>
                  <div className="field-label">Strict §11 allow-list output</div>
                  <pre className="render-pre">{result.renderedText}</pre>
                </div>

                <div>
                  <div className="field-label">Structured verification outcomes</div>
                  <table className="ledger-table">
                    <thead>
                      <tr>
                        <th>Check</th>
                        <th>Outcome</th>
                        <th>Detail</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>Envelope &amp; Statement</td>
                        <td>
                          <span className={outcomeChipClass(result.verification.outcomes.envelope)}>
                            {result.verification.outcomes.envelope}
                          </span>
                        </td>
                        <td className="mono" style={{ fontSize: "0.76rem" }}>
                          statement: {result.verification.outcomes.statement}
                        </td>
                      </tr>
                      {result.verification.outcomes.signatures.map((sig, idx) => (
                        <tr key={sig.index}>
                          <td>Signature #{sig.index}</td>
                          <td>
                            <span className={outcomeChipClass(sig.outcome)}>{sig.outcome}</span>
                          </td>
                          <td className="mono" style={{ fontSize: "0.76rem" }}>
                            key {sig.keyid} · policy:{" "}
                            {result.verification.outcomes.signerTrust[idx]?.outcome ?? "unknown"}
                          </td>
                        </tr>
                      ))}
                      {result.verification.outcomes.subjects.map((subj, idx) => (
                        <tr key={subj.index}>
                          <td>Subject #{subj.index}</td>
                          <td>
                            <span className={outcomeChipClass(subj.outcome)}>{subj.outcome}</span>
                          </td>
                          <td className="mono" style={{ fontSize: "0.76rem" }}>
                            possession:{" "}
                            {result.verification.outcomes.possession[idx]?.outcome ?? "not-supplied"}
                          </td>
                        </tr>
                      ))}
                      {result.verification.outcomes.time?.map((t) => (
                        <tr key={t.signatureIndex}>
                          <td>Time evidence #{t.signatureIndex}</td>
                          <td>
                            <span className={outcomeChipClass(t.outcome)}>{t.outcome}</span>
                          </td>
                          <td className="mono" style={{ fontSize: "0.76rem" }}>
                            {t.notAfter
                              ? `notAfter ${t.notAfter}`
                              : `${t.distinctRoots ?? 0} of ${t.quorum ?? policy.quorum} roots`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <LimitsBlock />
            </>
          ) : (
            <div className="panel" style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <div
                className="mono"
                style={{
                  fontSize: "0.74rem",
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                  color: "var(--tw-text-muted)",
                }}
              >
                Offline Registration Verification Output
              </div>
              <p style={{ margin: 0, color: "var(--tw-text-muted)", fontSize: "0.9rem" }}>
                Drop a <span className="mono">.bundle.json</span> file on the left (or pick one of
                your Shelf cards above) to run registration verification in WebAssembly. After the
                WASM assets load, verification uses your supplied bundle, artifact and policy
                locally without contacting a verification service.
              </p>
              <LimitsBlock />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
