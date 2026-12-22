import { v4 as uuid } from 'uuid';
import type { TestStep } from '@shared/types';
import { BLOCKED_LINK, mkStep } from '../generate/builders';
import type { CatalogEntry } from './catalog';
import { AI_STEP_TYPES } from './schema';

export interface ValidateCtx {
  entries: Map<string, CatalogEntry>;
  pagePaths: string[];          // index = page number used in refs
  origin: string;
  allowSideEffects: boolean;
  envVars: Record<string, string>;
  maxTests: number;
}

export type RawStep = { type: string; ref?: string; [k: string]: any };
export interface ValidTest { name: string; raw: RawStep[]; steps: TestStep[]; page: string; }
export interface Rejected { name: string; reason: string; }

const SIDE_EFFECT_TEXT = /submit|send|pay|buy|order|delete|remove|confirm|save|subscribe|sign.?up|register|post|publish|checkout/i;
const ASSERTIONS = new Set(['assertVisible', 'assertNotVisible', 'assertText', 'assertUrl', 'assertCount', 'assertAttribute']);
const MAX_STEPS = 15;
export const DEFAULT_PASSWORD = 'Playtest-Pass-123!';

class Reject extends Error {}
const fail = (m: string): never => { throw new Reject(m); };

function str(v: unknown, what: string, max = 200): string {
  if (typeof v !== 'string' || v.length === 0) fail(`${what} must be a non-empty string`);
  if ((v as string).length > max) fail(`${what} is too long`);
  return v as string;
}

function envCheck(value: string, vc: ValidateCtx) {
  for (const m of value.matchAll(/\{\{env\.([A-Za-z_]\w*)\}\}/g)) {
    if (m[1] === 'PASSWORD') vc.envVars.PASSWORD ??= DEFAULT_PASSWORD;
    else if (!(m[1] in vc.envVars)) fail(`unknown variable {{env.${m[1]}}}`);
  }
}

function entryOf(s: RawStep, vc: ValidateCtx): CatalogEntry {
  const ref = str(s.ref, `${s.type}.ref`, 40);
  return vc.entries.get(ref) ?? fail(`unknown ref "${ref}"`);
}

function toPath(url: unknown, vc: ValidateCtx): string {
  const u = str(url, 'navigate.url', 300);
  let path: string;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) {
    let parsed: URL;
    try { parsed = new URL(u); } catch { return fail(`bad url "${u}"`); }
    if (!/^https?:$/.test(parsed.protocol) || parsed.origin !== vc.origin) fail(`navigate must stay on ${vc.origin}`);
    path = parsed.pathname + parsed.search;
  } else if (u.startsWith('/') && !u.startsWith('//')) path = u;
  else return fail(`navigate.url must be a same-origin path (got "${u}")`);
  if (BLOCKED_LINK.test(path.split('?')[0])) fail(`navigating to "${path}" is not allowed`);
  return path;
}

function convertStep(s: RawStep, vc: ValidateCtx): TestStep {
  if (!s || typeof s !== 'object' || !AI_STEP_TYPES.includes(s.type as any)) fail(`step type "${(s as any)?.type}" is not allowed`);
  const kind = ASSERTIONS.has(s.type) ? 'assertion' : 'action';
  const sel = () => entryOf(s, vc).selector;

  switch (s.type) {
    case 'navigate': return mkStep(kind, 'navigate', { url: toPath(s.url, vc) });
    case 'click': {
      const e = entryOf(s, vc);
      if (e.kind === 'submit' && !vc.allowSideEffects) fail('clicking a submit button is not allowed (side effects forbidden)');
      if (e.kind === 'button' && !vc.allowSideEffects && SIDE_EFFECT_TEXT.test(e.text ?? '')) fail(`clicking "${e.text}" may have side effects`);
      if (e.kind === 'link' && (BLOCKED_LINK.test(e.text ?? '') || BLOCKED_LINK.test(e.href ?? ''))) fail(`clicking link "${e.text}" is not allowed`);
      return mkStep(kind, 'click', { selector: e.selector });
    }
    case 'hover': case 'waitFor': case 'assertVisible': case 'assertNotVisible':
      return mkStep(kind, s.type, { selector: sel() });
    case 'check': {
      const e = entryOf(s, vc);
      if (e.kind !== 'field' || !['checkbox', 'radio'].includes(e.type ?? '')) fail('check needs a checkbox or radio ref');
      return mkStep(kind, 'check', { selector: e.selector });
    }
    case 'fill': {
      const e = entryOf(s, vc);
      if (e.kind !== 'field' || ['checkbox', 'radio', 'select', 'file'].includes(e.type ?? '')) fail('fill needs a text-like field ref');
      let value = typeof s.value === 'string' ? s.value : fail('fill.value must be a string');
      if (value.length > 200) fail('fill.value is too long');
      if (e.type === 'password') value = '{{env.PASSWORD}}';
      envCheck(value, vc);
      return mkStep(kind, 'fill', { selector: e.selector, value });
    }
    case 'select': {
      const e = entryOf(s, vc);
      if (e.kind !== 'field' || e.type !== 'select') fail('select needs a select field ref');
      const value = str(s.value, 'select.value');
      if (e.options?.length && !e.options.includes(value)) fail(`"${value}" is not one of the options [${e.options.join(', ')}]`);
      return mkStep(kind, 'select', { selector: e.selector, value });
    }
    case 'press': {
      const key = str(s.key, 'press.key', 30);
      if (!vc.allowSideEffects && /^enter$/i.test(key)) fail('pressing Enter may submit a form (side effects forbidden)');
      return mkStep(kind, 'press', { ...(s.ref ? { selector: sel() } : {}), key });
    }
    case 'waitMs': {
      const ms = Number(s.ms);
      if (!Number.isInteger(ms) || ms < 0 || ms > 2000) fail('waitMs.ms must be 0-2000');
      return mkStep(kind, 'waitMs', { ms });
    }
    case 'assertText': return mkStep(kind, 'assertText', { selector: sel(), expected: str(s.expected, 'assertText.expected') });
    case 'assertUrl': {
      const expected = str(s.expected, 'assertUrl.expected', 300);
      return mkStep(kind, 'assertUrl', { expected, mode: s.mode === 'equals' ? 'equals' : 'contains' });
    }
    case 'assertCount': {
      const count = Number(s.count);
      if (!Number.isInteger(count) || count < 0 || count > 100) fail('assertCount.count must be 0-100');
      return mkStep(kind, 'assertCount', { selector: sel(), count });
    }
    case 'assertAttribute':
      // Some models put the expected attribute value in "value".
      if (!s.expected && typeof s.value === 'string') s.expected = s.value;
      return mkStep(kind, 'assertAttribute', { selector: sel(), attribute: str(s.attribute, 'assertAttribute.attribute', 60), expected: str(s.expected, 'assertAttribute.expected') });
  }
  return fail(`unsupported step "${s.type}"`);
}

/** Checks the model's output against the catalog and the safety rules; converts refs to selectors. */
export function validateAiTests(input: unknown, vc: ValidateCtx): { tests: ValidTest[]; rejected: Rejected[] } {
  const tests: ValidTest[] = [];
  const rejected: Rejected[] = [];
  const list: any[] = Array.isArray(input) ? input : Array.isArray((input as any)?.tests) ? (input as any).tests : [];
  if (list.length === 0) rejected.push({ name: '(response)', reason: 'no tests in the response' });
  const names = new Set<string>();

  for (const t of list.slice(0, vc.maxTests)) {
    const baseName = typeof t?.name === 'string' ? t.name.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
    try {
      if (baseName.length < 3) fail('test needs a name');
      if (!Array.isArray(t.steps) || t.steps.length === 0) fail('test has no steps');
      if (t.steps.length > MAX_STEPS) fail(`test has more than ${MAX_STEPS} steps`);
      let raw: RawStep[] = t.steps;

      if (raw[0]?.type !== 'navigate') {
        const firstRef = raw.find((s) => typeof s?.ref === 'string')?.ref as string | undefined;
        const idx = firstRef ? Number(/^p(\d+)-/.exec(firstRef)?.[1]) : NaN;
        const path = Number.isInteger(idx) ? vc.pagePaths[idx] : undefined;
        if (!path) fail('test does not start with navigate and its page could not be determined');
        raw = [{ type: 'navigate', url: path }, ...raw];
      }
      const steps = raw.map((s) => convertStep(s, vc));
      if (!steps.some((s) => s.kind === 'assertion')) fail('test has no assertion');

      let name = `[AI] ${baseName}`;
      for (let i = 2; names.has(name); i++) name = `[AI] ${baseName} (${i})`;
      names.add(name);
      tests.push({ name, raw, steps, page: (steps[0].params as any).url });
    } catch (err) {
      if (!(err instanceof Reject)) throw err;
      rejected.push({ name: baseName || '(unnamed)', reason: err.message });
    }
  }
  return { tests, rejected };
}

export const newTestId = (name: string) =>
  `t-ai-${name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 20)}-${uuid().slice(0, 5)}`;
