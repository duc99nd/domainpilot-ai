import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  type PipeTransform,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { OrderService, ProductService } from '@careguide/domain';
import {
  ConfirmReturnInputSchema,
  OrderReferenceSchema,
  PrepareReturnInputSchema,
  ProductCriteriaSchema,
  type ProductCriteria,
} from '@careguide/shared';
import { UserId } from '../common/session.js';
import { ORDERS, PRODUCTS } from '../common/tokens.js';
import { ZodPipe, jsonSchema } from '../common/zod.js';
import { CancelConfirmationSchema } from './appointments.controller.js';
import { ConversationLog } from './conversation-log.js';

const flag = z.enum(['true', 'false']).transform((value) => value === 'true');

/** The same criteria as the assistant's tool, read from a query string. */
const ProductQuerySchema = z
  .object({
    ...ProductCriteriaSchema.shape,
    wireless: flag.optional(),
    noiseCancelling: flag.optional(),
    inStock: flag.optional(),
    minPriceVnd: z.coerce
      .number()
      .pipe(ProductCriteriaSchema.shape.minPriceVnd.unwrap())
      .optional(),
    maxPriceVnd: z.coerce
      .number()
      .pipe(ProductCriteriaSchema.shape.maxPriceVnd.unwrap())
      .optional(),
  })
  .strict();

const referencePipe = (): PipeTransform => new ZodPipe(OrderReferenceSchema);

/**
 * Store-support endpoints on fictional data. Orders belong to the session of the caller.
 * Preparing a return changes nothing; only POST /store/confirmations, sent by the user's
 * click, creates the simulated request. No payment, refund or shipment exists.
 */
@ApiTags('store')
@Controller('store')
export class StoreController {
  constructor(
    @Inject(PRODUCTS) private readonly products: ProductService,
    @Inject(ORDERS) private readonly orders: OrderService,
    @Inject(ConversationLog) private readonly log: ConversationLog,
  ) {}

  @Get('products')
  @ApiOperation({ summary: 'Search the fictional product catalogue' })
  search(@Query(new ZodPipe(ProductQuerySchema)) criteria: ProductCriteria) {
    return this.products.search(criteria);
  }

  @Get('orders')
  @ApiOperation({ summary: "The caller's fictional orders" })
  list(@UserId() userId: string) {
    return this.orders.list(userId);
  }

  @Get('orders/:reference')
  @ApiOperation({ summary: 'One of the caller’s orders' })
  get(@UserId() userId: string, @Param('reference', referencePipe()) reference: string) {
    return this.orders.get(userId, reference);
  }

  @Post('returns/prepare')
  @HttpCode(200)
  @ApiOperation({ summary: 'Check a return and prepare it (nothing changes)' })
  @ApiBody({ schema: jsonSchema(PrepareReturnInputSchema) })
  prepareReturn(
    @UserId() userId: string,
    @Body(new ZodPipe(PrepareReturnInputSchema)) body: z.infer<typeof PrepareReturnInputSchema>,
  ) {
    return this.orders.prepareReturn(userId, body.reference, body.productId, body.conversationId);
  }

  @Post('confirmations')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm a prepared return. Idempotent per token.' })
  @ApiBody({ schema: jsonSchema(ConfirmReturnInputSchema) })
  async confirm(
    @UserId() userId: string,
    @Body(new ZodPipe(ConfirmReturnInputSchema)) body: z.infer<typeof ConfirmReturnInputSchema>,
  ) {
    const result = await this.orders.confirmReturn(userId, body.token, body.unopened);
    if (!result.replayed)
      await this.log.recordConfirmation(userId, body.token, {
        type: 'data-return_result',
        data: result,
      });
    return result;
  }

  @Post('confirmations/cancel')
  @HttpCode(204)
  @ApiOperation({ summary: 'Dismiss a prepared return so that it can no longer be confirmed' })
  @ApiBody({ schema: jsonSchema(CancelConfirmationSchema) })
  async cancel(
    @UserId() userId: string,
    @Body(new ZodPipe(CancelConfirmationSchema)) body: z.infer<typeof CancelConfirmationSchema>,
  ) {
    await this.orders.cancelConfirmation(userId, body.token);
  }
}
