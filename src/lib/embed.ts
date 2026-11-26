import { mediaCategoryLabel } from "./storage";
import type { ShelfCard } from "./types";

function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function cardFixedRecordLine(card: ShelfCard): string {
  if (card.timeStatus === "quorum-met" && card.notAfterUtc) {
    return `Card claim (not verified): a key signed a statement naming these bytes no later than ${card.notAfterUtc}.`;
  }
  if (card.timeStatus === "single-source" && card.notAfterUtc) {
    return `Card claim (not verified): a key signed a statement naming these bytes no later than ${card.notAfterUtc} (according to one time source only).`;
  }
  return "Card claim (not verified): a key signed a statement naming these bytes. Card reports no proved time for this key.";
}

export function cardAiUseLine(card: ShelfCard): string | null {
  if (!card.aiUse) return null;
  if (card.aiUse.declared === "no-generative-ai") {
    return "AI use: no generative AI · declared, not checked";
  }
  const detail = card.aiUse.tool ? ` (${card.aiUse.tool})` : "";
  if (card.aiUse.declared === "modified") {
    return `AI use: modified with AI${detail} · declared, not checked`;
  }
  return `AI use: generated with AI${detail} · declared, not checked`;
}

/**
 * Generates a self-contained, zero-JavaScript static HTML embed card that stays 100% readable
 * even when CSS is disabled.
 */
export function buildStaticHtmlEmbed(card: ShelfCard): string {
  const fixedLine = cardFixedRecordLine(card);
  const aiLine = cardAiUseLine(card);
  const kindLabel = mediaCategoryLabel(card.mediaCategory);
  const shortDigest = `${card.artifactSha256.slice(0, 8)}…${card.artifactSha256.slice(-4)}`;

  return `<!-- Traceweave Shelf Static Card (zero JS, readable with CSS off) -->
<aside class="tw-shelf-card" style="max-width:440px;border:1px solid #D2D4D8;border-radius:2px;background:#F4F4EF;color:#111317;font-family:'IBM Plex Sans',Helvetica,Arial,sans-serif;line-height:1.45;">
  <div style="padding:16px 18px 14px;border-bottom:2px solid #096B56;">
    <div style="font-size:11px;letter-spacing:0.06em;text-transform:uppercase;color:#50555E;font-family:'IBM Plex Mono',monospace;">
      Traceweave Shelf · ${escapeHtml(kindLabel)}
    </div>
    <div style="margin-top:6px;font-size:17px;font-weight:600;color:#111317;">
      ${escapeHtml(card.title)}
    </div>
    <div style="margin-top:2px;font-size:12px;color:#50555E;font-family:'IBM Plex Mono',monospace;">
      ${escapeHtml(card.subjectName)} · SHA-256 ${escapeHtml(shortDigest)}
    </div>${
      aiLine
        ? `\n    <div style="margin-top:8px;font-size:12px;color:#50555E;">${escapeHtml(aiLine)}</div>`
        : ""
    }
  </div>
  <div style="padding:14px 18px 16px;background:#EAEAE4;">
    <div style="font-size:13px;color:#111317;">
      ${escapeHtml(fixedLine)}
    </div>
    <div style="margin-top:8px;font-size:12px;font-family:'IBM Plex Mono',monospace;color:#096B56;word-break:break-all;">
      ${escapeHtml(card.twRef)}
    </div>
    <div style="margin-top:8px;font-size:11px;color:#50555E;">
      Not a verification — check the record in your own Traceweave Shelf or CLI. First to register is not first to create.
    </div>
  </div>
</aside>`;
}

export function buildPlainTextCitation(card: ShelfCard): string {
  const lines = [
    `Traceweave Shelf · ${card.title} (${card.subjectName})`,
    `Reference: ${card.twRef}`,
    `SHA-256: ${card.artifactSha256}`,
    cardFixedRecordLine(card),
  ];
  const aiLine = cardAiUseLine(card);
  if (aiLine) lines.push(aiLine);
  lines.push("Not a verification — check the record. First to register is not first to create.");
  return lines.join("\n");
}
