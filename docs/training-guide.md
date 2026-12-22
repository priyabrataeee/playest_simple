# Playtest — Training Guide

A hands-on guide to using the Playtest end-to-end testing tool. Read the sections in order the first time; after that, jump to the recipes and cheat sheets.

## Table of contents

1. [What Playtest is (and isn't)](#1-what-playtest-is-and-isnt)
2. [Prerequisites & install](#2-prerequisites--install)
3. [Your first suite in 10 minutes](#3-your-first-suite-in-10-minutes)
4. [Understanding the step model](#4-understanding-the-step-model)
5. [Selectors — the make-or-break skill](#5-selectors--the-make-or-break-skill)
6. [Authoring in the dashboard](#6-authoring-in-the-dashboard)
7. [Working with real apps](#7-working-with-real-apps)
8. [Advanced features](#8-advanced-features)
9. [Persistence: import/export and run history](#9-persistence-importexport-and-run-history)
10. [Troubleshooting](#10-troubleshooting)
11. [Recipes (copy-paste)](#11-recipes-copy-paste)
12. [What NOT to try](#12-what-not-to-try)
13. [Cheat sheets](#13-cheat-sheets)

---

## 1. What Playtest is (and isn't)

**What it is.** A local functional testing tool where **you author** test cases in a browser dashboard and the backend runs them against a target web app using Playwright. It streams pass/fail per step live, captures failure screenshots, and produces self-contained HTML/JSON reports.

**What it isn't.**

- **Not a recorder.** You will not "click record, do the flow, get a test." You write steps explicitly. This is deliberate — recorded tests are famously brittle.
- **Not a cloud service.** Everything is local. No database, no login system, no telemetry.
- **Not a load tester.** One browser per test case, serial or lightly parallel.
- **Not a mocking framework.** Playtest drives a real browser against a real URL.

**Reach for Playtest when you need to:**

- Regression-test a user flow that spans multiple pages.
- Verify a bug fix end-to-end without booting your team's full CI harness.
- Smoke-test a staging deploy before promoting to prod.
- Author repeatable QA scripts that a non-engineer can run.

**Reach for something else when you need to:**

- Test API endpoints only (use `curl` / `Postman` / `httpie`).
- Unit-test JS logic (use Vitest / Jest).
- Load-test throughput (use k6 / Locust).
- Record-and-replay flows (Playtest doesn't do this — by design).

---

## 2. Prerequisites & install

- **Node.js** ≥ 18
- **npm** ≥ 9
- ~250 MB free disk (Chromium binary + node_modules)
- A target web app you have written permission to test

### First-time setup

From the `playtest/` repo root:

```bash
npm run install:all
```

That runs, in order:

1. `npm install` at the root — installs `concurrently`.
2. `npm install` in `backend/` and `frontend/`.
3. `npx playwright install chromium` — downloads the Chromium build Playwright drives (~120 MB).

**Optional — Firefox / WebKit.** Chromium is enough for most work. If you need cross-browser coverage:

```bash
npx --prefix backend playwright install firefox
npx --prefix backend playwright install webkit
```

### Start the servers

```bash
npm run dev
```

- Backend: <http://127.0.0.1:3000> (API `/api/*`, SSE `/api/runs/:id/stream`, health `/api/healthz`)
- Frontend: <http://localhost:4200>

Open <http://localhost:4200> in Chrome / Edge / Firefox. That's Playtest.

**Why loopback?** The backend drives a real browser to any URL you give it — including internal hosts. Binding to `127.0.0.1` means nothing on your LAN can hit it. Override with `HOST=0.0.0.0 npm run dev` only if you understand the exposure.

---

## 3. Your first suite in 10 minutes

Point Playtest at `https://example.com` — a plain, stable page — and build up.

### Step 1 — Set the base URL

In the **Authoring** panel:

- **Suite name**: "My first suite"
- **Base URL**: `https://example.com`

The base URL is the origin every relative `navigate` step resolves against. You can also use absolute URLs anywhere.

### Step 2 — Write the smoke test

In the first test case (already there by default):

- **Rename it** to "Homepage loads".
- The default already has two steps. Keep them:
  1. `navigate` with `url: /`
  2. `assertVisible` with `selector: h1`

Add a third step: click **+ Add step**, pick **Assert text contains**, fill:

- selector: `h1`
- expected: `Example Domain`

### Step 3 — Run it

In the **Run** panel:

- Tick "I confirm I am authorized to test this target".
- Click **▶ Run Suite**.

Watch the results tree light up. Each step goes `pending → running → passed`. When done, click any step to open the detail modal and see the params + duration.

### Step 4 — Break it on purpose

Add a fourth step: **Assert visible** with selector `#does-not-exist`.

Click **▶ Run Suite** again. This step fails at the 10-second timeout. The step badge goes red, the detail modal shows the Playwright error, and there's an embedded failure screenshot. Any following steps in this test case would still run.

### Step 5 — Export the suite

Click **Export Suite (.json)**. That's your persistence. Playtest holds no server-side state for your authored suite — the JSON file IS the suite.

You've now used every concept in the tool. The rest of this guide is depth.

---

## 4. Understanding the step model

Every test case is an ordered list of **steps**. A step is one of two kinds:

- **Action** — does something to the page (navigate, click, fill, upload…).
- **Assertion** — checks something is true (visible, text contains, URL matches…).

Full type list:

**Actions**

| Type | Params | Notes |
|---|---|---|
| `navigate` | `url` | Relative → resolved against `baseUrl`. Absolute → used as-is. |
| `click` | `selector` | |
| `fill` | `selector`, `value` | Value can reference `{{env.NAME}}`. |
| `select` | `selector`, `value` | For real `<select>` elements only. Radios use `click`. |
| `check` | `selector` | Checkboxes only. |
| `press` | `key`, `selector?` | If selector omitted, presses on the currently focused element / page. |
| `hover` | `selector` | |
| `waitFor` | `selector`, optional `state` (`attached` default, `visible`, `hidden`, `detached`) | Waits for the element state; use `visible` when the element exists early but appears later. |
| `waitMs` | `ms` | Last resort — prefer `waitFor`. |
| `switchFrame` | `selector` | Scope subsequent element ops into the iframe. |
| `switchToMainFrame` | — | Reset scope back to the page. |
| `upload` | `selector`, `files` | `files` is comma-separated absolute paths **on the backend host**. |
| `download` | `selector`, `savePath?` | Clicks selector, waits for the download to complete. |
| `switchToPopup` | `selector` | Click selector, expect a new tab, focus becomes the new tab. |
| `closeTab` | — | Close current popup, return focus to opener. |

**Assertions**

| Type | Params | Notes |
|---|---|---|
| `assertVisible` | `selector` | |
| `assertNotVisible` | `selector` | Passes if hidden **or** not present. |
| `assertText` | `selector`, `expected` | **Contains** match — not exact. |
| `assertUrl` | `expected`, `mode` | `mode: contains` (recommended) or `equals` (fussy about trailing slash). |
| `assertCount` | `selector`, `count` | Number of matching elements. |
| `assertAttribute` | `selector`, `attribute`, `expected` | e.g. `href`, `disabled`, `data-*`. |

### Rules the executor enforces

- **A failed step does not stop the test.** The remaining steps still run, so you see everything that works and what does not; the test is marked failed. Later steps may fail only because an earlier one did, so read failures from the top.
- **Fresh browser context per test.** Cookies, localStorage, sessionStorage from one test never leak into another. (Unless you opt into `setupMode: 'once'` — see §7.)
- **Per-step timeout: 10 s by default.** Override at suite level via `timeoutMs`, or per-run in the overrides panel.
- **Failure screenshots.** Every failed step embeds a base64 PNG in its result. It's in the detail modal and in the HTML report.

---

## 5. Selectors — the make-or-break skill

**This is where 80% of e2e maintenance pain comes from.** Read this section twice.

### Selector priority (use in this order)

1. **`data-testid` / `data-test` / `data-qa` attributes.**
   ```
   [data-testid=submit-login]
   ```
   These attributes exist for testing — they don't change with visual refactors. If your app doesn't have them, ask a dev to add them where it matters.

2. **Stable IDs.**
   ```
   #login-submit
   ```
   Fine if the ID is intentional. Avoid framework-hashed IDs like `mat-input-42`.

3. **Role + accessible name.**
   ```
   role=button[name="Sign in"]
   ```
   Playwright supports ARIA-style selectors natively. This is the most semantic option after test IDs.

4. **Visible text (contains).**
   ```
   button:has-text("Sign in")
   a:has-text("Learn more")
   ```
   Robust across visual changes but breaks under localization.

5. **Stable attributes.**
   ```
   input[name="email"]
   [href="/pricing"]
   ```

6. **Structural CSS.** Last resort.
   ```
   nav a:has-text("Products")
   ```

7. **XPath.** Even more last-resort. Never anchor to positional indices deeper than one level.

### Selectors that WILL break

- `.css-1a2b3c` — hashed emotion/styled-components classes.
- `._ngcontent-c17` — Angular view-encapsulation IDs.
- `.MuiButton-root-42` — MUI generated class chains.
- `div > div > div:nth-child(3) > span` — anything long and positional.
- `text` you'll translate — `"Sign in"` on an app that supports Spanish.

### Selector traps unique to Playwright

- **`button:has-text(X)` requires quotes** around `X` when `X` contains `@`, digits, hyphens, or special characters:
  ```
  ✗ a:has-text(help@example.com)      // parser error
  ✓ a:has-text("help@example.com")    // works
  ```

- **`text="X"` is exact match. Unquoted `text=X` is a contains match.**
  ```
  ✗ text="Lorem ipsum dolor"          // fails when text is inside a paragraph
  ✓ text=Lorem ipsum dolor            // matches any element whose text contains it
  ```

- **Radios are NOT `<select>`.** If four `<input type="radio" name="what">` share a name, that's a radio group. Use `click` on the specific option, not `select`.
  ```
  ✗ select { selector: 'select[name=what]', value: 'yes' }
  ✓ click  { selector: '#what-yes' }
  ```

- **`<input type="submit">` is NOT a `<button>`.** `button:has-text(...)` won't match.
  ```
  ✗ click { selector: 'button:has-text("Submit")' }
  ✓ click { selector: 'input[type="submit"]' }   // or #submit-btn if it has an id
  ```

- **`assertUrl mode: equals` is trap.** Browsers normalize URLs — they add trailing slashes, drop fragments, resolve redirects. Use `mode: contains` with a distinctive path segment unless you have a hard reason not to.

### Quick check before you commit a selector

Open DevTools on the target page, paste this in the console:

```js
document.querySelectorAll('YOUR-SELECTOR-HERE').length
```

If it's `0` or `>1` when you meant `1`, the selector is wrong.

---

## 6. Authoring in the dashboard

### The Authoring panel

- **Suite name / Base URL** — the top card.
- **Import Suite / Export Suite** — save/load JSON. This IS the persistence.
- **Advanced config** (collapsed) — the suite-level knobs (browser, headless, slowMo, retries, concurrency, trace, video, env vars). See §8.

- **Setup steps** — run before every test case in `each` mode (default), or once total in `once` mode. Use for shared logins.
- **Test cases** — reorder with ▲▼, rename by clicking the name, delete with ✕. Add steps inside a test case with **+ Add step** — pick a type, fill the fields the type needs.

### The Run panel

- **Authorization checkbox** — the **▶ Run Suite** button stays disabled until you tick this. Not a formality — Playtest can drive any URL.
- **▶ Run Suite** — starts the run. Streams pass/fail live.
- **■ Stop** — cancel between steps. Steps in progress finish; the rest of the current test become `skipped`.
- **Download HTML / JSON report** — client-side, entirely in the browser. Filename includes the suite name and a timestamp.
- **One-run overrides** — see §8. Applies only to the next click of **Run Suite**.

Below the run buttons is a **status bar** with live counts and elapsed time, and the **Results tree** that expands per test case. Every step badge updates as `pending → running → passed / failed / skipped`.

### The Detail modal

Click any step's row to open it. Shows:

- Step params.
- Duration.
- Error message (on fail).
- Failure screenshot (on fail).
- Browser console messages captured during the failing test.
- Network requests that failed (4xx / 5xx / connection error) during the failing test.
- Trace / video download links (if trace/video was enabled).

Navigate with **◀ Previous** / **Next ▶** or **left/right arrow keys**. The counter shows `N / total` across every step result of the run.

### Run history

The **Run history** card lists the last ~20 runs (server-side in-memory). Click **Load** on any past run to hydrate the results view with that run's step results and artifacts. Great for going back after you fix a bug and comparing.

---

## 7. Working with real apps

### Authentication

**Pattern A — login before every test (simple, slow):** put the login sequence in **Setup steps** with `setupMode: 'each'`. Every test case runs the login. Fine for a suite with 2-3 tests; painful at 20.

**Pattern B — login once, reuse (fast, standard):** put the login in **Setup steps** and set `setupMode: 'once'` (Setup mode dropdown in the Setup card, or `setupMode: "once"` in JSON). Setup runs once in a warmup context; Playwright captures its cookies + localStorage as `storageState`. Every test then opens a fresh context pre-populated with that state — no repeated logins.

The setup itself appears in the results tree as a synthetic test named `Setup (once)`.

**Never hard-code real credentials.** Use env vars — see below.

### Env vars

In **Advanced config → Env vars**, add lines like:

```
QA_USERNAME=alice@example.com
QA_PASSWORD=hunter2
```

Reference them anywhere in a step's string params:

```
fill { selector: '#email', value: '{{env.QA_USERNAME}}' }
fill { selector: '#password', value: '{{env.QA_PASSWORD}}' }
```

The backend substitutes them before running each step. **Missing vars stay as their literal placeholder** so a run fails loudly rather than sending an empty string.

Env vars are part of the suite JSON. If you export the suite, they go with it — do NOT export a suite that contains real production secrets and email it around. Use env-var *names* in the exported suite and set the *values* only in your local dashboard.

### Iframes

Steps inside an iframe use `switchFrame` first:

```
switchFrame       { selector: 'iframe#checkout' }
fill              { selector: '#card-number', value: '4111...' }
click             { selector: '#pay-now' }
switchToMainFrame
assertVisible     { selector: '#order-confirmation' }
```

All element operations between `switchFrame` and `switchToMainFrame` (or the next `navigate`) target the iframe. `navigate` always resets scope to the top-level page.

### Popups / new tabs

When a click opens a new tab:

```
switchToPopup     { selector: 'a[target="_blank"]' }
assertVisible     { selector: '#popup-heading' }
click             { selector: '#close-popup' }
closeTab
assertVisible     { selector: '#back-on-opener' }
```

`switchToPopup` clicks the selector and waits for the new tab; subsequent steps run against it. `closeTab` closes the popup and returns focus to the original tab. You can nest — `closeTab` pops the opener stack.

### File uploads

The `upload` step's `files` param is a comma-separated list of **absolute paths on the machine running the backend**, not the browser. Example:

```
upload { selector: 'input[type=file]', files: 'C:/testdata/photo.jpg' }
```

Multiple files:

```
upload { selector: 'input[type=file]', files: 'C:/testdata/a.png,C:/testdata/b.png' }
```

### Downloads

```
click    { selector: '#download-report' }   # DON'T do this — race condition
```

Instead:

```
download { selector: '#download-report' }
```

The `download` step clicks the selector and waits for the browser to complete the download. Optional `savePath` (absolute, backend-side) writes the file to a known location; otherwise Playwright discards after confirming completion.

---

## 8. Advanced features

### Retries

Set on the suite (default for all tests) or per-test:

```
retries: 2                # suite-level default
```

Or on a single test case:

```
"tests": [
  { "id": "flaky-test", "name": "...", "retries": 3, "steps": [...] }
]
```

A retried test runs the full test again in a fresh context. Retries burn the whole test — you can't retry a single step. Watch the `retriedTests` count in the summary.

Retries fix real flakes (slow async load, transient network). They mask real bugs — use sparingly.

### Parallelism

```
concurrency: 3
```

Runs up to 3 test cases concurrently in separate browser contexts. Wall-clock scales roughly linearly for CPU-light suites.

Practical caps:

- 1–2 for laptop / dev machine.
- 3–4 for a workstation while doing other things.
- Max = 8 (hard cap).

Parallel + `setupMode: 'once'` means every parallel context loads the shared storageState — expected. Parallel + `setupMode: 'each'` means every context runs setup independently — also expected, just slower.

### Hooks

Four hook fields, each an array of steps:

```
beforeAllSteps   # once, before any test — good for warm-up / test-data seeding
beforeEachSteps  # before every test — good for shared navigation setup
afterEachSteps   # after every test (pass or fail) — good for teardown
afterAllSteps    # once, after all tests — good for cleanup
```

Failures in `beforeAllSteps` skip the entire run. Failures in `beforeEachSteps` skip that test. Failures in `afterEachSteps` fail the test but continue. `afterAllSteps` always runs unless the suite was Stopped mid-way.

### Headed mode + slow-mo

For debugging:

```
headless: false
slowMo: 500
```

The browser will open visibly, and Playwright waits 500 ms between actions so you can see what happens. Never leave this in your default suite — use per-run overrides.

### Trace / video recording

```
trace: 'on-failure'   # off | on | on-failure
video: 'on-failure'   # off | on | on-failure
```

Files are written under `<os.tmpdir>/playtest-artifacts/<runId>/<testId>/attempt-N/`. The detail modal shows download links for the current run; past runs are downloadable via the run history's Load button.

**Traces** are the killer feature — a `.zip` file that opens in `npx playwright show-trace <file>` and gives you a full timeline of every action, DOM snapshot at each step, network log, and console.

### Context options

For testing under specific conditions:

```
contextOptions: {
  viewport: { width: 375, height: 812 },     // iPhone-ish
  isMobile: true,
  locale: 'de-DE',
  timezoneId: 'Europe/Berlin',
  extraHTTPHeaders: { 'X-Feature-Flag': 'new-checkout' },
  geolocation: { latitude: 52.52, longitude: 13.405 },
  permissions: ['geolocation']
}
```

### Per-run overrides

The Run panel's **One-run overrides** section lets you flip settings for a single run without editing the suite. Common uses:

- Debug: override `headless: false`, `slowMo: 500` on the day, revert the next day without touching source.
- Speed test: crank `concurrency` for one run to see wall-clock behavior.
- Retry investigation: override `retries: 0` on a suspected flake to see the raw failure once.

Overrides are session-only — refreshing the page resets them.

---

## 9. Persistence: import/export and run history

### The suite

Held only in your browser tab's memory. **Export Suite** writes a JSON file; **Import Suite** loads it back. If you close the tab without exporting, the authored suite is gone.

Recommendation: keep your suite JSON in version control alongside the code it tests. Treat it as source.

### Run history

The backend keeps the last ~20 runs in memory for 1 hour after they finish. Not persisted to disk. Restart the backend and history is gone.

If you need durable history: **Download JSON report** after each run and save it. The JSON report contains everything the run history detail endpoint returns.

### Artifacts (trace/video)

Written to `<os.tmpdir>/playtest-artifacts/<runId>/…` — these ARE on disk. They stay there until you delete them. They're linked from the detail modal via HTTP as long as the backend still has the run in memory.

---

## 10. Troubleshooting

### "page.click: Timeout 10000ms exceeded"

The selector didn't match anything within 10 s. Almost always a selector problem, occasionally a slow page.

- Open the target URL in a real browser. Right-click the element you're trying to click → **Inspect**. Copy the selector from DevTools.
- Try the selector in the console: `document.querySelector('YOUR-SELECTOR')`. If it returns `null`, it's wrong.
- If the selector needs the DOM to update after a navigation, add a `waitFor` step on a landmark of the destination page before the click.
- If the page really is slow, bump `timeoutMs` via override.

### "assertUrl(equals) expected X but current URL is X/"

Browsers normalize URLs. Switch `mode: equals` to `mode: contains`.

### "Unknown step type"

The step's `type` field isn't in the executor's registered handlers. Fix your typo. If you're extending the tool, add the handler in `backend/src/runs/executor.ts` and the STEP_TYPES row in `shared/types.ts`.

### "Suite validation failed" (400)

The backend's DTO caught a shape mismatch. The response includes an `issues` array with a `path` pointing to the exact field. Fix and re-run.

Common ones:
- `assertUrl` needs `expected` and `mode` — not `value`.
- `assertUrl.mode` must be `equals` or `contains`.
- `waitMs.ms` must be a number.

### "Failed to launch Chromium"

You didn't run `npx playwright install chromium` (or you're on `firefox` / `webkit` and haven't installed that engine).

### The dashboard says "Cannot reach backend"

Check that `npm run dev` is still running. Health-check the backend directly: `curl http://127.0.0.1:3000/api/healthz`. If that succeeds, refresh the dashboard tab.

### Tests pass locally but fail in a colleague's Playtest

Usually one of:

- **Env vars differ** — they don't have `QA_USERNAME` set.
- **File-upload paths differ** — the `files` param is a machine-specific absolute path.
- **`storageState` from an earlier test bleeds in** — restart the backend, or use `setupMode: 'each'` for isolation.

### `switchToPopup` says "no popup opened"

The click didn't open a new tab. Check that the target is actually a `<a target="_blank">` or a `window.open(...)`. If it's a same-tab route change, use `click` + `waitFor` on the destination page.

### File upload shows "no file yet"

You put the file path in the dashboard's browser, not on the backend machine. The `files` param is backend-side. Copy the file to a known location on the machine running `npm run dev`, and put THAT path in the step.

---

## 11. Recipes (copy-paste)

### Login-once with env-var credentials

```json
{
  "setupMode": "once",
  "envVars": { "QA_USER": "alice@example.com", "QA_PASS": "..." },
  "setupSteps": [
    { "id": "l1", "kind": "action",    "type": "navigate", "params": { "url": "/login" } },
    { "id": "l2", "kind": "action",    "type": "fill",     "params": { "selector": "#email",    "value": "{{env.QA_USER}}" } },
    { "id": "l3", "kind": "action",    "type": "fill",     "params": { "selector": "#password", "value": "{{env.QA_PASS}}" } },
    { "id": "l4", "kind": "action",    "type": "click",    "params": { "selector": "button[type=submit]" } },
    { "id": "l5", "kind": "action",    "type": "waitFor",  "params": { "selector": "[data-testid=user-menu]" } }
  ]
}
```

### Wait after a route change

```json
{ "type": "click",   "params": { "selector": "a:has-text(\"Pricing\")" } },
{ "type": "waitFor", "params": { "selector": "h1:has-text(\"Pricing\")" } },
{ "type": "assertVisible", "params": { "selector": "table.pricing" } }
```

### Test a form's validation error

```json
{ "type": "navigate",     "params": { "url": "/signup" } },
{ "type": "fill",         "params": { "selector": "#email", "value": "not-an-email" } },
{ "type": "click",        "params": { "selector": "button[type=submit]" } },
{ "type": "assertVisible","params": { "selector": ".error-message" } },
{ "type": "assertText",   "params": { "selector": ".error-message", "expected": "valid email" } }
```

### Assert a list length after filtering

```json
{ "type": "navigate",    "params": { "url": "/products" } },
{ "type": "fill",        "params": { "selector": "#search", "value": "hat" } },
{ "type": "press",       "params": { "selector": "#search", "key": "Enter" } },
{ "type": "waitFor",     "params": { "selector": ".product-card" } },
{ "type": "assertCount", "params": { "selector": ".product-card", "count": 3 } }
```

### Test a modal / dialog

```json
{ "type": "click",         "params": { "selector": "button:has-text(\"Delete\")" } },
{ "type": "assertVisible", "params": { "selector": "[role=dialog]" } },
{ "type": "click",         "params": { "selector": "[role=dialog] button:has-text(\"Confirm\")" } },
{ "type": "assertNotVisible", "params": { "selector": "[role=dialog]" } }
```

### Payment iframe (Stripe/similar)

```json
{ "type": "click",         "params": { "selector": "#pay-with-card" } },
{ "type": "switchFrame",   "params": { "selector": "iframe[title*='card']" } },
{ "type": "fill",          "params": { "selector": "[name=cardnumber]", "value": "4242424242424242" } },
{ "type": "fill",          "params": { "selector": "[name=exp-date]", "value": "12/34" } },
{ "type": "fill",          "params": { "selector": "[name=cvc]", "value": "123" } },
{ "type": "switchToMainFrame", "params": {} },
{ "type": "click",         "params": { "selector": "#place-order" } },
{ "type": "assertVisible", "params": { "selector": "#order-confirmed" } }
```

### Cross-tab flow

```json
{ "type": "switchToPopup", "params": { "selector": "a[target='_blank']" } },
{ "type": "assertVisible", "params": { "selector": "#popup-content" } },
{ "type": "closeTab",      "params": {} },
{ "type": "assertVisible", "params": { "selector": "#opener-content" } }
```

### Testing a mobile viewport

```json
{
  "contextOptions": {
    "viewport": { "width": 375, "height": 812 },
    "isMobile": true,
    "hasTouch": true,
    "userAgent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) ..."
  }
}
```

### Retrying just one flaky test

Put `retries: 3` on that test case only. Suite-level default stays at 0 or 1. Investigating flakes with more retries is a signal — file a bug on the underlying flake.

---

## 12. What NOT to try

- **A test recorder.** Not built and not planned. If you feel the need to record, you're probably testing the wrong thing — you want unit tests or contract tests, not another end-to-end.
- **Chaining hundreds of steps in one test.** If a test has more than ~20 steps, split it. Debugging is exponentially harder past that point.
- **Using Playtest to bulk-scrape a site.** It'll work; you'll get IP-blocked; you'll be violating some ToS. Use `curl` for scraping, and only if you have permission.
- **Setting `HOST=0.0.0.0`** and running Playtest on shared wifi. The backend drives a real browser to any URL — that's SSRF-shaped.
- **Sharing a suite JSON with real secrets in `envVars`.** Names in the JSON, values only in your local dashboard.
- **Skipping the "authorized" checkbox as a workflow habit.** It's there because the tool will happily hit any URL. Real damage is possible — think about it every time.

---

## 13. Cheat sheets

### Step-types reference (concise)

```
Actions:
  navigate           { url }
  click              { selector }
  fill               { selector, value }
  select             { selector, value }     # <select> only
  check              { selector }            # checkbox only
  press              { key, selector? }
  hover              { selector }
  waitFor            { selector, state? }
  waitMs             { ms }
  switchFrame        { selector }
  switchToMainFrame  {}
  upload             { selector, files }     # backend-side abs paths
  download           { selector, savePath? } # backend-side abs path
  switchToPopup      { selector }
  closeTab           {}

Assertions:
  assertVisible      { selector }
  assertNotVisible   { selector }
  assertText         { selector, expected }        # contains
  assertUrl          { expected, mode }            # equals|contains
  assertCount        { selector, count }
  assertAttribute    { selector, attribute, expected }
```

### Selector cheat sheet

```
Prefer            Example
─────────────     ──────────────────────────────────────────────────
data-testid       [data-testid=submit]
id                #login-submit
role + name       role=button[name="Sign in"]
text (contains)   button:has-text("Sign in")
                  a:has-text("Learn more")
stable attr       input[name="email"]
                  [href="/pricing"]
containers        [role="dialog"] >> text=Confirm
                  nav a:has-text("Products")

Avoid             Why
─────────────     ──────────────────────────────────────────────────
.css-1a2b3c       Emotion/styled-components hash
._ngcontent-c17   Angular view-encapsulation
.MuiButton-42     MUI generated
nth-child(N)      Positional, breaks on reorder
translated text   Breaks under i18n
```

### Keyboard shortcuts

- **← / →** in the detail modal — previous / next step
- **Esc** in the detail modal — close
- The `↻` button next to each test row — re-run just that test

### Suite JSON skeleton

```json
{
  "schemaVersion": 2,
  "name": "My suite",
  "baseUrl": "https://example.com",

  "browser": "chromium",
  "headless": true,
  "retries": 0,
  "concurrency": 1,
  "setupMode": "each",
  "trace": "on-failure",
  "video": "off",
  "envVars": {},

  "beforeAllSteps": [],
  "beforeEachSteps": [],
  "afterEachSteps": [],
  "afterAllSteps": [],

  "setupSteps": [],
  "tests": [
    { "id": "t-01", "name": "Homepage loads", "retries": 0, "steps": [
      { "id": "s-01", "kind": "action",    "type": "navigate",      "params": { "url": "/" } },
      { "id": "s-02", "kind": "assertion", "type": "assertVisible", "params": { "selector": "h1" } }
    ]}
  ]
}
```

### API quick reference

```
POST   /api/runs                          → { runId }        (body: TestSuite [+overrides])
GET    /api/runs                          → RunSummary[]
GET    /api/runs/:id                      → RunDetail
GET    /api/runs/:id/stream               → SSE
GET    /api/runs/:id/artifacts/:name      → binary
POST   /api/runs/:id/stop                 → { stopped }
GET    /api/healthz                       → { status, uptimeMs, pid }
```

### The 5 pieces of muscle memory that make you fast

1. **Prefer `data-testid`.** Nag your devs for it. Everything else is a compromise.
2. **`waitFor` after every route change.** Skip this and you'll fight timing races.
3. **`mode: contains` for `assertUrl`.** Always.
4. **`setupMode: 'once'` for auth.** Don't burn 30 seconds per test logging in.
5. **Export your suite the moment it's worth saving.** The dashboard is not durable storage.

---

*Questions, improvements, or bugs — open an issue on the repo, or add a new recipe to §11 and submit a PR.*
