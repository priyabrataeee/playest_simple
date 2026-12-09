import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    logger: process.env.LOG_LEVEL === 'debug'
      ? ['error', 'warn', 'log', 'debug', 'verbose']
      : ['error', 'warn', 'log'],
  });
  const logger = new Logger('bootstrap');
  app.enableCors({ origin: 'http://localhost:4200' });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    validationError: { target: false, value: false },
  }));
  // Suites can be big; raise the body limit.
  const express = require('express');
  app.use(express.json({ limit: '10mb' }));

  const port = Number(process.env.PORT || 3000);
  // Bind to loopback only — Playtest drives a real browser at any URL, so
  // the API must never be reachable from the LAN. Override with HOST=0.0.0.0
  // if you know what you're doing.
  const host = process.env.HOST || '127.0.0.1';
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(host);
  if (!loopback && process.env.PLAYTEST_ALLOW_REMOTE !== '1') {
    throw new Error(
      `Refusing to bind to non-loopback HOST "${host}": the API is unauthenticated and can read/write local files. ` +
      `Set PLAYTEST_ALLOW_REMOTE=1 to override.`,
    );
  }
  await app.listen(port, host);
  logger.log(`Playtest backend listening on http://${host}:${port} (health: /api/healthz)`);
}

bootstrap().catch((err) => {
  new Logger('bootstrap').error(`Fatal boot error: ${err?.stack || err}`);
  process.exit(1);
});
