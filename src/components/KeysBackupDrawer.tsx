"use client";

import React, { useRef, useState } from "react";
import { exportBackupPayload, parseBackupPayload } from "@/lib/storage";
import type { LocalSigningKey, ShelfBackupPayload, ShelfCard } from "@/lib/types";
import { CloseIcon, CopyIcon, DownloadIcon } from "./Icons";

interface KeysBackupDrawerProps {
  open: boolean;
  onClose: () => void;
  keys: LocalSigningKey[];
  cards: ShelfCard[];
  trustedKeys: string[];
  lookbackDays: number;
  lastBackupAt: string | null;
  onGenerateNewKey: () => Promise<void>;
  onAddTrustedKey: (sha256: string) => void;
  onRemoveTrustedKey: (sha256: string) => void;
  onChangeLookbackDays: (days: number) => void;
  onBackupExported: (iso: string) => void;
  onImportBackup: (payload: ShelfBackupPayload) => void;
}

export function KeysBackupDrawer({
  open,
  onClose,
  keys,
  cards,
  trustedKeys,
  lookbackDays,
  lastBackupAt,
  onGenerateNewKey,
  onAddTrustedKey,
  onRemoveTrustedKey,
  onChangeLookbackDays,
  onBackupExported,
  onImportBackup,
}: KeysBackupDrawerProps) {
  const [newTrustedInput, setNewTrustedInput] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [creatingKey, setCreatingKey] = useState(false);
  const importRef = useRef<HTMLInputElement | null>(null);

  if (!open) return null;

  const handleExportBackup = () => {
    const payload = exportBackupPayload(keys, cards, trustedKeys, lookbackDays);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const dateStamp = payload.exportedAt.slice(0, 10);
    a.download = `traceweave-shelf-backup-${dateStamp}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onBackupExported(payload.exportedAt);
  };

  const handleImportFile = async (file: File) => {
    setImportError(null);
    setImportSuccess(null);
    try {
      const text = await file.text();
      const payload = parseBackupPayload(text);
      onImportBackup(payload);
      setImportSuccess(
        `Restored ${payload.cards.length} card(s) and ${payload.keys.length} key(s).`,
      );
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "Could not parse backup file.");
    }
  };

  const handleAddTrusted = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newTrustedInput.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(clean)) return;
    onAddTrustedKey(clean);
    setNewTrustedInput("");
  };

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Keys, local storage, and backup"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-panel">
        <div className="drawer-header">
          <div>
            <div
              className="mono"
              style={{
                fontSize: "0.7rem",
                textTransform: "uppercase",
                letterSpacing: "0.06em",
                color: "var(--tw-text-muted)",
              }}
            >
              Local Browser Storage
            </div>
            <h2 style={{ margin: "0.2rem 0 0", fontSize: "1.15rem", fontWeight: 600 }}>
              Keys &amp; Backup
            </h2>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose} aria-label="Close drawer">
            <CloseIcon size={14} />
            Close
          </button>
        </div>

        {/* Storage & Backup */}
        <section style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
          <div className="field-label" style={{ marginBottom: 0 }}>
            Backup &amp; Portability
          </div>
          <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--tw-text-muted)" }}>
            Your signing keys and cards are stored in this browser; this application creates no server copy.
            Exported JSON backups include your signing private keys without encryption.
            Pasted and sample artifact text retained on cards is also included.
            Export a backup to keep a separate copy or move to another device.
          </p>
          <div className="mono" style={{ fontSize: "0.75rem", color: "var(--tw-text-muted)" }}>
            {lastBackupAt ? `Last backup exported: ${lastBackupAt}` : "No backup exported from this browser yet."}
          </div>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={handleExportBackup}>
              <DownloadIcon size={13} />
              Export JSON backup
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => importRef.current?.click()}
            >
              Import backup
            </button>
            <input
              ref={importRef}
              type="file"
              accept=".json,application/json"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportFile(f);
              }}
            />
          </div>
          {importError && (
            <div style={{ fontSize: "0.8rem", color: "var(--tw-mismatch)" }}>{importError}</div>
          )}
          {importSuccess && (
            <div style={{ fontSize: "0.8rem", color: "var(--tw-verified)" }}>{importSuccess}</div>
          )}
        </section>

        {/* Local Ed25519 Signing Keys */}
        <section
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "0.65rem",
            paddingTop: "1rem",
            borderTop: "1px solid var(--tw-border)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.5rem",
            }}
          >
            <span className="field-label" style={{ marginBottom: 0 }}>
              Local Ed25519 Signing Keys ({keys.length})
            </span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={creatingKey}
              onClick={async () => {
                setCreatingKey(true);
                try {
                  await onGenerateNewKey();
                } finally {
                  setCreatingKey(false);
                }
              }}
            >
              {creatingKey ? "Generating…" : keys.length === 0 ? "Generate key" : "Rotate key"}
            </button>
          </div>

          {keys.length === 0 ? (
            <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--tw-text-muted)" }}>
              A local Ed25519 key is created automatically the first time you sign a work or load
              sample cards.
            </p>
          ) : (
            keys.map((k) => (
              <div key={k.keySha256} className="panel-muted" style={{ padding: "0.75rem" }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "0.5rem",
                  }}
                >
                  <span style={{ fontWeight: 500, fontSize: "0.86rem" }}>{k.label}</span>
                  <span className={k.status === "active" ? "chip chip-ok" : "chip chip-neutral"}>
                    {k.status}
                  </span>
                </div>
                <div
                  className="mono"
                  style={{ fontSize: "0.73rem", color: "var(--tw-text-muted)", marginTop: "0.35rem" }}
                >
                  keyid: {k.keyid} · created {k.createdAt}
                </div>
                <div
                  className="mono"
                  style={{
                    fontSize: "0.71rem",
                    color: "var(--tw-text)",
                    marginTop: "0.3rem",
                    wordBreak: "break-all",
                  }}
                >
                  SHA-256: {k.keySha256}
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ marginTop: "0.45rem" }}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(k.keySha256);
                      setCopiedId(k.keySha256);
                      window.setTimeout(() => setCopiedId(null), 1500);
                    } catch {
                      // ignore
                    }
                  }}
                >
                  <CopyIcon size={12} />
                  {copiedId === k.keySha256 ? "Copied key SHA-256" : "Copy key SHA-256"}
                </button>
              </div>
            ))
          )}
        </section>

        {/* Verifier Policy */}
        <section
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "0.65rem",
            paddingTop: "1rem",
            borderTop: "1px solid var(--tw-border)",
          }}
        >
          <div className="field-label" style={{ marginBottom: 0 }}>
            Verifier Trust Policy
          </div>
          <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--tw-text-muted)" }}>
            Your own local signing keys are trusted automatically when verifying. Add third-party
            64-hex public key SHA-256 digests below to trust them under your policy.
          </p>

          <form onSubmit={handleAddTrusted} style={{ display: "flex", gap: "0.4rem" }}>
            <input
              type="text"
              className="input mono"
              style={{ fontSize: "0.78rem" }}
              placeholder="64-hex key SHA-256…"
              value={newTrustedInput}
              onChange={(e) => setNewTrustedInput(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-sm"
              disabled={!/^[0-9a-fA-F]{64}$/.test(newTrustedInput.trim())}
            >
              Add
            </button>
          </form>

          {trustedKeys.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
              {trustedKeys.map((sha) => (
                <div
                  key={sha}
                  className="panel-muted"
                  style={{
                    padding: "0.45rem 0.65rem",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "0.5rem",
                  }}
                >
                  <span className="mono" style={{ fontSize: "0.72rem", wordBreak: "break-all" }}>
                    {sha}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => onRemoveTrustedKey(sha)}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}

          <div style={{ marginTop: "0.35rem" }}>
            <label htmlFor="lookback-days" className="field-label">
              Compromise look-back window (days)
            </label>
            <input
              id="lookback-days"
              type="number"
              min={0}
              max={365}
              className="input mono"
              style={{ width: "120px" }}
              value={lookbackDays}
              onChange={(e) => onChangeLookbackDays(Math.max(0, Math.min(365, Number(e.target.value) || 0)))}
            />
          </div>
        </section>
      </div>
    </div>
  );
}
