# Playtest

Local end-to-end functional testing tool. You author test cases in a browser dashboard; the backend runs them against a target web app using Playwright and streams results back live.

- **No database, no Docker, no cloud, no auth.** (The optional AI generator is the one exception: if you choose an AI option, page content goes to the model provider you pick.) Suite state lives in the browser (Import/Export as JSON); the last ~20 runs are held in server memory with a 1-hour TTL.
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

Options: **pages to scan** (1–15), **what to do** — *only write test cases* (nothing is clicked or typed; pages are still opened and read) or *write and run them* (default; each test is run, marked passed or failed, and failing tests stay in the suite), and **include form-submit tests** (off by default).

Safety notes:
- Links that look like logout, delete, checkout or unsubscribe are never opened or clicked.
- By default nothing is submitted. Submit tests send real data to the target, once during generation and on every run, so enable them only where that is safe.
- Password fields use `{{env.PASSWORD}}`; the generator adds a placeholder value to the suite's `envVars` that you should replace.
- Pages behind a login are not reachable; add login steps as shared setup after generating.

`POST /api/generate` takes `{ url, maxPages?, verify?, includeSubmit?, timeoutMs?, ai?, aiOnly?, goal?, allowEuFallback?, allowExternal?, tiers?, apiKeys? }` and returns `{ suite, report }`.

### AI test generation (optional)

The Generator page can ask a model to add tests the rules can't write: multi-step journeys, negative and boundary cases, or tests for a goal you describe in plain English ("fill in the contact form with bad data and check the errors"). Choose how tests are written: **Automatic only** (rules, no AI), **Automatic + AI** (rules first, then AI adds what is missing) or **AI only** (every test is written by the AI; no rule-based tests are added). Nothing is sent anywhere unless you choose one of the AI options. In AI-only mode each page can get up to 12 tests, and if the AI produces none that pass you get an empty result with notes saying why.

**Your data leaves this machine when you use it.** The page's headings, link text, button text, form field labels and short pieces of page text (paragraphs, list items, messages, including hidden ones) are sent to the model provider you choose. Don't use it on pages with sensitive content.

How it keeps results trustworthy:
- The model never writes selectors. It picks elements from a catalog of ones the scanner saw, each with a selector verified to match exactly one element, and the backend swaps in the selector.
- Only 15 safe step types are allowed. `upload`, `download`, frames and popups are rejected, as are links that look like logout/delete/checkout. Submit-type clicks and pressing Enter are rejected unless you tick "Include form-submit tests".
- Page text is treated as data; instructions hidden in a page are ignored.
- The AI only writes tests; Playtest runs them. In *write and run* mode a failing AI test is sent back to the model with the error for a correction (then to the next model in your list); tests marked "rewritten after failing" passed only after that, so check they still test what you meant. If it still fails, the original stays in the suite, marked failed.
- Results are cached per page content for an hour, there is a per-generation spend cap and a call cap, and Claude-on-Bedrock prompts use prompt caching.

#### Choosing models and keys in the UI

With an AI option chosen, build the cascade as a list of rows. Each row has a **provider** dropdown (AWS Bedrock, Google Gemini, NVIDIA, OpenCode Zen, OpenRouter) and a **model** dropdown (or "Custom model ID…"). Rows run top to bottom: put the cheapest or most private first. A test only moves to the next row if the previous model could not get it passing (in write-only mode, later rows are used only if a model call fails).

- For Gemini, NVIDIA, OpenCode and OpenRouter, paste that provider's API key and press **Load models** to fill the dropdown from the provider's own model list. (OpenRouter's list is public and loads without a key; it also shows prices and flags models without tool calling, and those prices feed the cost estimate.)
- For AWS Bedrock rows, the backend uses your AWS credentials (env vars, `~/.aws` profile or SSO). Bedrock model IDs are not listed from AWS; the dropdown shows the server's configured ones, and you can type any other ID with "Custom model ID…".
- **Reset to server defaults** restores the cascade from `PLAYTEST_AI_TIERS`.

**Where keys go.** You can also set keys on the server instead (`GEMINI_API_KEY`, `NVIDIA_API_KEY`, `OPENCODE_API_KEY`, `OPENROUTER_API_KEY`); the UI then says so and a pasted key just overrides it. A key you paste is sent only to your local backend, once per request, over loopback, and used for that request only. It is never written to disk, never added to the suite or its exports, never logged, and never sent back (error text from providers has it replaced with `***`). It lives in the page's memory and is gone when you reload, unless you tick "Remember keys for this browser tab", which keeps it in that tab's session storage until the tab closes. Because the backend has no login, keep it on loopback (the default).

**External providers.** Gemini, NVIDIA, OpenCode and OpenRouter are called through their own APIs, so page content leaves AWS and there is **no EU or London guarantee** (OpenRouter forwards to further providers). Using any of them requires ticking a consent box naming them. Bedrock rows keep their residency: a bare model ID is processed only in `PLAYTEST_AI_REGION`; an `eu.` profile anywhere in the EU; `global.` and non-EU Bedrock profiles are refused. The report and each AI test show where it was processed.

All four are called through their OpenAI-compatible `/chat/completions` endpoint. Defaults: Gemini `https://generativelanguage.googleapis.com/v1beta/openai`, NVIDIA `https://integrate.api.nvidia.com/v1`, OpenCode `https://opencode.ai/zen/v1`, OpenRouter `https://openrouter.ai/api/v1`; override with `GEMINI_BASE_URL`, `NVIDIA_BASE_URL`, `OPENCODE_BASE_URL`, `OPENROUTER_BASE_URL` (https only, or http for localhost). OpenCode models served only through its `/messages` or `/responses` endpoints are not supported; Playtest notes the failure and skips that model. If a model does not support tool calling, Playtest asks for plain JSON and validates it the same way.

#### Server settings (environment variables)

All optional. AI is **on by default** (it still does nothing until you choose an AI option); set `PLAYTEST_AI=0` to remove it entirely.

| Variable | Default | Meaning |
|---|---|---|
| `PLAYTEST_AI` | on | `0` disables the feature. |
| `PLAYTEST_AI_REGION` | `AWS_REGION` or `eu-west-2` | Bedrock region. |
| `PLAYTEST_AI_TIERS` | Nova Lite, Haiku 5.5, Sonnet 5.5 | Default cascade shown in the UI, cheapest first. Bare Bedrock ID = in-region; `eu.` = EU-wide; `provider:model-id` for `gemini`, `nvidia`, `opencode`, `openrouter`. Confirm Bedrock IDs with `aws bedrock list-foundation-models` / `list-inference-profiles`. |
| `PLAYTEST_AI_ALLOW_EU_FALLBACK` | `1` | `0` = EU-wide Bedrock models are never used. |
| `PLAYTEST_AI_ALLOW_EXTERNAL` | `1` | `0` locks external providers off, whatever the UI sends. |
| `PLAYTEST_AI_BUDGET_USD` | `0.5` | Stop calling models once the estimated spend for one generation reaches this. |
| `PLAYTEST_AI_MAX_CALLS` | `20` | Most model calls in one generation, whatever the prices (protects against unpriced models). |
| `PLAYTEST_AI_MAX_OUTPUT_TOKENS` | `4096` | Cap per model call. |
| `PLAYTEST_AI_MAX_TESTS` | `6` | Most tests requested per call. |
| `PLAYTEST_AI_CALL_TIMEOUT_SEC` | `90` | Longest wait for one model reply; a model that times out is skipped for the rest of the run. |
| `PLAYTEST_AI_TIME_LIMIT_SEC` | `270` | The whole generation stops adding AI tests after this, so the browser request does not fail. |
| `PLAYTEST_AI_RATES` | built-in approximations | JSON like `{"amazon.nova-lite-v1:0":[0.072,0.29],"gemini:<model-id>":[0.1,0.4]}` (USD per million input/output tokens), for the estimate and budget. Prices are unknown for Gemini, NVIDIA and OpenCode unless you set them. |

AWS needs model access enabled for each Bedrock model in the region, and IAM permission for `bedrock:InvokeModel` on the models and, for `eu.` profiles, on the profile and the EU regions it routes to. Claude models are billed through AWS Marketplace and may need Marketplace permissions on first use. `GET /api/generate/ai-status` reports what is configured and whether credentials resolve; add `?probe=1` to send a tiny request to each configured model that has a usable key (costs a few tokens).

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
- `GET  /api/generate/ai-status` — AI settings and credential check (`?probe=1` to test each model).
- `POST /api/generate/ai-models` — `{ provider, apiKey? }` → that provider's model list (POST so keys never appear in a URL).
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
