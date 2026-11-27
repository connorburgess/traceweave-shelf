"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { generateLocalEd25519Key } from "@/lib/crypto";
import {
  buildVerifierPolicy,
  ensureActiveLocalKey,
  generateSampleShelfCards,
  loadLastBackupAt,
  loadLookbackDays,
  loadStoredCards,
  loadStoredKeys,
  loadTrustedKeys,
  saveLastBackupAt,
  saveLookbackDays,
  saveStoredCards,
  saveStoredKeys,
  saveTrustedKeys,
} from "@/lib/storage";
import type { LocalSigningKey, ShelfBackupPayload, ShelfCard } from "@/lib/types";
import { TestingPageTab } from "./TestingPageTab";
import { FingerprintTab } from "./FingerprintTab";
import { ReportReplayTab } from "./ReportReplayTab";
import { CatalogueCompareTab } from "./CatalogueCompareTab";
import { CompareTab } from "./CompareTab";
import { ArrowUpRightIcon, KeyIcon, ThemeIcon } from "./Icons";
import { KeysBackupDrawer } from "./KeysBackupDrawer";
import { RegisterTab } from "./RegisterTab";
import { ShelfTab } from "./ShelfTab";
import { VerifyTab } from "./VerifyTab";

import { CoreJobLease } from "@/lib/core-job";

type TabId = "shelf" | "register" | "verify" | "compare" | "fingerprint" | "catalogue-compare" | "report-replay" | "testing";

export function ShelfApp() {
  const [coreLease]=useState(()=>new CoreJobLease());
  const [activeTab, updateActiveTab] = useState<TabId>("shelf");
  const setActiveTab=(tab:TabId)=>{if(tab!==activeTab)coreLease.cancelActive();updateActiveTab(tab);};
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [cards, setCards] = useState<ShelfCard[]>([]);
  const [keys, setKeys] = useState<LocalSigningKey[]>([]);
  const [trustedKeys, setTrustedKeys] = useState<string[]>([]);
  const [lookbackDays, setLookbackDays] = useState<number>(30);
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(null);

  const [loadingSamples, setLoadingSamples] = useState(false);
  const [preloadedVerifyCard, setPreloadedVerifyCard] = useState<ShelfCard | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      const currentAttr = document.documentElement.getAttribute("data-theme");
      if (currentAttr === "dark" || currentAttr === "light") {
        setTheme(currentAttr);
      }
      setCards(loadStoredCards());
      setKeys(loadStoredKeys());
      setTrustedKeys(loadTrustedKeys());
      setLookbackDays(loadLookbackDays());
      setLastBackupAt(loadLastBackupAt());
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    try {
      window.localStorage.setItem("tw_shelf_theme", next);
    } catch {
      // ignore
    }
  };

  const activeKey = useMemo(
    () => keys.find((k) => k.status === "active") ?? null,
    [keys],
  );

  const policy = useMemo(
    () => buildVerifierPolicy(keys, trustedKeys, lookbackDays),
    [keys, trustedKeys, lookbackDays],
  );

  const handleEnsureKey = useCallback(async () => {
    const res = await ensureActiveLocalKey(keys);
    setKeys(res.keys);
    return res.activeKey;
  }, [keys]);

  const handleGenerateNewKey = async () => {
    const retired = keys.map((k) =>
      k.status === "active" ? { ...k, status: "retired" as const } : k,
    );
    const fresh = await generateLocalEd25519Key(`Device key ${retired.length + 1}`);
    const next = [fresh, ...retired];
    setKeys(next);
    saveStoredKeys(next);
  };

  const handleLoadSamples = async () => {
    setLoadingSamples(true);
    try {
      const { activeKey: key, keys: nextKeys } = await ensureActiveLocalKey(keys);
      setKeys(nextKeys);
      const nextPolicy = buildVerifierPolicy(nextKeys, trustedKeys, lookbackDays);
      const samples = await generateSampleShelfCards(key, nextPolicy);
      const withoutOldSamples = cards.filter((c) => !c.isSample);
      const merged = [...withoutOldSamples, ...samples];
      setCards(merged);
      saveStoredCards(merged);
    } finally {
      setLoadingSamples(false);
    }
  };

  const handleClearSamples = () => {
    const next = cards.filter((c) => !c.isSample);
    setCards(next);
    saveStoredCards(next);
  };

  const handleCardCreated = (card: ShelfCard) => {
    const next = [card, ...cards];
    setCards(next);
    saveStoredCards(next);
  };

  const handleDeleteCard = (card: ShelfCard) => {
    const next = cards.filter((c) => c.id !== card.id);
    setCards(next);
    saveStoredCards(next);
  };

  const handleVerifyCard = (card: ShelfCard) => {
    setPreloadedVerifyCard(card);
    setActiveTab("verify");
    window.scrollTo(0, 0);
  };

  const handleImportBackup = (payload: ShelfBackupPayload) => {
    setKeys(payload.keys);
    setCards(payload.cards);
    setTrustedKeys(payload.trustedKeys);
    setLookbackDays(payload.compromiseLookbackDays);
    saveStoredKeys(payload.keys);
    saveStoredCards(payload.cards);
    saveTrustedKeys(payload.trustedKeys);
    saveLookbackDays(payload.compromiseLookbackDays);
  };

  return (
    <div className="shell">
      <header className="site-header">
        <div className="container header-inner">
          <div className="brand-group">
            <a
              href="#shelf"
              className="brand-title"
              onClick={(e) => {
                e.preventDefault();
                setActiveTab("shelf");
                window.scrollTo(0, 0);
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/brand/mark.svg"
                alt="Traceweave mark"
                className="brand-mark-light"
                width={24}
                height={24}
              />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/brand/mark-dark.svg"
                alt=""
                aria-hidden="true"
                className="brand-mark-dark"
                width={24}
                height={24}
              />
              <span>Traceweave Shelf</span>
            </a>
            <span className="brand-sub">shelf.traceweave.org</span>
          </div>

          <nav className="nav-tabs" role="tablist" aria-label="Workspace sections">
            {(
              [
                { id: "shelf", label: "Shelf", count: cards.length },
                { id: "register", label: "Register" },
                { id: "verify", label: "Verify registration" },
                { id: "fingerprint", label: "Fingerprint" },
                { id: "compare", label: "Compare" },
                { id: "catalogue-compare", label: "Catalogue comparison" },
                { id: "report-replay", label: "Replay report" },
                { id: "testing", label: "Testing page" },
              ] as Array<{ id: TabId; label: string; count?: number }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className="nav-tab"
                onClick={() => {
                  setActiveTab(tab.id);
                  window.scrollTo(0, 0);
                }}
              >
                <span>{tab.label}</span>
                {tab.count !== undefined && tab.count > 0 && (
                  <span className="tab-count">{tab.count}</span>
                )}
              </button>
            ))}
          </nav>

          <div className="header-actions">
            <div className="ext-links">
              <a
                href="https://traceweave.org"
                target="_blank"
                rel="noreferrer"
                className="ext-link"
              >
                traceweave.org
                <ArrowUpRightIcon size={12} />
              </a>
              <a
                href="https://docs.traceweave.org"
                target="_blank"
                rel="noreferrer"
                className="ext-link"
              >
                docs
                <ArrowUpRightIcon size={12} />
              </a>
            </div>

            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setDrawerOpen(true)}
            >
              <KeyIcon size={14} />
              Keys &amp; Backup
            </button>

            <button
              type="button"
              className="btn btn-sm"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
              title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
            >
              <ThemeIcon dark={theme === "dark"} size={14} />
            </button>
          </div>
        </div>
      </header>

      {/* Quiet, neutral hairline metadata strip — never a warning banner */}
      <div className="local-strip">
        <div className="container local-strip-inner">
          <span>
            Stored in this browser · This application creates no server copy · Backups are separate copies
          </span>
          <span className="mono">
            Offline WASM registration verifier · traceweave-registration-draft-5
          </span>
        </div>
      </div>

      <main className="main-content">
        <div className="container">
          {activeTab === "shelf" && (
            <ShelfTab
              cards={cards}
              loadingSamples={loadingSamples}
              onLoadSamples={() => void handleLoadSamples()}
              onClearSamples={handleClearSamples}
              onGoRegister={() => {
                setActiveTab("register");
                window.scrollTo(0, 0);
              }}
              onVerifyCard={handleVerifyCard}
              onDeleteCard={handleDeleteCard}
            />
          )}

          {activeTab === "register" && (
            <RegisterTab
              activeKey={activeKey}
              policy={policy}
              onEnsureKey={handleEnsureKey}
              onCardCreated={handleCardCreated}
              onVerifyCard={handleVerifyCard}
            />
          )}

          {activeTab === "verify" && (
            <VerifyTab
              key={preloadedVerifyCard?.id ?? "verify-default"}
              cards={cards}
              policy={policy}
              preloadedCard={preloadedVerifyCard}
            />
          )}

          {activeTab === "fingerprint" && <FingerprintTab lease={coreLease} />}
          {activeTab === "compare" && <CompareTab />}
          {activeTab === "catalogue-compare" && <CatalogueCompareTab lease={coreLease} />}
          {activeTab === "report-replay" && <ReportReplayTab lease={coreLease} />}
          {activeTab === "testing" && <TestingPageTab />}
        </div>
      </main>

      <footer className="site-footer">
        <div className="container footer-inner">
          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
            <a
              href="https://seatbelt.dev"
              target="_blank"
              rel="noreferrer"
              className="seatbelt-badge"
              style={{ textDecoration: "none" }}
            >
              <span className="seatbelt-dot" aria-hidden="true" />
              SEATBELT LABS
            </a>
            <span>© 2026 Seatbelt Labs · Traceweave Shelf · Open, non-commercial, independent.</span>
          </div>

          <div style={{ display: "flex", gap: "1rem", alignItems: "center" }}>
            <a href="https://traceweave.org" target="_blank" rel="noreferrer" className="ext-link">
              traceweave.org
              <ArrowUpRightIcon size={12} />
            </a>
            <a href="https://docs.traceweave.org" target="_blank" rel="noreferrer" className="ext-link">
              docs.traceweave.org
              <ArrowUpRightIcon size={12} />
            </a>
          </div>
        </div>
      </footer>

      <KeysBackupDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        keys={keys}
        cards={cards}
        trustedKeys={trustedKeys}
        lookbackDays={lookbackDays}
        lastBackupAt={lastBackupAt}
        onGenerateNewKey={handleGenerateNewKey}
        onAddTrustedKey={(sha) => {
          const next = Array.from(new Set([...trustedKeys, sha]));
          setTrustedKeys(next);
          saveTrustedKeys(next);
        }}
        onRemoveTrustedKey={(sha) => {
          const next = trustedKeys.filter((k) => k !== sha);
          setTrustedKeys(next);
          saveTrustedKeys(next);
        }}
        onChangeLookbackDays={(days) => {
          setLookbackDays(days);
          saveLookbackDays(days);
        }}
        onBackupExported={(iso) => {
          setLastBackupAt(iso);
          saveLastBackupAt(iso);
        }}
        onImportBackup={handleImportBackup}
      />
    </div>
  );
}
