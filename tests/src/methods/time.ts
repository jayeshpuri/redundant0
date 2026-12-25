import type { ShowcaseMethod } from "../types.ts";
import { optionalNumber } from "./sessions.ts";

export const timeWait: ShowcaseMethod = async (input, context) => {
    const milliseconds = optionalNumber(input, "milliseconds", 100);
    if (milliseconds > 60_000)
        throw new Error("time.wait is capped at 60000ms; use chain time controls for long durations");
    await new Promise<void>((resolve, reject) => {
        const done = () => {
            context.signal.removeEventListener("abort", abort);
            resolve();
        };
        const timer = setTimeout(done, milliseconds);
        const abort = () => {
            clearTimeout(timer);
            reject(context.signal.reason);
        };
        if (context.signal.aborted) abort();
        else context.signal.addEventListener("abort", abort, { once: true });
    });
    return { waitedMs: milliseconds };
};
