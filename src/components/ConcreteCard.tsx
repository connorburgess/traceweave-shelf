"use client";

import React, { useMemo, useState } from "react";
import { buildReferenceMatrix, concreteFormworkFromRef } from "@/lib/crypto";
import {
  formatClaimedDate,
  formatLocalDate,
  downloadRecordFile,
  recordDownloadName,
} from "@/lib/card-display";
import { buildStaticHtmlEmbed, cardAiUseLine, cardFixedRecordLine } from "@/lib/embed";
import { loadStoredKeys, mediaCategoryLabel, specimenImageForCategory } from "@/lib/storage";
import type { ShelfCard } from "@/lib/types";
import { CardActionsMenu, type CardMenuItem } from "./CardActionsMenu";
import { ArrowUpRightIcon, CopyIcon, DownloadIcon } from "./Icons";

interface ConcreteCardProps {
  card: ShelfCard;
  showActions?: boolean;
  /** Register's preview before signing: no key has signed anything yet. */
  unsigned?: boolean;
  isInspected?: boolean;
  /**
   * Whether a key held in this browser signed the card. Without it, the card checks this
   * browser's stored keys itself.
   */
  signedWithOwnKey?: boolean;
  onInspect?: (card: ShelfCard) => void;
  onVerify?: (card: ShelfCard) => void;
  onDelete?: (card: ShelfCard) => void;
}

export function ConcreteCard({
  card,
  showActions = true,
  unsigned = false,
  isInspected = false,
  signedWithOwnKey,
  onInspect,
  onVerify,
  onDelete,
}: ConcreteCardProps) {
  const [copiedState, setCopiedState] = useState<"ref" | "html" | null>(null);

  const matrix = useMemo(() => (unsigned ? null : buildReferenceMatrix(card.twRef)), [unsigned, card.twRef]);
  const formwork = useMemo(() => concreteFormworkFromRef(card.twRef), [card.twRef]);
  const fixedLine = cardFixedRecordLine(card);
  const aiLine = cardAiUseLine(card);
  const shortDigest = `${card.artifactSha256.slice(0, 8)}…${card.artifactSha256.slice(-4)}`;
  const specimenSrc = specimenImageForCategory(card.mediaCategory);
  const kindLabel = mediaCategoryLabel(card.mediaCategory);
  const registeredDate = formatLocalDate(card.registeredAt);
  const claimedDate = formatClaimedDate(card.claimedCreatedAt);
  const downloadName = recordDownloadName(card);
  const signedHere = useMemo(
    () =>
      !unsigned &&
      (signedWithOwnKey ?? loadStoredKeys().some((k) => k.keyid === card.keyid)),
    [unsigned, signedWithOwnKey, card.keyid],
  );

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

  // Same bytes as always; only the file name carries the file's name and a short reference.
  const handleDownloadBundle = () => downloadRecordFile(card);

  // One plain claim line. The card is not a verification; the full record text
  // stays in the record itself (Verify, or the Shelf's record details).
  const timeText =
    card.timeStatus === "quorum-met" && card.notAfterUtc
      ? `claimed no later than ${card.notAfterUtc}`
      : card.timeStatus === "single-source" && card.notAfterUtc
        ? `claimed no later than ${card.notAfterUtc} (one time source)`
        : "time not proved";
  // The positive fact leads; the limits follow on their own line, word for word.
  const signerText = signedHere ? "Signed with your key" : `Signed by key ${card.keyid}`;
  const signedLine = registeredDate ? `${signerText} · registered ${registeredDate}` : signerText;
  const limitsLine = `${timeText} · not checked here`;

  const menuItems: CardMenuItem[] = [
    {
      id: "badge",
      label: copiedState === "html" ? "Copied web badge" : "Copy web badge (HTML)",
      onSelect: () => void handleCopy("html"),
      keepOpen: true,
    },
  ];
  if (onInspect) {
    menuItems.push({ id: "details", label: isInspected ? "Hide details" : "Details", onSelect: () => onInspect(card) });
  }
  if (onDelete) {
    menuItems.push({ id: "remove", label: "Remove from Shelf", onSelect: () => onDelete(card), danger: true });
  }

  return (
    <article
      className={`concrete-card${isInspected ? " concrete-card-inspected" : ""}`}
      aria-label={`Registration card for ${card.title}`}
      data-card-id={card.id}
    >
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
            {claimedDate && (
              <div className="concrete-claim-line" title="Your own claim when you registered. Nothing checks it.">
                You said: made {claimedDate}
              </div>
            )}
            {aiLine && <div className="concrete-ai-line">{aiLine}</div>}
          </div>
        </div>
      </div>

      {/* Inlaid Signal Green Seam */}
      <div className="concrete-seam" aria-hidden="true" />

      {/* Lower Cast-Concrete Slab: The Record */}
      <div className="concrete-slab-lower">
        <div className={`concrete-lower-grid${unsigned ? " concrete-lower-grid-unsigned" : ""}`}>
          <div>
            {unsigned ? (
              <div className="concrete-fixed-line">Not signed yet · your key signs it when you register</div>
            ) : (
              <>
                <div className="concrete-fixed-line" title={signedHere ? `Key ${card.keyid}` : undefined}>
                  {signedLine}
                </div>
                <div className="concrete-limits-line" title={fixedLine}>
                  {limitsLine}
                </div>
              </>
            )}
            <div
              className="concrete-ref"
              title={
                unsigned
                  ? "A short reference is assigned once you sign the record."
                  : "Reference: a short name for this record. Share it so others can find and check the record."
              }
            >
              {unsigned ? "Reference assigned when you sign" : card.twRef}
            </div>
          </div>

          {!unsigned && matrix && (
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
          )}
        </div>

        {showActions && (
          <div className="concrete-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              title={`The record file (${downloadName}). Anyone can check it with Verify, without your original file.`}
              onClick={handleDownloadBundle}
            >
              <DownloadIcon />
              {card.isSample ? "Download sample record" : "Download record"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              title={`Copy ${card.twRef}, a short reference to this record`}
              onClick={() => handleCopy("ref")}
            >
              <CopyIcon />
              {copiedState === "ref" ? "Copied reference" : "Copy reference"}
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
            <CardActionsMenu label={`More actions for ${card.title}`} items={menuItems} />
            <span className="sr-only" role="status">
              {copiedState === "html" ? "Web badge HTML copied" : copiedState === "ref" ? "Reference copied" : ""}
            </span>
          </div>
        )}
      </div>
    </article>
  );
}
