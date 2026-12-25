/**
 * ESM resolve hook, registered by broadcaster.ts right before it loads Waku.
 *
 * @railgun-community/waku-broadcaster-client-node@10.0.1 imports
 * `authorizationify` from a bare `ethers` it does not declare as a dependency,
 * so it gets the repo's pinned ethers 6.13.1, which lacks that export (it
 * appeared in 6.14). The rest of the tree must stay on 6.13.1 (6.14+ reuses
 * nonces on sequential sends), and npm overrides cannot add a dependency to a
 * package. So `ethers-waku` (npm:ethers@6.16.0) is installed beside it and this
 * hook points `ethers` at it, only for imports made from inside the Waku
 * package. Every other importer resolves `ethers` as usual.
 */
const WAKU_PACKAGE = "/@railgun-community/waku-broadcaster-client-node/";

export async function resolve(specifier, context, nextResolve) {
    if (specifier === "ethers" && context.parentURL?.includes(WAKU_PACKAGE)) {
        return nextResolve("ethers-waku", context);
    }
    return nextResolve(specifier, context);
}
