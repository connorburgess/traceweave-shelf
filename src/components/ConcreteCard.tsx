"use client";

import React, { useMemo, useState } from "react";
import { buildReferenceMatrix, concreteFormworkFromRef } from "@/lib/crypto";
import { buildStaticHtmlEmbed, cardAiUseLine, cardFixedRecordLine } from "@/lib/embed";
import { mediaCategoryLabel, specimenImageForCategory } from "@/lib/storage";
import type { ShelfCard } from "@/lib/types";
import { ArrowUpRightIcon, CopyIcon, DownloadIcon } from "./Icons";

interface ConcreteCardProps {
  card: ShelfCard;
  showActions?: boolean;
  /** Register's preview before signing: no key has signed anything yet. */
  unsigned?: boolean;
  isInspected?: boolean;
  onInspect?: (card: ShelfCard) => void;
  onVerify?: (card: ShelfCard) => void;
  onDelete?: (card: ShelfCard) => void;
}

export function ConcreteCard({
  card,
  showActions = true,
  unsigned = false,
  isInspected = false,
  onInspect,
  onVerify,
  onDelete,
}: ConcreteCardProps) {
  const [copiedState, setCopiedState] = useState<"ref" | "html" | null>(null);

  const matrix = useMemo(() => buildReferenceMatrix(card.twRef), [card.twRef]);
  const formwork = useMemo(() => concreteFormworkFromRef(card.twRef), [card.twRef]);
  const fixedLine = cardFixedRecordLine(card);
  const aiLine = cardAiUseLine(card);
  const shortDigest = `${card.artifactSha256.slice(0, 8)}…${card.artifactSha256.slice(-4)}`;
  const specimenSrc = specimenImageForCategory(card.mediaCategory);
  const kindLabel = mediaCategoryLabel(card.mediaCategory);

  const handleCopy = async (kind: "ref" | "html") => {
    try {
      const text = kind === "ref" ? card.twRef : buildStaticHtmlEmbed(card);
      await navigator.clipboard.writeText(text);
      setCopiedState(kind);
      window.setTimeout(() => setCopiedState(null), 1800);
    } catch {
      // Fallback ignored if clipboard is restricted
    }
  };

  const handleDownloadBundle = () => {
    const blob = new Blob([JSON.stringify(card.bundle, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${card.twRef}.bundle.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // One plain claim line. The card is not a verification; the full record text
  // stays in the record itself (Verify, or the Shelf's record details).
  const timeText =
    card.timeStatus === "quorum-met" && card.notAfterUtc
      ? `claimed no later than ${card.notAfterUtc}`
      : card.timeStatus === "single-source" && card.notAfterUtc
        ? `claimed no later than ${card.notAfterUtc} (one time source)`
        : "time not proved";
  const claimText = unsigned
    ? "Not signed yet · your key signs it when you register"
    : `Signed by key ${card.keyid} · ${timeText} · not checked here`;

  return (
    <article className="concrete-card" aria-label={`Registration card for ${card.title}`}>
      {/* Upper Cast-Concrete Slab: The Work */}
      <div className="concrete-slab-upper">
        <div
          className="concrete-formwork-joint"
          style={{ left: `${formwork.jointX}%` }}
          aria-hidden="true"
        />
        <div
          className="concrete-tie-hole"
          style={{ left: `${formwork.tieLeftX}%` }}
          aria-hidden="true"
        />
        <div
          className="concrete-tie-hole"
          style={{ left: `${formwork.tieRightX}%` }}
          aria-hidden="true"
        />
        <div className="concrete-ticks" aria-hidden="true">
          {formwork.ticks.map((on, idx) => (
            <span
              key={idx}
              className={`concrete-tick${on ? " concrete-tick-on" : ""}`}
            />
          ))}
        </div>

        <div className="concrete-upper-row">
          <div className="specimen-frame">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={specimenSrc}
              alt={`Cast concrete architectural relief specimen for ${kindLabel}`}
              className="specimen-img"
              width={84}
              height={84}
            />
          </div>

          <div>
            <div className="concrete-kicker">
              <span>Traceweave Shelf</span>
              <span className="concrete-badge">{kindLabel}</span>
              {card.isSample && <span className="concrete-badge">Sample</span>}
            </div>
            <h3 className="concrete-title" dir="auto">
              {card.title}
            </h3>
            <div className="concrete-subject">
              {card.subjectName} · SHA-256 {shortDigest}
            </div>
            {aiLine && <div className="concrete-ai-line">{aiLine}</div>}
          </div>
        </div>
      </div>

      {/* Inlaid Signal Green Seam */}
      <div className="concrete-seam" aria-hidden="true" />

      {/* Lower Cast-Concrete Slab: The Record */}
      <div className="concrete-slab-lower">
        <div className="concrete-lower-grid">
          <div>
            <div className="concrete-fixed-line" title={unsigned ? undefined : fixedLine}>{claimText}</div>
            <div
              className="concrete-ref"
              title="Reference: a short name for this record. Share it so others can find and check the record."
            >
              {card.twRef}
            </div>
          </div>

          <div className="qr-box" role="img" aria-label={`Reference code matrix for ${card.twRef}`}>
            <svg viewBox="0 0 21 21" width="100%" height="100%" shapeRendering="crispEdges" aria-hidden="true">
              <rect width="21" height="21" fill="#FFFFFF" />
              {matrix.map((row, r) =>
                row.map((cell, c) =>
                  cell ? (
                    <rect key={`${r}-${c}`} x={c} y={r} width="1" height="1" fill="#111317" />
                  ) : null,
                ),
              )}
            </svg>
          </div>
        </div>

        {showActions && (
          <div className="concrete-actions">
            <button
              type="button"
              className="btn btn-sm"
              title={`Copy ${card.twRef}, a short reference to this record`}
              onClick={() => handleCopy("ref")}
            >
              <CopyIcon />
              {copiedState === "ref" ? "Copied reference" : "Copy reference"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              title="The record file. Anyone can check it with Verify, without your original file."
              onClick={handleDownloadBundle}
            >
              <DownloadIcon />
              {card.isSample ? "Download sample record" : "Download record (.bundle.json)"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              title="A small HTML badge for a web page. It works without JavaScript."
              onClick={() => handleCopy("html")}
            >
              <CopyIcon />
              {copiedState === "html" ? "Copied web badge" : "Copy web badge (HTML)"}
            </button>
            {onVerify && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onVerify(card)}
              >
                Verify
                <ArrowUpRightIcon size={13} />
              </button>
            )}
            {onInspect && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-expanded={isInspected}
                onClick={() => onInspect(card)}
              >
                Details
              </button>
            )}
            {onDelete && (
              <div
                style={{
                  marginLeft: "auto",
                  paddingLeft: "0.5rem",
                  borderLeft: "1px solid var(--tw-slab-joint)",
                }}
              >
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  aria-label={`Remove ${card.title} from this Shelf`}
                  onClick={() => onDelete(card)}
                  style={{ color: "var(--tw-mismatch)" }}
                >
                  Remove
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
