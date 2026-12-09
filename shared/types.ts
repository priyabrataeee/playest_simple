// Shared types used by both backend and frontend.
// Referenced via tsconfig "paths" alias `@shared/*` in each app.

export const SUITE_SCHEMA_VERSION = 2;

export type StepKind = 'action' | 'assertion';

export type ActionType =
  | 'navigate'
  | 'click'
  | 'fill'
  | 'select'
  | 'check'
  | 'press'
  | 'hover'
  | 'waitFor'
  | 'waitMs'
  | 'switchFrame'
  | 'switchToMainFrame'
  | 'upload'
  | 'download'
  | 'switchToPopup'
  | 'closeTab';

export type AssertionType =
  | 'assertVisible'
  | 'assertNotVisible'
  | 'assertText'
  | 'assertUrl'
  | 'assertCount'
  | 'assertAttribute';

export type StepType = ActionType | AssertionType;

export interface TestStep {
  id: string;
  kind: StepKind;
  type: StepType;
  params: Record<string, any>;
}

export interface TestCase {
  id: string;
  name: string;
  steps: TestStep[];
  /** Override suite-level retries for this case. */
  retries?: number;
}

export type SetupMode = 'each' | 'once';
export type BrowserChannel = 'chromium' | 'firefox' | 'webkit';

export interface Viewport { width: number; height: number; }
export interface Geolocation { latitude: number; longitude: number; accuracy?: number; }

export interface SuiteContextOptions {
  viewport?: Viewport;
  userAgent?: string;
  locale?: string;
  timezoneId?: string;
  geolocation?: Geolocation;
  permissions?: string[];
  extraHTTPHeaders?: Record<string, string>;
  isMobile?: boolean;
  hasTouch?: boolean;
  deviceScaleFactor?: number;
}

export interface TestSuite {
  /** Version marker so future importers can migrate old exports. */
  schemaVersion?: number;

  name: string;
  baseUrl: string;
  setupSteps: TestStep[];
  tests: TestCase[];

  /**
   * 'each' (default) — setupSteps run before every test in a fresh context.
   * 'once'          — setupSteps run once; storageState reused per test.
   */
  setupMode?: SetupMode;

  /** Hooks. Run in the same warmup context as `once`-mode setup for beforeAll,
   *  in a fresh warmup context for afterAll, and per-test for beforeEach/afterEach. */
  beforeAllSteps?: TestStep[];
  afterAllSteps?: TestStep[];
  beforeEachSteps?: TestStep[];
  afterEachSteps?: TestStep[];

  /** Retry a failing test this many times before marking it failed. */
  retries?: number;

  /** How many test cases to run concurrently. Default 1 (serial). */
  concurrency?: number;

  /** Which Playwright browser engine. Default 'chromium'. */
  browser?: BrowserChannel;

  /** Run visible? Default true (headless). */
  headless?: boolean;

  /** Wait N ms between actions. Debug aid. Default 0. */
  slowMo?: number;

  /** BrowserContext options (viewport, locale, extra headers, etc.). */
  contextOptions?: SuiteContextOptions;

  /** Playwright trace recording. Attached to each test's failure results if 'on-failure'. */
  trace?: 'off' | 'on' | 'on-failure';

  /** Video recording, similar semantics. */
  video?: 'off' | 'on' | 'on-failure';

  /**
   * Substituted into step params before execution. Reference as {{env.NAME}}
   * anywhere in a step's params values (strings only). Missing vars stay as
   * literal placeholders so a run fails loudly rather than silently succeeding
   * with an empty string.
   */
  envVars?: Record<string, string>;
}

export type StepStatus = 'passed' | 'failed' | 'skipped';

export interface CapturedConsoleMessage {
  type: 'log' | 'info' | 'warn' | 'error' | 'debug' | 'other';
  text: string;
  time: string; // ISO
}
export interface CapturedNetworkFailure {
  url: string;
  method: string;
  status?: number;
  errorText?: string;
  time: string;
}

export interface StepResult {
  testId: string;
  stepId: string;
  status: StepStatus;
  durationMs: number;
  error?: string;
  screenshot?: string;             // base64 data URL, only on failure
  step: TestStep;
  testName: string;
  attempt?: number;                // 1 = first attempt; N>1 = retry attempt
  consoleMessages?: CapturedConsoleMessage[];  // populated only on failure
  networkFailures?: CapturedNetworkFailure[];  // populated only on failure
  tracePath?: string;              // relative artifact path if trace was recorded
  videoPath?: string;              // relative artifact path if video was recorded
}

// ── Streaming events ──────────────────────────────────────────────────────────

export interface RunStartedEvent {
  runId: string;
  suiteName: string;
  totalTests: number;
  totalSteps: number;
  startedAt: string;
  concurrency: number;
  browser: BrowserChannel;
}
export interface TestStartedEvent { testId: string; name: string; attempt?: number; }
export interface StepStartedEvent { testId: string; stepId: string; }
export interface StepResultEvent extends StepResult {}
/** 'skipped' = the test never ran (earlier setup/hook failure, or the run was stopped). */
export interface TestFinishedEvent { testId: string; status: 'passed' | 'failed' | 'skipped'; attempts?: number; }
export interface RunSummary {
  passed: number;
  failed: number;
  skipped: number;
  totalSteps: number;
  totalTests: number;
  durationMs: number;
  retriedTests?: number;
}
export interface RunDoneEvent { runId: string; summary: RunSummary; }
export interface ErrorEvent { message: string; }

export type RunEventName =
  | 'run-started'
  | 'test-started'
  | 'step-started'
  | 'step-result'
  | 'test-finished'
  | 'run-done'
  | 'error';

export interface RunEvent<T = any> { event: RunEventName; data: T; }

// ── Step-type definitions (used by the UI form generator and validators) ─────

export interface StepFieldSpec {
  name: string;
  label: string;
  kind: 'text' | 'number';
  required?: boolean;
  placeholder?: string;
  options?: string[];
}

export interface StepTypeSpec {
  type: StepType;
  kind: StepKind;
  label: string;
  fields: StepFieldSpec[];
}

export const STEP_TYPES: StepTypeSpec[] = [
  { type: 'navigate', kind: 'action', label: 'Navigate', fields: [
    { name: 'url', label: 'URL (relative to base or absolute)', kind: 'text', required: true, placeholder: '/login' },
  ]},
  { type: 'click', kind: 'action', label: 'Click', fields: [
    { name: 'selector', label: 'Selector', kind: 'text', required: true, placeholder: '[data-testid=submit]' },
  ]},
  { type: 'fill', kind: 'action', label: 'Fill', fields: [
    { name: 'selector', label: 'Selector', kind: 'text', required: true },
    { name: 'value', label: 'Value (may reference {{env.NAME}})', kind: 'text', required: true },
  ]},
  { type: 'select', kind: 'action', label: 'Select option', fields: [
    { name: 'selector', label: 'Selector', kind: 'text', required: true },
    { name: 'value', label: 'Option value', kind: 'text', required: true },
  ]},
  { type: 'check', kind: 'action', label: 'Check checkbox', fields: [
    { name: 'selector', label: 'Selector', kind: 'text', required: true },
  ]},
  { type: 'press', kind: 'action', label: 'Press key', fields: [
    { name: 'selector', label: 'Selector (optional)', kind: 'text', required: false },
    { name: 'key', label: 'Key (e.g. Enter, Tab, a)', kind: 'text', required: true, placeholder: 'Enter' },
  ]},
  { type: 'hover', kind: 'action', label: 'Hover', fields: [
    { name: 'selector', label: 'Selector', kind: 'text', required: true },
  ]},
  { type: 'waitFor', kind: 'action', label: 'Wait for selector', fields: [
    { name: 'selector', label: 'Selector', kind: 'text', required: true },
    { name: 'state', label: 'State (default: attached)', kind: 'text', required: false, options: ['attached', 'visible', 'hidden', 'detached'] },
  ]},
  { type: 'waitMs', kind: 'action', label: 'Wait (ms)', fields: [
    { name: 'ms', label: 'Milliseconds', kind: 'number', required: true, placeholder: '500' },
  ]},
  { type: 'switchFrame', kind: 'action', label: 'Switch into iframe', fields: [
    { name: 'selector', label: 'iframe selector', kind: 'text', required: true, placeholder: 'iframe#checkout' },
  ]},
  { type: 'switchToMainFrame', kind: 'action', label: 'Switch back to main frame', fields: [] },
  { type: 'upload', kind: 'action', label: 'Upload file(s)', fields: [
    { name: 'selector', label: 'File input selector', kind: 'text', required: true, placeholder: 'input[type=file]' },
    { name: 'files', label: 'Absolute file path(s), comma-separated', kind: 'text', required: true, placeholder: 'C:\\path\\to\\file.png' },
  ]},
  { type: 'download', kind: 'action', label: 'Trigger download and confirm', fields: [
    { name: 'selector', label: 'Selector that starts the download (e.g. link)', kind: 'text', required: true },
    { name: 'savePath', label: 'Optional absolute save path', kind: 'text', required: false },
  ]},
  { type: 'switchToPopup', kind: 'action', label: 'Switch to popup / new tab', fields: [
    { name: 'selector', label: 'Selector to click that opens the popup', kind: 'text', required: true },
  ]},
  { type: 'closeTab', kind: 'action', label: 'Close current tab (return to opener)', fields: [] },

  { type: 'assertVisible', kind: 'assertion', label: 'Assert visible', fields: [
    { name: 'selector', label: 'Selector', kind: 'text', required: true },
  ]},
  { type: 'assertNotVisible', kind: 'assertion', label: 'Assert not visible', fields: [
    { name: 'selector', label: 'Selector', kind: 'text', required: true },
  ]},
  { type: 'assertText', kind: 'assertion', label: 'Assert text contains', fields: [
    { name: 'selector', label: 'Selector', kind: 'text', required: true },
    { name: 'expected', label: 'Expected text (contains)', kind: 'text', required: true },
  ]},
  { type: 'assertUrl', kind: 'assertion', label: 'Assert URL', fields: [
    { name: 'expected', label: 'Expected URL', kind: 'text', required: true },
    { name: 'mode', label: 'Mode', kind: 'text', required: true, options: ['equals', 'contains'] },
  ]},
  { type: 'assertCount', kind: 'assertion', label: 'Assert element count', fields: [
    { name: 'selector', label: 'Selector', kind: 'text', required: true },
    { name: 'count', label: 'Expected count', kind: 'number', required: true },
  ]},
  { type: 'assertAttribute', kind: 'assertion', label: 'Assert attribute', fields: [
    { name: 'selector', label: 'Selector', kind: 'text', required: true },
    { name: 'attribute', label: 'Attribute name', kind: 'text', required: true, placeholder: 'href' },
    { name: 'expected', label: 'Expected value', kind: 'text', required: true },
  ]},
];

export function specFor(type: StepType): StepTypeSpec | undefined {
  return STEP_TYPES.find(s => s.type === type);
}
