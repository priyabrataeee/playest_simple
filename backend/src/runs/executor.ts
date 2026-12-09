import { Page, FrameLocator, Locator, expect } from '@playwright/test';
import type { TestStep } from '@shared/types';

/**
 * The executor context is passed to every handler. It carries the CURRENT
 * page (which may be a popup/new-tab after switchToPopup), a mutable "scope"
 * for element ops (page itself, or a FrameLocator after switchFrame), and
 * shared per-run options. Adding a new step type is a single entry in
 * HANDLERS — plus a matching STEP_TYPES row in shared/types.ts.
 */
export interface StepExecContext {
  baseUrl: string;
  timeoutMs: number;
  page: Page;                              // current page (may be a popup)
  scope: Page | FrameLocator;              // where element ops happen
  setScope: (scope: Page | FrameLocator) => void;
  setPage: (page: Page) => void;           // switch the current page (popup)
  pageStack: Page[];                       // opener chain for closeTab
  isStopped: () => boolean;                // true once the run was stopped
}

export type StepHandler = (step: TestStep, ctx: StepExecContext) => Promise<void>;

function resolveUrl(baseUrl: string, url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  try { return new URL(url, baseUrl).toString(); }
  catch { return url; }
}

function req<T = any>(step: TestStep, name: string): T {
  const v = step.params?.[name];
  if (v === undefined || v === null || v === '') {
    throw new Error(`Step ${step.type}: missing required param "${name}"`);
  }
  return v as T;
}

function loc(ctx: StepExecContext, selector: string): Locator {
  return ctx.scope.locator(selector);
}

const MAX_WAIT_MS = 5 * 60_000;

export const HANDLERS: Record<string, StepHandler> = {
  // ── Actions ────────────────────────────────────────────────────────────────
  navigate: async (step, ctx) => {
    const url = req<string>(step, 'url');
    await ctx.page.goto(resolveUrl(ctx.baseUrl, url), { timeout: ctx.timeoutMs });
    ctx.setScope(ctx.page);
  },

  click: async (step, ctx) => {
    await loc(ctx, req<string>(step, 'selector')).click({ timeout: ctx.timeoutMs });
  },

  fill: async (step, ctx) => {
    await loc(ctx, req<string>(step, 'selector')).fill(
      String(step.params?.value ?? ''),
      { timeout: ctx.timeoutMs },
    );
  },

  select: async (step, ctx) => {
    await loc(ctx, req<string>(step, 'selector')).selectOption(
      req<string>(step, 'value'),
      { timeout: ctx.timeoutMs },
    );
  },

  check: async (step, ctx) => {
    await loc(ctx, req<string>(step, 'selector')).check({ timeout: ctx.timeoutMs });
  },

  press: async (step, ctx) => {
    const key = req<string>(step, 'key');
    const selector = step.params?.selector;
    if (selector) {
      await loc(ctx, selector).press(key, { timeout: ctx.timeoutMs });
    } else {
      await ctx.page.keyboard.press(key);
    }
  },

  hover: async (step, ctx) => {
    await loc(ctx, req<string>(step, 'selector')).hover({ timeout: ctx.timeoutMs });
  },

  waitFor: async (step, ctx) => {
    // Default stays 'attached' so existing suites behave as before.
    const state = String(step.params?.state || 'attached');
    if (!['attached', 'visible', 'hidden', 'detached'].includes(state)) {
      throw new Error(`waitFor: state must be one of attached, visible, hidden, detached (got "${state}")`);
    }
    await loc(ctx, req<string>(step, 'selector')).waitFor({
      state: state as 'attached' | 'visible' | 'hidden' | 'detached', timeout: ctx.timeoutMs,
    });
  },

  waitMs: async (step, ctx) => {
    const ms = Number(req(step, 'ms'));
    if (!Number.isFinite(ms) || ms < 0) throw new Error('waitMs: ms must be a non-negative number');
    if (ms > MAX_WAIT_MS) throw new Error(`waitMs: ms must be <= ${MAX_WAIT_MS}`);
    // Sleep in slices so a stop request takes effect promptly.
    const end = Date.now() + ms;
    while (Date.now() < end && !ctx.isStopped()) {
      await new Promise((r) => setTimeout(r, Math.min(100, end - Date.now())));
    }
  },

  switchFrame: async (step, ctx) => {
    const selector = req<string>(step, 'selector');
    await ctx.page.waitForSelector(selector, { timeout: ctx.timeoutMs });
    ctx.setScope(ctx.page.frameLocator(selector));
  },

  switchToMainFrame: async (_step, ctx) => {
    ctx.setScope(ctx.page);
  },

  upload: async (step, ctx) => {
    const selector = req<string>(step, 'selector');
    const filesRaw = req<string>(step, 'files');
    const files = String(filesRaw).split(',').map((s) => s.trim()).filter(Boolean);
    if (files.length === 0) throw new Error('upload: at least one file path required');
    await loc(ctx, selector).setInputFiles(files, { timeout: ctx.timeoutMs });
  },

  download: async (step, ctx) => {
    const selector = req<string>(step, 'selector');
    const savePath = step.params?.savePath ? String(step.params.savePath) : undefined;
    const [download] = await Promise.all([
      ctx.page.waitForEvent('download', { timeout: ctx.timeoutMs }),
      loc(ctx, selector).click({ timeout: ctx.timeoutMs }),
    ]);
    if (savePath) {
      await download.saveAs(savePath);
    } else {
      // Force resolution of the download so we know it completed.
      await download.path();
    }
  },

  switchToPopup: async (step, ctx) => {
    const selector = req<string>(step, 'selector');
    const [popup] = await Promise.all([
      ctx.page.context().waitForEvent('page', { timeout: ctx.timeoutMs }),
      loc(ctx, selector).click({ timeout: ctx.timeoutMs }),
    ]);
    await popup.waitForLoadState('domcontentloaded', { timeout: ctx.timeoutMs });
    ctx.pageStack.push(ctx.page);
    ctx.setPage(popup);
    ctx.setScope(popup);
  },

  closeTab: async (_step, ctx) => {
    const opener = ctx.pageStack.pop();
    if (!opener) throw new Error('closeTab: no opener page on the stack (are you on the main tab?)');
    try { await ctx.page.close(); } catch { /* already closed */ }
    ctx.setPage(opener);
    ctx.setScope(opener);
  },

  // ── Assertions ─────────────────────────────────────────────────────────────
  assertVisible: async (step, ctx) => {
    await expect(loc(ctx, req<string>(step, 'selector'))).toBeVisible({ timeout: ctx.timeoutMs });
  },

  assertNotVisible: async (step, ctx) => {
    await expect(loc(ctx, req<string>(step, 'selector'))).toBeHidden({ timeout: ctx.timeoutMs });
  },

  assertText: async (step, ctx) => {
    await expect(loc(ctx, req<string>(step, 'selector'))).toContainText(
      String(req(step, 'expected')),
      { timeout: ctx.timeoutMs },
    );
  },

  assertUrl: async (step, ctx) => {
    const expected = String(req(step, 'expected'));
    const mode = (step.params?.mode === 'equals' ? 'equals' : 'contains') as 'equals' | 'contains';
    const deadline = Date.now() + ctx.timeoutMs;
    let last = ctx.page.url();
    while (Date.now() < deadline && !ctx.isStopped()) {
      last = ctx.page.url();
      if (mode === 'equals' ? last === expected : last.includes(expected)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`assertUrl(${mode}) expected "${expected}" but current URL is "${last}"`);
  },

  assertCount: async (step, ctx) => {
    const count = Number(req(step, 'count'));
    if (!Number.isFinite(count)) throw new Error('assertCount: count must be a number');
    await expect(loc(ctx, req<string>(step, 'selector'))).toHaveCount(count, { timeout: ctx.timeoutMs });
  },

  assertAttribute: async (step, ctx) => {
    await expect(loc(ctx, req<string>(step, 'selector'))).toHaveAttribute(
      req<string>(step, 'attribute'),
      String(req(step, 'expected')),
      { timeout: ctx.timeoutMs },
    );
  },
};

export function getHandler(type: string): StepHandler | undefined {
  return HANDLERS[type];
}

// ── Env var substitution ─────────────────────────────────────────────────────
// Replace {{env.NAME}} in every string leaf of a step's params. Missing vars
// stay as the literal placeholder so a run fails loudly, rather than silently
// succeeding with an empty string that happens to satisfy some assertion.
export function substituteEnv(step: TestStep, envVars: Record<string, string>): TestStep {
  if (!step.params) return step;
  const nextParams: Record<string, any> = {};
  for (const [k, v] of Object.entries(step.params)) {
    if (typeof v === 'string') {
      nextParams[k] = v.replace(/\{\{env\.([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (_, name) => {
        return Object.prototype.hasOwnProperty.call(envVars, name) ? envVars[name] : `{{env.${name}}}`;
      });
    } else {
      nextParams[k] = v;
    }
  }
  return { ...step, params: nextParams };
}
