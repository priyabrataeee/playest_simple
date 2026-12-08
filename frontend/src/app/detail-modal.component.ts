import { Component, EventEmitter, HostListener, Input, Output, computed, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { StateService, StoredResult } from './state.service';
import { RunService } from './run.service';
import { specFor } from '@shared/types';

@Component({
  selector: 'app-detail-modal',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="modal-backdrop" (click)="onBackdropClick($event)">
      <div class="modal">
        <div class="modal-header">
          <span class="badge" [ngClass]="'badge-' + (current()?.status ?? 'pending')">{{ current()?.status }}</span>
          <strong style="flex: 1;">{{ current()?.testName }}</strong>
          <button class="ghost small" (click)="close.emit()">✕</button>
        </div>

        <div class="modal-body">
          <div class="row" style="justify-content: space-between;">
            <div>
              <div class="hint">Step type</div>
              <div><strong style="color: var(--accent);">{{ label(current()?.step?.type) }}</strong></div>
            </div>
            <div>
              <div class="hint">Duration</div>
              <div style="font-family: monospace;">{{ current()?.durationMs }}ms</div>
            </div>
          </div>

          <div style="margin-top: 12px;">
            <div class="hint">Params</div>
            <pre>{{ paramsText() }}</pre>
          </div>

          <div *ngIf="current()?.error" style="margin-top: 12px;">
            <div class="hint">Error</div>
            <pre style="color: #fca5a5;">{{ current()?.error }}</pre>
          </div>

          <div *ngIf="current()?.screenshot" style="margin-top: 12px;">
            <div class="hint">Failure screenshot</div>
            <img class="screenshot" [src]="current()?.screenshot" alt="failure screenshot"/>
          </div>

          <div *ngIf="(current()?.consoleMessages?.length ?? 0) > 0" style="margin-top: 12px;">
            <div class="hint">Browser console ({{ current()?.consoleMessages?.length }})</div>
            <pre>{{ consoleText() }}</pre>
          </div>

          <div *ngIf="(current()?.networkFailures?.length ?? 0) > 0" style="margin-top: 12px;">
            <div class="hint">Network failures ({{ current()?.networkFailures?.length }})</div>
            <pre>{{ networkText() }}</pre>
          </div>

          <div *ngIf="artifactsForCurrent().length > 0" style="margin-top: 12px;">
            <div class="hint">Artifacts</div>
            <div *ngFor="let a of artifactsForCurrent()" style="margin-top: 4px;">
              <a [href]="artifactHref(a.fileName)" target="_blank" rel="noopener">
                Download {{ a.kind }} (attempt {{ a.attempt }})
              </a>
            </div>
          </div>
        </div>

        <div class="modal-footer">
          <div style="font-family: monospace; color: var(--muted); font-size: 12px;">
            {{ (index() + 1) }} / {{ results().length }}
          </div>
          <div class="row">
            <button class="ghost" (click)="prev()" [disabled]="index() <= 0">◀ Previous</button>
            <button class="ghost" (click)="next()" [disabled]="index() >= results().length - 1">Next ▶</button>
          </div>
        </div>
      </div>
    </div>
  `,
})
export class DetailModalComponent {
  @Input({ required: true }) set focusKey(v: string | null) { this._focusKey.set(v); }

  @Output() close = new EventEmitter<void>();

  private _focusKey = signal<string | null>(null);

  constructor(public state: StateService, private runs: RunService) {}

  artifactsForCurrent() {
    const c = this.current();
    if (!c) return [];
    return this.state.artifacts().filter(a => a.testId === c.testId);
  }
  artifactHref(fileName: string): string {
    const id = this.state.runId();
    if (!id) return '#';
    return this.runs.artifactUrl(id, fileName);
  }

  results = computed<StoredResult[]>(() => this.state.results());
  index = computed<number>(() => {
    const k = this._focusKey();
    if (!k) return 0;
    const idx = this.results().findIndex(r => r.key === k);
    return Math.max(0, idx);
  });
  current = computed<StoredResult | undefined>(() => this.results()[this.index()]);

  paramsText(): string {
    const p = this.current()?.step?.params ?? {};
    return JSON.stringify(p, null, 2);
  }

  consoleText(): string {
    return (this.current()?.consoleMessages ?? []).map(m => `[${m.type}] ${m.text}`).join('\n');
  }
  networkText(): string {
    return (this.current()?.networkFailures ?? []).map(n => `${n.method} ${n.url}  ${n.status ?? n.errorText ?? ''}`).join('\n');
  }

  label(t: string | undefined | null): string {
    if (!t) return '';
    return specFor(t as any)?.label ?? t;
  }

  next() {
    const cur = this.index();
    if (cur < this.results().length - 1) {
      this._focusKey.set(this.results()[cur + 1].key);
    }
  }
  prev() {
    const cur = this.index();
    if (cur > 0) {
      this._focusKey.set(this.results()[cur - 1].key);
    }
  }

  onBackdropClick(e: MouseEvent) {
    if ((e.target as HTMLElement).classList.contains('modal-backdrop')) this.close.emit();
  }

  @HostListener('window:keydown', ['$event'])
  onKey(e: KeyboardEvent) {
    if (e.key === 'ArrowLeft')  { this.prev(); e.preventDefault(); }
    if (e.key === 'ArrowRight') { this.next(); e.preventDefault(); }
    if (e.key === 'Escape')     { this.close.emit(); e.preventDefault(); }
  }
}
