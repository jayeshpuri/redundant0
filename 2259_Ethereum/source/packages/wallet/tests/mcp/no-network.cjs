const fs = require("node:fs");

const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input && input.url ? input.url : String(input);
    if (url === "https://x402-fixture.example/report" && process.env.X402_FIXTURE_URL) {
        return realFetch(process.env.X402_FIXTURE_URL, init);
    }
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(url)) {
        return realFetch(input, init);
    }
    if (process.env.NO_NETWORK_MARKER) {
        fs.writeFileSync(process.env.NO_NETWORK_MARKER, url);
    }
    throw new Error(`outbound network blocked: ${url}`);
};
