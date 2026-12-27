import { assertCanonicalFr, poseidonHash2 } from "./poseidon.js";

export const TREE_DEPTH = 12;
export const MAX_TREE_DEPTH = 30;
export const MAX_LEAVES = 1 << TREE_DEPTH; // 4,096

export interface MerkleWitness {
  root: bigint;
  leaf: bigint;
  leafIndex: number;
  pathElements: bigint[];
  pathIndices: number[];
}

export interface IncrementalMerkleTree {
  readonly depth: number;
  readonly leaves: readonly bigint[];
  readonly zeroHashes: readonly bigint[];
  readonly root: bigint;
  findLeafIndex(commitment: bigint): number;
  generateWitness(leafIndex: number): MerkleWitness;
}

/**
 * Reconstructs the exact depth-12 incremental Poseidon(2) Merkle tree maintained
 * on-chain by `QuorumZeroContract` (`merkle.rs`) from the ordered leaf list returned
 * by `get_leaves()`. Uses sparse per-level maps so hashing stays `O(N * depth)`
 * instead of `O(2^depth)`.
 */
export async function buildMerkleTree(
  leaves: readonly bigint[],
  depth = TREE_DEPTH
): Promise<IncrementalMerkleTree> {
  if (!Number.isInteger(depth) || depth < 1 || depth > MAX_TREE_DEPTH) {
    throw new RangeError(
      `Invalid Merkle tree depth ${depth}: must be an integer between 1 and ${MAX_TREE_DEPTH}`
    );
  }

  const capacity = 2 ** depth;
  if (leaves.length > capacity) {
    throw new RangeError(`Leaf count ${leaves.length} exceeds tree capacity ${capacity}`);
  }

  const zeroHashes: bigint[] = [0n];
  for (let lvl = 0; lvl < depth; lvl++) {
    const prev = zeroHashes[lvl]!;
    zeroHashes.push(await poseidonHash2(prev, prev));
  }

  const seenCommitments = new Set<bigint>();
  const levels: Array<Map<number, bigint>> = [];
  let currentLevel = new Map<number, bigint>();

  leaves.forEach((leaf, idx) => {
    assertCanonicalFr(leaf, `leaf[${idx}]`);
    if (leaf === 0n) {
      throw new RangeError(`Zero commitment is forbidden at leaf[${idx}]`);
    }
    if (seenCommitments.has(leaf)) {
      throw new Error(`Duplicate leaf commitment detected at leaf[${idx}]`);
    }
    seenCommitments.add(leaf);
    currentLevel.set(idx, leaf);
  });
  levels.push(currentLevel);

  for (let lvl = 0; lvl < depth; lvl++) {
    const nextLevel = new Map<number, bigint>();
    const parentIndices = new Set<number>();
    for (const childIdx of currentLevel.keys()) {
      parentIndices.add(Math.floor(childIdx / 2));
    }
    const zeroVal = zeroHashes[lvl]!;
    for (const pIdx of parentIndices) {
      const left = currentLevel.get(pIdx * 2) ?? zeroVal;
      const right = currentLevel.get(pIdx * 2 + 1) ?? zeroVal;
      nextLevel.set(pIdx, await poseidonHash2(left, right));
    }
    currentLevel = nextLevel;
    levels.push(currentLevel);
  }

  const root = currentLevel.get(0) ?? zeroHashes[depth]!;
  const frozenLeaves = Object.freeze([...leaves]);
  const frozenZeroes = Object.freeze([...zeroHashes]);

  return {
    depth,
    leaves: frozenLeaves,
    zeroHashes: frozenZeroes,
    root,
    findLeafIndex(commitment: bigint): number {
      return frozenLeaves.findIndex((l) => l === commitment);
    },
    generateWitness(leafIndex: number): MerkleWitness {
      if (
        !Number.isInteger(leafIndex) ||
        leafIndex < 0 ||
        leafIndex >= frozenLeaves.length
      ) {
        throw new RangeError(
          `Leaf index ${leafIndex} out of range (0..${frozenLeaves.length - 1})`
        );
      }
      const pathElements: bigint[] = [];
      const pathIndices: number[] = [];
      let idx = leafIndex;
      for (let lvl = 0; lvl < depth; lvl++) {
        const levelMap = levels[lvl]!;
        const isRight = idx & 1;
        const sibling = levelMap.get(idx ^ 1) ?? frozenZeroes[lvl]!;
        pathIndices.push(isRight);
        pathElements.push(sibling);
        idx = Math.floor(idx / 2);
      }
      return {
        root,
        leaf: frozenLeaves[leafIndex]!,
        leafIndex,
        pathElements,
        pathIndices,
      };
    },
  };
}
