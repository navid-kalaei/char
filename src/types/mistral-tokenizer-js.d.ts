declare module "mistral-tokenizer-js" {
  export interface MistralTokenizer {
    encode(
      prompt: string,
      add_bos_token?: boolean,
      add_preceding_space?: boolean,
      log_performance?: boolean
    ): number[];
    decode(
      tokenIds: number[],
      add_bos_token?: boolean,
      add_preceding_space?: boolean
    ): string;
  }
  const mistralTokenizer: MistralTokenizer;
  export default mistralTokenizer;
}
