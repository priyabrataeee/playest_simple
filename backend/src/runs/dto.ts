import 'reflect-metadata';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber,
  IsObject, IsOptional, IsString, Max, Min, ValidateNested, IsUrl, IsNotEmpty,
} from 'class-validator';
import type { StepType } from '@shared/types';

const ACTION_TYPES: StepType[] = [
  'navigate', 'click', 'fill', 'select', 'check', 'press', 'hover',
  'waitFor', 'waitMs', 'switchFrame', 'switchToMainFrame',
  'upload', 'download', 'switchToPopup', 'closeTab',
];
const ASSERTION_TYPES: StepType[] = [
  'assertVisible', 'assertNotVisible', 'assertText', 'assertUrl',
  'assertCount', 'assertAttribute',
];
const ALL_STEP_TYPES: StepType[] = [...ACTION_TYPES, ...ASSERTION_TYPES];

export class TestStepDto {
  @IsString() @IsNotEmpty()
  id!: string;

  @IsIn(['action', 'assertion'])
  kind!: 'action' | 'assertion';

  @IsIn(ALL_STEP_TYPES, {
    message: (args) => `type must be one of: ${ALL_STEP_TYPES.join(', ')} (got "${args.value}")`,
  })
  type!: StepType;

  @IsObject()
  params!: Record<string, any>;
}

export class TestCaseDto {
  @IsString() @IsNotEmpty()
  id!: string;

  @IsString() @IsNotEmpty()
  name!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TestStepDto)
  steps!: TestStepDto[];

  @IsOptional() @IsInt() @Min(0) @Max(5)
  retries?: number;
}

class ViewportDto {
  @IsInt() @Min(1) @Max(4096) width!: number;
  @IsInt() @Min(1) @Max(4096) height!: number;
}
class GeoDto {
  @IsNumber() latitude!: number;
  @IsNumber() longitude!: number;
  @IsOptional() @IsNumber() accuracy?: number;
}
class ContextOptionsDto {
  @IsOptional() @ValidateNested() @Type(() => ViewportDto) viewport?: ViewportDto;
  @IsOptional() @IsString() userAgent?: string;
  @IsOptional() @IsString() locale?: string;
  @IsOptional() @IsString() timezoneId?: string;
  @IsOptional() @ValidateNested() @Type(() => GeoDto) geolocation?: GeoDto;
  @IsOptional() @IsArray() @IsString({ each: true }) permissions?: string[];
  @IsOptional() @IsObject() extraHTTPHeaders?: Record<string, string>;
  @IsOptional() @IsBoolean() isMobile?: boolean;
  @IsOptional() @IsBoolean() hasTouch?: boolean;
  @IsOptional() @IsNumber() deviceScaleFactor?: number;
}

/** A restricted subset of TestSuiteDto — only the fields that make sense to
 *  flip on a single run. Never overrides the tests or setup step content. */
export class SuiteOverridesDto {
  @IsOptional() @IsIn(['chromium', 'firefox', 'webkit']) browser?: 'chromium' | 'firefox' | 'webkit';
  @IsOptional() @IsBoolean() headless?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(5000) slowMo?: number;
  @IsOptional() @IsInt() @Min(0) @Max(5) retries?: number;
  @IsOptional() @IsInt() @Min(1) @Max(8) concurrency?: number;
  @IsOptional() @IsIn(['off', 'on', 'on-failure']) trace?: 'off' | 'on' | 'on-failure';
  @IsOptional() @IsIn(['off', 'on', 'on-failure']) video?: 'off' | 'on' | 'on-failure';
  @IsOptional() @IsInt() @Min(500) @Max(120_000) timeoutMs?: number;
}

export class TestSuiteDto {
  @IsOptional() @IsInt() schemaVersion?: number;

  @IsString() @IsNotEmpty()
  name!: string;

  @IsUrl({ require_tld: false, require_protocol: true }, {
    message: 'baseUrl must be a full URL, e.g. https://example.com',
  })
  baseUrl!: string;

  @IsArray() @ValidateNested({ each: true }) @Type(() => TestStepDto)
  setupSteps!: TestStepDto[];

  @IsArray() @ArrayMinSize(1, { message: 'Suite must contain at least one test case' })
  @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => TestCaseDto)
  tests!: TestCaseDto[];

  @IsOptional() @IsIn(['each', 'once']) setupMode?: 'each' | 'once';
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => TestStepDto) beforeAllSteps?: TestStepDto[];
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => TestStepDto) afterAllSteps?: TestStepDto[];
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => TestStepDto) beforeEachSteps?: TestStepDto[];
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => TestStepDto) afterEachSteps?: TestStepDto[];

  @IsOptional() @IsInt() @Min(0) @Max(5) retries?: number;
  @IsOptional() @IsInt() @Min(1) @Max(8)  concurrency?: number;
  @IsOptional() @IsIn(['chromium', 'firefox', 'webkit']) browser?: 'chromium' | 'firefox' | 'webkit';
  @IsOptional() @IsBoolean() headless?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(5000) slowMo?: number;
  @IsOptional() @IsIn(['off', 'on', 'on-failure']) trace?: 'off' | 'on' | 'on-failure';
  @IsOptional() @IsIn(['off', 'on', 'on-failure']) video?: 'off' | 'on' | 'on-failure';
  @IsOptional() @ValidateNested() @Type(() => ContextOptionsDto) contextOptions?: ContextOptionsDto;

  @IsOptional() @IsObject() envVars?: Record<string, string>;

  @IsOptional() @IsInt() @Min(500) @Max(120_000) timeoutMs?: number;

  /**
   * Ephemeral overrides applied to this run only. Shallow-merges over the
   * suite fields above. Nothing about the client-held suite state changes.
   */
  @IsOptional() @ValidateNested() @Type(() => SuiteOverridesDto) overrides?: SuiteOverridesDto;
}

// ── Per-step-type param validation ────────────────────────────────────────────
interface ParamRule {
  required: string[];
  numeric?: string[];
  enums?: Record<string, string[]>;
}

const PARAM_RULES: Record<StepType, ParamRule> = {
  navigate:          { required: ['url'] },
  click:             { required: ['selector'] },
  fill:              { required: ['selector', 'value'] },
  select:            { required: ['selector', 'value'] },
  check:             { required: ['selector'] },
  press:             { required: ['key'] },
  hover:             { required: ['selector'] },
  waitFor:           { required: ['selector'], enums: { state: ['attached', 'visible', 'hidden', 'detached'] } },
  waitMs:            { required: ['ms'], numeric: ['ms'] },
  switchFrame:       { required: ['selector'] },
  switchToMainFrame: { required: [] },
  upload:            { required: ['selector', 'files'] },
  download:          { required: ['selector'] },
  switchToPopup:     { required: ['selector'] },
  closeTab:          { required: [] },

  assertVisible:     { required: ['selector'] },
  assertNotVisible:  { required: ['selector'] },
  assertText:        { required: ['selector', 'expected'] },
  assertUrl:         { required: ['expected', 'mode'], enums: { mode: ['equals', 'contains'] } },
  assertCount:       { required: ['selector', 'count'], numeric: ['count'] },
  assertAttribute:   { required: ['selector', 'attribute', 'expected'] },
};

export interface ParamValidationIssue { path: string; message: string; }

function validateParamsForStep(
  step: { id: string; type: StepType; params: Record<string, any> },
  path: string,
): ParamValidationIssue[] {
  const issues: ParamValidationIssue[] = [];
  const rule = PARAM_RULES[step.type];
  if (!rule) { issues.push({ path: `${path}.type`, message: `Unknown step type "${step.type}"` }); return issues; }
  for (const key of rule.required) {
    const v = step.params?.[key];
    if (v === undefined || v === null || v === '') {
      issues.push({ path: `${path}.params.${key}`, message: `Step type "${step.type}" requires params.${key}` });
    }
  }
  for (const key of rule.numeric ?? []) {
    if (step.params?.[key] == null) continue;
    const n = Number(step.params[key]);
    if (!Number.isFinite(n)) issues.push({ path: `${path}.params.${key}`, message: `params.${key} must be a number for step type "${step.type}"` });
  }
  for (const [key, allowed] of Object.entries(rule.enums ?? {})) {
    const v = step.params?.[key];
    if (v == null || v === '') continue; // optional enum left blank in the UI
    if (!allowed.includes(String(v))) {
      issues.push({ path: `${path}.params.${key}`, message: `params.${key} must be one of [${allowed.join(', ')}] (got "${v}")` });
    }
  }
  return issues;
}

export function validateSuiteParams(suite: TestSuiteDto): ParamValidationIssue[] {
  const issues: ParamValidationIssue[] = [];
  suite.setupSteps.forEach((s, i) => issues.push(...validateParamsForStep(s as any, `setupSteps[${i}]`)));
  (suite.beforeAllSteps ?? []).forEach((s, i) => issues.push(...validateParamsForStep(s as any, `beforeAllSteps[${i}]`)));
  (suite.afterAllSteps ?? []).forEach((s, i) => issues.push(...validateParamsForStep(s as any, `afterAllSteps[${i}]`)));
  (suite.beforeEachSteps ?? []).forEach((s, i) => issues.push(...validateParamsForStep(s as any, `beforeEachSteps[${i}]`)));
  (suite.afterEachSteps ?? []).forEach((s, i) => issues.push(...validateParamsForStep(s as any, `afterEachSteps[${i}]`)));
  suite.tests.forEach((t, ti) => {
    t.steps.forEach((s, si) => issues.push(...validateParamsForStep(s as any, `tests[${ti}].steps[${si}]`)));
  });
  return issues;
}
