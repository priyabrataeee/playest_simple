import { Component, Input, Output, EventEmitter, computed, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { TestStep } from '@shared/types';
import { STEP_TYPES, specFor } from '@shared/types';
import { StateService } from './state.service';

@Component({
  selector: 'app-step-editor',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div>
      <div *ngFor="let step of steps; let i = index" class="step-row">
        <span class="step-idx">{{ i + 1 }}.</span>
        <span class="step-type">{{ labelFor(step.type) }}</span>
        <span class="step-params">{{ preview(step) }}</span>
        <button class="ghost small" (click)="edit(step.id)">Edit</button>
        <button class="ghost small" (click)="move.emit({ id: step.id, dir: -1 })" [disabled]="i === 0">▲</button>
        <button class="ghost small" (click)="move.emit({ id: step.id, dir: 1 })" [disabled]="i === steps.length - 1">▼</button>
        <button class="danger small" (click)="delete.emit(step.id)">✕</button>
      </div>

      <div *ngIf="editingId() as editId">
        <ng-container *ngIf="getStep(editId) as editing">
          <div class="step-editor">
            <div class="row">
              <strong>Editing {{ labelFor(editing.type) }}</strong>
              <span class="grow"></span>
            </div>
            <div class="fields">
              <div *ngFor="let field of fieldsFor(editing.type)">
                <label>{{ field.label }}<span *ngIf="field.required" style="color: var(--danger)">*</span></label>
                <select *ngIf="field.options"
                        [ngModel]="editing.params[field.name] ?? ''"
                        (ngModelChange)="patch(editing.id, field.name, $event)">
                  <option *ngIf="!field.required" value="">(default)</option>
                  <option *ngFor="let o of field.options" [value]="o">{{ o }}</option>
                </select>
                <input *ngIf="!field.options && field.kind === 'text'"
                       type="text"
                       [placeholder]="field.placeholder || ''"
                       [ngModel]="editing.params[field.name] ?? ''"
                       (ngModelChange)="fieldValue = $event"/>
                <input *ngIf="!field.options && field.kind === 'number'"
                       type="number"
                       [placeholder]="field.placeholder || ''"
                       [ngModel]="editing.params[field.name] ?? ''"
                       (ngModelChange)="fieldValue = $event"/>
              <button class="ghost small mt-2" (click)="editingId.set(null); patch(editing.id, field.name, fieldValue)">Done</button>
              </div>
            </div>
          </div>
        </ng-container>
      </div>

      <div class="row" style="margin-top: 10px;">
        <select #typeSel style="max-width: 240px;">
          <optgroup label="Actions">
            <option *ngFor="let s of actionTypes" [value]="s.type">{{ s.label }}</option>
          </optgroup>
          <optgroup label="Assertions">
            <option *ngFor="let s of assertionTypes" [value]="s.type">{{ s.label }}</option>
          </optgroup>
        </select>
        <button class="ghost small" (click)="addStepClick(typeSel.value)">+ Add step</button>
        <span class="hint" *ngIf="steps.length === 0">Empty — add your first step.</span>
      </div>
    </div>
  `,
})
export class StepEditorComponent {
  @Input({ required: true }) steps: TestStep[] = [];
  @Input({ required: true }) ownerId!: string; // testId or 'setup'

  @Output() add = new EventEmitter<{ type: string; kind: 'action' | 'assertion' }>();
  @Output() delete = new EventEmitter<string>();
  @Output() move = new EventEmitter<{ id: string; dir: -1 | 1 }>();

  actionTypes = STEP_TYPES.filter(s => s.kind === 'action');
  assertionTypes = STEP_TYPES.filter(s => s.kind === 'assertion');

  editingId = signal<string | null>(null);
  fieldValue: any;

  constructor(private state: StateService) { }

  labelFor(type: string): string { return specFor(type as any)?.label ?? type; }
  fieldsFor(type: string) { return specFor(type as any)?.fields ?? []; }

  preview(step: TestStep): string {
    return Object.entries(step.params || {})
      .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
      .join('  ');
  }

  edit(id: string) { this.editingId.set(id); }

  getStep(id: string): TestStep | undefined {
    return this.steps.find(s => s.id === id);
  }

  patch(stepId: string, field: string, value: any) {
    if (value) {
      const cur = this.getStep(stepId);
      if (!cur) return;
      this.state.updateStepParams(this.ownerId as any, stepId, { ...cur.params, [field]: value });
    }
  }

  addStepClick(type: string) {
    const spec = specFor(type as any);
    if (!spec) return;
    this.add.emit({ type: spec.type, kind: spec.kind });
  }
}
