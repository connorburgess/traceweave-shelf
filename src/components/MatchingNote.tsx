import React, { useId } from "react";

/**
 * The one limits block for each matching page (Compare, Fingerprint,
 * Catalogue comparison, Replay report and the matching demonstrations),
 * plus the single roadmap footnote. Keep the limit sentences word for word.
 */
export function MatchingNote({
  docsHref,
  docsLabel,
  bodyBytes = false,
}: {
  /** Link to the page's docs on GitHub, where exact limits and technical detail live. */
  docsHref: string;
  docsLabel: string;
  /** Pages whose download is a comparison report body. */
  bodyBytes?: boolean;
}) {
  // Tabs stay in the page once opened, so each copy of this note needs its own heading ID.
  const titleId = useId();
  return (
    <section className="limits-block" aria-labelledby={titleId} style={{ marginTop: "1.25rem" }}>
      <h2 id={titleId} className="limits-title" style={{ fontWeight: 400 }}>
        What a match does not show
      </h2>
      <p>A fingerprint or a match is not proof of ownership, authorship or copying.</p>
      <p>A failed or insufficient-evidence comparison is not proof that reuse did not occur.</p>
      <p>A catalogue made today says nothing about when the content existed.</p>
      {bodyBytes && <p>Body bytes only, not a signed or timestamped record.</p>}
      <p>
        Exact limits and technical detail:{" "}
        <a href={docsHref} target="_blank" rel="noreferrer">
          {docsLabel}
        </a>
        .
      </p>
      <p style={{ fontSize: "0.76rem" }}>
        Signed timestamps for matches aren&rsquo;t available yet; see the{" "}
        <a href="https://traceweave.org/roadmap" target="_blank" rel="noreferrer">
          roadmap
        </a>
        .
      </p>
    </section>
  );
}

/** Header badge that replaces the repeated "Experimental draft." sentence. */
export function DraftBadge() {
  return (
    <span className="chip chip-neutral" style={{ marginLeft: "0.6rem", verticalAlign: "middle" }}>
      Experimental draft
    </span>
  );
}
