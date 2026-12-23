import { useSyncExternalStore } from "react";
import { loadTraceweave } from "../../public/wasm/tw-wasm.js";
import type { CoreWorker } from "./core-job";
import { verifyBundle } from "./wasm";
import type { OfflineVerifyInput, OfflineVerifyOutput, TraceweaveWasmInstance } from "./wasm";

/**
 * The page fetches everything it can need once, when it opens, and nothing after that.
 * "ready" means: the engine is compiled and kept here, the page's fonts have settled, and the card pictures are here.
 * Each job still gets its own worker and its own engine instance, so Cancel ends the work and frees
 * its memory. Only the compiled engine, which holds no input, is shared between jobs.
 */
export type PageLoad = "loading" | "ready" | "failed";

const ENGINE_URL = "/wasm/tw_wasm.wasm";
/** Every picture a card can show (specimenImageForCategory in src/lib/storage.ts). Some may not be on screen yet. */
const CARD_PICTURES = ["code", "writing", "image", "audio"].map((name) => `/card-art/specimen-${name}.jpg`);

let state: PageLoad = "loading";
const listeners = new Set<() => void>();
function setState(next: PageLoad) {
  state = next;
  for (const listener of listeners) listener();
}

let engine: Promise<WebAssembly.Module> | null = null;
/** One fetch, shared by everyone who asks. A failure is forgotten, so the next call tries again. */
function compiledEngine(): Promise<WebAssembly.Module> {
  engine ??= (async () => {
    const response = await fetch(ENGINE_URL);
    if (!response.ok) throw new Error(`status ${response.status}`);
    const compiled = await WebAssembly.compile(await response.arrayBuffer());
    // The loader checks this again for every job. Checking here reports a wrong file at load, not at the first job.
    if (WebAssembly.Module.imports(compiled).length > 0) throw new Error("unexpected imports");
    return compiled;
  })().catch((cause) => {
    engine = null;
    throw new Error("Worker or engine assets failed: the engine did not load, so nothing ran. Check your connection, then try again.", { cause });
  });
  return engine;
}

/** Kept, not only fetched: the browser reuses a picture without a request while the page holds it. */
const pictures = new Map<string, HTMLImageElement>();
function loadPicture(src: string): Promise<void> {
  if (pictures.has(src)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const picture = new Image();
    picture.onload = () => { pictures.set(src, picture); resolve(); };
    picture.onerror = () => reject(new Error(`${src} did not load.`));
    picture.src = src;
  });
}

let running: Promise<void> | null = null;
/** Loads whatever is still missing. Also the retry: parts that already loaded are not fetched again. */
export function loadPage(): Promise<void> {
  running ??= (async () => {
    setState("loading");
    try {
      // A font that fails is not asked for again by the browser, so it cannot cause a later request.
      const fonts = Promise.allSettled(Array.from(document.fonts, (font) => font.load()));
      await Promise.all([compiledEngine(), fonts, ...CARD_PICTURES.map(loadPicture)]);
      setState("ready");
    } catch {
      setState("failed");
    } finally {
      running = null;
    }
  })();
  return running;
}

export function usePageLoad(): PageLoad {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    () => state,
    () => "loading",
  );
}

/** For work that needs the engine now. Starting work after a failed load is also a retry. */
function engineForWork(): Promise<WebAssembly.Module> {
  if (state === "failed") void loadPage();
  return compiledEngine();
}

export type WorkerName = "catalogue-compare" | "fingerprint" | "report-replay" | "testing-page" | "text-compare" | "verify";
const workerUrls = new Map<WorkerName, string>();
/** The worker's code is already in the page (next.config.ts), so starting one is not a request. */
function startWorker(name: WorkerName): Worker {
  let url = workerUrls.get(name);
  if (!url) {
    url = URL.createObjectURL(new Blob([process.env.SHELF_WORKER_SOURCE!, `start(${JSON.stringify(name)});`], { type: "text/javascript" }));
    workerUrls.set(name, url);
  }
  return new Worker(url);
}

/**
 * A worker for one job. If the engine is still loading, the job waits for it; if loading fails, the job
 * reports that as its error. terminate() works at any time: a job ended while waiting never starts a worker.
 */
export function engineWorker(name: WorkerName): CoreWorker {
  let worker: Worker | null = null, ended = false;
  const job: CoreWorker = {
    onmessage: null,
    onerror: null,
    postMessage(input) {
      if (state !== "ready") job.onmessage?.({ data: { phase: "Waiting for the engine to load…" } } as MessageEvent);
      engineForWork().then((compiled) => {
        if (ended) return;
        worker = startWorker(name);
        worker.onmessage = (event) => job.onmessage?.(event);
        worker.onerror = (event) => job.onerror?.(event);
        worker.postMessage({ ...(input as object), engine: compiled });
      }).catch((error: Error) => { if (!ended) job.onmessage?.({ data: { error: error.message } } as MessageEvent); });
    },
    terminate() {
      ended = true;
      worker?.terminate();
      worker = null;
    },
  };
  return job;
}

let pageEngine: Promise<TraceweaveWasmInstance> | null = null;
/** Verification in the page itself, for Register and the sample cards. The other flows use workers. */
export async function runOfflineVerify(params: OfflineVerifyInput): Promise<OfflineVerifyOutput> {
  pageEngine ??= engineForWork().then((compiled) => loadTraceweave(compiled)).catch((error) => { pageEngine = null; throw error; });
  return verifyBundle(await pageEngine, params);
}
