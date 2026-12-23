declare module "circomlibjs" {
  export interface PoseidonField {
    toString(element: unknown, radix?: number): string;
    toObject(element: unknown): bigint;
  }

  export interface PoseidonHasher {
    (inputs: readonly (bigint | number | string)[]): unknown;
    F: PoseidonField;
  }

  export function buildPoseidon(): Promise<PoseidonHasher>;
}

declare module "snarkjs" {
  export interface SnarkJsGroth16Proof {
    pi_a: [string, string, string];
    pi_b: [[string, string], [string, string], [string, string]];
    pi_c: [string, string, string];
    protocol: string;
    curve: string;
  }

  export interface SnarkJsVerificationKey {
    protocol: string;
    curve: string;
    nPublic: number;
    vk_alpha_1: [string, string, string];
    vk_beta_2: [[string, string], [string, string], [string, string]];
    vk_gamma_2: [[string, string], [string, string], [string, string]];
    vk_delta_2: [[string, string], [string, string], [string, string]];
    IC: Array<[string, string, string]>;
  }

  export namespace groth16 {
    export function fullProve(
      input: Record<string, string | string[] | number | number[]>,
      wasmFile: string | Uint8Array,
      zkeyFileName: string | Uint8Array
    ): Promise<{
      proof: SnarkJsGroth16Proof;
      publicSignals: string[];
    }>;

    export function verify(
      vkVerifier: SnarkJsVerificationKey,
      publicSignals: readonly string[],
      proof: SnarkJsGroth16Proof
    ): Promise<boolean>;
  }
}
