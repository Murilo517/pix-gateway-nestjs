import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { APP_CONFIG, AppConfig } from './config/app-config';

async function main(): Promise<void> {
  // rawBody: the webhook signature is computed over the exact bytes received.
  const app = configureApp(await NestFactory.create(AppModule, { rawBody: true }));
  const config = app.get<AppConfig>(APP_CONFIG);
  await app.listen(config.PORT);
  Logger.log(`PIX gateway listening on :${config.PORT} (docs at /docs)`, 'Bootstrap');
}

void main();
