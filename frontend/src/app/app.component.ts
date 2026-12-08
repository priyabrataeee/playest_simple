import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterOutlet, RouterLink, RouterLinkActive } from '@angular/router';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <div class="container">
      <div class="app-header">
        <div style="font-size: 24px;">▶</div>
        <div style="flex: 1;">
          <h1>Playtest</h1>
          <div class="subtitle">Author tests → run them in Chromium → watch live results</div>
        </div>
        <nav class="row" style="gap: 12px;">
          <a class="nav-link" routerLink="/" [routerLinkActiveOptions]="{ exact: true }" routerLinkActive="active">Dashboard</a>
          <a class="nav-link" routerLink="/generate" routerLinkActive="active">Generate from URL</a>
        </nav>
      </div>

      <router-outlet></router-outlet>
    </div>
  `,
  styles: [`
    .nav-link {
      color: var(--muted);
      text-decoration: none;
      padding: 6px 12px;
      border-radius: 6px;
      font-size: 13px;
      border: 1px solid var(--border);
    }
    .nav-link:hover  { background: var(--panel-2); color: var(--text); }
    .nav-link.active { background: var(--accent-2); color: white; border-color: var(--accent-2); }
  `],
})
export class AppComponent {}
