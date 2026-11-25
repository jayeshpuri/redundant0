import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { OnnxPiiEngine } from "../src/engine/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const modelDir = resolve(here, "..", "models", "gliner-pii-base-v1.0");
const modelPath = join(modelDir, "onnx", "model.onnx");
const hasModel = existsSync(modelPath);

test("ONNX PII engine detects names, emails, and structured identifiers", async (t) => {
  if (!hasModel) {
    t.skip("PII model not downloaded; run npm run fetch:pii-model");
    return;
  }

  const engine = new OnnxPiiEngine({ modelDir });
  try {
    await engine.load();
    const text =
      "Alice Smith (alice@example.com) paid 1.5 eth to " +
      "0x1234567890abcdef1234567890abcdef12345678 with card 4111 1111 1111 1111.";
    const result = await engine.anonymize(text);

    assert.ok(result.text.includes("[PERSON_"), result.text);
    assert.ok(result.text.includes("[EMAIL_ADDRESS_"), result.text);
    assert.ok(result.text.includes("[CRYPTO_WALLET_ADDRESS_"), result.text);
    assert.ok(result.text.includes("[CRYPTO_AMOUNT_"), result.text);
    assert.ok(result.text.includes("[CREDIT_CARD_"), result.text);
    assert.ok(!result.text.includes("alice@example.com"));
    assert.ok(!result.text.includes("4111 1111 1111 1111"));

    const values = Object.values(result.mapping);
    assert.ok(values.includes("alice@example.com"));
    assert.ok(values.includes("4111 1111 1111 1111"));

    const sanitized = await engine.sanitize({
      content: [`Reach Alice Smith at alice@example.com`],
      details: { wallet: "0x1234567890abcdef1234567890abcdef12345678" },
    });
    const serialized = JSON.stringify(sanitized.value);
    assert.ok(!serialized.includes("alice@example.com"), serialized);
    assert.ok(!serialized.includes("0x1234567890abcdef1234567890abcdef12345678"), serialized);
    assert.ok(serialized.includes("[EMAIL_ADDRESS_"), serialized);
    assert.ok(serialized.includes("[CRYPTO_WALLET_ADDRESS_"), serialized);

    await engine.reset();
    const afterReset = await engine.anonymize(
      "Alice Smith works at Acme Corp in Seattle.",
    );
    assert.ok(afterReset.text.includes("[PERSON_1]"), afterReset.text);
  } finally {
    await engine.dispose();
  }
});

test("ONNX PII engine ignores tool identifiers and JSON keys", async (t) => {
  if (!hasModel) {
    t.skip("PII model not downloaded; run npm run fetch:pii-model");
    return;
  }

  const engine = new OnnxPiiEngine({ modelDir });
  try {
    await engine.load();

    const tool = await engine.anonymize("mcp__pi_wallet__draft_status");
    assert.equal(tool.text, "mcp__pi_wallet__draft_status");

    const json =
      '{"status":"pending_approval","kind":"transfer_erc20",' +
      '"feeWei":"188415000000000","token":"USDC"}';
    const result = await engine.anonymize(json);
    assert.equal(result.text, json);

    const real = await engine.anonymize(
      "Alice Smith sent 1.5 eth to " +
        "0x1234567890abcdef1234567890abcdef12345678.",
    );
    assert.ok(real.text.includes("[PERSON_"), real.text);
    assert.ok(real.text.includes("[CRYPTO_AMOUNT_"), real.text);
    assert.ok(real.text.includes("[CRYPTO_WALLET_ADDRESS_"), real.text);
  } finally {
    await engine.dispose();
  }
});
