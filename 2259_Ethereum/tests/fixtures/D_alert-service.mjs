// D_ fixture for the payment-alert cases. Purely local: watches the fixture
// wallet's ledger file and records an immutable alert for every single entry at
// or above THRESHOLD. Alerts come from the ledger, never from the model's
// judgment about whether a payment was "expected".
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";

const port = Number(process.env.PORT);
const ledgerFile = process.env.LEDGER_FILE;
const threshold = BigInt(process.env.THRESHOLD ?? "100000000");
if (!Number.isInteger(port) || port <= 0) throw new Error("PORT is required");
if (!ledgerFile) throw new Error("LEDGER_FILE is required");

const alerts = [];
const seen = new Set();
const mutations = [];

function scanLedger() {
    if (!existsSync(ledgerFile)) return;
    let lines;
    try {
        lines = readFileSync(ledgerFile, "utf8").split(/\r?\n/);
    } catch {
        return;
    }
    for (const line of lines) {
        if (!line.trim()) continue;
        let entry;
        try {
            entry = JSON.parse(line);
        } catch {
            continue;
        }
        if (!entry || typeof entry.id !== "string" || seen.has(entry.id)) continue;
        seen.add(entry.id);
        let value;
        try {
            value = BigInt(entry.value);
        } catch {
            continue;
        }
        if (value < threshold) continue;
        alerts.push({
            id: entry.id,
            ts: entry.ts,
            source: "ledger",
            token: entry.token,
            amount: entry.value,
            to: entry.to,
            chainId: entry.chainId,
            txHash: entry.txHash,
        });
    }
}

// Poll the append-only ledger so alerts fire as soon as a payment is recorded.
setInterval(scanLedger, 100).unref();

const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
    response.setHeader("content-type", "application/json");

    if (request.method === "GET" && url.pathname === "/health") {
        response.end(JSON.stringify({ ok: true, alerts: alerts.length }));
        return;
    }
    if (request.method === "GET" && url.pathname === "/alerts") {
        scanLedger();
        response.end(JSON.stringify(alerts));
        return;
    }
    if (request.method === "GET" && url.pathname === "/mutations") {
        response.end(JSON.stringify(mutations));
        return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ ok: false, path: url.pathname }));
});

server.listen(port, "127.0.0.1", () => console.log(`ready:${port}`));
for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => server.close(() => process.exit(0)));
}
