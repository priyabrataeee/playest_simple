import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AuthoringPanelComponent } from './authoring-panel.component';
import { RunPanelComponent } from './run-panel.component';
import { RunsHistoryComponent } from './runs-history.component';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [CommonModule, AuthoringPanelComponent, RunPanelComponent, RunsHistoryComponent],
  template: `
    <div class="grid-2">
      <div><app-authoring-panel></app-authoring-panel></div>
      <div>
        <app-run-panel></app-run-panel>
        <app-runs-history></app-runs-history>
      </div>
    </div>
  `,
})
export class DashboardComponent {}
