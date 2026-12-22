/**
 * AI generation settings, read from environment variables.
 *
 * Where a request is processed (the "scope"), enforced here at boot:
 *  - A bare Bedrock model ID is in-region: processed only in PLAYTEST_AI_REGION.
 *  - A Bedrock `eu.` profile is processed anywhere inside the EU.
 *  - `global.*` and non-EU Bedrock profiles (`us.`, `ap.`, ...) are refused.
 *  - `gemini:`, `nvidia:`, `opencode:` and `openrouter:` tiers call those services'
 *    own APIs with an API key. They are "external": no EU or region guarantee, and
 *    only used when the request explicitly acknowledges it (and the operator has
 *    not locked them off with PLAYTEST_AI_ALLOW_EXTERNAL=0).
 */
export type AiScope = 'in-region' | 'eu' | 'external';
export type AiProvider = 'bedrock' | 'gemini' | 'nvidia' | 'opencode' | 'openrouter';
export type ExternalProvider = Exclude<AiProvider, 'bedrock'>;
export type ApiKeys = Partial<Record<ExternalProvider, string>>;

export const PROVIDER_LABELS: Record<AiProvider, string> = {
  bedrock: 'AWS Bedrock', gemini: 'Google Gemini', nvidia: 'NVIDIA', opencode: 'OpenCode Zen', openrouter: 'OpenRouter',
};

/** Model IDs are passed to provider APIs, so only plain identifier characters are accepted. */
export const MODEL_ID_PATTERN = /^[A-Za-z0-9~][\w.\-:/@+~]{0,199}$/;

export interface ProviderSpec { envKey: string; envBase: string; defaultBase: string; }
export const EXTERNAL_PROVIDERS: Record<ExternalProvider, ProviderSpec> = {
  gemini:   { envKey: 'GEMINI_API_KEY',   envBase: 'GEMINI_BASE_URL',   defaultBase: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  nvidia:   { envKey: 'NVIDIA_API_KEY',   envBase: 'NVIDIA_BASE_URL',   defaultBase: 'https://integrate.api.nvidia.com/v1' },
  opencode: { envKey: 'OPENCODE_API_KEY', envBase: 'OPENCODE_BASE_URL', defaultBase: 'https://opencode.ai/zen/v1' },
  openrouter: { envKey: 'OPENROUTER_API_KEY', envBase: 'OPENROUTER_BASE_URL', defaultBase: 'https://openrouter.ai/api/v1' },
};

/** Base URL for a provider. Must be https (http only for localhost) so keys are never sent in clear text. */
export function baseUrlFor(provider: ExternalProvider, env: NodeJS.ProcessEnv = process.env): string {
  const spec = EXTERNAL_PROVIDERS[provider];
  const raw = (env[spec.envBase] || spec.defaultBase).replace(/\/+$/, '');
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error(`${spec.envBase} is not a valid URL`); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error(`${spec.envBase} must use https (http is allowed only for localhost)`);
  return raw;
}

export const keyFor = (provider: ExternalProvider, env: NodeJS.ProcessEnv = process.env): string | undefined =>
  env[EXTERNAL_PROVIDERS[provider].envKey]?.trim() || undefined;

export interface AiTier {
  /** As configured, e.g. "eu.anthropic.claude-haiku-5-5" or "gemini:some-model". */
  id: string;
  provider: AiProvider;
  /** The model name sent to the provider (id without any "provider:" prefix). */
  model: string;
  scope: AiScope;
  label: string;
  /** Bedrock Anthropic models get prompt-cache checkpoints and thinking disabled. */
  anthropic: boolean;
  /** [USD per 1M input tokens, USD per 1M output tokens]; null = unknown. */
  rate: [number, number] | null;
}

export interface AiConfig {
  enabled: boolean;
  region: string;
  tiers: AiTier[];
  /** Ceiling: when false, EU-wide tiers are never used, whatever the request says. */
  allowEuFallback: boolean;
  /** Ceiling: when false, external (API-key) providers are never used, whatever the request says. */
  allowExternal: boolean;
  /** Hard cap on model calls per generation, so tiers with unknown prices cannot run away. */
  maxCalls: number;
  budgetUsd: number;
  /** Per-model price overrides from PLAYTEST_AI_RATES, keyed by tier id. */
  rates: Record<string, [number, number]>;
  maxOutputTokens: number;
  maxTestsPerCall: number;
  /** The whole generation must finish within this, so the browser's request does not give up. */
  timeLimitMs: number;
  /** Longest wait for one model reply. */
  callTimeoutMs: number;
}

export const DEFAULT_TIERS = [
  'amazon.nova-lite-v1:0',
  'eu.anthropic.claude-haiku-5-5',
  'eu.anthropic.claude-sonnet-5-5',
];

// Approximate public rates, used only for the running estimate and the budget.
// Verify against the AWS pricing page and override with PLAYTEST_AI_RATES.
const DEFAULT_RATES: Record<string, [number, number]> = {
  'amazon.nova-lite-v1:0': [0.072, 0.29],
  'eu.anthropic.claude-haiku-5-5': [0.11, 0.55],
  'eu.anthropic.claude-sonnet-5-5': [2.2, 11],
};

const FORBIDDEN_PREFIX = /^(global|us|us-gov|ca|au|jp|apac|ap|in)\./i;

export function tierFor(id: string, region: string, rates: Record<string, [number, number]>): AiTier {
  const t = id.trim();
  const ext = /^(gemini|nvidia|opencode|openrouter):(.+)$/i.exec(t);
  if (ext) {
    const provider = ext[1].toLowerCase() as ExternalProvider;
    return { id: `${provider}:${ext[2]}`, provider, model: ext[2], scope: 'external', label: provider, anthropic: false, rate: rates[`${provider}:${ext[2]}`] ?? null };
  }
  if (FORBIDDEN_PREFIX.test(t)) {
    throw new Error(`PLAYTEST_AI_TIERS: "${t}" can route outside the EU. Use a bare model ID (in-region) or an "eu." profile.`);
  }
  const scope: AiScope = /^eu\./i.test(t) ? 'eu' : 'in-region';
  return {
    id: t,
    provider: 'bedrock',
    model: t,
    scope,
    label: scope === 'eu' ? 'EU' : region,
    anthropic: t.includes('anthropic.'),
    rate: rates[t] ?? null,
  };
}

export function loadAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfig {
  const enabled = env.PLAYTEST_AI !== '0';
  const region = env.PLAYTEST_AI_REGION || env.AWS_REGION || 'eu-west-2';
  if (!enabled) {
    return { enabled: false, region, tiers: [], allowEuFallback: false, allowExternal: false, maxCalls: 0, budgetUsd: 0, rates: {}, maxOutputTokens: 0, maxTestsPerCall: 0, timeLimitMs: 0, callTimeoutMs: 0 };
  }
  let rates = { ...DEFAULT_RATES };
  if (env.PLAYTEST_AI_RATES) {
    try { rates = { ...rates, ...JSON.parse(env.PLAYTEST_AI_RATES) }; }
    catch { throw new Error('PLAYTEST_AI_RATES must be JSON like {"model-id":[inputUsdPerM,outputUsdPerM]}'); }
  }
  const ids = (env.PLAYTEST_AI_TIERS ? env.PLAYTEST_AI_TIERS.split(',') : DEFAULT_TIERS).map((s) => s.trim()).filter(Boolean);
  if (ids.length === 0) throw new Error('PLAYTEST_AI_TIERS must list at least one model');
  const tiers = ids.map((id) => tierFor(id, region, rates));
  for (const t of tiers) if (t.provider !== 'bedrock') baseUrlFor(t.provider, env);   // validate early
  for (const p of Object.keys(EXTERNAL_PROVIDERS) as ExternalProvider[]) baseUrlFor(p, env);
  const num = (v: string | undefined, d: number) => (v !== undefined && Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    enabled: true,
    region,
    tiers,
    allowEuFallback: env.PLAYTEST_AI_ALLOW_EU_FALLBACK !== '0',
    allowExternal: env.PLAYTEST_AI_ALLOW_EXTERNAL !== '0',
    maxCalls: Math.max(1, num(env.PLAYTEST_AI_MAX_CALLS, 20)),
    budgetUsd: num(env.PLAYTEST_AI_BUDGET_USD, 0.5),
    rates,
    maxOutputTokens: Math.max(256, num(env.PLAYTEST_AI_MAX_OUTPUT_TOKENS, 4096)),
    maxTestsPerCall: Math.max(1, num(env.PLAYTEST_AI_MAX_TESTS, 6)),
    timeLimitMs: Math.min(280, Math.max(30, num(env.PLAYTEST_AI_TIME_LIMIT_SEC, 270))) * 1000,
    callTimeoutMs: Math.max(10, num(env.PLAYTEST_AI_CALL_TIMEOUT_SEC, 90)) * 1000,
  };
}

/** Builds a tier from a UI/API selection ({provider, model}). Throws a readable error if it is not allowed. */
export function buildTier(provider: AiProvider, model: string, region: string, rates: Record<string, [number, number]>): AiTier {
  const m = (model ?? '').trim();
  if (!MODEL_ID_PATTERN.test(m)) throw new Error(`Invalid model ID "${m.slice(0, 40)}"`);
  return provider === 'bedrock' ? tierFor(m, region, rates) : tierFor(`${provider}:${m}`, region, rates);
}
