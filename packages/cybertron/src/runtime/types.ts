import type { ISandboxManager, SandboxRuntimeConfig } from "@carderne/sandbox-runtime";

import type { SandboxConfig } from "../config.ts";
import type { TorBridge } from "./tor.ts";

export interface RuntimeHandle {
    manager: ISandboxManager;
    warnings: string[];
    torBridge?: TorBridge;
}

export interface SandboxBashOptions {
    runtime: RuntimeHandle;
    config: SandboxConfig;
    shellPath: string;
    cwd: string;
    onWarning?: (message: string) => void;
}

export interface BashOperationsLike {
    exec: (
        command: string,
        cwd: string,
        options: {
            onData: (data: Buffer) => void;
            signal?: AbortSignal;
            timeout?: number;
            env?: NodeJS.ProcessEnv;
        },
    ) => Promise<{ exitCode: number | null }>;
}

export interface DependencyStatus {
    supported: boolean;
    errors: string[];
    warnings: string[];
    /** Fixed, platform-specific command that can install the missing pieces. */
    installCommand?: string;
    /** Extra guidance shown in the prompt and in error notifications. */
    hint?: string;
}

export type { SandboxRuntimeConfig };
