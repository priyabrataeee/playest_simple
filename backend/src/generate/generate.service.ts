import { Injectable, Logger } from '@nestjs/common';
import { chromium } from 'playwright';
import { v4 as uuid } from 'uuid';
import type { TestCase, TestStep, TestSuite } from '@shared/types';

/**
 * Deterministic TestSuite generator. Opens the target URL in headless Chromium,
 * inventories the real DOM, and emits a scaffold suite the user can refine. No
 * LLM in the loop, so no fabrication: every selector we emit is one we verified
 * matches exactly one element on the page at scan time.
 */

interface InventoryHeading { level: 1 | 2 | 3; text: string; id: string | null; testId: string | null; }
interface InventoryLink    { text: string; href: string; hrefAbs: string; target: string | null; sameOrigin: boolean; isMailto: boolean; isDownload: boolean; testId: string | null; }
interface InventoryInput   { tag: string; type: string; name: string | null; id: string | null; testId: string | null; }
interface InventorySubmit  { selector: string; label: string; }
interface Inventory {
  origin: string;
  finalUrl: string;
  pathAndSearch: string;   // the path+query the user actually inspected — used verbatim in every navigate step so tests hit the same page we scanned, not the origin root
  title: string;
  headings: InventoryHeading[];
  links: InventoryLink[];
  inputs: InventoryInput[];
  submits: InventorySubmit[];
}

const DOWNLOAD_EXT = /\.(zip|pdf|png|jpg|jpeg|gif|svg|webp|webm|mp4|mp3|wav|doc|docx|xls|xlsx|csv|tar|gz|7z)(\?.*)?$/i;

@Injectable()
export class GenerateService {
  private readonly logger = new Logger('GenerateService');

  async generate(url: string, timeoutMs = 20_000): Promise<TestSuite> {
    const browser = await chromium.launch({ headless: true });
    try {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      page.setDefaultTimeout(timeoutMs);
      page.setDefaultNavigationTimeout(timeoutMs);

      await page.goto(url, { timeout: timeoutMs });
      await page.waitForLoadState('domcontentloaded', { timeout: timeoutMs }).catch(() => {});
      // Best-effort wait for AJAX-loaded content to settle.
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});

      // Auto-scroll the whole page so any lazily-rendered content
      // (IntersectionObserver, virtualized lists, images with loading="lazy")
      // gets attached to the DOM before we inventory it. Then return to the
      // top so subsequent uniqueness checks see the page fresh.
      await this.autoScrollAll(page).catch(() => {});

      const inv = await this.inventory(page);

      // Selector chooser: pick a selector we've verified matches exactly one
      // element on the page. Order: data-testid → id → semantic fallback.
      const uniq = async (candidate: string): Promise<string | null> => {
        try {
          const n = await page.locator(candidate).count();
          return n === 1 ? candidate : null;
        } catch { return null; }
      };

      // ── Build tests ───────────────────────────────────────────────────────
      const tests: TestCase[] = [];

      // (1) Smoke — page reachable + main heading visible
      const firstH1 = inv.headings.find(h => h.level === 1) ?? inv.headings.find(h => h.level === 2);
      if (firstH1) {
        const sel = await this.selectorForHeading(page, firstH1, uniq);
        if (sel) {
          tests.push(this.mkTest('smoke', 'Homepage loads + primary heading visible', [
            this.mkStep('action',    'navigate',      { url: inv.pathAndSearch }),
            this.mkStep('assertion', 'assertVisible', { selector: sel }),
          ]));
        }
      }

      // (2) Content verification — assert several distinctive headings
      const contentTargets: { sel: string; text: string }[] = [];
      for (const h of inv.headings) {
        if (contentTargets.length >= 6) break;
        const sel = await this.selectorForHeading(page, h, uniq);
        if (sel && !contentTargets.find(c => c.sel === sel)) {
          contentTargets.push({ sel, text: h.text });
        }
      }
      if (contentTargets.length >= 2) {
        const steps: TestStep[] = [this.mkStep('action', 'navigate', { url: inv.pathAndSearch })];
        for (const c of contentTargets) {
          steps.push(this.mkStep('assertion', 'assertText', { selector: c.sel, expected: c.text.slice(0, 80) }));
        }
        tests.push(this.mkTest('content', 'Distinctive page content is present', steps));
      }

      // (3) Same-origin link → navigate + assertUrl. Must NOT open in a new
      //     tab: assertUrl checks the current page, but a target="_blank" link
      //     leaves the current URL unchanged (see Rule Six in the prompt).
      const sameOriginLink = inv.links.find(l =>
        l.sameOrigin && !l.isDownload && !l.isMailto && l.target !== '_blank'
        && l.href !== '/' && l.href !== '' && l.href !== '#',
      );
      if (sameOriginLink) {
        const sel = await this.selectorForLink(page, sameOriginLink, uniq);
        if (sel) {
          const pathBit = this.pickUrlAssertionBit(sameOriginLink.href);
          if (pathBit) {
            tests.push(this.mkTest('same-origin-nav', `Follow "${trim(sameOriginLink.text, 40)}" and land on the target page`, [
              this.mkStep('action',    'navigate',  { url: inv.pathAndSearch }),
              this.mkStep('action',    'click',     { selector: sel }),
              this.mkStep('assertion', 'assertUrl', { expected: pathBit, mode: 'contains' }),
            ]));
          }
        }
      }

      // (4) External / new-tab / download links → assert href attribute
      // (URL never changes on the current tab, per Rule Six of the prompt).
      // assertAttribute is an EXACT match, so we assert the full href value
      // as it appears in the DOM — not a substring.
      const external = inv.links.find(l =>
        (!l.sameOrigin || l.target === '_blank' || l.isDownload || l.isMailto)
        && l.href !== '' && l.href !== '#'
      );
      if (external) {
        const sel = await this.selectorForLink(page, external, uniq);
        if (sel) {
          tests.push(this.mkTest('external-link', `Link to "${trim(external.text || external.href, 40)}" points to expected destination`, [
            this.mkStep('action',    'navigate',        { url: inv.pathAndSearch }),
            this.mkStep('assertion', 'assertAttribute', { selector: sel, attribute: 'href', expected: external.href }),
          ]));
        }
      }

      // (5) Form presence — the first identified submit button is visible
      const submit = inv.submits[0];
      if (submit) {
        const sel = await uniq(submit.selector);
        if (sel) {
          tests.push(this.mkTest('form-presence', `Form is on the page (submit "${trim(submit.label, 30)}" visible)`, [
            this.mkStep('action',    'navigate',      { url: inv.pathAndSearch }),
            this.mkStep('assertion', 'assertVisible', { selector: sel }),
          ]));
        }
      }

      // Fallback if the site was so bare we produced nothing — at least a smoke
      // test on <body> so the user has a starting point.
      if (tests.length === 0) {
        tests.push(this.mkTest('smoke', 'Page reachable', [
          this.mkStep('action',    'navigate',      { url: inv.pathAndSearch }),
          this.mkStep('assertion', 'assertVisible', { selector: 'body' }),
        ]));
      }

      const host = safeHost(inv.finalUrl);
      const suite: TestSuite = {
        schemaVersion: 2,
        name: `Generated: ${host}`,
        baseUrl: inv.origin,
        setupSteps: [],
        tests,
      };
      return suite;
    } finally {
      try { await browser.close(); } catch {}
    }
  }

  // ── DOM inventory (all evaluated inside the page) ─────────────────────────
  private async inventory(page: any): Promise<Inventory> {
    const parsed = new URL(page.url());
    const origin = parsed.origin;
    const finalUrl = page.url();
    // Path + query — no origin, no hash. This is what every generated
    // navigate step uses, so the runner lands on the exact page we scanned.
    const pathAndSearch = (parsed.pathname || '/') + (parsed.search || '');
    const title = await page.title().catch(() => '');

    const headings: InventoryHeading[] = await page.$$eval(
      'h1, h2, h3',
      (els: any[]) => els
        .filter(e => (e.offsetParent !== null) || (e.getClientRects().length > 0))
        .map(e => ({
          level: parseInt(e.tagName.slice(1), 10) as 1 | 2 | 3,
          text: (e.textContent || '').replace(/\s+/g, ' ').trim(),
          id: e.id || null,
          testId: e.getAttribute('data-testid') || e.getAttribute('data-test') || e.getAttribute('data-qa') || null,
        }))
        .filter(h => h.text.length > 2 && h.text.length < 200),
    );

    const links: InventoryLink[] = await page.$$eval(
      'a[href]',
      (els: any[], org: string) => els.map(a => {
        const href = a.getAttribute('href') || '';
        let hrefAbs = href;
        let sameOrigin = false;
        try {
          const u = new URL(href, org);
          hrefAbs = u.toString();
          sameOrigin = u.origin === org;
        } catch { /* mailto:, tel:, javascript: */ }
        const target = a.getAttribute('target');
        const isMailto = href.startsWith('mailto:') || href.startsWith('tel:');
        const isDownload = a.hasAttribute('download') || /\.(zip|pdf|png|jpg|jpeg|gif|svg|webp|webm|mp4|mp3|wav|doc|docx|xls|xlsx|csv|tar|gz|7z)(\?.*)?$/i.test(href.split('#')[0].split('?')[0]);
        return {
          text: (a.textContent || '').replace(/\s+/g, ' ').trim(),
          href, hrefAbs,
          target: target || null,
          sameOrigin,
          isMailto,
          isDownload,
          testId: a.getAttribute('data-testid') || a.getAttribute('data-test') || a.getAttribute('data-qa') || null,
        };
      }).filter((l: any) => l.href !== '' && !l.href.startsWith('javascript:')),
      origin,
    );

    const inputs: InventoryInput[] = await page.$$eval(
      'input, textarea, select',
      (els: any[]) => els.map((e: any) => ({
        tag: e.tagName.toLowerCase(),
        type: e.type || (e.tagName.toLowerCase() === 'textarea' ? 'textarea' : 'select'),
        name: e.getAttribute('name'),
        id: e.getAttribute('id'),
        testId: e.getAttribute('data-testid') || e.getAttribute('data-test') || e.getAttribute('data-qa'),
      })),
    );

    // Submits: <input type=submit>, <button type=submit>, or <button> with no type inside a form.
    const submits: InventorySubmit[] = await page.$$eval(
      'input[type=submit], button[type=submit], form button:not([type])',
      (els: any[]) => els.map((e: any) => {
        const testId = e.getAttribute('data-testid') || e.getAttribute('data-test') || e.getAttribute('data-qa');
        let selector = '';
        if (testId) selector = `[data-testid="${testId}"]`;
        else if (e.id) selector = `#${(globalThis as any).CSS.escape(e.id)}`;
        else if (e.getAttribute('name')) selector = `${e.tagName.toLowerCase()}[name="${e.getAttribute('name')}"]`;
        else if (e.tagName === 'INPUT') selector = 'input[type="submit"]';
        else selector = 'button[type="submit"]';
        const label = (e.value || e.textContent || 'Submit').trim().slice(0, 80);
        return { selector, label };
      }),
    );

    return { origin, finalUrl, pathAndSearch, title, headings, links, inputs, submits };
  }

  // Scroll from the current position to the bottom of the page in ~800px
  // chunks, pausing briefly at each to let IntersectionObserver callbacks and
  // lazy image loaders fire, then return to the top. Total budget capped so
  // absurdly-long pages don't stall generation forever.
  private async autoScrollAll(page: any): Promise<void> {
    const startedAt = Date.now();
    const MAX_MS = 8_000;
    let lastHeight = -1;
    for (let i = 0; i < 40; i++) {
      if (Date.now() - startedAt > MAX_MS) break;
      const height: number = await page.evaluate(() => {
        const w = (globalThis as any).window;
        const d = (globalThis as any).document;
        w.scrollBy(0, 800);
        return d.documentElement.scrollHeight;
      });
      await page.waitForTimeout(120);
      if (height === lastHeight) {
        const atBottom: boolean = await page.evaluate(() => {
          const w = (globalThis as any).window;
          const d = (globalThis as any).document;
          return (w.scrollY + w.innerHeight) >= (d.documentElement.scrollHeight - 5);
        });
        if (atBottom) break;
      }
      lastHeight = height;
    }
    await page.evaluate(() => (globalThis as any).window.scrollTo(0, 0));
    await page.waitForTimeout(100);
  }

  // ── Selector pickers ──────────────────────────────────────────────────────
  private async selectorForHeading(page: any, h: InventoryHeading, uniq: (s: string) => Promise<string | null>) {
    if (h.testId)    { const s = await uniq(`[data-testid="${cssStr(h.testId)}"]`); if (s) return s; }
    if (h.id)        { const s = await uniq(`#${cssIdent(h.id)}`); if (s) return s; }
    const tag = `h${h.level}`;
    const byText = await uniq(`${tag}:has-text(${playwrightText(h.text)})`);
    if (byText) return byText;
    return null;
  }

  private async selectorForLink(page: any, l: InventoryLink, uniq: (s: string) => Promise<string | null>) {
    if (l.testId)              { const s = await uniq(`[data-testid="${cssStr(l.testId)}"]`); if (s) return s; }
    if (l.href)                { const s = await uniq(`a[href="${cssStr(l.href)}"]`);           if (s) return s; }
    if (l.text)                { const s = await uniq(`a:has-text(${playwrightText(l.text)})`); if (s) return s; }
    return null;
  }

  // ── Assertion helpers ─────────────────────────────────────────────────────
  private pickUrlAssertionBit(href: string): string | null {
    // Strip fragment and query, prefer a distinctive path segment.
    try {
      const u = new URL(href, 'http://x/');
      const path = u.pathname;
      if (path && path !== '/' && path.length > 1) return path.split('#')[0].split('?')[0];
    } catch {}
    if (href.startsWith('/') && href !== '/') return href.split('#')[0].split('?')[0];
    return null;
  }

  private mkStep(kind: 'action' | 'assertion', type: string, params: Record<string, any>): TestStep {
    return { id: `s-${uuid().slice(0, 8)}`, kind, type: type as any, params };
  }
  private mkTest(id: string, name: string, steps: TestStep[]): TestCase {
    return { id: `t-${id}-${uuid().slice(0, 6)}`, name, steps };
  }
}

// ── Escapers ────────────────────────────────────────────────────────────────
function cssStr(s: string): string { return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"'); }
function cssIdent(s: string): string { return s.replace(/([^\w-])/g, '\\$1'); }
// Playwright text= body: use double-quoted for exact match if short, but we
// really want contains, so pass unquoted trimmed to :has-text().
function playwrightText(s: string): string {
  const trimmed = s.trim().slice(0, 80).replace(/"/g, '\\"');
  return `"${trimmed}"`;
}
function trim(s: string, n: number): string { return s.length > n ? s.slice(0, n - 1) + '…' : s; }
function safeHost(u: string): string { try { return new URL(u).host; } catch { return 'target'; } }
