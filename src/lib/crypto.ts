import type { DeclaredAiUse, LocalSigningKey, RegistrationBundle } from "./types";

const encoder = new TextEncoder();

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return new Uint8Array(digest);
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  return bytesToHex(await sha256Bytes(data));
}

/**
 * Canonical JCS-compatible JSON serialization (deterministic key ordering).
 */
export function canonicalJson(val: unknown): string {
  if (val === null || typeof val !== "object") {
    return JSON.stringify(val);
  }
  if (Array.isArray(val)) {
    return `[${val.map(canonicalJson).join(",")}]`;
  }
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/**
 * Salted possession commitment matching Traceweave Spec draft-5:
 * SHA256("Traceweave-Possession-v1\0" || nonce[32] || uint64be(len) || artifact)
 */
export async function computePossessionDigest(
  nonce: Uint8Array,
  artifact: Uint8Array,
): Promise<string> {
  const domain = encoder.encode("Traceweave-Possession-v1\0");
  const lenBuf = new Uint8Array(8);
  const view = new DataView(lenBuf.buffer);
  const len = BigInt(artifact.byteLength);
  view.setBigUint64(0, len, false);

  const combined = new Uint8Array(domain.length + nonce.length + 8 + artifact.length);
  let off = 0;
  combined.set(domain, off);
  off += domain.length;
  combined.set(nonce, off);
  off += nonce.length;
  combined.set(lenBuf, off);
  off += 8;
  combined.set(artifact, off);

  return sha256Hex(combined);
}

export function buildDssePae(payloadType: string, payloadBytes: Uint8Array): Uint8Array {
  const typeBytes = encoder.encode(payloadType);
  const prefix = encoder.encode(`DSSEv1 ${typeBytes.length} ${payloadType} ${payloadBytes.length} `);
  const out = new Uint8Array(prefix.length + payloadBytes.length);
  out.set(prefix, 0);
  out.set(payloadBytes, prefix.length);
  return out;
}

export async function generateLocalEd25519Key(label = "Device key"): Promise<LocalSigningKey> {
  const kp = (await crypto.subtle.generateKey(
    { name: "Ed25519" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;

  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", kp.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));

  // Raw 32-byte Ed25519 public key is the final 32 bytes of SPKI DER
  const pubRaw = spki.slice(spki.length - 32);
  const publicKeyHex = bytesToHex(pubRaw);
  const keySha256 = await sha256Hex(pubRaw);
  const keyid = keySha256.slice(0, 16);

  return {
    keyid,
    keySha256,
    publicKeyHex,
    privateKeyPkcs8Base64: bytesToBase64(pkcs8),
    label,
    createdAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    status: "active",
  };
}

export async function signWithLocalKey(
  key: LocalSigningKey,
  message: Uint8Array,
): Promise<Uint8Array> {
  const pkcs8Bytes = base64ToBytes(key.privateKeyPkcs8Base64);
  const pkcs8Copy = new Uint8Array(pkcs8Bytes.byteLength);
  pkcs8Copy.set(pkcs8Bytes);
  const privKey = await crypto.subtle.importKey(
    "pkcs8",
    pkcs8Copy,
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  const msgCopy = new Uint8Array(message.byteLength);
  msgCopy.set(message);
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, privKey, msgCopy);
  return new Uint8Array(sig);
}

export async function createSignedRegistrationBundle(params: {
  subjectName: string;
  artifactBytes: Uint8Array;
  contentKind: string;
  key: LocalSigningKey;
  claimedCreatedAt?: string;
  aiUse?: DeclaredAiUse;
}): Promise<{
  bundle: RegistrationBundle;
  artifactSha256: string;
}> {
  const artifactSha256 = await sha256Hex(params.artifactBytes);
  const nonce = new Uint8Array(32);
  crypto.getRandomValues(nonce);
  // Guarantee non-zero nonce
  if (nonce.every((b) => b === 0)) {
    nonce[0] = 1;
  }
  const nonceHex = bytesToHex(nonce);
  const possessionHex = await computePossessionDigest(nonce, params.artifactBytes);

  const claims: Record<string, unknown> = {};
  if (params.claimedCreatedAt) {
    claims.createdAt = params.claimedCreatedAt;
  }
  if (params.aiUse) {
    claims.aiUse = params.aiUse.tool
      ? { declared: params.aiUse.declared, tool: params.aiUse.tool }
      : { declared: params.aiUse.declared };
  }

  const predicate: Record<string, unknown> = {
    contentKind: params.contentKind,
    implementation: {
      commit: "0000000000000000000000000000000000000000",
      name: "traceweave-shelf",
      version: "0.1.0",
    },
    nonce: nonceHex,
    possession: [
      {
        scheme: "sha256-salted-possession-v1",
        sha256: possessionHex,
        subjectIndex: 0,
      },
    ],
    registrationVersion: "traceweave-registration-draft-5",
    specCommit: "0000000000000000000000000000000000000000",
  };
  if (Object.keys(claims).length > 0) {
    predicate.claims = claims;
  }

  const statement = {
    _type: "https://in-toto.io/Statement/v1",
    predicate,
    predicateType: "https://traceweave.org/predicate/registration/draft-5",
    subject: [
      {
        digest: { sha256: artifactSha256 },
        name: params.subjectName,
      },
    ],
  };

  const payloadType = "application/vnd.in-toto+json";
  const payloadBytes = encoder.encode(canonicalJson(statement));
  const pae = buildDssePae(payloadType, payloadBytes);
  const sigBytes = await signWithLocalKey(params.key, pae);

  const bundle: RegistrationBundle = {
    bundleVersion: "traceweave-registration-bundle-draft-5",
    envelope: {
      payloadType,
      payload: bytesToBase64(payloadBytes),
      signatures: [
        {
          keyid: params.key.keyid,
          sig: bytesToBase64(sigBytes),
        },
      ],
    },
    verificationMaterial: {
      publicKeys: [
        {
          keyid: params.key.keyid,
          alg: "ed25519",
          publicKeyHex: params.key.publicKeyHex,
        },
      ],
    },
    timeEvidence: [],
  };

  return { bundle, artifactSha256 };
}

/**
 * Deterministic visual QR-style 21×21 matrix derived strictly from the `tw1-` reference
 * for compact card identification (always paired with the exact copyable `tw1-` string).
 */
export function buildReferenceMatrix(twRef: string): boolean[][] {
  const size = 21;
  const grid: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const drawFinder = (r0: number, c0: number) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const border = r === 0 || r === 6 || c === 0 || c === 6;
        const inner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        grid[r0 + r][c0 + c] = border || inner;
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    grid[6][i] = i % 2 === 0;
    grid[i][6] = i % 2 === 0;
  }

  // Deterministic bit stream from twRef characters
  let seed = 0x811c9dc5;
  for (let i = 0; i < twRef.length; i++) {
    seed ^= twRef.charCodeAt(i);
    seed = Math.imul(seed, 0x01000193) >>> 0;
  }

  const isReserved = (r: number, c: number) => {
    const topLeft = r < 8 && c < 8;
    const topRight = r < 8 && c >= size - 8;
    const bottomLeft = r >= size - 8 && c < 8;
    return topLeft || topRight || bottomLeft || r === 6 || c === 6;
  };

  let state = seed || 0x12345678;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (isReserved(r, c)) continue;
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      grid[r][c] = (state & 1) === 1;
    }
  }
  return grid;
}

/**
 * Deterministic cast-concrete formwork details derived solely from the tw1- reference
 * (zero content, zero identity).
 */
export function concreteFormworkFromRef(twRef: string): {
  jointX: number;
  tieLeftX: number;
  tieRightX: number;
  ticks: boolean[];
} {
  let h = 2166136261;
  for (let i = 0; i < twRef.length; i++) {
    h ^= twRef.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const jointX = 28 + (h % 44);
  const tieLeftX = 12 + ((h >>> 6) % 14);
  const tieRightX = 74 + ((h >>> 12) % 14);
  const ticks = Array.from({ length: 6 }, (_, idx) => ((h >>> (idx + 18)) & 1) === 1);
  return { jointX, tieLeftX, tieRightX, ticks };
}
