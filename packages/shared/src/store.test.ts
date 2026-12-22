import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OrderReferenceSchema, STORE_POLICY, availabilityOf, returnDeadline } from './store.js';

const doc = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../data/knowledge-base/store/${name}.md`, import.meta.url)),
    'utf8',
  );

describe('store policy documents state the enforced rules', () => {
  const { returnWindowDays: days, confirmationTtlMinutes: minutes, warrantyMonths } = STORE_POLICY;
  it.each([
    ['returns.en', [`within ${days} days of delivery`, `expires after ${minutes} minutes`]],
    ['returns.vi', [`${days} ngày`, `hết hạn sau ${minutes} phút`]],
    ['shipping.en', ['30,000 VND', '500,000 VND']],
    ['shipping.vi', ['30.000', '500.000']],
    ['warranty.en', [`${warrantyMonths.default}-month`, `${warrantyMonths.cable}-month`]],
    ['warranty.vi', [`${warrantyMonths.default} tháng`, `${warrantyMonths.cable} tháng`]],
  ])('%s', (name, statements) => {
    for (const statement of statements) expect(doc(name)).toContain(statement);
    expect([STORE_POLICY.shippingFeeVnd, STORE_POLICY.freeShippingFromVnd]).toEqual([
      30_000, 500_000,
    ]);
  });
});

describe('store rules', () => {
  it('counts the return window in local days, as the policy example does', () => {
    expect(returnDeadline(new Date('2026-03-01T02:00:00Z'))).toBe('2026-03-31');
    // 18:00 UTC on 28 February is already 1 March in Vietnam.
    expect(returnDeadline(new Date('2026-02-28T18:00:00Z'))).toBe('2026-03-31');
  });

  it('separates a missing stock record from sold out', () => {
    expect([null, 0, 3, 12].map(availabilityOf)).toEqual([
      'unknown',
      'out_of_stock',
      'low_stock',
      'in_stock',
    ]);
  });

  it('does not accept a healthcare reference as an order', () => {
    expect(OrderReferenceSchema.safeParse('OD-7K3P9QXA').success).toBe(true);
    for (const reference of ['CG-ABC234', 'OD-123', 'od-7k3p9qxa', 'RT-7K3P9QXA'])
      expect(OrderReferenceSchema.safeParse(reference).success).toBe(false);
  });
});
