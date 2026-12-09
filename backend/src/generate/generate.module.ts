import { Module } from '@nestjs/common';
import { GenerateController } from './generate.controller';
import { GenerateService } from './generate.service';
import { AiService } from '../ai/ai.service';

@Module({
  controllers: [GenerateController],
  providers: [GenerateService, AiService],
})
export class GenerateModule {}
