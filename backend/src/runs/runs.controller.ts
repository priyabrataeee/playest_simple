import {
  Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Res, Sse,
  BadRequestException, StreamableFile,
} from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { createReadStream, statSync } from 'fs';
import { extname } from 'path';
import type { MessageEvent } from '@nestjs/common';
import type { TestSuite } from '@shared/types';
import type { Response } from 'express';
import { RunsService } from './runs.service';
import { TestSuiteDto, validateSuiteParams } from './dto';

@Controller('runs')
export class RunsController {
  constructor(private readonly runs: RunsService) {}

  @Post()
  createRun(@Body() body: TestSuiteDto): { runId: string } {
    const issues = validateSuiteParams(body);
    if (issues.length > 0) {
      throw new BadRequestException({ error: 'Suite validation failed', issues });
    }
    const overrides = body.overrides ?? {};
    const suite: TestSuite = {
      schemaVersion: body.schemaVersion,
      name: body.name,
      baseUrl: body.baseUrl,
      setupSteps: body.setupSteps ?? [],
      tests: body.tests,
      setupMode: body.setupMode ?? 'each',
      beforeAllSteps:  body.beforeAllSteps,
      afterAllSteps:   body.afterAllSteps,
      beforeEachSteps: body.beforeEachSteps,
      afterEachSteps:  body.afterEachSteps,
      retries:         overrides.retries     ?? body.retries,
      concurrency:     overrides.concurrency ?? body.concurrency,
      browser:         overrides.browser     ?? body.browser,
      headless:        overrides.headless    ?? body.headless,
      slowMo:          overrides.slowMo      ?? body.slowMo,
      contextOptions:  body.contextOptions,
      trace:           overrides.trace       ?? body.trace,
      video:           overrides.video       ?? body.video,
      envVars:         body.envVars,
    };
    const timeoutMs = overrides.timeoutMs ?? body.timeoutMs;
    const runId = this.runs.startRun(suite, { timeoutMs });
    return { runId };
  }

  @Get()
  listRuns() {
    return this.runs.listRuns();
  }

  @Get(':id')
  getRun(@Param('id') id: string) {
    const detail = this.runs.getRunDetail(id);
    if (!detail) throw new NotFoundException('Run not found');
    return detail;
  }

  @Get(':id/artifacts/:name')
  getArtifact(@Param('id') id: string, @Param('name') name: string, @Res({ passthrough: true }) res: Response): StreamableFile {
    const abs = this.runs.getArtifactAbsolutePath(id, name);
    if (!abs) throw new NotFoundException('Artifact not found');
    try { statSync(abs); } catch { throw new NotFoundException('Artifact file missing on disk'); }
    const ext = extname(abs).toLowerCase();
    const mime = ext === '.zip' ? 'application/zip'
              : ext === '.webm' ? 'video/webm'
              : 'application/octet-stream';
    res.setHeader('Content-Type', mime);
    // Use the registered (unique) name so a browser saving many artifacts
    // doesn't collide on generic names like trace.zip / video.webm.
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    return new StreamableFile(createReadStream(abs));
  }

  @Post(':id/stop')
  @HttpCode(200)
  stopRun(@Param('id') id: string): { stopped: boolean } {
    if (!this.runs.hasRun(id)) throw new NotFoundException('Run not found');
    return { stopped: this.runs.stopRun(id) };
  }

  @Sse(':id/stream')
  stream(@Param('id') id: string): Observable<MessageEvent> {
    const subject = this.runs.getSubject(id);
    if (!subject) throw new NotFoundException('Run not found');
    return subject.pipe(
      map((evt) => ({ type: evt.event, data: evt.data }) as MessageEvent),
    );
  }
}
