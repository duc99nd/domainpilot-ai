import { randomUUID } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Logger,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { createUIMessageStream, pipeUIMessageStreamToResponse } from 'ai';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AgentEvent, ChatService } from '@careguide/ai';
import { isDomainError } from '@careguide/domain';
import { ChatRequestSchema, DomainIdSchema, type DomainId } from '@careguide/shared';
import { UserId } from '../common/session.js';
import { AGENT, CONFIG } from '../common/tokens.js';
import { ZodPipe, jsonSchema } from '../common/zod.js';
import { loadConfig, type AppConfig } from '../config.js';

const ChatBodySchema = ChatRequestSchema.and(z.object({ simulateOutage: z.boolean().optional() }));
type ChatBody = z.infer<typeof ChatBodySchema>;

/** Requests without a domain come from clients older than the store example. */
const DomainQuerySchema = z.object({ domain: DomainIdSchema.default('healthcare') });

const chatLimit = loadConfig().CHAT_RATE_LIMIT_PER_MINUTE;

@ApiTags('chat')
@Controller()
export class ChatController {
  private readonly logger = new Logger('Chat');

  constructor(
    @Inject(AGENT) private readonly chat: ChatService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('assistant/info')
  @ApiOperation({ summary: 'Which LLM provider and retrieval mode are active (no secrets)' })
  info() {
    return {
      ...this.chat.providerInfo,
      retrievalMode: this.config.RETRIEVAL_MODE,
      embeddingProvider: this.config.EMBEDDING_PROVIDER,
      failureSimulation: this.config.ALLOW_FAILURE_SIMULATION,
    };
  }

  /**
   * Streams one assistant turn using the AI SDK UI message stream protocol
   * (server-sent events): text deltas, typed data parts for cards and
   * citations, transient status parts and message metadata.
   */
  @Post('chat')
  @Throttle({ default: { limit: chatLimit, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Send a message or UI action; streams the reply (AI SDK UI message stream)',
  })
  @ApiBody({ schema: jsonSchema(ChatRequestSchema) })
  async send(
    @UserId() userId: string,
    @Body(new ZodPipe(ChatBodySchema)) body: ChatBody,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const abort = new AbortController();
    // "Stop generation" in the browser closes the connection.
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });
    const simulateOutage = this.config.ALLOW_FAILURE_SIMULATION && body.simulateOutage === true;

    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        const textId = randomUUID();
        let textOpen = false;
        const emit = (event: AgentEvent) => {
          switch (event.type) {
            case 'status':
              writer.write({ type: 'data-status', data: { step: event.step }, transient: true });
              break;
            case 'card':
              writer.write({
                type: `data-${event.card.type}`,
                id: randomUUID(),
                data: event.card.data,
              });
              break;
            case 'citations':
              writer.write({ type: 'data-citations', id: randomUUID(), data: event.citations });
              break;
            case 'notice':
              writer.write({
                type: 'data-notice',
                id: randomUUID(),
                data: { kind: event.kind, message: event.message },
              });
              break;
            case 'text':
              if (!textOpen) {
                writer.write({ type: 'text-start', id: textId });
                textOpen = true;
              }
              writer.write({ type: 'text-delta', id: textId, delta: event.delta });
              break;
          }
        };
        try {
          const { messageId, meta } = await this.chat.runTurn(userId, body, emit, {
            signal: abort.signal,
            simulateOutage,
          });
          if (textOpen) writer.write({ type: 'text-end', id: textId });
          writer.write({ type: 'message-metadata', messageMetadata: { ...meta, messageId } });
        } catch (error) {
          if (textOpen) writer.write({ type: 'text-end', id: textId });
          throw error;
        }
      },
      onError: (error) => {
        if (abort.signal.aborted) return 'aborted';
        if (isDomainError(error)) return error.code;
        // Log error type only; never the conversation content.
        this.logger.error(
          error instanceof Error
            ? `${error.name}: ${error.message.slice(0, 200)}`
            : 'Unknown chat error',
        );
        return 'INTERNAL_ERROR';
      },
    });
    pipeUIMessageStreamToResponse({ response: res, stream });
  }

  @Get('conversations')
  @ApiOperation({ summary: "The caller's conversations in one domain" })
  list(
    @UserId() userId: string,
    @Query(new ZodPipe(DomainQuerySchema)) { domain }: { domain: DomainId },
  ) {
    return this.chat.listConversations(userId, domain);
  }

  @Get('conversations/:id')
  @ApiOperation({ summary: 'One conversation with its messages' })
  get(@UserId() userId: string, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.chat.getConversation(userId, id);
  }

  @Delete('conversations/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a conversation' })
  async remove(@UserId() userId: string, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.chat.deleteConversation(userId, id);
  }
}
