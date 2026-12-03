/**
 * Action execution.
 *
 * Pi extensions do not have a host-level "execute an arbitrary tool" API
 * outside a live tool call, so the two actions that can reach tools (`code`
 * and `payment`) hand a *self-contained* message to the agent via
 * `pi.sendUserMessage()`. The agent then uses its normal tool pipeline — the
 * same one Decision Hook screens and the wallet approval bridge gates. `shell`
 * runs in-process through `pi.exec` and needs no agent turn.
 *
 * Nothing here can approve a payment. The authorization is a human-signed
 * scope; the wallet's signed policy remains the final gate on any transfer.
 */

import type { Action, Automation, Outcome, PaymentAuthorization } from "./types.ts";

export interface ExecutionResult {
    outcome: Outcome;
    output: string;
}

export interface ExecutorDeps {
    sendUserMessage(content: string, options?: { deliverAs?: "steer" | "followUp" }): void;
    exec(
        command: string,
        args: string[],
        options?: { timeout?: number },
    ): Promise<{
        code: number;
        stdout: string;
        stderr: string;
    }>;
    /** Return a human-readable reason when a payment authorization is not usable. */
    validateAuthorization?(auth: PaymentAuthorization): string | undefined;
    now?: () => number;
}

function preview(text: string, max = 240): string {
    const clean = text.replace(/\s+/g, " ").trim();
    return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/**
 * Continuity for recurring tasks: each run sees its number, the previous
 * outcome and the JSON state persisted by earlier runs. The agent can write
 * the next run's state with `automation_update`.
 */
export function runContext(record: Automation): string {
    const parts = [`run ${record.runCount + 1}`];
    if (record.lastOutcome) parts.push(`previous outcome: ${record.lastOutcome}`);
    if (record.lastOutput) parts.push(`previous output: ${preview(record.lastOutput, 200)}`);
    const keys = Object.keys(record.state ?? {});
    if (keys.length) {
        parts.push(`state: ${JSON.stringify(record.state).slice(0, 1_000)}`);
    }
    return parts.join(" · ");
}

/** Instructions the agent receives when a pre-authorized payment fires. */
export function paymentInstruction(
    record: Pick<Automation, "name" | "trigger" | "action" | "authorization">,
    action: Extract<Action, { type: "payment" }>,
): string {
    const auth = record.authorization;
    const isCondition = record.trigger.type === "condition";
    const lines = [
        `Automation "${record.name}" fired. A payment was pre-authorized by the user and is now due.`,
        `Trigger: ${record.trigger.type}${record.trigger.type === "condition" ? ` — condition: ${record.trigger.statement}` : ""}.`,
        `Signed authorization: ${auth?.id ?? action.authorizationId ?? "(none)"}`,
        isCondition && auth ? `Condition the user approved: ${auth.condition}` : "",
        auth
            ? `Scope: up to ${auth.amount} ${auth.token}${action.chainId ? ` on chain ${action.chainId}` : ""} to ${auth.to}.`
            : "",
        auth
            ? `Authorization expires: ${auth.expiresAt}. Remaining uses: ${Math.max(0, auth.maxUses - auth.uses)}.`
            : "",
        "",
        "Call tools.mcp__pi_wallet__prepare_payment exactly once with these fields, unchanged:",
    ].filter(Boolean);
    lines.push(
        "```json",
        JSON.stringify(
            {
                to: action.to,
                amount: action.amount,
                ...(action.token ? { token: action.token } : {}),
                ...(action.chainId !== undefined ? { chainId: action.chainId } : {}),
                ...(action.memo ? { memo: action.memo } : {}),
                waitForFinal: true,
            },
            null,
            2,
        ),
        "```",
        "Do not change the recipient, amount, token or chain. Report the terminal draft status and tx hash.",
        "Do NOT call automation_fulfill now: it only applies to condition triggers. " +
            (isCondition
                ? "The condition has already been fulfilled to produce this message."
                : "This automation fired on a schedule/event, so there is no condition for you to fulfil.") +
            " Do not re-verify the clock or re-check the schedule — the scheduler did that already.",
        "The signed wallet policy is the final gate; if it denies the transfer, report the denial instead of retrying.",
    );
    return lines.join("\n");
}

/** Instructions the agent receives when a Code Mode automation fires. */
export function codeInstruction(name: string, code: string, context?: string): string {
    return [
        `Automation "${name}" fired${context ? ` (${context})` : ""}. ` +
            "Execute this Code Mode script once with the codemode tool, then report its output.",
        "```js",
        code,
        "```",
        "Run it as written; do not widen its tool calls or authorise anything it does not ask for.",
    ].join("\n");
}

export async function executeAutomation(record: Automation, deps: ExecutorDeps): Promise<ExecutionResult> {
    const now = deps.now?.() ?? Date.now();
    if (record.expires && Date.parse(record.expires) <= now) {
        return { outcome: "expired", output: `expired at ${record.expires}` };
    }

    switch (record.action.type) {
        case "prompt": {
            const header = `Automation "${record.name}" fired (${runContext(record)}):\n\n`;
            deps.sendUserMessage(header + record.action.prompt, {
                ...(record.action.deliverAs ? { deliverAs: record.action.deliverAs } : {}),
            });
            return { outcome: "fired", output: `prompt queued: ${preview(record.action.prompt)}` };
        }
        case "code": {
            deps.sendUserMessage(codeInstruction(record.name, record.action.code, runContext(record)), {
                deliverAs: "followUp",
            });
            return { outcome: "fired", output: `code handed to agent: ${preview(record.action.code, 160)}` };
        }
        case "shell": {
            try {
                const result = await deps.exec(record.action.command, record.action.args ?? [], { timeout: 120_000 });
                const output = preview([result.stdout, result.stderr].filter(Boolean).join("\n"), 1_000);
                return result.code === 0
                    ? { outcome: "fired", output: output || `exit ${result.code}` }
                    : { outcome: "failed", output: `exit ${result.code}: ${output}` };
            } catch (error) {
                return { outcome: "failed", output: preview(String(error), 1_000) };
            }
        }
        case "payment": {
            const auth = record.authorization;
            if (!auth) {
                return { outcome: "failed", output: "payment authorization missing" };
            }
            const invalid =
                deps.validateAuthorization?.(auth) ??
                (Date.parse(auth.expiresAt) <= now ? `authorization expired at ${auth.expiresAt}` : undefined);
            if (invalid) return { outcome: "failed", output: `payment authorization rejected: ${invalid}` };
            deps.sendUserMessage(paymentInstruction(record, record.action), { deliverAs: "followUp" });
            return {
                outcome: "fired",
                output: `payment queued: ${auth.amount} ${auth.token} to ${auth.to} (${auth.id})`,
            };
        }
    }
}
