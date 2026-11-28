/**
 * Import this FIRST in every release entry point, before `../tor-boot.ts` and
 * before anything that can open a connection, read a vault or build a signer.
 *
 * ES modules evaluate imports depth-first in source order, so a module whose
 * only job is this declaration is the one reliable way to fix the capability
 * profile ahead of every other module's top-level code. Release gating then
 * happens before wallet networking or signer initialisation, which is what
 * stops a forbidden Tor bypass from sneaking an early direct connection out.
 */
import { declareProfile } from "./release.ts";

declareProfile("release");
