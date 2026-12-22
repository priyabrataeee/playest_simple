import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import type { AiTier } from './ai.config';

export interface LlmUsage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; }

export interface LlmRequest {
  tier: AiTier;
  system: string;
  /** Stable part of the user message (cached on Anthropic models). */
  prefix: string;
  /** Variable part of the user message. */
  tail: string;
  tool: { name: string; description: string; schema: Record<string, any> };
  maxTokens: number;
  /** API key for external providers, supplied for this request only. Never logged or stored. */
  apiKey?: string;
  /** Give up on this call after this long. */
  timeoutMs?: number;
}

export interface LlmResponse { toolInput?: unknown; text: string; usage: LlmUsage; }

export interface LlmTransport {
  invoke(req: LlmRequest): Promise<LlmResponse>;
  /** Resolves AWS credentials without calling a model. */
  checkCredentials(): Promise<void>;
}

type Variant = { extras: boolean; cache: boolean };
const VARIANTS: Variant[] = [{ extras: true, cache: true }, { extras: false, cache: true }, { extras: false, cache: false }];

/** Bedrock Converse API. Falls back to simpler requests if a model rejects an optional field. */
export class BedrockTransport implements LlmTransport {
  private readonly client: { send(cmd: any, options?: any): Promise<any>; config?: any };
  private readonly working = new Map<string, Variant>();

  constructor(region: string, client?: { send(cmd: any, options?: any): Promise<any>; config?: any }) {
    this.client = client ?? new BedrockRuntimeClient({ region });
  }

  async checkCredentials(): Promise<void> {
    const creds = this.client.config?.credentials;
    if (typeof creds === 'function') await creds();
  }

  buildInput(req: LlmRequest, v: Variant): Record<string, any> {
    const cache = v.cache && req.tier.anthropic;
    const cp = { cachePoint: { type: 'default' } };
    const input: Record<string, any> = {
      modelId: req.tier.model,
      system: [{ text: req.system }, ...(cache ? [cp] : [])],
      messages: [{ role: 'user', content: [{ text: req.prefix }, ...(cache ? [cp] : []), { text: req.tail }] }],
      inferenceConfig: { maxTokens: req.maxTokens, ...(v.extras ? { temperature: 0 } : {}) },
      toolConfig: {
        tools: [{ toolSpec: { name: req.tool.name, description: req.tool.description, inputSchema: { json: req.tool.schema } } }],
      },
    };
    if (v.extras && req.tier.anthropic) input.additionalModelRequestFields = { thinking: { type: 'disabled' } };
    return input;
  }

  async invoke(req: LlmRequest): Promise<LlmResponse> {
    const known = this.working.get(req.tier.id);
    const order = known ? [known] : VARIANTS;
    let lastErr: any;
    for (const v of order) {
      try {
        const signal = req.timeoutMs ? (globalThis as any).AbortSignal.timeout(req.timeoutMs) : undefined;
        const out = await this.client.send(new ConverseCommand(this.buildInput(req, v) as any), signal ? { abortSignal: signal } : undefined);
        this.working.set(req.tier.id, v);
        return parse(out);
      } catch (err: any) {
        lastErr = err;
        if (err?.name !== 'ValidationException') throw err;   // auth, throttling, etc. are not variant problems
      }
    }
    throw lastErr;
  }
}

function parse(out: any): LlmResponse {
  const blocks: any[] = out?.output?.message?.content ?? [];
  let toolInput: unknown;
  let text = '';
  for (const b of blocks) {
    if (b.toolUse && toolInput === undefined) toolInput = b.toolUse.input;
    if (typeof b.text === 'string') text += b.text;
  }
  const u = out?.usage ?? {};
  return {
    toolInput, text,
    usage: {
      inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0,
      cacheReadTokens: u.cacheReadInputTokens ?? 0, cacheWriteTokens: u.cacheWriteInputTokens ?? 0,
    },
  };
}
