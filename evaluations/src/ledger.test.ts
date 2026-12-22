import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RequestLedger } from './ledger.js';
import type { ApiRequest } from './quota.js';
import { describeUsage, summarizeUsage } from './usage-report.js';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'careguide-ledger-'));
  file = join(dir, 'ledger.jsonl');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const result = (fields: Partial<ApiRequest> = {}): ApiRequest => ({
  purpose: 'plan',
  outcome: 'ok',
  latencyMs: 1,
  ttftMs: null,
  toolCalls: [],
  inputTokens: 100,
  cachedInputTokens: 0,
  outputTokens: 10,
  reasoningTokens: 0,
  finishReason: 'completed',
  requestedModel: 'm',
  returnedModel: 'm',
  reportedCost: null,
  rawUsage: null,
  ...fields,
});
const send = (ledger: RequestLedger, id: string, run: string, done?: Partial<ApiRequest>) => {
  ledger.start({ id, run, caseId: `case-${id}`, purpose: 'plan' });
  if (done) ledger.finish(id, result(done));
};

describe('RequestLedger', () => {
  it('has one writer at a time, and any number of readers', () => {
    const first = RequestLedger.open(file);
    send(first, 'a', 'r1', {});
    expect(() => RequestLedger.open(file)).toThrow('another paid evaluation');
    const reader = RequestLedger.read(file);
    expect(reader.sent).toBe(1);
    expect(() => send(reader, 'b', 'r2')).toThrow('not open for writing');

    first.close();
    const second = RequestLedger.open(file);
    expect(second.sent).toBe(1);
    expect(() => send(first, 'c', 'r1')).toThrow('not open for writing');
    second.close();
  });

  it('locks each gateway separately', () => {
    const ledgers = ['a', 'b'].map((host) => RequestLedger.open(join(dir, `${host}.jsonl`)));
    for (const ledger of ledgers) ledger.close();
  });

  it('refuses to run when the lock file cannot be used', () => {
    writeFileSync(
      `${file}.lock`,
      'this is not a lock file, but something else entirely'.repeat(20),
    );
    expect(() => RequestLedger.open(file)).toThrow('not a database');
  });

  it('keeps a request without a result, and counts an entry that a crash cut off', () => {
    const first = RequestLedger.open(file);
    send(first, 'a', 'r1');
    first.close();
    appendFileSync(file, '{"event":"sent","id":"b"');

    const second = RequestLedger.open(file);
    expect(second.sent).toBe(2);
    send(second, 'c', 'r2', {});
    second.close();
    const reopened = RequestLedger.read(file);
    expect(reopened.sent).toBe(3);
    expect(reopened.unreadable).toBe(1);
    expect(reopened.requests.map((r) => [r.id, r.result?.outcome])).toEqual([
      ['a', undefined],
      ['c', 'ok'],
    ]);
  });

  it('does not change the file when it is only read', () => {
    writeFileSync(file, '{"event":');
    RequestLedger.read(file);
    expect(readFileSync(file, 'utf8')).toBe('{"event":');
  });
});

describe('usage report', () => {
  const fill = (entries: Array<[string, string, Partial<ApiRequest>?]>) => {
    const ledger = RequestLedger.open(file);
    for (const entry of entries) send(ledger, ...entry);
    ledger.close();
    return ledger;
  };

  it('marks a sum as incomplete unless every request reported the value', () => {
    const { requests } = fill([
      ['a', 'r1', { reportedCost: 0.5 }],
      ['b', 'r1', {}],
      ['c', 'r1'],
    ]);
    expect(summarizeUsage(requests).total).toMatchObject({
      requests: 3,
      unfinished: 1,
      inputTokens: { known: 200, complete: false },
      reportedCost: { known: 0.5, complete: false },
    });
    expect(summarizeUsage(requests.slice(0, 1)).total.reportedCost).toEqual({
      known: 0.5,
      complete: true,
    });
    const report = describeUsage({ requests, unreadable: 0 }, 'r1').join('\n');
    expect(report).toContain('reported cost at least 0.5');
    expect(report).not.toMatch(/reported cost 0\.5\n.*total/);
  });

  it('separates this invocation from earlier ones and lists requests without a result', () => {
    const ledger = fill([
      ['a', 'old', { inputTokens: 1000 }],
      ['b', 'old'],
      ['c', 'new', { inputTokens: 7 }],
    ]);
    const lines = describeUsage(ledger, 'new');
    const at = (text: string) => lines.findIndex((line) => line.startsWith(text));
    expect(lines[at('Gateway usage of this invocation')]).toContain(': 1 requests');
    expect(lines[at('Gateway usage of earlier') - 1]).toContain('input 7 ');
    expect(lines[at('Gateway usage of earlier')]).toContain(': 2 requests');
    expect(lines[at('Gateway usage of earlier') + 1]).toContain('input at least 1000 ');
    expect(lines[at('Requests that count')]).toContain(': 3');
    expect(lines.join('\n')).toContain('1 requests were sent but have no recorded result');
    expect(lines.join('\n')).toContain('case-b plan');
  });
});
