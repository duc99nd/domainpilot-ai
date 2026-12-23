import { describe, expect, it } from 'vitest';
import { createHealthcareTools } from '../domains/healthcare/tools.js';
import { createStoreTools } from '../domains/store/tools.js';
import { UNKNOWN_TOOL, auditInput, toolLabel } from './audit.js';
import type { ToolResult } from './domain.js';
import { toolCall } from './tool-runtime.js';

const TOOLS = {
  healthcare: createHealthcareTools({} as never, async () => ({}) as never),
  store: createStoreTools({} as never),
};
const SECRET = 'Alex Marker, 0901 234 567';
const ok = { ok: true } as ToolResult;
const failed = { ok: false, errorCode: 'INVALID_TOOL_INPUT' } as ToolResult;

describe('audit log', () => {
  it('keeps choices, numbers and catalog ids, and only the size of other values', () => {
    expect(
      auditInput(
        TOOLS.store,
        toolCall('searchProducts', { name: SECRET, category: 'headphones', maxPriceVnd: 5 }),
        ok,
      ),
    ).toEqual({
      name: `[redacted:${SECRET.length} chars]`,
      category: 'headphones',
      maxPriceVnd: 5,
    });
    expect(
      auditInput(
        TOOLS.healthcare,
        toolCall('searchProviders', {
          nameQuery: SECRET,
          district: SECRET,
          specialty: 'dentistry',
        }),
        ok,
      ),
    ).toEqual({
      nameQuery: `[redacted:${SECRET.length} chars]`,
      district: `[redacted:${SECRET.length} chars]`,
      specialty: 'dentistry',
    });
    expect(
      auditInput(TOOLS.store, toolCall('compareProducts', { productIds: ['drift', 'loop'] }), ok),
    ).toEqual({ productIds: ['drift', 'loop'] });
  });

  it.each([
    ['another field', 'searchProducts', { category: 'headphones', note: SECRET }],
    ['a field whose name is the text', 'searchProducts', { [SECRET]: true }],
    ['a nested value', 'searchProducts', { category: { any: [SECRET] } }],
    ['a value of another type', 'searchProducts', { maxPriceVnd: SECRET }],
    ['arguments that are no object', 'searchProducts', SECRET],
    ['a tool that does not exist', SECRET, { query: SECRET }],
  ])('keeps nothing of %s', (_, name, args) => {
    for (const result of [ok, failed])
      expect(auditInput(TOOLS.store, toolCall(name, args), result)).toEqual({});
  });

  it('gives an unknown tool a fixed name', () => {
    expect(toolLabel(TOOLS.store, 'searchProducts')).toBe('searchProducts');
    for (const name of [SECRET, 'constructor', '__proto__', ''])
      expect(toolLabel(TOOLS.store, name)).toBe(UNKNOWN_TOOL);
  });

  it('never marks free text or a reference of a booking or an order as loggable', () => {
    const free = ['query', 'question', 'name', 'nameQuery', 'reference', 'referenceCode', 'slotId'];
    for (const tools of Object.values(TOOLS))
      for (const definition of Object.values(tools))
        for (const field of definition.logged ?? []) expect(free).not.toContain(field);
  });
});
