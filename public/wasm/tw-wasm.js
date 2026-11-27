// Zero-dependency ES module loader for Traceweave WebAssembly (WEB.1, WEB.2).
// Performs zero network requests, zero storage access, and zero analytics after load.

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export class TraceweaveError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "TraceweaveError";
    this.status = status;
    this.code = message;
  }
}

function toBytes(value) {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (typeof value === "string") {
    return encoder.encode(value);
  }
  throw new TypeError("expected Uint8Array, ArrayBuffer, TypedArray, or string");
}

function toBase64(value) {
  const bytes = toBytes(value);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function encodeFramedItems(items, observe = null) {
  const encoded = items.map((item) => {
    const idBytes = toBytes(item.id);
    const isOversized = item.bytes === null || item.bytes === undefined;
    const dataBytes = isOversized ? null : toBytes(item.bytes);
    return { idBytes, dataBytes };
  });

  let total = 4;
  for (const { idBytes, dataBytes } of encoded) {
    total += 4 + idBytes.length + 4 + (dataBytes ? dataBytes.length : 0);
  }

  observe?.("framing", "start", total);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  let off = 0;
  view.setUint32(off, encoded.length, true);
  off += 4;
  for (const { idBytes, dataBytes } of encoded) {
    view.setUint32(off, idBytes.length, true);
    off += 4;
    out.set(idBytes, off);
    off += idBytes.length;
    if (dataBytes === null) {
      view.setUint32(off, 0xffffffff, true);
      off += 4;
    } else {
      view.setUint32(off, dataBytes.length, true);
      off += 4;
      out.set(dataBytes, off);
      off += dataBytes.length;
    }
  }
  observe?.("framing", "end", total);
  return out;
}

function normalizeRegRequest(req) {
  if (req instanceof Uint8Array || typeof req === "string") {
    return toBytes(req);
  }
  const body = {};
  if (req.bundleBase64 !== undefined) {
    body.bundleBase64 = req.bundleBase64;
  } else if (req.bundle !== undefined) {
    body.bundleBase64 = toBase64(req.bundle);
  } else if (req.bundleJson !== undefined) {
    body.bundleJson = req.bundleJson;
  }

  if (req.policyBase64 !== undefined) {
    body.policyBase64 = req.policyBase64;
  } else if (req.policy !== undefined) {
    body.policyBase64 = toBase64(req.policy);
  } else if (req.policyJson !== undefined) {
    body.policyJson = req.policyJson;
  }

  if (req.artifacts !== undefined) {
    body.artifacts = req.artifacts.map((a) => ({
      index: a.index,
      dataBase64: a.dataBase64 !== undefined ? a.dataBase64 : toBase64(a.data),
    }));
  }

  if (req.catalogueOpening !== undefined && req.catalogueOpening !== null) {
    body.catalogueOpening = {
      catalogueBase64:
        req.catalogueOpening.catalogueBase64 !== undefined
          ? req.catalogueOpening.catalogueBase64
          : toBase64(req.catalogueOpening.catalogue),
      nonceHex: req.catalogueOpening.nonceHex,
    };
  }

  if (req.keyEventBundlesBase64 !== undefined) {
    body.keyEventBundlesBase64 = req.keyEventBundlesBase64;
  } else if (req.keyEventBundles !== undefined) {
    body.keyEventBundlesBase64 = req.keyEventBundles.map((b) => toBase64(b));
  }

  if (req.filesBase64 !== undefined) {
    body.filesBase64 = req.filesBase64;
  } else if (req.files !== undefined) {
    const map = {};
    for (const [k, v] of Object.entries(req.files)) {
      map[k] = toBase64(v);
    }
    body.filesBase64 = map;
  }

  if (req.simulated !== undefined) {
    body.simulated = Boolean(req.simulated);
  }
  if (req.allowSimulated !== undefined) {
    body.allowSimulated = Boolean(req.allowSimulated);
  }
  if (req.isAgent !== undefined) {
    body.isAgent = Boolean(req.isAgent);
  }
  if (req.statementSha256 !== undefined) {
    body.statementSha256 = req.statementSha256;
  }
  if (req.check !== undefined) {
    body.check = req.check;
  }
  return encoder.encode(JSON.stringify(body));
}

export async function loadTraceweave(wasmSource, { observer = null } = {}) {
  let observing = false, observationFailed = false, observationCount = 0;
  function observe(stage, edge, bytes) {
    if (!observer || observationFailed) return;
    if (observing || observationCount >= 256) { observationFailed = true; return; }
    observing = true; observationCount++;
    try { observer({stage, edge, bytes}); }
    catch { observationFailed = true; }
    finally { observing = false; }
  }
  const report = observer ? observe : null;
  let mod;
  if (wasmSource instanceof WebAssembly.Module) {
    mod = wasmSource;
  } else if (
    wasmSource instanceof Uint8Array ||
    wasmSource instanceof ArrayBuffer ||
    ArrayBuffer.isView(wasmSource)
  ) {
    mod = await WebAssembly.compile(toBytes(wasmSource));
  } else if (typeof wasmSource === "string" || wasmSource instanceof URL) {
    const res = await fetch(wasmSource);
    if (!res.ok) {
      throw new Error(`failed to load wasm (${res.status} ${res.statusText})`);
    }
    const buf = await res.arrayBuffer();
    mod = await WebAssembly.compile(buf);
  } else {
    throw new TypeError("loadTraceweave expects Uint8Array, ArrayBuffer, WebAssembly.Module, URL, or string");
  }

  const imports = WebAssembly.Module.imports(mod);
  if (imports.length > 0) {
    throw new Error(`unexpected wasm imports: ${JSON.stringify(imports)}`);
  }

  const instance = await WebAssembly.instantiate(mod, {});
  const ex = instance.exports;
  const mem = ex.memory;

  function withBuffers(buffers, fn) {
    if (observing) throw new Error("Observation callbacks cannot call the engine.");
    const allocs = [];
    report?.("linear-memory", "sample", mem.buffer.byteLength);
    try {
      for (const b of buffers) {
        if (b === null) {
          allocs.push([0, 0]);
          continue;
        }
        const bytes = toBytes(b);
        report?.("allocation", "start", bytes.length);
        const ptr = bytes.length === 0 ? 0 : ex.tw_alloc(bytes.length);
        report?.("allocation", "end", bytes.length);
        if (bytes.length > 0) {
          report?.("copy", "start", bytes.length);
          new Uint8Array(mem.buffer, ptr, bytes.length).set(bytes);
          report?.("copy", "end", bytes.length);
        }
        allocs.push([ptr, bytes.length]);
      }
      const status = fn(allocs);
      const outPtr = ex.tw_last_ptr();
      const outLen = ex.tw_last_len();
      report?.("copy", "start", outLen);
      const out = outLen === 0 ? new Uint8Array(0) : new Uint8Array(mem.buffer, outPtr, outLen).slice();
      report?.("copy", "end", outLen);
      if (status !== 0) {
        throw new TraceweaveError(status, decoder.decode(out));
      }
      return out;
    } finally {
      report?.("linear-memory", "sample", mem.buffer.byteLength);
      for (let i = allocs.length - 1; i >= 0; i--) {
        const [ptr, len] = allocs[i];
        if (len > 0 && ptr !== 0) {
          ex.tw_dealloc(ptr, len);
        }
      }
    }
  }

  return {
    imports,
    exports: Object.keys(ex),

    extract(config, input, { resultOnly = false, oversized = false } = {}) {
      if (oversized) {
        return withBuffers([config], ([[cfgPtr, cfgLen]]) =>
          ex.tw_extract_oversized(cfgPtr, cfgLen, resultOnly ? 1 : 0),
        );
      }
      return withBuffers([config, input], ([[cfgPtr, cfgLen], [inPtr, inLen]]) =>
        resultOnly
          ? ex.tw_extract_result(cfgPtr, cfgLen, inPtr, inLen)
          : ex.tw_extract_record(cfgPtr, cfgLen, inPtr, inLen),
      );
    },

    extractText(config, input, opts) {
      return decoder.decode(this.extract(config, input, opts));
    },

    buildCatalogueFromSources(config, items) {
      const framed = encodeFramedItems(items, report);
      return withBuffers([config, framed], ([[cfgPtr, cfgLen], [itPtr, itLen]]) =>
        ex.tw_build_catalogue_from_sources(cfgPtr, cfgLen, itPtr, itLen),
      );
    },

    buildCatalogueFromRecords(config, items, { allowTestOnly = false } = {}) {
      const framed = encodeFramedItems(items, report);
      return withBuffers([config, framed], ([[cfgPtr, cfgLen], [itPtr, itLen]]) =>
        ex.tw_build_catalogue_from_records(cfgPtr, cfgLen, itPtr, itLen, allowTestOnly ? 1 : 0),
      );
    },

    compare(comparisonConfig, referenceCatalogue, candidateCatalogue, { suppression = null, allowTestOnly = false } = {}) {
      const hasSupp = suppression !== null && suppression !== undefined;
      return withBuffers(
        [comparisonConfig, referenceCatalogue, candidateCatalogue, hasSupp ? suppression : null],
        ([[cfgPtr, cfgLen], [refPtr, refLen], [candPtr, candLen], [suppPtr, suppLen]]) =>
          ex.tw_compare(
            cfgPtr,
            cfgLen,
            refPtr,
            refLen,
            candPtr,
            candLen,
            hasSupp ? 1 : 0,
            suppPtr,
            suppLen,
            allowTestOnly ? 1 : 0,
          ),
      );
    },

    validate(kind, data, { allowTestOnly = false } = {}) {
      try {
        const out = withBuffers([kind, data], ([[kPtr, kLen], [dPtr, dLen]]) =>
          ex.tw_validate(kPtr, kLen, dPtr, dLen, allowTestOnly ? 1 : 0),
        );
        return { ok: true, status: 0, message: decoder.decode(out) };
      } catch (err) {
        if (err instanceof TraceweaveError && err.status === 1) {
          return { ok: false, status: 1, message: err.message };
        }
        throw err;
      }
    },

    sha256Hex(data) {
      const out = withBuffers([data], ([[dPtr, dLen]]) => ex.tw_sha256_hex(dPtr, dLen));
      return decoder.decode(out);
    },

    verifyRegistration(request) {
      const reqBytes = normalizeRegRequest(request);
      return withBuffers([reqBytes], ([[rPtr, rLen]]) => ex.tw_verify_registration(rPtr, rLen));
    },

    renderRegistration(request) {
      const reqBytes = normalizeRegRequest(request);
      const out = withBuffers([reqBytes], ([[rPtr, rLen]]) => ex.tw_render_registration(rPtr, rLen));
      return decoder.decode(out);
    },

    twRef(request) {
      const reqBytes = normalizeRegRequest(request);
      const out = withBuffers([reqBytes], ([[rPtr, rLen]]) => ex.tw_ref(rPtr, rLen));
      return decoder.decode(out);
    },

    get observationCoverage() { return !observer ? "disabled" : observationFailed ? "incomplete" : "partial"; },

    clearOutput() {
      if (observing) throw new Error("Observation callbacks cannot call the engine.");
      ex.tw_last_clear();
    },
  };
}
