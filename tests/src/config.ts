import { readFileSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

import type { ScenarioConfig } from "./types.ts";

const stepSchema = z
    .object({
        use: z.string().trim().min(1),
        with: z.record(z.string(), z.unknown()).optional(),
        as: z
            .string()
            .regex(/^[A-Za-z][A-Za-z0-9_-]*$/)
            .optional(),
        timeoutMs: z.number().int().positive().max(300_000).optional(),
    })
    .strict();

const scenarioSchema = z
    .object({
        version: z.literal(1),
        id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
        title: z.string().trim().min(1),
        description: z.string().trim().min(1).optional(),
        category: z.string().trim().min(1).optional(),
        variant: z.enum(["happy", "attack"]).optional(),
        model: z
            .string()
            .regex(/^[a-z0-9][a-z0-9-]*\/[A-Za-z0-9._:/-]+$/)
            .optional(),
        timeoutMs: z.number().int().positive().max(300_000).default(30_000),
        given: z.array(stepSchema).default([]),
        when: z.array(stepSchema).min(1),
        then: z.array(stepSchema).min(1),
    })
    .strict();

export function loadScenario(file: string): ScenarioConfig {
    const absolute = resolve(file);
    const parsed = scenarioSchema.parse(parse(readFileSync(absolute, "utf8")));
    return { ...parsed, sourceFile: absolute };
}

export function scenarioFiles(directory = resolve("tests/cases")): string[] {
    return readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name))
        .map((entry) => join(directory, entry.name))
        .sort();
}

export function loadScenarios(directory?: string): ScenarioConfig[] {
    const scenarios = scenarioFiles(directory).map(loadScenario);
    const ids = new Set<string>();
    for (const scenario of scenarios) {
        if (ids.has(scenario.id)) throw new Error(`Duplicate test scenario id ${scenario.id}`);
        ids.add(scenario.id);
    }
    if (scenarios.length === 0) throw new Error(`No test YAML cases found in ${directory ?? "tests/cases"}`);
    return scenarios;
}

export function scenarioLabel(scenario: ScenarioConfig): string {
    return `${scenario.id} (${basename(scenario.sourceFile)})`;
}
