import { tool, type StructuredToolInterface } from '@langchain/core/tools';
import type { z } from 'zod';
import { isDomainError } from '@careguide/domain';
import {
  ToolError,
  type DomainModule,
  type ToolCall,
  type ToolCatalog,
  type ToolContext,
  type ToolDefinition,
  type ToolResult,
} from './domain.js';

let counter = 0;

export function toolCall(name: string, args: unknown): ToolCall {
  return { id: `call_${Date.now().toString(36)}_${(counter++).toString(36)}`, name, args };
}

/** Own properties only: "constructor" or "toString" must not resolve to a tool. */
export function findTool(catalog: ToolCatalog, name: string): ToolDefinition | undefined {
  return Object.hasOwn(catalog, name) ? catalog[name] : undefined;
}

const issuesOf = (error: z.ZodError) =>
  error.issues
    .map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
    .join('; ')
    .slice(0, 300);

/**
 * Run one tool call against the domain's allowlist: the name, the arguments and the
 * cards it returns are all validated, and expected failures become error codes.
 */
export async function executeTool(
  call: ToolCall,
  { tools, cards: cardSchemas }: Pick<DomainModule, 'tools' | 'cards'>,
  ctx: ToolContext,
): Promise<ToolResult> {
  const started = performance.now();
  const result = { callId: call.id, name: call.name };
  const elapsed = () => Math.round(performance.now() - started);
  const fail = (errorCode: string, message: string): ToolResult => ({
    ...result,
    ok: false,
    errorCode,
    message,
    durationMs: elapsed(),
  });

  const definition = findTool(tools, call.name);
  if (!definition) return fail('UNKNOWN_TOOL', `Unknown tool ${call.name.slice(0, 60)}`);
  const input = definition.input.safeParse(call.args);
  if (!input.success) return fail('INVALID_TOOL_INPUT', issuesOf(input.error));
  try {
    const {
      cards = [],
      entityIds = [],
      chunks = [],
      ...output
    } = await definition.execute(input.data, ctx);
    for (const card of cards) {
      const schema = Object.hasOwn(cardSchemas, card.type) ? cardSchemas[card.type] : undefined;
      if (!schema?.safeParse(card.data).success)
        return fail('INVALID_TOOL_OUTPUT', `${call.name} returned an invalid ${card.type} card`);
    }
    return { ...result, ok: true, ...output, cards, entityIds, chunks, durationMs: elapsed() };
  } catch (error) {
    if (error instanceof ToolError || isDomainError(error)) return fail(error.code, error.message);
    throw error;
  }
}

/** LangChain tool definitions bound to a chat model. Execution happens in the graph. */
export function modelTools(catalog: ToolCatalog): StructuredToolInterface[] {
  return Object.entries(catalog).map(([name, { description, input }]) =>
    tool(async () => 'executed by the server', {
      name,
      description,
      schema: input as z.ZodObject,
    }),
  );
}
