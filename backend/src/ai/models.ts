import { baseUrlFor, ExternalProvider, keyFor } from './ai.config';

export interface ModelInfo {
  id: string;
  name?: string;
  /** USD per million tokens, when the provider publishes it (OpenRouter does). */
  inputPerM?: number;
  outputPerM?: number;
  /** false when the provider says the model has no tool calling; undefined = unknown. */
  tools?: boolean;
}

type FetchFn = (url: string, init: any) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
const NOT_CHAT = /embed|rerank|whisper|tts|imagen|veo|moderation|speech|transcri|guard|safety|reward/i;
const MAX_MODELS = 600;

/**
 * Asks a provider which models it offers (GET {base}/models). The key goes only in
 * the Authorization header — never in a URL — and is removed from any error text.
 */
export async function listProviderModels(
  provider: ExternalProvider, apiKey: string | undefined, env: NodeJS.ProcessEnv, fetchFn: FetchFn, timeoutMs = 20_000,
): Promise<{ models: ModelInfo[]; error?: string }> {
  const key = apiKey || keyFor(provider, env);
  if (!key && provider !== 'openrouter') return { models: [], error: 'Enter an API key (or set it on the server) to load this provider\'s models.' };
  const scrub = (s: string) => (key ? s.split(key).join('***') : s);
  try {
    const res = await fetchFn(`${baseUrlFor(provider, env)}/models`, {
      method: 'GET',
      headers: { Accept: 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      signal: (globalThis as any).AbortSignal?.timeout?.(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = text;
      try { const j = JSON.parse(text); detail = j?.error?.message ?? j?.message ?? text; } catch { /* plain text */ }
      return { models: [], error: scrub(`HTTP ${res.status}: ${String(detail).slice(0, 200)}`) };
    }
    const j = JSON.parse(text);
    const arr: any[] = Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : [];
    const models: ModelInfo[] = [];
    for (const m of arr) {
      let id: string | undefined = typeof m === 'string' ? m : (m?.id ?? m?.name);
      if (typeof id !== 'string' || !id) continue;
      if (provider === 'gemini') id = id.replace(/^models\//, '');
      if (NOT_CHAT.test(id)) continue;
      const info: ModelInfo = { id };
      if (typeof m?.name === 'string' && m.name !== id) info.name = m.name.slice(0, 80);
      if (provider === 'openrouter') {
        const pin = Number(m?.pricing?.prompt); const pout = Number(m?.pricing?.completion);
        if (Number.isFinite(pin) && pin >= 0) info.inputPerM = round(pin * 1e6);
        if (Number.isFinite(pout) && pout >= 0) info.outputPerM = round(pout * 1e6);
        if (Array.isArray(m?.supported_parameters)) info.tools = m.supported_parameters.includes('tools');
      }
      models.push(info);
    }
    models.sort((a, b) => a.id.localeCompare(b.id));
    return { models: models.slice(0, MAX_MODELS) };
  } catch (err: any) {
    return { models: [], error: scrub(String(err?.message || err)).slice(0, 200) };
  }
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
