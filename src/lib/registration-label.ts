/** Draft-5 subject labels are opaque IDs, not filenames or author identities. */
export function subjectLabelError(value: string): string | null {
  if (!value) return "Enter a signed label. Use the suggestion or choose your own.";
  if (value.length > 64) return "Shorten the signed label to 64 characters or fewer.";
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)) {
    return "Use lowercase letters a–z, digits, dots, underscores or hyphens. Start with a letter or digit; spaces and other characters are not allowed.";
  }
  return null;
}

/** Visible, editable suggestion only. Never applied at submission or to file bytes. */
export function suggestSubjectLabel(filename: string): string {
  if (!subjectLabelError(filename)) return filename;
  const extension = /\.[a-z0-9]{1,10}$/i.exec(filename)?.[0].toLowerCase() ?? "";
  const stem = extension ? filename.slice(0, -extension.length) : filename;
  const ascii = stem.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "").replace(/-+$/, "");
  return (ascii || "artifact").slice(0, 64 - extension.length) + extension;
}
