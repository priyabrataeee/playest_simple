import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import type { GeneratedTest } from '../generate/builders';
import {
  AiConfig, AiProvider, AiScope, AiTier, ApiKeys, baseUrlFor, buildTier, EXTERNAL_PROVIDERS, ExternalProvider, keyFor,
  loadAiConfig, PROVIDER_LABELS,
} from './ai.config';
import { listProviderModels, ModelInfo } from './models';
import type { PageCatalog } from './catalog';
import { renderCatalogs } from './catalog';
import { generateTail, pagesBlock, PROMPT_VERSION, repairTail, SYSTEM_PROMPT } from './prompt';
import { TOOL_NAME, TOOL_SCHEMA } from './schema';
import { OpenAiCompatTransport, RoutingTransport } from './openai.transport';
import { BedrockTransport, LlmTransport } from './transport';
import { newTestId, Rejected, RawStep, validateAiTests, ValidateCtx, ValidTest } from './validate';

export interface AiTierReport {
  id: string; scope: AiScope; calls: number;
  inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number;
  estCostUsd: number | null;
}

export interface AiReport {
  used: boolean;
  goal?: string;
  testsAdded: number;
  addedByScope: { inRegion: number; eu: number; external: number };
  aiTests: { name: string; tierId: string; scope: AiScope; page: string }[];
  rejected: Rejected[];
  dropped: { name: string; reason: string }[];
  cacheHits: number;
  tiers: AiTierReport[];
  estCostUsd: number;
  budgetUsd: number;
  budgetReached: boolean;
}

export interface EnhanceInput {
  pages: PageCatalog[];
  origin: string;
  existing: GeneratedTest[];
  goal?: string;
  allowSideEffects: boolean;
  allowEuFallback: boolean;
  allowExternal: boolean;
  /** Models chosen for this request (already validated by resolveTiers). Defaults to the configured cascade. */
  tiers?: AiTier[];
  /** API keys supplied for this request only. */
  apiKeys?: ApiKeys;
  envVars: Record<string, string>;
  notes: string[];
  /** Runs a test once; returns a failure reason, or null if it passed. */
  verify: (g: GeneratedTest) => Promise<string | null>;
}

interface CachedTest { name: string; raw: RawStep[]; tierId: string; }
const CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_MAX = 50;
const FATAL_ERRORS = new Set(['AccessDeniedException', 'ResourceNotFoundException', 'ValidationException']);
const strip = (n: string) => n.replace(/^\[AI\] /, '');

@Injectable()
export class AiService {
  private readonly logger = new Logger('AiService');
  config: AiConfig = loadAiConfig();
  private transport: LlmTransport | null = this.config.enabled
    ? new RoutingTransport(new BedrockTransport(this.config.region), new OpenAiCompatTransport())
    : null;
  private readonly cache = new Map<string, { at: number; tests: CachedTest[] }>();
  private fetchFn: any = (globalThis as any).fetch;
  /** Published prices (OpenRouter) keyed by tier id, USD per million tokens [input, output]. */
  private readonly pricing = new Map<string, [number, number]>();

  /** Test hook: replace the settings, the model transport and the HTTP client. */
  configure(config: AiConfig, transport: LlmTransport | null, fetchFn?: any) {
    this.config = config; this.transport = transport; this.cache.clear(); this.pricing.clear();
    if (fetchFn) this.fetchFn = fetchFn;
  }

  get enabled(): boolean { return this.config.enabled && !!this.transport; }

  /** Tiers allowed for this request: the operator's ceilings AND the request's own opt-ins must both permit them. */
  tiersFor(allowEuFallback: boolean, allowExternal = false, base: AiTier[] = this.config.tiers): AiTier[] {
    const euOk = this.config.allowEuFallback && allowEuFallback;
    const extOk = this.config.allowExternal && allowExternal;
    return base.filter((t) => t.scope === 'in-region' || (t.scope === 'eu' && euOk) || (t.scope === 'external' && extOk));
  }

  async status(probe = false) {
    const c = this.config;
    if (!this.enabled) return { enabled: false };
    let credentials: 'ok' | 'missing' = 'ok';
    let credentialsError: string | undefined;
    if (c.tiers.some((t) => t.provider === 'bedrock')) {
      try { await this.transport!.checkCredentials(); }
      catch (err: any) { credentials = 'missing'; credentialsError = String(err?.message || err); }
    }
    // Only whether a server-side key exists is ever reported, never a key.
    const providers = [
      { provider: 'bedrock' as AiProvider, label: PROVIDER_LABELS.bedrock, external: false, serverKey: credentials === 'ok' },
      ...(Object.keys(EXTERNAL_PROVIDERS) as ExternalProvider[]).map((p) => ({
        provider: p as AiProvider, label: PROVIDER_LABELS[p], external: true, serverKey: !!keyFor(p),
        keyVariable: EXTERNAL_PROVIDERS[p].envKey, baseUrl: baseUrlFor(p),
      })),
    ];
    const out: any = {
      enabled: true, region: c.region, allowEuFallback: c.allowEuFallback, allowExternal: c.allowExternal, budgetUsd: c.budgetUsd,
      tiers: c.tiers.map((t) => ({ id: t.id, provider: t.provider, model: t.model, scope: t.scope, label: t.label })),
      credentials, ...(credentialsError ? { credentialsError } : {}),
      providers,
    };
    if (probe) {
      out.probe = [];
      for (const t of c.tiers) {
        if (t.scope === 'external' && (!c.allowExternal || !keyFor(t.provider as ExternalProvider))) { out.probe.push({ id: t.id, ok: false, error: !c.allowExternal ? 'skipped: external providers are disabled (PLAYTEST_AI_ALLOW_EXTERNAL=0)' : 'skipped: no server-side API key' }); continue; }
        if (t.provider === 'bedrock' && credentials !== 'ok') { out.probe.push({ id: t.id, ok: false, error: 'skipped: no AWS credentials' }); continue; }
        try {
          await this.transport!.invoke({ tier: t, system: 'Call the tool.', prefix: 'ping', tail: 'Call the tool with an empty tests array.', tool: { name: TOOL_NAME, description: 'Emit tests', schema: TOOL_SCHEMA }, maxTokens: 64 });
          out.probe.push({ id: t.id, ok: true });
        } catch (err: any) { out.probe.push({ id: t.id, ok: false, error: `${err?.name ?? 'Error'}: ${String(err?.message || err).slice(0, 200)}` }); }
      }
    }
    return out;
  }

  /** Models and keys chosen in the UI. Fails fast, with a readable message, if anything is not allowed. */
  async resolveTiers(
    requested: { provider: AiProvider; model: string }[] | undefined, keys: ApiKeys | undefined, allowExternal: boolean,
  ): Promise<AiTier[] | undefined> {
    if (!requested || requested.length === 0) return undefined;
    if (requested.length > 6) throw new Error('At most 6 models can be selected.');
    if (requested.some((r) => r.provider === 'openrouter') && !this.pricing.size) {
      try { await this.listModels('openrouter'); } catch { /* prices are optional */ }
    }
    const tiers = requested.map((r) => {
      const t = buildTier(r.provider, r.model, this.config.region, this.config.rates);
      if (!t.rate && this.pricing.has(t.id)) t.rate = this.pricing.get(t.id)!;
      return t;
    });
    const ext = tiers.filter((t) => t.scope === 'external');
    if (ext.length) {
      if (!this.config.allowExternal) throw new Error('External providers are disabled on this backend (PLAYTEST_AI_ALLOW_EXTERNAL=0).');
      if (!allowExternal) throw new Error('External providers were selected but not acknowledged: tick the box confirming page content may be sent to them.');
      for (const t of ext) {
        const p = t.provider as ExternalProvider;
        if (!keys?.[p] && !keyFor(p)) throw new Error(`No API key for ${PROVIDER_LABELS[p]}. Enter one, or set ${EXTERNAL_PROVIDERS[p].envKey} on the server.`);
      }
    }
    return tiers;
  }

  /** Models a provider offers, for the UI dropdown. The key is used for this call only. */
  async listModels(provider: AiProvider, apiKey?: string): Promise<{ models: ModelInfo[]; error?: string }> {
    if (provider === 'bedrock') return { models: this.config.tiers.filter((t) => t.provider === 'bedrock').map((t) => ({ id: t.model })) };
    const res = await listProviderModels(provider, apiKey, process.env, this.fetchFn);
    if (provider === 'openrouter') {
      for (const m of res.models) if (m.inputPerM !== undefined && m.outputPerM !== undefined) this.pricing.set(`openrouter:${m.id}`, [m.inputPerM, m.outputPerM]);
    }
    return res;
  }

  // ── Cascade ────────────────────────────────────────────────────────────────
  async enhance(input: EnhanceInput): Promise<{ tests: GeneratedTest[]; report: AiReport }> {
    const tiers = this.tiersFor(input.allowEuFallback, input.allowExternal, input.tiers);
    const rep = this.newReport(input.goal, input.tiers ?? this.config.tiers);
    const out: GeneratedTest[] = [];
    if (tiers.length === 0) {
      input.notes.push('AI skipped: no model is allowed for this request (in-region model missing, or EU / external models not permitted).');
      return { tests: out, report: rep };
    }
    rep.used = true;
    const disabled = new Set<string>();
    const units = input.goal ? [input.pages] : input.pages.map((p) => [p]);
    for (const pages of units) {
      if (rep.budgetReached) break;
      out.push(...await this.runUnit(pages, tiers, disabled, input, rep, input.apiKeys ?? {}));
    }
    rep.estCostUsd = round(rep.tiers.reduce((s, t) => s + (t.estCostUsd ?? 0), 0));
    return { tests: out, report: rep };
  }

  private async runUnit(
    pages: PageCatalog[], tiers: AiTier[], disabled: Set<string>, input: EnhanceInput, rep: AiReport, keys: ApiKeys,
  ): Promise<GeneratedTest[]> {
    const entries = new Map(pages.flatMap((p) => p.entries.map((e) => [e.ref, e] as const)));
    const pagePaths: string[] = [];
    input.pages.forEach((p) => { pagePaths[p.index] = p.path; });
    const vc: ValidateCtx = {
      entries, pagePaths, origin: input.origin, allowSideEffects: input.allowSideEffects,
      envVars: input.envVars, maxTests: this.config.maxTestsPerCall,
    };
    const paths = new Set(pages.map((p) => p.path));
    const existing = input.existing.filter((g) => input.goal || paths.has(g.page)).map((g) => g.test.name);
    const prefix = pagesBlock(renderCatalogs(pages), existing);
    const key = createHash('sha1').update(JSON.stringify([PROMPT_VERSION, tiers.map((t) => t.id), prefix, input.goal ?? '', input.allowSideEffects, vc.maxTests])).digest('hex');

    const kept: { t: ValidTest; tier: AiTier }[] = [];
    const tierById = (id: string) => tiers.find((t) => t.id === id) ?? tiers[0];
    const verify = (t: ValidTest) => input.verify(toGenerated(t));

    // Cache: reuse earlier model output for an identical page, but re-verify it.
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      rep.cacheHits++;
      const v = validateAiTests({ tests: hit.tests.map((c) => ({ name: c.name, steps: c.raw })) }, vc);
      for (const t of v.tests) {
        if (!(await verify(t))) kept.push({ t, tier: tierById(hit.tests.find((c) => `[AI] ${c.name}` === t.name)?.tierId ?? tiers[0].id) });
      }
      return this.finish(kept, key, rep);
    }

    // 1. Generate, trying the next tier only if a call itself fails.
    let genIdx = -1; let resp: unknown = null;
    for (let i = 0; i < tiers.length && resp === null; i++) {
      if (disabled.has(tiers[i].id)) continue;
      resp = await this.call(tiers[i], prefix, generateTail({ goal: input.goal, allowSideEffects: input.allowSideEffects, maxTests: vc.maxTests }), disabled, input.notes, rep, keys);
      if (resp !== null) genIdx = i;
      if (rep.budgetReached) break;
    }
    if (resp === null) return [];

    const v = validateAiTests(resp, vc);
    rep.rejected.push(...v.rejected);
    let failures: { t: ValidTest; error: string }[] = [];
    for (const t of v.tests) {
      const err = await verify(t);
      if (err) failures.push({ t, error: err }); else kept.push({ t, tier: tiers[genIdx] });
    }

    // 2. Repair failures: one attempt per tier, cheapest first.
    for (let i = genIdx; i < tiers.length && failures.length > 0; i++) {
      if (disabled.has(tiers[i].id)) continue;
      if (rep.budgetReached) break;
      const r = await this.call(tiers[i], prefix, repairTail(failures.map((f) => ({ name: strip(f.t.name), steps: f.t.raw, error: f.error })), input.allowSideEffects), disabled, input.notes, rep, keys);
      if (r === null) continue;
      const rv = validateAiTests(r, { ...vc, maxTests: failures.length });
      rep.rejected.push(...rv.rejected);
      const byName = new Map(failures.map((f) => [strip(f.t.name), f]));
      const next: typeof failures = [];
      for (const nt of rv.tests) {
        const orig = byName.get(strip(nt.name));
        if (!orig) continue;
        byName.delete(strip(nt.name));
        const err = await verify(nt);
        if (err) next.push({ t: nt, error: err }); else kept.push({ t: nt, tier: tiers[i] });
      }
      failures = [...next, ...byName.values()];
    }
    for (const f of failures) rep.dropped.push({ name: f.t.name, reason: f.error });

    return this.finish(kept, key, rep);
  }

  private finish(kept: { t: ValidTest; tier: AiTier }[], key: string, rep: AiReport): GeneratedTest[] {
    for (const k of kept) {
      rep.testsAdded++;
      if (k.tier.scope === 'eu') rep.addedByScope.eu++; else if (k.tier.scope === 'external') rep.addedByScope.external++; else rep.addedByScope.inRegion++;
      rep.aiTests.push({ name: k.t.name, tierId: k.tier.id, scope: k.tier.scope, page: k.t.page });
    }
    if (kept.length) {
      if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(key, { at: Date.now(), tests: kept.map((k) => ({ name: strip(k.t.name), raw: k.t.raw, tierId: k.tier.id })) });
    }
    return kept.map((k) => toGenerated(k.t));
  }

  /** One model call. Returns the tool input (or JSON from text), or null on any failure. */
  private async call(
    tier: AiTier, prefix: string, tail: string, disabled: Set<string>, notes: string[], rep: AiReport, keys: ApiKeys,
  ): Promise<unknown | null> {
    const cost = rep.tiers.reduce((s, t) => s + (t.estCostUsd ?? 0), 0);
    const calls = rep.tiers.reduce((s, t) => s + t.calls, 0);
    if ((this.config.budgetUsd > 0 && cost >= this.config.budgetUsd) || calls >= this.config.maxCalls) {
      if (!rep.budgetReached) notes.push(calls >= this.config.maxCalls
        ? `AI call limit of ${this.config.maxCalls} reached; no further model calls were made.`
        : `AI budget of $${this.config.budgetUsd} reached; no further model calls were made.`);
      rep.budgetReached = true;
      return null;
    }
    const tr = rep.tiers.find((t) => t.id === tier.id)!;
    try {
      const res = await this.transport!.invoke({
        tier, system: SYSTEM_PROMPT, prefix, tail,
        tool: { name: TOOL_NAME, description: 'Emit the test cases.', schema: TOOL_SCHEMA },
        maxTokens: this.config.maxOutputTokens,
        apiKey: tier.provider === 'bedrock' ? undefined : keys[tier.provider as ExternalProvider],
      });
      tr.calls++;
      tr.inputTokens += res.usage.inputTokens; tr.outputTokens += res.usage.outputTokens;
      tr.cacheReadTokens += res.usage.cacheReadTokens; tr.cacheWriteTokens += res.usage.cacheWriteTokens;
      if (tier.rate) {
        const [ri, ro] = tier.rate;
        tr.estCostUsd = round((tr.estCostUsd ?? 0) + (res.usage.inputTokens * ri + res.usage.outputTokens * ro
          + res.usage.cacheReadTokens * ri * 0.1 + res.usage.cacheWriteTokens * ri * 1.25) / 1e6);
      }
      if (res.toolInput !== undefined) return res.toolInput;
      const j = extractJson(res.text);
      if (j !== null) return j;
      notes.push(`${tier.id} returned no usable output.`);
      return null;
    } catch (err: any) {
      const name = err?.name ?? 'Error';
      if (FATAL_ERRORS.has(name)) disabled.add(tier.id);
      const msg = redact(String(err?.message || err).slice(0, 160), Object.values(keys));
      notes.push(`${tier.id} call failed (${name}): ${msg}${FATAL_ERRORS.has(name) ? ' — skipping this model for the rest of the run.' : ''}`);
      this.logger.warn(`${tier.id}: ${name}`);
      return null;
    }
  }

  private newReport(goal: string | undefined, tiers: AiTier[]): AiReport {
    return {
      used: false, goal, testsAdded: 0, addedByScope: { inRegion: 0, eu: 0, external: 0 }, aiTests: [], rejected: [], dropped: [],
      cacheHits: 0, estCostUsd: 0, budgetUsd: this.config.budgetUsd, budgetReached: false,
      tiers: tiers.map((t) => ({
        id: t.id, scope: t.scope, calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
        estCostUsd: t.rate ? 0 : null,
      })),
    };
  }
}

/** Removes any API key from text that might be shown to the user. */
function redact(text: string, keys: (string | undefined)[]): string {
  let out = text;
  for (const k of keys) if (k) out = out.split(k).join('***');
  return out;
}

function toGenerated(t: ValidTest): GeneratedTest {
  return { page: t.page, test: { id: newTestId(t.name), name: t.name, steps: t.steps } };
}
function round(n: number) { return Math.round(n * 1e6) / 1e6; }
function extractJson(text: string): unknown | null {
  const a = text.indexOf('{'); const b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(text.slice(a, b + 1)); } catch { return null; }
}
