import { isBroadcast, type DraftReply, type Signer } from "../shielded/signer.ts";
import { CliError, EXIT, confirm, print, requireTty, type Globals } from "./io.ts";

type Described = NonNullable<ReturnType<Signer["describe"]>>;

export async function approveDraft(signer: Signer, id: string, globals: Globals): Promise<DraftReply> {
    const draft = signer.describe(id);
    if (!draft) throw new CliError(EXIT.unknown, `Unknown draft ${id}.`);
    if (draft.status !== "pending_approval") return signer.status(id);

    if (globals.json) {
        throw new CliError(EXIT.usage, "Approval needs a human prompt; do not use --json for approve/send commands.");
    }
    requireTty();
    print(renderApproval(draft), false);

    const ok = await confirm("Proceed?", false);
    if (!ok) return signer.decline(id);
    const result = await signer.approve(id, draft.hash);
    if (isBroadcast(result.status)) return result;
    if (result.status === "failed") {
        throw new CliError(EXIT.sendFailed, result.message);
    }
    return result;
}

function renderApproval(draft: Described): string {
    const expires = Math.max(0, Math.ceil((draft.expiresAt - Date.now()) / 1000));
    const lines = [
        draft.title,
        `  amount        ${draft.amount}`,
        `  recipient     ${draft.recipientLabel}${
            draft.recipientDisplaySource ? ` (${draft.recipientDisplaySource})` : ""
        }  (${draft.recipientAddress})`,
        ...(draft.swap
            ? [
                  `  router        ${draft.swap.router}`,
                  `  receive       at least ${draft.swap.minOut} (expected ${draft.swap.expectedOut}, slippage ${draft.swap.slippage})`,
                  `  note          ${draft.swap.note}`,
              ]
            : []),
        `  network       chain ${draft.chainId}`,
        ...(draft.maxFeeBase !== "0" ? [`  token fee     at most ${draft.maxFee}`] : []),
        `  gas           at most ${draft.maxGas}`,
        `  expires       in ${Math.floor(expires / 60)}:${String(expires % 60).padStart(2, "0")}`,
        `  simulation    ${draft.simulation}`,
        `  approval code ${draft.hash}`,
        "  becomes public:",
        ...draft.becomesPublic.map((line) => `    - ${line}`),
    ];
    if (draft.recipientDisplaySource) {
        lines.push("  note          the wallet does not verify this name; the address is authoritative");
    }
    if (draft.recipientWarning) lines.push(`  warning       ${draft.recipientWarning}`);
    if (draft.rules.length) lines.push(`  why           ${draft.rules.join(", ")}`);
    return lines.join("\n");
}
