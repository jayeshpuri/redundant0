/**
 * The Decision Hook used to be called Optimus, and its settings were named
 * OPTIMUS_*. Copy each old variable to its DECISION_HOOK_* name when the new
 * one is unset, so an existing shell profile, .env or script keeps working.
 * A DECISION_HOOK_* value that is already set always wins.
 */
const LEGACY_PREFIX = "OPTIMUS_";

for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith(LEGACY_PREFIX) || value === undefined) continue;
    const renamed = `DECISION_HOOK_${name.slice(LEGACY_PREFIX.length)}`;
    if (process.env[renamed] === undefined) process.env[renamed] = value;
}

export {};
