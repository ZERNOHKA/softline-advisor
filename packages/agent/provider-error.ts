export class AgentError extends Error {
  constructor(
    public code: string,
    public status = 503,
    public attempts = 0,
    public timing?: ProviderTiming,
    public schemaIssues?: string[],
  ) {
    super(code);
  }
}
export type ProviderTiming = {
  queueMs: number;
  headersMs: number;
  bodyMs: number;
  decodeMs: number;
  backoffMs: number;
};
