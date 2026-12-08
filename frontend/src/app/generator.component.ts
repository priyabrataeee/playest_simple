import { Component, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import type { TestSuite } from '@shared/types';
import { StateService } from './state.service';

const API = 'http://127.0.0.1:3000/api';

@Component({
  selector: 'app-generator',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="card">
      <h2>Generate a suite from a URL</h2>
      <p class="hint" style="margin-top: 0;">
        Paste a URL — the backend opens the page in Chromium, inspects the real DOM,
        and produces a scaffold TestSuite. Every selector comes from an element it
        actually saw (no fabrication). Edit the result in the Dashboard.
      </p>

      <label>Base URL</label>
      <input type="url" placeholder="https://example.com"
             [ngModel]="url()" (ngModelChange)="url.set($event); error.set(null)"
             (keydown.enter)="generate()"
             [disabled]="loading()"/>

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
    this.copied.set(false);

    try {
      const res = await fetch(`${API}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: this.url().trim() }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const detail = body?.detail || body?.message || `${res.status}`;
        this.error.set(`Backend refused: ${Array.isArray(detail) ? detail.join('; ') : detail}`);
        return;
      }
      const suite = (await res.json()) as TestSuite;
      this.suite.set(suite);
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
