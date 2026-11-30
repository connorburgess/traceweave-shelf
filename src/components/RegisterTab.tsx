"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createSignedRegistrationBundle, sha256Hex } from "@/lib/crypto";
import { buildStaticHtmlEmbed } from "@/lib/embed";
import {
  inferMediaCategory,
  mediaCategoryToContentKind,
} from "@/lib/storage";
import type {
  AiUseDeclared,
  DeclaredAiUse,
  LocalSigningKey,
  MediaCategory,
  ShelfCard,
  VerifierPolicy,
} from "@/lib/types";
import { subjectLabelError, suggestSubjectLabel } from "@/lib/registration-label";
import { runOfflineVerify } from "@/lib/wasm";
import { ConcreteCard } from "./ConcreteCard";
import { ArrowUpRightIcon, CopyIcon, DownloadIcon } from "./Icons";
import { LimitsBlock } from "./LimitsBlock";

interface RegisterTabProps {
  activeKey: LocalSigningKey | null;
  policy: VerifierPolicy;
  onEnsureKey: () => Promise<LocalSigningKey>;
  onCardCreated: (card: ShelfCard) => void;
  onVerifyCard: (card: ShelfCard) => void;
}

const DEFAULT_SAMPLE_TEXT = `A registration record binds exact bytes to a signing key without uploading the work.
Keep the .bundle.json file beside your artifact so anyone can check it offline.`;

const REGISTER_FILE_LIMIT = 16_777_216; // 16 MiB local browser/WASM registration cap
const REGISTER_TEXT_LIMIT = 1_048_576; // 1 MiB pasted-text cap (retained on cards in localStorage)

export function RegisterTab({
  activeKey,
  policy,
  onEnsureKey,
  onCardCreated,
  onVerifyCard,
}: RegisterTabProps) {
  const [inputMode, setInputMode] = useState<"file" | "text">("file");
  const [readingFile, setReadingFile] = useState(false);
  const [originalFilename, setOriginalFilename] = useState("");
  const [subjectTouched, setSubjectTouched] = useState(false);
  const [suggestedLabel, setSuggestedLabel] = useState<string | null>(null);
  const [fileBytes, setFileBytes] = useState<Uint8Array | null>(null);
  const [textInput, setTextInput] = useState("");
  const [title, setTitle] = useState("");
  const [subjectName, setSubjectName] = useState("");
  const [mediaCategory, setMediaCategory] = useState<MediaCategory>("writing");
  const [aiDeclared, setAiDeclared] = useState<AiUseDeclared>("none");
  const [aiTool, setAiTool] = useState("");
  const [claimedCreatedAt, setClaimedCreatedAt] = useState("");
  const [liveSha256, setLiveSha256] = useState<string>("");
  const [isDragging, setIsDragging] = useState(false);
  const [signing, setSigning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdCard, setCreatedCard] = useState<ShelfCard | null>(null);
  const [copiedHtml, setCopiedHtml] = useState(false);
  const fileRead = useRef(0);
  const fileReadPending = useRef(false);
  // Disabled native controls do not disable custom drops or retained callbacks.
  const signingGuard = useRef(false);
  const subjectInputRef = useRef<HTMLInputElement | null>(null);
  const labelError = subjectLabelError(subjectName);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => () => { fileRead.current++; }, []);

  const activeBytes = useMemo(() => {
    if (inputMode === "file") return fileBytes;
    if (!textInput) return null;
    return new TextEncoder().encode(textInput);
  }, [inputMode, fileBytes, textInput]);

  useEffect(() => {
    let cancelled = false;
    if (!activeBytes || activeBytes.byteLength === 0) {
      return;
    }
    sha256Hex(activeBytes)
      .then((hex) => {
        if (!cancelled) setLiveSha256(hex);
      })
      .catch(() => {
        if (!cancelled) setLiveSha256("");
      });
    return () => {
      cancelled = true;
    };
  }, [activeBytes]);

  const displayedSha256 = activeBytes && activeBytes.byteLength > 0 ? liveSha256 : "";

  const handleFileSelected = async (file: File) => {
    if (signingGuard.current) return;
    setError(null);
    setCreatedCard(null);
    const generation = ++fileRead.current;
    if (typeof file.size === "number") {
      if (!Number.isSafeInteger(file.size) || file.size < 0) {
        fileReadPending.current = false;
        setReadingFile(false);
        setFileBytes(null);
        setOriginalFilename("");
        setSuggestedLabel(null);
        setError("Selected file has an invalid size; refused before reading.");
        return;
      }
      if (file.size === 0) {
        fileReadPending.current = false;
        setReadingFile(false);
        setFileBytes(null);
        setOriginalFilename("");
        setSuggestedLabel(null);
        setError("Selected file is empty (0 bytes). Choose a non-empty file to register.");
        return;
      }
      if (file.size > REGISTER_FILE_LIMIT) {
        fileReadPending.current = false;
        setReadingFile(false);
        setFileBytes(null);
        setOriginalFilename("");
        setSuggestedLabel(null);
        setError(
          `Selected file exceeds the ${REGISTER_FILE_LIMIT.toLocaleString("en-US")}-byte local registration limit; refused before reading.`,
        );
        return;
      }
    }
    fileReadPending.current = true;
    setReadingFile(true);
    setFileBytes(null);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      if (generation !== fileRead.current || signingGuard.current) return;
      if (buf.byteLength === 0) {
        setOriginalFilename("");
        setSuggestedLabel(null);
        setError("Selected file is empty (0 bytes). Choose a non-empty file to register.");
        return;
      }
      if (buf.byteLength > REGISTER_FILE_LIMIT) {
        setOriginalFilename("");
        setSuggestedLabel(null);
        setError(
          `Selected file exceeds the ${REGISTER_FILE_LIMIT.toLocaleString("en-US")}-byte local registration limit.`,
        );
        return;
      }
      const suggestion = suggestSubjectLabel(file.name);
      setFileBytes(buf);
      setOriginalFilename(file.name);
      setSubjectName(suggestion);
      setSuggestedLabel(suggestion !== file.name ? suggestion : null);
      setSubjectTouched(false);
      if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, "") || file.name);
      setMediaCategory(inferMediaCategory(file.name, file.type));
    } catch {
      if (generation === fileRead.current && !signingGuard.current) setError("Could not read this file. Select it again before signing.");
    } finally {
      if (generation === fileRead.current && !signingGuard.current) {
        fileReadPending.current = false;
        setReadingFile(false);
      }
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (signingGuard.current) return;
    setIsDragging(false);
    const dropped = e.dataTransfer.files;
    if (dropped && dropped.length > 1) {
      setError("Register accepts one file at a time. Drop a single file.");
      return;
    }
    const file = dropped?.[0];
    if (file) {
      setInputMode("file");
      await handleFileSelected(file);
    }
  };

  const previewCard: ShelfCard = useMemo(() => {
    if (createdCard) return createdCard;
    const aiUse: DeclaredAiUse | undefined =
      aiDeclared === "none"
        ? undefined
        : { declared: aiDeclared, tool: aiTool.trim() || undefined };
    return {
      id: "preview",
      twRef: "tw1-PREVIEW000000000000000000",
      title: title.trim() || "Untitled work",
      subjectName:
        subjectName.trim() || (inputMode === "text" ? "draft.txt" : "artifact.bin"),
      mediaCategory,
      contentKind: mediaCategoryToContentKind(mediaCategory),
      artifactSha256: displayedSha256 || "0".repeat(64),
      artifactBytes: activeBytes?.byteLength ?? 0,
      keyid: activeKey?.keyid ?? "local-key-pending",
      keySha256: activeKey?.keySha256 ?? "0".repeat(64),
      registeredAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      claimedCreatedAt: claimedCreatedAt.trim() || undefined,
      aiUse,
      timeStatus: "signed-only",
      bundle: {
        bundleVersion: "traceweave-registration-bundle-draft-5",
        envelope: {
          payloadType: "application/vnd.in-toto+json",
          payload: "",
          signatures: [],
        },
        verificationMaterial: { publicKeys: [] },
        timeEvidence: [],
      },
      renderedText: "",
    };
  }, [
    createdCard,
    aiDeclared,
    aiTool,
    title,
    subjectName,
    inputMode,
    mediaCategory,
    displayedSha256,
    activeBytes,
    activeKey,
    claimedCreatedAt,
  ]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (signingGuard.current) return;
    setError(null);

    // Also cover a read started before React commits the next render.
    if (fileReadPending.current) return;
    if (!activeBytes || activeBytes.byteLength === 0) {
      setError("Drop a file or paste text before signing.");
      return;
    }
    if (inputMode === "text" && activeBytes.byteLength > REGISTER_TEXT_LIMIT) {
      setError(
        `Pasted text exceeds the ${REGISTER_TEXT_LIMIT.toLocaleString("en-US")}-byte local text limit. Shorten the text or register it as a file.`,
      );
      return;
    }
    if (inputMode === "file" && activeBytes.byteLength > REGISTER_FILE_LIMIT) {
      setError(
        `Selected file exceeds the ${REGISTER_FILE_LIMIT.toLocaleString("en-US")}-byte local registration limit.`,
      );
      return;
    }

    setSubjectTouched(true);
    if (labelError) {
      setError("Review the signed subject label before signing.");
      subjectInputRef.current?.focus();
      return;
    }
    // Sign exactly the reviewed field value; never trim, default or normalize here.
    const finalSubject = subjectName;

    let normalizedCreatedAt: string | undefined;
    if (claimedCreatedAt.trim()) {
      const parsed = new Date(claimedCreatedAt.trim());
      if (Number.isNaN(parsed.getTime())) {
        setError("Claimed creation time must be a valid date or ISO-8601 UTC timestamp.");
        return;
      }
      normalizedCreatedAt = parsed.toISOString().replace(/\.\d{3}Z$/, "Z");
    }

    const trimmedTool = aiTool.trim();
    if (
      aiDeclared !== "none" &&
      aiDeclared !== "no-generative-ai" &&
      trimmedTool &&
      !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(trimmedTool)
    ) {
      setError(
        "AI tool identifier must start with a letter or digit and use only letters, digits, '.', '_', '+', or '-' (max 64 chars).",
      );
      return;
    }

    const aiUse: DeclaredAiUse | undefined =
      aiDeclared === "none"
        ? undefined
        : {
            declared: aiDeclared,
            tool: aiDeclared !== "no-generative-ai" && trimmedTool ? trimmedTool : undefined,
          };

    signingGuard.current = true;
    setIsDragging(false);
    setSigning(true);
    try {
      const key = await onEnsureKey();
      const { bundle, artifactSha256 } = await createSignedRegistrationBundle({
        subjectName: finalSubject,
        artifactBytes: activeBytes,
        contentKind: mediaCategoryToContentKind(mediaCategory),
        key,
        claimedCreatedAt: normalizedCreatedAt,
        aiUse,
      });

      const effectivePolicy: VerifierPolicy = {
        ...policy,
        trustedKeys: Array.from(new Set([...policy.trustedKeys, key.keySha256])),
      };
      const bundleJson = JSON.stringify(bundle);
      const { twRef, renderedText } = await runOfflineVerify({
        bundleJson,
        policyJson: JSON.stringify(effectivePolicy),
        artifactBytes: activeBytes,
      });

      const card: ShelfCard = {
        id: `${twRef}-${Date.now()}`,
        twRef,
        title: title.trim() || finalSubject,
        subjectName: finalSubject,
        mediaCategory,
        contentKind: mediaCategoryToContentKind(mediaCategory),
        artifactSha256,
        artifactBytes: activeBytes.byteLength,
        keyid: key.keyid,
        keySha256: key.keySha256,
        registeredAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        claimedCreatedAt: normalizedCreatedAt,
        aiUse,
        timeStatus: "signed-only",
        bundle,
        renderedText,
        sampleArtifactText: inputMode === "text" ? textInput : undefined,
      };

      onCardCreated(card);
      setCreatedCard(card);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Local signing failed.");
    } finally {
      signingGuard.current = false;
      setSigning(false);
    }
  };

  const handleCopyEmbed = async () => {
    if (!createdCard) return;
    try {
      await navigator.clipboard.writeText(buildStaticHtmlEmbed(createdCard));
      setCopiedHtml(true);
      window.setTimeout(() => setCopiedHtml(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleDownloadBundle = () => {
    if (!createdCard) return;
    const blob = new Blob([JSON.stringify(createdCard.bundle, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${createdCard.twRef}.bundle.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="section-title">Register</h1>
          <p className="section-lead">
            Sign a record of your file’s exact bytes with a local key. Review the signed label,
            then save the card and download its <span className="mono">draft-5</span> registration bundle.
          </p>
        </div>
      </div>

      <div className="workbench-grid">
        <form
          className="panel"
          aria-busy={signing}
          noValidate
          onSubmit={handleRegister}
          onChange={(e) => {
            if ((e?.target as unknown as { type?: string } | undefined)?.type === "file") return;
            setError(null);
          }}
        >
          <fieldset className="registration-fields" disabled={signing}>
          <div style={{ display: "flex", gap: "0.4rem", marginBottom: "1rem" }}>
            <button
              type="button"
              className="filter-btn"
              aria-pressed={inputMode === "file"}
              onClick={() => {
                if (signingGuard.current) return;
                setInputMode("file");
                setCreatedCard(null);
              }}
            >
              Drop or pick file
            </button>
            <button
              type="button"
              className="filter-btn"
              aria-pressed={inputMode === "text"}
              onClick={() => {
                if (signingGuard.current) return;
                fileRead.current++;
                fileReadPending.current = false;
                setReadingFile(false);
                setInputMode("text");
                setCreatedCard(null);
                if (!subjectName) setSubjectName("statement.txt");
              }}
            >
              Paste text
            </button>
            {inputMode === "text" && !textInput && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ marginLeft: "auto" }}
                onClick={() => {
                  if (signingGuard.current) return;
                  setTextInput(DEFAULT_SAMPLE_TEXT);
                  if (!title) setTitle("Archival Note");
                  if (!subjectName) setSubjectName("archival-note.txt");
                  setMediaCategory("writing");
                }}
              >
                Insert sample text
              </button>
            )}
          </div>

          {inputMode === "file" ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                style={{ display: "none" }}
                onChange={(e) => {
                  if (signingGuard.current) {
                    // A chooser opened earlier may finish now. Allow retrying the
                    // refused file later without changing the reviewed selection.
                    e.target.value = "";
                    return;
                  }
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void handleFileSelected(f);
                }}
              />
              <div
                className={`dropzone${isDragging ? " dropzone-active" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (signingGuard.current) return;
                  setIsDragging(true);
                }}
                onDragLeave={() => { if (!signingGuard.current) setIsDragging(false); }}
                onDrop={handleDrop}
                onClick={() => { if (!signingGuard.current) fileInputRef.current?.click(); }}
                role="button"
                aria-disabled={signing}
                tabIndex={signing ? -1 : 0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    if (!signingGuard.current) fileInputRef.current?.click();
                  }
                }}
              >
                <div style={{ fontWeight: 500, fontSize: "0.92rem" }}>
                  {readingFile ? "Reading selected file…" : fileBytes
                    ? `${originalFilename} (${fileBytes.byteLength.toLocaleString()} bytes)`
                    : "Drop any file here, or click to select"}
                </div>
                <div className="field-hint" style={{ marginTop: "0.35rem" }}>
                  Code, prose, images, audio, PDFs, or archives (up to {REGISTER_FILE_LIMIT.toLocaleString("en-US")} bytes). Hashed locally; zero bytes uploaded.
                </div>
              </div>
            </>
          ) : (
            <div>
              <label htmlFor="reg-text" className="field-label">
                Exact UTF-8 text bytes
              </label>
              <textarea
                id="reg-text"
                className="textarea mono"
                value={textInput}
                onChange={(e) => {
                  if (signingGuard.current) return;
                  setTextInput(e.target.value);
                  setCreatedCard(null);
                }}
                placeholder="Paste exact UTF-8 text to register…"
              />
              <span className="field-hint mono">
                {activeBytes ? `${activeBytes.byteLength.toLocaleString()} / ${REGISTER_TEXT_LIMIT.toLocaleString("en-US")} UTF-8 bytes` : `0 / ${REGISTER_TEXT_LIMIT.toLocaleString("en-US")} UTF-8 bytes`}
                {textInput.includes("\r\n") ? " · CRLF line endings detected" : ""}
              </span>
            </div>
          )}

          {displayedSha256 && (
            <div
              className="panel-muted mono"
              style={{
                marginTop: "0.9rem",
                padding: "0.65rem 0.8rem",
                fontSize: "0.75rem",
                wordBreak: "break-all",
              }}
            >
              <span style={{ color: "var(--tw-text-muted)" }}>SHA-256: </span>
              {displayedSha256}
            </div>
          )}

          <div
            className="registration-form-grid registration-identity-fields"
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "0.85rem",
              marginTop: "1rem",
            }}
          >
            <div>
              <label htmlFor="reg-title" className="field-label">
                Work title (card display)
              </label>
              <input
                id="reg-title"
                className="input"
                type="text"
                placeholder="e.g. Ledger Hash Module v0.4"
                value={title}
                onChange={(e) => !signingGuard.current && setTitle(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="reg-subject" className="field-label">
                Signed subject label
              </label>
              <input
                id="reg-subject"
                ref={subjectInputRef}
                aria-describedby={`reg-subject-hint${subjectTouched && labelError ? " reg-subject-error" : ""}`}
                aria-invalid={subjectTouched && Boolean(labelError)}
                onBlur={() => { if (!signingGuard.current) setSubjectTouched(true); }}
                className="input mono"
                type="text"
                placeholder="e.g. ledger_hash.go"
                value={subjectName}
                onChange={(e) => { if (signingGuard.current) return; setSubjectName(e.target.value); setCreatedCard(null); }}
              />
              <p id="reg-subject-hint" className="field-hint">
                1–64 ASCII characters: lowercase a–z, digits, dots, underscores or hyphens.
                Start with a letter or digit. Included in the signature; your file is unchanged.
              </p>
              {suggestedLabel && <p className="field-hint">Suggested from your filename: <span className="mono">{suggestedLabel}</span>. Review or edit before signing.</p>}
              {subjectTouched && labelError && <p id="reg-subject-error" className="field-error" role="alert">{labelError}</p>}
            </div>
          </div>

          <div
            className="registration-form-grid"
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "0.85rem",
              marginTop: "0.9rem",
            }}
          >
            <div>
              <label htmlFor="reg-medium" className="field-label">
                Type of work
              </label>
              <select
                id="reg-medium"
                className="select"
                value={mediaCategory}
                onChange={(e) => !signingGuard.current && setMediaCategory(e.target.value as MediaCategory)}
              >
                <option value="code">Code / Repository</option>
                <option value="writing">Writing / Document</option>
                <option value="image">Still Image / Photo</option>
                <option value="audio">Audio / Media</option>
              </select>
            </div>

            <div>
              <label htmlFor="reg-ai" className="field-label">
                Declared AI use (optional, not checked)
              </label>
              <select
                id="reg-ai"
                className="select"
                value={aiDeclared}
                onChange={(e) => !signingGuard.current && setAiDeclared(e.target.value as AiUseDeclared)}
              >
                <option value="none">Not specified</option>
                <option value="no-generative-ai">No generative AI</option>
                <option value="modified">Modified with AI</option>
                <option value="generated">Generated with AI</option>
              </select>
            </div>
          </div>

          {aiDeclared !== "none" && aiDeclared !== "no-generative-ai" && (
            <div style={{ marginTop: "0.85rem" }}>
              <label htmlFor="reg-ai-tool" className="field-label">
                AI tool identifier (optional)
              </label>
              <input
                id="reg-ai-tool"
                className="input mono"
                type="text"
                placeholder="e.g. izotope-rx-11"
                value={aiTool}
                onChange={(e) => !signingGuard.current && setAiTool(e.target.value)}
              />
              <span className="field-hint">
                Single token using letters, digits, <span className="mono">. _ + -</span> (no spaces).
              </span>
            </div>
          )}

          <div style={{ marginTop: "0.85rem" }}>
            <label htmlFor="reg-created" className="field-label">
              Claimed creation time UTC (optional, not proved)
            </label>
            <input
              id="reg-created"
              className="input mono"
              type="text"
              placeholder="e.g. 2026-11-25T12:00:00Z"
              value={claimedCreatedAt}
              onChange={(e) => !signingGuard.current && setClaimedCreatedAt(e.target.value)}
            />
          </div>

          {error && (
            <div
              role="alert"
              style={{
                marginTop: "0.9rem",
                padding: "0.65rem 0.85rem",
                border: "1px solid var(--tw-mismatch)",
                borderRadius: "var(--tw-radius-md)",
                background: "var(--tw-mismatch-bg)",
                color: "var(--tw-mismatch)",
                fontSize: "0.84rem",
              }}
            >
              <div className="error-feedback"><span>{error}</span><button type="button" className="btn btn-sm" onClick={() => setError(null)}>Dismiss error</button></div>
            </div>
          )}

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.75rem",
              marginTop: "1.15rem",
              paddingTop: "1rem",
              borderTop: "1px solid var(--tw-border)",
              flexWrap: "wrap",
            }}
          >
            <span className="mono" style={{ fontSize: "0.75rem", color: "var(--tw-text-muted)" }}>
              {activeKey ? `Signing key: ${activeKey.keyid}` : "Generates local Ed25519 key on sign"}
            </span>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={signing || readingFile || !activeBytes || activeBytes.byteLength === 0}
            >
              {signing ? "Signing locally…" : "Sign & save to Shelf"}
              <ArrowUpRightIcon size={14} />
            </button>
          </div>
          </fieldset>
        </form>

        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          <div>
            <div
              className="mono"
              style={{
                fontSize: "0.74rem",
                textTransform: "uppercase",
                letterSpacing: "0.05em",
                color: "var(--tw-text-muted)",
                marginBottom: "0.5rem",
              }}
            >
              {createdCard ? "Signed card (saved to Shelf)" : "Unsigned preview — card claims below are illustrative"}
            </div>
            <ConcreteCard
              card={previewCard}
              showActions={Boolean(createdCard)}
              onVerify={createdCard ? onVerifyCard : undefined}
            />
          </div>

          {createdCard && (
            <div className="panel" style={{ display: "flex", flexDirection: "column", gap: "0.85rem" }}>
              <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
                <button type="button" className="btn btn-primary btn-sm" onClick={handleDownloadBundle}>
                  <DownloadIcon size={13} />
                  Download .bundle.json
                </button>
                <button type="button" className="btn btn-sm" onClick={handleCopyEmbed}>
                  <CopyIcon size={13} />
                  {copiedHtml ? "Copied static HTML" : "Copy zero-JS HTML embed"}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onVerifyCard(createdCard)}
                >
                  Open in Verify registration
                  <ArrowUpRightIcon size={13} />
                </button>
              </div>

              <div>
                <div className="field-label">Verifier’s required record text (§11)</div>
                <pre className="render-pre">{createdCard.renderedText}</pre>
              </div>
            </div>
          )}

          <LimitsBlock />
        </div>
      </div>
    </div>
  );
}
