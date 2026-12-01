/**
 * The wallet's two kinds of address, in one shape for every tool that reports
 * an address. Neither is secret; both respect maskAddressesInToolOutput.
 */
import { shieldedAddresses } from "./shielded-tools.ts";
import { maybeMask } from "./state.ts";

export function addressSummary(publicAddress: string | undefined): Record<string, unknown> {
    const shielded = shieldedAddresses();
    if (!shielded) {
        return {
            walletType: "public EVM wallet (zero-knowledge signer is off)",
            private0zk: null,
        };
    }
    const same =
        shielded.shieldedPublic0x !== null &&
        publicAddress !== undefined &&
        shielded.shieldedPublic0x.toLowerCase() === publicAddress.toLowerCase();
    return {
        walletType: "zero-knowledge (Railgun) wallet: public 0x account + private 0zk address",
        private0zk: maybeMask(shielded.private0zk ?? undefined) ?? null,
        ...(same || shielded.shieldedPublic0x === null
            ? {}
            : { shieldedPublic0x: maybeMask(shielded.shieldedPublic0x) }),
        ...(shielded.private0zk === null
            ? {
                  private0zkNote:
                      "not known yet: the shielded wallet has not been created or unlocked; call privacy_status",
              }
            : {}),
        routes: {
            "public -> 0x": "prepare_transfer",
            "public -> 0zk": "shield (recipient = the 0zk)",
            "private -> 0zk": "private_transfer",
            "private -> 0x": "unshield (recipient = the 0x)",
        },
    };
}
