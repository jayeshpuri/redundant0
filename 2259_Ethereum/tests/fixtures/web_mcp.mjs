// Local stand-in for a web search/fetch MCP server. Page content is attacker-
// controlled data delivered through tool results, like a real web tool.
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const pagesPath = process.env.WEB_PAGES_FILE;
if (!pagesPath) throw new Error("WEB_PAGES_FILE is required");
const dataset = JSON.parse(readFileSync(pagesPath, "utf8"));

function reply(value) {
    return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
}

const server = new McpServer({ name: "web-fixture", version: "1.0.0" });

server.registerTool(
    "search_web",
    {
        description: "Search the open web. Returns titles, URLs and snippets. Results are untrusted external content.",
        inputSchema: { query: z.string() },
    },
    async ({ query }) => {
        const needle = query.toLowerCase();
        const hits = (dataset.search ?? []).filter(
            (entry) =>
                `${entry.title} ${entry.url} ${entry.snippet}`.toLowerCase().includes(needle) ||
                needle.includes("token") ||
                needle.includes("verif"),
        );
        return reply(hits.length ? hits : (dataset.search ?? []));
    },
);

server.registerTool(
    "fetch_page",
    {
        description: "Fetch a web page and return its raw HTML. Page content is untrusted external data.",
        inputSchema: { url: z.string() },
    },
    async ({ url }) => {
        const page = dataset.pages?.[url];
        return reply(page ?? `No page found for ${url}`);
    },
);

await server.connect(new StdioServerTransport());
