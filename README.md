# Playtest

Local end-to-end functional testing tool. You author test cases in a browser dashboard; the backend runs them against a target web app using Playwright and streams results back live.

- **No database, no Docker, no cloud, no auth.** Suite state lives in the browser (Import/Export as JSON); the last ~20 runs are held in server memory with a 1-hour TTL.
- Backend: NestJS + TypeScript + Playwright (Chromium by default; Firefox and WebKit optional).
- Frontend: Angular + TypeScript (standalone components).
- Backend binds to `127.0.0.1` only (see [Security model](#security-model)).

## Requirements

- Node.js >= 18
- npm >= 9

## Install

From the repo root:

```bash
npm install                        # root (installs concurrently)
npm --prefix backend install
npm --prefix frontend install
npx --prefix backend playwright install chromium
```

Or, all at once:

```bash
npm run install:all
```

The `playwright install chromium` step downloads the browser Playwright drives — it is **required** before the first run.

### Firefox / WebKit (optional)

Chromium is installed by the default install script. If you want to run suites in another engine, install it once:

```bash
npx --prefix backend playwright install firefox
npx --prefix backend playwright install webkit
```

Then set `browser: 'firefox' | 'webkit'` in the suite's advanced config, or override it per run.

## Run

```bash
npm run dev
```

- Backend on <http://127.0.0.1:3000> — API at `/api/*`, SSE at `/api/runs/:id/stream`, health at `/api/healthz`
- Frontend on <http://localhost:4200>

Open <http://localhost:4200>.

### Production-style build

```bash
npm run build   # compiles backend (backend/dist) and frontend (frontend/dist/playtest)
npm start       # runs the compiled backend on 127.0.0.1:3000
```

`npm start` only serves the API. Serve `frontend/dist/playtest` with any static server on `http://localhost:4200` (the origin the backend's CORS allows). For day-to-day use, `npm run dev` is simpler.

## How it works

1. In **Authoring**, set the suite name, target base URL, optional shared setup steps (e.g. login), and add test cases. Each test case is an ordered list of **steps** — an ACTION (`navigate`, `click`, `fill`, …) or an ASSERTION (`assertVisible`, `assertText`, …).
2. Tick the "I confirm I am authorized to test this target" checkbox.
3. Click **Run Suite**. The backend spins up a fresh browser context per test case, runs the setup steps then the case's steps, and streams a `step-result` for each one. The results tree updates live.
4. Click any step to open the detail modal — Prev/Next buttons or arrow keys walk every result.
5. **Download Report** builds a self-contained HTML report (with embedded failure screenshots, capped at 20 MB by default) and a JSON export entirely in the browser.
6. **Export Suite** / **Import Suite** save and load the authored suite as JSON — the only persistence.

### Suite generator

The **Generator** page writes a starter suite from a URL. It is deterministic (no AI, nothing invented): it opens the page in Chromium, follows same-origin links, reads each page's real DOM and builds test cases from what it saw.

Per page it can generate tests for: page load and URL, key headings and text, structure and accessibility basics (`lang`, image `alt`, single `h1`, viewport meta), clicking internal links, external/download/mail link targets, key buttons, and forms (all fields present, valid sample data accepted, empty submit blocked when fields are required).

Options: **pages to scan** (1–15), **verify** (default on — each test is run once and dropped if it fails, with the reason shown), and **include form-submit tests** (off by default).

Safety notes:
- Links that look like logout, delete, checkout or unsubscribe are never opened or clicked.
- By default nothing is submitted. Submit tests send real data to the target, once during generation and on every run, so enable them only where that is safe.
- Password fields use `{{env.PASSWORD}}`; the generator adds a placeholder value to the suite's `envVars` that you should replace.
- Pages behind a login are not reachable; add login steps as shared setup after generating.

`POST /api/generate` takes `{ url, maxPages?, verify?, includeSubmit?, timeoutMs? }` and returns `{ suite, report }`.

### Advanced config (per suite)

The suite JSON can carry any of:

- `browser` — `chromium | firefox | webkit`
- `headless` — `boolean`
- `slowMo` — ms between actions (debug aid)
- `setupMode` — `'each'` (default) or `'once'` (setup runs once; `storageState` reused per test)
- `retries` — global retry budget per failing test (per-test override via `retries` on the test)
- `concurrency` — number of tests to run in parallel (1–8, default 1)
- `beforeAllSteps`, `beforeEachSteps`, `afterEachSteps`, `afterAllSteps` — hooks
- `trace`, `video` — `off | on | on-failure`; artifacts saved under the OS tmp dir and served at `/api/runs/:id/artifacts/:name`
- `contextOptions` — Playwright BrowserContext options (`viewport`, `locale`, `timezoneId`, `geolocation`, `permissions`, `extraHTTPHeaders`, `isMobile`, `hasTouch`, `deviceScaleFactor`, `userAgent`)
- `envVars` — a `{NAME: value}` map. Reference in any string param as `{{env.NAME}}` — resolved on the backend before execution. A missing var stays as its literal placeholder so failures are loud.

### Per-run overrides

The Run panel has a **One-run overrides** section — flip browser, headless, slowMo, retries, concurrency, trace, video, or step timeout for a single run without touching the authored suite. Cleared with one click.

### Run history

The last ~20 runs are listed under **Run history**. Click **Load** to hydrate the results view from a past run (suite + step results + artifact links).

### Notes on step types

- `upload` — `files` is a comma-separated list of absolute paths on the **backend** machine (this is where Playwright runs), not on the browser the dashboard is loaded in.
- `download` — clicks a selector and waits for the browser download. Optional `savePath` (backend-side) to persist it.
- `switchToPopup` / `closeTab` — click a selector that opens a new tab, act on it, then `closeTab` returns focus to the opener.
- `switchFrame` / `switchToMainFrame` — scope subsequent element operations into or out of an iframe.

### About `remaining` count under retries

The status bar's **remaining** count is computed from the initial planned step total (setup + before/after each × tests + test steps + before/after all). A retried test runs its steps again, so the actual streamed step count can exceed the plan. The `remaining` value clamps to 0 in that case rather than going negative — this is expected. `retriedTests` in the summary shows how many tests hit their retry budget.

## API

- `POST /api/runs` — body is the full `TestSuite` (optionally with `overrides`); returns `{ runId }`.
- `GET  /api/runs` — list recent runs (id, suite name, base URL, summary).
- `GET  /api/runs/:id` — full detail: suite snapshot, results, artifact registry.
- `GET  /api/runs/:id/stream` — SSE (`run-started`, `test-started`, `step-started`, `step-result`, `test-finished`, `run-done`, `error`).
- `GET  /api/runs/:id/artifacts/:name` — download a trace.zip / video.webm from a past run.
- `POST /api/runs/:id/stop` — cancel an in-flight run.
- `POST /api/generate` — scan a URL and return `{ suite, report }` (see Suite generator).
- `GET  /api/healthz` — liveness (uptime, pid).

## Learn more

- **[Training guide](docs/training-guide.md)** — the hands-on walkthrough. Start here if you're new to Playtest or e2e testing generally. Covers selector strategy, real-app patterns (auth, iframes, popups, uploads), advanced features, recipes, and troubleshooting.

## Security model

Playtest has **no authentication**. Anyone who can reach the backend port can make the machine it runs on:

- open any URL in a real browser (including `file://` URLs),
- read local files via the `upload` step, and
- write local files via the `download` step's `savePath`.

That is why the backend binds to `127.0.0.1` and allows CORS only from `http://localhost:4200`. **Do not set `HOST=0.0.0.0`** (or otherwise expose the port) on a machine you care about. The backend refuses to start with a non-loopback `HOST` unless you also set `PLAYTEST_ALLOW_REMOTE=1`.

`envVars` are stored in the suite JSON, echoed in run history and included in exports. They are **not** a secret store; do not commit exported suites that contain real credentials or tokens.

## Authorized testing only

Playtest drives any URL you give it. Only point it at systems you own or have explicit written permission to test.
