import { Component, EventEmitter, Output, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import type { StepResult, TestCase, TestStep } from '@shared/types';
import { StateService, StoredResult } from './state.service';
import { RunService } from './run.service';
import { specFor } from '@shared/types';

// Must match the backend's setup-once testId in runs.service.ts.
const SETUP_TEST_ID = '__setup__';
const SETUP_TEST_NAME = 'Setup (once)';

@Component({
  selector: 'app-results-tree',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div *ngIf="state.results().length === 0 && state.runStatus() === 'idle'" class="empty">
      No results yet. Click "Run Suite" to begin.
    </div>

    <!-- Setup-once node: setup runs a single time under __setup__, shown separately -->
    <div *ngIf="setupOnce() && setupStepList().length > 0" class="result-test">
      <div class="result-test-header" (click)="toggle('__setup__')">
        <span>{{ isExpanded('__setup__') ? '▼' : '▶' }}</span>
        <strong style="flex: 1;">{{ setupName }}</strong>
        <span class="badge" [ngClass]="'badge-' + setupStatus()">{{ setupStatus() }}</span>
      </div>
      <div *ngIf="isExpanded('__setup__')" class="result-test-body">
        <div *ngFor="let step of setupStepList(); let i = index"
             class="result-step"
             [ngClass]="'status-' + stepStatus(setupId, step)"
             (click)="pickStep(setupId, step.id)">
          <span style="color: var(--muted); font-family: monospace; min-width: 24px;">S{{ i + 1 }}.</span>
          <span class="badge" [ngClass]="'badge-' + stepStatus(setupId, step)">{{ stepStatus(setupId, step) }}</span>
          <strong style="color: var(--accent); min-width: 130px;">{{ label(step.type) }}</strong>
          <span style="color: var(--muted); font-family: monospace; font-size: 12px; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
            {{ preview(step) }}
          </span>
          <span style="color: var(--muted); font-size: 12px;" *ngIf="durationFor(setupId, step.id) != null">
            {{ durationFor(setupId, step.id) }}ms
          </span>
        </div>
      </div>
    </div>

    <div *ngFor="let test of state.suite().tests" class="result-test">
      <div class="result-test-header" (click)="toggle(test.id)">
        <span>{{ isExpanded(test.id) ? '▼' : '▶' }}</span>
        <strong style="flex: 1;">{{ test.name }}</strong>
        <span class="badge" [ngClass]="'badge-' + testStatus(test)">{{ testStatus(test) }}</span>
        <span style="color: var(--muted); font-family: monospace; font-size: 12px;">
          {{ testCounts(test) }}
        </span>
        <button class="ghost small" style="margin-left: 6px;"
                [disabled]="state.runStatus() === 'running'"
                (click)="$event.stopPropagation(); runs.rerunTest(test.id)"
                title="Re-run just this test">↻</button>
      </div>
      <div *ngIf="isExpanded(test.id)" class="result-test-body">
        <!-- Per-test setup rows: only in 'each' mode, where setup runs under this test -->
        <ng-container *ngIf="!setupOnce() && setupStepList().length > 0">
          <div class="hint" style="margin: 4px 0;">Setup steps</div>
          <div *ngFor="let step of setupStepList(); let i = index"
               class="result-step"
               [ngClass]="'status-' + stepStatus(test.id, step)"
               (click)="pickStep(test.id, step.id)">
            <span style="color: var(--muted); font-family: monospace; min-width: 24px;">S{{ i + 1 }}.</span>
            <span class="badge" [ngClass]="'badge-' + stepStatus(test.id, step)">{{ stepStatus(test.id, step) }}</span>
            <strong style="color: var(--accent); min-width: 130px;">{{ label(step.type) }}</strong>
            <span style="color: var(--muted); font-family: monospace; font-size: 12px; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
              {{ preview(step) }}
            </span>
            <span style="color: var(--muted); font-size: 12px;" *ngIf="durationFor(test.id, step.id) != null">
              {{ durationFor(test.id, step.id) }}ms
            </span>
          </div>
          <div class="hint" style="margin: 8px 0 4px 0;">Test steps</div>
        </ng-container>

        <div *ngFor="let step of test.steps; let i = index"
             class="result-step"
             [ngClass]="'status-' + stepStatus(test.id, step)"
             (click)="pickStep(test.id, step.id)">
          <span style="color: var(--muted); font-family: monospace; min-width: 24px;">{{ i + 1 }}.</span>
          <span class="badge" [ngClass]="'badge-' + stepStatus(test.id, step)">{{ stepStatus(test.id, step) }}</span>
          <strong style="color: var(--accent); min-width: 130px;">{{ label(step.type) }}</strong>
          <span style="color: var(--muted); font-family: monospace; font-size: 12px; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
            {{ preview(step) }}
          </span>
          <span style="color: var(--muted); font-size: 12px;" *ngIf="durationFor(test.id, step.id) != null">
            {{ durationFor(test.id, step.id) }}ms
          </span>
        </div>
        <div *ngIf="test.steps.length === 0" class="empty">This test case has no steps.</div>
      </div>
    </div>
  `,
})
export class ResultsTreeComponent {
  @Output() stepPicked = new EventEmitter<{ testId: string; stepId: string }>();

  expanded = signal<Record<string, boolean>>({});

  readonly setupId = SETUP_TEST_ID;
  readonly setupName = SETUP_TEST_NAME;

  constructor(public state: StateService, public runs: RunService) {}

  setupMode(): 'each' | 'once' { return this.state.suite().setupMode ?? 'each'; }
  setupOnce(): boolean { return this.setupMode() === 'once'; }
  setupStepList() { return this.state.suite().setupSteps; }

  toggle(testId: string) {
    this.expanded.update(m => ({ ...m, [testId]: !m[testId] }));
  }
  isExpanded(testId: string): boolean {
    const explicit = this.expanded()[testId];
    if (explicit !== undefined) return explicit;
    return this.state.runStatus() !== 'idle';
  }

  label(t: string): string { return specFor(t as any)?.label ?? t; }

  preview(step: TestStep): string {
    return Object.entries(step.params || {})
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join('  ');
  }

  stepStatus(testId: string, step: TestStep): 'pending' | 'running' | 'passed' | 'failed' | 'skipped' {
    const r = this.state.getResult(testId, step.id);
    if (r) return r.status;
    if (this.state.currentTestId() === testId && this.state.currentStepId() === step.id) return 'running';
    return 'pending';
  }

  durationFor(testId: string, stepId: string): number | null {
    return this.state.getResult(testId, stepId)?.durationMs ?? null;
  }

  // Aggregate status for the standalone Setup (once) node.
  setupStatus(): 'pending' | 'running' | 'passed' | 'failed' | 'skipped' {
    const steps = this.setupStepList();
    const results = steps.map(s => this.state.getResult(SETUP_TEST_ID, s.id));
    if (results.every(r => r == null)) {
      return this.state.currentTestId() === SETUP_TEST_ID ? 'running' : 'pending';
    }
    if (results.some(r => r?.status === 'failed')) return 'failed';
    if (results.every(r => r?.status === 'passed')) return 'passed';
    if (results.some(r => r == null)) {
      return this.state.currentTestId() === SETUP_TEST_ID ? 'running' : 'pending';
    }
    return 'skipped';
  }

  // Steps that belong to a test row. In 'once' mode the setup steps ran once
  // under __setup__, so they're NOT part of any individual test.
  private stepsForTest(test: TestCase): TestStep[] {
    return this.setupOnce()
      ? test.steps
      : [...this.state.suite().setupSteps, ...test.steps];
  }

  testStatus(test: TestCase): 'pending' | 'running' | 'passed' | 'failed' | 'skipped' {
    const results = this.stepsForTest(test).map(s => this.state.getResult(test.id, s.id));
    if (results.length === 0) return 'pending';
    if (results.every(r => r == null)) {
      return this.state.currentTestId() === test.id ? 'running' : 'pending';
    }
    if (results.some(r => r?.status === 'failed')) return 'failed';
    if (results.every(r => r?.status === 'passed')) return 'passed';
    if (results.some(r => r == null)) {
      return this.state.currentTestId() === test.id ? 'running' : 'pending';
    }
    return 'skipped';
  }

  testCounts(test: TestCase): string {
    const steps = this.stepsForTest(test);
    let p = 0, f = 0, s = 0;
    for (const step of steps) {
      const r = this.state.getResult(test.id, step.id);
      if (!r) continue;
      if (r.status === 'passed') p++;
      else if (r.status === 'failed') f++;
      else if (r.status === 'skipped') s++;
    }
    return `${p}✓ ${f}✗ ${s}⊘ / ${steps.length}`;
  }

  pickStep(testId: string, stepId: string) {
    if (!this.state.getResult(testId, stepId)) return;
    this.stepPicked.emit({ testId, stepId });
  }
}
