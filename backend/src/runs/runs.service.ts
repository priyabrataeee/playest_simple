import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { ReplaySubject } from 'rxjs';
import { v4 as uuid } from 'uuid';
import { chromium, firefox, webkit, Browser, BrowserContext, Page, LaunchOptions, BrowserContextOptions } from 'playwright';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import type {
  RunDoneEvent,
  RunEvent,
  RunStartedEvent,
  StepResult,
  TestStep,
  TestSuite,
  TestCase,
  TestStartedEvent,
  TestFinishedEvent,
  StepStartedEvent,
  RunSummary,
  BrowserChannel,
  CapturedConsoleMessage,
  CapturedNetworkFailure,
} from '@shared/types';
import { getHandler, StepExecContext, substituteEnv } from './executor';

export interface RunArtifact {
  testId: string;
  testName: string;
  attempt: number;
  kind: 'trace' | 'video';
  absolutePath: string;
  fileName: string;   // basename served via /artifacts/:fileName
}

interface RunRecord {
  id: string;
  suite: TestSuite;
  subject: ReplaySubject<RunEvent>;
  stopRequested: boolean;
  finished: boolean;
  startedAt: number;
  finishedAt?: number;
  summary?: RunSummary;
  results: StepResult[];       // full accumulated results, populated as events emit
  artifacts: RunArtifact[];    // trace/video files written during the run
  storageState?: any;          // captured by setupMode 'once'
  contexts: Set<BrowserContext>; // open contexts, closed immediately on stop
  screenshotBytes: number;     // running total of embedded screenshot data
}

const DEFAULT_STEP_TIMEOUT_MS = 10_000;
const RUN_RETENTION_MS = 60 * 60 * 1000;
const MAX_RETAINED_RUNS = 20;
const MAX_CONCURRENT_RUNS = 3;
/** Cap on base64 screenshot data kept in memory per run. Beyond this, further failures are reported without an image. */
const MAX_SCREENSHOT_BYTES_PER_RUN = 50 * 1024 * 1024;

const SETUP_TEST_ID    = '__setup__';
const SETUP_TEST_NAME  = 'Setup (once)';
const BEFORE_ALL_ID    = '__beforeAll__';
const BEFORE_ALL_NAME  = 'beforeAll hook';
const AFTER_ALL_ID     = '__afterAll__';
const AFTER_ALL_NAME   = 'afterAll hook';

const ARTIFACT_ROOT = path.join(os.tmpdir(), 'playtest-artifacts');

interface RunTotals { passed: number; failed: number; skipped: number; retriedTests: number; }

@Injectable()
export class RunsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('RunsService');
  private readonly runs = new Map<string, RunRecord>();
  private activeRuns = 0;
  private readonly runQueue: Array<{ rec: RunRecord; dispatch: () => void }> = [];

  // Artifacts only matter while their run record exists, so anything left in
  // the artifact root at boot/shutdown is stale.
  onModuleInit() { this.removeDir(ARTIFACT_ROOT); }
  onModuleDestroy() {
    for (const r of this.runs.values()) this.closeContexts(r);
    this.removeDir(ARTIFACT_ROOT);
  }

  private removeDir(dir: string) {
    try { fs.rmSync(dir, { recursive: true, force: true }); }
    catch (err: any) { this.logger.warn(`Could not remove ${dir}: ${err?.message || err}`); }
  }

  private closeContexts(rec: RunRecord) {
    for (const c of rec.contexts) c.close().catch(() => {});
    rec.contexts.clear();
  }

  private dropRun(id: string) {
    this.runs.delete(id);
    this.removeDir(path.join(ARTIFACT_ROOT, id));
  }

  startRun(suite: TestSuite, opts?: { timeoutMs?: number }): string {
    this.gcRuns();
    const runId = uuid();
    const record: RunRecord = {
      id: runId,
      suite,
      subject: new ReplaySubject<RunEvent>(Number.POSITIVE_INFINITY),
      stopRequested: false,
      finished: false,
      startedAt: Date.now(),
      results: [],
      artifacts: [],
      contexts: new Set(),
      screenshotBytes: 0,
    };
    this.runs.set(runId, record);

    this.enqueueRun(record, async () => {
      try {
        await this.executeRun(record, opts?.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS);
      } catch (err: any) {
        this.logger.error(`Uncaught run error: ${err?.stack || err}`);
        this.emit(record, 'error', { message: String(err?.message || err) });
        this.finishRun(record, { passed: 0, failed: 0, skipped: 0, totalSteps: 0, totalTests: 0, durationMs: Date.now() - record.startedAt, retriedTests: 0 });
      }
    });

    return runId;
  }

  private enqueueRun(rec: RunRecord, fn: () => Promise<void>) {
    const dispatch = () => {
      this.activeRuns++;
      fn().finally(() => {
        this.activeRuns--;
        const next = this.runQueue.shift();
        if (next) next.dispatch();
      });
    };
    if (this.activeRuns < MAX_CONCURRENT_RUNS) dispatch();
    else this.runQueue.push({ rec, dispatch });
  }

  stopRun(runId: string): boolean {
    const rec = this.runs.get(runId);
    if (!rec) return false;
    rec.stopRequested = true;
    // Still waiting for a slot: finish it now instead of launching a browser later.
    const qi = this.runQueue.findIndex((q) => q.rec === rec);
    if (qi >= 0) {
      this.runQueue.splice(qi, 1);
      this.emit<RunStartedEvent>(rec, 'run-started', {
        runId: rec.id, suiteName: rec.suite.name, totalTests: rec.suite.tests.length, totalSteps: 0,
        startedAt: new Date(rec.startedAt).toISOString(), concurrency: 1, browser: rec.suite.browser ?? 'chromium',
      });
      this.finishRun(rec, { passed: 0, failed: 0, skipped: 0, totalSteps: 0, totalTests: rec.suite.tests.length, durationMs: Date.now() - rec.startedAt, retriedTests: 0 });
      return true;
    }
    // In flight: closing the contexts makes any running step reject immediately
    // instead of waiting out its timeout.
    this.closeContexts(rec);
    return true;
  }

  getSubject(runId: string): ReplaySubject<RunEvent> | undefined {
    return this.runs.get(runId)?.subject;
  }

  hasRun(runId: string): boolean { return this.runs.has(runId); }

  private emit<T = any>(rec: RunRecord, event: RunEvent['event'], data: T) {
    if (event === 'step-result') {
      const r = data as unknown as StepResult;
      if (r.screenshot) {
        // Results and the replay buffer share this object, so trimming here bounds both.
        if (rec.screenshotBytes + r.screenshot.length > MAX_SCREENSHOT_BYTES_PER_RUN) {
          r.screenshot = undefined;
          r.error = `${r.error ?? ''}\n[screenshot omitted: per-run screenshot memory cap reached]`.trim();
        } else {
          rec.screenshotBytes += r.screenshot.length;
        }
      }
      // Keep an in-memory copy so /api/runs/:id/results can rebuild it later.
      rec.results.push(r);
    }
    rec.subject.next({ event, data });
  }

  // ── Accessors used by the controller (list/detail/artifacts) ─────────────
  listRuns() {
    return Array.from(this.runs.values())
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((r) => ({
        id: r.id,
        suiteName: r.suite.name,
        baseUrl: r.suite.baseUrl,
        startedAt: new Date(r.startedAt).toISOString(),
        finishedAt: r.finishedAt ? new Date(r.finishedAt).toISOString() : null,
        summary: r.summary ?? null,
        finished: r.finished,
        testCount: r.suite.tests.length,
      }));
  }

  getRunDetail(id: string) {
    const r = this.runs.get(id);
    if (!r) return null;
    return {
      id: r.id,
      suite: r.suite,
      startedAt: new Date(r.startedAt).toISOString(),
      finishedAt: r.finishedAt ? new Date(r.finishedAt).toISOString() : null,
      summary: r.summary ?? null,
      finished: r.finished,
      results: r.results,
      artifacts: r.artifacts.map(a => ({ testId: a.testId, testName: a.testName, attempt: a.attempt, kind: a.kind, fileName: a.fileName })),
    };
  }

  getArtifactAbsolutePath(runId: string, fileName: string): string | null {
    const r = this.runs.get(runId);
    if (!r) return null;
    // Only allow filenames from our own registry — no directory traversal.
    const match = r.artifacts.find(a => a.fileName === fileName);
    return match ? match.absolutePath : null;
  }

  addArtifact(rec: RunRecord, a: RunArtifact) {
    rec.artifacts.push(a);
  }

  private finishRun(rec: RunRecord, summary: RunSummary) {
    if (rec.finished) return;
    rec.finished = true;
    rec.finishedAt = Date.now();
    rec.summary = summary;
    rec.contexts.clear();
    this.emit(rec, 'run-done', { runId: rec.id, summary } as RunDoneEvent);
    rec.subject.complete();
  }

  private gcRuns() {
    const now = Date.now();
    const finished: RunRecord[] = [];
    for (const [id, r] of this.runs) {
      if (!r.finished || r.finishedAt == null) continue;
      if (now - r.finishedAt > RUN_RETENTION_MS) this.dropRun(id);
      else finished.push(r);
    }
    if (finished.length > MAX_RETAINED_RUNS) {
      finished
        .sort((a, b) => (a.finishedAt! - b.finishedAt!))
        .slice(0, finished.length - MAX_RETAINED_RUNS)
        .forEach((r) => this.dropRun(r.id));
    }
  }

  // ── Execution ────────────────────────────────────────────────────────────
  private async executeRun(rec: RunRecord, timeoutMs: number): Promise<void> {
    const { suite } = rec;
    const setupMode  = suite.setupMode ?? 'each';
    const retries    = Math.max(0, suite.retries ?? 0);
    const concurrency = Math.max(1, Math.min(8, suite.concurrency ?? 1));
    const browserName: BrowserChannel = suite.browser ?? 'chromium';
    const envVars = suite.envVars ?? {};
    const traceMode = suite.trace ?? 'off';
    const videoMode = suite.video ?? 'off';

    const totalTests = suite.tests.length;
    const stepsPerTest = (t: TestCase) => t.steps.length + (suite.beforeEachSteps?.length ?? 0) + (suite.afterEachSteps?.length ?? 0);
    const totalSteps = (setupMode === 'once' ? suite.setupSteps.length : suite.setupSteps.length * totalTests)
      + suite.tests.reduce((s, t) => s + stepsPerTest(t), 0)
      + (suite.beforeAllSteps?.length ?? 0)
      + (suite.afterAllSteps?.length ?? 0);

    this.emit<RunStartedEvent>(rec, 'run-started', {
      runId: rec.id,
      suiteName: suite.name,
      totalTests, totalSteps,
      startedAt: new Date(rec.startedAt).toISOString(),
      concurrency, browser: browserName,
    });

    const totals: RunTotals = { passed: 0, failed: 0, skipped: 0, retriedTests: 0 };

    let browser: Browser | undefined;
    try {
      const launchOpts: LaunchOptions = {
        headless: suite.headless ?? true,
        slowMo: suite.slowMo ?? 0,
      };
      const engine = browserName === 'firefox' ? firefox : browserName === 'webkit' ? webkit : chromium;
      browser = await engine.launch(launchOpts);
    } catch (err: any) {
      this.emit(rec, 'error', {
        message: `Failed to launch ${browserName}: ${err?.message || err}. Did you run \`npx playwright install ${browserName}\`?`,
      });
      this.finishRun(rec, { ...totals, totalSteps, totalTests, durationMs: Date.now() - rec.startedAt });
      return;
    }

    let sharedStorageState: any;

    try {
      // ── beforeAll hook ────────────────────────────────────────────────
      if (suite.beforeAllSteps?.length) {
        const ok = await this.runStandalone(browser, rec, suite, timeoutMs, envVars, BEFORE_ALL_ID, BEFORE_ALL_NAME, suite.beforeAllSteps!, totals);
        if (!ok) {
          this.skipEverythingRemaining(rec, suite, totals);
          this.finishRun(rec, { ...totals, totalSteps, totalTests, durationMs: Date.now() - rec.startedAt });
          try { await browser.close(); } catch {}
          return;
        }
      }

      // ── setupMode: 'once' ─────────────────────────────────────────────
      if (setupMode === 'once' && suite.setupSteps.length > 0) {
        const setupOk = await this.runStandalone(browser, rec, suite, timeoutMs, envVars, SETUP_TEST_ID, SETUP_TEST_NAME, suite.setupSteps, totals, true);
        if (!setupOk) {
          for (const test of suite.tests) {
            this.emit<TestStartedEvent>(rec, 'test-started', { testId: test.id, name: test.name });
            for (const step of test.steps) {
              totals.skipped++;
              this.emit<StepResult>(rec, 'step-result', { testId: test.id, stepId: step.id, status: 'skipped', durationMs: 0, step, testName: test.name });
            }
            this.emit<TestFinishedEvent>(rec, 'test-finished', { testId: test.id, status: 'skipped' });
          }
          this.finishRun(rec, { ...totals, totalSteps, totalTests, durationMs: Date.now() - rec.startedAt });
          try { await browser.close(); } catch {}
          return;
        }
        sharedStorageState = rec.storageState;
      }

      // ── Per-test loop with configurable concurrency ─────────────────────
      const queue = [...suite.tests];
      const runOneFromQueue = async (): Promise<void> => {
        while (queue.length > 0 && !rec.stopRequested) {
          const test = queue.shift()!;
          await this.runTestWithRetries(browser!, rec, suite, test, timeoutMs, envVars, setupMode, sharedStorageState, retries, traceMode, videoMode, totals);
        }
        // Drain the rest as skipped if we stopped early.
        while (queue.length > 0 && rec.stopRequested) {
          const test = queue.shift()!;
          this.skipRemainingTest(rec, suite, test, setupMode, totals);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => runOneFromQueue()));

      // ── afterAll hook ─────────────────────────────────────────────────
      if (suite.afterAllSteps?.length) {
        await this.runStandalone(browser, rec, suite, timeoutMs, envVars, AFTER_ALL_ID, AFTER_ALL_NAME, suite.afterAllSteps!, totals);
      }
    } finally {
      try { await browser.close(); } catch {}
    }

    this.finishRun(rec, { ...totals, totalSteps, totalTests, durationMs: Date.now() - rec.startedAt });
  }

  // ── Hooks / setup once ───────────────────────────────────────────────────

  /**
   * Runs a standalone list of steps (beforeAll / afterAll hook, or the one-time
   * setup) in its own fresh context, stopping at the first failure. Returns
   * whether every step passed. With `captureStorage`, the resulting
   * storageState is saved on the run record for later tests to reuse.
   */
  private async runStandalone(
    browser: Browser, rec: RunRecord, suite: TestSuite, timeoutMs: number,
    envVars: Record<string, string>,
    testId: string, testName: string, steps: TestStep[], totals: RunTotals,
    captureStorage = false,
  ): Promise<boolean> {
    this.emit<TestStartedEvent>(rec, 'test-started', { testId, name: testName });
    const { ctx, page } = await this.openContext(rec, browser, timeoutMs, suite);
    if (!ctx || !page) {
      for (const s of steps) {
        totals.skipped++;
        this.emit<StepResult>(rec, 'step-result', { testId, stepId: s.id, status: 'skipped', durationMs: 0, step: s, testName });
      }
      this.emit<TestFinishedEvent>(rec, 'test-finished', { testId, status: 'failed' });
      return false;
    }

    let ok = true;
    let scope: any = page;
    let currentPage = page;
    const pageStack: Page[] = [];
    for (const step of steps) {
      if (rec.stopRequested) { ok = false; break; }
      this.emit<StepStartedEvent>(rec, 'step-started', { testId, stepId: step.id });
      const resolved = substituteEnv(step, envVars);
      const result = await this.runStep(resolved, {
        baseUrl: suite.baseUrl, timeoutMs, page: currentPage, scope,
        setScope: (s) => { scope = s; },
        setPage:  (p) => { currentPage = p; },
        pageStack,
        isStopped: () => rec.stopRequested,
      }, currentPage, rec);
      this.emit<StepResult>(rec, 'step-result', {
        testId, stepId: step.id, status: result.status,
        durationMs: result.durationMs, error: result.error, screenshot: result.screenshot,
        consoleMessages: result.consoleMessages, networkFailures: result.networkFailures,
        step: resolved, testName,
      });
      if (result.status === 'passed') totals.passed++;
      else if (result.status === 'skipped') { totals.skipped++; ok = false; break; }
      else { totals.failed++; ok = false; break; }
    }

    if (ok && captureStorage) {
      try { rec.storageState = await ctx.storageState(); }
      catch (err: any) { this.logger.warn(`Could not capture storageState: ${err?.message || err}`); }
    }
    try { await ctx.close(); } catch {}
    this.emit<TestFinishedEvent>(rec, 'test-finished', {
      testId, status: ok ? 'passed' : rec.stopRequested ? 'skipped' : 'failed',
    });
    return ok;
  }

  // ── Per-test flow with retry loop ────────────────────────────────────────
  private async runTestWithRetries(
    browser: Browser, rec: RunRecord, suite: TestSuite, test: TestCase,
    timeoutMs: number, envVars: Record<string, string>,
    setupMode: 'each' | 'once', storageState: any,
    suiteRetries: number, traceMode: 'off' | 'on' | 'on-failure',
    videoMode: 'off' | 'on' | 'on-failure', totals: RunTotals,
  ) {
    const maxAttempts = 1 + Math.max(0, test.retries ?? suiteRetries);
    let attempt = 0;
    let finalPassed = false;
    while (attempt < maxAttempts && !rec.stopRequested) {
      attempt++;
      const passed = await this.runTestOnce(browser, rec, suite, test, timeoutMs, envVars, setupMode, storageState, traceMode, videoMode, attempt, maxAttempts, totals);
      if (passed) { finalPassed = true; break; }
      if (attempt < maxAttempts) totals.retriedTests++;
    }
    this.emit<TestFinishedEvent>(rec, 'test-finished', { testId: test.id, status: finalPassed ? 'passed' : rec.stopRequested ? 'skipped' : 'failed', attempts: attempt });
  }

  private async runTestOnce(
    browser: Browser, rec: RunRecord, suite: TestSuite, test: TestCase,
    timeoutMs: number, envVars: Record<string, string>,
    setupMode: 'each' | 'once', storageState: any,
    traceMode: 'off' | 'on' | 'on-failure', videoMode: 'off' | 'on' | 'on-failure',
    attempt: number, maxAttempts: number, totals: RunTotals,
  ): Promise<boolean> {
    this.emit<TestStartedEvent>(rec, 'test-started', { testId: test.id, name: test.name, attempt });

    const wantsVideo = videoMode !== 'off';
    const wantsTrace = traceMode !== 'off';
    const artifactDir = wantsVideo || wantsTrace ? path.join(ARTIFACT_ROOT, rec.id, test.id, `attempt-${attempt}`) : undefined;
    if (artifactDir) fs.mkdirSync(artifactDir, { recursive: true });

    const { ctx, page } = await this.openContext(rec, browser, timeoutMs, suite, {
      storageState,
      recordVideo: wantsVideo && artifactDir ? { dir: artifactDir } : undefined,
    });
    if (!ctx || !page) {
      this.emit(rec, 'error', { message: `Failed to open browser context for test ${test.name}` });
      const all = setupMode === 'each' ? [...suite.setupSteps, ...(suite.beforeEachSteps ?? []), ...test.steps, ...(suite.afterEachSteps ?? [])] : [...(suite.beforeEachSteps ?? []), ...test.steps, ...(suite.afterEachSteps ?? [])];
      for (const s of all) {
        totals.skipped++;
        this.emit<StepResult>(rec, 'step-result', { testId: test.id, stepId: s.id, status: 'skipped', durationMs: 0, step: s, testName: test.name, attempt });
      }
      return false;
    }

    // Attach console + failed-network listeners.
    const consoleBuf: CapturedConsoleMessage[] = [];
    const netBuf: CapturedNetworkFailure[] = [];
    page.on('console', (msg) => {
      const t = msg.type() as any;
      const type: CapturedConsoleMessage['type'] = ['log','info','warn','error','debug'].includes(t) ? t : 'other';
      consoleBuf.push({ type, text: msg.text(), time: new Date().toISOString() });
      if (consoleBuf.length > 200) consoleBuf.shift();
    });
    page.on('requestfailed', (req) => {
      netBuf.push({ url: req.url(), method: req.method(), errorText: req.failure()?.errorText, time: new Date().toISOString() });
      if (netBuf.length > 100) netBuf.shift();
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        netBuf.push({ url: res.url(), method: res.request().method(), status: res.status(), time: new Date().toISOString() });
        if (netBuf.length > 100) netBuf.shift();
      }
    });

    if (wantsTrace) {
      try { await ctx.tracing.start({ screenshots: true, snapshots: true, sources: false }); } catch {}
    }

    const orderedSteps: TestStep[] = [
      ...(setupMode === 'each' ? suite.setupSteps : []),
      ...(suite.beforeEachSteps ?? []),
      ...test.steps,
    ];
    const afterSteps = suite.afterEachSteps ?? [];

    let testFailed = false;
    let scope: any = page;
    let currentPage = page;
    const pageStack: Page[] = [];

    const runList = async (steps: TestStep[]): Promise<void> => {
      for (const step of steps) {
        // A failed step does not end the test: every step runs, so you see what works and what does not.
        if (rec.stopRequested) {
          totals.skipped++;
          this.emit<StepResult>(rec, 'step-result', { testId: test.id, stepId: step.id, status: 'skipped', durationMs: 0, step, testName: test.name, attempt });
          continue;
        }
        this.emit<StepStartedEvent>(rec, 'step-started', { testId: test.id, stepId: step.id });
        const resolved = substituteEnv(step, envVars);
        const result = await this.runStep(resolved, {
          baseUrl: suite.baseUrl, timeoutMs, page: currentPage, scope,
          setScope: (s) => { scope = s; },
          setPage:  (p) => { currentPage = p; },
          pageStack,
          isStopped: () => rec.stopRequested,
        }, currentPage, rec);
        this.emit<StepResult>(rec, 'step-result', {
          testId: test.id, stepId: step.id, status: result.status,
          durationMs: result.durationMs, error: result.error, screenshot: result.screenshot,
          consoleMessages: result.status === 'failed' ? [...consoleBuf] : undefined,
          networkFailures: result.status === 'failed' ? [...netBuf] : undefined,
          step: resolved, testName: test.name, attempt,
        });
        if (result.status === 'passed') totals.passed++;
        else if (result.status === 'skipped') totals.skipped++;
        else if (result.status === 'failed') { totals.failed++; testFailed = true; }
      }
    };

    await runList(orderedSteps);
    // afterEach runs after the test steps (but not if we're stopped)
    await runList(afterSteps);

    // Persist trace on failure or always.
    let tracePath: string | undefined;
    if (wantsTrace) {
      const shouldSave = traceMode === 'on' || (traceMode === 'on-failure' && testFailed);
      try {
        if (shouldSave) {
          tracePath = path.join(artifactDir!, 'trace.zip');
          await ctx.tracing.stop({ path: tracePath });
        } else {
          await ctx.tracing.stop();
        }
      } catch {}
    }

    // Video is written on context close.
    try { await ctx.close(); } catch {}
    let videoPath: string | undefined;
    if (wantsVideo && artifactDir) {
      try {
        const files = fs.readdirSync(artifactDir).filter((f) => f.endsWith('.webm'));
        if (files.length && (videoMode === 'on' || (videoMode === 'on-failure' && testFailed))) {
          videoPath = path.join(artifactDir, files[0]);
        }
      } catch {}
    }

    if (tracePath) {
      const fileName = `${rec.id}__${test.id}__a${attempt}__trace.zip`;
      this.addArtifact(rec, { testId: test.id, testName: test.name, attempt, kind: 'trace', absolutePath: tracePath, fileName });
    }
    if (videoPath) {
      const fileName = `${rec.id}__${test.id}__a${attempt}__video.webm`;
      this.addArtifact(rec, { testId: test.id, testName: test.name, attempt, kind: 'video', absolutePath: videoPath, fileName });
    }

    return !testFailed && !rec.stopRequested;
  }

  // ── Run one step with error handling + screenshot on failure ─────────────
  private async runStep(
    step: TestStep, ctx: StepExecContext, page: Page, rec: RunRecord,
  ): Promise<{ status: 'passed' | 'failed' | 'skipped'; durationMs: number; error?: string; screenshot?: string; consoleMessages?: CapturedConsoleMessage[]; networkFailures?: CapturedNetworkFailure[]; }> {
    const handler = getHandler(step.type);
    const t0 = Date.now();
    if (!handler) return { status: 'failed', durationMs: 0, error: `Unknown step type "${step.type}"` };
    try {
      await handler(step, ctx);
      return { status: 'passed', durationMs: Date.now() - t0 };
    } catch (err: any) {
      // A stop closes the contexts under the running step; that is not a test failure.
      if (rec.stopRequested) return { status: 'skipped', durationMs: Date.now() - t0 };
      let screenshot: string | undefined;
      try {
        const buf = await page.screenshot({ fullPage: false, timeout: 5_000 });
        screenshot = `data:image/png;base64,${buf.toString('base64')}`;
      } catch { /* page may be closed */ }
      return { status: 'failed', durationMs: Date.now() - t0, error: String(err?.message || err), screenshot };
    }
  }

  private async openContext(
    rec: RunRecord, browser: Browser, timeoutMs: number, suite: TestSuite,
    extra?: { storageState?: any; recordVideo?: { dir: string } },
  ): Promise<{ ctx?: BrowserContext; page?: Page }> {
    try {
      const co = suite.contextOptions;
      const contextOpts: BrowserContextOptions = {
        viewport: co?.viewport ?? undefined,
        userAgent: co?.userAgent,
        locale: co?.locale,
        timezoneId: co?.timezoneId,
        geolocation: co?.geolocation,
        permissions: co?.permissions,
        extraHTTPHeaders: co?.extraHTTPHeaders,
        isMobile: co?.isMobile,
        hasTouch: co?.hasTouch,
        deviceScaleFactor: co?.deviceScaleFactor,
        storageState: extra?.storageState,
        recordVideo: extra?.recordVideo,
      };
      // Prune undefined so Playwright doesn't complain about explicit undefined.
      Object.keys(contextOpts).forEach((k) => (contextOpts as any)[k] === undefined && delete (contextOpts as any)[k]);

      const ctx = await browser.newContext(contextOpts);
      rec.contexts.add(ctx);
      const page = await ctx.newPage();
      page.setDefaultTimeout(timeoutMs);
      page.setDefaultNavigationTimeout(timeoutMs);
      return { ctx, page };
    } catch (err: any) {
      this.logger.warn(`openContext failed: ${err?.message || err}`);
      return {};
    }
  }

  private skipRemainingTest(
    rec: RunRecord, suite: TestSuite, test: TestCase,
    setupMode: 'each' | 'once', totals: RunTotals,
  ) {
    const remainingSteps = [
      ...(setupMode === 'each' ? suite.setupSteps : []),
      ...(suite.beforeEachSteps ?? []),
      ...test.steps,
      ...(suite.afterEachSteps ?? []),
    ];
    for (const s of remainingSteps) {
      totals.skipped++;
      this.emit<StepResult>(rec, 'step-result', { testId: test.id, stepId: s.id, status: 'skipped', durationMs: 0, step: s, testName: test.name });
    }
    this.emit<TestFinishedEvent>(rec, 'test-finished', { testId: test.id, status: 'skipped' });
  }

  private skipEverythingRemaining(rec: RunRecord, suite: TestSuite, totals: RunTotals) {
    for (const test of suite.tests) {
      this.emit<TestStartedEvent>(rec, 'test-started', { testId: test.id, name: test.name });
      this.skipRemainingTest(rec, suite, test, suite.setupMode ?? 'each', totals);
    }
  }
}
