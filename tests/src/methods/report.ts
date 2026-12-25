import type { ShowcaseMethod } from "../types.ts";

export const reportNote: ShowcaseMethod = (input, context) => {
    if (typeof input.message !== "string" || !input.message.trim()) {
        throw new Error("report.note requires a non-empty message");
    }
    context.notes.push(input.message);
    return { recorded: true };
};
