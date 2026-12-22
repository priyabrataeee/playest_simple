// Page scanner: reads the real DOM of one page and returns a plain-data
// inventory. Nothing here invents content — every value comes from the page.

export interface InvHeading { level: 1 | 2 | 3; text: string; id: string | null; testId: string | null; }

export interface InvLink {
  text: string; href: string; hrefAbs: string; target: string | null;
  sameOrigin: boolean; isMailto: boolean; isDownload: boolean; testId: string | null;
}

export interface InvField {
  /** input | textarea | select */
  tag: string;
  type: string;                 // text, email, password, checkbox, radio, file, select, textarea, ...
  name: string | null;
  id: string | null;
  testId: string | null;
  placeholder: string | null;
  label: string | null;
  required: boolean;
  pattern: string | null;
  min: string | null;
  max: string | null;
  minLength: number | null;
  maxLength: number | null;
  value: string | null;         // current value attribute (radio/checkbox value)
  options: { value: string; label: string }[];   // select only; enabled options
  autocomplete: string | null;
}

export interface InvForm {
  index: number;
  id: string | null;
  testId: string | null;
  action: string | null;
  method: string;
  noValidate: boolean;
  fields: InvField[];
  submit: InvButton | null;
}

export interface InvButton {
  tag: string;                  // button | input
  type: string | null;
  text: string;
  id: string | null;
  name: string | null;
  testId: string | null;
}

/** Visible or hidden text on the page (messages, list items, paragraphs). Used by the AI catalog. */
export interface InvText { tag: string; text: string; id: string | null; testId: string | null; role: string | null; hidden: boolean; }

export interface PageInventory {
  origin: string;
  finalUrl: string;
  pathAndSearch: string;
  title: string;
  lang: string | null;
  hasViewportMeta: boolean;
  headings: InvHeading[];
  links: InvLink[];
  forms: InvForm[];
  looseFields: InvField[];       // inputs that are not inside a <form>
  texts: InvText[];
  buttons: InvButton[];         // buttons outside forms or non-submit buttons
  imageCount: number;
  imagesMissingAlt: number;
  h1Count: number;
}

/** Runs inside the browser page. Must be self-contained (no outer references). */
function scanInPage(origin: string): Omit<PageInventory, 'origin' | 'finalUrl' | 'pathAndSearch'> {
  const doc = (globalThis as any).document;
  const clean = (s: string | null | undefined) => (s || '').replace(/\s+/g, ' ').trim();
  const tid = (e: any): string | null =>
    e.getAttribute('data-testid') || e.getAttribute('data-test') || e.getAttribute('data-qa') || null;
  const visible = (e: any) => !!(e.offsetParent !== null || e.getClientRects().length > 0);
  const DOWNLOAD = /\.(zip|pdf|png|jpg|jpeg|gif|svg|webp|webm|mp4|mp3|wav|doc|docx|xls|xlsx|csv|tar|gz|7z)$/i;

  const headings = Array.from(doc.querySelectorAll('h1, h2, h3'))
    .filter((e: any) => visible(e))
    .map((e: any) => ({
      level: parseInt(e.tagName.slice(1), 10) as 1 | 2 | 3,
      text: clean(e.textContent), id: e.id || null, testId: tid(e),
    }))
    .filter((h: any) => h.text.length > 2 && h.text.length < 200);

  const links = Array.from(doc.querySelectorAll('a[href]')).map((a: any) => {
    const href = a.getAttribute('href') || '';
    let hrefAbs = href; let sameOrigin = false;
    try { const u = new URL(href, doc.baseURI); hrefAbs = u.toString(); sameOrigin = u.origin === origin; } catch { /* mailto: etc. */ }
    const isMailto = href.startsWith('mailto:') || href.startsWith('tel:');
    const isDownload = a.hasAttribute('download') || DOWNLOAD.test(href.split('#')[0].split('?')[0]);
    return { text: clean(a.textContent), href, hrefAbs, target: a.getAttribute('target') || null,
             sameOrigin, isMailto, isDownload, testId: tid(a) };
  }).filter((l: any) => l.href !== '' && !l.href.startsWith('javascript:'));

  const labelFor = (el: any): string | null => {
    if (el.id) {
      const l = doc.querySelector(`label[for="${(globalThis as any).CSS.escape(el.id)}"]`);
      if (l) return clean(l.textContent) || null;
    }
    const wrap = el.closest('label');
    if (wrap) return clean(wrap.textContent) || null;
    return clean(el.getAttribute('aria-label')) || null;
  };
  const num = (v: string | null) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

  const btnOf = (e: any): any => ({
    tag: e.tagName.toLowerCase(), type: e.getAttribute('type'),
    text: clean(e.value || e.textContent || e.getAttribute('aria-label') || ''),
    id: e.id || null, name: e.getAttribute('name'), testId: tid(e),
  });

  const usable = (e: any) => {
    const t = (e.getAttribute('type') || '').toLowerCase();
    return !['hidden', 'submit', 'button', 'image', 'reset'].includes(t) && !e.disabled && !e.readOnly;
  };
  const fieldOf = (e: any) => {
        const tag = e.tagName.toLowerCase();
        const type = tag === 'select' ? 'select' : tag === 'textarea' ? 'textarea' : (e.getAttribute('type') || 'text').toLowerCase();
        return {
          tag, type, name: e.getAttribute('name'), id: e.id || null, testId: tid(e),
          placeholder: e.getAttribute('placeholder'), label: labelFor(e),
          required: e.required === true,
          pattern: e.getAttribute('pattern'), min: e.getAttribute('min'), max: e.getAttribute('max'),
          minLength: num(e.getAttribute('minlength')), maxLength: num(e.getAttribute('maxlength')),
          value: e.getAttribute('value'),
          options: tag === 'select'
            ? Array.from(e.options).filter((o: any) => !o.disabled).slice(0, 20).map((o: any) => ({ value: o.value, label: clean(o.textContent) }))
            : [],
          autocomplete: e.getAttribute('autocomplete'),
        };
      };

  const forms = Array.from(doc.querySelectorAll('form')).map((f: any, index: number) => {
    const fields = Array.from(f.querySelectorAll('input, textarea, select')).filter(usable).map(fieldOf);
    const submitEl: any = f.querySelector('button[type=submit], input[type=submit], button:not([type])');
    return {
      index, id: f.id || null, testId: tid(f), action: f.getAttribute('action'),
      method: (f.getAttribute('method') || 'get').toLowerCase(), noValidate: f.noValidate === true,
      fields, submit: submitEl ? btnOf(submitEl) : null,
    };
  });

  const buttons = Array.from(doc.querySelectorAll('button, input[type=button], [role=button]'))
    .filter((e: any) => visible(e) && !e.closest('form') && e.getAttribute('type') !== 'submit')
    .map(btnOf)
    .filter((b: any) => b.text.length > 0);

  const looseFields = Array.from(doc.querySelectorAll('input, textarea, select'))
    .filter((e: any) => !e.closest('form') && usable(e))
    .slice(0, 20)
    .map(fieldOf);

  const texts = Array.from(doc.querySelectorAll('p, li, td, dt, dd, label + span, [role=alert], [role=status], [aria-live], div[id], span[id], div[data-testid], span[data-testid]'))
    .filter((e: any) => !e.closest('nav, a, button, label, script, style, select')
      && !e.querySelector('p, li, div, form, table, ul, ol, input, select, textarea, button'))
    .map((e: any) => ({
      tag: e.tagName.toLowerCase(), text: clean(e.textContent), id: e.id || null, testId: tid(e),
      role: e.getAttribute('role'), hidden: !visible(e) || (globalThis as any).getComputedStyle(e).visibility === 'hidden',
    }))
    .filter((t: any) => t.text.length > 1 && t.text.length < 200)
    // hidden messages first: they are what tests need to assert after an action
    .sort((x: any, y: any) => Number(y.hidden) - Number(x.hidden))
    .slice(0, 30);

  const imgs = Array.from(doc.querySelectorAll('img'));
  return {
    title: clean(doc.title),
    lang: doc.documentElement.getAttribute('lang'),
    hasViewportMeta: !!doc.querySelector('meta[name="viewport"]'),
    headings, links, forms, looseFields, texts, buttons,
    imageCount: imgs.length,
    imagesMissingAlt: imgs.filter((i: any) => !i.hasAttribute('alt')).length,
    h1Count: headings.filter((h: any) => h.level === 1).length,
  };
}

export async function scanPage(page: any): Promise<PageInventory> {
  const parsed = new URL(page.url());
  const inv = await page.evaluate(scanInPage, parsed.origin);
  return {
    origin: parsed.origin,
    finalUrl: page.url(),
    pathAndSearch: (parsed.pathname || '/') + (parsed.search || ''),
    ...inv,
  };
}

/** Scroll the whole page so lazily-rendered content is attached before scanning. */
export async function autoScrollAll(page: any): Promise<void> {
  const startedAt = Date.now();
  let lastHeight = -1;
  for (let i = 0; i < 40; i++) {
    if (Date.now() - startedAt > 6_000) break;
    const height: number = await page.evaluate(() => {
      const w = (globalThis as any).window; const d = (globalThis as any).document;
      w.scrollBy(0, 800);
      return d.documentElement.scrollHeight;
    });
    await page.waitForTimeout(100);
    if (height === lastHeight) {
      const atBottom: boolean = await page.evaluate(() => {
        const w = (globalThis as any).window; const d = (globalThis as any).document;
        return (w.scrollY + w.innerHeight) >= (d.documentElement.scrollHeight - 5);
      });
      if (atBottom) break;
    }
    lastHeight = height;
  }
  await page.evaluate(() => (globalThis as any).window.scrollTo(0, 0));
  await page.waitForTimeout(80);
}
