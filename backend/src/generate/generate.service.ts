import { Injectable, Logger } from '@nestjs/common';
import { chromium, Browser, Page } from 'playwright';
import type { TestSuite } from '@shared/types';
import { getHandler, substituteEnv, StepExecContext } from '../runs/executor';
import { autoScrollAll, PageInventory, scanPage } from './inventory';
import { AiService, AiReport } from '../ai/ai.service';
import type { AiProvider, ApiKeys } from '../ai/ai.config';
import { buildCatalog, PageCatalog } from '../ai/catalog';
import { BLOCKED_LINK, BuildContext, buildPageTests, GeneratedTest, mkStep, Uniq } from './builders';

/**
 * Deterministic suite generator — no LLM, so nothing is invented.
 *
 *  1. Crawl: open the start URL and follow same-origin links (breadth first,
 *     capped by maxPages). Links that look like logout/delete/buy are never
 *     opened.
 *  2. Scan: read each page's real DOM (headings, links, forms, buttons ...).
 *  3. Build: turn what was seen into test cases. Every selector is checked to
 *     match exactly one element.
 *  4. Verify: run each generated test once in a fresh browser context and drop
 *     any that does not pass, so the suite you get is green on arrival.
 */

export interface GenerateOptions {
  timeoutMs?: number;
  /** Pages to crawl (1–15). Default 5. */
  maxPages?: number;
  /** Also generate tests that really submit forms. Default false. */
  includeSubmit?: boolean;
  /** Run every generated test once and drop failures. Default true. */
  verify?: boolean;
  /** Ask the AI model for extra tests after the deterministic pass. */
  ai?: boolean;
  /** Plain-English goal for the AI (e.g. "test the checkout flow"). */
  goal?: string;
  /** Allow escalation to EU-wide models when the in-region model fails. Default true. */
  allowEuFallback?: boolean;
  /** Allow external API-key providers (Gemini, NVIDIA, OpenCode). Default false: page content would leave AWS. */
  allowExternal?: boolean;
  /** Models for the AI cascade, cheapest first. Defaults to the server's configured cascade. */
  tiers?: { provider: AiProvider; model: string }[];
  /** API keys for this request only; never stored or logged. */
  apiKeys?: ApiKeys;
}

export interface GenerateReport {
  pagesScanned: string[];
  generated: number;
  kept: number;
  verified: boolean;
  dropped: { name: string; reason: string }[];
  notes: string[];
  ai?: AiReport;
}

export interface GenerateResult { suite: TestSuite; report: GenerateReport; }

const DOWNLOAD_EXT = /\.(zip|pdf|png|jpg|jpeg|gif|svg|webp|webm|mp4|mp3|wav|doc|docx|xls|xlsx|csv|tar|gz|7z|xml|json|txt|ico|css|js)$/i;
const TOTAL_BUDGET_MS = 180_000;
const VERIFY_STEP_TIMEOUT_MS = 8_000;
const MAX_LINK_TESTS_PER_PAGE = 3;

@Injectable()
export class GenerateService {
  private readonly logger = new Logger('GenerateService');

  constructor(private readonly ai: AiService) {}

  async generate(url: string, opts: GenerateOptions = {}): Promise<GenerateResult> {
    const timeoutMs = opts.timeoutMs ?? 20_000;
    const maxPages = Math.max(1, Math.min(15, opts.maxPages ?? 5));
    const includeSubmit = opts.includeSubmit ?? false;
    const verify = opts.verify ?? true;
    if (opts.ai && !this.ai.enabled) throw new Error('AI generation is disabled on this backend (PLAYTEST_AI=0).');
    const useAi = !!opts.ai;
    const aiTiers = useAi ? await this.ai.resolveTiers(opts.tiers, opts.apiKeys, opts.allowExternal ?? false) : undefined;
    const catalogs: PageCatalog[] = [];
    const deadline = Date.now() + TOTAL_BUDGET_MS;

    const ctxBuild: BuildContext = { envVars: {}, notes: [] };
    const generated: GeneratedTest[] = [];
    const scanned: string[] = [];
    let origin = '';

    const browser = await chromium.launch({ headless: true });
    try {
      // ── Crawl + scan + build ───────────────────────────────────────────
      const bctx = await browser.newContext();
      const page = await bctx.newPage();
      page.setDefaultTimeout(timeoutMs);
      page.setDefaultNavigationTimeout(timeoutMs);

      const queue: string[] = [url];
      const seen = new Set<string>();
      while (queue.length && scanned.length < maxPages && Date.now() < deadline) {
        const next = queue.shift()!;
        const key = pageKey(next);
        if (seen.has(key)) continue;
        seen.add(key);

        try {
          await page.goto(next, { timeout: timeoutMs });
          await page.waitForLoadState('networkidle', { timeout: 4_000 }).catch(() => {});
          await autoScrollAll(page).catch(() => {});
        } catch (err: any) {
          if (scanned.length === 0) throw err;           // the start URL itself must load
          ctxBuild.notes.push(`Could not open ${next}: ${String(err?.message || err).split('\n')[0]}`);
          continue;
        }

        const inv = await scanPage(page);
        if (!origin) origin = inv.origin;
        if (inv.origin !== origin) continue;              // redirected off-site
        const finalKey = pageKey(inv.finalUrl);
        if (finalKey !== key) { if (seen.has(finalKey)) continue; seen.add(finalKey); }
        scanned.push(inv.pathAndSearch);

        const uniq: Uniq = async (candidate) => {
          try { return (await page.locator(candidate).count()) === 1 ? candidate : null; }
          catch { return null; }
        };
        generated.push(...await buildPageTests(inv, uniq, { includeSubmit, maxLinkTests: MAX_LINK_TESTS_PER_PAGE }, ctxBuild));

        if (useAi) catalogs.push(await buildCatalog(inv, uniq, catalogs.length));

        for (const link of crawlTargets(inv)) if (!seen.has(pageKey(link))) queue.push(link);
      }
      await bctx.close();

      if (generated.length === 0) {
        generated.push({
          page: '/', test: {
            id: `t-smoke-${Date.now().toString(36)}`, name: 'Page reachable',
            steps: [mkStep('action', 'navigate', { url: scanned[0] ?? '/' }), mkStep('assertion', 'assertVisible', { selector: 'body' })],
          },
        });
      }

      // ── Verify ────────────────────────────────────────────────────────
      const dropped: GenerateReport['dropped'] = [];
      let kept = generated;
      if (verify) {
        kept = [];
        for (const g of generated) {
          if (Date.now() > deadline) {
            kept.push(g);
            ctxBuild.notes.push(`Time budget reached: "${g.test.name}" was included without verification.`);
            continue;
          }
          const failure = await this.verifyOne(browser, origin, g, ctxBuild.envVars, timeoutMs);
          if (failure) dropped.push({ name: g.test.name, reason: failure });
          else kept.push(g);
        }
        if (kept.length === 0) {
          ctxBuild.notes.push('Every generated test failed verification; falling back to a basic smoke test.');
          kept = [{ page: '/', test: { id: `t-smoke-${Date.now().toString(36)}`, name: 'Page reachable', steps: [mkStep('action', 'navigate', { url: scanned[0] ?? '/' }), mkStep('assertion', 'assertVisible', { selector: 'body' })] } }];
        }
      }

      // ── AI pass: only adds tests that run green; nothing else changes ──
      let aiReport: AiReport | undefined;
      if (useAi && catalogs.length) {
        const res = await this.ai.enhance({
          pages: catalogs, origin, existing: kept, goal: opts.goal?.trim() || undefined,
          allowSideEffects: includeSubmit, allowEuFallback: opts.allowEuFallback ?? true, allowExternal: opts.allowExternal ?? false, tiers: aiTiers, apiKeys: opts.apiKeys,
          envVars: ctxBuild.envVars, notes: ctxBuild.notes,
          verify: (g) => this.verifyOne(browser, origin, g, ctxBuild.envVars, timeoutMs),
        });
        kept = [...kept, ...res.tests];
        aiReport = res.report;
      }

      const suite: TestSuite = {
        schemaVersion: 2,
        name: `Generated: ${safeHost(origin)}`,
        baseUrl: origin,
        setupSteps: [],
        tests: kept.map((g) => g.test),
        ...(Object.keys(ctxBuild.envVars).length ? { envVars: ctxBuild.envVars } : {}),
      };
      return {
        suite,
        report: { pagesScanned: scanned, generated: generated.length, kept: kept.length, verified: verify, dropped, notes: ctxBuild.notes, ...(aiReport ? { ai: aiReport } : {}) },
      };
    } finally {
      try { await browser.close(); } catch {}
    }
  }

  /** Runs one test in a fresh context. Returns a failure reason, or null if it passed. */
  private async verifyOne(
    browser: Browser, origin: string, g: GeneratedTest, envVars: Record<string, string>, timeoutMs: number,
  ): Promise<string | null> {
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      page.setDefaultTimeout(VERIFY_STEP_TIMEOUT_MS);
      page.setDefaultNavigationTimeout(timeoutMs);
      let current: Page = page;
      let scope: any = page;
      const pageStack: Page[] = [];
      const exec: StepExecContext = {
        baseUrl: origin, timeoutMs: VERIFY_STEP_TIMEOUT_MS, page: current, scope,
        setScope: (s) => { scope = s; exec.scope = s; },
        setPage: (p) => { current = p; exec.page = p; },
        pageStack, isStopped: () => false,
      };
      for (const step of g.test.steps) {
        const handler = getHandler(step.type);
        if (!handler) return `unknown step type ${step.type}`;
        try { await handler(substituteEnv(step, envVars), exec); }
        catch (err: any) {
          return `step "${step.type}" failed: ${String(err?.message || err).split('\n')[0].slice(0, 200)}`;
        }
      }

      if (g.probe === 'submit-outcome') {
        const before = new URL(`${origin}${g.page}`).pathname;
        await page.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => {});
        await page.waitForTimeout(1_000);
        const after = new URL(page.url()).pathname;
        if (after === before) return 'submit outcome could not be observed (URL did not change), so no reliable assertion exists';
        g.test.steps.push(mkStep('assertion', 'assertUrl', { expected: after, mode: 'contains' }));
      }
      return null;
    } finally {
      try { await ctx.close(); } catch {}
    }
  }
}

// ── helpers ─────────────────────────────────────────────────────────────────
function pageKey(u: string): string {
  try { const p = new URL(u); return p.origin + p.pathname.replace(/\/+$/, '') + p.search; }
  catch { return u; }
}

function crawlTargets(inv: PageInventory): string[] {
  const out: string[] = [];
  for (const l of inv.links) {
    if (!l.sameOrigin || l.isMailto || l.isDownload) continue;
    let u: URL;
    try { u = new URL(l.hrefAbs); } catch { continue; }
    if (u.pathname === '/' && !u.search) { out.push(u.origin + '/'); continue; }
    if (DOWNLOAD_EXT.test(u.pathname) || BLOCKED_LINK.test(u.pathname) || BLOCKED_LINK.test(l.text)) continue;
    u.hash = '';
    out.push(u.toString());
  }
  return out;
}

function safeHost(u: string): string { try { return new URL(u).host; } catch { return 'target'; } }
