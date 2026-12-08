import { Module } from '@nestjs/common';
import { RunsModule } from './runs/runs.module';
import { GenerateModule } from './generate/generate.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [RunsModule, GenerateModule],
  controllers: [HealthController],
})
export class AppModule {}
