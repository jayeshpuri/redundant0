import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { setKeybindings, type AutocompleteProvider } from "@earendil-works/pi-tui";

import { isBareSafesignCommand, isSafesignArgument } from "./command-completions.ts";

/** Keep Pi's normal editing behavior, but let Tab move from a safesign command into its argument menu. */
export class SafesignCommandEditor extends CustomEditor {
    private tabKey: string | undefined;
    private inputRevision = 0;
    private nextArgumentsOnly = false;
    private readonly bindings: ConstructorParameters<typeof CustomEditor>[2];

    constructor(
        tui: ConstructorParameters<typeof CustomEditor>[0],
        theme: ConstructorParameters<typeof CustomEditor>[1],
        bindings: ConstructorParameters<typeof CustomEditor>[2],
    ) {
        super(tui, theme, bindings, { embedWorkingStatus: true });
        this.bindings = bindings;
        // A bundled Pi and an extension can load separate copies of pi-tui.
        setKeybindings(bindings);
    }

    override handleInput(data: string): void {
        this.inputRevision++;
        this.tabKey = undefined;
        this.nextArgumentsOnly = false;
        if (this.bindings.matches(data, "tui.input.tab")) {
            const lines = this.getLines();
            const { line, col } = this.getCursor();
            if (lines.length === 1 && col === lines[line]?.length) {
                const text = lines[line]!;
                if (/^\s*\/[^/\s]+$/.test(text) || isSafesignArgument(lines, line, col)) this.tabKey = data;
                if (isBareSafesignCommand(text)) {
                    // Pi's name menu normally inserts this space and closes. Start from
                    // the argument position instead, even if the name menu was closed.
                    this.insertTextAtCursor(" ");
                    this.nextArgumentsOnly = true;
                }
            }
        }
        super.handleInput(data);
    }

    override setAutocompleteProvider(provider: AutocompleteProvider): void {
        super.setAutocompleteProvider({
            triggerCharacters: provider.triggerCharacters,
            getSuggestions: (lines, line, col, options) => {
                if (options.force && this.nextArgumentsOnly) {
                    this.nextArgumentsOnly = false;
                    return provider.getSuggestions(lines, line, col, { ...options, force: false });
                }
                return provider.getSuggestions(lines, line, col, options);
            },
            shouldTriggerFileCompletion: (lines, line, col) =>
                provider.shouldTriggerFileCompletion?.(lines, line, col) ?? true,
            applyCompletion: (lines, line, col, item, prefix) => {
                const result = provider.applyCompletion(lines, line, col, item, prefix);
                const { lines: next, cursorLine, cursorCol } = result;
                const text = next[cursorLine];
                const key = this.tabKey;
                if (
                    key &&
                    next.length === 1 &&
                    text?.length === cursorCol &&
                    text.endsWith(" ") &&
                    isSafesignArgument(next, cursorLine, cursorCol)
                ) {
                    const revision = this.inputRevision;
                    this.tabKey = undefined;
                    // Wait for Pi to apply the completion and close the old menu.
                    queueMicrotask(() => {
                        const cursor = this.getCursor();
                        if (
                            this.inputRevision === revision &&
                            this.getText() === text &&
                            cursor.line === cursorLine &&
                            cursor.col === cursorCol
                        ) {
                            // A completed verb might take no more arguments. Don't pop a file
                            // picker unless the user explicitly presses Tab at that position.
                            this.nextArgumentsOnly = true;
                            super.handleInput(key);
                            this.tui.requestRender();
                        }
                    });
                }
                return result;
            },
        });
    }
}
