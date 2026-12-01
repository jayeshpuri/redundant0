/**
 * Per-session zkAPI spending budget, shared by zkapi_delegate and the zkAPI
 * chat provider.
 *
 * Each call reserves the most it can cost when it is allowed (pricing.ts: its
 * worst case from the model's prices, or the coarse per-call cap when the
 * price is unknown), so two calls in one batch cannot both fit into the last
 * cent. A delegation result carries no price, so its reservation stays spent
 * unless the daemon rejected it before sending; a provider turn reports its
 * real cost, which replaces the reservation (adjust).
 */

export interface BudgetSnapshot {
    limitUsd: number;
    spentUsd: number;
    remainingUsd: number;
    calls: number;
}

/** Cent-exact arithmetic: caps are micro-USD values, budgets are dollars. */
const toMicro = (usd: number) => Math.round(usd * 1_000_000);
const fromMicro = (micro: number) => micro / 1_000_000;

export class SessionBudget {
    private limitMicro: number;
    private spentMicro = 0;
    private calls = 0;
    private readonly charges = new Map<string, number>();

    constructor(limitUsd: number) {
        this.limitMicro = toMicro(limitUsd);
    }

    /** Would a call capped at `capUsd` fit? */
    fits(capUsd: number): boolean {
        return this.spentMicro + toMicro(capUsd) <= this.limitMicro;
    }

    /** Charge a call's cap under its tool-call ID. Returns false (and charges nothing) when it does not fit. */
    charge(callId: string, capUsd: number): boolean {
        if (this.charges.has(callId)) return true;
        const micro = toMicro(capUsd);
        if (this.spentMicro + micro > this.limitMicro) return false;
        this.spentMicro += micro;
        this.calls += 1;
        this.charges.set(callId, micro);
        return true;
    }

    /** Give back a call's charge (the daemon refused it before sending). */
    refund(callId: string): void {
        const micro = this.charges.get(callId);
        if (micro === undefined) return;
        this.charges.delete(callId);
        this.spentMicro -= micro;
        this.calls -= 1;
    }

    /** Replace a call's reservation with what it really cost, and forget the record. */
    adjust(callId: string, actualUsd: number): void {
        const micro = this.charges.get(callId);
        if (micro === undefined) return;
        this.charges.delete(callId);
        this.spentMicro += Math.max(0, toMicro(actualUsd)) - micro;
    }

    /** Forget the per-call record once the result is in; the spend stays. */
    settle(callId: string): void {
        this.charges.delete(callId);
    }

    setLimit(limitUsd: number): void {
        this.limitMicro = toMicro(limitUsd);
    }

    reset(limitUsd?: number): void {
        if (limitUsd !== undefined) this.limitMicro = toMicro(limitUsd);
        this.spentMicro = 0;
        this.calls = 0;
        this.charges.clear();
    }

    snapshot(): BudgetSnapshot {
        return {
            limitUsd: fromMicro(this.limitMicro),
            spentUsd: fromMicro(this.spentMicro),
            remainingUsd: fromMicro(Math.max(0, this.limitMicro - this.spentMicro)),
            calls: this.calls,
        };
    }
}

export function usd(value: number): string {
    const size = Math.abs(value);
    return `$${value.toFixed(value === 0 || size >= 0.01 ? 2 : size >= 0.0001 ? 4 : 6)}`;
}
