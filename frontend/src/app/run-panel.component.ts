import { Component, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { StateService } from './state.service';
import { RunService } from './run.service';
import { ResultsTreeComponent } from './results-tree.component';
import { DetailModalComponent } from './detail-modal.component';
import { downloadHtmlReport, downloadJsonReport } from './report.util';

@Component({
  selector: 'app-run-panel',
  standalone: true,
  imports: [CommonModule, FormsModule, ResultsTreeComponent, DetailModalComponent],
  template: `
    <div class="card">
      <h2>Run</h2>

      <div class="checkbox-row">
        <input id="authz" type="checkbox" [ngModel]="state.authorized()" (ngModelChange)="state.authorized.set($event)"/>
        <label for="authz" style="margin: 0;">I confirm I am authorized to test this target</label>
      </div>

      <div class="row">
        <button (click)="run()" [disabled]="!canRun()">▶ Run Suite</button>
        <button class="ghost" (click)="stop()" [disabled]="state.runStatus() !== 'running'">■ Stop</button>
        <button class="ghost" (click)="downloadHtml()" [disabled]="state.results().length === 0">Download HTML report</button>
        <button class="ghost" (click)="downloadJson()" [disabled]="state.results().length === 0">Download JSON report</button>
      </div>

      <div *ngIf="state.runError()" style="margin-top: 12px; color: #fca5a5;">
        <strong>Error:</strong> {{ state.runError() }}
      </div>

      <details style="margin-top: 12px;" [open]="state.overridesActive()">
        <summary style="cursor: pointer; color: var(--text); font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em;">
          One-run overrides
          <span *ngIf="state.overridesActive()" class="badge badge-running" style="margin-left: 6px;">active</span>
        </summary>
        <div class="hint" style="margin-top: 6px;">
          These apply only to the next run. Blank = use the suite's value.
        </div>
        <div class="grid-2" style="margin-top: 8px;">
          <div>
            <label>Browser</label>
            <select [ngModel]="state.overrides().browser ?? ''" (ngModelChange)="state.setOverride('browser', $event || undefined)">
              <option value="">(suite default)</option>
              <option value="chromium">Chromium</option>
              <option value="firefox">Firefox</option>
              <option value="webkit">WebKit</option>
            </select>
          </div>
          <div>
            <label>Headless?</label>
            <select [ngModel]="headlessOverrideStr()" (ngModelChange)="onHeadlessOverride($event)">
              <option value="">(suite default)</option>
              <option value="true">Headless</option>
              <option value="false">Headed — show browser</option>
            </select>
          </div>
          <div>
            <label>Slow-mo (ms)</label>
            <input type="number" min="0" max="5000" [ngModel]="state.overrides().slowMo ?? ''" (ngModelChange)="state.setOverride('slowMo', $event === '' ? undefined : +$event)"/>
          </div>
          <div>
            <label>Retries</label>
            <input type="number" min="0" max="5" [ngModel]="state.overrides().retries ?? ''" (ngModelChange)="state.setOverride('retries', $event === '' ? undefined : +$event)"/>
          </div>
          <div>
            <label>Concurrency</label>
            <input type="number" min="1" max="8" [ngModel]="state.overrides().concurrency ?? ''" (ngModelChange)="state.setOverride('concurrency', $event === '' ? undefined : +$event)"/>
          </div>
          <div>
            <label>Trace</label>
            <select [ngModel]="state.overrides().trace ?? ''" (ngModelChange)="state.setOverride('trace', $event || undefined)">
              <option value="">(suite default)</option>
              <option value="off">off</option>
              <option value="on">on</option>
              <option value="on-failure">on-failure</option>
            </select>
          </div>
          <div>
            <label>Video</label>
            <select [ngModel]="state.overrides().video ?? ''" (ngModelChange)="state.setOverride('video', $event || undefined)">
              <option value="">(suite default)</option>
              <option value="off">off</option>
              <option value="on">on</option>
              <option value="on-failure">on-failure</option>
            </select>
          </div>
          <div>
            <label>Step timeout (ms)</label>
            <input type="number" min="500" max="120000" [ngModel]="state.overrides().timeoutMs ?? ''" (ngModelChange)="state.setOverride('timeoutMs', $event === '' ? undefined : +$event)"/>
          </div>
        </div>
        <div class="row" style="margin-top: 8px;">
          <button class="ghost small" (click)="state.clearOverrides()" [disabled]="!state.overridesActive()">Clear all overrides</button>
        </div>
      </details>
    </div>

    <div class="status-bar">
      <div class="stat">
        <span class="label">Status</span>
        <span class="value" [ngStyle]="{ color: statusColor() }">{{ state.runStatus() }}</span>
      </div>
      <div class="stat">
        <span class="label">Passed</span>
        <span class="value" style="color: var(--success);">{{ state.passedCount() }}</span>
      </div>
      <div class="stat">
        <span class="label">Failed</span>
        <span class="value" style="color: var(--danger);">{{ state.failedCount() }}</span>
      </div>
      <div class="stat">
        <span class="label">Skipped</span>
        <span class="value" style="color: var(--skipped);">{{ state.skippedCount() }}</span>
      </div>
      <div class="stat">
        <span class="label">Remaining</span>
        <span class="value">{{ state.remainingCount() }}</span>
      </div>
      <div class="stat">
        <span class="label">Elapsed</span>
        <span class="value">{{ formatMs(state.elapsedMs()) }}</span>
      </div>
    </div>

    <div class="card">
      <h2>Results</h2>
      <app-results-tree (stepPicked)="openDetail($event)"></app-results-tree>
    </div>

    <app-detail-modal *ngIf="focusKey()"
                      [focusKey]="focusKey()"
                      (close)="focusKey.set(null)">
    </app-detail-modal>
  `,
})
export class RunPanelComponent {
  focusKey = signal<string | null>(null);

  constructor(public state: StateService, private runs: RunService) {}

  canRun(): boolean {
    return this.state.authorized()
      && this.state.runStatus() !== 'running'
      && this.state.suite().tests.length > 0;
  }

  statusColor(): string {
    switch (this.state.runStatus()) {
      case 'running': return 'var(--running)';
      case 'done':    return this.state.failedCount() > 0 ? 'var(--danger)' : 'var(--success)';
      default:        return 'var(--muted)';
    }
  }

  formatMs(ms: number): string {
    if (ms < 1000) return `${ms}ms`;
    const s = Math.floor(ms / 1000);
    const rem = ms % 1000;
    if (s < 60) return `${s}.${String(rem).padStart(3, '0').slice(0, 1)}s`;
    const m = Math.floor(s / 60);
    return `${m}m ${s % 60}s`;
  }

  run() { this.runs.startRun(); }
  stop() { this.runs.stopRun(); }

  headlessOverrideStr(): string {
    const v = this.state.overrides().headless;
    return v === undefined ? '' : String(v);
  }
  onHeadlessOverride(v: string) {
    if (v === '') this.state.setOverride('headless', undefined);
    else this.state.setOverride('headless', v === 'true');
  }

  openDetail(pick: { testId: string; stepId: string }) {
    this.focusKey.set(`${pick.testId}::${pick.stepId}`);
  }

  downloadHtml() { downloadHtmlReport(this.state.suite(), this.state.results()); }
  downloadJson() { downloadJsonReport(this.state.suite(), this.state.results()); }
}
