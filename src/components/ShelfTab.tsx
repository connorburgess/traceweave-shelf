"use client";

import React, { useMemo, useState } from "react";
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
  onVerifyCard,
  onDeleteCard,
}: ShelfTabProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<"all" | MediaCategory>("all");
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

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

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(label);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="section-title">Your Shelf</h1>
          <p className="section-lead">
            Registration cards held locally in this browser. Each card names exact bytes by digest
            and stores a registration bundle and a portable <span className="mono">tw1-</span> reference.
            Pasted and sample text is also retained locally; uploaded file bytes are not stored on cards.
            Imported card claims are not verified by this display.
          </p>
        </div>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          {hasSamples && (
            <button type="button" className="btn" onClick={onClearSamples}>
              Clear sample cards
            </button>
          )}
          {cards.length > 0 && !hasSamples && (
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

      {cards.length === 0 ? (
        <div className="empty-shelf">
          <div>
            <div
              className="mono"
              style={{
                fontSize: "0.74rem",
                textTransform: "uppercase",
                letterSpacing: "0.06em",
                color: "var(--tw-text-muted)",
              }}
            >
              Local specimen shelf · 0 cards
            </div>
            <h2
              style={{
                margin: "0.45rem 0 0",
                fontSize: "1.35rem",
                fontWeight: 600,
                letterSpacing: "-0.015em",
              }}
            >
              Sign any file or text locally on this device.
            </h2>
            <p
              style={{
                margin: "0.65rem 0 1.25rem",
                color: "var(--tw-text-muted)",
                fontSize: "0.92rem",
                maxWidth: "52ch",
              }}
            >
              Registration processes your selected files locally; downloads and backups are separate copies. Register code, writing, still images, or audio
              to produce a cast-concrete registration card, a verifiable{" "}
              <span className="mono">.bundle.json</span> file, and a zero-JS HTML embed.
            </p>
            <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
              <button type="button" className="btn btn-primary" onClick={onGoRegister}>
                Register a work
                <ArrowUpRightIcon size={14} />
              </button>
              <button
                type="button"
                className="btn"
                onClick={onLoadSamples}
                disabled={loadingSamples}
              >
                {loadingSamples ? "Signing sample cards…" : "Explore sample cards"}
              </button>
            </div>
          </div>

          <div className="specimen-strip" role="group" aria-label="Supported specimen media types">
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
      ) : (
        <>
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
                    onInspect={(c) => setInspectedId(c.id === inspectedId ? null : c.id)}
                    onVerify={onVerifyCard}
                    onDelete={onDeleteCard}
                  />
                ))}
              </div>
            </div>
          )}

          {inspectedCard && (
            <section
              className="panel"
              aria-labelledby="record-inspection-title"
              style={{ marginTop: "1.25rem" }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setInspectedId(null);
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
                    §11 Record Inspection · {mediaCategoryLabel(inspectedCard.mediaCategory)}
                  </div>
                  <h2
                    id="record-inspection-title"
                    style={{ margin: "0.2rem 0 0", fontSize: "1.1rem", fontWeight: 600 }}
                  >
                    {inspectedCard.title}
                  </h2>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setInspectedId(null)}
                  aria-label="Close record inspection"
                >
                  <CloseIcon size={14} />
                  Close
                </button>
              </div>

              <div className="workbench-grid">
                <div>
                  <div className="field-label">Strict §11 allow-list rendering (WASM)</div>
                  <pre className="render-pre">{inspectedCard.renderedText}</pre>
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
                        Zero-JS static HTML embed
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
                    <pre className="render-pre" style={{ maxHeight: "190px", overflow: "auto" }}>
                      {buildStaticHtmlEmbed(inspectedCard)}
                    </pre>
                  </div>

                  <LimitsBlock />
                </div>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
