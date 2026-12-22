import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { loadRootEnv } from '@careguide/database';

// Tests and deployments pass their whole configuration; a developer's .env must not fill gaps.
if (!['test', 'production'].includes(process.env['NODE_ENV'] ?? '')) loadRootEnv();
// These would make the LangChain packages send conversations to a third party.
for (const name of Object.keys(process.env))
  if (/^LANG(SMITH|CHAIN|FUSE)_/.test(name)) delete process.env[name];
// Import after env is loaded: the module reads configuration at import time.
const { AppModule } = await import('./app.module.js');
const { UpkeepMiddleware } = await import('./modules/upkeep.js');
const { ErrorsFilter } = await import('./common/errors.filter.js');
const { loadConfig } = await import('./config.js');

const config = loadConfig();
const app = await NestFactory.create<NestExpressApplication>(AppModule, {
  logger: ['error', 'warn', 'log'],
});
app.setGlobalPrefix('api');
app.disable('x-powered-by');
// The largest valid request is a chat message of 4,000 characters.
app.useBodyParser('json', { limit: '32kb' });
app.use((_req: Request, res: Response, next: NextFunction) => {
  // Everything here depends on the session or changes; nothing belongs in a cache.
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(cookieParser());
app.enableCors({ origin: config.WEB_ORIGIN, credentials: true });
app.useGlobalFilters(new ErrorsFilter());
app.enableShutdownHooks();

// Not on a public site: the description would invite people to call the API directly.
if (!config.PUBLIC_MODE) {
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('DomainPilot AI API')
      .setDescription(
        'Demo API for bilingual healthcare booking and store support assistants. All data is fictional.',
      )
      .setVersion('0.1.0')
      .build(),
  );
  SwaggerModule.setup('api/docs', app, document);
}

await app.listen(config.API_PORT, '127.0.0.1');
void app.get(UpkeepMiddleware).run();
new Logger('Bootstrap').log(
  `API listening on http://127.0.0.1:${config.API_PORT} (LLM: ${config.LLM_PROVIDER}, retrieval: ${config.RETRIEVAL_MODE})`,
);
