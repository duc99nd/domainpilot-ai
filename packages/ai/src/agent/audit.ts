import { z } from 'zod';
import type { ToolCatalog, ToolCall, ToolResult } from './domain.js';
import { findTool } from './tool-runtime.js';

/** Stands in for a tool name that a model made up: it could be anything the user typed. */
export const UNKNOWN_TOOL = 'unknown_tool';

export const toolLabel = (tools: ToolCatalog, name: string) =>
  findTool(tools, name) ? name : UNKNOWN_TOOL;

/** Says that a value was there, not what it was. */
function describe(value: unknown): string {
  if (typeof value === 'string') return `[redacted:${value.length} chars]`;
  return Array.isArray(value) ? `[${value.length} items]` : '[redacted]';
}

/**
 * The input of a tool call as the audit log keeps it. A tool names the arguments that may be
 * stored (`logged`); of the others only the size is kept. Arguments that were not accepted by
 * the schema are left out, names included, because a model can put any text there.
 */
export function auditInput(
  tools: ToolCatalog,
  call: ToolCall,
  result: ToolResult,
): Record<string, unknown> {
  const definition = findTool(tools, call.name);
  if (!definition || !result.ok) return {};
  const input = definition.input.safeParse(call.args);
  if (!input.success || !(definition.input instanceof z.ZodObject)) return {};
  const values = input.data as Record<string, unknown>;
  const logged = new Set<string>(definition.logged);
  return Object.fromEntries(
    Object.keys(definition.input.shape)
      .filter((key) => values[key] !== undefined)
      .map((key) => [key, logged.has(key) ? values[key] : describe(values[key])]),
  );
}
