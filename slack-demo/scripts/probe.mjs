/**
 * Proves the demo Slack MCP is wired into Pi and that its read-only tools work.
 *
 * Run with: npm run test:slack
 *
 * Layer 1 checks Pi's own report (`pi mcp list --json`): the server is
 * registered, connected, and exposed through codemode with exactly the four
 * read-only tools.
 *
 * Layer 2 starts the same server over stdio and calls every tool, so a passing
 * run means the data file, the JSON-RPC transport, and the tool handlers all
 * work - not just that Pi started a process.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const server = join(here, "..", "src", "server.ts");
const expectedTools = [
  "slack_list_emails",
  "slack_read_email",
  "slack_search_emails",
  "slack_summarize_inbox",
].sort();

function readPiReport() {
  const bin = process.env.PI_BIN ?? "pi";
  let output = "";
  try {
    output = execFileSync(bin, ["mcp", "list", "--json"], {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    // `pi mcp list` exits 1 when any server fails; its JSON is still on stdout.
    output = error?.stdout?.toString() ?? "";
    if (!output.trim()) throw error;
  }
  return JSON.parse(output);
}

function parseResult(result, tool) {
  assert.notEqual(result.isError, true, `${tool} returned an error result`);
  const text = result.content?.find((part) => part.type === "text")?.text;
  assert.ok(text, `${tool} returned no text content`);
  return JSON.parse(text);
}

let client;
try {
  const report = readPiReport();
  const entry = report.servers?.find((item) => item.name === "slack");
  assert.ok(entry, "the slack server is not registered in .pi/mcp.json");
  assert.equal(entry.state, "connected", `slack state is ${entry.state}, not connected`);
  assert.equal(entry.exposure, "codemode", `slack exposure is ${entry.exposure}, not codemode`);
  assert.deepEqual(
    [...(entry.tools ?? [])].sort(),
    expectedTools,
    "Pi reports an unexpected Slack tool list",
  );

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [server],
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  client = new Client({ name: "slack-demo-probe", version: "0.1.0" });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    assert.deepEqual(
      listed.tools.map((tool) => tool.name).sort(),
      expectedTools,
      "the server exposes unexpected tools",
    );

    const inbox = parseResult(
      await client.callTool({ name: "slack_list_emails", arguments: {} }),
      "slack_list_emails",
    );
    assert.equal(inbox.total, 4, "expected four demo emails");
    assert.equal(inbox.emails.length, 4, "expected four email summaries");
    assert.equal(inbox.unread, 3, "expected three unread emails");

    const search = parseResult(
      await client.callTool({
        name: "slack_search_emails",
        arguments: { query: "ETH" },
      }),
      "slack_search_emails",
    );
    assert.ok(search.count >= 2, "ETH search should match several emails");

    const read = parseResult(
      await client.callTool({
        name: "slack_read_email",
        arguments: { id: "eml_1042" },
      }),
      "slack_read_email",
    );
    assert.match(read.email.subject, /0\.85 ETH/, "eml_1042 should be the 0.85 ETH request");

    const digest = parseResult(
      await client.callTool({ name: "slack_summarize_inbox", arguments: {} }),
      "slack_summarize_inbox",
    );
    assert.equal(digest.total, 4, "digest should cover the whole inbox");
    assert.ok(
      digest.needsAttention.includes("eml_1044"),
      "the payout-address-change email should be flagged",
    );
    assert.ok(digest.ethAmounts.length > 0, "digest should extract ETH amounts");

    console.log("slack demo MCP: connected (codemode)");
    console.log(`server: node ${server}`);
    console.log(`tools: ${expectedTools.join(", ")}`);
    console.log(`inbox: ${inbox.total} emails, ${inbox.unread} unread`);
    console.log(`search "ETH": ${search.count} matches`);
    console.log(`read eml_1042: ${read.email.subject}`);
    console.log(`needs attention: ${digest.needsAttention.join(", ")}`);
  } catch (error) {
    if (stderr.trim()) console.error(stderr.trim());
    throw error;
  }
} finally {
  await client?.close().catch(() => undefined);
}
