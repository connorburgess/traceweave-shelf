"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  CARD_SORTS,
  type CardSort,
  downloadRecordFile,
  formatClaimedDate,
  sortCards,
} from "@/lib/card-display";
import { buildPlainTextCitation, buildStaticHtmlEmbed, cardAiUseLine } from "@/lib/embed";
import { mediaCategoryLabel } from "@/lib/storage";
import type { RemovedCard } from "@/lib/stored-data";
import type { MediaCategory, ShelfCard } from "@/lib/types";
import { ConcreteCard } from "./ConcreteCard";
import { ArrowUpRightIcon, CloseIcon, CopyIcon } from "./Icons";
import { LimitsBlock } from "./LimitsBlock";

interface ShelfTabProps {
  cards: ShelfCard[];
  loadingSamples: boolean;
  /** False for a moment after the page opens, until the stored keys and cards are read. */
  storedDataRead: boolean;
  onLoadSamples: () => void;
  onClearSamples: () => void;
  onGoRegister: () => void;
  onGoVerify: () => void;
  onGoMatching: () => void;
  onBackUpKey: () => void;
  onVerifyCard: (card: ShelfCard) => void;
  /** Resolves to what Undo needs, or null if nothing was removed. */
  onDeleteCard: (card: ShelfCard) => Promise<RemovedCard | null>;
  /** Puts removed cards back where they were, for Undo. Resolves to those it could not. */
  onRestoreCards: (removed: RemovedCard[]) => Promise<RemovedCard[]>;
  /** Why the last action here changed nothing. */
  error?: string | null;
  /** The stored data cannot be read, so having no cards to show does not mean there are none. */
  unreadable?: boolean;
  /** Whether this browser holds a signing key yet ("Back up your key" waits for one). */
  hasKey: boolean;
  /** Key ids held in this browser, so a card can say it was signed with your key. */
  ownKeyIds: string[];
}

/** How long Undo stays offered after Remove (paused while the pointer or focus is on it). */
export const UNDO_REMOVE_MS = 10_000;

const CATEGORIES: Array<{ id: "all" | MediaCategory; label: string }> = [
  { id: "all", label: "All" },
  { id: "code", label: "Code" },
  { id: "writing", label: "Writing" },
  { id: "image", label: "Still Image" },
  { id: "audio", label: "Audio" },
];

export function ShelfTab({
  cards,
  loadingSamples,
  storedDataRead,
  onLoadSamples,
  onClearSamples,
  onGoRegister,
  onGoVerify,
  onGoMatching,
  onBackUpKey,
  onVerifyCard,
  onDeleteCard,
  onRestoreCards,
  error = null,
  unreadable = false,
  hasKey,
  ownKeyIds,
}: ShelfTabProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<"all" | MediaCategory>("all");
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [sort, setSort] = useState<CardSort>("newest");
  const [removed, setRemoved] = useState<RemovedCard[]>([]);
  const [undoPaused, setUndoPaused] = useState(false);
  const undoButtonRef = useRef<HTMLButtonElement | null>(null);
  const focusUndoRef = useRef(false);
  const ownKeys = useMemo(() => new Set(ownKeyIds), [ownKeyIds]);
  const errorRef = useRef<HTMLParagraphElement | null>(null);
  const recordPanelRef = useRef<HTMLElement | null>(null);
  const recordHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const recordOpenerRef = useRef<HTMLElement | null>(null);

  const hasSamples = useMemo(() => cards.some((c) => c.isSample), [cards]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matching = cards.filter((c) => {
      if (category !== "all" && c.mediaCategory !== category) return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        c.subjectName.toLowerCase().includes(q) ||
        c.twRef.toLowerCase().includes(q) ||
        c.artifactSha256.toLowerCase().includes(q)
      );
    });
    return sortCards(matching, sort);
  }, [cards, category, query, sort]);

  const inspectedCard = useMemo(
    () => cards.find((c) => c.id === inspectedId) ?? null,
    [cards, inspectedId],
  );

  // Opening a record moves the reader to it: scroll the panel into view and focus its heading.
  useEffect(() => {
    if (!inspectedId) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    recordHeadingRef.current?.focus({ preventScroll: true });
    recordPanelRef.current?.scrollIntoView?.({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
  }, [inspectedId]);

  // The control that failed can be far from the message, above all on a phone.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: "center" });
  }, [error]);

  // Undo is offered for UNDO_REMOVE_MS; hovering or focusing it holds the time.
  useEffect(() => {
    if (removed.length === 0 || undoPaused) return;
    const timer = window.setTimeout(() => setRemoved([]), UNDO_REMOVE_MS);
    return () => window.clearTimeout(timer);
  }, [removed, undoPaused]);

  // The removed card took the focused control with it, so focus moves to Undo.
  useEffect(() => {
    if (!focusUndoRef.current || removed.length === 0) return;
    focusUndoRef.current = false;
    undoButtonRef.current?.focus();
  }, [removed]);

  const removeCard = async (card: ShelfCard) => {
    const gone = await onDeleteCard(card);
    if (!gone) return;
    if (inspectedId === card.id) setInspectedId(null);
    focusUndoRef.current = true;
    setRemoved((prev) => [...prev, gone]);
  };

  const undoRemove = async () => {
    if (removed.length === 0) return;
    const refused = await onRestoreCards(removed);
    const restored = removed.filter((entry) => !refused.includes(entry));
    // A card that is not back stays here, so its record can still be downloaded.
    setRemoved((prev) => prev.filter((entry) => !restored.includes(entry)));
    if (restored.length === 0) return;
    setUndoPaused(false);
    // Back to the restored card (the last one removed), if the current filter shows it.
    const lastId = restored[restored.length - 1].card.id;
    window.requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(lastId)}"] button`);
      el?.focus();
    });
  };

  const dismissUndo = () => {
    setRemoved([]);
    setUndoPaused(false);
  };

  const openRecord = (card: ShelfCard) => {
    if (card.id === inspectedId) {
      setInspectedId(null);
      return;
    }
    recordOpenerRef.current =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null;
    setInspectedId(card.id);
  };

  const closeRecord = () => {
    setInspectedId(null);
    const opener = recordOpenerRef.current;
    recordOpenerRef.current = null;
    if (opener?.isConnected) opener.focus();
  };

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(label);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const undoToast = (
    <div
      className="undo-toast-region"
      role="status"
      aria-live="polite"
      onMouseEnter={() => setUndoPaused(true)}
      onMouseLeave={() => setUndoPaused(false)}
      onFocus={() => setUndoPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setUndoPaused(false);
      }}
    >
      {removed.length > 0 && (
        <div className="undo-toast">
          <p className="undo-toast-text">
            {removed.length === 1 ? (
              <>
                Removed <strong dir="auto">“{removed[0].card.title}”</strong> from this Shelf.
              </>
            ) : (
              <>Removed {removed.length} cards from this Shelf.</>
            )}{" "}
            <span className="undo-toast-hint">You can undo this for 10 seconds.</span>
          </p>
          <div className="undo-toast-actions">
            <button ref={undoButtonRef} type="button" className="btn btn-sm btn-primary" onClick={() => void undoRemove()}>
              Undo
            </button>
            {removed.length === 1 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => downloadRecordFile(removed[0].card)}
              >
                Download record
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              aria-label="Dismiss: keep the card removed"
              onClick={dismissUndo}
            >
              <CloseIcon size={13} />
            </button>
          </div>
        </div>
      )}
    </div>
  );

  const errorLine = error && (
    <p ref={errorRef} role="alert" className="field-error">
      {error}
    </p>
  );

  if (cards.length === 0 && unreadable) {
    return (
      <>
        <div>
          <h1 className="section-title">Your Shelf</h1>
          <p className="section-lead">Your cards cannot be shown.</p>
          {errorLine}
        </div>
        {undoToast}
      </>
    );
  }

  if (cards.length === 0) {
    return (
      <>
        <div className="landing">
          <div className="landing-main">
            <h1 className="section-title">Your Shelf</h1>
            <p className="landing-what">
              <strong>
                Shelf makes a signed record of a file&apos;s exact contents, using a key that lives
                only in this browser.
              </strong>{" "}
              Later, anyone with the record can check that a file is byte-for-byte the one you signed.
              It does not prove who made the work or when.
            </p>

            <ol className="first-steps">
              <li>
                <span className="first-step-num" aria-hidden="true">1</span>
                <div className="first-step-text">
                  <strong>Register a work</strong>
                  <span>Pick a file or paste text. Shelf signs a record of its exact bytes.</span>
                </div>
                <button type="button" className="btn btn-primary btn-sm" onClick={onGoRegister}>
                  Register a work
                </button>
              </li>
              <li className={hasKey ? undefined : "first-step-later"}>
                <span className="first-step-num" aria-hidden="true">2</span>
                <div className="first-step-text">
                  <strong>Back up your key</strong>
                  <span id="first-step-backup-hint">
                    {hasKey
                      ? "Your key and cards stay in this browser. A backup keeps a separate copy."
                      : "After your first registration. Shelf creates your key when you sign."}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={onBackUpKey}
                  disabled={!hasKey}
                  aria-describedby="first-step-backup-hint"
                >
                  Back up your key
                </button>
              </li>
              <li>
                <span className="first-step-num" aria-hidden="true">3</span>
                <div className="first-step-text">
                  <strong>Verify a record</strong>
                  <span>Check a record file, yours or someone else&apos;s, against its signature.</span>
                </div>
                <button type="button" className="btn btn-sm" onClick={onGoVerify}>
                  Verify a record
                </button>
              </li>
            </ol>

            <p className="landing-secondary">
              Want to see how code-reuse matching works? Try{" "}
              <button type="button" className="link-button" onClick={onGoMatching}>
                How matching works
              </button>
              .
            </p>
            <p className="landing-secondary">
              Or{" "}
              <button
                type="button"
                className="link-button"
                onClick={onLoadSamples}
                disabled={loadingSamples || !storedDataRead}
              >
                {loadingSamples ? "signing sample cards…" : "explore sample cards"}
              </button>
              : four fictional works, signed with your own key so you can try every action.{" "}
              <a href="https://docs.traceweave.org" target="_blank" rel="noreferrer" className="ext-link">
                Read the docs
                <ArrowUpRightIcon size={12} />
              </a>
            </p>
            {errorLine}
          </div>

          {/* Illustrations only: Register asks for the kind of work. */}
          <figure className="specimen-strip" aria-labelledby="specimen-strip-caption">
            {[
              { src: "/card-art/specimen-code.jpg", label: "Code" },
              { src: "/card-art/specimen-writing.jpg", label: "Writing" },
              { src: "/card-art/specimen-image.jpg", label: "Still Image" },
              { src: "/card-art/specimen-audio.jpg", label: "Audio" },
            ].map((item) => (
              <div key={item.label} className="specimen-strip-item">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={item.src}
                  alt=""
                  // Without this React adds a preload link, which would keep a stalled request alive (src/lib/page-load.ts).
                  fetchPriority="low"
                  width={180}
                  height={180}
                />
                <div className="specimen-strip-cap">{item.label}</div>
              </div>
            ))}
            <figcaption id="specimen-strip-caption" className="specimen-strip-caption">
              Kinds of work you can register
            </figcaption>
          </figure>
        </div>
        {undoToast}
      </>
    );
  }

  // Undo stands in the same place in every view, so it keeps focus when another tab empties the Shelf.
  return (
    <>
    <div>
      <div className="section-header">
        <div>
          <h1 className="section-title">Your Shelf</h1>
          <p className="section-lead">
            Your registration cards, kept in this browser. Pasted and sample text stays with its
            card; uploaded files are not stored.
            <br />
            Imported card claims are not verified by this display.{" "}
            <a href="https://docs.traceweave.org" target="_blank" rel="noreferrer" className="ext-link">
              How cards work
              <ArrowUpRightIcon size={12} />
            </a>
          </p>
        </div>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          {hasSamples && (
            <button type="button" className="btn" onClick={onClearSamples}>
              Clear sample cards
            </button>
          )}
          {!hasSamples && (
            <button
              type="button"
              className="btn"
              onClick={onLoadSamples}
              disabled={loadingSamples}
            >
              {loadingSamples ? "Signing samples…" : "Load sample cards"}
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={onGoRegister}>
            Register a work
            <ArrowUpRightIcon size={14} />
          </button>
        </div>
      </div>

      {errorLine}
      {hasSamples && (
        <p className="sample-note">
          <strong>Sample cards are fictional works.</strong> Shelf signed them with your own key
          so you can try Verify and the other actions. They are not records of real work; do not
          share them as if they were.
        </p>
      )}
      <div className="toolbar">
        <div className="filter-pills" role="group" aria-label="Filter cards by medium">
          {CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              className="filter-btn"
              aria-pressed={category === cat.id}
              onClick={() => setCategory(cat.id)}
            >
              {cat.label}
            </button>
          ))}
        </div>
        <div className="toolbar-end">
          <label className="sort-control">
            <span>Sort</span>
            <select className="input" value={sort} onChange={(e) => setSort(e.target.value as CardSort)}>
              {CARD_SORTS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <div style={{ width: "260px", maxWidth: "100%" }}>
            <input
              type="search"
              className="input"
              aria-label="Filter cards by title, filename, or reference"
              placeholder="Filter title, file, or tw1-…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="panel" style={{ textAlign: "center", padding: "2rem" }}>
          <p style={{ margin: 0, color: "var(--tw-text-muted)" }}>
            No cards match the current filter.
          </p>
        </div>
      ) : (
        <div className="concrete-tray">
          {/* Details open in the grid row right after their card (see .cards-grid in globals.css). */}
          <div className="cards-grid">
            {filtered.map((card) => (
              <React.Fragment key={card.id}>
                <ConcreteCard
                  card={card}
                  isInspected={inspectedId === card.id}
                  signedWithOwnKey={ownKeys.has(card.keyid)}
                  onInspect={openRecord}
                  onVerify={onVerifyCard}
                  onDelete={(removedCard) => void removeCard(removedCard)}
                />
                {inspectedCard?.id === card.id && (
            <section
              ref={recordPanelRef}
              className="panel record-panel record-panel-inline"
              aria-labelledby="record-inspection-title"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  closeRecord();
                }
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "1rem",
                  flexWrap: "wrap",
                  marginBottom: "0.9rem",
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
                      color: "var(--tw-text-muted)",
                    }}
                  >
                    Record details · {mediaCategoryLabel(inspectedCard.mediaCategory)}
                  </div>
                  <h2
                    id="record-inspection-title"
                    ref={recordHeadingRef}
                    tabIndex={-1}
                    style={{ margin: "0.2rem 0 0", fontSize: "1.1rem", fontWeight: 600 }}
                  >
                    {inspectedCard.title}
                  </h2>
                  {inspectedCard.isSample && (
                    <div className="sample-label">Sample record — fictional work</div>
                  )}
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={closeRecord}
                  aria-label="Close record details"
                >
                  <CloseIcon size={14} />
                  Close
                </button>
              </div>

              <table className="facts-table">
                <caption className="sr-only">Facts stored on this card</caption>
                <tbody>
                  <tr>
                    <th scope="row">File name</th>
                    <td className="mono">{inspectedCard.subjectName}</td>
                  </tr>
                  <tr>
                    <th scope="row">SHA-256</th>
                    <td className="mono facts-break">{inspectedCard.artifactSha256}</td>
                  </tr>
                  <tr>
                    <th scope="row">Reference</th>
                    <td className="mono facts-break">{inspectedCard.twRef}</td>
                  </tr>
                  <tr>
                    <th scope="row">Registered</th>
                    <td>
                      {formatLocalDateTime(inspectedCard.registeredAt)}
                      <span className="facts-raw mono">{inspectedCard.registeredAt}</span>
                    </td>
                  </tr>
                  {inspectedCard.claimedCreatedAt && (
                    <tr>
                      <th scope="row">You said: made</th>
                      <td>
                        {formatClaimedDate(inspectedCard.claimedCreatedAt) ?? inspectedCard.claimedCreatedAt}
                        {" · your own claim, not checked"}
                        <span className="facts-raw mono">{inspectedCard.claimedCreatedAt}</span>
                      </td>
                    </tr>
                  )}
                  {cardAiUseLine(inspectedCard) && (
                    <tr>
                      <th scope="row">AI use</th>
                      <td>{cardAiUseLine(inspectedCard)?.replace(/^AI use: /, "")}</td>
                    </tr>
                  )}
                  <tr>
                    <th scope="row">Signing key</th>
                    <td>
                      <span className="mono">{inspectedCard.keyid}</span>
                      {ownKeys.has(inspectedCard.keyid) ? " · your key, held in this browser" : ""}
                    </td>
                  </tr>
                </tbody>
              </table>

              <div className="workbench-grid">
                <div>
                  {/* Collapsed like Register's, so the limits below are the only visible copy on this screen. */}
                  <details className="verification-details verification-record">
                    <summary>What the record says (plain text)</summary>
                    <pre className="render-pre">{inspectedCard.renderedText}</pre>
                    <p className="field-hint">
                      This text was produced when the record was made. Where it says the file
                      matches, it means the file used at that time; no file is checked on this screen.
                    </p>
                  </details>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: "0.85rem", minWidth: 0 }}>
                  <div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "0.5rem",
                        flexWrap: "wrap",
                        marginBottom: "0.35rem",
                      }}
                    >
                      <span className="field-label" style={{ marginBottom: 0 }}>
                        Web badge (HTML, no scripts)
                      </span>
                      <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            copyText("plain", buildPlainTextCitation(inspectedCard))
                          }
                        >
                          <CopyIcon size={13} />
                          {copiedKey === "plain" ? "Copied text" : "Plain text"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            copyText("embed", buildStaticHtmlEmbed(inspectedCard))
                          }
                        >
                          <CopyIcon size={13} />
                          {copiedKey === "embed" ? "Copied HTML" : "Copy HTML"}
                        </button>
                      </div>
                    </div>
                    <details className="verification-details">
                      <summary>Badge HTML</summary>
                      <pre className="render-pre" style={{ maxHeight: "190px", overflow: "auto" }}>
                        {buildStaticHtmlEmbed(inspectedCard)}
                      </pre>
                    </details>
                  </div>

                  <LimitsBlock />
                </div>
              </div>
            </section>
                )}
              </React.Fragment>
            ))}
          </div>
        </div>
      )}
    </div>
    {undoToast}
    </>
  );
}

function formatLocalDateTime(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  return new Date(time).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
