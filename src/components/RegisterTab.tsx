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

export function RegisterTab({
  activeKey,
  policy,
  onEnsureKey,
  onCardCreated,
  onVerifyCard,
}: RegisterTabProps) {
  const [inputMode, setInputMode] = useState<"file" | "text">("file");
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
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
    setError(null);
    setCreatedCard(null);
    const buf = new Uint8Array(await file.arrayBuffer());
    setFileBytes(buf);
    const cleanName = file.name.replace(/[/\\]/g, "_");
    setSubjectName(cleanName);
    if (!title.trim()) {
      setTitle(cleanName.replace(/\.[^.]+$/, "") || cleanName);
    }
    setMediaCategory(inferMediaCategory(cleanName, file.type));
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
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
    setError(null);

    if (!activeBytes || activeBytes.byteLength === 0) {
      setError("Drop a file or paste text before signing.");
      return;
    }

    const finalSubject =
      subjectName.trim() || (inputMode === "text" ? "statement.txt" : "artifact.bin");
    if (finalSubject.includes("/") || finalSubject.includes("\\") || finalSubject.includes("..")) {
      setError("Subject filename must be a plain filename without path separators or '..'.");
      return;
    }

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

      setCreatedCard(card);
      onCardCreated(card);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Local signing failed.");
    } finally {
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
            Hash exact bytes with SHA-256, sign a <span className="mono">draft-5</span> DSSE
            bundle with your local Ed25519 key, and compute its <span className="mono">tw1-</span>{" "}
            reference offline via WASM.
          </p>
        </div>
      </div>

      <div className="workbench-grid">
        <form className="panel" onSubmit={handleRegister}>
          <div style={{ display: "flex", gap: "0.4rem", marginBottom: "1rem" }}>
            <button
              type="button"
              className="filter-btn"
              aria-pressed={inputMode === "file"}
              onClick={() => {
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
                  const f = e.target.files?.[0];
                  if (f) void handleFileSelected(f);
                }}
              />
              <div
                className={`dropzone${isDragging ? " dropzone-active" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
              >
                <div style={{ fontWeight: 500, fontSize: "0.92rem" }}>
                  {fileBytes
                    ? `${subjectName} (${fileBytes.byteLength.toLocaleString()} bytes)`
                    : "Drop any file here, or click to select"}
                </div>
                <div className="field-hint" style={{ marginTop: "0.35rem" }}>
                  Code, prose, images, audio, PDFs, or archives. Hashed locally; zero bytes uploaded.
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
                  setTextInput(e.target.value);
                  setCreatedCard(null);
                }}
                placeholder="Paste exact UTF-8 text to register…"
              />
              <span className="field-hint mono">
                {activeBytes ? `${activeBytes.byteLength.toLocaleString()} UTF-8 bytes` : "0 bytes"}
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
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="reg-subject" className="field-label">
                Subject filename (signed)
              </label>
              <input
                id="reg-subject"
                className="input mono"
                type="text"
                placeholder="e.g. ledger_hash.go"
                value={subjectName}
                onChange={(e) => setSubjectName(e.target.value)}
              />
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "0.85rem",
              marginTop: "0.9rem",
            }}
          >
            <div>
              <label htmlFor="reg-medium" className="field-label">
                Specimen medium
              </label>
              <select
                id="reg-medium"
                className="select"
                value={mediaCategory}
                onChange={(e) => setMediaCategory(e.target.value as MediaCategory)}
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
                onChange={(e) => setAiDeclared(e.target.value as AiUseDeclared)}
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
                onChange={(e) => setAiTool(e.target.value)}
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
              onChange={(e) => setClaimedCreatedAt(e.target.value)}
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
              {error}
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
              disabled={signing || !activeBytes || activeBytes.byteLength === 0}
            >
              {signing ? "Signing locally…" : "Sign & save to Shelf"}
              <ArrowUpRightIcon size={14} />
            </button>
          </div>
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
                <div className="field-label">Strict §11 allow-list rendering (WASM)</div>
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
