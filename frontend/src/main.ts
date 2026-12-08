import { bootstrapApplication } from '@angular/platform-browser';
import { provideZoneChangeDetection } from '@angular/core';
import { provideRouter, withHashLocation } from '@angular/router';
import { AppComponent } from './app/app.component';
import { APP_ROUTES } from './app/app.routes';

bootstrapApplication(AppComponent, {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    // Hash location keeps things working when someone opens deep links from a
    // static file: URL — the Angular dev server also serves without needing
    // any HTML5-history rewrite rules.
    provideRouter(APP_ROUTES, withHashLocation()),
  ],
}).catch((err) => console.error(err));
