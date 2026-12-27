import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  authorizeEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { BN254_FR_MODULUS, MAX_U64, assertCanonicalFr, assertU64 } from "./poseidon.js";
import type { SorobanGroth16Proof, VoteChoiceValue } from "./prover.js";

export const TESTNET_RPC_URL = "https://soroban-testnet.stellar.org";
export const TESTNET_FRIENDBOT_URL = "https://friendbot.stellar.org";

export const QUORUM_ZERO_ERROR_MAP: Readonly<Record<number, string>> = {
  1: "AlreadyInitialized",
  2: "NotInitialized",
  3: "Unauthorized",
  4: "MemberNotWhitelisted",
  5: "MemberAlreadyRegistered",
  6: "CommitmentAlreadyExists",
  7: "ZeroCommitment",
  8: "NonCanonicalFieldElement",
  9: "MerkleTreeFull",
  10: "UnknownMerkleRoot",
  11: "ProposalNotFound",
  12: "InvalidProposalConfig",
  13: "InsufficientTreasury",
  14: "VotingClosed",
  15: "VotingStillActive",
  16: "ProposalAlreadyFinalized",
  17: "InvalidVoteChoice",
  18: "NullifierAlreadyUsed",
  19: "InvalidVerificationKey",
  20: "InvalidProofPoint",
  21: "InvalidZkProof",
  22: "InvalidAmount",
  23: "ProposalNotCancellable",
  24: "GrantNotClaimable",
  25: "ProposalGrantExceedsCap",
  26: "CorruptedMerkleState",
};

const READ_ONLY_SOURCE =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

const MAX_I128 = (1n << 127n) - 1n;
const MAX_U32 = 0xffff_ffff;

export type ProposalStatusLabel =
  | "Active"
  | "Executed"
  | "Defeated"
  | "Cancelled"
  | "Claimable";

export interface DaoConfigView {
  admin: string;
  token: string;
  domainId: bigint;
  openRegistration: boolean;
  memberCount: number;
  currentRoot: bigint;
  proposalCount: bigint;
}

export interface GovernancePolicyView {
  minQuorum: number;
  minDurationSecs: bigint;
  maxDurationSecs: bigint;
  maxGrantAmount: bigint;
}

export interface TreasurySummaryView {
  token: string;
  totalBalance: bigint;
  reservedAmount: bigint;
  availableAmount: bigint;
}

export interface ProposalView {
  id: bigint;
  proposer: string;
  title: string;
  description: string;
  recipient: string;
  amount: bigint;
  externalNullifier: bigint;
  snapshotRoot: bigint;
  snapshotMemberCount: number;
  createdAt: bigint;
  deadline: bigint;
  quorum: number;
  allowEarlyFinalize: boolean;
  forVotes: number;
  againstVotes: number;
  abstainVotes: number;
  status: ProposalStatusLabel;
}

export interface TxExecutionResult<T> {
  txHash: string;
  ledger: number;
  returnValue: T;
}

export interface AnonymousVoteReceipt {
  txHash: string;
  ledger: number;
  burnerAddress: string;
}

export type TxSigner = (
  txXdr: string,
  networkPassphrase: string
) => Promise<string>;

export function createKeypairSigner(keypair: Keypair): TxSigner {
  return async (txXdr: string, networkPassphrase: string): Promise<string> => {
    const tx = TransactionBuilder.fromXDR(txXdr, networkPassphrase);
    tx.sign(keypair);
    return tx.toXDR();
  };
}

export class QuorumZeroContractError extends Error {
  public readonly code: number | null;
  public readonly errorName: string;

  constructor(
    message: string,
    code: number | null = null,
    fallbackErrorName = "SimulationFailed"
  ) {
    const resolvedName =
      code !== null
        ? (QUORUM_ZERO_ERROR_MAP[code] ?? `ContractError#${code}`)
        : fallbackErrorName;
    super(
      code !== null
        ? `QuorumZeroError(${resolvedName} [#${code}]): ${message}`
        : message
    );
    this.name = "QuorumZeroContractError";
    this.code = code;
    this.errorName = resolvedName;
  }
}

export function extractContractErrorCode(rawMessage: string): number | null {
  const match = /Error\(Contract,\s*#(\d+)\)/.exec(rawMessage);
  if (!match?.[1]) {
    return null;
  }
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function findContractErrorInScVal(val: xdr.ScVal): number | null {
  if (val.switch().name === "scvError") {
    const err = val.error();
    if (err.switch().name === "sceContract") {
      return err.contractCode();
    }
  }
  if (val.switch().name === "scvVec") {
    for (const item of val.vec() ?? []) {
      const found = findContractErrorInScVal(item);
      if (found !== null) return found;
    }
  }
  return null;
}

function extractErrorCodeFromDiagnosticEvents(
  events?: readonly xdr.DiagnosticEvent[]
): number | null {
  if (!events) return null;
  for (const diag of events) {
    const body = diag.event().body().v0();
    for (const topic of body.topics()) {
      const code = findContractErrorInScVal(topic);
      if (code !== null) return code;
    }
    const dataCode = findContractErrorInScVal(body.data());
    if (dataCode !== null) return dataCode;
  }
  return null;
}

/**
 * Encodes a BN254 Groth16 proof into Soroban's `#[contracttype] struct Groth16Proof`
 * (`ScMap` sorted lexicographically by key: `a`, `b`, `c`) without relying on Node's global `Buffer`.
 */
export function encodeProofToScVal(proof: SorobanGroth16Proof): xdr.ScVal {
  if (
    !(proof.a instanceof Uint8Array) ||
    proof.a.length !== 64 ||
    !(proof.b instanceof Uint8Array) ||
    proof.b.length !== 128 ||
    !(proof.c instanceof Uint8Array) ||
    proof.c.length !== 64
  ) {
    throw new RangeError(
      "Invalid SorobanGroth16Proof byte lengths: expected a=64B (G1), b=128B (G2), c=64B (G1)"
    );
  }

  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("a"),
      val: nativeToScVal(proof.a, { type: "bytes" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("b"),
      val: nativeToScVal(proof.b, { type: "bytes" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("c"),
      val: nativeToScVal(proof.c, { type: "bytes" }),
    }),
  ]);
}

function normalizeProposalStatus(raw: unknown): ProposalStatusLabel {
  const tag = Array.isArray(raw) ? raw[0] : raw;
  if (tag === 0 || tag === "Active") return "Active";
  if (tag === 1 || tag === "Executed") return "Executed";
  if (tag === 2 || tag === "Defeated") return "Defeated";
  if (tag === 3 || tag === "Cancelled") return "Cancelled";
  if (tag === 4 || tag === "Claimable") return "Claimable";
  throw new Error(`Unexpected Soroban ProposalStatus value: ${String(raw)}`);
}

function toBigIntStrict(val: unknown, label = "value"): bigint {
  if (typeof val === "bigint") return val;
  if (typeof val === "number") {
    if (!Number.isInteger(val)) {
      throw new RangeError(`Non-integer numeric value for ${label}: ${val}`);
    }
    return BigInt(val);
  }
  if (typeof val === "string" && val.trim().length > 0) {
    return BigInt(val.trim());
  }
  throw new TypeError(`Cannot convert ${typeof val} to bigint for ${label}`);
}

function assertU32(val: number, label: string): void {
  if (!Number.isInteger(val) || val < 0 || val > MAX_U32) {
    throw new RangeError(`Invalid u32 ${label}: ${val}`);
  }
}

function assertNonNegativeI128(val: bigint, label: string): void {
  if (typeof val !== "bigint" || val < 0n || val > MAX_I128) {
    throw new RangeError(`Invalid non-negative i128 ${label}: ${String(val)}`);
  }
}

export async function fundWithFriendbot(
  publicKey: string,
  friendbotUrl = TESTNET_FRIENDBOT_URL
): Promise<void> {
  if (!StrKey.isValidEd25519PublicKey(publicKey)) {
    throw new Error(`Invalid Stellar Ed25519 public key: ${publicKey}`);
  }
  const baseUrl = friendbotUrl.replace(/\/+$/, "");
  const sep = baseUrl.includes("?") ? "&" : "?";
  const url = `${baseUrl}${sep}addr=${encodeURIComponent(publicKey)}`;

  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    if (!body.includes("createAccountAlreadyExist")) {
      throw new Error(`Friendbot funding failed (HTTP ${res.status}): ${body}`);
    }
  }
}

export async function createEphemeralBurnerAccount(
  friendbotUrl = TESTNET_FRIENDBOT_URL
): Promise<Keypair> {
  const burner = Keypair.random();
  await fundWithFriendbot(burner.publicKey(), friendbotUrl);
  return burner;
}

export interface QuorumZeroClientOptions {
  contractId: string;
  rpcUrl?: string;
  networkPassphrase?: string;
  friendbotUrl?: string;
  maxInclusionFeeStroops?: string;
}

export interface CreateProposalParams {
  proposer: string;
  title: string;
  description: string;
  recipient: string;
  amountStroops: bigint;
  durationSecs: bigint;
  quorum: number;
  allowEarlyFinalize: boolean;
}

export interface GovernancePolicyInput {
  minQuorum: number;
  minDurationSecs: bigint;
  maxDurationSecs: bigint;
  maxGrantAmount: bigint;
}

export interface CastVoteParams {
  proposalId: bigint;
  nullifierHash: bigint;
  voteChoice: VoteChoiceValue;
  merkleRoot: bigint;
  proof: SorobanGroth16Proof;
}

export class QuorumZeroClient {
  public readonly contractId: string;
  public readonly rpcUrl: string;
  public readonly networkPassphrase: string;
  public readonly friendbotUrl: string;
  public readonly maxInclusionFeeStroops: string;
  public readonly server: rpc.Server;
  private readonly contract: Contract;

  constructor(options: QuorumZeroClientOptions) {
    if (!StrKey.isValidContract(options.contractId)) {
      throw new Error(`Invalid Soroban contract ID: ${options.contractId}`);
    }
    this.contractId = options.contractId;
    this.rpcUrl = options.rpcUrl ?? TESTNET_RPC_URL;
    this.networkPassphrase = options.networkPassphrase ?? Networks.TESTNET;
    this.friendbotUrl = options.friendbotUrl ?? TESTNET_FRIENDBOT_URL;
    this.maxInclusionFeeStroops = options.maxInclusionFeeStroops ?? "200000";
    this.server = new rpc.Server(this.rpcUrl, {
      allowHttp: this.rpcUrl.startsWith("http://"),
    });
    this.contract = new Contract(this.contractId);
  }

  private async simulateRead<T>(
    method: string,
    args: xdr.ScVal[] = [],
    transform: (native: unknown) => T = (v) => v as T
  ): Promise<T> {
    const dummySource = new Account(READ_ONLY_SOURCE, "0");
    const tx = new TransactionBuilder(dummySource, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const code =
        extractContractErrorCode(sim.error) ??
        extractErrorCodeFromDiagnosticEvents(sim.events);
      throw new QuorumZeroContractError(sim.error, code, "SimulationFailed");
    }
    const retval = sim.result?.retval;
    if (!retval) {
      throw new QuorumZeroContractError(
        `Empty simulation result for ${method}`,
        null,
        "EmptySimulationResult"
      );
    }
    return transform(scValToNative(retval));
  }

  private async submitAndConfirmSignedTx(
    signedTx: ReturnType<typeof TransactionBuilder.fromXDR>
  ): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
    let sendResp = await this.server.sendTransaction(signedTx);
    let sendRetries = 0;
    while (sendResp.status === "TRY_AGAIN_LATER" && sendRetries < 3) {
      sendRetries++;
      await new Promise((resolve) => setTimeout(resolve, 1_000 * sendRetries));
      sendResp = await this.server.sendTransaction(signedTx);
    }

    if (sendResp.status === "ERROR" || sendResp.status === "TRY_AGAIN_LATER") {
      const diagCode = extractErrorCodeFromDiagnosticEvents(
        sendResp.diagnosticEvents
      );
      const errDetail = sendResp.errorResult
        ? sendResp.errorResult.toXDR("base64")
        : sendResp.status;
      throw new QuorumZeroContractError(
        `Transaction rejected by Soroban RPC (${errDetail})`,
        diagCode,
        "RpcSendRejected"
      );
    }

    for (let attempt = 0; attempt < 45; attempt++) {
      const txResp = await this.server.getTransaction(sendResp.hash);
      if (txResp.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return txResp;
      }
      if (txResp.status === rpc.Api.GetTransactionStatus.FAILED) {
        const diagCode = extractErrorCodeFromDiagnosticEvents(
          txResp.diagnosticEventsXdr
        );
        throw new QuorumZeroContractError(
          `Transaction failed on-chain (tx=${sendResp.hash})`,
          diagCode,
          "OnChainExecutionFailed"
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }

    throw new QuorumZeroContractError(
      `Timed out waiting for transaction confirmation (${sendResp.hash})`,
      null,
      "ConfirmationTimeout"
    );
  }

  private async invokeWrite<T>(
    signer: TxSigner,
    sourceAddress: string,
    method: string,
    args: xdr.ScVal[],
    transform: (native: unknown) => T = (v) => v as T,
    extraAuthKeypairs: readonly Keypair[] = []
  ): Promise<TxExecutionResult<T>> {
    const buildCallTx = async () => {
      const account = await this.server.getAccount(sourceAddress);
      return new TransactionBuilder(account, {
        fee: this.maxInclusionFeeStroops,
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(this.contract.call(method, ...args))
        .setTimeout(60)
        .build();
    };

    let tx = await buildCallTx();
    let sim = await this.server.simulateTransaction(tx);

    // Automatic archival footprint restoration if persistent/instance entries expired
    if (rpc.Api.isSimulationRestore(sim)) {
      const restoreAcc = await this.server.getAccount(sourceAddress);
      const restoreBase = new TransactionBuilder(restoreAcc, {
        fee: this.maxInclusionFeeStroops,
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(Operation.restoreFootprint({}))
        .setTimeout(60)
        .build();
      const restoreTx = TransactionBuilder.cloneFrom(restoreBase, {
        sorobanData: sim.restorePreamble.transactionData.build(),
        fee: String(
          BigInt(this.maxInclusionFeeStroops) +
            BigInt(sim.restorePreamble.minResourceFee)
        ),
      }).build();
      const signedRestoreXdr = await signer(
        restoreTx.toXDR(),
        this.networkPassphrase
      );
      await this.submitAndConfirmSignedTx(
        TransactionBuilder.fromXDR(signedRestoreXdr, this.networkPassphrase)
      );

      tx = await buildCallTx();
      sim = await this.server.simulateTransaction(tx);
    }

    if (rpc.Api.isSimulationError(sim)) {
      const code =
        extractContractErrorCode(sim.error) ??
        extractErrorCodeFromDiagnosticEvents(sim.events);
      throw new QuorumZeroContractError(sim.error, code, "SimulationFailed");
    }

    if (extraAuthKeypairs.length > 0 && sim.result?.auth) {
      const latestLedger = await this.server.getLatestLedger();
      const validUntilLedger = latestLedger.sequence + 120;
      const updatedAuth: xdr.SorobanAuthorizationEntry[] = [];
      for (const entry of sim.result.auth) {
        let signedEntry = entry;
        if (
          entry.credentials().switch().name === "sorobanCredentialsAddress"
        ) {
          const entryAddr = Address.fromScAddress(
            entry.credentials().address().address()
          ).toString();
          const matchingKp = extraAuthKeypairs.find(
            (kp) => kp.publicKey() === entryAddr
          );
          if (matchingKp) {
            signedEntry = await authorizeEntry(
              entry,
              matchingKp,
              validUntilLedger,
              this.networkPassphrase
            );
          }
        }
        updatedAuth.push(signedEntry);
      }
      sim.result.auth = updatedAuth;
    }

    const assembled = rpc.assembleTransaction(tx, sim).build();
    const signedXdr = await signer(assembled.toXDR(), this.networkPassphrase);
    const signedTx = TransactionBuilder.fromXDR(
      signedXdr,
      this.networkPassphrase
    );

    const txResp = await this.submitAndConfirmSignedTx(signedTx);
    const nativeVal = txResp.returnValue
      ? scValToNative(txResp.returnValue)
      : undefined;

    return {
      txHash: txResp.txHash,
      ledger: txResp.ledger,
      returnValue: transform(nativeVal),
    };
  }

  // --- Read-Only Views ---

  public async getConfig(): Promise<DaoConfigView> {
    return this.simulateRead("get_config", [], (raw) => {
      const obj = raw as Record<string, unknown>;
      return {
        admin: String(obj["admin"]),
        token: String(obj["token"]),
        domainId: toBigIntStrict(obj["domain_id"], "config.domain_id"),
        openRegistration: Boolean(obj["open_registration"]),
        memberCount: Number(obj["member_count"]),
        currentRoot: toBigIntStrict(obj["current_root"], "config.current_root"),
        proposalCount: toBigIntStrict(
          obj["proposal_count"],
          "config.proposal_count"
        ),
      };
    });
  }

  public async getGovernancePolicy(): Promise<GovernancePolicyView> {
    return this.simulateRead("get_governance_policy", [], (raw) => {
      const obj = raw as Record<string, unknown>;
      return {
        minQuorum: Number(obj["min_quorum"]),
        minDurationSecs: toBigIntStrict(
          obj["min_duration_secs"],
          "policy.min_duration_secs"
        ),
        maxDurationSecs: toBigIntStrict(
          obj["max_duration_secs"],
          "policy.max_duration_secs"
        ),
        maxGrantAmount: toBigIntStrict(
          obj["max_grant_amount"],
          "policy.max_grant_amount"
        ),
      };
    });
  }

  public async getRoot(): Promise<bigint> {
    return this.simulateRead("get_root", [], (v) =>
      toBigIntStrict(v, "current_root")
    );
  }

  public async getLeafCount(): Promise<number> {
    return this.simulateRead("get_leaf_count", [], Number);
  }

  public async getLeavesPage(start: number, limit: number): Promise<bigint[]> {
    assertU32(start, "start");
    assertU32(limit, "limit");
    return this.simulateRead(
      "get_leaves",
      [
        nativeToScVal(start, { type: "u32" }),
        nativeToScVal(limit, { type: "u32" }),
      ],
      (raw) =>
        Array.isArray(raw)
          ? raw.map((item, idx) => toBigIntStrict(item, `leaf[${start + idx}]`))
          : []
    );
  }

  public async getAllLeaves(): Promise<bigint[]> {
    // Align pageSize with on-chain LEAF_CHUNK_SIZE (128) & retry once on RPC replica lag.
    const pageSize = 128;
    for (let attempt = 0; attempt < 2; attempt++) {
      const total = await this.getLeafCount();
      const all: bigint[] = [];
      for (let start = 0; start < total; start += pageSize) {
        const expected = Math.min(pageSize, total - start);
        const chunk = await this.getLeavesPage(start, expected);
        all.push(...chunk);
      }
      if (all.length === total) {
        return all;
      }
    }
    throw new QuorumZeroContractError(
      "RPC replica skew detected while paginating Merkle leaves; retry query",
      null,
      "RpcStateSkew"
    );
  }

  public async isKnownRoot(root: bigint): Promise<boolean> {
    assertCanonicalFr(root, "root");
    return this.simulateRead(
      "is_known_root",
      [nativeToScVal(root, { type: "u256" })],
      Boolean
    );
  }

  public async isMemberRegistered(memberAddress: string): Promise<boolean> {
    return this.simulateRead(
      "is_member_registered",
      [new Address(memberAddress).toScVal()],
      Boolean
    );
  }

  public async getMemberLeafIndex(
    memberAddress: string
  ): Promise<number | null> {
    return this.simulateRead(
      "get_member_leaf_index",
      [new Address(memberAddress).toScVal()],
      (raw) => (raw === null || raw === undefined ? null : Number(raw))
    );
  }

  public async hasNullifier(
    proposalId: bigint,
    nullifierHash: bigint
  ): Promise<boolean> {
    assertU64(proposalId, "proposalId");
    assertCanonicalFr(nullifierHash, "nullifierHash");
    return this.simulateRead(
      "has_nullifier",
      [
        nativeToScVal(proposalId, { type: "u64" }),
        nativeToScVal(nullifierHash, { type: "u256" }),
      ],
      Boolean
    );
  }

  public async getTreasurySummary(): Promise<TreasurySummaryView> {
    return this.simulateRead("treasury_summary", [], (raw) => {
      const obj = raw as Record<string, unknown>;
      return {
        token: String(obj["token"]),
        totalBalance: toBigIntStrict(
          obj["total_balance"],
          "treasury.total_balance"
        ),
        reservedAmount: toBigIntStrict(
          obj["reserved_amount"],
          "treasury.reserved_amount"
        ),
        availableAmount: toBigIntStrict(
          obj["available_amount"],
          "treasury.available_amount"
        ),
      };
    });
  }

  public async getProposal(proposalId: bigint): Promise<ProposalView> {
    assertU64(proposalId, "proposalId");
    return this.simulateRead(
      "get_proposal",
      [nativeToScVal(proposalId, { type: "u64" })],
      (raw) => {
        const obj = raw as Record<string, unknown>;
        return {
          id: toBigIntStrict(obj["id"], "proposal.id"),
          proposer: String(obj["proposer"]),
          title: String(obj["title"]),
          description: String(obj["description"]),
          recipient: String(obj["recipient"]),
          amount: toBigIntStrict(obj["amount"], "proposal.amount"),
          externalNullifier: toBigIntStrict(
            obj["external_nullifier"],
            "proposal.external_nullifier"
          ),
          snapshotRoot: toBigIntStrict(
            obj["snapshot_root"],
            "proposal.snapshot_root"
          ),
          snapshotMemberCount: Number(obj["snapshot_member_count"] ?? 0),
          createdAt: toBigIntStrict(obj["created_at"], "proposal.created_at"),
          deadline: toBigIntStrict(obj["deadline"], "proposal.deadline"),
          quorum: Number(obj["quorum"]),
          allowEarlyFinalize: Boolean(obj["allow_early_finalize"]),
          forVotes: Number(obj["for_votes"]),
          againstVotes: Number(obj["against_votes"]),
          abstainVotes: Number(obj["abstain_votes"]),
          status: normalizeProposalStatus(obj["status"]),
        };
      }
    );
  }

  public async listProposals(limit = 50): Promise<ProposalView[]> {
    const count = await this.simulateRead("proposal_count", [], Number);
    const floor = Math.max(1, count - Math.max(1, limit) + 1);
    const ids: bigint[] = [];
    for (let id = count; id >= floor; id--) {
      ids.push(BigInt(id));
    }
    const items: ProposalView[] = [];
    const batchSize = 6;
    for (let i = 0; i < ids.length; i += batchSize) {
      const slice = ids.slice(i, i + batchSize);
      const fetched = await Promise.all(
        slice.map((id) => this.getProposal(id))
      );
      items.push(...fetched);
    }
    return items;
  }

  // --- State-Mutating Transactions ---

  public async transferAdmin(
    currentAdminSigner: TxSigner,
    currentAdminAddress: string,
    newAdminKeypair: Keypair
  ): Promise<TxExecutionResult<void>> {
    return this.invokeWrite(
      currentAdminSigner,
      currentAdminAddress,
      "transfer_admin",
      [new Address(newAdminKeypair.publicKey()).toScVal()],
      () => undefined,
      [newAdminKeypair]
    );
  }

  public async setGovernancePolicy(
    signer: TxSigner,
    adminAddress: string,
    policy: GovernancePolicyInput
  ): Promise<TxExecutionResult<void>> {
    assertU32(policy.minQuorum, "minQuorum");
    assertU64(policy.minDurationSecs, "minDurationSecs");
    assertU64(policy.maxDurationSecs, "maxDurationSecs");
    assertNonNegativeI128(policy.maxGrantAmount, "maxGrantAmount");

    const policyScVal = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("max_duration_secs"),
        val: nativeToScVal(policy.maxDurationSecs, { type: "u64" }),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("max_grant_amount"),
        val: nativeToScVal(policy.maxGrantAmount, { type: "i128" }),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("min_duration_secs"),
        val: nativeToScVal(policy.minDurationSecs, { type: "u64" }),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("min_quorum"),
        val: nativeToScVal(policy.minQuorum, { type: "u32" }),
      }),
    ]);

    return this.invokeWrite(
      signer,
      adminAddress,
      "set_governance_policy",
      [policyScVal],
      () => undefined
    );
  }

  public async setRegistrationMode(
    signer: TxSigner,
    adminAddress: string,
    openRegistration: boolean
  ): Promise<TxExecutionResult<void>> {
    return this.invokeWrite(
      signer,
      adminAddress,
      "set_registration_mode",
      [nativeToScVal(openRegistration, { type: "bool" })],
      () => undefined
    );
  }

  public async whitelistMember(
    signer: TxSigner,
    adminAddress: string,
    memberAddress: string,
    allowed = true
  ): Promise<TxExecutionResult<void>> {
    return this.invokeWrite(
      signer,
      adminAddress,
      "whitelist_member",
      [
        new Address(memberAddress).toScVal(),
        nativeToScVal(allowed, { type: "bool" }),
      ],
      () => undefined
    );
  }

  public async registerCommitment(
    signer: TxSigner,
    callerAddress: string,
    commitment: bigint
  ): Promise<TxExecutionResult<number>> {
    if (commitment <= 0n || commitment >= BN254_FR_MODULUS) {
      throw new RangeError(
        "Commitment must be a strictly positive canonical BN254 Fr scalar"
      );
    }
    return this.invokeWrite(
      signer,
      callerAddress,
      "register_commitment",
      [
        new Address(callerAddress).toScVal(),
        nativeToScVal(commitment, { type: "u256" }),
      ],
      Number
    );
  }

  public async fundTreasury(
    signer: TxSigner,
    funderAddress: string,
    amountStroops: bigint
  ): Promise<TxExecutionResult<TreasurySummaryView>> {
    assertNonNegativeI128(amountStroops, "amountStroops");
    if (amountStroops <= 0n) {
      throw new RangeError("Treasury funding amountStroops must be > 0");
    }
    return this.invokeWrite(
      signer,
      funderAddress,
      "fund_treasury",
      [
        new Address(funderAddress).toScVal(),
        nativeToScVal(amountStroops, { type: "i128" }),
      ],
      (raw) => {
        const obj = raw as Record<string, unknown>;
        return {
          token: String(obj["token"]),
          totalBalance: toBigIntStrict(
            obj["total_balance"],
            "treasury.total_balance"
          ),
          reservedAmount: toBigIntStrict(
            obj["reserved_amount"],
            "treasury.reserved_amount"
          ),
          availableAmount: toBigIntStrict(
            obj["available_amount"],
            "treasury.available_amount"
          ),
        };
      }
    );
  }

  public async createProposal(
    signer: TxSigner,
    params: CreateProposalParams
  ): Promise<TxExecutionResult<bigint>> {
    assertNonNegativeI128(params.amountStroops, "amountStroops");
    assertU64(params.durationSecs, "durationSecs");
    assertU32(params.quorum, "quorum");

    return this.invokeWrite(
      signer,
      params.proposer,
      "create_proposal",
      [
        new Address(params.proposer).toScVal(),
        nativeToScVal(params.title, { type: "string" }),
        nativeToScVal(params.description, { type: "string" }),
        new Address(params.recipient).toScVal(),
        nativeToScVal(params.amountStroops, { type: "i128" }),
        nativeToScVal(params.durationSecs, { type: "u64" }),
        nativeToScVal(params.quorum, { type: "u32" }),
        nativeToScVal(params.allowEarlyFinalize, { type: "bool" }),
      ],
      (v) => toBigIntStrict(v, "proposal_id")
    );
  }

  public async cancelProposal(
    signer: TxSigner,
    callerAddress: string,
    proposalId: bigint
  ): Promise<TxExecutionResult<ProposalStatusLabel>> {
    assertU64(proposalId, "proposalId");
    return this.invokeWrite(
      signer,
      callerAddress,
      "cancel_proposal",
      [
        new Address(callerAddress).toScVal(),
        nativeToScVal(proposalId, { type: "u64" }),
      ],
      normalizeProposalStatus
    );
  }

  public async castVoteWithSigner(
    signer: TxSigner,
    submitterAddress: string,
    params: CastVoteParams
  ): Promise<TxExecutionResult<void>> {
    assertU64(params.proposalId, "proposalId");
    assertU32(params.voteChoice, "voteChoice");
    // Note: intentionally allows `U256` encoding of non-canonical scalars (<= 2^256-1)
    // so adversarial security test suites and the Judge Attack Lab can verify on-chain
    // contract rejection (#8 NonCanonicalFieldElement).
    const maxU256 = (1n << 256n) - 1n;
    if (params.nullifierHash < 0n || params.nullifierHash > maxU256) {
      throw new RangeError("nullifierHash out of U256 bounds");
    }
    if (params.merkleRoot < 0n || params.merkleRoot > maxU256) {
      throw new RangeError("merkleRoot out of U256 bounds");
    }

    return this.invokeWrite(
      signer,
      submitterAddress,
      "cast_vote",
      [
        nativeToScVal(params.proposalId, { type: "u64" }),
        nativeToScVal(params.nullifierHash, { type: "u256" }),
        nativeToScVal(params.voteChoice, { type: "u32" }),
        nativeToScVal(params.merkleRoot, { type: "u256" }),
        encodeProofToScVal(params.proof),
      ],
      () => undefined
    );
  }

  /**
   * Zero-Link Ephemeral Burner Relay (Stellar Testnet / Friendbot-enabled networks):
   * Validates inputs prior to funding, spawns a fresh disposable Stellar account via Friendbot,
   * and submits `cast_vote` without any signature or on-chain trace linking back to the voter's wallet.
   */
  public async castVoteViaEphemeralBurner(
    params: CastVoteParams
  ): Promise<AnonymousVoteReceipt> {
    if (this.networkPassphrase === Networks.PUBLIC) {
      throw new Error(
        "Friendbot ephemeral burner accounts are only available on Testnet; configure a sponsored fee-relayer signer on Stellar Mainnet"
      );
    }
    assertU64(params.proposalId, "proposalId");
    assertCanonicalFr(params.nullifierHash, "nullifierHash");
    assertCanonicalFr(params.merkleRoot, "merkleRoot");
    if (
      params.voteChoice !== 0 &&
      params.voteChoice !== 1 &&
      params.voteChoice !== 2
    ) {
      throw new RangeError(`Invalid voteChoice: ${String(params.voteChoice)}`);
    }
    // Validate proof byte lengths before calling Friendbot so invalid proofs never waste faucet requests.
    encodeProofToScVal(params.proof);

    if (params.proposalId <= MAX_U64) {
      // Pre-check nullifier on-chain before funding a fresh Friendbot burner account.
      const alreadyUsed = await this.hasNullifier(
        params.proposalId,
        params.nullifierHash
      );
      if (alreadyUsed) {
        throw new QuorumZeroContractError(
          "Ballot nullifier has already been spent for this proposal",
          18
        );
      }
    }

    const burner = await createEphemeralBurnerAccount(this.friendbotUrl);
    const signer = createKeypairSigner(burner);
    const res = await this.castVoteWithSigner(
      signer,
      burner.publicKey(),
      params
    );
    return {
      txHash: res.txHash,
      ledger: res.ledger,
      burnerAddress: burner.publicKey(),
    };
  }

  public async finalizeProposal(
    signer: TxSigner,
    callerAddress: string,
    proposalId: bigint
  ): Promise<TxExecutionResult<ProposalStatusLabel>> {
    assertU64(proposalId, "proposalId");
    return this.invokeWrite(
      signer,
      callerAddress,
      "finalize_proposal",
      [nativeToScVal(proposalId, { type: "u64" })],
      normalizeProposalStatus
    );
  }

  public async claimGrant(
    signer: TxSigner,
    callerAddress: string,
    proposalId: bigint
  ): Promise<TxExecutionResult<ProposalStatusLabel>> {
    assertU64(proposalId, "proposalId");
    return this.invokeWrite(
      signer,
      callerAddress,
      "claim_grant",
      [nativeToScVal(proposalId, { type: "u64" })],
      normalizeProposalStatus
    );
  }
}
