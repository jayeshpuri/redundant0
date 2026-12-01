/**
 * Entry #1 of the paid-APIs folder: the original local weather report.
 *
 * Moved verbatim from the original single-endpoint x402 server so the demo's
 * user-facing surface stays identical: same path, same 0.01 USDC default
 * price, same X402_PRICE env.
 */
export const weather = {
    name: "weather",
    path: "/weather",
    // Subdomain-style default port; the launcher moves it if the port is busy.
    port: 4021,
    description: "Local demo weather report",
    price: { env: "X402_PRICE", default: "10000" },
    mimeType: "application/json",
    async handler() {
        return { city: "Devnet", forecast: "sunny", temperatureC: 23 };
    },
};
