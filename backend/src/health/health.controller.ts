import { Controller, Get } from '@nestjs/common';

@Controller()
export class HealthController {
  private readonly startedAt = Date.now();

  @Get('healthz')
  healthz() {
    return {
      status: 'ok',
      uptimeMs: Date.now() - this.startedAt,
      pid: process.pid,
      version: process.env.npm_package_version ?? 'dev',
    };
  }
}
