"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { generateLocalEd25519Key } from "@/lib/crypto";
import {
  buildVerifierPolicy,
  ensureActiveLocalKey,
  generateSampleShelfCards,
  loadLastBackupAt,
  loadLookbackDays,
  loadRestoredBackup,
  loadStoredCards,
  loadStoredKeys,
  loadTrustedKeys,
  saveLastBackupAt,
  saveLookbackDays,
  saveRestoredBackup,
  saveStoredCards,
  saveStoredKeys,
  saveTrustedKeys,
} from "@/lib/storage";
import type { RestoredBackupMarker } from "@/lib/card-display";
import type { LocalSigningKey, ShelfBackupPayload, ShelfCard } from "@/lib/types";
import { TestingPageTab } from "./TestingPageTab";
import { FingerprintTab } from "./FingerprintTab";
import { ReportReplayTab } from "./ReportReplayTab";
import { CatalogueCompareTab } from "./CatalogueCompareTab";
import { CompareTab } from "./CompareTab";
import { ArrowUpRightIcon, KeyIcon, ThemeIcon } from "./Icons";
import { KeysBackupDrawer } from "./KeysBackupDrawer";
import { RegisterTab } from "./RegisterTab";
import { ShelfTab, type RemovedCard } from "./ShelfTab";
import { VerifyTab } from "./VerifyTab";

import { CoreJobLease } from "@/lib/core-job";
import { createTestCollector } from "@/lib/test-collector";
import { holdPictures, loadPage, usePageLoad } from "@/lib/page-load";
import { moveFocus } from "@/lib/use-core-job";

type TabId = "shelf" | "register" | "verify" | "compare" | "fingerprint" | "catalogue-compare" | "report-replay" | "testing";

type TabGroup = "records" | "reuse" | "advanced";

// One flat list keeps the arrow-key order across the three grouped tablists.
const WORKSPACE_TABS: Array<{ id: TabId; label: string; hash: string; group: TabGroup }> = [
  { id: "shelf", label: "Shelf", hash: "shelf", group: "records" },
  { id: "register", label: "Register", hash: "register", group: "records" },
  { id: "verify", label: "Verify registration", hash: "verify", group: "records" },
  { id: "compare", label: "Compare text", hash: "compare", group: "reuse" },
  { id: "testing", label: "How matching works", hash: "how-matching-works", group: "reuse" },
  { id: "fingerprint", label: "Fingerprint", hash: "fingerprint", group: "reuse" },
  { id: "catalogue-compare", label: "Catalogue comparison", hash: "catalogue-comparison", group: "advanced" },
  { id: "report-replay", label: "Replay report", hash: "replay-report", group: "advanced" },
];

const TAB_GROUPS: Array<{ id: TabGroup; label: string }> = [
  { id: "records", label: "Your records" },
  { id: "reuse", label: "Find reuse" },
  { id: "advanced", label: "Advanced" },
];

const KEY_NOTICE_DISMISSED = "tw_shelf_key_notice_dismissed_v1";

/** Title on the Shelf tab and in the static HTML; other tabs use "<tab> · Traceweave Shelf". */
const SITE_TITLE = "Traceweave Shelf — Local Registration, Verification & Fingerprint Comparison";

function tabFromHash(hash: string): TabId | null {
  const name = hash.replace(/^#/, "");
  return WORKSPACE_TABS.find((t) => t.hash === name)?.id ?? null;
}

function hashForTab(tab: TabId): string {
  return "#" + (WORKSPACE_TABS.find((t) => t.id === tab)?.hash ?? "shelf");
}

/** Says whether Shelf has everything it needs. After "ready" the page makes no more requests of its own. */
function PageLoadNote() {
  const load = usePageLoad();
  const retry = useRef<HTMLButtonElement>(null), note = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    void holdPictures();
    const stop = () => { window.removeEventListener("load", start); clearTimeout(timer); };
    // After the page itself, so the engine does not compete with what is on screen.
    const start = () => { stop(); void loadPage(); };
    // A picture or font that never arrives holds back the `load` event, so it is not waited for without end.
    const timer = setTimeout(start, 10_000);
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start);
    return stop;
  }, []);
  return (
    <span ref={note} tabIndex={-1} data-page-load={load}>
      {load === "loading" && "Loading…"}
      {load === "ready" && "Loaded · Works without a connection until you close or reload this page"}
      {(load === "failed" || load === "pictures-missing") && (
        <>
          <span role="alert">
            {load === "failed"
              ? "The engine did not load, so some actions will not work."
              : "Some card pictures did not load. Everything else works."}
          </span>{" "}
          <button ref={retry} type="button" className="btn btn-sm" onClick={() => { moveFocus(retry.current, note.current); void loadPage(); }}>
            Try again
          </button>
        </>
      )}
    </span>
  );
}

export function ShelfApp() {
  const [coreLease]=useState(()=>{
    // Replaced at build time (next.config.ts): the normal build keeps only the plain lease.
    if(process.env.SHELF_TEST_COLLECTOR==="1"){const {sink,finish}=createTestCollector();return new CoreJobLease(sink,finish);}
    return new CoreJobLease();
  });
  const [activeTab, updateActiveTab] = useState<TabId>("shelf");
  // Tabs opened at least once stay mounted (hidden when not selected), so leaving a tab
  // keeps its files, pasted text and results. See showTab for what stops on leaving.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<TabId>>(() => new Set<TabId>());
  const showTab = (tab: TabId) => {
    setVisitedTabs((prev) => (prev.has(tab) ? prev : new Set(prev).add(tab)));
    updateActiveTab(tab);
  };
  // After a registration, Register shows its own back-up prompt; the one-time notice waits until the user leaves.
  const [registerPromptShown, setRegisterPromptShown] = useState(false);
  // Leaving a tab stops an engine job that is still running there, so a hidden tab never
  // keeps working or holds the shared lease. Finished results stay and remain downloadable.
  const setActiveTab=(tab:TabId)=>{if(tab!==activeTab){coreLease.stopRunning();setRegisterPromptShown(false);}showTab(tab);};
  // Activating a tab (click, Enter or Space, a link) adds a history entry, so Back and
  // Forward move between tabs. No hash already means Shelf, so going to Shelf from there replaces it.
  const selectTab = (tab: TabId) => {
    setActiveTab(tab);
    const hash = hashForTab(tab);
    const current = window.location.hash;
    if (current !== hash) {
      if (current === "" && tab === "shelf") window.history.replaceState(null, "", hash);
      else window.history.pushState(null, "", hash);
    }
    window.scrollTo(0, 0);
  };
  const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});
  const tabScrollerRef = useRef<HTMLDivElement | null>(null);
  const [tabEdges, setTabEdges] = useState({ left: false, right: false });
  const keysButtonRef = useRef<HTMLButtonElement | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [keyNoticeDismissed, setKeyNoticeDismissed] = useState(true);

  // False until the effect below has read what this browser keeps. Until then the lists here are empty
  // whatever is stored, and saving from them would replace it, so nothing that needs them may start.
  const [storedDataRead, setStoredDataRead] = useState(false);
  const [cards, setCards] = useState<ShelfCard[]>([]);
  const [keys, setKeys] = useState<LocalSigningKey[]>([]);
  const [trustedKeys, setTrustedKeys] = useState<string[]>([]);
  const [lookbackDays, setLookbackDays] = useState<number>(30);
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(null);
  const [restoredBackup, setRestoredBackup] = useState<RestoredBackupMarker | null>(null);

  const [registering, setRegistering] = useState(false);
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
      setRestoredBackup(loadRestoredBackup());
      setStoredDataRead(true);
      try {
        setKeyNoticeDismissed(window.localStorage.getItem(KEY_NOTICE_DISMISSED) === "1");
      } catch {
        setKeyNoticeDismissed(false);
      }
      const fromHash = tabFromHash(window.location.hash);
      if (fromHash) showTab(fromHash);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Back, Forward, or an edited #hash selects the matching tab. Other hashes (the skip link) are ignored.
  useEffect(() => {
    const onHistory = () => {
      const hash = window.location.hash;
      const tab = hash === "" ? "shelf" : tabFromHash(hash);
      if (!tab || tab === activeTab) return;
      setActiveTab(tab);
      window.scrollTo(0, 0);
    };
    window.addEventListener("popstate", onHistory);
    window.addEventListener("hashchange", onHistory);
    return () => {
      window.removeEventListener("popstate", onHistory);
      window.removeEventListener("hashchange", onHistory);
    };
  });

  // Show a fade and arrow at whichever edge of the tab bar has more tabs out of view.
  const updateTabEdges = useCallback(() => {
    const el = tabScrollerRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setTabEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(updateTabEdges);
    window.addEventListener("resize", updateTabEdges);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", updateTabEdges);
    };
  }, [updateTabEdges, cards.length]);

  const scrollTabs = (direction: 1 | -1) => {
    const el = tabScrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * el.clientWidth * 0.7, behavior: "smooth" });
  };

  const dismissKeyNotice = () => {
    setKeyNoticeDismissed(true);
    try {
      window.localStorage.setItem(KEY_NOTICE_DISMISSED, "1");
    } catch {
      // ignore
    }
  };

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

  const handleCloseDrawer = useCallback(() => {
    setDrawerOpen(false);
  }, []);

  const handleGenerateNewKey = async () => {
    const retired = keys.map((k) =>
      k.status === "active" ? { ...k, status: "retired" as const } : k,
    );
    const fresh = await generateLocalEd25519Key(`Device key ${retired.length + 1}`);
    const next = [fresh, ...retired];
    saveStoredKeys(next);
    setKeys(next);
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
      saveStoredCards(merged);
      setCards(merged);
    } finally {
      setLoadingSamples(false);
    }
  };

  const handleClearSamples = () => {
    const next = cards.filter((c) => !c.isSample);
    saveStoredCards(next);
    setCards(next);
  };

  const handleCardCreated = (card: ShelfCard) => {
    const next = [card, ...cards];
    saveStoredCards(next);
    setCards(next);
    setRegisterPromptShown(true);
  };

  const handleDeleteCard = (card: ShelfCard) => {
    const next = cards.filter((c) => c.id !== card.id);
    saveStoredCards(next);
    setCards(next);
  };

  // Undo after Remove: each card goes back to the place it was removed from.
  const handleRestoreCards = (removed: RemovedCard[]) => {
    const next = [...cards];
    for (const { card, index } of [...removed].reverse()) {
      if (next.some((c) => c.id === card.id)) continue;
      next.splice(Math.min(index, next.length), 0, card);
    }
    saveStoredCards(next);
    setCards(next);
  };

  const handleVerifyCard = (card: ShelfCard) => {
    setPreloadedVerifyCard(card);
    selectTab("verify");
  };

  const handleImportBackup = (payload: ShelfBackupPayload) => {
    // Persist before updating state; roll back stored keys if card storage overflows quota.
    const prevKeys = keys;
    const prevCards = cards;
    const prevTrusted = trustedKeys;
    const prevLookback = lookbackDays;
    try {
      saveStoredKeys(payload.keys);
      saveStoredCards(payload.cards);
      saveTrustedKeys(payload.trustedKeys);
      saveLookbackDays(payload.compromiseLookbackDays);
    } catch (err) {
      try {
        saveStoredKeys(prevKeys);
        saveStoredCards(prevCards);
        saveTrustedKeys(prevTrusted);
        saveLookbackDays(prevLookback);
      } catch {
        // best-effort rollback
      }
      throw err;
    }
    setKeys(payload.keys);
    setCards(payload.cards);
    setTrustedKeys(payload.trustedKeys);
    setLookbackDays(payload.compromiseLookbackDays);
    // The restored cards are in a backup already; only cards added after this need a new one.
    const marker: RestoredBackupMarker = {
      restoredAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      backupExportedAt: payload.exportedAt,
      cardIds: payload.cards.map((c) => c.id),
    };
    try {
      saveRestoredBackup(marker);
    } catch {
      // The restore itself succeeded; the marker then lasts for this visit only.
    }
    setRestoredBackup(marker);
    // Restored keys were not created here, and the user already has a backup.
    dismissKeyNotice();
  };

  useEffect(() => {
    tabRefs.current[activeTab]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    const frame = window.requestAnimationFrame(updateTabEdges);
    return () => window.cancelAnimationFrame(frame);
  }, [activeTab, updateTabEdges]);

  // Manual activation (WAI-ARIA tabs pattern): arrows, Home and End only move focus between
  // tabs, across all three groups; Enter or Space (the button's own click) selects.
  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (e.key === "ArrowRight") nextIndex = (index + 1) % WORKSPACE_TABS.length;
    else if (e.key === "ArrowLeft") nextIndex = (index - 1 + WORKSPACE_TABS.length) % WORKSPACE_TABS.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = WORKSPACE_TABS.length - 1;
    if (nextIndex === null) return;
    e.preventDefault();
    const nextTab = WORKSPACE_TABS[nextIndex];
    const el = tabRefs.current[nextTab.id];
    el?.focus();
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  };

  const renderPanel = (tab: TabId) => {
    if (!storedDataRead && (tab === "register" || tab === "verify")) {
      return <p role="status">Reading the keys and cards kept in this browser…</p>;
    }
    switch (tab) {
      case "shelf":
        return (
          <ShelfTab
            cards={cards}
            loadingSamples={loadingSamples}
            storedDataRead={storedDataRead}
            onLoadSamples={() => void handleLoadSamples()}
            onClearSamples={handleClearSamples}
            onGoRegister={() => selectTab("register")}
            onGoVerify={() => selectTab("verify")}
            onGoMatching={() => selectTab("testing")}
            onBackUpKey={() => setDrawerOpen(true)}
            onVerifyCard={handleVerifyCard}
            onDeleteCard={handleDeleteCard}
            onRestoreCards={handleRestoreCards}
            hasKey={keys.length > 0}
            ownKeyIds={keys.map((k) => k.keyid)}
          />
        );
      case "register":
        // Register signs with the local key and never uses the core job lease.
        return (
          <RegisterTab
            activeKey={activeKey}
            policy={policy}
            cards={cards}
            onEnsureKey={handleEnsureKey}
            onCardCreated={handleCardCreated}
            onSigningChange={setRegistering}
            onVerifyCard={handleVerifyCard}
            onViewShelf={() => selectTab("shelf")}
            onOpenKeys={() => setDrawerOpen(true)}
          />
        );
      case "verify":
        return (
          <VerifyTab
            key={preloadedVerifyCard?.id ?? "verify-default"}
            cards={cards}
            policy={policy}
            preloadedCard={preloadedVerifyCard}
            lease={coreLease}
            shown={activeTab === "verify"}
            onOpenKeys={() => setDrawerOpen(true)}
          />
        );
      case "fingerprint":
        return <FingerprintTab lease={coreLease} />;
      case "compare":
        return <CompareTab lease={coreLease} />;
      case "catalogue-compare":
        return <CatalogueCompareTab lease={coreLease} />;
      case "report-replay":
        return <ReportReplayTab lease={coreLease} />;
      case "testing":
        return <TestingPageTab shown={activeTab === "testing"} />;
    }
  };

  // The page title follows the tab. React places this <title> in the document head; the
  // root layout's metadata deliberately has no title, so this is the only one.
  const pageTitle =
    activeTab === "shelf"
      ? SITE_TITLE
      : `${WORKSPACE_TABS.find((t) => t.id === activeTab)?.label ?? "Shelf"} · Traceweave Shelf`;

  return (
    <div className="shell">
      <title>{pageTitle}</title>
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <header className="site-header">
        <div className="container header-inner">
          <div className="header-top">
            <div className="brand-group">
              <a
                href="#shelf"
                className="brand-title"
                onClick={(e) => {
                  e.preventDefault();
                  selectTab("shelf");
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

              <a
                href="https://docs.traceweave.org/docs/concepts#the-ideas-in-plain-words"
                target="_blank"
                rel="noreferrer"
                className="ext-link"
                aria-label="Help with Shelf terms (opens in a new tab)"
                title="Shelf terms in plain language"
                style={{ fontSize: "0.85rem", minHeight: "1.8rem", textDecoration: "underline" }}
              >
                Help
              </a>
              <button
                ref={keysButtonRef}
                type="button"
                className="btn btn-sm"
                aria-haspopup="dialog"
                aria-expanded={drawerOpen && storedDataRead}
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

          <nav
            className="nav-tabs-wrap"
            aria-label="Workspace sections"
            data-more-left={tabEdges.left || undefined}
            data-more-right={tabEdges.right || undefined}
          >
            <div ref={tabScrollerRef} className="nav-tabs" onScroll={updateTabEdges}>
              {TAB_GROUPS.map((group) => (
                <div key={group.id} className={`nav-group nav-group-${group.id}`}>
                  {/* Each group is its own tablist, named by its visible label, so every
                      tablist owns only tabs. Arrow keys still run through all eight tabs. */}
                  {/* aria-label rather than aria-labelledby: the label is shown in capitals by CSS,
                      and Chrome would take the capitals into the name. */}
                  <span className="nav-group-label" aria-hidden="true">
                    {group.label}
                  </span>
                  <div role="tablist" aria-label={group.label} className="nav-group-tabs">
                    {WORKSPACE_TABS.map((tab, index) => {
                      if (tab.group !== group.id) return null;
                      const count = tab.id === "shelf" ? cards.length : undefined;
                      const selected = activeTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          ref={(el) => {
                            tabRefs.current[tab.id] = el;
                          }}
                          id={`tab-${tab.id}`}
                          type="button"
                          role="tab"
                          aria-selected={selected}
                          aria-controls={`panel-${tab.id}`}
                          aria-label={count ? `${tab.label}, ${count} ${count === 1 ? "card" : "cards"}` : undefined}
                          tabIndex={selected ? 0 : -1}
                          className="nav-tab"
                          onKeyDown={(e) => handleTabKeyDown(e, index)}
                          onClick={() => selectTab(tab.id)}
                        >
                          <span>{tab.label}</span>
                          {/* Always in the row so the first card does not shift the tabs;
                              empty and invisible while the Shelf has no cards. */}
                          {count !== undefined && (
                            <span className="tab-count" aria-hidden="true">{count > 0 ? count : null}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            {/* Pointer shortcut only; keyboard users move with the arrow keys. */}
            <div className="nav-scroll-cue nav-scroll-cue-left" aria-hidden="true" onClick={() => scrollTabs(-1)}>
              ‹
            </div>
            <div className="nav-scroll-cue nav-scroll-cue-right" aria-hidden="true" onClick={() => scrollTabs(1)}>
              ›
            </div>
          </nav>
        </div>
      </header>

      {/* Quiet, neutral hairline metadata strip — never a warning banner */}
      <div className="local-strip">
        <div className="container local-strip-inner">
          <span>
            Stored in this browser · This application creates no server copy · Backups are separate copies
          </span>
          <PageLoadNote />
        </div>
      </div>

      {activeKey && !keyNoticeDismissed && !lastBackupAt && !registerPromptShown && (
        <aside className="key-notice">
          <div className="container key-notice-inner">
            <p>
              Shelf created a signing key for you in this browser. Back it up to keep your records if
              you clear browser data.
            </p>
            <div className="key-notice-actions">
              <button type="button" className="btn btn-sm btn-primary" onClick={() => setDrawerOpen(true)}>
                Back up your key
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={dismissKeyNotice}>
                Dismiss
              </button>
            </div>
          </div>
        </aside>
      )}

      <main id="main-content" tabIndex={-1} className="main-content">
        {WORKSPACE_TABS.map((tab) => (
          <div
            key={tab.id}
            id={`panel-${tab.id}`}
            role="tabpanel"
            aria-labelledby={`tab-${tab.id}`}
            className="container"
            hidden={tab.id !== activeTab}
          >
            {(tab.id === activeTab || visitedTabs.has(tab.id)) && renderPanel(tab.id)}
          </div>
        ))}
      </main>

      <footer className="site-footer">
        <div className="container footer-inner">
          <div style={{ display: "flex", alignItems: "baseline", gap: "0.65rem 1rem", flexWrap: "wrap" }}>
            {/* Same wordmark markup and treatment as the traceweave.org footer. */}
            <a href="https://seatbeltlabs.com" rel="noopener noreferrer" className="seatbelt-wordmark">
              SEATBELT LABS
            </a>
            <span>© 2026 Seatbelt Labs · Traceweave Shelf · Open, non-commercial, independent.</span>
            <span>Verification runs in your browser.</span>
            <a
              href="https://github.com/connorburgess/traceweave-spec/blob/roadmap-v2/spec/registration-record.md"
              target="_blank"
              rel="noreferrer"
              className="ext-link"
            >
              Record format (draft 5)
              <ArrowUpRightIcon size={12} />
            </a>
          </div>

          <div style={{ display: "flex", gap: "0.65rem 1rem", alignItems: "center", flexWrap: "wrap" }}>
            <a
              href="https://docs.traceweave.org/docs/concepts#glossary"
              target="_blank"
              rel="noreferrer"
              className="ext-link"
            >
              Technical glossary
              <ArrowUpRightIcon size={12} />
            </a>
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
        shelfBusy={loadingSamples || registering}
        // Asked for too early, it opens as soon as the keys are read.
        open={drawerOpen && storedDataRead}
        onClose={handleCloseDrawer}
        returnFocusTo={keysButtonRef}
        keys={keys}
        cards={cards}
        trustedKeys={trustedKeys}
        lookbackDays={lookbackDays}
        lastBackupAt={lastBackupAt}
        restoredBackup={restoredBackup}
        onGenerateNewKey={handleGenerateNewKey}
        onAddTrustedKey={(sha) => {
          const next = Array.from(new Set([...trustedKeys, sha]));
          saveTrustedKeys(next);
          setTrustedKeys(next);
        }}
        onRemoveTrustedKey={(sha) => {
          const next = trustedKeys.filter((k) => k !== sha);
          saveTrustedKeys(next);
          setTrustedKeys(next);
        }}
        onChangeLookbackDays={(days) => {
          saveLookbackDays(days);
          setLookbackDays(days);
        }}
        onBackupExported={(iso) => {
          saveLastBackupAt(iso);
          setLastBackupAt(iso);
        }}
        onImportBackup={handleImportBackup}
      />
    </div>
  );
}
