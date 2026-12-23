import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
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
};

const READ_ONLY_SOURCE =
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

export type ProposalStatusLabel = "Active" | "Executed" | "Defeated";

export interface DaoConfigView {
  admin: string;
  token: string;
  domainId: bigint;
  openRegistration: boolean;
  memberCount: number;
  currentRoot: bigint;
  proposalCount: bigint;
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

  constructor(message: string, code: number | null = null) {
    const resolvedName =
      code !== null
        ? (QUORUM_ZERO_ERROR_MAP[code] ?? `ContractError#${code}`)
        : "SimulationFailed";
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
  return Number.parseInt(match[1], 10);
}

export function encodeProofToScVal(proof: SorobanGroth16Proof): xdr.ScVal {
  // Soroban #[contracttype] struct fields are encoded as ScMap sorted lexicographically: a, b, c.
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("a"),
      val: xdr.ScVal.scvBytes(Buffer.from(proof.a)),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("b"),
      val: xdr.ScVal.scvBytes(Buffer.from(proof.b)),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("c"),
      val: xdr.ScVal.scvBytes(Buffer.from(proof.c)),
    }),
  ]);
}

function normalizeProposalStatus(raw: unknown): ProposalStatusLabel {
  if (raw === 1 || raw === "Executed" || (Array.isArray(raw) && raw[0] === "Executed")) {
    return "Executed";
  }
  if (raw === 2 || raw === "Defeated" || (Array.isArray(raw) && raw[0] === "Defeated")) {
    return "Defeated";
  }
  return "Active";
}

function toBigInt(val: unknown): bigint {
  if (typeof val === "bigint") return val;
  if (typeof val === "number") return BigInt(val);
  if (typeof val === "string") return BigInt(val);
  return 0n;
}

export async function fundWithFriendbot(
  publicKey: string,
  friendbotUrl = TESTNET_FRIENDBOT_URL
): Promise<void> {
  const url = `${friendbotUrl}?addr=${encodeURIComponent(publicKey)}`;
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    // Friendbot returns 400 if account already exists, which is safe to ignore if funded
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

export interface CastVoteParams {
  proposalId: bigint;
  nullifierHash: bigint;
  voteChoice: VoteChoiceValue | number;
  merkleRoot: bigint;
  proof: SorobanGroth16Proof;
}

export class QuorumZeroClient {
  public readonly contractId: string;
  public readonly rpcUrl: string;
  public readonly networkPassphrase: string;
  public readonly friendbotUrl: string;
  public readonly server: rpc.Server;
  private readonly contract: Contract;

  constructor(options: QuorumZeroClientOptions) {
    this.contractId = options.contractId;
    this.rpcUrl = options.rpcUrl ?? TESTNET_RPC_URL;
    this.networkPassphrase = options.networkPassphrase ?? Networks.TESTNET;
    this.friendbotUrl = options.friendbotUrl ?? TESTNET_FRIENDBOT_URL;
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
      const code = extractContractErrorCode(sim.error);
      throw new QuorumZeroContractError(sim.error, code);
    }
    const retval = sim.result?.retval;
    if (!retval) {
      throw new QuorumZeroContractError(
        `Empty simulation result for ${method}`
      );
    }
    return transform(scValToNative(retval));
  }

  private async invokeWrite<T>(
    signer: TxSigner,
    sourceAddress: string,
    method: string,
    args: xdr.ScVal[],
    transform: (native: unknown) => T = (v) => v as T
  ): Promise<TxExecutionResult<T>> {
    const account = await this.server.getAccount(sourceAddress);
    const tx = new TransactionBuilder(account, {
      fee: "100000", // 0.01 XLM max inclusion fee cushion
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(60)
      .build();

    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const code = extractContractErrorCode(sim.error);
      throw new QuorumZeroContractError(sim.error, code);
    }

    const assembled = rpc.assembleTransaction(tx, sim).build();
    const signedXdr = await signer(assembled.toXDR(), this.networkPassphrase);
    const signedTx = TransactionBuilder.fromXDR(
      signedXdr,
      this.networkPassphrase
    );

    const sendResp = await this.server.sendTransaction(signedTx);
    if (sendResp.status === "ERROR") {
      throw new QuorumZeroContractError(
        `Transaction rejected by RPC (${sendResp.status})`
      );
    }

    let attempts = 0;
    while (attempts < 40) {
      const txResp = await this.server.getTransaction(sendResp.hash);
      if (txResp.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        const nativeVal = txResp.returnValue
          ? scValToNative(txResp.returnValue)
          : undefined;
        return {
          txHash: sendResp.hash,
          ledger: txResp.ledger,
          returnValue: transform(nativeVal),
        };
      }
      if (txResp.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new QuorumZeroContractError(
          `Transaction failed on-chain (tx=${sendResp.hash})`
        );
      }
      attempts++;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }

    throw new QuorumZeroContractError(
      `Timed out waiting for transaction confirmation (${sendResp.hash})`
    );
  }

  // --- Read-Only Views ---

  public async getConfig(): Promise<DaoConfigView> {
    return this.simulateRead("get_config", [], (raw) => {
      const obj = raw as Record<string, unknown>;
      return {
        admin: String(obj["admin"]),
        token: String(obj["token"]),
        domainId: toBigInt(obj["domain_id"]),
        openRegistration: Boolean(obj["open_registration"]),
        memberCount: Number(obj["member_count"]),
        currentRoot: toBigInt(obj["current_root"]),
        proposalCount: toBigInt(obj["proposal_count"]),
      };
    });
  }

  public async getRoot(): Promise<bigint> {
    return this.simulateRead("get_root", [], toBigInt);
  }

  public async getLeafCount(): Promise<number> {
    return this.simulateRead("get_leaf_count", [], Number);
  }

  public async getLeavesPage(start: number, limit: number): Promise<bigint[]> {
    return this.simulateRead(
      "get_leaves",
      [
        nativeToScVal(start, { type: "u32" }),
        nativeToScVal(limit, { type: "u32" }),
      ],
      (raw) => (Array.isArray(raw) ? raw.map(toBigInt) : [])
    );
  }

  public async getAllLeaves(): Promise<bigint[]> {
    const total = await this.getLeafCount();
    const all: bigint[] = [];
    const pageSize = 200;
    for (let start = 0; start < total; start += pageSize) {
      const chunk = await this.getLeavesPage(start, pageSize);
      all.push(...chunk);
    }
    return all;
  }

  public async isKnownRoot(root: bigint): Promise<boolean> {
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

  public async hasNullifier(
    proposalId: bigint,
    nullifierHash: bigint
  ): Promise<boolean> {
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
        totalBalance: toBigInt(obj["total_balance"]),
        reservedAmount: toBigInt(obj["reserved_amount"]),
        availableAmount: toBigInt(obj["available_amount"]),
      };
    });
  }

  public async getProposal(proposalId: bigint): Promise<ProposalView> {
    return this.simulateRead(
      "get_proposal",
      [nativeToScVal(proposalId, { type: "u64" })],
      (raw) => {
        const obj = raw as Record<string, unknown>;
        return {
          id: toBigInt(obj["id"]),
          proposer: String(obj["proposer"]),
          title: String(obj["title"]),
          description: String(obj["description"]),
          recipient: String(obj["recipient"]),
          amount: toBigInt(obj["amount"]),
          externalNullifier: toBigInt(obj["external_nullifier"]),
          snapshotRoot: toBigInt(obj["snapshot_root"]),
          createdAt: toBigInt(obj["created_at"]),
          deadline: toBigInt(obj["deadline"]),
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

  public async listProposals(): Promise<ProposalView[]> {
    const count = await this.simulateRead("proposal_count", [], Number);
    const items: ProposalView[] = [];
    for (let id = count; id >= 1; id--) {
      items.push(await this.getProposal(BigInt(id)));
    }
    return items;
  }

  // --- State-Mutating Transactions ---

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
      [new Address(memberAddress).toScVal(), nativeToScVal(allowed)],
      () => undefined
    );
  }

  public async registerCommitment(
    signer: TxSigner,
    callerAddress: string,
    commitment: bigint
  ): Promise<TxExecutionResult<number>> {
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
          totalBalance: toBigInt(obj["total_balance"]),
          reservedAmount: toBigInt(obj["reserved_amount"]),
          availableAmount: toBigInt(obj["available_amount"]),
        };
      }
    );
  }

  public async createProposal(
    signer: TxSigner,
    params: CreateProposalParams
  ): Promise<TxExecutionResult<bigint>> {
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
      toBigInt
    );
  }

  public async castVoteWithSigner(
    signer: TxSigner,
    submitterAddress: string,
    params: CastVoteParams
  ): Promise<TxExecutionResult<void>> {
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
   * Zero-Link Ephemeral Burner Relay:
   * Spawns a fresh disposable Stellar account funded via Friendbot and submits `cast_vote`
   * without any signature or on-chain trace linking back to the voter's identity wallet.
   */
  public async castVoteViaEphemeralBurner(
    params: CastVoteParams
  ): Promise<AnonymousVoteReceipt> {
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
    return this.invokeWrite(
      signer,
      callerAddress,
      "finalize_proposal",
      [nativeToScVal(proposalId, { type: "u64" })],
      normalizeProposalStatus
    );
  }
}
