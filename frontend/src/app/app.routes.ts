import { Routes } from '@angular/router';
import { DashboardComponent } from './dashboard.component';
import { GeneratorComponent } from './generator.component';

export const APP_ROUTES: Routes = [
  { path: '',         component: DashboardComponent, title: 'Playtest — Author & run' },
  { path: 'generate', component: GeneratorComponent, title: 'Playtest — Generate suite from URL' },
  { path: '**',       redirectTo: '' },
];
