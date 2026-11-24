/**
 * DEV-ONLY fake Railgun POI node, for the local Anvil fork and NOTHING else.
 *
 * Sepolia has Private POI on, so the Railgun SDK will not load the network without a POI node.
 * This stub answers every check with "valid": every shield is clean, every merkleroot is accepted,
 * and merkle proofs are single-leaf proofs built the way the engine's createDummyMerkleProof does.
 * That makes the full create -> shield -> private send flow work on a throwaway fork.
 *
 * It performs no screening at all. Never point a wallet that touches a real chain at it.
 * Guard: it binds 127.0.0.1 only, and the signer refuses it unless the chain RPC is local too.
 *
 * Usage: tsx scripts/dev-poi.ts   (port: DEV_POI_PORT, default 8547)
 */
import { createServer } from "node:http";
import { Merkletree } from "@railgun-community/engine";
import { POIStatus } from "@railgun-community/shared-models";

const PORT = Number(process.env.DEV_POI_PORT ?? 8547);
const TREE_DEPTH = 16; // engine models/merkletree-types TREE_DEPTH
const ZERO = "0x" + "00".repeat(32);

/** Same as engine's createDummyMerkleProof: leaf at index 0, all siblings 0. */
function singleLeafProof(leaf: string) {
  let root = leaf;
  for (let i = 0; i < TREE_DEPTH; i++) root = Merkletree.hashLeftRight(root, ZERO);
  return { leaf, indices: ZERO, elements: Array(TREE_DEPTH).fill(ZERO), root };
}

type Params = Record<string, any>;
const handlers: Record<string, (p: Params) => unknown> = {
  ppoi_health: () => "ok",
  dev_poi_stub: () => true, // lets the signer detect this stub and insist on an Anvil chain
  // No validated index: the engine then accepts every synced txid.
  ppoi_validated_txid: () => ({ validatedTxidIndex: null, validatedMerkleroot: null }),
  ppoi_validate_txid_merkleroot: () => true,
  ppoi_validate_poi_merkleroots: () => true,
  ppoi_pois_per_list: ({ listKeys = [], blindedCommitmentDatas = [] }) =>
    Object.fromEntries(blindedCommitmentDatas.map((d: { blindedCommitment: string }) =>
      [d.blindedCommitment, Object.fromEntries(listKeys.map((k: string) => [k, POIStatus.Valid]))])),
  ppoi_merkle_proofs: ({ blindedCommitments = [] }) => blindedCommitments.map(singleLeafProof),
  ppoi_submit_transact_proof: () => null,
  ppoi_submit_legacy_transact_proofs: () => null,
  ppoi_submit_single_commitment_proofs: () => null,
};

createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 5_000_000) req.destroy(); });
  req.on("end", () => {
    let id: unknown = null;
    const reply = (o: object) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ jsonrpc: "2.0", id, ...o })); };
    try {
      const msg = JSON.parse(body);
      id = msg.id;
      const h = handlers[msg.method];
      if (!h) { console.log(`[dev-poi] unknown method ${msg.method}`); return reply({ error: { code: -32601, message: `method not found: ${msg.method}` } }); }
      reply({ result: h(msg.params ?? {}) });
    } catch (e: any) {
      reply({ error: { code: -32700, message: e?.message ?? "bad request" } });
    }
  });
}).listen(PORT, "127.0.0.1", () => {
  console.log(`[dev-poi] FAKE POI node on http://127.0.0.1:${PORT} - local fork only, approves everything`);
});
