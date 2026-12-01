#!/usr/bin/env -S npx tsx
/**
 * Human door for the same shielded signer the MCP server uses.
 * The CLI never duplicates wallet logic: it calls Signer/Store/PolicyEngine.
 */
// First: whole-process Tor routing before any module can open a connection.
import "./tor-boot.ts";
import { runCommand } from "./cli/commands.ts";
import { CliError, EXIT, parseArgs, print } from "./cli/io.ts";
import { startShell } from "./cli/shell.ts";

const { globals, command, args } = parseArgs(process.argv.slice(2));

try {
    const code = command === "shell" ? await startShell(globals) : await runCommand(command, args, globals);
    process.exit(code);
} catch (error) {
    if (error instanceof CliError) {
        print({ error: { code: error.code, message: error.message } }, globals.json);
        process.exit(error.code);
    } else {
        print(
            {
                error: {
                    code: EXIT.error,
                    message: error instanceof Error ? error.message : String(error),
                },
            },
            globals.json,
        );
        if (globals.debug && error instanceof Error && error.stack) {
            process.stderr.write(`${error.stack}\n`);
        }
        process.exit(EXIT.error);
    }
}
