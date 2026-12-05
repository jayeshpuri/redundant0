import { loadServices } from "./configure.ts";
import { applyHosts, nameResolves, removeHosts, renderHosts } from "./hosts.ts";

async function main(): Promise<void> {
    const args = new Set(process.argv.slice(2));

    if (args.has("--check")) {
        const { fixtures } = loadServices();
        let missing = 0;
        for (const fixture of Object.values(fixtures)) {
            const ok = await nameResolves(fixture.name);
            if (!ok) missing += 1;
            console.log(`${ok ? "ok  " : "MISS"} ${fixture.name} -> ${ok ? "127.0.0.1" : "unresolved"}`);
        }
        if (missing > 0) {
            console.log(`\n${missing} name(s) missing. Add them once: npm run showcase:hosts -- --apply`);
            process.exitCode = 1;
        }
        return;
    }

    if (args.has("--apply")) {
        const result = applyHosts();
        console.log(`Added ${result.names.length} fixture names to ${result.file}`);
        for (const name of result.names) console.log(`  ${name} -> 127.0.0.1`);
        return;
    }

    if (args.has("--remove")) {
        const result = removeHosts();
        console.log(`Removed the safesign fixtures block from ${result.file}`);
        return;
    }

    process.stdout.write(renderHosts());
}

await main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});
