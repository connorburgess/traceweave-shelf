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
  isInspected?: boolean;
  onInspect?: (card: ShelfCard) => void;
  onVerify?: (card: ShelfCard) => void;
  onDelete?: (card: ShelfCard) => void;
}

export function ConcreteCard({
  card,
  showActions = true,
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

  const statusText =
    card.timeStatus === "quorum-met" && card.notAfterUtc
      ? `Card claim: no later than ${card.notAfterUtc}`
      : card.timeStatus === "single-source" && card.notAfterUtc
        ? `Card claim: no later than ${card.notAfterUtc} · 1 source`
        : "Card claim: signed locally · No external time source";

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
            <div className="concrete-status-line">{statusText}</div>
            <div className="concrete-fixed-line">{fixedLine}</div>
            <div className="concrete-ref" title="Traceweave registration reference">
              {card.twRef}
            </div>
            <div className="concrete-cue">
              Not a verification — check the record · Key {card.keyid}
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
              onClick={() => handleCopy("ref")}
            >
              <CopyIcon />
              {copiedState === "ref" ? "Copied tw1-" : "Copy tw1-"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={handleDownloadBundle}
            >
              <DownloadIcon />
              .bundle.json
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => handleCopy("html")}
            >
              <CopyIcon />
              {copiedState === "html" ? "Copied HTML" : "HTML embed"}
            </button>
            {onVerify && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onVerify(card)}
              >
                Verify registration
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
                Record
              </button>
            )}
            {onDelete && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-label={`Remove ${card.title}`}
                onClick={() => onDelete(card)}
                style={{ marginLeft: "auto" }}
              >
                Remove
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
