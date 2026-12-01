#!/usr/bin/env node
import { isKnownChain } from "../../src/mcp/catalogs.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import { loadNetworks } from "../../src/mcp/networks.ts";
import { initPolicy, PolicyError } from "../../src/mcp/policy.ts";

const force = process.argv.includes("--force");
const config = loadConfig();

try {
    const loaded = initPolicy(config, { force });
    const excluded = loadNetworks(config).networks.filter((network) => !isKnownChain(network.chainId));
    console.log(`Signed policy written to ${loaded.path}`);
    console.log(`Policy hash: ${loaded.hash}`);
    console.log(`Policy key:  ${config.policyKeyFile}`);
    console.log(`Allowed chains: ${loaded.policy.chains.join(", ")}`);
    if (excluded.length > 0) {
        console.log(
            `Excluded unknown chains from the default policy: ${excluded
                .map((network) => `${network.name} (${network.chainId})`)
                .join(", ")}`,
        );
    }
    console.log("");
    console.log("Use /policy edit in Pi, or edit the file and run /policy sign.");
    console.log(
        "The model cannot edit this file. Its only write is agent.mode (guard/beast), and that needs your approval.",
    );
} catch (error) {
    if (error instanceof PolicyError) {
        console.error(`${error.code}: ${error.message}`);
    } else {
        console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 1;
}
