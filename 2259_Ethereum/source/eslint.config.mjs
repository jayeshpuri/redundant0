// ESLint flat config for the first-party plugin code.
//
// Scope: index.ts, policy-*.ts, pi-tor.ts, packages/** and tests/** (TypeScript
// extensions, test scripts and fixtures). zkapi/ is an upstream git submodule
// checkout and is never linted or modified; forge/Solidity, Python and the
// generated demo state are out of scope too.
//
// Formatting is owned by Prettier (.prettierrc.json), so eslint-config-prettier
// comes last and switches off every stylistic rule that would fight it.
import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
    {
        ignores: [
            "node_modules/**",
            "zkapi/**",
            "source/**",
            "packages/wallet/contracts/**",
            "packages/wallet/tests/results/**",
            ".pi/**",
            ".demo*/**",
            "**/dist/**",
            "**/target/**",
            "**/*.d.ts",
        ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        files: ["**/*.{js,mjs,cjs,ts,mts,cts}"],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: "module",
            globals: {
                ...globals.node,
            },
        },
        rules: {
            // Production code stays typed: use the Pi/pi-tui types
            // (ExtensionContext, TUI, Theme, KeybindingsManager) instead of any.
            "@typescript-eslint/no-explicit-any": "error",
            "@typescript-eslint/no-unused-vars": [
                "error",
                {
                    argsIgnorePattern: "^_",
                    varsIgnorePattern: "^_",
                    caughtErrors: "none",
                },
            ],
            // Deliberate empty catches guard best-effort cleanup paths.
            "no-empty": ["error", { allowEmptyCatch: true }],
            // CLI tools and tests print to the terminal on purpose.
            "no-console": "off",
            // This tree strips ANSI/terminal control sequences (password prompts,
            // TUI rendering, signer logs), so those character classes are the
            // point of the regex, not a typo.
            "no-control-regex": "off",
        },
    },
    {
        // Test harnesses and fixture servers are deliberately loose: fakes stand
        // in for Pi, MCP and browser hosts, so any/unused scaffolding is the point
        // rather than a defect. preview.ts is the contact book's dev harness.
        files: [
            "tests/**/*.{js,mjs,cjs,ts}",
            "**/tests/**/*.{js,mjs,cjs,ts}",
            "packages/contactbook/scripts/preview.ts",
        ],
        languageOptions: {
            globals: {
                ...globals.browser,
                ...globals.node,
            },
        },
        rules: {
            "@typescript-eslint/no-explicit-any": "off",
            "@typescript-eslint/no-unused-vars": "off",
        },
    },
    {
        // Preload hooks such as no-network.cjs must patch globals before the
        // ESM entry point loads, which only works as CommonJS with require().
        files: ["**/*.cjs"],
        rules: {
            "@typescript-eslint/no-require-imports": "off",
        },
    },
    prettier,
);
