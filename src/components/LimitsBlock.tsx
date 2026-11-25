import React from "react";

export function LimitsBlock({ compact = false }: { compact?: boolean }) {
  return (
    <section className="limits-block" aria-label="What this record does not show">
      <div className="limits-title">What this record does not show (§11 limits)</div>
      <p>
        It does not show who created the content, that it is original, that the registrant was
        first to create it, who owns it, or that its use is permitted.
      </p>
      {!compact && (
        <>
          <p>First to register is not first to create.</p>
          <p>Comparing the times of two registrations does not show which was made first.</p>
        </>
      )}
    </section>
  );
}
