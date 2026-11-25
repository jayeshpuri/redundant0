import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));

export const MODEL_NAME = "gliner-pii-base-v1.0";
export const DEFAULT_MODEL_DIR = resolve(HERE, "..", "..", "models", MODEL_NAME);
export const MODEL_DIR = process.env.PI_PII_MODEL_DIR ?? DEFAULT_MODEL_DIR;

export const MODEL_FILES = {
  model: "onnx/model.onnx",
  tokenizer: "tokenizer.json",
  tokenizerConfig: "tokenizer_config.json",
  glinerConfig: "gliner_config.json",
} as const;

export const MAX_WIDTH = 12;
export const DIRECT_MAX_CHARS = 1800;
export const CHUNK_CHARS = 1200;
export const CHUNK_OVERLAP_CHARS = 200;
export const SCORE_THRESHOLD = Number(process.env.PI_PII_SCORE_THRESHOLD ?? "0.30");

/**
 * The Python pipeline queries GLiNER with these natural-language labels.
 * Keeping the same groups preserves its zero-shot behavior.
 */
export const GLINER_LABEL_GROUPS: Record<string, Record<string, string>> = {
  identity: {
    person: "PERSON",
    name: "PERSON",
    organization: "ORGANIZATION",
    location: "LOCATION",
    "location city": "LOCATION",
  },
  medical: {
    "medical condition": "MEDICAL_INFORMATION",
    "medical treatment": "MEDICAL_INFORMATION",
    "medical information": "MEDICAL_INFORMATION",
    medication: "MEDICAL_INFORMATION",
    "medical facility": "ORGANIZATION",
  },
  finance: {
    "financial information": "FINANCIAL_INFORMATION",
    "bank account": "FINANCIAL_INFORMATION",
    loan: "FINANCIAL_INFORMATION",
    debt: "FINANCIAL_INFORMATION",
    "credit score": "FINANCIAL_INFORMATION",
    "monetary amount": "FINANCIAL_AMOUNT",
  },
  context: {
    relationship: "RELATIONSHIP",
    "social relationship": "RELATIONSHIP",
    "family member": "FAMILY_INFORMATION",
    "personal circumstance": "PERSONAL_CIRCUMSTANCE",
    "marital status": "PERSONAL_CIRCUMSTANCE",
    "life event": "PERSONAL_CIRCUMSTANCE",
    "employment information": "EMPLOYMENT_INFORMATION",
    occupation: "EMPLOYMENT_INFORMATION",
  },
  crypto: {
    "cryptocurrency amount": "CRYPTO_AMOUNT",
    "cryptocurrency wallet address": "CRYPTO_WALLET_ADDRESS",
  },
};

export const LABEL_TO_CATEGORY: Record<string, string> = Object.fromEntries(
  Object.values(GLINER_LABEL_GROUPS).flatMap((group) => Object.entries(group)),
);

export const GROUP_THRESHOLDS: Record<string, number> = {
  identity: SCORE_THRESHOLD,
  medical: SCORE_THRESHOLD,
  finance: Number(process.env.PI_PII_FINANCE_THRESHOLD ?? "0.35"),
  context: SCORE_THRESHOLD,
  crypto: SCORE_THRESHOLD,
};

export const FINANCE_SPAN_CUE =
  /\b(?:account|loan|debt|credit|savings?|mutual\s+fund|investment|insurance|emi|mortgage|rent|salary|income|tax|balance|bank\s+account|fixed\s+deposit|provident\s+fund|demat|payment|paid|owe|owed)\b/i;
