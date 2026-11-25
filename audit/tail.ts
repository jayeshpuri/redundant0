/**
 * Incremental reader for the wallet MCP process's JSONL egress log.
 *
 * The wallet server runs in its own process, so it appends events to a file and
 * the Pi host tails the new lines. Dedupe is by the monotonic `seq` field the
 * writer adds.
 */

import { closeSync, openSync, readSync, statSync } from "node:fs";

import type { EgressEvent } from "./types.ts";

export interface EgressTailer {
  /** Return events appended since the last call. Safe to call with no file. */
  readNew(): EgressEvent[];
}

export function createEgressTailer(file: string | undefined): EgressTailer {
  let offset = 0;
  let buffer = "";
  const seen = new Set<number>();

  return {
    readNew(): EgressEvent[] {
      if (!file) return [];

      let size: number;
      try {
        size = statSync(file).size;
      } catch {
        return [];
      }
      if (size < offset) {
        // The file was rotated or truncated; start over.
        offset = 0;
        buffer = "";
      }
      if (size === offset) return [];

      let chunk: Buffer;
      try {
        const fd = openSync(file, "r");
        try {
          const length = size - offset;
          chunk = Buffer.alloc(length);
          readSync(fd, chunk, 0, length, offset);
          offset = size;
        } finally {
          closeSync(fd);
        }
      } catch {
        return [];
      }

      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      const events: EgressEvent[] = [];
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line) as { seq?: unknown } & Record<string, unknown>;
          if (typeof row.seq === "number") {
            if (seen.has(row.seq)) continue;
            seen.add(row.seq);
            if (seen.size > 10_000) seen.clear();
          }
          events.push({
            ts: typeof row.ts === "string" ? row.ts : "",
            dest: typeof row.dest === "string" ? row.dest : "unknown",
            purpose: typeof row.purpose === "string" ? row.purpose : "unknown",
            bytes: typeof row.bytes === "number" ? row.bytes : undefined,
            status: typeof row.status === "string" ? row.status : undefined,
            detail: typeof row.detail === "string" ? row.detail : undefined,
          });
        } catch {
          // Malformed line: skip it; the writer is best-effort.
        }
      }
      return events;
    },
  };
}
