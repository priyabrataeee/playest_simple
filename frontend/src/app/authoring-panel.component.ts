import { Component, ViewChild, ElementRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { TestSuite } from '@shared/types';
import { StateService } from './state.service';
import { StepEditorComponent } from './step-editor.component';

@Component({
  selector: 'app-authoring-panel',
  standalone: true,
  imports: [CommonModule, FormsModule, StepEditorComponent],
  template: `
    <div class="card">
      <h2>Suite</h2>
      <div class="grid-2">
        <div>
          <label>Suite name</label>
          <input type="text" [ngModel]="state.suite().name" (ngModelChange)="state.setName($event)"/>
        </div>
        <div>
          <label>Base URL</label>
          <input type="url" placeholder="https://example.com"
                 [ngModel]="state.suite().baseUrl" (ngModelChange)="state.setBaseUrl($event)"/>
          <div class="hint">Used as the base for relative <code>navigate</code> URLs.</div>
        </div>
      </div>
      <div class="row" style="margin-top: 12px;">
        <button class="ghost small" (click)="fileInput.click()">Import Suite (.json)</button>
        <button class="ghost small" (click)="exportSuite()">Export Suite (.json)</button>
        <input #fileInput type="file" class="file-input" accept="application/json" (change)="importSuite($event)"/>
      </div>

      <details style="margin-top: 12px;">
        <summary style="cursor: pointer; color: var(--text); font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em;">Advanced config</summary>
        <div class="grid-2" style="margin-top: 8px;">
          <div>
            <label>Browser</label>
            <select [ngModel]="state.suite().browser ?? 'chromium'" (ngModelChange)="state.setBrowser($event)">
              <option value="chromium">Chromium</option>
              <option value="firefox">Firefox</option>
              <option value="webkit">WebKit</option>
            </select>
          </div>
          <div>
            <label>Headless?</label>
            <select [ngModel]="str(state.suite().headless ?? true)" (ngModelChange)="state.setHeadless($event === 'true')">
              <option value="true">Yes (default)</option>
              <option value="false">No — show browser</option>
            </select>
          </div>
          <div>
            <label>Slow-mo (ms between actions)</label>
            <input type="number" min="0" max="5000" [ngModel]="state.suite().slowMo ?? 0" (ngModelChange)="state.setSlowMo(+$event)"/>
          </div>
          <div>
            <label>Retries per failing test</label>
            <input type="number" min="0" max="5" [ngModel]="state.suite().retries ?? 0" (ngModelChange)="state.setRetries(+$event)"/>
          </div>
          <div>
            <label>Concurrency (parallel tests)</label>
            <input type="number" min="1" max="8" [ngModel]="state.suite().concurrency ?? 1" (ngModelChange)="state.setConcurrency(+$event)"/>
          </div>
          <div>
            <label>Trace</label>
            <select [ngModel]="state.suite().trace ?? 'off'" (ngModelChange)="state.setTrace($event)">
              <option value="off">off</option>
              <option value="on">on (every test)</option>
              <option value="on-failure">on-failure</option>
            </select>
          </div>
          <div>
            <label>Video</label>
            <select [ngModel]="state.suite().video ?? 'off'" (ngModelChange)="state.setVideo($event)">
              <option value="off">off</option>
              <option value="on">on (every test)</option>
              <option value="on-failure">on-failure</option>
            </select>
          </div>
          <div>
            <label>Env vars (KEY=VALUE, one per line — reference in step params as {{ envSyntaxHint }})</label>
            <textarea rows="3" [ngModel]="envVarsText()" (ngModelChange)="onEnvVarsChange($event)"></textarea>
          </div>
        </div>
      </details>
    </div>

    <div class="card">
      <h2>Setup steps
        <span style="color: var(--text); text-transform: none; letter-spacing: 0;">
          ({{ state.suite().setupMode === 'once' ? 'run once, storageState reused per test' : 'run before every test case' }})
        </span>
      </h2>
      <div class="row" style="margin-bottom: 8px;">
        <label style="margin: 0;">Mode:</label>
        <select style="max-width: 240px;"
                [ngModel]="state.suite().setupMode ?? 'each'"
                (ngModelChange)="state.setSetupMode($event)">
          <option value="each">Each — run setup before every test</option>
          <option value="once">Once — capture storageState and reuse</option>
        </select>
      </div>
      <app-step-editor
        [steps]="state.suite().setupSteps"
        ownerId="setup"
        (add)="state.addStep('setup', $event.type, $event.kind)"
        (delete)="state.deleteStep('setup', $event)"
        (move)="state.moveStep('setup', $event.id, $event.dir)">
      </app-step-editor>
    </div>

    <div class="card">
      <h2>Test cases</h2>
      <div *ngIf="state.suite().tests.length === 0" class="empty">No test cases yet. Click "+ Add test case".</div>

      <div *ngFor="let t of state.suite().tests; let i = index" class="test-case">
        <div class="test-case-header">
          <strong style="color: var(--muted); font-family: monospace;">{{ i + 1 }}.</strong>
          <input type="text" [ngModel]="t.name" (ngModelChange)="state.renameTest(t.id, $event)"/>
          <button class="ghost small" (click)="state.moveTest(t.id, -1)" [disabled]="i === 0">▲</button>
          <button class="ghost small" (click)="state.moveTest(t.id, 1)" [disabled]="i === state.suite().tests.length - 1">▼</button>
          <button class="danger small" (click)="state.deleteTest(t.id)">Delete</button>
        </div>

        <app-step-editor
          [steps]="t.steps"
          [ownerId]="t.id"
          (add)="state.addStep(t.id, $event.type, $event.kind)"
          (delete)="state.deleteStep(t.id, $event)"
          (move)="state.moveStep(t.id, $event.id, $event.dir)">
        </app-step-editor>
      </div>

      <button class="ghost" (click)="state.addTest()" style="margin-top: 8px;">+ Add test case</button>
    </div>
  `,
})
export class AuthoringPanelComponent {
  constructor(public state: StateService) {}

  readonly envSyntaxHint = '{{env.NAME}}';
  str(v: unknown): string { return String(v); }

  envVarsText(): string {
    const env = this.state.suite().envVars ?? {};
    return Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n');
  }
  onEnvVarsChange(text: string) {
    const env: Record<string, string> = {};
    for (const line of String(text).split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx <= 0) continue;
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1);
      if (k) env[k] = v;
    }
    this.state.setEnvVars(env);
  }

  exportSuite() {
    const suite = this.state.suite();
    const blob = new Blob([JSON.stringify(suite, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const safe = (suite.name || 'suite').replace(/[^a-z0-9_-]+/gi, '_');
    a.href = url;
    a.download = `playtest-suite-${safe}-${ts}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }

  importSuite(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as TestSuite;
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.tests)) {
          throw new Error('Not a valid suite JSON.');
        }
        // Preserve every top-level field the JSON carries. Picking only
        // name/baseUrl/setupSteps/tests silently drops setupMode, envVars,
        // retries, browser, hooks, contextOptions and any future config.
        // Anything unknown to the backend is rejected at DTO validation on
        // run — a loud, actionable failure beats a silent one.
        this.state.setSuite({
          ...parsed,
          name: parsed.name || 'Imported',
          baseUrl: parsed.baseUrl || '',
          setupSteps: parsed.setupSteps || [],
          tests: parsed.tests,
        });
      } catch (err: any) {
        alert(`Failed to import: ${err?.message || err}`);
      } finally {
        input.value = '';
      }
    };
    reader.readAsText(file);
  }
}
