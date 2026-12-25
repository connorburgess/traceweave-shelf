"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createSignedRegistrationBundle, sha256Hex } from "@/lib/crypto";
import {
  inferMediaCategory,
  loadLastBackupAt,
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
import {
  CLAIMED_DATE_MESSAGES,
  claimedCreatedAtFromPicker,
  describeStoredClaim,
  type ClaimedDateResult,
} from "@/lib/claimed-date";
import { runOfflineVerify } from "@/lib/page-load";
import { ConcreteCard } from "./ConcreteCard";
import { ArrowUpRightIcon } from "./Icons";
import { LimitsBlock } from "./LimitsBlock";

interface RegisterTabProps {
  activeKey: LocalSigningKey | null;
  policy: VerifierPolicy;
  /** Existing Shelf cards, used to warn before re-signing identical bytes. */
  cards?: ShelfCard[];
  onEnsureKey: () => Promise<LocalSigningKey>;
  /** Saves the card; rejects with the reason if it was not saved. */
  onCardCreated: (card: ShelfCard) => void | Promise<void>;
  onVerifyCard: (card: ShelfCard) => void;
  /** Prevent a backup replacement while this registration may still save a card. */
  onSigningChange?: (pending: boolean) => void;
  /** Optional: switch to the Shelf tab. Without it, the Shelf tab button is used. */
  onViewShelf?: () => void;
  /** Optional: open Keys & Backup. Without it, the prompt names the button instead. */
  onOpenKeys?: () => void;
}

const DEFAULT_SAMPLE_TEXT = `A registration record binds exact bytes to a signing key without uploading the work.
Keep the .bundle.json file beside your artifact so anyone can check it offline.`;

const REGISTER_FILE_LIMIT = 16_777_216; // 16 MiB local browser/WASM registration cap
const REGISTER_TEXT_LIMIT = 1_048_576; // 1 MiB pasted-text cap (retained on cards in localStorage)
const HOW_IT_WORKS_URL = "https://docs.traceweave.org/docs/how-it-works";

/** Plain size for people; the exact byte count stays in errors and tooltips. */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes.toLocaleString("en-US")} bytes`;
  if (bytes < 1_048_576) return `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
  return `${(bytes / 1_048_576).toFixed(bytes < 10_485_760 ? 1 : 0).replace(/\.0$/, "")} MB`;
}

/** Same rule as a picked file: "Rain Poem" becomes "rain-poem.txt". */
function labelFromTitle(title: string): string {
  return title.trim() ? suggestSubjectLabel(`${title.trim()}.txt`) : "statement.txt";
}

/** First non-empty line of pasted text, trimmed and capped for a suggested title. */
export function suggestTitleFromText(text: string): string {
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return "";
  return firstLine.length > 72 ? `${firstLine.slice(0, 71).trimEnd()}…` : firstLine;
}

function formatRegisteredDate(iso: string | undefined): string {
  if (!iso) return "an earlier date";
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "an earlier date";
  return new Date(time).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function shortTwRef(twRef: string): string {
  return twRef.length > 12 ? `${twRef.slice(0, 12)}…` : twRef;
}

const AI_TOOL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const AI_TOOL_MESSAGE =
  "AI tool identifier must start with a letter or digit and use only letters, digits, '.', '_', '+', or '-' (max 64 chars).";

/** A half-typed native date or time reads as "" with validity.badInput set. */
function hasBadInput(el: HTMLInputElement | null | undefined): boolean {
  return Boolean(el?.validity?.badInput);
}

/** Before a control is disabled or removed: move focus on, but only if it holds focus. */
function moveFocus(leaving: HTMLElement | null, to: HTMLElement | null) {
  if (leaving?.contains(document.activeElement)) to?.focus();
}

export function RegisterTab({
  activeKey,
  policy,
  cards,
  onEnsureKey,
  onCardCreated,
  onVerifyCard,
  onSigningChange,
  onViewShelf,
  onOpenKeys,
}: RegisterTabProps) {
  const [inputMode, setInputMode] = useState<"file" | "text">("file");
  const [readingFile, setReadingFile] = useState(false);
  const [originalFilename, setOriginalFilename] = useState("");
  const [subjectTouched, setSubjectTouched] = useState(false);
  const [suggestedLabel, setSuggestedLabel] = useState<string | null>(null);
  const [fileBytes, setFileBytes] = useState<Uint8Array | null>(null);
  const [textInput, setTextInput] = useState("");
  const [title, setTitle] = useState("");
  const [titleEdited, setTitleEdited] = useState(false);
  const [subjectName, setSubjectName] = useState("");
  const [mediaCategory, setMediaCategory] = useState<MediaCategory>("writing");
  const [aiDeclared, setAiDeclared] = useState<AiUseDeclared>("none");
  const [aiTool, setAiTool] = useState("");
  // "When you made it": a picked calendar date and optional time; empty means no claim.
  const [createdDate, setCreatedDate] = useState("");
  const [createdTime, setCreatedTime] = useState("");
  // Set when the native picker holds a half-typed value (its value is then "").
  const [createdPartial, setCreatedPartial] = useState<{ date: boolean; time: boolean }>({ date: false, time: false });
  const [createdTouched, setCreatedTouched] = useState(false);
  const [aiToolTouched, setAiToolTouched] = useState(false);
  const [liveSha256, setLiveSha256] = useState<string>("");
  const [isDragging, setIsDragging] = useState(false);
  const [signing, setSigning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdCard, setCreatedCard] = useState<ShelfCard | null>(null);
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  // True once the person types in the label; until then it follows the file or title.
  const [subjectEdited, setSubjectEdited] = useState(false);
  const fileRead = useRef(0);
  const fileReadPending = useRef(false);
  // Disabled native controls do not disable custom drops or retained callbacks.
  const signingGuard = useRef(false);
  const subjectInputRef = useRef<HTMLInputElement | null>(null);
  const labelError = subjectLabelError(subjectName);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const createdDateRef = useRef<HTMLInputElement | null>(null);
  const createdTimeRef = useRef<HTMLInputElement | null>(null);
  const aiToolRef = useRef<HTMLInputElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const filePickerRef = useRef<HTMLDivElement | null>(null);
  const textInputRef = useRef<HTMLTextAreaElement | null>(null);
  const signButtonRef = useRef<HTMLButtonElement | null>(null);
  const signStatusRef = useRef<HTMLParagraphElement | null>(null);
  const dismissRef = useRef<HTMLButtonElement | null>(null);
  const anotherRef = useRef<HTMLButtonElement | null>(null);
  const sampleTextRef = useRef<HTMLButtonElement | null>(null);
  /** The control the shown error is about; Dismiss error returns there. Null means the file or text. */
  const errorSource = useRef<React.RefObject<HTMLElement | null> | null>(null);
  // The error that ended the last signing attempt, so the status line does not describe another error.
  const [signFailure, setSignFailure] = useState<string | null>(null);

  const claimedFor = (partial: { date: boolean; time: boolean }): ClaimedDateResult =>
    partial.date
      ? { ok: false, field: "date", message: CLAIMED_DATE_MESSAGES.incompleteDate }
      : partial.time
        ? { ok: false, field: "time", message: CLAIMED_DATE_MESSAGES.incompleteTime }
        : claimedCreatedAtFromPicker(createdDate, createdTime);
  const claimed = claimedFor(createdPartial);
  const claimedValue = claimed.ok ? claimed.value : undefined;
  const createdError = createdTouched && !claimed.ok ? claimed : null;
  const aiToolAllowed = aiDeclared !== "none" && aiDeclared !== "no-generative-ai";
  const aiToolError =
    aiToolAllowed && aiTool.trim() && !AI_TOOL_PATTERN.test(aiTool.trim()) ? AI_TOOL_MESSAGE : null;

  /** Where the work goes in: the file picker or the text box, whichever is shown. */
  const contentInput = () => filePickerRef.current ?? textInputRef.current;

  const dismissError = () => {
    moveFocus(dismissRef.current, errorSource.current?.current ?? contentInput());
    setError(null);
  };

  const resetCreatedDateState = () => {
    // A half-typed native value reads as "", so React would not reset it; clear the elements too.
    if (createdDateRef.current) createdDateRef.current.value = "";
    if (createdTimeRef.current) createdTimeRef.current.value = "";
    setCreatedDate("");
    setCreatedTime("");
    setCreatedPartial({ date: false, time: false });
    setCreatedTouched(false);
  };

  const clearCreated = () => {
    if (signingGuard.current) return;
    resetCreatedDateState();
    setCreatedCard(null);
    setError(null);
    createdDateRef.current?.focus();
  };

  const resetForm = () => {
    if (signingGuard.current) return;
    moveFocus(anotherRef.current, contentInput());
    fileRead.current++;
    fileReadPending.current = false;
    setReadingFile(false);
    setFileBytes(null);
    setOriginalFilename("");
    setTextInput("");
    setTitle("");
    setTitleEdited(false);
    setSubjectName(inputMode === "text" ? "statement.txt" : "");
    setSuggestedLabel(null);
    setSubjectTouched(false);
    setSubjectEdited(false);
    setMediaCategory("writing");
    setAiDeclared("none");
    setAiTool("");
    setAiToolTouched(false);
    resetCreatedDateState();
    setLiveSha256("");
    setError(null);
    setCreatedCard(null);
    setConfirmDuplicate(false);
  };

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

  const duplicateCard = useMemo(() => {
    if (!displayedSha256 || !cards?.length) return null;
    return cards.find((c) => !c.isSample && c.artifactSha256 === displayedSha256) ?? null;
  }, [displayedSha256, cards]);

  const handleFileSelected = async (file: File) => {
    if (signingGuard.current) return;
    errorSource.current = null;
    setError(null);
    setCreatedCard(null);
    setConfirmDuplicate(false);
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
          `Selected file is larger than the ${formatSize(REGISTER_FILE_LIMIT)} limit (${REGISTER_FILE_LIMIT.toLocaleString("en-US")} bytes); refused before reading.`,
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
          `Selected file is larger than the ${formatSize(REGISTER_FILE_LIMIT)} limit (${REGISTER_FILE_LIMIT.toLocaleString("en-US")} bytes).`,
        );
        return;
      }
      const suggestion = suggestSubjectLabel(file.name);
      setFileBytes(buf);
      setOriginalFilename(file.name);
      setSubjectName(suggestion);
      setSuggestedLabel(suggestion !== file.name ? suggestion : null);
      setSubjectTouched(false);
      setSubjectEdited(false);
      setTitle(file.name.replace(/\.[^.]+$/, "") || file.name);
      setTitleEdited(false);
      setMediaCategory(inferMediaCategory(file.name, file.type));
      setAiDeclared("none");
      setAiTool("");
      setAiToolTouched(false);
      resetCreatedDateState();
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
      errorSource.current = null;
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
      twRef: "",
      title: title.trim() || "Untitled work",
      subjectName:
        subjectName.trim() || (inputMode === "text" ? "statement.txt" : "artifact.bin"),
      mediaCategory,
      contentKind: mediaCategoryToContentKind(mediaCategory),
      artifactSha256: displayedSha256 || "0".repeat(64),
      artifactBytes: activeBytes?.byteLength ?? 0,
      keyid: activeKey?.keyid ?? "local-key-pending",
      keySha256: activeKey?.keySha256 ?? "0".repeat(64),
      registeredAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      claimedCreatedAt: claimedValue,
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
    claimedValue,
  ]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (signingGuard.current) return;
    if (createdCard) return;
    errorSource.current = null;
    setError(null);

    // Also cover a read started before React commits the next render.
    if (fileReadPending.current) return;
    if (!activeBytes || activeBytes.byteLength === 0) {
      setError("Add a file or paste text to sign.");
      return;
    }
    if (duplicateCard && !confirmDuplicate) {
      setError("These exact bytes are already on your Shelf. Confirm \"Sign again anyway\" to sign another record.");
      return;
    }
    if (inputMode === "text" && activeBytes.byteLength > REGISTER_TEXT_LIMIT) {
      setError(
        `Pasted text is larger than the ${formatSize(REGISTER_TEXT_LIMIT)} local text limit (${REGISTER_TEXT_LIMIT.toLocaleString("en-US")} bytes). Shorten the text or register it as a file.`,
      );
      return;
    }
    if (inputMode === "file" && activeBytes.byteLength > REGISTER_FILE_LIMIT) {
      setError(
        `Selected file is larger than the ${formatSize(REGISTER_FILE_LIMIT)} limit (${REGISTER_FILE_LIMIT.toLocaleString("en-US")} bytes).`,
      );
      return;
    }

    setSubjectTouched(true);
    if (labelError) {
      errorSource.current = subjectInputRef;
      setError("Check the file name in the record before signing.");
      subjectInputRef.current?.focus();
      return;
    }
    // Sign exactly the reviewed field value; never trim, default or normalize here.
    const finalSubject = subjectName;

    // Same order as the fields on screen, so focus moves to the first one to fix.
    const trimmedTool = aiTool.trim();
    if (aiToolError) {
      setAiToolTouched(true);
      errorSource.current = aiToolRef;
      setError("Check the AI tool identifier before signing.");
      aiToolRef.current?.focus();
      return;
    }

    // Read the pickers now: a half-typed value fires no change event.
    const partial = { date: hasBadInput(createdDateRef.current), time: hasBadInput(createdTimeRef.current) };
    setCreatedPartial(partial);
    const claim = claimedFor(partial);
    if (!claim.ok) {
      setCreatedTouched(true);
      setError("Check the date you made it before signing, or clear it.");
      errorSource.current = claim.field === "time" ? createdTimeRef : createdDateRef;
      errorSource.current.current?.focus();
      return;
    }
    const normalizedCreatedAt = claim.value;

    const aiUse: DeclaredAiUse | undefined =
      aiDeclared === "none"
        ? undefined
        : {
            declared: aiDeclared,
            tool: aiDeclared !== "no-generative-ai" && trimmedTool ? trimmedTool : undefined,
          };

    signingGuard.current = true;
    // Every field is disabled while signing, and Sign stays disabled once the record is saved.
    moveFocus(formRef.current, signStatusRef.current);
    setSignFailure(null);
    setIsDragging(false);
    setSigning(true);
    onSigningChange?.(true);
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

      await onCardCreated(card);
      setCreatedCard(card);
      setConfirmDuplicate(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Local signing failed.";
      errorSource.current = signButtonRef;
      setError(message);
      setSignFailure(message);
    } finally {
      signingGuard.current = false;
      setSigning(false);
      onSigningChange?.(false);
    }
  };

  // Read only after a successful sign, in the browser; the drawer records exports here.
  const backupMissing = createdCard ? !loadLastBackupAt() : false;

  const viewShelf = () => {
    if (onViewShelf) onViewShelf();
    else document.getElementById("tab-shelf")?.click();
  };

  const openKeys = () => {
    if (onOpenKeys) onOpenKeys();
    else if (typeof document !== "undefined") {
      const btn = Array.from(document.querySelectorAll("header button")).find((b) =>
        b.textContent?.includes("Keys & Backup"),
      ) as HTMLButtonElement | undefined;
      btn?.click();
    }
  };

  const hasInput = Boolean(activeBytes && activeBytes.byteLength > 0);
  const duplicateBlocked = Boolean(duplicateCard && !createdCard && !confirmDuplicate);
  const signStatus = signing
    ? "Signing in this browser…"
    : createdCard
      ? "Signing finished."
      : error !== null && error === signFailure
        ? "Signing did not finish."
        : "";
  const signDisabled = Boolean(createdCard) || signing || readingFile || !hasInput || duplicateBlocked;

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="section-title">Register</h1>
          <p className="section-lead">
            Make a signed record of a file or some text, using the key in this browser. Later,
            anyone with the record can check that a file is exactly the one you signed. Your file
            is not uploaded.{" "}
            <a href={HOW_IT_WORKS_URL} target="_blank" rel="noopener noreferrer">
              How records work
            </a>
          </p>
        </div>
      </div>

      <div className="workbench-grid">
        <form
          ref={formRef}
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
          <div role="group" aria-label="What to register" style={{ display: "flex", gap: "0.4rem", marginBottom: "1rem" }}>
            <button
              type="button"
              className="filter-btn"
              aria-pressed={inputMode === "file"}
              onClick={() => {
                if (signingGuard.current) return;
                setInputMode("file");
                setCreatedCard(null);
                setConfirmDuplicate(false);
                // Paste text may have replaced the label; restore the loaded file's unless the user edited it.
                if (!subjectEdited && fileBytes && originalFilename) setSubjectName(suggestSubjectLabel(originalFilename));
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
                setConfirmDuplicate(false);
                if (!subjectName || !subjectEdited) setSubjectName(labelFromTitle(title));
              }}
            >
              Paste text
            </button>
            {inputMode === "text" && !textInput && (
              <button
                ref={sampleTextRef}
                type="button"
                className="btn btn-sm btn-ghost"
                style={{ marginLeft: "auto" }}
                onClick={() => {
                  if (signingGuard.current) return;
                  moveFocus(sampleTextRef.current, textInputRef.current);
                  setTextInput(DEFAULT_SAMPLE_TEXT);
                  setCreatedCard(null);
                  setConfirmDuplicate(false);
                  if (!title) setTitle("Archival Note");
                  // Keep a name the user typed, and one that follows a title they already gave.
                  if (!subjectName || !subjectEdited) setSubjectName(labelFromTitle(title || "Archival Note"));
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
                ref={filePickerRef}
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
                    ? `${originalFilename} (${formatSize(fileBytes.byteLength)})`
                    : (
                      <>
                        <span className="dropzone-prompt-fine">Drop any file here, or click to select</span>
                        <span className="dropzone-prompt-coarse">Choose a file</span>
                      </>
                    )}
                </div>
                <div className="field-hint" style={{ marginTop: "0.35rem" }}>
                  Any file: code, writing, images, audio, PDFs or archives, up to{" "}
                  <span title={`${REGISTER_FILE_LIMIT.toLocaleString("en-US")} bytes`}>{formatSize(REGISTER_FILE_LIMIT)}</span>.
                  Read in this browser; nothing is uploaded.
                </div>
              </div>
            </>
          ) : (
            <div>
              <label htmlFor="reg-text" className="field-label">
                Text to register
              </label>
              <textarea
                id="reg-text"
                ref={textInputRef}
                className="textarea mono"
                aria-describedby="reg-text-hint"
                value={textInput}
                onChange={(e) => {
                  if (signingGuard.current) return;
                  const nextText = e.target.value;
                  setTextInput(nextText);
                  setCreatedCard(null);
                  setConfirmDuplicate(false);
                  if (!titleEdited) {
                    setTitle(suggestTitleFromText(nextText));
                  }
                  if (!subjectName && !subjectEdited) {
                    setSubjectName("statement.txt");
                  }
                }}
                placeholder="Paste or type the text to register…"
              />
              <span id="reg-text-hint" className="field-hint" title={`${(activeBytes?.byteLength ?? 0).toLocaleString("en-US")} of ${REGISTER_TEXT_LIMIT.toLocaleString("en-US")} UTF-8 bytes`}>
                {formatSize(activeBytes?.byteLength ?? 0)} of {formatSize(REGISTER_TEXT_LIMIT)}. Shelf signs exactly these characters; changing even a space makes a different record.
                {textInput.includes("\r\n") ? " Windows line endings (CRLF) detected." : ""}
              </span>
            </div>
          )}

          {displayedSha256 && (
            <details className="panel-muted" style={{ marginTop: "0.9rem", padding: "0.55rem 0.8rem", fontSize: "0.8rem" }}>
              <summary>Technical details</summary>
              <div className="mono" style={{ marginTop: "0.45rem", fontSize: "0.75rem", wordBreak: "break-all" }}>
                <span style={{ color: "var(--tw-text-muted)" }}>SHA-256 of the bytes to sign: </span>
                {displayedSha256}
              </div>
            </details>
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
                Work title (shown on the card)
              </label>
              <input
                id="reg-title"
                className="input"
                type="text"
                placeholder="e.g. Ledger Hash Module v0.4"
                value={title}
                onChange={(e) => {
                  if (signingGuard.current) return;
                  const nextTitle = e.target.value;
                  setTitle(nextTitle);
                  setTitleEdited(nextTitle.trim().length > 0);
                  setCreatedCard(null);
                  // Pasted text has no file name: follow the title until the label is edited.
                  if (inputMode === "text" && !subjectEdited) {
                    setSubjectName(labelFromTitle(nextTitle));
                  }
                }}
              />
            </div>

            <div>
              <label htmlFor="reg-subject" className="field-label">
                File name in the record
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
                onChange={(e) => { if (signingGuard.current) return; setSubjectName(e.target.value); setSubjectEdited(true); setCreatedCard(null); }}
              />
              <p id="reg-subject-hint" className="field-hint">
                Signed into the record; your own file is not renamed. Use lowercase letters,
                digits, dots, underscores or hyphens (no spaces), starting with a letter or digit,
                up to 64 characters.
              </p>
              {suggestedLabel && inputMode === "file" && <p className="field-hint">Filled in from your file name as <span className="mono">{suggestedLabel}</span>. Edit it if you like.</p>}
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
                onChange={(e) => {
                  if (signingGuard.current) return;
                  setMediaCategory(e.target.value as MediaCategory);
                  setCreatedCard(null);
                }}
              >
                <option value="code">Code / Repository</option>
                <option value="writing">Writing / Document</option>
                <option value="image">Still Image / Photo</option>
                <option value="audio">Audio / Media</option>
              </select>
            </div>

            <div>
              <label htmlFor="reg-ai" className="field-label">
                AI use (optional · declared, not checked)
              </label>
              <select
                id="reg-ai"
                className="select"
                value={aiDeclared}
                onChange={(e) => {
                  if (signingGuard.current) return;
                  setAiDeclared(e.target.value as AiUseDeclared);
                  setCreatedCard(null);
                }}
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
                ref={aiToolRef}
                className="input mono"
                type="text"
                placeholder="e.g. izotope-rx-11"
                aria-describedby={`reg-ai-tool-hint${aiToolTouched && aiToolError ? " reg-ai-tool-error" : ""}`}
                aria-invalid={aiToolTouched && Boolean(aiToolError)}
                onBlur={() => { if (!signingGuard.current) setAiToolTouched(true); }}
                value={aiTool}
                onChange={(e) => {
                  if (signingGuard.current) return;
                  setAiTool(e.target.value);
                  setCreatedCard(null);
                }}
              />
              <span id="reg-ai-tool-hint" className="field-hint">
                Single token using letters, digits, <span className="mono">. _ + -</span> (no spaces).
              </span>
              {aiToolTouched && aiToolError && <p id="reg-ai-tool-error" className="field-error">{aiToolError}</p>}
            </div>
          )}

          <div className="claimed-date" role="group" aria-labelledby="reg-created-legend" aria-describedby="reg-created-hint">
            <div id="reg-created-legend" className="field-label">
              When you made it (optional · declared, not checked)
            </div>
            <p id="reg-created-hint" className="field-hint claimed-date-hint">
              Pick the day on your calendar; adding a time is optional. It is saved as your claim;
              Shelf cannot prove when the work was made.
            </p>
            <div className="claimed-date-row">
              <div>
                <label htmlFor="reg-created" className="claimed-date-sublabel">Date</label>
                <input
                  id="reg-created"
                  ref={createdDateRef}
                  className="input"
                  type="date"
                  aria-describedby={`reg-created-stored${createdError?.field === "date" ? " reg-created-error" : ""}`}
                  aria-invalid={createdError?.field === "date"}
                  value={createdDate}
                  onChange={(e) => {
                    if (signingGuard.current) return;
                    const value = e.target.value;
                    const partial = hasBadInput(e.target);
                    setCreatedDate(value);
                    setCreatedPartial((p) => ({ ...p, date: partial }));
                    setCreatedCard(null);
                    // Removing the date removes the time with it.
                    if (!value && !partial) {
                      setCreatedTime("");
                      setCreatedPartial({ date: false, time: false });
                    }
                  }}
                  onBlur={(e) => {
                    if (signingGuard.current) return;
                    const partial = hasBadInput(e.target);
                    setCreatedPartial((p) => ({ ...p, date: partial }));
                    if (partial) {
                      setCreatedTouched(true);
                      setCreatedCard(null);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (signingGuard.current) return;
                    if (e.key.length === 1 || e.key === "Backspace" || e.key === "Delete") {
                      setCreatedCard(null);
                    }
                  }}
                />
              </div>
              {(createdDate || createdTime || createdPartial.time) && (
                <div>
                  <label htmlFor="reg-created-time" className="claimed-date-sublabel">Time (optional, your local time)</label>
                  <input
                    id="reg-created-time"
                    ref={createdTimeRef}
                    className="input"
                    type="time"
                    aria-describedby={`reg-created-stored${createdError?.field === "time" ? " reg-created-error" : ""}`}
                    aria-invalid={createdError?.field === "time"}
                    value={createdTime}
                    onChange={(e) => {
                      if (signingGuard.current) return;
                      setCreatedTime(e.target.value);
                      setCreatedPartial((p) => ({ ...p, time: hasBadInput(e.target) }));
                      setCreatedCard(null);
                    }}
                    onBlur={(e) => {
                      if (signingGuard.current) return;
                      const partial = hasBadInput(e.target);
                      setCreatedPartial((p) => ({ ...p, time: partial }));
                      if (partial) {
                        setCreatedTouched(true);
                        setCreatedCard(null);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (signingGuard.current) return;
                      if (e.key.length === 1 || e.key === "Backspace" || e.key === "Delete") {
                        setCreatedCard(null);
                      }
                    }}
                  />
                </div>
              )}
              {(createdDate || createdTime || createdPartial.date || createdPartial.time) && (
                <button type="button" className="btn btn-sm claimed-date-clear" onClick={clearCreated}>
                  Clear date
                </button>
              )}
            </div>
            {createdError && <p id="reg-created-error" className="field-error">{createdError.message}</p>}
            <p id="reg-created-stored" className="field-hint" aria-live="polite">
              {claimedValue
                ? <>Saved in the record as <strong>{describeStoredClaim(claimedValue)}</strong>{createdTime ? " (your local time, converted to UTC)." : " (the start of that day in UTC)."}</>
                : createdError ? null : "Leave it empty to make no claim about when you made it."}
            </p>
          </div>

          {duplicateCard && !createdCard && (
            <div
              role="status"
              className="duplicate-warning"
              style={{
                marginTop: "0.9rem",
                padding: "0.7rem 0.85rem",
                border: "1px solid var(--tw-border-strong)",
                borderRadius: "var(--tw-radius-md)",
                background: "var(--tw-surface)",
                fontSize: "0.84rem",
              }}
            >
              <p style={{ margin: "0 0 0.5rem" }}>
                You registered these exact bytes on {formatRegisteredDate(duplicateCard.registeredAt)} (
                <span className="mono" title={duplicateCard.twRef}>
                  {shortTwRef(duplicateCard.twRef)}
                </span>
                ). Sign again anyway?
              </p>
              <label style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem", cursor: "pointer", fontWeight: 500 }}>
                <input
                  id="reg-confirm-duplicate"
                  type="checkbox"
                  checked={confirmDuplicate}
                  onChange={(e) => {
                    if (signingGuard.current) return;
                    setConfirmDuplicate(e.target.checked);
                  }}
                />
                Sign again anyway
              </label>
            </div>
          )}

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
              <div className="error-feedback"><span>{error}</span><button ref={dismissRef} type="button" className="btn btn-sm" onClick={dismissError}>Dismiss error</button></div>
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
            <span style={{ fontSize: "0.8rem", color: "var(--tw-text-muted)" }}>
              {activeKey ? (
                <>
                  Signed with your browser key (
                  <span className="mono" title={activeKey.keyid}>
                    {activeKey.keyid.slice(0, 4)}…
                  </span>
                  ) ·{" "}
                  <button
                    type="button"
                    className="inline-link-btn"
                    onClick={() => {
                      if (signingGuard.current) return;
                      openKeys();
                    }}
                  >
                    Keys &amp; Backup
                  </button>
                </>
              ) : (
                <>
                  Shelf creates a signing key in this browser when you sign ·{" "}
                  <button
                    type="button"
                    className="inline-link-btn"
                    onClick={() => {
                      if (signingGuard.current) return;
                      openKeys();
                    }}
                  >
                    Keys &amp; Backup
                  </button>
                </>
              )}
            </span>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "0.35rem" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                {createdCard && (
                  <button
                    ref={anotherRef}
                    type="button"
                    className="btn btn-primary"
                    onClick={resetForm}
                  >
                    Register another work
                  </button>
                )}
                <button
                  ref={signButtonRef}
                  type="submit"
                  className={createdCard ? "btn" : "btn btn-primary"}
                  disabled={signDisabled}
                  aria-describedby={!hasInput && !readingFile && !signing && !createdCard ? "reg-sign-hint" : undefined}
                >
                  {signing ? "Signing locally…" : "Sign & save to Shelf"}
                  <ArrowUpRightIcon size={14} />
                </button>
              </div>
              {!hasInput && !readingFile && !signing && !createdCard && (
                <span id="reg-sign-hint" className="field-hint" style={{ margin: 0 }}>
                  Add a file or paste text to sign
                </span>
              )}
            </div>
          </div>
          <p ref={signStatusRef} tabIndex={-1} role="status" aria-live="polite" style={{ margin: signStatus ? "0.75rem 0 0" : 0, fontSize: "0.88rem" }}>
            {signStatus}
          </p>
          </fieldset>
        </form>

        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          {createdCard && (
            <div className="panel" role="status" style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
              <h2 className="verification-heading">Saved to your Shelf</h2>
              <p style={{ margin: 0, fontSize: "0.9rem" }}>
                The card below is your signed record. Use its buttons to download the record,
                copy a reference or web badge, or check it in Verify.
              </p>
              <div>
                <button type="button" className="btn btn-sm" onClick={viewShelf}>
                  View on Shelf
                  <ArrowUpRightIcon size={13} />
                </button>
              </div>
              {backupMissing && (
                <div className="panel-muted" style={{ padding: "0.6rem 0.8rem", fontSize: "0.85rem" }}>
                  <strong>Back up your key.</strong> Your key and cards are stored only in this
                  browser. If browser data is cleared without a backup, they are gone.{" "}
                  {onOpenKeys ? (
                    <button type="button" className="btn btn-sm" onClick={onOpenKeys}>
                      Back up your key
                    </button>
                  ) : (
                    <>Use <strong>Keys &amp; Backup</strong> at the top of the page to export one.</>
                  )}
                </div>
              )}
            </div>
          )}

          {createdCard || activeBytes ? (
            <div>
              {!createdCard && (
                <div className="field-hint" style={{ marginBottom: "0.5rem" }}>
                  Preview, not signed yet
                </div>
              )}
              <ConcreteCard
                card={previewCard}
                showActions={Boolean(createdCard)}
                unsigned={!createdCard}
                onVerify={createdCard ? onVerifyCard : undefined}
              />
            </div>
          ) : (
            <div className="panel-muted" style={{ padding: "1.25rem", fontSize: "0.9rem", color: "var(--tw-text-muted)" }}>
              Your card will appear here once you add a file or some text.
            </div>
          )}

          {createdCard && (
            <details className="verification-details verification-record">
              <summary>What the record says (plain text)</summary>
              <p className="field-hint">The exact plain-text wording of this record, word for word.</p>
              <pre className="render-pre" aria-label="What the record says in plain text">{createdCard.renderedText}</pre>
            </details>
          )}

          <LimitsBlock />
        </div>
      </div>
    </div>
  );
}
