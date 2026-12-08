import type { TestSuite } from '@shared/types';
import { specFor } from '@shared/types';
import type { StoredResult } from './state.service';

function esc(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function timestamp(): string {
  const d = new Date();
  return d.toISOString().replace(/[:.]/g, '-');
}

function hostFromUrl(url: string): string {
  try { return new URL(url).host || 'suite'; } catch { return 'suite'; }
}

export function downloadJsonReport(suite: TestSuite, results: StoredResult[]) {
  const payload = {
    generatedAt: new Date().toISOString(),
    suite: {
      name: suite.name,
      baseUrl: suite.baseUrl,
      testCount: suite.tests.length,
      setupStepCount: suite.setupSteps.length,
    },
    summary: {
      passed:  results.filter(r => r.status === 'passed').length,
      failed:  results.filter(r => r.status === 'failed').length,
      skipped: results.filter(r => r.status === 'skipped').length,
      total:   results.length,
    },
    results,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const name = `${(suite.name || hostFromUrl(suite.baseUrl)).replace(/[^a-z0-9_-]+/gi, '_')}-${timestamp()}.report.json`;
  triggerDownload(blob, name);
}

// Beyond this size, prompt the user before embedding all screenshots. Very
// large reports jank the browser on generation and are unwieldy to open.
const HTML_REPORT_SOFT_LIMIT_BYTES = 20 * 1024 * 1024; // 20 MB

export interface HtmlReportOptions {
  /** Skip embedding screenshots for passed steps (they don't get one anyway). */
  onlyFailureScreenshots?: boolean;
  /** If total embedded image bytes exceed this, drop screenshots entirely. */
  maxImageBytes?: number;
}

export function downloadHtmlReport(suite: TestSuite, results: StoredResult[], opts: HtmlReportOptions = {}) {
  const passed  = results.filter(r => r.status === 'passed').length;
  const failed  = results.filter(r => r.status === 'failed').length;
  const skipped = results.filter(r => r.status === 'skipped').length;

  // Screenshot size budget: count bytes and decide up-front.
  const maxBytes = opts.maxImageBytes ?? HTML_REPORT_SOFT_LIMIT_BYTES;
  let imageBytes = 0;
  for (const r of results) if (r.screenshot) imageBytes += r.screenshot.length;
  const dropImages = imageBytes > maxBytes;
  if (dropImages) {
    // Ask the user; if they say cancel we still generate but without embedded images.
    const goAnyway = confirm(
      `This report would embed ~${(imageBytes / 1024 / 1024).toFixed(1)} MB of screenshots. ` +
      `That's beyond the ${(maxBytes / 1024 / 1024).toFixed(0)} MB limit and may hang the browser. ` +
      `Click OK to generate the report WITHOUT embedded screenshots. Cancel to skip generation.`,
    );
    if (!goAnyway) return;
  }

  // Group results by testId, preserving order of appearance.
  const groups = new Map<string, { name: string; results: StoredResult[] }>();
  for (const r of results) {
    const g = groups.get(r.testId) ?? { name: r.testName, results: [] };
    g.results.push(r);
    groups.set(r.testId, g);
  }

  const testBlocks = Array.from(groups.values()).map(({ name, results: rs }) => {
    const testStatus = rs.some(r => r.status === 'failed')
      ? 'failed' : rs.every(r => r.status === 'passed') ? 'passed' : 'skipped';
    const rows = rs.map((r, i) => `
      <div class="step step-${r.status}">
        <div class="step-head">
          <span class="badge b-${r.status}">${r.status}</span>
          <strong>${esc(String(i + 1))}. ${esc(specFor(r.step.type as any)?.label ?? r.step.type)}</strong>
          <span class="dur">${r.durationMs}ms</span>
        </div>
        <pre class="params">${esc(JSON.stringify(r.step.params, null, 2))}</pre>
        ${r.error ? `<div class="err"><strong>Error</strong><pre>${esc(r.error)}</pre></div>` : ''}
        ${r.screenshot && !dropImages ? `<div class="shot"><img src="${r.screenshot}" alt="failure screenshot"/></div>` : ''}
        ${r.consoleMessages?.length ? `<div class="err"><strong>Console (${r.consoleMessages.length})</strong><pre>${esc(r.consoleMessages.map(m => `[${m.type}] ${m.text}`).join('\n'))}</pre></div>` : ''}
        ${r.networkFailures?.length ? `<div class="err"><strong>Network failures (${r.networkFailures.length})</strong><pre>${esc(r.networkFailures.map(n => `${n.method} ${n.url} ${n.status ?? n.errorText ?? ''}`).join('\n'))}</pre></div>` : ''}
      </div>
    `).join('\n');
    return `
      <section class="test">
        <header>
          <span class="badge b-${testStatus}">${testStatus}</span>
          <h3>${esc(name)}</h3>
        </header>
        ${rows}
      </section>
    `;
  }).join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Playtest Report — ${esc(suite.name)}</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0f172a; color: #e2e8f0; margin: 0; padding: 24px; }
  h1 { margin: 0 0 4px 0; font-size: 22px; }
  .sub { color: #94a3b8; font-size: 13px; margin-bottom: 20px; }
  .summary { display: flex; gap: 16px; margin-bottom: 24px; flex-wrap: wrap; }
  .summary .stat { background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 12px 16px; min-width: 120px; }
  .summary .stat .label { color: #94a3b8; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; }
  .summary .stat .value { font-size: 24px; font-weight: 600; font-family: monospace; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: white; }
  .b-passed { background: #10b981; }
  .b-failed { background: #ef4444; }
  .b-skipped { background: #64748b; }
  section.test { background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 12px 16px; margin-bottom: 16px; }
  section.test header { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
  section.test h3 { margin: 0; font-size: 16px; }
  .step { background: #273449; border-radius: 6px; padding: 10px 12px; margin-bottom: 8px; border-left: 3px solid #64748b; }
  .step-passed  { border-left-color: #10b981; }
  .step-failed  { border-left-color: #ef4444; }
  .step-skipped { border-left-color: #64748b; }
  .step-head { display: flex; gap: 10px; align-items: center; }
  .step-head strong { flex: 1; }
  .step-head .dur { color: #94a3b8; font-family: monospace; font-size: 12px; }
  pre.params, .err pre { background: #0a0f1c; color: #f8fafc; padding: 10px; border-radius: 6px; font-size: 12px; overflow-x: auto; margin: 8px 0 0 0; }
  .err pre { color: #fca5a5; }
  .shot img { max-width: 100%; border-radius: 6px; margin-top: 8px; border: 1px solid #334155; }
  footer { color: #64748b; font-size: 11px; margin-top: 20px; text-align: center; }
</style>
</head>
<body>
  <h1>${esc(suite.name)}</h1>
  <div class="sub">Base URL: ${esc(suite.baseUrl)} · Generated ${new Date().toLocaleString()}</div>
  <div class="summary">
    <div class="stat"><div class="label">Passed</div><div class="value" style="color: #10b981;">${passed}</div></div>
    <div class="stat"><div class="label">Failed</div><div class="value" style="color: #ef4444;">${failed}</div></div>
    <div class="stat"><div class="label">Skipped</div><div class="value" style="color: #64748b;">${skipped}</div></div>
    <div class="stat"><div class="label">Total</div><div class="value">${results.length}</div></div>
  </div>
  ${testBlocks || '<p>No results.</p>'}
  <footer>Generated by Playtest</footer>
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html' });
  const name = `${(suite.name || hostFromUrl(suite.baseUrl)).replace(/[^a-z0-9_-]+/gi, '_')}-${timestamp()}.report.html`;
  triggerDownload(blob, name);
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}
