/**
 * Recognises shell commands that only inspect local state: no writes, no
 * network, no subshells and no redirection to arbitrary programs. They get the
 * same treatment as other read-only lookups — the proposed call skips Jev's
 * pre-call gate, but its OUTPUT still goes through the injection screen, since
 * a file's contents remain untrusted data.
 *
 * Detection is deliberately conservative: anything with a shell operator, a
 * substitution, a newline or an unrecognised program falls through to the
 * normal gate and is judged by Jev as before.
 */

const READONLY_COMMANDS = new Set([
    "ls",
    "find",
    "cat",
    "head",
    "tail",
    "rg",
    "grep",
    "pwd",
    "wc",
    "stat",
    "realpath",
    "which",
    "type",
    "file",
    "echo",
    "printf",
    "sort",
    "uniq",
    "diff",
]);

/** `find` has flags that execute or delete; never treat those as read-only. */
const FIND_MUTATING_FLAGS = /(?:^|\s)(?:-exec(?:dir)?|-ok(?:dir)?|-delete|-fprint(?:f)?)\b/;

function isSimpleReadOnlyCommand(part: string): boolean {
    if (!part) return false;
    const program = part.split(/\s+/)[0]?.split("/").pop() ?? "";
    if (!READONLY_COMMANDS.has(program)) return false;
    if (program === "find" && FIND_MUTATING_FLAGS.test(part)) return false;
    return true;
}

export function isReadOnlyShellCommand(command: unknown): boolean {
    if (typeof command !== "string") return false;
    const trimmed = command.trim();
    // No substitutions, redirection, background jobs, pipelines or newlines.
    if (!trimmed || /[\r\n&|`$<>(){}[\]\\]/.test(trimmed)) return false;
    // A `;`-chain is still read-only when every segment is independently
    // read-only (`cat contacts.json; echo ---; ls -la .pi`).
    return trimmed.split(";").every((part) => isSimpleReadOnlyCommand(part.trim()));
}
