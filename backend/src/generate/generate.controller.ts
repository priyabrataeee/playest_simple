import { BadRequestException, Body, Controller, Post } from '@nestjs/common';
import { IsBoolean, IsInt, IsOptional, IsUrl, Max, Min } from 'class-validator';
import { GenerateResult, GenerateService } from './generate.service';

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
}

@Controller('generate')
export class GenerateController {
  constructor(private readonly svc: GenerateService) {}

  @Post()
  async generate(@Body() body: GenerateDto): Promise<GenerateResult> {
    try {
      return await this.svc.generate(body.url, {
        timeoutMs: body.timeoutMs, maxPages: body.maxPages,
        includeSubmit: body.includeSubmit, verify: body.verify,
      });
    } catch (err: any) {
      throw new BadRequestException({
        error: 'Generator failed to inspect the target URL',
        detail: String(err?.message || err),
      });
    }
  }
}
