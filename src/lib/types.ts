export type MediaCategory = "code" | "writing" | "image" | "audio";

export type AiUseDeclared = "none" | "no-generative-ai" | "modified" | "generated";

export interface DeclaredAiUse {
  declared: "no-generative-ai" | "modified" | "generated";
  tool?: string;
}

export interface LocalSigningKey {
  keyid: string;
  keySha256: string;
  publicKeyHex: string;
  privateKeyPkcs8Base64: string;
  label: string;
  createdAt: string;
  status: "active" | "retired";
}

export interface RegistrationBundle {
  bundleVersion: "traceweave-registration-bundle-draft-5";
  envelope: {
    payloadType: "application/vnd.in-toto+json";
    payload: string;
    signatures: Array<{
      keyid: string;
      sig: string;
    }>;
  };
  verificationMaterial: {
    publicKeys: Array<{
      keyid: string;
      alg: "ed25519";
      publicKeyHex: string;
    }>;
  };
  timeEvidence: Array<Record<string, unknown>>;
}

export interface ShelfCard {
  id: string;
  twRef: string;
  title: string;
  subjectName: string;
  mediaCategory: MediaCategory;
  contentKind: string;
  artifactSha256: string;
  artifactBytes: number;
  keyid: string;
  keySha256: string;
  registeredAt: string;
  claimedCreatedAt?: string;
  aiUse?: DeclaredAiUse;
  timeStatus: "signed-only" | "single-source" | "quorum-met";
  notAfterUtc?: string;
  bundle: RegistrationBundle;
  renderedText: string;
  isSample?: boolean;
  /** Optional raw sample artifact text for 1-click verify demo on sample cards */
  sampleArtifactText?: string;
}

export interface VerifierPolicy {
  quorum: number;
  timeRoots: Array<Record<string, unknown>>;
  trustedKeys: string[];
  recoveryKeys: string[];
  revocationData: Array<Record<string, unknown>>;
  compromiseLookbackSeconds: number;
  verificationTime: string;
}

export interface VerificationResultJson {
  resultVersion: string;
  simulated: boolean;
  inputs?: {
    bundleSha256?: string;
    artifacts?: Array<{ subjectIndex: number; sha256: string }>;
  };
  outcomes: {
    envelope: string;
    statement: string;
    signatures: Array<{
      index: number;
      keyid: string;
      keySha256?: string;
      outcome: string;
    }>;
    signerTrust: Array<{
      index: number;
      outcome: string;
    }>;
    subjects: Array<{
      index: number;
      outcome: string;
    }>;
    possession: Array<{
      index: number;
      outcome: string;
    }>;
    catalogue: string;
    time?: Array<{
      signatureIndex: number;
      outcome: string;
      distinctRoots?: number;
      quorum?: number;
      notAfter?: string;
      notAfterAnyRoot?: string;
    }>;
  };
}

export type CompareProfileId =
  | "go-tokens"
  | "rs-tokens"
  | "ts-tokens"
  | "tsx-tokens"
  | "py-tokens"
  | "text-plain";

export interface CompareProfileSpec {
  id: CompareProfileId;
  label: string;
  wasmProfile: string;
  contract: string;
  profileVersion: string;
  channels: string[];
  k: number;
  window: number;
  description: string;
  sampleRefName: string;
  sampleCandName: string;
  sampleRef: string;
  sampleCand: string;
}

export interface CompareRegion {
  status: string;
  referenceSpan: [number, number];
  candidateSpan: [number, number];
  distinctHashes?: number;
  seeds?: Array<[number, number]>;
}

export interface CompareModeResult {
  outcome: { code: string };
  containment?: number;
  jaccard?: number;
  matchedDistinctHashes?: number;
  referenceDistinctHashes?: number;
  candidateDistinctHashes?: number;
  regions?: CompareRegion[];
}

export interface CompareBodyJson {
  status: string;
  rejection?: { code: string; message?: string };
  comparison?: {
    modes: string[];
    profile?: string;
  };
  pairs?: Array<{
    reference: { id: string; recordSha256?: string };
    candidate: { id: string; recordSha256?: string };
    outcome: { code: string };
    modes?: Record<string, CompareModeResult>;
  }>;
}

export interface ShelfBackupPayload {
  backupVersion: "traceweave-shelf-backup-v1";
  exportedAt: string;
  keys: LocalSigningKey[];
  cards: ShelfCard[];
  trustedKeys: string[];
  compromiseLookbackDays: number;
}
