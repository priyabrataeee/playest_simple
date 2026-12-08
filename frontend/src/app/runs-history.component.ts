import { Component, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { StateService } from './state.service';
import { RunService } from './run.service';

interface RunSummaryRow {
  id: string;
  suiteName: string;
  baseUrl: string;
  startedAt: string;
  finishedAt: string | null;
  finished: boolean;
  testCount: number;
  summary: { passed: number; failed: number; skipped: number; totalSteps: number; totalTests: number; durationMs: number; retriedTests?: number } | null;
}

@Component({
  selector: 'app-runs-history',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="card">
      <h2>Run history
        <button class="ghost small" style="margin-left: 8px;" (click)="refresh()">Refresh</button>
        <span *ngIf="state.loadedRunId()" class="badge badge-running" style="margin-left: 6px;">viewing run {{ state.loadedRunId()?.slice(0, 8) }}…</span>
      </h2>

      <div *ngIf="rows().length === 0" class="empty">No runs yet.</div>

      <div *ngFor="let r of rows()" class="row" style="padding: 6px 0; border-bottom: 1px solid var(--border); font-size: 12px;">
        <span class="badge" [ngClass]="'badge-' + statusClass(r)">{{ statusText(r) }}</span>
        <span style="flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
          <strong>{{ r.suiteName }}</strong>
          <span style="color: var(--muted); margin-left: 6px;">{{ r.baseUrl }}</span>
        </span>
        <span style="color: var(--muted); font-family: monospace; font-size: 11px;">{{ formatShort(r.startedAt) }}</span>
        <span style="color: var(--muted); font-family: monospace; font-size: 11px;" *ngIf="r.summary">
          {{ r.summary.passed }}✓ {{ r.summary.failed }}✗ {{ r.summary.skipped }}⊘
          · {{ (r.summary.durationMs / 1000).toFixed(1) }}s
        </span>
        <button class="ghost small"
                [disabled]="state.runStatus() === 'running'"
                (click)="load(r.id)">Load</button>
      </div>
    </div>
  `,
})
export class RunsHistoryComponent {
  rows = signal<RunSummaryRow[]>([]);

  constructor(public state: StateService, private runs: RunService) {
    this.refresh();
  }

  async refresh() {
    const list = await this.runs.listRuns();
    this.rows.set(list as RunSummaryRow[]);
  }

  async load(runId: string) {
    await this.runs.loadRun(runId);
  }

  statusClass(r: RunSummaryRow): 'passed' | 'failed' | 'running' | 'pending' {
    if (!r.finished) return 'running';
    if (!r.summary) return 'pending';
    return r.summary.failed > 0 ? 'failed' : 'passed';
  }
  statusText(r: RunSummaryRow): string {
    if (!r.finished) return 'running';
    if (!r.summary) return '—';
    return r.summary.failed > 0 ? 'failed' : 'passed';
  }
  formatShort(iso: string): string {
    try {
      const d = new Date(iso);
      return `${d.toLocaleTimeString()} · ${d.toLocaleDateString()}`;
    } catch { return iso; }
  }
}
