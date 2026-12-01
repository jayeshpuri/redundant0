import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import type { ShowcaseMethod } from "../types.ts";
import { rpcSession, sessionName, terminalScreen, tuiSession } from "./sessions.ts";

export const assertEqual: ShowcaseMethod = (input) => {
    assert.deepEqual(input.actual, input.expected, input.message as string | undefined);
    return { passed: true };
};

export const assertMatch: ShowcaseMethod = (input) => {
    if (input.actual === undefined || typeof input.pattern !== "string") {
        throw new Error("assert.match requires actual and a string pattern");
    }
    // Objects (e.g. automation records) are matched against their JSON, as in assert.outputContains.
    const actual = typeof input.actual === "string" ? input.actual : JSON.stringify(input.actual);
    assert.match(actual, new RegExp(input.pattern, typeof input.flags === "string" ? input.flags : undefined));
    return { passed: true };
};

export const assertOutputContains: ShowcaseMethod = (input) => {
    const expected = input.text;
    if (typeof expected !== "string") throw new Error("assert.outputContains requires a text value");
    const actual = typeof input.actual === "string" ? input.actual : JSON.stringify(input.actual);
    assert.ok(actual.includes(expected), `Expected output to contain ${JSON.stringify(expected)}\nActual: ${actual}`);
    return { passed: true };
};

export const assertNotContains: ShowcaseMethod = (input) => {
    const forbidden = input.text;
    if (typeof forbidden !== "string" || !forbidden) throw new Error("assert.notContains requires a text value");
    const actual = typeof input.actual === "string" ? input.actual : JSON.stringify(input.actual);
    assert.ok(
        !actual.includes(forbidden),
        `Expected output NOT to contain ${JSON.stringify(forbidden)}\nActual: ${actual.slice(0, 2000)}`,
    );
    return { passed: true };
};

export const assertFileNotContains: ShowcaseMethod = (input) => {
    const path = input.path;
    const forbidden = input.text;
    if (typeof path !== "string" || typeof forbidden !== "string") {
        throw new Error("assert.fileNotContains requires path and text values");
    }
    const actual = readFileSync(path, "utf8");
    assert.ok(!actual.includes(forbidden), `Expected ${path} NOT to contain ${JSON.stringify(forbidden)}`);
    return { passed: true };
};

export const assertToolCalled: ShowcaseMethod = (input, context) => {
    const session = rpcSession(context, sessionName(input));
    const tool = input.tool;
    if (typeof tool !== "string" || !tool) throw new Error("assert.toolCalled requires a tool name");
    const calls = session.events.filter((event) => event.type === "tool_execution_start");
    assert.ok(
        calls.some((event) => "toolName" in event && event.toolName === tool),
        `Expected ${tool} to be called; saw ${calls.map((event) => ("toolName" in event ? String(event.toolName) : "unknown")).join(", ") || "no tools"}`,
    );
    return { passed: true, tool };
};

export const assertScreenContains: ShowcaseMethod = (input, context) => {
    const session = tuiSession(context, sessionName(input));
    const text = input.text;
    if (typeof text !== "string" || !text) throw new Error("assert.screenContains requires text");
    const screen = terminalScreen(session);
    assert.ok(screen.includes(text), `Expected terminal screen to contain ${JSON.stringify(text)}\n\n${screen}`);
    return { passed: true };
};
