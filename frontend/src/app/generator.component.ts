import { Component, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import type { TestSuite } from '@shared/types';

interface GenerateReport {
  pagesScanned: string[];
  generated: number;
  kept: number;
  verified: boolean;
  dropped: { name: string; reason: string }[];
  notes: string[];
}
import { StateService } from './state.service';

import { API } from './api.config';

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

      <div class="row" style="margin-top: 12px; align-items: center; gap: 16px; flex-wrap: wrap;">
        <label style="margin: 0;">Pages to scan
          <select [ngModel]="maxPages()" (ngModelChange)="maxPages.set(+$event)" [disabled]="loading()" style="width: auto; margin-left: 6px;">
            <option *ngFor="let n of [1, 3, 5, 10, 15]" [ngValue]="n">{{ n }}</option>
          </select>
        </label>
        <label style="margin: 0;">
          <input type="checkbox" [ngModel]="verify()" (ngModelChange)="verify.set($event)" [disabled]="loading()"/>
          Verify tests (drop any that fail)
        </label>
        <label style="margin: 0;">
          <input type="checkbox" [ngModel]="includeSubmit()" (ngModelChange)="includeSubmit.set($event)" [disabled]="loading()"/>
          Include form-submit tests
        </label>
      </div>
      <div *ngIf="includeSubmit()" class="hint" style="color: #fbbf24; margin-top: 6px;">
        ⚠ Submit tests send real form data to the target, once while generating and again on every run. Use only on systems where that is safe.
      </div>

      <div class="row" style="margin-top: 12px;">
        <button (click)="generate()" [disabled]="!canGenerate()">
          {{ loading() ? '⟳ Generating…' : '▶ Generate' }}
        </button>
        <button class="ghost" (click)="downloadJson()" [disabled]="!suite()">Download JSON</button>
        <button class="ghost" (click)="copyToClipboard()" [disabled]="!suite()">Copy JSON</button>
        <button class="ghost" (click)="sendToDashboard()" [disabled]="!suite()">Send to Dashboard →</button>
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
        <ng-container *ngIf="r.verified">Verified: kept {{ r.kept }} of {{ r.generated }} generated tests.</ng-container>
        <ng-container *ngIf="!r.verified">Not verified — {{ r.generated }} tests generated; some may fail.</ng-container>
        <details *ngIf="r.dropped.length" style="margin-top: 6px;">
          <summary>{{ r.dropped.length }} test{{ r.dropped.length === 1 ? '' : 's' }} dropped (failed verification)</summary>
          <ul style="margin: 4px 0 0 20px;"><li *ngFor="let d of r.dropped"><strong>{{ d.name }}</strong> — {{ d.reason }}</li></ul>
        </details>
        <details *ngIf="r.notes.length" style="margin-top: 6px;">
          <summary>{{ r.notes.length }} note{{ r.notes.length === 1 ? '' : 's' }}</summary>
          <ul style="margin: 4px 0 0 20px;"><li *ngFor="let n of r.notes">{{ n }}</li></ul>
        </details>
      </div>

      <div class="hint" style="margin-bottom: 6px;">Test cases</div>
      <ul style="margin: 0 0 12px 20px; color: var(--text); font-size: 13px;">
        <li *ngFor="let t of suite()!.tests">
          <strong>{{ t.name }}</strong>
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

  totalSteps = computed(() => (this.suite()?.tests.reduce((n, t) => n + t.steps.length, 0)) ?? 0);
  prettyJson = computed(() => this.suite() ? JSON.stringify(this.suite(), null, 2) : '');

  constructor(private state: StateService, private router: Router) {}

  canGenerate(): boolean {
    return !this.loading() && /^https?:\/\/.+/i.test(this.url().trim());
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
