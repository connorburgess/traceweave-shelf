"use client";

import { useRef, useState } from "react";
import { admitSources, EXTENSIONS, FILE_LIMIT, isSourceName, SourceNameError } from "@/lib/fingerprint";
import type { FingerprintOutput } from "@/lib/fingerprint";
import { suggestSubjectLabel } from "@/lib/registration-label";
import { COMPARE_PROFILES } from "@/lib/wasm";
import type { CompareProfileId } from "@/lib/types";

import type { CoreJobLease } from "@/lib/core-job";
import { useCoreJob } from "@/lib/use-core-job";
import { DraftBadge, MatchingNote } from "./MatchingNote";

// Keep line breaks and direction controls in a filename from rearranging the alert.
function displayFilename(name: string) {
  return name.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu,
    ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`) || "(empty name)";
}

/** Display only. Neither the File objects nor the catalogue IDs are changed. */
function filenameHints(names: string[], extension: string) {
  const reserved = new Set(names);
  const hints: { index: number; name: string; suggestion: string | null }[] = [];
  names.forEach((name, index) => {
    if (!name.toLowerCase().endsWith(extension)) {
      hints.push({ index, name, suggestion: null });
      return;
    }
    if (isSourceName(name)) return;
    const base = suggestSubjectLabel(name);
    const stem = base.slice(0, -extension.length);
    let suggestion = base;
    // Keep both the collision suffix and extension within the catalogue ID limit.
    for (let n = 2; reserved.has(suggestion); n++) {
      const suffix = `-${n}${extension}`;
      suggestion = stem.slice(0, 64 - suffix.length) + suffix;
    }
    reserved.add(suggestion);
    hints.push({ index, name, suggestion });
  });
  return hints;
}

export function FingerprintTab({lease}:{lease:CoreJobLease}) {
  const [profile, setProfile] = useState<CompareProfileId>("go-tokens");
  const [files, setFiles] = useState<File[]>([]);
  const {busy:running,status,setStatus,heartbeat,canDownload,invalidate,run}=useCoreJob(lease,"Select files and an extraction profile.");
  const [error, setError] = useState<string | ReturnType<typeof filenameHints>>("");
  const [result, setResultState] = useState<FingerprintOutput | null>(null);
  const currentResult=useRef<FingerprintOutput|null>(null);
  function setResult(value:FingerprintOutput|null){currentResult.current=value;setResultState(value);}
  const input = useRef<HTMLInputElement>(null);
  // F2: name downloads after the files that were fingerprinted, captured when the run starts.
  const runName = useRef("");

  function select(next: File[]) {
    if (running) return;
    invalidate();
    setResult(null);
    setFiles([]);
    setError("");
    try {
      admitSources(next, profile);
      setFiles(next);
      setStatus(`${next.length} ${next.length === 1 ? "file" : "files"} selected. Ready to fingerprint.`);
    } catch (err) {
      if (err instanceof SourceNameError) {
        setError(filenameHints(next.map(file => file.name), EXTENSIONS[profile]));
      } else {
        setError(err instanceof Error ? err.message : "Unable to select files.");
      }
      setStatus("Selection refused; no files were read.");
    }
  }

  function cancel() {
    invalidate();setResult(null);setStatus("Cancelled. No catalogue is available from this job.");
  }
  function start() {
    if(running)return;
    setError("");setResult(null);
    try {
      admitSources(files,profile);
      runName.current=fingerprintDownloadBase(files.map(f=>f.name),profile);
      setStatus("Starting fingerprint worker…");
      run<FingerprintOutput>(()=>new Worker(new URL("../workers/fingerprint.worker.ts",import.meta.url),{type:"module"}),{profile,files:[...files]},value=>{
        setResult(value);setStatus("Catalogue ready. Review every entry outcome before downloading.");
      },message=>{setError(message);setStatus("Fingerprinting failed. No download is available.");});
    }catch(err){setError(err instanceof Error?err.message:"Fingerprinting refused.");setStatus("Fingerprinting refused.");}
  }

  function download(value: FingerprintOutput, name: string, config=false) {
    if(!canDownload() || currentResult.current!==value)return;
    const bytes=config?new TextEncoder().encode(value.config):value.bytes;
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/json" }));
    const a = document.createElement("a"); a.href = url; a.download = name; a.click();
    // Allow the download navigation to consume its URL before releasing it.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const okCount=result?result.outcomes.filter(o=>o.code==="ok").length:0;
  const skipped=result?result.outcomes.length-okCount:0;
  return <section aria-labelledby="fingerprint-title">
    <div className="section-header"><div>
      <h1 id="fingerprint-title" className="section-title">Fingerprint<DraftBadge /></h1>
      <p className="section-lead">A fingerprint file (a catalogue) summarises your source files so they can be compared later
        without sharing the files themselves. It does include filenames and fingerprint values.</p>
    </div></div>
    <div className="panel" style={{ overflowWrap: "anywhere" }}>
      <label className="field-label" htmlFor="fingerprint-profile">Fingerprint profile</label>
      <select id="fingerprint-profile" className="input" value={profile} disabled={running}
        onChange={e => { invalidate(); setProfile(e.target.value as CompareProfileId); setFiles([]); setResult(null); setError(""); if (input.current) input.current.value = ""; setStatus("Profile changed. Select matching source files."); }}>
        {Object.values(COMPARE_PROFILES).map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
      </select>
      <div className="dropzone" style={{ marginTop: "0.85rem", cursor: "default" }} onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); if (!running) select(Array.from(e.dataTransfer.files)); }}>
        {/* Reset the picker for repeat selections. The list below holds the accepted files. */}
        <input ref={input} id="fingerprint-files" hidden type="file" multiple accept={EXTENSIONS[profile]}
          aria-label="Choose source files" disabled={running} aria-invalid={Array.isArray(error)}
          onChange={e => { select(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
        <div className="fingerprint-picker">
          <button id="fingerprint-choose" type="button" className="btn" disabled={running}
            onClick={() => input.current?.click()}
            aria-describedby={Array.isArray(error)
              ? "fingerprint-selection fingerprint-drop fingerprint-limits fingerprint-names"
              : "fingerprint-selection fingerprint-drop fingerprint-limits"}>
            Choose source files
          </button>
          <span id="fingerprint-drop">or drop them here</span>
        </div>
        <p id="fingerprint-limits" className="field-hint" style={{ marginBottom: 0 }}>
          Use {EXTENSIONS[profile]} files with different, lowercase names and no spaces (for example main{EXTENSIONS[profile]}).
          Up to {FILE_LIMIT} files, 1 MB each. Rename other files first.</p>
      </div>
      {Array.isArray(error) && (
        <div id="fingerprint-names" role="alert" className="fingerprint-names">
          <strong>Check the filenames</strong>
          <ul>
            {error.map(({ index, name, suggestion }) => (
              <li key={index}>
                File {index + 1} · <bdi>{displayFilename(name)}</bdi>
                <div>{suggestion
                  ? <>Try <code>{suggestion}</code></>
                  : <>Choose a {EXTENSIONS[profile]} file or change the profile.</>}</div>
              </li>
            ))}
          </ul>
          If you rename a file, do it on your device and select it again. Shelf uses each filename as its catalogue ID.
          Use up to 64 lowercase letters (a–z), digits, dots, underscores or hyphens.
          Start with a letter or digit.
        </div>
      )}
      <p id="fingerprint-selection" className="field-hint">
        {files.length === 0 ? "No files selected." :
          `Current selection · ${files.length} ${files.length === 1 ? "file" : "files"}. Choosing again replaces this list.`}
      </p>
      <ul>{files.map(f => <li key={f.name}>{f.name} — {f.size.toLocaleString("en-US")} bytes</li>)}</ul>
      <p className="field-hint">Files are read in this browser and are not stored. Nothing is downloaded until you choose to.</p>
      <button type="button" className="btn btn-primary" disabled={running || !files.length} onClick={start}>Fingerprint files</button>{" "}
      {running && <button type="button" className="btn" onClick={cancel}>Cancel fingerprinting</button>}
      <p role="status" aria-live="polite">{status}</p>
      <p aria-live="off">{heartbeat}</p>
      {typeof error === "string" && error && <p role="alert">{error}</p>}
      {result && <div>
        <h2>Catalogue ready</h2>
        <p><strong>{okCount} {okCount === 1 ? "file" : "files"} fingerprinted, {skipped} skipped.</strong>{" "}
          {skipped > 0 && "Skipped files stay listed in the catalogue with their reason, but they have no fingerprints. "}
          Next, use the catalogue in Catalogue comparison.</p>
        <ul>{result.outcomes.map(o => <li key={o.id}>{o.id}: {o.code}</li>)}</ul>
        <p>Download the catalogue to compare it later. The configuration file records how the fingerprints were made
          (the extraction configuration); it is not the comparison configuration that Catalogue comparison also asks for.
          Review a catalogue before sharing it.</p>
        <button type="button" className="btn" onClick={() => download(result, `${runName.current}.catalogue.json`)}>Download catalogue</button>{" "}
        <button type="button" className="btn" onClick={() => download(result, `${runName.current}.config.json`, true)}>Download exact configuration</button>
        <details className="verification-details" style={{ marginTop: "1rem" }}>
          <summary>Technical details</summary>
          <p className="mono" style={{ overflowWrap: "anywhere" }}>Catalogue SHA-256: {result.catalogueSha256}<br />Configuration SHA-256: {result.configSha256}</p>
        </details>
      </div>}
    </div>
    <MatchingNote docsHref="https://github.com/connorburgess/traceweave-shelf/blob/main/docs/fingerprint-flow.md" docsLabel="Fingerprint docs on GitHub" />
  </section>;
}

/** F2: `<first file>.<profile>` for one file, `<first file>-and-<n>-more.<profile>` for several. */
export function fingerprintDownloadBase(names: string[], profile: string): string {
  const first = names[0] ?? "fingerprint";
  return `${names.length > 1 ? `${first}-and-${names.length - 1}-more` : first}.${profile}`;
}
