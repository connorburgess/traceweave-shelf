import React from "react";

/** The registration limits, word for word. Shown once per screen. */
export const REGISTRATION_LIMIT_SENTENCES = [
  "It does not show who created the content, that it is original, that the registrant was first to create it, who owns it, or that its use is permitted.",
  "First to register is not first to create.",
  "Comparing the times of two registrations does not show which was made first.",
] as const;

export function LimitsBlock({ compact = false }: { compact?: boolean }) {
  const sentences = compact ? REGISTRATION_LIMIT_SENTENCES.slice(0, 1) : REGISTRATION_LIMIT_SENTENCES;
  return (
    <section className="limits-block" aria-label="What this record does not show">
      <div className="limits-title">What this record does not show</div>
      {sentences.map((sentence) => (
        <p key={sentence}>{sentence}</p>
      ))}
    </section>
  );
}
