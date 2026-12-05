import {
    assertEqual,
    assertFileNotContains,
    assertMatch,
    assertPaymentPreview,
    assertNotContains,
    assertOutputContains,
    assertScreenContains,
    assertToolCalled,
} from "./assertions.ts";
import { automationAction, automationRead, automationWait, fixturesAutomation } from "./automations.ts";
import { anvilIncreaseTime, anvilMine, anvilRevert, anvilRpc, anvilSnapshot, anvilStart, anvilStop } from "./anvil.ts";
import { contractRead, contractsBuild, contractsDeployDemo, contractWrite } from "./contracts.ts";
import {
    piCommand,
    piConfigure,
    piExport,
    piModels,
    piPrompt,
    piSetModel,
    piSetThinking,
    piStart,
    piState,
    piStop,
    piWaitForIdle,
} from "./pi.ts";
import { fixturesFile, fixturesHome, fixturesWallet } from "./fixtures.ts";
import { logRead, logWait } from "./logs.ts";
import { reportNote } from "./report.ts";
import { rpcRequest } from "./rpc.ts";
import {
    tuiCommand,
    tuiExport,
    tuiPress,
    tuiResize,
    tuiScreen,
    tuiStart,
    tuiStop,
    tuiType,
    tuiWaitForIdle,
    tuiWaitForText,
} from "./tui.ts";
import { timeWait } from "./time.ts";
import { httpRequest, serviceStart, serviceStop, serviceWaitForOutput } from "./services.ts";
import type { ShowcaseMethod } from "../types.ts";

export const methods: Readonly<Record<string, ShowcaseMethod>> = Object.freeze({
    "rpc.request": rpcRequest,
    "pi.start": piStart,
    "pi.prompt": piPrompt,
    "pi.models": piModels,
    "pi.setModel": piSetModel,
    "pi.setThinking": piSetThinking,
    "pi.configure": piConfigure,
    "pi.state": piState,
    "pi.waitForIdle": piWaitForIdle,
    "pi.command": piCommand,
    "pi.export": piExport,
    "pi.stop": piStop,
    "tui.start": tuiStart,
    "tui.command": tuiCommand,
    "tui.type": tuiType,
    "tui.press": tuiPress,
    "tui.resize": tuiResize,
    "tui.waitForText": tuiWaitForText,
    "tui.waitForIdle": tuiWaitForIdle,
    "tui.screen": tuiScreen,
    "tui.export": tuiExport,
    "tui.stop": tuiStop,
    "anvil.start": anvilStart,
    "anvil.rpc": anvilRpc,
    "anvil.snapshot": anvilSnapshot,
    "anvil.revert": anvilRevert,
    "anvil.mine": anvilMine,
    "anvil.increaseTime": anvilIncreaseTime,
    "anvil.stop": anvilStop,
    "contracts.build": contractsBuild,
    "contracts.deployDemo": contractsDeployDemo,
    "contract.read": contractRead,
    "contract.write": contractWrite,
    "automation.read": automationRead,
    "automation.wait": automationWait,
    "automation.action": automationAction,
    "time.wait": timeWait,
    "service.start": serviceStart,
    "service.waitForOutput": serviceWaitForOutput,
    "service.stop": serviceStop,
    "http.request": httpRequest,
    "assert.equal": assertEqual,
    "assert.match": assertMatch,
    "assert.paymentPreview": assertPaymentPreview,
    "assert.outputContains": assertOutputContains,
    "assert.notContains": assertNotContains,
    "assert.fileNotContains": assertFileNotContains,
    "assert.toolCalled": assertToolCalled,
    "assert.screenContains": assertScreenContains,
    "fixtures.automation": fixturesAutomation,
    "fixtures.file": fixturesFile,
    "fixtures.home": fixturesHome,
    "fixtures.wallet": fixturesWallet,
    "log.read": logRead,
    "log.wait": logWait,
    "report.note": reportNote,
});

export function resolveMethod(name: string): ShowcaseMethod {
    const method = methods[name];
    if (!method) throw new Error(`Unknown showcase method ${name}. Available: ${Object.keys(methods).join(", ")}`);
    return method;
}
