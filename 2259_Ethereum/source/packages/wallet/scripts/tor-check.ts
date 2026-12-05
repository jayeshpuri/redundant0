import { loadConfig } from "../src/shielded/config.ts";
import { checkTransport } from "../src/shielded/tor.ts";

const offline = process.argv.includes("--offline");
const cfg = loadConfig();
const status = await checkTransport(cfg, { probeExit: !offline });
console.log(JSON.stringify(status, null, 2));
process.exit(status.ready ? 0 : 1);
