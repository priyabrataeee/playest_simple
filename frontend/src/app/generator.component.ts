import { Component, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import type { TestSuite } from '@shared/types';
import { StateService } from './state.service';
import { API } from './api.config';

interface GenerateReport {
  pagesScanned: string[];
  generated: number;
  kept: number;
  verified: boolean;
  failing: { id: string; name: string; reason: string }[];
  notRun: string[];
  notes: string[];
  ai?: AiReport;
}

interface AiReport {
  used: boolean;
  goal?: string;
  testsAdded: number;
  addedByScope: { inRegion: number; eu: number; external: number };
  aiTests: { name: string; tierId: string; scope: 'in-region' | 'eu' | 'external'; page: string; repaired?: boolean }[];
  rejected: { name: string; reason: string }[];
  cacheHits: number;
  tiers: { id: string; scope: string; calls: number; inputTokens: number; outputTokens: number; estCostUsd: number | null }[];
  estCostUsd: number;
  budgetUsd: number;
  budgetReached: boolean;
}

interface AiStatus {
  enabled: boolean;
  region?: string;
  allowEuFallback?: boolean;
  allowExternal?: boolean;
  budgetUsd?: number;
  credentials?: 'ok' | 'missing';
  credentialsError?: string;
  tiers?: { id: string; provider: string; model: string; scope: string; label: string }[];
  providers?: { provider: string; label: string; external: boolean; serverKey: boolean; keyVariable?: string }[];
}

interface TierRow { provider: string; model: string; custom: boolean; }
interface ModelOpt { id: string; name?: string; inputPerM?: number; outputPerM?: number; tools?: boolean; }
interface ModelList { loading: boolean; models: ModelOpt[]; error?: string; loaded: boolean; }

const KEY_RE = /^[\x21-\x7e]{8,512}$/;          // same rule the backend applies
const KEYS_STORAGE = 'playtest.apiKeys';          // sessionStorage only, and only if the user opts in
const CUSTOM = '__custom__';
type GenMode = 'rules' | 'both' | 'ai';

@Component({
  selector: 'app-generator',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="card">
      <h2>Generate a suite from a URL</h2>
      <p class="hint" style="margin-top: 0;">
        Paste a URL — the backend opens it in Chromium, follows same-origin links,
        reads the real DOM of each page, and writes test cases for page content,
        navigation, links, buttons, accessibility basics and forms. Every selector
        comes from an element it actually saw, and each generated test is run once
        so only passing tests are kept. Edit the result in the Dashboard.
      </p>

      <label>Base URL</label>
      <input type="url" placeholder="https://example.com"
             [ngModel]="url()" (ngModelChange)="url.set($event); error.set(null)"
             (keydown.enter)="generate()"
             [disabled]="loading()"/>

      <div style="margin-top: 12px;">
        <div class="hint"><strong>What should it do?</strong></div>
        <label style="margin: 4px 0 0; display: block;">
          <input type="radio" name="runMode" [value]="false" [ngModel]="verify()" (ngModelChange)="verify.set($event)" [disabled]="loading()"/>
          Only write test cases <span style="color: var(--muted);">— nothing is clicked or typed</span>
        </label>
        <label style="margin: 4px 0 0; display: block;">
          <input type="radio" name="runMode" [value]="true" [ngModel]="verify()" (ngModelChange)="verify.set($event)" [disabled]="loading()"/>
          Write test cases and run them <span style="color: var(--muted);">— shows which pass and fail</span>
        </label>
      </div>
      <div class="row" style="margin-top: 12px; align-items: center; gap: 16px; flex-wrap: wrap;">
        <label style="margin: 0;">Pages to scan
          <select [ngModel]="maxPages()" (ngModelChange)="maxPages.set(+$event)" [disabled]="loading()" style="width: auto; margin-left: 6px;">
            <option *ngFor="let n of [1, 3, 5, 10, 15]" [ngValue]="n">{{ n }}</option>
          </select>
        </label>
        <label style="margin: 0;">
          <input type="checkbox" [ngModel]="includeSubmit()" (ngModelChange)="includeSubmit.set($event)" [disabled]="loading()"/>
          Include form-submit tests
        </label>
      </div>
      <div *ngIf="aiStatus()?.enabled" style="margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border);">
        <div class="hint"><strong>How should the tests be written?</strong></div>
        <label *ngFor="let m of MODES" style="margin: 4px 0 0; display: block;">
          <input type="radio" name="genMode" [value]="m.id" [ngModel]="mode()" (ngModelChange)="mode.set($event)" [disabled]="loading()"/>
          {{ m.label }} <span style="color: var(--muted);">— {{ m.note }}</span>
        </label>
        <div *ngIf="useAi()" class="hint" style="margin-top: 8px;">
          Models are tried top to bottom; a test only moves to the next model if the previous one could not get it passing.
          When running is on, a failing test is shown to the AI for one correction per model; if it still fails it stays in the list, marked failed.
        </div>

        <ng-container *ngIf="useAi()">
          <div class="hint" style="margin-top: 10px;"><strong>Models</strong> (cheapest first)</div>
          <div *ngFor="let r of rows(); let i = index" class="row" style="gap: 6px; align-items: center; margin-top: 6px; flex-wrap: wrap;">
            <span style="width: 18px; color: var(--muted);">{{ i + 1 }}.</span>
            <select style="width: auto;" [ngModel]="r.provider" (ngModelChange)="setProvider(i, $event)" [disabled]="loading()">
              <option *ngFor="let p of aiStatus()!.providers" [value]="p.provider">{{ p.label }}</option>
            </select>
            <select *ngIf="!r.custom" style="width: 280px; max-width: 100%;" [ngModel]="r.model" (ngModelChange)="onModelPick(i, $event)" [disabled]="loading()">
              <option value="">{{ modelPlaceholder(r.provider) }}</option>
              <option *ngFor="let m of optionsFor(r)" [value]="m.id">{{ optionLabel(m) }}</option>
              <option [value]="CUSTOM">Custom model ID…</option>
            </select>
            <input *ngIf="r.custom" type="text" style="width: 280px; max-width: 100%;" placeholder="model ID" spellcheck="false"
                   [ngModel]="r.model" (ngModelChange)="setModel(i, $event)" [disabled]="loading()"/>
            <button *ngIf="r.custom" class="ghost" (click)="backToList(i)" [disabled]="loading()" title="Pick from the list instead">list</button>
            <span class="hint" style="margin: 0;">{{ scopeText(r) }}</span>
            <button class="ghost" (click)="move(i, -1)" [disabled]="loading() || i === 0" title="Move up">↑</button>
            <button class="ghost" (click)="move(i, 1)" [disabled]="loading() || i === rows().length - 1" title="Move down">↓</button>
            <button class="ghost" (click)="removeRow(i)" [disabled]="loading()" title="Remove">✕</button>
          </div>
          <div class="row" style="margin-top: 8px; gap: 8px;">
            <button class="ghost" (click)="addRow()" [disabled]="loading() || rows().length >= 6">+ Add model</button>
            <button class="ghost" (click)="resetRows()" [disabled]="loading()">Reset to server defaults</button>
          </div>

          <ng-container *ngIf="externalProviders().length">
            <div class="hint" style="margin-top: 12px;"><strong>API keys</strong></div>
            <div *ngFor="let p of externalProviders()" style="margin-top: 6px;">
              <div class="row" style="gap: 8px; align-items: center; flex-wrap: wrap;">
                <label style="margin: 0; width: 130px;">{{ providerLabel(p) }}</label>
                <input type="password" autocomplete="off" spellcheck="false" style="width: 300px; max-width: 100%;"
                       [placeholder]="keyPlaceholder(p)"
                       [ngModel]="keys()[p] || ''" (ngModelChange)="setKey(p, $event)" [disabled]="loading()"/>
                <button class="ghost" (click)="loadModels(p)" [disabled]="loading() || lists()[p]?.loading || !canLoad(p)">
                  {{ lists()[p]?.loading ? 'Loading…' : lists()[p]?.loaded ? 'Reload models' : 'Load models' }}
                </button>
                <span *ngIf="lists()[p]?.loaded && !lists()[p]?.error" class="hint" style="margin: 0;">{{ lists()[p]!.models.length }} models</span>
              </div>
              <div *ngIf="keys()[p] && !keyValid(p)" class="hint" style="color: #fca5a5;">Keys are 8-512 visible characters with no spaces.</div>
              <div *ngIf="lists()[p]?.error" class="hint" style="color: #fca5a5;">{{ lists()[p]!.error }}</div>
            </div>
            <label style="margin-top: 6px;">
              <input type="checkbox" [ngModel]="rememberKeys()" (ngModelChange)="setRemember($event)" [disabled]="loading()"/>
              Remember keys for this browser tab
            </label>
            <div class="hint">
              Keys are sent only to your local backend, once per request, and used for that request only. They are never saved to a file,
              added to the suite or its exports, logged, or sent back. Without the box above, they exist only in this page's memory
              (gone on reload); with it, they stay in this tab's session storage until the tab is closed.
            </div>

            <label style="margin-top: 8px;">
              <input type="checkbox" [ngModel]="consent()" (ngModelChange)="consent.set($event)" [disabled]="loading()"/>
              I understand that page content (headings, link and button text, form labels, page text and messages) will be sent to
              <strong>{{ externalLabels() }}</strong>, outside AWS and with no EU or {{ aiStatus()!.region }} guarantee.
            </label>
          </ng-container>

          <label style="margin-top: 10px;">Goal (optional)</label>
          <textarea rows="2" maxlength="500" style="width: 100%;"
                    placeholder="e.g. Fill in the contact form with invalid data and check the errors"
                    [ngModel]="goal()" (ngModelChange)="goal.set($event)" [disabled]="loading()"></textarea>
          <label *ngIf="hasEuRow() && aiStatus()!.allowEuFallback" style="margin-top: 6px;">
            <input type="checkbox" [ngModel]="allowEuFallback()" (ngModelChange)="allowEuFallback.set($event)" [disabled]="loading()"/>
            Allow EU-wide AWS models (<code>eu.</code>) when the {{ aiStatus()!.region }} model fails
          </label>
          <div *ngIf="aiStatus()!.credentials === 'missing' && hasBedrockRow()" class="hint" style="color: #fca5a5;">
            ⚠ AWS credentials not found on the backend: {{ aiStatus()!.credentialsError }}
          </div>
          <div *ngIf="aiBlocker() as b" class="hint" style="color: #fbbf24; margin-top: 6px;">{{ b }}</div>
        </ng-container>
      </div>

      <div *ngIf="includeSubmit()" class="hint" style="color: #fbbf24; margin-top: 6px;">
        ⚠ Submit tests send real form data to the target, once while generating and again on every run. Use only on systems where that is safe.
      </div>

      <div class="row" style="margin-top: 12px;">
        <button (click)="generate()" [disabled]="!canGenerate()">
          {{ loading() ? '⟳ Generating…' : '▶ Generate' }}
        </button>
        <button class="ghost" (click)="downloadJson()" [disabled]="!suite()?.tests?.length">Download JSON</button>
        <button class="ghost" (click)="copyToClipboard()" [disabled]="!suite()?.tests?.length">Copy JSON</button>
        <button class="ghost" (click)="sendToDashboard()" [disabled]="!suite()?.tests?.length">Send to Dashboard →</button>
      </div>

      <div *ngIf="error()" style="margin-top: 12px; color: #fca5a5;">
        <strong>Error:</strong> {{ error() }}
      </div>
      <div *ngIf="copied()" style="margin-top: 8px; color: var(--success); font-size: 12px;">
        ✓ Copied to clipboard.
      </div>
    </div>

    <div class="card" *ngIf="suite()">
      <h2>
        Result
        <span style="color: var(--muted); text-transform: none; letter-spacing: 0;">
          — {{ suite()!.tests.length }} test{{ suite()!.tests.length === 1 ? '' : 's' }},
          {{ totalSteps() }} step{{ totalSteps() === 1 ? '' : 's' }} · {{ suite()!.baseUrl }}
        </span>
      </h2>

      <div *ngIf="report() as r" class="hint" style="margin-bottom: 10px;">
        Scanned {{ r.pagesScanned.length }} page{{ r.pagesScanned.length === 1 ? '' : 's' }}
        ({{ r.pagesScanned.join(', ') }}).
        <ng-container *ngIf="r.verified">Ran the tests: {{ suite()!.tests.length - r.failing.length - r.notRun.length }} passed, {{ r.failing.length }} failed<span *ngIf="r.notRun.length">, {{ r.notRun.length }} not run</span>.</ng-container>
        <ng-container *ngIf="!r.verified">Written only — no test was run.</ng-container>
        <details *ngIf="r.failing.length" open style="margin-top: 6px;">
          <summary>{{ r.failing.length }} test{{ r.failing.length === 1 ? '' : 's' }} with failing steps (kept in the suite)</summary>
          <ul style="margin: 4px 0 0 20px;"><li *ngFor="let f of r.failing"><strong>{{ f.name }}</strong> — {{ f.reason }}</li></ul>
        </details>
        <details *ngIf="r.notes.length" style="margin-top: 6px;">
          <summary>{{ r.notes.length }} note{{ r.notes.length === 1 ? '' : 's' }}</summary>
          <ul style="margin: 4px 0 0 20px;"><li *ngFor="let n of r.notes">{{ n }}</li></ul>
        </details>
      </div>

      <div *ngIf="report()?.ai as a" class="hint" style="margin-bottom: 10px;">
        <strong>AI:</strong> added {{ a.testsAdded }} test{{ a.testsAdded === 1 ? '' : 's' }}
        ({{ a.addedByScope.inRegion }} processed in {{ aiStatus()?.region }}, {{ a.addedByScope.eu }} EU-wide, {{ a.addedByScope.external }} by external providers).
        Estimated cost ≈ \${{ a.estCostUsd }} of \${{ a.budgetUsd }} budget<span *ngIf="a.budgetReached"> (budget reached)</span>.
        <span *ngIf="a.cacheHits">{{ a.cacheHits }} reused from cache.</span>
        <details style="margin-top: 4px;">
          <summary>Model usage</summary>
          <ul style="margin: 4px 0 0 20px;">
            <li *ngFor="let t of a.tiers">{{ t.id }} ({{ t.scope }}) — {{ t.calls }} call{{ t.calls === 1 ? '' : 's' }},
              {{ t.inputTokens }} in / {{ t.outputTokens }} out<span *ngIf="t.estCostUsd !== null"> ≈ \${{ t.estCostUsd }}</span></li>
          </ul>
        </details>
        <details *ngIf="a.rejected.length" style="margin-top: 4px;">
          <summary>{{ a.rejected.length }} AI suggestion(s) rejected as invalid or unsafe</summary>
          <ul style="margin: 4px 0 0 20px;"><li *ngFor="let r of a.rejected"><strong>{{ r.name }}</strong> — {{ r.reason }}</li></ul>
        </details>
      </div>

      <div class="hint" style="margin-bottom: 6px;">Test cases</div>
      <ul style="margin: 0 0 12px 20px; color: var(--text); font-size: 13px;">
        <li *ngFor="let t of suite()!.tests">
          <strong>{{ t.name }}</strong>
          <span *ngIf="status(t.id) as st" style="margin-left: 6px; font-size: 11px;" [style.color]="st === 'passed' ? 'var(--success)' : st === 'failed' ? '#fca5a5' : 'var(--muted)'">{{ st }}</span>
          <span *ngIf="badge(t.name) as b" style="margin-left: 6px; font-size: 11px; padding: 1px 6px; border: 1px solid var(--border); border-radius: 8px; color: var(--muted);">{{ b }}</span>
          <span style="color: var(--muted); font-family: monospace; font-size: 12px;"> — {{ t.steps.length }} steps</span>
        </li>
      </ul>

      <pre class="json-view">{{ prettyJson() }}</pre>
    </div>
  `,
  styles: [`
    .json-view {
      background: #0a0f1c;
      color: #f8fafc;
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 12px;
      font-size: 12px;
      font-family: 'Consolas', 'Menlo', monospace;
      overflow-x: auto;
      max-height: 500px;
      overflow-y: auto;
      margin: 0;
    }
  `],
})
export class GeneratorComponent {
  url = signal<string>('');
  loading = signal(false);
  error = signal<string | null>(null);
  suite = signal<TestSuite | null>(null);
  copied = signal(false);
  report = signal<GenerateReport | null>(null);
  maxPages = signal(5);
  verify = signal(true);
  includeSubmit = signal(false);
  aiStatus = signal<AiStatus | null>(null);
  readonly MODES: { id: GenMode; label: string; note: string }[] = [
    { id: 'rules', label: 'Automatic only', note: 'built-in rules, no AI' },
    { id: 'both', label: 'Automatic + AI', note: 'rules first, then AI adds what is missing' },
    { id: 'ai', label: 'AI only', note: 'every test is written by the AI' },
  ];
  mode = signal<GenMode>('rules');
  useAi = computed(() => this.mode() !== 'rules' && !!this.aiStatus()?.enabled);
  goal = signal('');
  allowEuFallback = signal(true);
  rows = signal<TierRow[]>([]);
  keys = signal<Record<string, string>>({});
  lists = signal<Record<string, ModelList | undefined>>({});
  rememberKeys = signal(false);
  consent = signal(false);
  readonly CUSTOM = CUSTOM;

  totalSteps = computed(() => (this.suite()?.tests.reduce((n, t) => n + t.steps.length, 0)) ?? 0);
  prettyJson = computed(() => this.suite() ? JSON.stringify(this.suite(), null, 2) : '');

  constructor(private state: StateService, private router: Router) {
    try {
      const saved = sessionStorage.getItem(KEYS_STORAGE);
      if (saved) { this.keys.set(JSON.parse(saved)); this.rememberKeys.set(true); }
    } catch { /* storage unavailable */ }
    fetch(`${API}/generate/ai-status`)
      .then((r) => (r.ok ? r.json() : null))
      .then((s: AiStatus | null) => { this.aiStatus.set(s); this.resetRows(); })
      .catch(() => this.aiStatus.set(null));
  }

  // ── model cascade editor ──────────────────────────────────────────────────
  resetRows() {
    this.rows.set((this.aiStatus()?.tiers ?? []).map((t) => ({ provider: t.provider, model: t.model, custom: false })));
    this.rows().forEach((r) => this.autoLoad(r.provider));
  }
  addRow() {
    if (this.rows().length >= 6) return;
    const used = new Set(this.rows().map((r) => r.provider));
    const next = (this.aiStatus()?.providers ?? []).find((p) => !used.has(p.provider))?.provider ?? 'openrouter';
    this.rows.update((rs) => [...rs, { provider: next, model: '', custom: false }]);
    this.autoLoad(next);
  }
  removeRow(i: number) { this.rows.update((rs) => rs.filter((_, j) => j !== i)); }
  move(i: number, d: number) {
    this.rows.update((rs) => { const a = [...rs]; const j = i + d; if (j < 0 || j >= a.length) return a; [a[i], a[j]] = [a[j], a[i]]; return a; });
  }
  setProvider(i: number, provider: string) {
    this.rows.update((rs) => rs.map((r, j) => (j === i ? { provider, model: '', custom: false } : r)));
    this.autoLoad(provider);
  }
  setModel(i: number, model: string) { this.rows.update((rs) => rs.map((r, j) => (j === i ? { ...r, model } : r))); }
  onModelPick(i: number, v: string) {
    if (v === CUSTOM) this.rows.update((rs) => rs.map((r, j) => (j === i ? { ...r, custom: true, model: '' } : r)));
    else this.setModel(i, v);
  }
  backToList(i: number) { this.rows.update((rs) => rs.map((r, j) => (j === i ? { ...r, custom: false, model: '' } : r))); }

  /** Models for a row's dropdown: what the provider listed, plus the row's current value if it is not listed. */
  optionsFor(r: TierRow): ModelOpt[] {
    const listed = r.provider === 'bedrock'
      ? (this.aiStatus()?.tiers ?? []).filter((t) => t.provider === 'bedrock').map((t) => ({ id: t.model }))
      : this.lists()[r.provider]?.models ?? [];
    return r.model && r.model !== CUSTOM && !listed.some((m) => m.id === r.model) ? [{ id: r.model }, ...listed] : listed;
  }
  optionLabel(m: ModelOpt): string {
    const price = m.inputPerM !== undefined && m.outputPerM !== undefined
      ? (m.inputPerM === 0 && m.outputPerM === 0 ? ' · free' : ` · $${m.inputPerM}/$${m.outputPerM} per M`) : '';
    return `${m.id}${m.tools === false ? ' · no tool calling' : ''}${price}`;
  }
  modelPlaceholder(provider: string): string {
    const l = this.lists()[provider];
    if (provider === 'bedrock') return '— choose a model —';
    return l?.loading ? 'Loading models…' : l?.loaded ? '— choose a model —' : 'Load models first, or use Custom…';
  }
  providerLabel(p: string): string { return this.aiStatus()?.providers?.find((x) => x.provider === p)?.label ?? p; }
  private isExternal(p: string): boolean { return !!this.aiStatus()?.providers?.find((x) => x.provider === p)?.external; }
  externalProviders(): string[] { return [...new Set(this.rows().map((r) => r.provider).filter((p) => this.isExternal(p)))]; }
  externalLabels(): string { return this.externalProviders().map((p) => this.providerLabel(p)).join(', '); }
  hasBedrockRow(): boolean { return this.rows().some((r) => r.provider === 'bedrock'); }
  hasEuRow(): boolean { return this.rows().some((r) => r.provider === 'bedrock' && /^eu\./i.test(r.model)); }
  scopeText(r: TierRow): string {
    if (this.isExternal(r.provider)) return 'external — outside AWS';
    return /^eu\./i.test(r.model) ? 'AWS, EU-wide' : r.model ? `AWS, ${this.aiStatus()?.region ?? 'in-region'} only` : '';
  }

  // ── API keys (memory only unless the user opts in to session storage) ─────
  keyPlaceholder(p: string): string {
    const info = this.aiStatus()?.providers?.find((x) => x.provider === p);
    return info?.serverKey ? `Using ${info.keyVariable} from the server — paste a key to override` : 'Paste API key';
  }
  setKey(p: string, v: string) {
    const t = (v ?? '').trim();
    this.keys.update((k) => { const n = { ...k }; if (t) n[p] = t; else delete n[p]; return n; });
    this.persistKeys();
  }
  keyValid(p: string): boolean { return KEY_RE.test(this.keys()[p] ?? ''); }
  hasKey(p: string): boolean { return this.keyValid(p) || !!this.aiStatus()?.providers?.find((x) => x.provider === p)?.serverKey; }
  setRemember(on: boolean) {
    this.rememberKeys.set(on);
    if (!on) { try { sessionStorage.removeItem(KEYS_STORAGE); } catch { /* ignore */ } } else this.persistKeys();
  }
  private persistKeys() {
    if (!this.rememberKeys()) return;
    try { sessionStorage.setItem(KEYS_STORAGE, JSON.stringify(this.keys())); } catch { /* ignore */ }
  }

  // ── model lists ───────────────────────────────────────────────────────────
  canLoad(p: string): boolean { return p === 'openrouter' || this.hasKey(p); }
  private autoLoad(p: string) {
    if (this.isExternal(p) && this.canLoad(p) && !this.lists()[p]) this.loadModels(p);
  }
  async loadModels(p: string) {
    this.lists.update((l) => ({ ...l, [p]: { loading: true, models: l[p]?.models ?? [], loaded: false } }));
    try {
      const res = await fetch(`${API}/generate/ai-models`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: p, ...(this.keyValid(p) ? { apiKey: this.keys()[p] } : {}) }),
      });
      const body = await res.json().catch(() => ({}));
      const msg = !res.ok ? (Array.isArray(body?.message) ? body.message.join('; ') : body?.message || body?.error || `HTTP ${res.status}`) : body?.error;
      this.lists.update((l) => ({ ...l, [p]: { loading: false, loaded: !msg, models: body?.models ?? [], error: msg } }));
    } catch (err: any) {
      this.lists.update((l) => ({ ...l, [p]: { loading: false, loaded: false, models: [], error: `Cannot reach backend: ${err?.message || err}` } }));
    }
  }

  /** Why Generate is blocked, if AI is on and the setup is incomplete. */
  aiBlocker(): string | null {
    if (!this.useAi()) return null;
    const rs = this.rows();
    if (rs.length === 0) return 'Add at least one model.';
    const missing = rs.findIndex((r) => !r.model.trim());
    if (missing >= 0) return `Choose a model for row ${missing + 1}.`;
    for (const p of this.externalProviders()) {
      if (this.keys()[p] && !this.keyValid(p)) return `The ${this.providerLabel(p)} key is not valid.`;
      if (!this.hasKey(p)) return `Enter an API key for ${this.providerLabel(p)}.`;
    }
    if (this.externalProviders().length && !this.consent()) return 'Tick the box confirming page content may be sent to the external providers.';
    return null;
  }

  /** "AI · region" / "AI · EU" for AI-written tests, so you can see where each was processed. */
  status(id: string): 'passed' | 'failed' | 'not run' | null {
    const r = this.report();
    if (!r) return null;
    if (r.failing.some((f) => f.id === id)) return 'failed';
    return r.notRun.includes(id) ? 'not run' : 'passed';
  }

  badge(name: string): string | null {
    const t = this.report()?.ai?.aiTests.find((x) => x.name === name);
    if (!t) return null;
    if (t.scope === 'external') return `AI · ${t.tierId.split(':')[0]} (external)${t.repaired ? ' · rewritten after failing' : ''}`;
    return (t.scope === 'eu' ? 'AI · EU' : `AI · ${this.aiStatus()?.region ?? 'in-region'}`) + (t.repaired ? ' · rewritten after failing' : '');
  }

  canGenerate(): boolean {
    return !this.loading() && /^https?:\/\/.+/i.test(this.url().trim()) && !this.aiBlocker();
  }

  private aiPayload() {
    const ext = this.externalProviders();
    const apiKeys: Record<string, string> = {};
    for (const p of ext) if (this.keyValid(p)) apiKeys[p] = this.keys()[p];
    return {
      ai: true,
      aiOnly: this.mode() === 'ai',
      goal: this.goal().trim() || undefined,
      tiers: this.rows().map((r) => ({ provider: r.provider, model: r.model.trim() })),
      allowEuFallback: this.allowEuFallback(),
      allowExternal: ext.length > 0 && this.consent(),
      ...(Object.keys(apiKeys).length ? { apiKeys } : {}),
    };
  }

  async generate() {
    if (!this.canGenerate()) return;
    this.loading.set(true);
    this.error.set(null);
    this.suite.set(null);
    this.report.set(null);
    this.copied.set(false);

    try {
      const res = await fetch(`${API}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: this.url().trim(),
          maxPages: this.maxPages(),
          verify: this.verify(),
          includeSubmit: this.includeSubmit(),
          ...(this.useAi() ? this.aiPayload() : {}),
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const detail = body?.detail || body?.message || `${res.status}`;
        this.error.set(`Backend refused: ${Array.isArray(detail) ? detail.join('; ') : detail}`);
        return;
      }
      const result = (await res.json()) as { suite: TestSuite; report: GenerateReport };
      this.suite.set(result.suite);
      this.report.set(result.report);
    } catch (err: any) {
      this.error.set(`Cannot reach backend at ${API}: ${err?.message || err}`);
    } finally {
      this.loading.set(false);
    }
  }

  downloadJson() {
    const s = this.suite();
    if (!s) return;
    const blob = new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const safe = (s.name || 'generated').replace(/[^a-z0-9_-]+/gi, '_');
    a.href = url;
    a.download = `playtest-${safe}-${ts}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }

  async copyToClipboard() {
    const s = this.suite();
    if (!s) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(s, null, 2));
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 2000);
    } catch (err: any) {
      this.error.set(`Copy failed: ${err?.message || err}`);
    }
  }

  sendToDashboard() {
    const s = this.suite();
    if (!s) return;
    this.state.setSuite(s);
    this.router.navigateByUrl('/');
  }
}
