import { BadRequestException, Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUrl, Matches, Max, MaxLength, Min,
  ValidateNested,
} from 'class-validator';
import { AiService } from '../ai/ai.service';
import { GenerateResult, GenerateService } from './generate.service';

const PROVIDERS = ['bedrock', 'gemini', 'nvidia', 'opencode', 'openrouter'] as const;
// Printable ASCII with no spaces: rejects line breaks and other header-injection characters.
const KEY_RE = /^[\x21-\x7e]{8,512}$/;
const KEY_MSG = 'API key must be 8-512 printable characters with no spaces';

class AiTierDto {
  @IsIn([...PROVIDERS]) provider!: typeof PROVIDERS[number];
  @IsString() @IsNotEmpty() @MaxLength(200) model!: string;
}

class ApiKeysDto {
  @IsOptional() @Matches(KEY_RE, { message: KEY_MSG }) gemini?: string;
  @IsOptional() @Matches(KEY_RE, { message: KEY_MSG }) nvidia?: string;
  @IsOptional() @Matches(KEY_RE, { message: KEY_MSG }) opencode?: string;
  @IsOptional() @Matches(KEY_RE, { message: KEY_MSG }) openrouter?: string;
}

class ModelsDto {
  @IsIn([...PROVIDERS]) provider!: typeof PROVIDERS[number];
  @IsOptional() @Matches(KEY_RE, { message: KEY_MSG }) apiKey?: string;
}

class GenerateDto {
  @IsUrl({ require_tld: false, require_protocol: true }, {
    message: 'url must be a full URL, e.g. https://example.com',
  })
  url!: string;

  @IsOptional() @IsInt() @Min(1000) @Max(120_000)
  timeoutMs?: number;

  /** How many same-origin pages to crawl (1–15). */
  @IsOptional() @IsInt() @Min(1) @Max(15)
  maxPages?: number;

  /** Also generate tests that really submit forms (may have side effects on the target). */
  @IsOptional() @IsBoolean()
  includeSubmit?: boolean;

  /** Run each generated test once and drop the ones that fail. */
  @IsOptional() @IsBoolean()
  verify?: boolean;

  /** Add AI-written tests after the deterministic pass. */
  @IsOptional() @IsBoolean()
  ai?: boolean;

  /** Return only AI-written tests (no rule-based ones). */
  @IsOptional() @IsBoolean()
  aiOnly?: boolean;

  /** Plain-English goal for the AI. */
  @IsOptional() @IsString() @MaxLength(500)
  goal?: string;

  /** Let the AI escalate to EU-wide models when the in-region model fails. */
  @IsOptional() @IsBoolean()
  allowEuFallback?: boolean;

  /** Acknowledges that external providers (Gemini, NVIDIA, OpenCode, OpenRouter) will receive page content. */
  @IsOptional() @IsBoolean()
  allowExternal?: boolean;

  /** Models for the AI cascade (cheapest first). */
  @IsOptional() @IsArray() @ArrayMaxSize(6) @ValidateNested({ each: true }) @Type(() => AiTierDto)
  tiers?: AiTierDto[];

  /** API keys for this request only. Never stored, logged or returned. */
  @IsOptional() @ValidateNested() @Type(() => ApiKeysDto)
  apiKeys?: ApiKeysDto;
}

@Controller('generate')
export class GenerateController {
  constructor(private readonly svc: GenerateService, private readonly ai: AiService) {}

  /** AI availability and settings. `?probe=1` also sends a tiny request to each configured model (costs a few tokens). */
  @Get('ai-status')
  aiStatus(@Query('probe') probe?: string) {
    return this.ai.status(probe === '1');
  }

  /** Lists a provider's models for the UI dropdown. POST so a key never appears in a URL. */
  @Post('ai-models')
  async aiModels(@Body() body: ModelsDto) {
    if (!this.ai.enabled) throw new BadRequestException({ error: 'AI generation is disabled on this backend' });
    return this.ai.listModels(body.provider, body.apiKey);
  }

  @Post()
  async generate(@Body() body: GenerateDto): Promise<GenerateResult> {
    if ((body.ai || body.aiOnly) && !this.ai.enabled) {
      throw new BadRequestException({ error: 'AI generation is disabled on this backend', detail: 'Remove PLAYTEST_AI=0 and restart.' });
    }
    try {
      return await this.svc.generate(body.url, {
        timeoutMs: body.timeoutMs, maxPages: body.maxPages,
        includeSubmit: body.includeSubmit, verify: body.verify,
        ai: body.ai, aiOnly: body.aiOnly, goal: body.goal, allowEuFallback: body.allowEuFallback, allowExternal: body.allowExternal,
        tiers: body.tiers, apiKeys: body.apiKeys,
      });
    } catch (err: any) {
      throw new BadRequestException({
        error: 'Generator failed',
        detail: String(err?.message || err),
      });
    }
  }
}
