import { BadRequestException, Body, Controller, Post } from '@nestjs/common';
import { IsInt, IsOptional, IsUrl, Max, Min } from 'class-validator';
import { GenerateService } from './generate.service';
import type { TestSuite } from '@shared/types';

class GenerateDto {
  @IsUrl({ require_tld: false, require_protocol: true }, {
    message: 'url must be a full URL, e.g. https://example.com',
  })
  url!: string;

  @IsOptional() @IsInt() @Min(1000) @Max(120_000)
  timeoutMs?: number;
}

@Controller('generate')
export class GenerateController {
  constructor(private readonly svc: GenerateService) {}

  @Post()
  async generate(@Body() body: GenerateDto): Promise<TestSuite> {
    try {
      return await this.svc.generate(body.url, body.timeoutMs);
    } catch (err: any) {
      throw new BadRequestException({
        error: 'Generator failed to inspect the target URL',
        detail: String(err?.message || err),
      });
    }
  }
}
