"use client";

import { useRef, useState } from "react";
import { admitSources, EXTENSIONS, FILE_LIMIT, INPUT_LIMIT, CATALOGUE_LIMIT, SOURCE_LIMIT } from "@/lib/fingerprint";
import type { FingerprintOutput } from "@/lib/fingerprint";
import { COMPARE_PROFILES } from "@/lib/wasm";
import type { CompareProfileId } from "@/lib/types";

import type { CoreJobLease } from "@/lib/core-job";
import { useCoreJob } from "@/lib/use-core-job";

export function FingerprintTab({lease}:{lease:CoreJobLease}) {
  const [profile, setProfile] = useState<CompareProfileId>("go-tokens");
  const [files, setFiles] = useState<File[]>([]);
  const {busy:running,status,setStatus,heartbeat,canDownload,invalidate,run}=useCoreJob(lease,"Select files and an extraction profile.");
  const [error, setError] = useState("");
  const [result, setResultState] = useState<FingerprintOutput | null>(null);
  const currentResult=useRef<FingerprintOutput|null>(null);
  function setResult(value:FingerprintOutput|null){currentResult.current=value;setResultState(value);}
  const input = useRef<HTMLInputElement>(null);

  function select(next: File[]) {
    if (running) return;
    invalidate();
    setResult(null);
    setFiles([]);
    setError("");
    try {
      admitSources(next, profile);
      setFiles(next);
      setStatus(`${next.length} file(s) selected. Ready to fingerprint.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to select files.");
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

  return <section aria-labelledby="fingerprint-title">
    <div className="section-header"><div>
      <h1 id="fingerprint-title" className="section-title">Fingerprint</h1>
      <p className="section-lead">Build a catalogue from selected source files. Experimental draft.
        A fingerprint or a match is not proof of ownership, authorship or copying.
        A catalogue made today says nothing about when the content existed; timestamped, signed records are M4.</p>
    </div></div>
    <div className="panel">
      <label className="field-label" htmlFor="fingerprint-profile">Fingerprint profile</label>
      <select id="fingerprint-profile" className="input" value={profile} disabled={running}
        onChange={e => { invalidate(); setProfile(e.target.value as CompareProfileId); setFiles([]); setResult(null); setError(""); if (input.current) input.current.value = ""; setStatus("Profile changed. Select matching source files."); }}>
        {Object.values(COMPARE_PROFILES).map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
      </select>
      <p id="fingerprint-limits">Select {EXTENSIONS[profile]} files with unique filenames, used unchanged as catalogue IDs.
        Names must be 1–64 lowercase ASCII letters, digits, dots, underscores or hyphens,
        beginning with a letter or digit. Rename incompatible files before selecting them.
        Maximum {SOURCE_LIMIT.toLocaleString("en-US")} bytes per source, {FILE_LIMIT} files,
        source aggregate {INPUT_LIMIT.toLocaleString("en-US")} bytes, and {INPUT_LIMIT.toLocaleString("en-US")} combined source, UTF-8 filename, configuration and numeric framing bytes.
        Catalogues are limited to {CATALOGUE_LIMIT.toLocaleString("en-US")} bytes. These are implementation limits, not frozen WEB.6 budgets.</p>
      <div className="panel-muted" onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); if (!running) select(Array.from(e.dataTransfer.files)); }}>
        <label className="field-label" htmlFor="fingerprint-files">Choose source files, or drop them here</label>
        <input ref={input} id="fingerprint-files" type="file" multiple accept={EXTENSIONS[profile]}
          disabled={running} aria-describedby="fingerprint-limits"
          onChange={e => { select(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
      </div>
      <ul>{files.map(f => <li key={f.name}>{f.name} — {f.size.toLocaleString("en-US")} bytes</li>)}</ul>
      <p>Only the selected profile is applied; filenames do not trigger automatic switching.
        After engine assets load, processing runs locally in a worker. This flow does not store files or catalogues;
        downloads occur only when you choose them. A catalogue discloses filenames, digests and fingerprints; review before sharing.</p>
      <button type="button" className="btn btn-primary" disabled={running || !files.length} onClick={start}>Fingerprint files</button>{" "}
      <button type="button" className="btn" disabled={!running} onClick={cancel}>Cancel fingerprinting</button>
      <p role="status" aria-live="polite">{status}</p>
      <p aria-live="off">{heartbeat}</p>
      {error && <p role="alert">{error}</p>}
      {result && <div>
        <h2>Catalogue ready</h2>
        <p>Error and insufficient-token entries remain in the catalogue; they are not successful fingerprints.</p>
        <ul>{result.outcomes.map(o => <li key={o.id}>{o.id}: {o.code}</li>)}</ul>
        <p className="mono" style={{ overflowWrap: "anywhere" }}>Catalogue SHA-256: {result.catalogueSha256}<br />Configuration SHA-256: {result.configSha256}</p>
        <button type="button" className="btn" onClick={() => download(result, `${profile}.catalogue.json`)}>Download catalogue</button>{" "}
        <button type="button" className="btn" onClick={() => download(result, `${profile}.config.json`, true)}>Download exact configuration</button>
      </div>}
    </div>
  </section>;
}
