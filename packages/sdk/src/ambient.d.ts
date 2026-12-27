declare module "circomlibjs" {
  export function buildPoseidon(): Promise<{
    (inputs: readonly (bigint | number | string)[]): unknown;
    F: {
      toString(element: unknown, radix?: number): string;
      toObject(element: unknown): bigint;
    };
  }>;
}

declare module "snarkjs" {
  export namespace groth16 {
    export function fullProve(
      input: Record<string, string | string[] | number | number[]>,
      wasmFile: string | Uint8Array,
      zkeyFileName: string | Uint8Array
    ): Promise<{
      proof: {
        pi_a: [string, string, string];
        pi_b: [[string, string], [string, string], [string, string]];
        pi_c: [string, string, string];
        protocol: string;
        curve: string;
      };
      publicSignals: string[];
    }>;

    export function verify(
      vkVerifier: {
        protocol: string;
        curve: string;
        nPublic: number;
        vk_alpha_1: [string, string, string];
        vk_beta_2: [[string, string], [string, string], [string, string]];
        vk_gamma_2: [[string, string], [string, string], [string, string]];
        vk_delta_2: [[string, string], [string, string], [string, string]];
        IC: Array<[string, string, string]>;
      },
      publicSignals: readonly string[],
      proof: {
        pi_a: [string, string, string];
        pi_b: [[string, string], [string, string], [string, string]];
        pi_c: [string, string, string];
        protocol: string;
        curve: string;
      }
    ): Promise<boolean>;
  }
}
