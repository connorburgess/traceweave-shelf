"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  BACKUP_FILE_LIMIT,
  checkByteLengthAfterRead,
  checkFileSizeBeforeRead,
  utf8ByteLength,
} from "@/lib/input-limits";
import {
  backupStatus,
  formatShelfTime,
  localBackupDateStamp,
  type RestoredBackupMarker,
} from "@/lib/card-display";
import { exportBackupPayload, parseBackupPayload } from "@/lib/storage";
import { SHELF_CHANGED, UNREADABLE, storedDataProblem, type ShelfData } from "@/lib/stored-data";
import type { LocalSigningKey, ShelfBackupPayload, ShelfCard } from "@/lib/types";
import { CloseIcon, CopyIcon, DownloadIcon } from "./Icons";

const FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), summary, input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    // checkVisibility also excludes controls inside a closed <details>, which keep an offsetParent.
    (el) =>
      (typeof el.checkVisibility === "function" ? el.checkVisibility() : el.offsetParent !== null) ||
      el === document.activeElement,
  );
}

function formatMegabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

function ShelfTime({ iso }: { iso: string }) {
  if (typeof iso !== "string") return <>Unknown time</>;
  const local = formatShelfTime(iso);
  if (!local) return <span style={{ overflowWrap: "anywhere" }}>{iso}</span>;
  const utc = iso.endsWith("Z") ? iso : new Date(iso).toISOString();
  return <time dateTime={iso} title={utc} aria-description={utc}>{local}</time>;
}

interface KeysBackupDrawerProps {
  open: boolean;
  onClose: () => void;
  /** Where focus goes on close when the element that opened the drawer is gone or was the page body. */
  returnFocusTo?: React.RefObject<HTMLElement | null>;
  keys: LocalSigningKey[];
  cards: ShelfCard[];
  trustedKeys: string[];
  lookbackDays: number;
  shelfBusy: boolean;
  lastBackupAt: string | null;
  /** The last restore from a backup file here, if any (see backupStatus in card-display). */
  restoredBackup?: RestoredBackupMarker | null;
  /** Set when the stored data cannot be read. Nothing can be saved then. */
  problem?: ShelfData["keys"]["problem"];
  /** Stored entries Shelf cannot use, which no backup holds. */
  unusableEntries?: number;
  onGenerateNewKey: () => Promise<void>;
  onAddTrustedKey: (sha256: string) => Promise<void>;
  onRemoveTrustedKey: (sha256: string) => Promise<void>;
  onChangeLookbackDays: (days: number) => void;
  onBackupExported: (iso: string) => void;
  /** What is stored at this moment, for a backup: another tab may have just saved. */
  onReadLatest: () => ShelfData;
  onImportBackup: (payload: ShelfBackupPayload) => Promise<void>;
}

export function KeysBackupDrawer({
  open,
  onClose,
  returnFocusTo,
  keys,
  cards,
  trustedKeys,
  lookbackDays,
  shelfBusy,
  lastBackupAt,
  restoredBackup = null,
  problem = null,
  unusableEntries = 0,
  onGenerateNewKey,
  onAddTrustedKey,
  onRemoveTrustedKey,
  onChangeLookbackDays,
  onBackupExported,
  onReadLatest,
  onImportBackup,
}: KeysBackupDrawerProps) {
  const [newTrustedInput, setNewTrustedInput] = useState("");
  const [trustedError, setTrustedError] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [creatingKey, setCreatingKey] = useState(false);
  const [readingBackup, setReadingBackup] = useState(false);
  const [reviewKeys, setReviewKeys] = useState<LocalSigningKey[] | null>(null);
  const [keySaved, setKeySaved] = useState(false);
  const keyButton = useRef<HTMLButtonElement | null>(null);
  const cancelRotation = useRef<HTMLButtonElement | null>(null);
  const [trustOpen, setTrustOpen] = useState(false);
  const [preview, setPreview] = useState<{
    name: string;
    payload: ShelfBackupPayload;
    before: Pick<KeysBackupDrawerProps, "cards" | "keys" | "trustedKeys" | "lookbackDays">;
  } | null>(null);
  const importRequest = useRef<symbol | null>(null);
  const importButtonRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const returnFocusRef = useRef(returnFocusTo);

  useEffect(() => {
    onCloseRef.current = onClose;
    returnFocusRef.current = returnFocusTo;
  }, [onClose, returnFocusTo]);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (cancelRotation.current) cancelRotation.current.click();
        else onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const focusables = getFocusableElements(panelRef.current);
      if (focusables.length === 0) {
        e.preventDefault();
        panelRef.current?.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !panelRef.current?.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !panelRef.current?.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      // A file read can finish after the drawer has closed and reopened.
      importRequest.current = null;
      setPreview(null);
      setReadingBackup(false);
      setReviewKeys(null);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      const target =
        prev && prev.isConnected && prev !== document.body ? prev : returnFocusRef.current?.current;
      target?.focus();
    };
  }, [open]);

  useEffect(() => {
    if (preview && open) cancelRef.current?.focus();
  }, [preview, open]);

  const reviewing = reviewKeys === keys;
  useEffect(() => {
    if (reviewing) cancelRotation.current?.focus();
  }, [reviewing]);

  if (!open) return null;

  const status = backupStatus(lastBackupAt, restoredBackup, cards);
  const hasActiveKey = keys.some((key) => key.status === "active");
  const keyBlocked = problem
    ? UNREADABLE
    : preview
      ? "Finish reviewing the backup before creating a key."
      : shelfBusy || readingBackup
        ? "Wait for Shelf to finish updating before creating a key."
        : null;

  const dismissRotation = () => {
    setReviewKeys(null);
    keyButton.current?.focus();
  };

  const createKey = async () => {
    if (creatingKey || keyBlocked || (keys.length > 0 && !reviewing)) return;
    dismissRotation();
    setKeyError(null);
    setCreatingKey(true);
    try {
      await onGenerateNewKey();
      setKeySaved(true);
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : "Could not generate or save local key.");
    } finally {
      setCreatingKey(false);
    }
  };

  const handleExportBackup = () => {
    setImportError(null);
    const latest = onReadLatest();
    const payload = exportBackupPayload(latest.keys.items, latest.cards.items, latest.trustedKeys.items, latest.lookbackDays);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const dateStamp = localBackupDateStamp(payload.exportedAt);
    a.download = `traceweave-shelf-backup-${dateStamp}.json`;
    a.click();
    URL.revokeObjectURL(url);
    // Without every key it is no backup of them, so it is not recorded as one and the reminder stays.
    if (storedDataProblem(latest) || latest.keys.items.length < latest.keys.entries.length) {
      setKeySaved(false);
      return;
    }
    try {
      onBackupExported(payload.exportedAt);
      setKeySaved(false);
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : "Backup exported, but could not record backup timestamp.",
      );
    }
  };

  const handleImportFile = async (file: File) => {
    if (creatingKey) return;
    setReviewKeys(null);
    setReadingBackup(false);
    const request = Symbol();
    importRequest.current = request;
    setPreview(null);
    setImportError(null);
    setImportSuccess(null);
    const preReadError = checkFileSizeBeforeRead(file, {
      maxBytes: BACKUP_FILE_LIMIT,
      label: "Backup file",
    });
    if (preReadError) {
      setImportError(preReadError);
      return;
    }
    try {
      setReadingBackup(true);
      const text = await file.text();
      if (request !== importRequest.current) return;
      const postReadError = checkByteLengthAfterRead(utf8ByteLength(text), {
        maxBytes: BACKUP_FILE_LIMIT,
        label: "Backup file",
      });
      if (postReadError) {
        setImportError(postReadError);
        return;
      }
      setPreview({
        name: file.name,
        payload: parseBackupPayload(text),
        before: { cards, keys, trustedKeys, lookbackDays },
      });
    } catch (err) {
      if (request !== importRequest.current) return;
      setImportError(err instanceof Error ? err.message : "Could not parse backup file.");
    } finally {
      if (request === importRequest.current) setReadingBackup(false);
    }
  };

  const dismissPreview = () => {
    setPreview(null);
    importButtonRef.current?.focus();
  };

  const shelfChanged = preview && (
    preview.before.cards !== cards || preview.before.keys !== keys ||
    preview.before.trustedKeys !== trustedKeys || preview.before.lookbackDays !== lookbackDays
  );
  const blockedReason = problem
    ? UNREADABLE
    : shelfChanged
      ? SHELF_CHANGED
      : creatingKey || shelfBusy
        ? "Wait for Shelf to finish updating."
        : null;

  const confirmImport = async () => {
    if (!preview || blockedReason) return;
    const { payload } = preview;
    dismissPreview();
    setImportError(null);
    setReplacing(true);
    try {
      await onImportBackup(payload);
      setKeySaved(false);
      setKeyError(null);
      setImportSuccess(
        `Restored ${payload.cards.length} card(s) and ${payload.keys.length} key(s).`,
      );
    } catch (err) {
      setImportError(err instanceof Error ? err.message : "Could not restore backup.");
    } finally {
      setReplacing(false);
    }
  };

  const handleAddTrusted = async (e: React.FormEvent) => {
    e.preventDefault();
    setTrustedError(null);
    const clean = newTrustedInput.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(clean)) {
      setTrustedError("Enter a 64-character hexadecimal SHA-256 public key digest.");
      return;
    }
    if (trustedKeys.includes(clean)) {
      setTrustedError("This public key digest is already in your trusted list.");
      return;
    }
    try {
      await onAddTrustedKey(clean);
      setNewTrustedInput("");
    } catch (err) {
      setTrustedError(err instanceof Error ? err.message : "Could not save trusted key.");
    }
  };

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="keys-drawer-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-panel" ref={panelRef} tabIndex={-1}>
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
            <h2
              id="keys-drawer-title"
              style={{ margin: "0.2rem 0 0", fontSize: "1.15rem", fontWeight: 600 }}
            >
              Keys &amp; Backup
            </h2>
            <p style={{ margin: "0.4rem 0 0", fontSize: "0.84rem", color: "var(--tw-text-muted)" }}>
              Shelf signs your records with a key that lives only in this browser. If browser data
              is cleared, the key and your cards are gone unless you have a backup.
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            aria-label="Close drawer"
          >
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
            Export a backup to keep a separate copy or move to another device.
          </p>
          <div className="mono" style={{ fontSize: "0.75rem", color: "var(--tw-text-muted)" }}>
            {status.prefix}
            {status.timestamp && <ShelfTime iso={status.timestamp} />}
            {status.suffix}
          </div>
          <p
            id="backup-export-warning"
            className="panel-muted"
            style={{
              margin: 0,
              padding: "0.75rem",
              borderInlineStart: "3px solid currentColor",
              color: "var(--tw-text)",
              fontSize: "0.86rem",
            }}
          >
            <strong>Exported JSON backups include your signing private keys without encryption.</strong>{" "}
            Pasted and sample artifact text retained on cards is also included.
          </p>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              aria-describedby="backup-export-warning"
              disabled={creatingKey}
              onClick={handleExportBackup}
            >
              <DownloadIcon size={13} />
              Export JSON backup
            </button>
            <button
              type="button"
              className="btn btn-sm"
              ref={importButtonRef}
              disabled={creatingKey}
              onClick={() => {
                setReviewKeys(null);
                setReadingBackup(false);
                importRequest.current = null;
                setPreview(null);
                importRef.current?.click();
              }}
            >
              Import backup
            </button>
            <input
              ref={importRef}
              disabled={creatingKey}
              type="file"
              accept=".json,application/json"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void handleImportFile(f);
              }}
            />
          </div>
          {(problem || unusableEntries > 0) && (
            <p className="field-error" style={{ margin: 0 }}>
              A backup leaves out the stored data that Shelf cannot read.
            </p>
          )}
          <div className="field-hint" style={{ marginTop: 0 }}>
            Backup imports accept JSON files up to{" "}
            <abbr title={`${BACKUP_FILE_LIMIT.toLocaleString("en-US")} bytes`}>
              {formatMegabytes(BACKUP_FILE_LIMIT)}
            </abbr>
            .
          </div>
          {preview && (
            <section
              id="backup-import-preview"
              className="panel-muted"
              aria-labelledby="backup-preview-title"
              style={{ padding: "0.85rem", fontSize: "0.86rem" }}
            >
              <h3 id="backup-preview-title" style={{ margin: 0, fontSize: "1rem" }}>
                Review backup
              </h3>
              <div style={{ overflowWrap: "anywhere", color: "var(--tw-text-muted)" }}>
                <bdi>{preview.name}</bdi>
              </div>
              <p id="backup-replacement-warning" style={{ margin: "0.65rem 0" }}>
                <strong>This will replace your Shelf data in this browser.</strong>{" "}
                Cards and signing keys missing from the backup will be removed.
                {unusableEntries > 0 && " So will the stored data that Shelf cannot read."}
                {!blockedReason && " Export your current data first to keep a copy."}
              </p>
              <table
                hidden={problem !== null}
                aria-label="Shelf data before and after import"
                style={{ width: "100%", textAlign: "end", fontVariantNumeric: "tabular-nums" }}
              >
                <thead>
                  <tr>
                    <th scope="col" style={{ textAlign: "start" }}>Data</th>
                    <th scope="col">Now</th>
                    <th scope="col">Backup</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ["Cards", cards.length, preview.payload.cards.length],
                    ["Signing keys", keys.length, preview.payload.keys.length],
                    ["Extra trusted keys", trustedKeys.length, preview.payload.trustedKeys.length],
                    ["Look-back (days)", lookbackDays, preview.payload.compromiseLookbackDays],
                  ].map(([label, current, incoming]) => (
                    <tr key={label}>
                      <th scope="row" style={{ textAlign: "start", fontWeight: 400 }}>{label}</th>
                      <td>{current}</td>
                      <td>{incoming}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {blockedReason && <p id="backup-import-blocked" role="alert">{blockedReason}</p>}
              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.75rem" }}>
                <button
                  type="button"
                  ref={cancelRef}
                  className="btn btn-sm"
                  aria-describedby={blockedReason ? "backup-import-blocked" : "backup-replacement-warning"}
                  onClick={dismissPreview}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  aria-describedby="backup-replacement-warning"
                  disabled={!!blockedReason}
                  onClick={() => void confirmImport()}
                >
                  Replace Shelf data
                </button>
              </div>
            </section>
          )}
          {/* Always here, because a screen reader announces text only in a region it already knows. */}
          <div
            role="status"
            className={replacing ? undefined : "sr-only"}
            style={{ fontSize: "0.8rem", color: "var(--tw-text-muted)" }}
          >
            {replacing && "Replacing your Shelf data…"}
          </div>
          {importError && (
            <div role="alert" style={{ fontSize: "0.8rem", color: "var(--tw-mismatch)" }}>
              {importError}
            </div>
          )}
          {importSuccess && (
            <div role="status" aria-live="polite" style={{ fontSize: "0.8rem", color: "var(--tw-verified)" }}>
              {importSuccess}
            </div>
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
              {/* No count while some cannot be read: 0 would say there are none. */}
              Your signing keys{!problem && ` (${keys.length})`}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              ref={keyButton}
              aria-expanded={keys.length ? reviewing : undefined}
              aria-disabled={creatingKey || !!keyBlocked}
              aria-describedby={keyBlocked ? "key-change-blocked" : undefined}
              onClick={() => {
                if (creatingKey || keyBlocked) return;
                if (keys.length === 0) void createKey();
                else {
                  setKeyError(null);
                  setReviewKeys(reviewing ? null : keys);
                }
              }}
            >
              {creatingKey ? "Generating…" : hasActiveKey ? "Rotate key" : "Generate key"}
            </button>
          </div>
          {keyBlocked && (
            <p id="key-change-blocked" className="field-hint" role="status">{keyBlocked}</p>
          )}
          {reviewing && (
            <section
              id="rotate-key-review"
              role="group"
              aria-labelledby="rotate-key-title"
              className="panel-muted"
              style={{ padding: "0.85rem", fontSize: "0.86rem" }}
            >
              <h3 id="rotate-key-title" style={{ margin: 0, fontSize: "1rem" }}>
                {hasActiveKey ? "Switch signing keys?" : "Create a new signing key?"}
              </h3>
              <div id="rotate-key-details">
                <p>
                  Once saved, the new key will sign registrations you start in this browser.
                  Existing cards keep their signatures. This browser keeps and trusts your old keys.
                </p>
                <p>
                  Export a backup before continuing. Export again afterward to include the new key.
                  Keep both files private. They contain unencrypted private keys.
                </p>
              </div>
              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  ref={cancelRotation}
                  aria-describedby="rotate-key-details"
                  onClick={dismissRotation}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  aria-describedby={keyBlocked ? "key-change-blocked" : "rotate-key-details"}
                  disabled={!!keyBlocked}
                  onClick={createKey}
                >
                  {hasActiveKey ? "Switch signing keys" : "Create signing key"}
                </button>
              </div>
            </section>
          )}
          {keySaved && (
            <p role="status" className="field-hint">
              New signing key saved. Export a new backup to include it.
            </p>
          )}
          {keyError && (
            <div role="alert" style={{ fontSize: "0.8rem", color: "var(--tw-mismatch)" }}>
              {keyError}
            </div>
          )}

          {keys.length === 0 && problem ? null : keys.length === 0 ? (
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
                  keyid: {k.keyid} · created <ShelfTime iso={k.createdAt} />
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
                  aria-label={`Copy key SHA-256 for ${k.label}`}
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
        <details
          className="drawer-advanced"
          open={trustOpen}
          onToggle={(e) => setTrustOpen(e.currentTarget.open)}
        >
          <summary>Trust other people&apos;s keys (advanced)</summary>
          <div className="drawer-advanced-body">
          <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--tw-text-muted)" }}>
            You only need this to check records signed by someone else. Your own keys are trusted
            automatically when verifying. To trust another person&apos;s key, add the SHA-256 they
            give you (64 characters, 0–9 and a–f).{" "}
            <a href="https://docs.traceweave.org" target="_blank" rel="noreferrer">
              How trust settings work
            </a>
          </p>

          <form onSubmit={handleAddTrusted} noValidate style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
            <label htmlFor="trusted-key-sha" className="field-label" style={{ marginBottom: 0 }}>
              Another person’s key SHA-256
            </label>
            <div style={{ display: "flex", gap: "0.4rem" }}>
              <input
                id="trusted-key-sha"
                type="text"
                className="input mono"
                style={{ fontSize: "0.78rem" }}
                placeholder="64-hex key SHA-256…"
                aria-invalid={Boolean(trustedError)}
                aria-describedby={trustedError ? "trusted-key-error" : undefined}
                value={newTrustedInput}
                onChange={(e) => {
                  setNewTrustedInput(e.target.value);
                  if (trustedError) setTrustedError(null);
                }}
              />
              <button
                type="submit"
                className="btn btn-sm"
                disabled={!newTrustedInput.trim()}
              >
                Add
              </button>
            </div>
            {trustedError && (
              <div id="trusted-key-error" role="alert" className="field-error" style={{ marginTop: 0 }}>
                {trustedError}
              </div>
            )}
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
                    aria-label={`Remove trusted key ${sha.slice(0, 12)}`}
                    onClick={async () => {
                      setTrustedError(null);
                      try {
                        await onRemoveTrustedKey(sha);
                      } catch (err) {
                        setTrustedError(
                          err instanceof Error ? err.message : "Could not update trusted keys.",
                        );
                      }
                    }}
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
              onChange={(e) => {
                setTrustedError(null);
                const nextDays = Math.max(0, Math.min(365, Number(e.target.value) || 0));
                try {
                  onChangeLookbackDays(nextDays);
                } catch (err) {
                  setTrustedError(
                    err instanceof Error ? err.message : "Could not save look-back window.",
                  );
                }
              }}
            />
          </div>
          </div>
        </details>
      </div>
    </div>
  );
}
