import { DEFAULT_POLICY, type Policy } from "../shielded/policy.ts";
import { CliError, EXIT, option } from "./io.ts";

export const POLICY_SET_USAGE =
    "policy set [--token SYM] [--per-tx N] [--daily N] [--auto N] [--fee-allowance N] [--max-fee-bps N] [--sends-per-hour N]";

const DECIMAL = /^\d+(?:\.\d+)?$/;
const WHOLE = /^\d+$/;

/**
 * Parses `policy set` flags and returns the changed policy, without saving it.
 * Every value is checked before anything is applied, so a bad flag changes nothing.
 */
export function applyPolicySet(current: Policy, args: string[]): { policy: Policy; token?: string } {
    const token = option(args, "--token")?.toUpperCase();
    if (token !== undefined && !/^[A-Z0-9]{1,16}$/.test(token))
        throw new CliError(EXIT.usage, "--token must be a token symbol.");
    const perTx = option(args, "--per-tx");
    const daily = option(args, "--daily");
    const auto = option(args, "--auto");
    const feeAllowance = option(args, "--fee-allowance");
    for (const [value, label] of [
        [perTx, "per-tx"],
        [daily, "daily"],
        [auto, "auto"],
        [feeAllowance, "fee-allowance"],
    ] as const) {
        if (value !== undefined && !DECIMAL.test(value))
            throw new CliError(EXIT.usage, `${label} must be a plain positive decimal.`);
    }
    const feeBps = option(args, "--max-fee-bps");
    if (feeBps !== undefined && !(WHOLE.test(feeBps) && Number(feeBps) <= 10_000)) {
        throw new CliError(EXIT.usage, "max-fee-bps must be a whole number from 0 to 10000 (100 = 1%).");
    }
    const perHour = option(args, "--sends-per-hour");
    if (perHour !== undefined && !(WHOLE.test(perHour) && Number(perHour) >= 1 && Number(perHour) <= 10_000)) {
        throw new CliError(EXIT.usage, "sends-per-hour must be a whole number from 1 to 10000.");
    }
    const tokenChange = perTx !== undefined || daily !== undefined || auto !== undefined || feeAllowance !== undefined;
    if (tokenChange && !token)
        throw new CliError(
            EXIT.usage,
            `--per-tx, --daily, --auto and --fee-allowance need --token. ${POLICY_SET_USAGE}`,
        );
    if (!tokenChange && feeBps === undefined && perHour === undefined) throw new CliError(EXIT.usage, POLICY_SET_USAGE);

    const policy: Policy = structuredClone(current);
    if (token) {
        if (perTx !== undefined) policy.perTxMax[token] = perTx;
        if (daily !== undefined) policy.dailyMax[token] = daily;
        if (auto !== undefined) policy.autoApproveMax[token] = auto;
        if (feeAllowance !== undefined)
            policy.maxFeeFloor = { ...(policy.maxFeeFloor ?? DEFAULT_POLICY.maxFeeFloor), [token]: feeAllowance };
    }
    if (feeBps !== undefined) policy.maxFeeBps = Number(feeBps);
    if (perHour !== undefined) policy.maxSendsPerHour = Number(perHour);
    return { policy, token };
}

/** The fields `policy set` can change, for a before/after view. */
export function policySetSummary(p: Policy, token?: string) {
    return {
        ...(token
            ? {
                  token,
                  perTx: p.perTxMax[token] ?? "unset",
                  daily: p.dailyMax[token] ?? "unset",
                  auto: p.autoApproveMax[token] ?? "0",
                  feeAllowance: p.maxFeeFloor?.[token] ?? DEFAULT_POLICY.maxFeeFloor?.[token] ?? "0",
              }
            : {}),
        maxFeeBps: p.maxFeeBps,
        maxSendsPerHour: p.maxSendsPerHour,
    };
}
