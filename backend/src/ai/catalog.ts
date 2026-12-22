import type { PageInventory } from '../generate/inventory';
import { buttonSelector, fieldSelector, formScope, headingSelector, linkSelector, textSelector, Uniq } from '../generate/builders';

/**
 * The only elements the model may refer to. Each has a selector already
 * verified to match exactly one element, and the model names it by `ref`,
 * never by a selector of its own — so it cannot invent one.
 */
export interface CatalogEntry {
  ref: string;
  kind: 'heading' | 'link' | 'button' | 'field' | 'submit' | 'text';
  hidden?: boolean;       // present in the page but not shown until something happens
  selector: string;
  text?: string;
  type?: string;          // field type
  href?: string;
  label?: string;
  required?: boolean;
  options?: string[];     // select option values
  form?: string;
}

export interface PageCatalog { index: number; path: string; title: string; entries: CatalogEntry[]; }

const clip = (s: string | null | undefined, n: number) => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

const MAX = { headings: 12, links: 25, buttons: 12, forms: 4, fields: 20 };

export async function buildCatalog(inv: PageInventory, uniq: Uniq, index: number): Promise<PageCatalog> {
  const entries: CatalogEntry[] = [];
  const seen = new Set<string>();
  let n = 0;
  const add = (e: Omit<CatalogEntry, 'ref'>) => {
    if (seen.has(e.selector)) return;
    seen.add(e.selector);
    entries.push({ ref: `p${index}-${e.kind[0]}${++n}`, ...e });
  };

  let c = 0;
  for (const h of inv.headings) {
    if (c >= MAX.headings) break;
    const selector = await headingSelector(h, uniq);
    if (selector) { add({ kind: 'heading', selector, text: clip(h.text, 80), type: `h${h.level}` }); c++; }
  }
  c = 0;
  for (const l of inv.links) {
    if (c >= MAX.links) break;
    if (l.isMailto || l.href === '#') continue;
    const selector = await linkSelector(l, uniq);
    if (selector) { add({ kind: 'link', selector, text: clip(l.text || l.href, 60), href: clip(l.href, 100) }); c++; }
  }
  c = 0;
  for (const b of inv.buttons) {
    if (c >= MAX.buttons) break;
    const selector = await buttonSelector(b, uniq);
    if (selector) { add({ kind: 'button', selector, text: clip(b.text, 50) }); c++; }
  }
  for (const form of inv.forms.slice(0, MAX.forms)) {
    const fname = form.id ? `#${form.id}` : `form${form.index + 1}`;
    const radios = new Set<string>();
    let fc = 0;
    for (const f of form.fields) {
      if (fc >= MAX.fields || f.type === 'file') continue;
      if (f.type === 'radio' && f.name) { if (radios.has(f.name)) continue; radios.add(f.name); }
      const selector = await fieldSelector(f, form, uniq);
      if (!selector) continue;
      add({
        kind: 'field', selector, type: f.type, form: fname, required: f.required || undefined,
        label: clip(f.label || f.placeholder || f.name, 50),
        options: f.type === 'select' ? f.options.filter((o) => o.value !== '').map((o) => o.value).slice(0, 12) : undefined,
      });
      fc++;
    }
    if (form.submit) {
      const selector = await buttonSelector(form.submit, uniq, formScope(form));
      if (selector) add({ kind: 'submit', selector, text: clip(form.submit.text, 40), form: fname });
    }
  }
  let lc = 0;
  for (const f of inv.looseFields ?? []) {
    if (lc >= MAX.fields || f.type === 'file') continue;
    const selector = await fieldSelector(f, null, uniq);
    if (!selector) continue;
    add({
      kind: 'field', selector, type: f.type, form: 'no form', required: f.required || undefined,
      label: clip(f.label || f.placeholder || f.name, 50),
      options: f.type === 'select' ? f.options.filter((o) => o.value !== '').map((o) => o.value).slice(0, 12) : undefined,
    });
    lc++;
  }
  for (const t of inv.texts ?? []) {
    const selector = await textSelector(t, uniq);
    if (selector) add({ kind: 'text', selector, text: clip(t.text, 80), hidden: t.hidden || undefined });
  }
  return { index, path: inv.pathAndSearch, title: clip(inv.title, 80), entries };
}

/** One compact line per element; far fewer tokens than JSON. */
export function renderCatalogs(pages: PageCatalog[]): string {
  return pages.map((p) => {
    const lines = p.entries.map((e) => {
      switch (e.kind) {
        case 'heading': return `${e.ref} ${e.type} "${e.text}"`;
        case 'text': return `${e.ref} text${e.hidden ? ' [hidden]' : ''} "${e.text}"`;
        case 'link': return `${e.ref} link "${e.text}" -> ${e.href}`;
        case 'button': return `${e.ref} button "${e.text}"`;
        case 'submit': return `${e.ref} submit "${e.text}" (${e.form})`;
        default: return `${e.ref} field:${e.type} "${e.label ?? ''}"${e.required ? ' required' : ''}${e.options?.length ? ` options=[${e.options.join('|')}]` : ''} (${e.form})`;
      }
    });
    return `PAGE ${p.index} path=${p.path} title="${p.title}"\n${lines.join('\n')}`;
  }).join('\n\n');
}
