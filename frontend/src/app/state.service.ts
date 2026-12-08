import { Injectable, computed, signal } from '@angular/core';
import type {
  StepResult,
  TestSuite,
  TestStep,
  StepType,
  RunSummary,
  BrowserChannel,
} from '@shared/types';
import { SUITE_SCHEMA_VERSION } from '@shared/types';

export interface RunOverrides {
  browser?: BrowserChannel;
  headless?: boolean;
  slowMo?: number;
  retries?: number;
  concurrency?: number;
  trace?: 'off' | 'on' | 'on-failure';
  video?: 'off' | 'on' | 'on-failure';
  timeoutMs?: number;
}

export type RunStatus = 'idle' | 'running' | 'done';

export interface StoredResult extends StepResult {
  // Convenience — the flat key used for lookup.
  key: string;
}

function key(testId: string, stepId: string) { return `${testId}::${stepId}`; }

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof (crypto as any).randomUUID === 'function') {
    return (crypto as any).randomUUID();
  }
  // Legacy fallback — RFC-shape only, not RFC-guaranteed.
  const rand = (n: number) => Math.random().toString(16).slice(2).padStart(n, '0');
  return `${rand(8)}-${rand(4)}-${rand(4)}-${rand(4)}-${rand(12)}`.slice(0, 36);
}

function defaultSuite(): TestSuite {
  return {
    schemaVersion: SUITE_SCHEMA_VERSION,
    name: 'My Suite',
    baseUrl: 'https://example.com',
    setupSteps: [],
    setupMode: 'each',
    retries: 0,
    concurrency: 1,
    browser: 'chromium',
    headless: true,
    slowMo: 0,
    trace: 'off',
    video: 'off',
    envVars: {},
    tests: [
      {
        id: makeId(),
        name: 'Homepage loads',
        steps: [
          { id: makeId(), kind: 'action', type: 'navigate', params: { url: '/' } },
          { id: makeId(), kind: 'assertion', type: 'assertVisible', params: { selector: 'h1' } },
        ],
      },
    ],
  };
}

@Injectable({ providedIn: 'root' })
export class StateService {
  // ── Authored suite ─────────────────────────────────────────────────────────
  suite = signal<TestSuite>(defaultSuite());

  // ── Overrides applied to the NEXT run only. Never persist to the suite. ───
  overrides = signal<RunOverrides>({});
  overridesActive = computed(() => Object.keys(this.overrides()).length > 0);
  setOverride<K extends keyof RunOverrides>(key: K, value: RunOverrides[K] | undefined) {
    this.overrides.update(o => {
      const next = { ...o };
      if (value === undefined || value === null || value === '' as any) delete next[key];
      else (next as any)[key] = value;
      return next;
    });
  }
  clearOverrides() { this.overrides.set({}); }

  // ── Run state ──────────────────────────────────────────────────────────────
  runId = signal<string | null>(null);
  runStatus = signal<RunStatus>('idle');
  results = signal<StoredResult[]>([]); // flat, ordered as events arrived
  runStartedAt = signal<number | null>(null);
  runEndedAt = signal<number | null>(null);
  authorized = signal(false);
  currentTestId = signal<string | null>(null);
  currentStepId = signal<string | null>(null);
  runError = signal<string | null>(null);
  summary = signal<RunSummary | null>(null);

  // ── Derived counts ─────────────────────────────────────────────────────────
  passedCount = computed(() => this.results().filter(r => r.status === 'passed').length);
  failedCount = computed(() => this.results().filter(r => r.status === 'failed').length);
  skippedCount = computed(() => this.results().filter(r => r.status === 'skipped').length);
  totalStepsPlanned = computed(() => {
    const s = this.suite();
    const setupOnce = (s.setupMode ?? 'each') === 'once';
    const perTestExtras = (s.beforeEachSteps?.length ?? 0) + (s.afterEachSteps?.length ?? 0);
    const setupPlanned = setupOnce
      ? s.setupSteps.length
      : s.setupSteps.length * s.tests.length;
    const testPlanned = s.tests.reduce((n, t) => n + t.steps.length + perTestExtras, 0);
    const hookPlanned = (s.beforeAllSteps?.length ?? 0) + (s.afterAllSteps?.length ?? 0);
    return setupPlanned + testPlanned + hookPlanned;
  });
  remainingCount = computed(() => Math.max(0, this.totalStepsPlanned() - (this.passedCount() + this.failedCount() + this.skippedCount())));

  elapsedMs = computed(() => {
    const start = this.runStartedAt();
    if (start == null) return 0;
    const end = this.runEndedAt() ?? this.tickSource();
    return end - start;
  });

  // A signal we bump every 250ms while running so elapsedMs stays fresh.
  private tickSource = signal(Date.now());
  private ticker: any = null;
  private visListener?: () => void;
  startTicker() {
    this.stopTicker();
    const tick = () => this.tickSource.set(Date.now());
    this.ticker = setInterval(tick, 250);
    // Pause when the tab is hidden — no point burning wakeups the user can't see.
    this.visListener = () => {
      if (document.hidden && this.ticker) { clearInterval(this.ticker); this.ticker = null; }
      else if (!document.hidden && !this.ticker && this.runStatus() === 'running') {
        this.ticker = setInterval(tick, 250);
      }
    };
    document.addEventListener('visibilitychange', this.visListener);
  }
  stopTicker() {
    if (this.ticker) { clearInterval(this.ticker); this.ticker = null; }
    if (this.visListener) { document.removeEventListener('visibilitychange', this.visListener); this.visListener = undefined; }
  }

  // ── Result lookup ──────────────────────────────────────────────────────────
  resultByKey = computed(() => {
    const map = new Map<string, StoredResult>();
    for (const r of this.results()) map.set(r.key, r);
    return map;
  });

  getResult(testId: string, stepId: string): StoredResult | undefined {
    return this.resultByKey().get(key(testId, stepId));
  }

  // ── Suite mutation helpers ─────────────────────────────────────────────────
  setSuite(next: TestSuite) { this.suite.set(next); }
  setBaseUrl(v: string) { this.suite.update(s => ({ ...s, baseUrl: v })); }
  setName(v: string) { this.suite.update(s => ({ ...s, name: v })); }
  setSetupMode(mode: 'each' | 'once') { this.suite.update(s => ({ ...s, setupMode: mode })); }
  setBrowser(b: BrowserChannel) { this.suite.update(s => ({ ...s, browser: b })); }
  setHeadless(v: boolean) { this.suite.update(s => ({ ...s, headless: v })); }
  setSlowMo(v: number) { this.suite.update(s => ({ ...s, slowMo: v })); }
  setRetries(v: number) { this.suite.update(s => ({ ...s, retries: v })); }
  setConcurrency(v: number) { this.suite.update(s => ({ ...s, concurrency: v })); }
  setTrace(v: 'off' | 'on' | 'on-failure') { this.suite.update(s => ({ ...s, trace: v })); }
  setVideo(v: 'off' | 'on' | 'on-failure') { this.suite.update(s => ({ ...s, video: v })); }
  setEnvVars(v: Record<string, string>) { this.suite.update(s => ({ ...s, envVars: v })); }

  addTest() {
    this.suite.update(s => ({
      ...s,
      tests: [...s.tests, { id: makeId(), name: `Test ${s.tests.length + 1}`, steps: [] }],
    }));
  }
  renameTest(id: string, name: string) {
    this.suite.update(s => ({ ...s, tests: s.tests.map(t => t.id === id ? { ...t, name } : t) }));
  }
  deleteTest(id: string) {
    this.suite.update(s => ({ ...s, tests: s.tests.filter(t => t.id !== id) }));
  }
  moveTest(id: string, dir: -1 | 1) {
    this.suite.update(s => {
      const idx = s.tests.findIndex(t => t.id === id);
      if (idx < 0) return s;
      const next = idx + dir;
      if (next < 0 || next >= s.tests.length) return s;
      const tests = s.tests.slice();
      [tests[idx], tests[next]] = [tests[next], tests[idx]];
      return { ...s, tests };
    });
  }

  addStep(testId: string | 'setup', type: string, kind: 'action' | 'assertion') {
    const newStep: TestStep = { id: makeId(), kind, type: type as StepType, params: {} as Record<string, any> };
    // Defaults for a couple of parameter-heavy step types so the row is valid immediately.
    if (type === 'assertUrl') newStep.params['mode'] = 'contains';
    this.suite.update(s => {
      if (testId === 'setup') return { ...s, setupSteps: [...s.setupSteps, newStep] };
      return {
        ...s,
        tests: s.tests.map(t => t.id === testId ? { ...t, steps: [...t.steps, newStep] } : t),
      };
    });
  }

  updateStepParams(testId: string | 'setup', stepId: string, params: Record<string, any>) {
    this.suite.update(s => {
      if (testId === 'setup') {
        return { ...s, setupSteps: s.setupSteps.map(x => x.id === stepId ? { ...x, params } : x) };
      }
      return {
        ...s,
        tests: s.tests.map(t => t.id === testId
          ? { ...t, steps: t.steps.map(x => x.id === stepId ? { ...x, params } : x) }
          : t),
      };
    });
  }

  deleteStep(testId: string | 'setup', stepId: string) {
    this.suite.update(s => {
      if (testId === 'setup') return { ...s, setupSteps: s.setupSteps.filter(x => x.id !== stepId) };
      return {
        ...s,
        tests: s.tests.map(t => t.id === testId
          ? { ...t, steps: t.steps.filter(x => x.id !== stepId) }
          : t),
      };
    });
  }

  moveStep(testId: string | 'setup', stepId: string, dir: -1 | 1) {
    this.suite.update(s => {
      const list = testId === 'setup' ? s.setupSteps : s.tests.find(t => t.id === testId)?.steps ?? [];
      const idx = list.findIndex(x => x.id === stepId);
      if (idx < 0) return s;
      const next = idx + dir;
      if (next < 0 || next >= list.length) return s;
      const newList = list.slice();
      [newList[idx], newList[next]] = [newList[next], newList[idx]];
      if (testId === 'setup') return { ...s, setupSteps: newList };
      return {
        ...s,
        tests: s.tests.map(t => t.id === testId ? { ...t, steps: newList } : t),
      };
    });
  }

  // ── Run lifecycle ──────────────────────────────────────────────────────────
  resetRun() {
    this.results.set([]);
    this.runId.set(null);
    this.runStatus.set('idle');
    this.runStartedAt.set(null);
    this.runEndedAt.set(null);
    this.currentTestId.set(null);
    this.currentStepId.set(null);
    this.runError.set(null);
    this.summary.set(null);
    if (this.artifacts) this.artifacts.set([]);
    if (this.loadedRunId) this.loadedRunId.set(null);
  }

  markStarted(runId: string) {
    this.runId.set(runId);
    this.runStatus.set('running');
    this.runStartedAt.set(Date.now());
    this.runEndedAt.set(null);
    this.startTicker();
  }

  markStepStarted(testId: string, stepId: string) {
    this.currentTestId.set(testId);
    this.currentStepId.set(stepId);
  }

  addResult(r: StepResult) {
    const stored: StoredResult = { ...r, key: key(r.testId, r.stepId) };
    this.results.update(list => [...list, stored]);
  }

  markDone(summary?: RunSummary) {
    this.runStatus.set('done');
    this.runEndedAt.set(Date.now());
    this.currentTestId.set(null);
    this.currentStepId.set(null);
    if (summary) this.summary.set(summary);
    this.stopTicker();
  }

  // ── History: hydrate the results view from a past run ──────────────────────
  // Loads the run's suite as the current suite (so the results tree can iterate
  // it) and replays every stored StepResult so the flat results/detail modal
  // work as if the run had just streamed in. Does NOT reconnect the SSE
  // stream — the run is already finished on disk.
  loadedRunId = signal<string | null>(null);

  hydrateFromDetail(detail: any) {
    this.resetRun();
    if (detail?.suite) this.suite.set(detail.suite as TestSuite);
    this.runId.set(detail?.id ?? null);
    this.loadedRunId.set(detail?.id ?? null);
    this.runStartedAt.set(detail?.startedAt ? Date.parse(detail.startedAt) : null);
    this.runEndedAt.set(detail?.finishedAt ? Date.parse(detail.finishedAt) : null);
    if (Array.isArray(detail?.results)) {
      for (const r of detail.results) this.addResult(r);
    }
    if (detail?.summary) this.summary.set(detail.summary);
    this.runStatus.set(detail?.finished ? 'done' : 'idle');
    this.artifacts.set(detail?.artifacts ?? []);
  }

  artifacts = signal<Array<{ testId: string; testName: string; attempt: number; kind: 'trace' | 'video'; fileName: string }>>([]);

  static makeId = makeId;
}
