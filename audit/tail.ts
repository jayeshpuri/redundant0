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

/**
 * Length of the longest prefix of `buf` that ends on a UTF-8 sequence
 * boundary. A chunk read while the writer is mid-append can end inside a
 * multi-byte character; decoding from there would corrupt it (replacement
 * characters), so the trailing partial sequence is carried to the next read
 * instead of being decoded.
 */
function utf8Boundary(buf: Buffer): number {
  let index = buf.length;
  for (let continuations = 0; index > 0 && continuations < 4; continuations += 1) {
    const byte = buf[index - 1]!;
    if ((byte & 0x80) === 0) return index; // ASCII: complete boundary here
    if ((byte & 0xc0) === 0xc0) {
      // Lead byte at index-1: complete sequences end after it; incomplete
      // ones are carried starting at the lead byte itself.
      const expected = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2;
      const end = index - 1 + expected;
      return end <= buf.length ? end : index - 1;
    }
    index -= 1; // continuation byte: keep walking back to its lead byte
  }
  return index; // no lead byte found: decode rather than carry corrupt data forever
}

export function createEgressTailer(file: string | undefined): EgressTailer {
  let offset = 0;
  let buffer = "";
  let carry = Buffer.alloc(0); // bytes of an incomplete trailing UTF-8 sequence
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
        carry = Buffer.alloc(0);
      }
      if (size === offset) return [];

      let chunk: Buffer;
      try {
        const fd = openSync(file, "r");
        try {
          const length = size - offset;
          chunk = Buffer.alloc(length);
          // The writer may append concurrently: consume exactly what was read.
          const read = readSync(fd, chunk, 0, length, offset);
          offset += read;
          chunk = chunk.subarray(0, read);
        } finally {
          closeSync(fd);
        }
      } catch {
        return [];
      }

      const combined = Buffer.concat([carry, chunk]);
      const boundary = utf8Boundary(combined);
      carry = combined.subarray(boundary);
      buffer += combined.subarray(0, boundary).toString("utf8");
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
