import { baseUrlFor, keyFor } from './ai.config';
import type { ExternalProvider } from './ai.config';
import type { LlmRequest, LlmResponse, LlmTransport } from './transport';

type FetchFn = (url: string, init: any) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
type Variant = { tools: boolean; extras: boolean };
const VARIANTS: Variant[] = [{ tools: true, extras: true }, { tools: true, extras: false }, { tools: false, extras: false }];

/** Error names deliberately match the Bedrock ones so the cascade treats them the same way. */
function httpError(status: number, detail: string): Error {
  const name = status === 401 || status === 403 ? 'AccessDeniedException'
    : status === 404 ? 'ResourceNotFoundException'
    : status === 400 || status === 422 ? 'ValidationException'
    : status === 429 ? 'ThrottlingException' : 'ServiceException';
  return Object.assign(new Error(`HTTP ${status}${detail ? `: ${detail}` : ''}`), { name });
}

/**
 * OpenAI-style /chat/completions client for Gemini (OpenAI-compatible endpoint),
 * NVIDIA and OpenCode Zen. API keys come from environment variables only and are
 * stripped from any error text.
 */
export class OpenAiCompatTransport implements LlmTransport {
  private readonly working = new Map<string, Variant>();

  constructor(
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly fetchFn: FetchFn = (globalThis as any).fetch,
    private readonly timeoutMs = 120_000,
  ) {}

  async checkCredentials(): Promise<void> { /* keys are checked per provider in status() */ }

  async invoke(req: LlmRequest): Promise<LlmResponse> {
    const provider = req.tier.provider as ExternalProvider;
    const key = req.apiKey || keyFor(provider, this.env);
    if (!key) throw Object.assign(new Error(`No API key available for ${provider}`), { name: 'AccessDeniedException' });
    const url = `${baseUrlFor(provider, this.env)}/chat/completions`;

    const known = this.working.get(req.tier.id);
    let lastErr: any;
    for (const v of known ? [known] : VARIANTS) {
      try {
        const out = await this.post(url, key, this.body(req, v, provider), provider, req.timeoutMs ?? this.timeoutMs);
        this.working.set(req.tier.id, v);
        return parse(out);
      } catch (err: any) {
        lastErr = err;
        if (err?.name !== 'ValidationException') throw err;
      }
    }
    throw lastErr;
  }

  private body(req: LlmRequest, v: Variant, provider: string): Record<string, any> {
    const jsonOnly = v.tools ? '' : `\n\nReply with ONLY a JSON object that matches this JSON schema, with no other text:\n${JSON.stringify(req.tool.schema)}`;
    const body: Record<string, any> = {
      model: req.tier.model,
      messages: [{ role: 'system', content: req.system }, { role: 'user', content: `${req.prefix}\n\n${req.tail}${jsonOnly}` }],
      max_tokens: req.maxTokens,
    };
    if (v.tools) body.tools = [{ type: 'function', function: { name: req.tool.name, description: req.tool.description, parameters: req.tool.schema } }];
    if (v.extras) {
      body.temperature = 0;
      if (v.tools) body.tool_choice = 'auto';
      if (provider === 'gemini') body.reasoning_effort = 'none';   // thinking tokens are billed; dropped automatically if the model rejects it
    }
    return body;
  }

  private async post(url: string, key: string, body: unknown, provider: string, timeoutMs: number): Promise<any> {
    let res;
    let text: string;
    try {
      res = await this.fetchFn(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(provider === 'openrouter' ? { 'X-Title': 'Playtest' } : {}) },
        body: JSON.stringify(body),
        signal: (globalThis as any).AbortSignal?.timeout?.(timeoutMs),
      });
      text = await res.text();
    } catch (err: any) {
      const name = /timeout|abort/i.test(`${err?.name} ${err?.message}`) ? 'TimeoutError' : 'ServiceException';
      throw Object.assign(new Error(scrub(String(err?.message || err), key)), { name });
    }
    if (!res.ok) {
      let detail = text;
      try { const j = JSON.parse(text); detail = j?.error?.message ?? j?.message ?? j?.[0]?.error?.message ?? text; } catch { /* plain text */ }
      throw httpError(res.status, scrub(String(detail).slice(0, 300), key));
    }
    try { return JSON.parse(text); } catch { throw httpError(502, 'response was not JSON'); }
  }
}

const scrub = (s: string, key: string) => (key ? s.split(key).join('***') : s);

function parse(out: any): LlmResponse {
  const msg = out?.choices?.[0]?.message ?? {};
  let toolInput: unknown;
  const args = msg.tool_calls?.[0]?.function?.arguments;
  if (typeof args === 'string') { try { toolInput = JSON.parse(args); } catch { /* fall back to text */ } }
  else if (args && typeof args === 'object') toolInput = args;
  const text = typeof msg.content === 'string' ? msg.content : Array.isArray(msg.content) ? msg.content.map((p: any) => p?.text ?? '').join('') : '';
  const u = out?.usage ?? {};
  const cached = u.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    toolInput, text,
    usage: { inputTokens: Math.max(0, (u.prompt_tokens ?? 0) - cached), outputTokens: u.completion_tokens ?? 0, cacheReadTokens: cached, cacheWriteTokens: 0 },
  };
}

/** Sends each request to the right backend: Bedrock for AWS tiers, the API-key client for the others. */
export class RoutingTransport implements LlmTransport {
  constructor(private readonly bedrock: LlmTransport, private readonly openai: LlmTransport) {}
  checkCredentials() { return this.bedrock.checkCredentials(); }
  invoke(req: LlmRequest) { return (req.tier.provider === 'bedrock' ? this.bedrock : this.openai).invoke(req); }
}
