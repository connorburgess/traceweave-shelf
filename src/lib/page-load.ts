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
export type PageLoad = "loading" | "ready" | "failed" | "pictures-missing";

const ENGINE_URL = "/wasm/tw_wasm.wasm";
/** Every picture a card can show (specimenImageForCategory in src/lib/storage.ts). Some may not be on screen yet. */
const CARD_PICTURES = ["code", "writing", "image", "audio"].map((name) => `/card-art/specimen-${name}.jpg`);

let state: PageLoad = "loading";
/**
 * How long one file may take, answer and content together. A connection can stall without ever failing,
 * and everything waiting for that file would then wait for good. docs/page-loading.md says why it is this long.
 */
const TIME_LIMIT = 120_000;
function withinLimit<T>(work: Promise<T>, giveUp?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { giveUp?.(); reject(new Error("It took too long to arrive.")); }, TIME_LIMIT);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

const listeners = new Set<() => void>();
function setState(next: PageLoad) {
  state = next;
  for (const listener of listeners) listener();
}

/** Replaces the engine request under way, for everyone waiting, once nothing has arrived for a while. A request that is getting data goes on. */
let replaceIfQuiet: (() => void) | null = null;
async function fetchEngine(): Promise<ArrayBuffer> {
  // Doubled for each new request, so a server that is only slow to answer still gets the time it needs.
  let quietLimit = 3_000;
  for (;;) {
    const request = new AbortController();
    let again = false, lastData = performance.now(), timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      const left = lastData + quietLimit - performance.now();
      if (left > 0) timer = setTimeout(check, left);
      else { again = true; request.abort(); }
    };
    replaceIfQuiet = check;
    try {
      return await withinLimit((async () => {
        const response = await fetch(ENGINE_URL, { signal: request.signal });
        if (!response.ok || !response.body) throw new Error(`status ${response.status}`);
        const reader = response.body.getReader(), parts = [];
        for (;;) {
          lastData = performance.now();
          const { done, value } = await reader.read();
          if (done) return await new Blob(parts).arrayBuffer();
          parts.push(value);
        }
      })(), () => request.abort());
    } catch (cause) {
      if (!again) throw cause;
      quietLimit *= 2;
    } finally {
      clearTimeout(timer);
      replaceIfQuiet = null;
    }
  }
}

let engine: Promise<WebAssembly.Module> | null = null, engineReady = false;
/** One fetch, shared by everyone who asks. A failure is forgotten, so the next call tries again. */
function compiledEngine(): Promise<WebAssembly.Module> {
  engine ??= (async () => {
    const compiled = await WebAssembly.compile(await fetchEngine());
    // The loader checks this again for every job. Checking here reports a wrong file at load, not at the first job.
    if (WebAssembly.Module.imports(compiled).length > 0) throw new Error("unexpected imports");
    engineReady = true;
    return compiled;
  })().catch((cause) => {
    engine = null;
    throw new Error("Worker or engine assets failed: the engine did not load, so nothing ran. Check your connection, then try again.", { cause });
  });
  return engine;
}

/** Kept, not only fetched: the browser reuses a picture without a request while the page holds it. */
const pictures = new Map<string, Promise<HTMLImageElement>>();
/**
 * The same picture may be on screen already, and the browser then uses one request for both. So a stalled
 * request ends only when those let go of it too, and they need the picture again once it has arrived.
 */
const onScreen = (src: string) => Array.from(document.images).filter((image) => (image.dataset.missing ?? image.getAttribute("src")) === src);
function letGo(src: string, images: HTMLImageElement[]) {
  for (const image of images) if (!image.complete) { image.dataset.missing = src; image.removeAttribute("src"); }
}
function showAgain(src: string) {
  for (const image of onScreen(src)) if (image.complete && image.naturalWidth === 0) { delete image.dataset.missing; image.src = src; }
}
function loadPicture(src: string): Promise<HTMLImageElement> {
  let loading = pictures.get(src);
  if (!loading) {
    // Noted now: a picture that leaves the screen, as on changing tab, still holds the request.
    const picture = new Image(), sharing = onScreen(src);
    loading = withinLimit(new Promise<HTMLImageElement>((resolve, reject) => {
      picture.onload = () => { showAgain(src); resolve(picture); };
      picture.onerror = () => reject(new Error(`${src} did not load.`));
      picture.src = src;
    }), () => { picture.src = ""; letGo(src, [...sharing, ...onScreen(src)]); }).catch((cause) => { pictures.delete(src); throw cause; });
    pictures.set(src, loading);
  }
  return loading;
}

/**
 * Called as soon as the page runs, before anyone can leave the Shelf tab: its pictures are on their way
 * already, so this adds no request, and a stalled one can be ended only by those that asked for it.
 */
export function holdPictures() {
  return Promise.allSettled(CARD_PICTURES.map(loadPicture));
}

let running: Promise<void> | null = null;
/** Loads whatever is still missing. Also the retry: parts that already loaded are not fetched again. */
export function loadPage(): Promise<void> {
  running ??= (async () => {
    setState("loading");
    // A font that fails is not asked for again by the browser, so it cannot cause a later request.
    // One that never arrives has been asked for, so after the limit it counts as settled too.
    const fonts = Promise.allSettled(Array.from(document.fonts, (font) => withinLimit(font.load())));
    const cards = holdPictures();
    try {
      await compiledEngine();
      await fonts;
      setState((await cards).every((card) => card.status === "fulfilled") ? "ready" : "pictures-missing");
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

/** A job was cancelled while it waited for the engine. */
let waitCancelled = false;
/**
 * For work that needs the engine now. Starting work after a failed load is also a retry, and so is
 * starting again after cancelling a wait: if the request under way has stalled, it is replaced.
 */
function engineForWork(): Promise<WebAssembly.Module> {
  if (waitCancelled) replaceIfQuiet?.();
  waitCancelled = false;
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
 * Waiting, and the end of it, is reported through `onwaiting`, never as a message: a message is always from the job itself.
 */
export function engineWorker(name: WorkerName): CoreWorker {
  let worker: Worker | null = null, waiting = false, ended = false;
  const job: CoreWorker = {
    onmessage: null,
    onerror: null,
    onwaiting: null,
    postMessage(input) {
      const waited = waiting = !engineReady;
      if (waited) job.onwaiting?.("Waiting for the engine to load…");
      engineForWork().finally(() => { waiting = false; }).then((compiled) => {
        if (ended) return;
        worker = startWorker(name);
        worker.onmessage = (event) => job.onmessage?.(event);
        worker.onerror = (event) => job.onerror?.(event);
        if (waited) job.onwaiting?.("The engine has loaded. Working…");
        worker.postMessage({ ...(input as object), engine: compiled });
      }).catch((error: Error) => { if (!ended) job.onmessage?.({ data: { error: error.message } } as MessageEvent); });
    },
    terminate() {
      if (waiting && !ended) waitCancelled = true;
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
