import type { AutocompleteProvider } from "@earendil-works/pi-tui";

const ARGUMENT_COMMANDS = new Set([
    "automations",
    "decision-hook",
    "networks",
    "policy",
    "sandbox-allow",
    "tor",
    "wallets",
    "zkapi",
]);

export function isSafesignArgument(lines: string[], line: number, col: number): boolean {
    const name = /^\s*\/([^/\s]+) /.exec((lines[line] ?? "").slice(0, col))?.[1];
    return name !== undefined && ARGUMENT_COMMANDS.has(name);
}

export function isBareSafesignCommand(text: string): boolean {
    const name = /^[ \t]*\/([^/\s]+)$/.exec(text)?.[1];
    return name !== undefined && ARGUMENT_COMMANDS.has(name);
}

/** Pi normally sends an explicit Tab in command arguments to file completion only. */
export function completeSafesignArgumentsOnTab(current: AutocompleteProvider): AutocompleteProvider {
    return {
        triggerCharacters: current.triggerCharacters,
        async getSuggestions(lines, line, col, options) {
            if (options.force && isSafesignArgument(lines, line, col)) {
                const suggestions = await current.getSuggestions(lines, line, col, { ...options, force: false });
                if (options.signal.aborted || suggestions?.items.length) return suggestions;
            }
            return current.getSuggestions(lines, line, col, options);
        },
        applyCompletion: (lines, line, col, item, prefix) => current.applyCompletion(lines, line, col, item, prefix),
        shouldTriggerFileCompletion: (lines, line, col) =>
            isSafesignArgument(lines, line, col) || (current.shouldTriggerFileCompletion?.(lines, line, col) ?? true),
    };
}

/** Pi replaces the entire argument prefix with the selected value. */
export function argumentChoices(
    prefix: string,
    choices: Readonly<Record<string, string>>,
    leading = "",
    suffix = "",
): Array<{ value: string; label: string; description: string }> | null {
    const typed = prefix.trimStart();
    if (/\s/.test(typed)) return null;
    const items = Object.entries(choices)
        .filter(([label]) => label.startsWith(typed) && (label !== typed || suffix))
        .map(([label, description]) => ({ value: `${leading}${label}${suffix}`, label, description }));
    return items.length ? items : null;
}
