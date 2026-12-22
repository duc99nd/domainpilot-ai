import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { createPrismaClient, type Database } from '@careguide/database';
import {
  BookingService,
  DemoUserService,
  DirectoryService,
  OrderService,
  ProductService,
  ProviderSearchService,
} from '@careguide/domain';
import { SessionMiddleware } from './common/session.js';
import {
  BOOKING,
  CONFIG,
  DATABASE,
  DIRECTORY,
  ORDERS,
  PRODUCTS,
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
import { StoreController } from './modules/store.controller.js';
import { EvaluationsController } from './modules/evaluations.controller.js';

const config = loadConfig();

@Module({
  imports: [
    // In-memory rate limiting is sufficient for a single-instance demo; a
    // multi-instance deployment would back this with Redis.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 300 }]),
  ],
  controllers: [
    HealthController,
    DirectoryController,
    AppointmentsController,
    StoreController,
    ChatController,
    KnowledgeController,
    EvaluationsController,
  ],
  providers: [
    { provide: CONFIG, useValue: config },
    {
      provide: DATABASE,
      useFactory: (cfg: AppConfig) => createPrismaClient(cfg.DATABASE_URL),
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
    ConversationLog,
    SessionMiddleware,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(SessionMiddleware).exclude('health', 'ready').forRoutes('*path');
  }
}
