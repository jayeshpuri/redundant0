#!/usr/bin/env node
/**
 * Download the GLiNER PII ONNX model and tokenizer into arcee/models/.
 *
 * The model is not committed to the repository. Run:
 *   npm run fetch:pii-model
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const TARGET = resolve(HERE, "..", "models", "gliner-pii-base-v1.0");
const BASE = "https://huggingface.co/knowledgator/gliner-pii-base-v1.0/resolve/main";

const FILES = [
  {
    url: "onnx/model_quint8.onnx",
    target: "onnx/model.onnx",
    sha256: "0514c8fd86d0513ce5351a3267f132b57d5bcd8f99a90d43cde1228092881d19",
  },
  {
    url: "tokenizer.json",
    target: "tokenizer.json",
    sha256: "ee028763434d18611c1c36356ea1d050e90a9fa94ede57fac48b39f85f818ad1",
  },
  {
    url: "tokenizer_config.json",
    target: "tokenizer_config.json",
    sha256: "3ec8a90d8758fbc56d50831990c3a3a65660f020c5b06534adf43b04091ffa9e",
  },
  {
    url: "gliner_config.json",
    target: "gliner_config.json",
    sha256: "e33d3da38e0d369fa7574668d3798ca6c7d2b23cba7d628507112eeb426aaccb",
  },
  {
    url: "added_tokens.json",
    target: "added_tokens.json",
    sha256: "c358eb74586ab438484d8acf4534f67283b33041bc5ffee6b20a4a075cdc3cd6",
  },
  {
    url: "special_tokens_map.json",
    target: "special_tokens_map.json",
    sha256: "b2f1b2f15f29a6b6d9d6ea4eca1675d2c231a71477f151d48f79cc83a625ba21",
  },
];

function digest(data) {
  return createHash("sha256").update(data).digest("hex");
}

async function main() {
  await mkdir(join(TARGET, "onnx"), { recursive: true });
  let downloaded = 0;

  for (const file of FILES) {
    const path = join(TARGET, file.target);
    if (existsSync(path)) {
      const existing = digest(await readFile(path));
      if (existing === file.sha256) {
        console.log(`ok      ${file.target}`);
        continue;
      }
      console.warn(`replace ${file.target} (checksum mismatch)`);
    }

    console.log(`fetch   ${file.url}`);
    const response = await fetch(`${BASE}/${file.url}`, { redirect: "follow" });
    if (!response.ok) {
      throw new Error(`${file.url}: HTTP ${response.status} ${response.statusText}`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    const actual = digest(buffer);
    if (actual !== file.sha256) {
      throw new Error(
        `${file.url}: checksum mismatch (expected ${file.sha256}, got ${actual})`,
      );
    }
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.tmp`;
    await writeFile(temp, buffer);
    await rename(temp, path);
    downloaded += 1;
  }

  console.log(`\nGLiNER PII model ready in ${TARGET} (${downloaded} downloaded).`);
}

main().catch((error) => {
  console.error(`\nfetch:pii-model failed: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
