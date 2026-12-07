"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { buildPlainTextCitation, buildStaticHtmlEmbed } from "@/lib/embed";
import { mediaCategoryLabel } from "@/lib/storage";
import type { MediaCategory, ShelfCard } from "@/lib/types";
import { ConcreteCard } from "./ConcreteCard";
import { ArrowUpRightIcon, CloseIcon, CopyIcon } from "./Icons";
import { LimitsBlock } from "./LimitsBlock";

interface ShelfTabProps {
  cards: ShelfCard[];
  loadingSamples: boolean;
  onLoadSamples: () => void;
  onClearSamples: () => void;
  onGoRegister: () => void;
  onGoVerify: () => void;
  onGoMatching: () => void;
  onBackUpKey: () => void;
  onVerifyCard: (card: ShelfCard) => void;
  onDeleteCard: (card: ShelfCard) => void;
}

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
  onLoadSamples,
  onClearSamples,
  onGoRegister,
  onGoVerify,
  onGoMatching,
  onBackUpKey,
  onVerifyCard,
  onDeleteCard,
}: ShelfTabProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<"all" | MediaCategory>("all");
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const recordPanelRef = useRef<HTMLElement | null>(null);
  const recordHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const recordOpenerRef = useRef<HTMLElement | null>(null);

  const hasSamples = useMemo(() => cards.some((c) => c.isSample), [cards]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return cards.filter((c) => {
      if (category !== "all" && c.mediaCategory !== category) return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        c.subjectName.toLowerCase().includes(q) ||
        c.twRef.toLowerCase().includes(q) ||
        c.artifactSha256.toLowerCase().includes(q)
      );
    });
  }, [cards, category, query]);

  const inspectedCard = useMemo(
    () => cards.find((c) => c.id === inspectedId) ?? null,
    [cards, inspectedId],
  );

  // Opening a record moves the reader to it: scroll the panel into view and focus its heading.
  useEffect(() => {
    if (!inspectedId) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    recordHeadingRef.current?.focus({ preventScroll: true });
    recordPanelRef.current?.scrollIntoView?.({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
  }, [inspectedId]);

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

  if (cards.length === 0) {
    return (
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
            <li>
              <span className="first-step-num" aria-hidden="true">2</span>
              <div className="first-step-text">
                <strong>Back up your key</strong>
                <span>Your key and cards stay in this browser. A backup keeps a separate copy.</span>
              </div>
              <button type="button" className="btn btn-sm" onClick={onBackUpKey}>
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
              disabled={loadingSamples}
            >
              {loadingSamples ? "signing sample cards…" : "explore sample cards"}
            </button>
            : four fictional works, signed with your own key so you can try every action.{" "}
            <a href="https://docs.traceweave.org" target="_blank" rel="noreferrer" className="ext-link">
              Read the docs
              <ArrowUpRightIcon size={12} />
            </a>
          </p>
        </div>

        <div className="specimen-strip" role="group" aria-label="Kinds of work you can register">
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
                alt={`Cast concrete architectural relief specimen for ${item.label}`}
                width={180}
                height={180}
              />
              <div className="specimen-strip-cap">{item.label}</div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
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

      {filtered.length === 0 ? (
        <div className="panel" style={{ textAlign: "center", padding: "2rem" }}>
          <p style={{ margin: 0, color: "var(--tw-text-muted)" }}>
            No cards match the current filter.
          </p>
        </div>
      ) : (
        <div className="concrete-tray">
          <div className="cards-grid">
            {filtered.map((card) => (
              <ConcreteCard
                key={card.id}
                card={card}
                isInspected={inspectedId === card.id}
                onInspect={openRecord}
                onVerify={onVerifyCard}
                onDelete={onDeleteCard}
              />
            ))}
          </div>
        </div>
      )}

      {inspectedCard && (
        <section
          ref={recordPanelRef}
          className="panel record-panel"
          aria-labelledby="record-inspection-title"
          style={{ marginTop: "1.25rem" }}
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

          <div className="workbench-grid">
            <div>
              {/* Collapsed like Register's, so the limits below are the only visible copy on this screen. */}
              <details className="verification-details verification-record">
                <summary>
                  Record text{" "}
                  <span className="mono record-code-label">§11 allow-list rendering</span>
                </summary>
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
    </div>
  );
}
