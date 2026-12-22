import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { createPrismaClient, type Database } from '@careguide/database';
import {
  BookingService,
  DemoUserService,
  DirectoryService,
  OrderService,
  ProductService,
  ProviderSearchService,
} from '@careguide/domain';
import { AccessController } from './access/access.controller.js';
import { AiAccess } from './access/access.service.js';
import { RateLimiter } from './access/rate-limiter.js';
import { OriginMiddleware } from './common/origin.js';
import { SessionMiddleware } from './common/session.js';
import { ClientThrottlerGuard, RouteLimitMiddleware } from './common/throttle.js';
import {
  ACCESS,
  BOOKING,
  CONFIG,
  DATABASE,
  DIRECTORY,
  ORDERS,
  PRODUCTS,
  RATE_LIMITER,
  SEARCH,
  USERS,
} from './common/tokens.js';
import { loadConfig, type AppConfig } from './config.js';
import { AppointmentsController } from './modules/appointments.controller.js';
import { ConversationLog } from './modules/conversation-log.js';
import { DirectoryController } from './modules/directory.controller.js';
import { HealthController } from './modules/health.controller.js';
import { aiProviders } from './modules/ai.providers.js';
import { ChatController } from './modules/chat.controller.js';
import { KnowledgeController } from './modules/knowledge.controller.js';
import { UpkeepMiddleware } from './modules/upkeep.js';
import { StoreController } from './modules/store.controller.js';
import { EvaluationsController } from './modules/evaluations.controller.js';

const config = loadConfig();

@Module({
  imports: [
    // A coarse limit per process. The limits that matter are in the database; see throttle.ts.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 300 }]),
  ],
  controllers: [
    HealthController,
    DirectoryController,
    AppointmentsController,
    StoreController,
    ChatController,
    AccessController,
    KnowledgeController,
    EvaluationsController,
  ],
  providers: [
    { provide: CONFIG, useValue: config },
    {
      provide: DATABASE,
      useFactory: (cfg: AppConfig) =>
        createPrismaClient(cfg.DATABASE_URL, {
          max: cfg.DATABASE_POOL_MAX,
          connectionTimeoutMillis: 10_000,
          queryTimeoutMillis: 60_000,
        }),
      inject: [CONFIG],
    },
    {
      provide: SEARCH,
      useFactory: (db: Database) => new ProviderSearchService(db),
      inject: [DATABASE],
    },
    {
      provide: DIRECTORY,
      useFactory: (db: Database) => new DirectoryService(db),
      inject: [DATABASE],
    },
    { provide: BOOKING, useFactory: (db: Database) => new BookingService(db), inject: [DATABASE] },
    {
      provide: PRODUCTS,
      useFactory: (db: Database) => new ProductService(db),
      inject: [DATABASE],
    },
    { provide: ORDERS, useFactory: (db: Database) => new OrderService(db), inject: [DATABASE] },
    { provide: USERS, useFactory: (db: Database) => new DemoUserService(db), inject: [DATABASE] },
    ...aiProviders,
    {
      provide: RATE_LIMITER,
      useFactory: (db: Database) => new RateLimiter(db),
      inject: [DATABASE],
    },
    {
      provide: ACCESS,
      useFactory: (cfg: AppConfig, db: Database) => AiAccess.create(cfg, db),
      inject: [CONFIG, DATABASE],
    },
    ConversationLog,
    OriginMiddleware,
    SessionMiddleware,
    RouteLimitMiddleware,
    UpkeepMiddleware,
    { provide: APP_GUARD, useClass: ClientThrottlerGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(OriginMiddleware, SessionMiddleware, RouteLimitMiddleware, UpkeepMiddleware)
      .exclude('health', 'ready')
      .forRoutes('*path');
  }
}
