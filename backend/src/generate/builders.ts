import { v4 as uuid } from 'uuid';
import type { TestCase, TestStep } from '@shared/types';
import type { InvButton, InvField, InvForm, InvHeading, InvLink, InvText, PageInventory } from './inventory';

export type Uniq = (selector: string) => Promise<string | null>;

export interface GeneratedTest {
  test: TestCase;
  /** 'submit-outcome': the final click's result is observed while verifying, then asserted. */
  probe?: 'submit-outcome';
  page: string;
}

export interface BuildOptions {
  includeSubmit: boolean;
  /** Same-origin link tests per page. */
  maxLinkTests: number;
}

export interface BuildContext {
  envVars: Record<string, string>;
  notes: string[];
}

// ── small helpers ───────────────────────────────────────────────────────────
export const mkStep = (kind: 'action' | 'assertion', type: string, params: Record<string, any>): TestStep =>
  ({ id: `s-${uuid().slice(0, 8)}`, kind, type: type as any, params });

const slug = (s: string) => (s.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'root').slice(0, 24);
const trunc = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const cssStr = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const cssIdent = (s: string) => s.replace(/([^\w-])/g, '\\$1');
const textArg = (s: string) => `"${s.trim().slice(0, 80).replace(/"/g, '\\"')}"`;

async function firstUnique(uniq: Uniq, candidates: (string | null | undefined | false | 0)[]): Promise<string | null> {
  for (const c of candidates) {
    if (!c) continue;
    const s = await uniq(c);
    if (s) return s;
  }
  return null;
}

// ── selector pickers (each result is verified to match exactly one element) ──
export async function headingSelector(h: InvHeading, uniq: Uniq) {
  return firstUnique(uniq, [
    h.testId && `[data-testid="${cssStr(h.testId)}"]`,
    h.id && `#${cssIdent(h.id)}`,
    `h${h.level}:has-text(${textArg(h.text)})`,
  ]);
}

export async function linkSelector(l: InvLink, uniq: Uniq) {
  return firstUnique(uniq, [
    l.testId && `[data-testid="${cssStr(l.testId)}"]`,
    `a[href="${cssStr(l.href)}"]`,
    l.text && `a:has-text(${textArg(l.text)})`,
  ]);
}

export async function buttonSelector(b: InvButton, uniq: Uniq, scope = '') {
  const pre = scope ? `${scope} >> ` : '';
  return firstUnique(uniq, [
    b.testId && `[data-testid="${cssStr(b.testId)}"]`,
    b.id && `#${cssIdent(b.id)}`,
    b.name && `${pre}${b.tag}[name="${cssStr(b.name)}"]`,
    b.tag === 'input' && b.text && `${pre}input[type="${b.type || 'button'}"][value="${cssStr(b.text)}"]`,
    b.tag === 'button' && b.text && `${pre}button:has-text(${textArg(b.text)})`,
    scope && b.type === 'submit' && `${pre}${b.tag}[type="submit"]`,
    scope && b.tag === 'button' && !b.type && `${pre}button`,
  ]);
}

export function formScope(f: InvForm): string {
  return f.testId ? `[data-testid="${cssStr(f.testId)}"]` : f.id ? `#${cssIdent(f.id)}` : `form >> nth=${f.index}`;
}

export async function textSelector(t: InvText, uniq: Uniq) {
  return firstUnique(uniq, [
    t.testId && `[data-testid="${cssStr(t.testId)}"]`,
    t.id && `#${cssIdent(t.id)}`,
    `${t.tag}:has-text(${textArg(t.text)})`,
  ]);
}

export async function fieldSelector(f: InvField, form: InvForm | null, uniq: Uniq) {
  const scope = form ? formScope(form) : null;
  const tag = f.tag;
  const byName = f.name && (f.type === 'radio' || f.type === 'checkbox') && f.value
    ? `${tag}[name="${cssStr(f.name)}"][value="${cssStr(f.value)}"]`
    : f.name ? `${tag}[name="${cssStr(f.name)}"]` : null;
  return firstUnique(uniq, [
    f.testId && `[data-testid="${cssStr(f.testId)}"]`,
    f.id && `#${cssIdent(f.id)}`,
    byName,
    f.placeholder && `${tag}[placeholder="${cssStr(f.placeholder)}"]`,
    scope && byName && `${scope} >> ${byName}`,
    scope && f.placeholder && `${scope} >> ${tag}[placeholder="${cssStr(f.placeholder)}"]`,
  ]);
}

// ── sample data for form fields ─────────────────────────────────────────────
type Fill =
  | { kind: 'fill'; value: string }
  | { kind: 'select'; value: string }
  | { kind: 'check' }
  | { kind: 'skip'; reason: string };

function fit(value: string, f: InvField): string {
  let v = value;
  if (f.maxLength && v.length > f.maxLength) v = v.slice(0, f.maxLength);
  if (f.minLength && v.length < f.minLength) v = v.padEnd(f.minLength, 'x');
  return v;
}

export function sampleFor(f: InvField, ctx: BuildContext): Fill {
  const hint = `${f.name ?? ''} ${f.id ?? ''} ${f.label ?? ''} ${f.placeholder ?? ''} ${f.autocomplete ?? ''}`.toLowerCase();
  switch (f.type) {
    case 'file': return { kind: 'skip', reason: 'file input' };
    case 'checkbox': return f.required || /terms|agree|consent|accept/.test(hint) ? { kind: 'check' } : { kind: 'skip', reason: 'optional checkbox' };
    case 'radio': return { kind: 'check' };
    case 'select': {
      const opt = f.options.find((o) => o.value !== '');
      return opt ? { kind: 'select', value: opt.value } : { kind: 'skip', reason: 'select with no usable option' };
    }
    case 'password':
      ctx.envVars.PASSWORD ??= 'Playtest-Pass-123!';
      return { kind: 'fill', value: '{{env.PASSWORD}}' };
    case 'email': return { kind: 'fill', value: fit('playtest@example.com', f) };
    case 'tel': return { kind: 'fill', value: fit('5551234567', f) };
    case 'url': return { kind: 'fill', value: fit('https://example.com', f) };
    case 'number': return { kind: 'fill', value: String(f.min ?? (f.max ? Math.min(1, Number(f.max)) : 1)) };
    case 'range': return { kind: 'skip', reason: 'range input' };
    case 'date': return { kind: 'fill', value: f.min && f.min > '2030-01-15' ? f.min : '2030-01-15' };
    case 'time': return { kind: 'fill', value: '10:30' };
    case 'color': return { kind: 'skip', reason: 'color input' };
    case 'search': return { kind: 'fill', value: 'test' };
    case 'datetime-local': return { kind: 'fill', value: '2030-01-15T10:30' };
    case 'month': return { kind: 'fill', value: '2030-01' };
    case 'week': return { kind: 'fill', value: '2030-W03' };
  }
  let v: string;
  if (/e-?mail/.test(hint)) v = 'playtest@example.com';
  else if (/first|given/.test(hint)) v = 'Playtest';
  else if (/last|family|surname/.test(hint)) v = 'Tester';
  else if (/user(name)?|login/.test(hint)) v = 'playtest_user';
  else if (/full.?name|\bname\b/.test(hint)) v = 'Playtest Tester';
  else if (/zip|postal|postcode/.test(hint)) v = '12345';
  else if (/city|town/.test(hint)) v = 'Springfield';
  else if (/phone|mobile|tel/.test(hint)) v = '5551234567';
  else if (/company|organi[sz]ation/.test(hint)) v = 'Example Inc';
  else if (/subject|title/.test(hint)) v = 'Playtest subject';
  else if (f.type === 'textarea' || /message|comment|description|note/.test(hint)) v = 'This is an automated Playtest message.';
  else v = 'Playtest sample';
  return { kind: 'fill', value: fit(v, f) };
}

// ── page test builder ───────────────────────────────────────────────────────
export async function buildPageTests(
  inv: PageInventory, uniq: Uniq, opts: BuildOptions, ctx: BuildContext,
): Promise<GeneratedTest[]> {
  const out: GeneratedTest[] = [];
  const path = inv.pathAndSearch;
  const key = slug(path);
  const label = path === '/' ? '/' : trunc(path, 40);
  const add = (id: string, name: string, steps: TestStep[], probe?: 'submit-outcome') =>
    out.push({ page: path, probe, test: { id: `t-${key}-${id}-${uuid().slice(0, 5)}`, name: `[${label}] ${name}`, steps } });
  const nav = () => mkStep('action', 'navigate', { url: path });
  const urlBit = path.split('?')[0];

  // 1. Page loads, primary heading visible, URL correct
  const h1 = inv.headings.find((h) => h.level === 1) ?? inv.headings[0];
  const h1sel = h1 ? await headingSelector(h1, uniq) : null;
  {
    const steps = [nav()];
    if (urlBit !== '/') steps.push(mkStep('assertion', 'assertUrl', { expected: urlBit, mode: 'contains' }));
    steps.push(mkStep('assertion', 'assertVisible', { selector: h1sel ?? 'body' }));
    add('loads', 'Page loads and primary content is visible', steps);
  }

  // 2. Distinctive content
  const targets: { sel: string; text: string }[] = [];
  for (const h of inv.headings) {
    if (targets.length >= 6) break;
    const sel = await headingSelector(h, uniq);
    if (sel && !targets.some((t) => t.sel === sel)) targets.push({ sel, text: h.text });
  }
  if (targets.length >= 2) {
    add('content', 'Key headings and text are present', [
      nav(), ...targets.map((t) => mkStep('assertion', 'assertText', { selector: t.sel, expected: t.text.slice(0, 80) })),
    ]);
  }

  // 3. Basic structure / accessibility facts that are true right now
  {
    const checks: TestStep[] = [];
    if (inv.lang) checks.push(mkStep('assertion', 'assertAttribute', { selector: 'html', attribute: 'lang', expected: inv.lang }));
    if (inv.imageCount > 0 && inv.imagesMissingAlt === 0) checks.push(mkStep('assertion', 'assertCount', { selector: 'img:not([alt])', count: 0 }));
    if (inv.h1Count === 1) checks.push(mkStep('assertion', 'assertCount', { selector: 'h1', count: 1 }));
    if (inv.hasViewportMeta) checks.push(mkStep('assertion', 'assertCount', { selector: 'meta[name="viewport"]', count: 1 }));
    if (checks.length) add('structure', 'Page structure and accessibility basics hold', [nav(), ...checks]);
  }

  // 4. Same-origin navigation: click a link, land on the right page
  const seenPaths = new Set<string>();
  let linkTests = 0;
  for (const l of inv.links) {
    if (linkTests >= opts.maxLinkTests) break;
    if (!l.sameOrigin || l.isDownload || l.isMailto || l.target === '_blank') continue;
    let target: URL;
    try { target = new URL(l.hrefAbs); } catch { continue; }
    const tPath = target.pathname;
    if (tPath === '/' || tPath === urlBit || seenPaths.has(tPath)) continue;
    if (BLOCKED_LINK.test(tPath) || BLOCKED_LINK.test(l.text)) continue;
    const sel = await linkSelector(l, uniq);
    if (!sel) continue;
    seenPaths.add(tPath);
    linkTests++;
    add(`link${linkTests}`, `Link "${trunc(l.text || l.href, 40)}" leads to ${trunc(tPath, 30)}`, [
      nav(),
      mkStep('action', 'click', { selector: sel }),
      mkStep('assertion', 'assertUrl', { expected: tPath, mode: 'contains' }),
    ]);
  }

  // 5. External / new-tab / download / mailto links keep their destination
  const ext: { sel: string; href: string }[] = [];
  for (const l of inv.links) {
    if (ext.length >= 5) break;
    if (l.sameOrigin && l.target !== '_blank' && !l.isDownload && !l.isMailto) continue;
    if (l.href === '#') continue;
    const sel = await linkSelector(l, uniq);
    if (sel && !ext.some((e) => e.sel === sel)) ext.push({ sel, href: l.href });
  }
  if (ext.length) {
    add('external', 'External, download and mail links point to the right place', [
      nav(), ...ext.map((e) => mkStep('assertion', 'assertAttribute', { selector: e.sel, attribute: 'href', expected: e.href })),
    ]);
  }

  // 6. Standalone buttons are present
  const btns: string[] = [];
  for (const b of inv.buttons) {
    if (btns.length >= 5) break;
    const sel = await buttonSelector(b, uniq);
    if (sel && !btns.includes(sel)) btns.push(sel);
  }
  if (btns.length) add('buttons', 'Key buttons are visible', [nav(), ...btns.map((s) => mkStep('assertion', 'assertVisible', { selector: s }))]);

  // 7. Forms
  for (const form of inv.forms) {
    if (form.fields.length === 0) continue;
    await buildFormTests(form, inv, uniq, opts, ctx, add, nav, urlBit);
  }

  return out;
}

/** Links that look like they change state or leave the flow; never crawled or clicked. */
export const BLOCKED_LINK = /log-?out|sign-?out|delete|remove|unsubscribe|checkout|purchase|buy/i;

async function buildFormTests(
  form: InvForm, inv: PageInventory, uniq: Uniq, opts: BuildOptions, ctx: BuildContext,
  add: (id: string, name: string, steps: TestStep[], probe?: 'submit-outcome') => void,
  nav: () => TestStep, urlBit: string,
) {
  const where = `form ${form.id ? '#' + form.id : form.index + 1}`;
  const submitSel = form.submit ? await buttonSelector(form.submit, uniq, formScope(form)) : null;

  const resolved: { f: InvField; sel: string; fill: Fill }[] = [];
  const seenRadioGroups = new Set<string>();
  for (const f of form.fields) {
    const fill = sampleFor(f, ctx);
    if (fill.kind === 'skip') {
      if (f.required) { ctx.notes.push(`${where} on ${inv.pathAndSearch}: skipped form tests — required ${fill.reason}.`); return; }
      continue;
    }
    if (f.type === 'radio' && f.name) { if (seenRadioGroups.has(f.name)) continue; seenRadioGroups.add(f.name); }
    const sel = await fieldSelector(f, form, uniq);
    if (!sel) {
      if (f.required) { ctx.notes.push(`${where} on ${inv.pathAndSearch}: skipped form tests — could not build a unique selector for required field "${f.name ?? f.id ?? f.type}".`); return; }
      continue;
    }
    resolved.push({ f, sel, fill });
  }
  if (resolved.length === 0) return;

  const fillSteps = resolved.map(({ sel, fill }) =>
    fill.kind === 'fill' ? mkStep('action', 'fill', { selector: sel, value: fill.value })
    : fill.kind === 'select' ? mkStep('action', 'select', { selector: sel, value: fill.value })
    : mkStep('action', 'check', { selector: sel }));

  // Form is on the page with every field and the submit button visible
  add(`${form.index}-render`, `${cap(where)} shows all its fields`, [
    nav(),
    ...resolved.map(({ sel }) => mkStep('assertion', 'assertVisible', { selector: sel })),
    ...(submitSel ? [mkStep('assertion', 'assertVisible', { selector: submitSel })] : []),
  ]);

  // Every field accepts realistic input (nothing is submitted)
  add(`${form.index}-fill`, `${cap(where)} accepts valid input`, [
    nav(), ...fillSteps, ...(submitSel ? [mkStep('assertion', 'assertVisible', { selector: submitSel })] : []),
  ]);

  // Empty submit is blocked by the browser when required fields exist (no request is sent)
  const requiredFirst = resolved.find(({ f }) => f.required && f.type !== 'checkbox' && f.type !== 'radio');
  if (submitSel && requiredFirst && !form.noValidate) {
    add(`${form.index}-required`, `${cap(where)} blocks an empty submit`, [
      nav(),
      mkStep('action', 'click', { selector: submitSel }),
      mkStep('assertion', 'assertUrl', { expected: urlBit, mode: 'contains' }),
      mkStep('assertion', 'assertVisible', { selector: requiredFirst.sel }),
    ]);
  }

  // Opt-in: really submit; the outcome is observed once during verification
  if (opts.includeSubmit && submitSel) {
    add(`${form.index}-submit`, `${cap(where)} submits successfully`, [
      nav(), ...fillSteps, mkStep('action', 'click', { selector: submitSel }),
    ], 'submit-outcome');
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
