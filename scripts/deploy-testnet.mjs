import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  QuorumZeroClient,
  TESTNET_FRIENDBOT_URL,
  TESTNET_RPC_URL,
  VoteChoice,
  bigintToHex32,
  createKeypairSigner,
  fundWithFriendbot,
  generateIdentity,
  generateVoteProof,
} from "../packages/sdk/dist/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const WASM_PATH = path.join(
  ROOT_DIR,
  "target",
  "wasm32v1-none",
  "release",
  "quorum_zero.wasm"
);
const CIRCUIT_WASM_PATH = path.join(
  ROOT_DIR,
  "circuits",
  "artifacts",
  "quorum_vote.wasm"
);
const CIRCUIT_ZKEY_PATH = path.join(
  ROOT_DIR,
  "circuits",
  "artifacts",
  "quorum_vote_final.zkey"
);
const DEPLOYMENTS_DIR = path.join(ROOT_DIR, "deployments");
const WEB_CONFIG_PATH = path.join(
  ROOT_DIR,
  "apps",
  "web",
  "src",
  "config",
  "testnetDeployment.json"
);

const DOMAIN_ID = 20261229n;
const STROOPS_PER_XLM = 10_000_000n;

async function submitSorobanOperation(server, keypair, operation, label) {
  const account = await server.getAccount(keypair.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: "200000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(operation)
    .setTimeout(90)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`[${label}] Simulation failed: ${sim.error}`);
  }

  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(keypair);

  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`[${label}] sendTransaction rejected: ${sent.status}`);
  }

  for (let i = 0; i < 45; i++) {
    const statusResp = await server.getTransaction(sent.hash);
    if (statusResp.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      console.log(`  ✓ ${label}: tx=${sent.hash} (ledger ${statusResp.ledger})`);
      return {
        txHash: sent.hash,
        ledger: statusResp.ledger,
        returnValue: statusResp.returnValue,
      };
    }
    if (statusResp.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`[${label}] On-chain execution FAILED (tx=${sent.hash})`);
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error(`[${label}] Timed out waiting for tx=${sent.hash}`);
}

async function querySacBalance(server, sacContractId, holderAddress) {
  const dummy = new Account(
    "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    "0"
  );
  const sac = new Contract(sacContractId);
  const tx = new TransactionBuilder(dummy, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(sac.call("balance", new Address(holderAddress).toScVal()))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim) || !sim.result?.retval) {
    return 0n;
  }
  return BigInt(scValToNative(sim.result.retval));
}

async function main() {
  mkdirSync(DEPLOYMENTS_DIR, { recursive: true });

  const server = new rpc.Server(TESTNET_RPC_URL);
  const versionInfo = await server.getVersionInfo();
  console.log(
    `[RPC] Connected to ${TESTNET_RPC_URL} (protocolVersion=${versionInfo.protocolVersion})`
  );

  const wasmBytes = readFileSync(WASM_PATH);
  const localWasmSha256 = createHash("sha256").update(wasmBytes).digest("hex");
  console.log(
    `[WASM] Loaded quorum_zero.wasm (${wasmBytes.length} bytes, sha256=${localWasmSha256})`
  );

  // 1. Generate and fund Testnet actor wallets via Friendbot
  const admin = Keypair.random();
  const memberA = Keypair.random();
  const memberB = Keypair.random();
  const memberC = Keypair.random();
  const grantRecipient = Keypair.random();

  console.log("[1/6] Funding 5 Testnet accounts via Friendbot...");
  await Promise.all([
    fundWithFriendbot(admin.publicKey(), TESTNET_FRIENDBOT_URL),
    fundWithFriendbot(memberA.publicKey(), TESTNET_FRIENDBOT_URL),
    fundWithFriendbot(memberB.publicKey(), TESTNET_FRIENDBOT_URL),
    fundWithFriendbot(memberC.publicKey(), TESTNET_FRIENDBOT_URL),
    fundWithFriendbot(grantRecipient.publicKey(), TESTNET_FRIENDBOT_URL),
  ]);

  const tokenSacId = Asset.native().contractId(Networks.TESTNET);
  console.log(`[1/6] Native XLM SEP-41 SAC ID: ${tokenSacId}`);

  // 2. Upload WASM & instantiate QuorumZeroContract
  console.log("[2/6] Uploading WASM & instantiating QuorumZeroContract on Stellar Testnet...");
  const uploadRes = await submitSorobanOperation(
    server,
    admin,
    Operation.uploadContractWasm({ wasm: wasmBytes }),
    "uploadContractWasm"
  );
  const wasmHashBuf = Buffer.from(uploadRes.returnValue.bytes());

  const deployRes = await submitSorobanOperation(
    server,
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash: wasmHashBuf,
      salt: randomBytes(32),
      constructorArgs: [
        new Address(admin.publicKey()).toScVal(),
        new Address(tokenSacId).toScVal(),
        nativeToScVal(DOMAIN_ID, { type: "u64" }),
        nativeToScVal(true, { type: "bool" }), // open_registration = true for frictionless judge testing
        xdr.ScVal.scvVoid(), // Option::None -> uses compiled QuorumVote(12) BN254 Groth16 VK
      ],
    }),
    "createCustomContract"
  );

  const contractId = Address.fromScVal(deployRes.returnValue).toString();
  console.log(`  ★ Deployed QuorumZeroContract ID: ${contractId}`);

  const client = new QuorumZeroClient({
    contractId,
    rpcUrl: TESTNET_RPC_URL,
    networkPassphrase: Networks.TESTNET,
    friendbotUrl: TESTNET_FRIENDBOT_URL,
  });

  // 3. Fund DAO Treasury with 2,500 XLM
  console.log("[3/6] Funding DAO SEP-41 Treasury with 2,500 XLM...");
  const adminSigner = createKeypairSigner(admin);
  const fundRes = await client.fundTreasury(
    adminSigner,
    admin.publicKey(),
    2_500n * STROOPS_PER_XLM
  );
  console.log(`  ✓ fund_treasury: tx=${fundRes.txHash}`);

  // 4. Register 3 anonymous member commitments into the on-chain Poseidon(2) Merkle tree
  console.log("[4/6] Enrolling 3 member commitments in on-chain Poseidon(2) Merkle tree...");
  const idA = await generateIdentity();
  const idB = await generateIdentity();
  const idC = await generateIdentity();

  const regARes = await client.registerCommitment(
    createKeypairSigner(memberA),
    memberA.publicKey(),
    idA.commitment
  );
  console.log(`  ✓ Member A registered (leaf #${regARes.returnValue}): tx=${regARes.txHash}`);

  const regBRes = await client.registerCommitment(
    createKeypairSigner(memberB),
    memberB.publicKey(),
    idB.commitment
  );
  console.log(`  ✓ Member B registered (leaf #${regBRes.returnValue}): tx=${regBRes.txHash}`);

  const regCRes = await client.registerCommitment(
    createKeypairSigner(memberC),
    memberC.publicKey(),
    idC.commitment
  );
  console.log(`  ✓ Member C registered (leaf #${regCRes.returnValue}): tx=${regCRes.txHash}`);

  // 5. Execute complete live Proposal #1 lifecycle: Create -> Browser/SDK Groth16 Proof -> Ephemeral Burner Vote -> SEP-41 Payout
  console.log("[5/6] Executing live end-to-end ZK Groth16 vote & SEP-41 grant disbursement...");
  const recipientBefore = await querySacBalance(
    server,
    tokenSacId,
    grantRecipient.publicKey()
  );

  const prop1Res = await client.createProposal(createKeypairSigner(memberA), {
    proposer: memberA.publicKey(),
    title: "SCF ZK Security & Audit Micro-Grant",
    description:
      "Disburse 250 XLM to the Soroban Zero-Knowledge Auditing Working Group upon anonymous committee approval.",
    recipient: grantRecipient.publicKey(),
    amountStroops: 250n * STROOPS_PER_XLM,
    durationSecs: 14n * 24n * 3600n,
    quorum: 1,
    allowEarlyFinalize: true,
  });
  console.log(`  ✓ Created Proposal #${prop1Res.returnValue}: tx=${prop1Res.txHash}`);

  const onchainLeaves = await client.getAllLeaves();
  const generatedProof = await generateVoteProof({
    identity: idB,
    leaves: onchainLeaves,
    domainId: DOMAIN_ID,
    proposalId: prop1Res.returnValue,
    voteChoice: VoteChoice.For,
    wasmSource: CIRCUIT_WASM_PATH,
    zkeySource: CIRCUIT_ZKEY_PATH,
  });
  console.log(
    `  ✓ Generated BN254 Groth16 proof in ${generatedProof.proveTimeMs} ms (leaf #${generatedProof.leafIndex} hidden among ${onchainLeaves.length} members)`
  );

  const voteReceipt = await client.castVoteViaEphemeralBurner({
    proposalId: prop1Res.returnValue,
    nullifierHash: generatedProof.nullifierHash,
    voteChoice: VoteChoice.For,
    merkleRoot: generatedProof.merkleRoot,
    proof: generatedProof.proof,
  });
  console.log(
    `  ✓ Anonymous ZK vote verified on-chain via zero-link burner ${voteReceipt.burnerAddress}: tx=${voteReceipt.txHash}`
  );

  const finalizeRes = await client.finalizeProposal(
    createKeypairSigner(memberC),
    memberC.publicKey(),
    prop1Res.returnValue
  );
  const recipientAfter = await querySacBalance(
    server,
    tokenSacId,
    grantRecipient.publicKey()
  );
  const deltaXlm = (recipientAfter - recipientBefore) / STROOPS_PER_XLM;
  console.log(
    `  ✓ Proposal #1 finalized (${finalizeRes.returnValue}) — Recipient received +${deltaXlm} XLM! tx=${finalizeRes.txHash}`
  );

  // 6. Seed 2 active grant proposals so judges opening the web app can vote & settle immediately
  console.log("[6/6] Seeding 2 active grant proposals for live judge evaluation...");
  const prop2Res = await client.createProposal(createKeypairSigner(memberA), {
    proposer: memberA.publicKey(),
    title: "Soroban Privacy Relay & Freighter UX Grant",
    description:
      "Allocate 400 XLM to open-source zero-link fee relayer infrastructure for anonymous DAO committees on Stellar Protocol 30.",
    recipient: grantRecipient.publicKey(),
    amountStroops: 400n * STROOPS_PER_XLM,
    durationSecs: 14n * 24n * 3600n,
    quorum: 1,
    allowEarlyFinalize: true,
  });
  console.log(`  ✓ Created Active Proposal #${prop2Res.returnValue} (quorum=1, 400 XLM): tx=${prop2Res.txHash}`);

  const prop3Res = await client.createProposal(createKeypairSigner(memberB), {
    proposer: memberB.publicKey(),
    title: "LatAm University Applied Cryptography Hub",
    description:
      "Fund 600 XLM for hands-on Soroban BN254 & Poseidon ZK developer workshops across Latin American engineering universities.",
    recipient: grantRecipient.publicKey(),
    amountStroops: 600n * STROOPS_PER_XLM,
    durationSecs: 14n * 24n * 3600n,
    quorum: 2,
    allowEarlyFinalize: true,
  });
  console.log(`  ✓ Created Active Proposal #${prop3Res.returnValue} (quorum=2, 600 XLM): tx=${prop3Res.txHash}`);

  const configView = await client.getConfig();
  const treasuryView = await client.getTreasurySummary();

  const manifest = {
    network: "testnet",
    rpcUrl: TESTNET_RPC_URL,
    networkPassphrase: Networks.TESTNET,
    protocolVersion: versionInfo.protocolVersion,
    contractId,
    tokenSacId,
    domainId: Number(DOMAIN_ID),
    wasmHash: wasmHashBuf.toString("hex"),
    wasmSizeBytes: wasmBytes.length,
    deployedAt: new Date().toISOString(),
    onChainStateSnapshot: {
      memberCount: configView.memberCount,
      merkleRootHex: "0x" + bigintToHex32(configView.currentRoot),
      proposal1NullifierHex: "0x" + bigintToHex32(generatedProof.nullifierHash),
      treasuryTotalXlm: Number(treasuryView.totalBalance / STROOPS_PER_XLM),
      treasuryReservedXlm: Number(treasuryView.reservedAmount / STROOPS_PER_XLM),
      treasuryAvailableXlm: Number(treasuryView.availableAmount / STROOPS_PER_XLM),
    },
    accounts: {
      admin: admin.publicKey(),
      memberA: memberA.publicKey(),
      memberB: memberB.publicKey(),
      memberC: memberC.publicKey(),
      ephemeralBurner: voteReceipt.burnerAddress,
      grantRecipient: grantRecipient.publicKey(),
    },
    transactions: {
      uploadWasm: uploadRes.txHash,
      deployContract: deployRes.txHash,
      fundTreasury: fundRes.txHash,
      registerMemberA: regARes.txHash,
      registerMemberB: regBRes.txHash,
      registerMemberC: regCRes.txHash,
      createProposal1: prop1Res.txHash,
      anonymousZkVoteProposal1: voteReceipt.txHash,
      finalizeGrantProposal1: finalizeRes.txHash,
      createActiveProposal2: prop2Res.txHash,
      createActiveProposal3: prop3Res.txHash,
    },
  };

  const manifestJson = JSON.stringify(manifest, null, 2) + "\n";
  writeFileSync(path.join(DEPLOYMENTS_DIR, "testnet.json"), manifestJson);
  writeFileSync(WEB_CONFIG_PATH, manifestJson);

  // Local gitignored recovery secrets (never committed)
  writeFileSync(
    path.join(DEPLOYMENTS_DIR, ".secrets.json"),
    JSON.stringify(
      {
        adminSecret: admin.secret(),
        memberANote: idA.note,
        memberBNote: idB.note,
        memberCNote: idC.note,
      },
      null,
      2
    ) + "\n"
  );

  console.log("\n==========================================================");
  console.log("QuorumZero Live Stellar Testnet Deployment Complete!");
  console.log(`Contract ID : ${contractId}`);
  console.log(`Explorer    : https://stellar.expert/explorer/testnet/contract/${contractId}`);
  console.log(`Manifest    : deployments/testnet.json & apps/web/src/config/testnetDeployment.json`);
  console.log("==========================================================");
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error("[deploy-testnet] Fatal error:", err);
    process.exit(1);
  });
