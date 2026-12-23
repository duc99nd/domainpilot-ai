import { describe, expect, it } from 'vitest';
import { assertLiveScene, recordedReply, type RecordedReply } from './live-take.js';

const typed = JSON.stringify({ text: 'Hello' });
const reply = (meta: object, body = typed): RecordedReply =>
  recordedReply(
    body,
    [
      'data: {"type":"text-delta","delta":"Hi"}',
      `data: ${JSON.stringify({ type: 'message-metadata', messageMetadata: meta })}`,
      'data: [DONE]',
    ].join('\n\n'),
  );
const execution = { planner: 'llm', fallback: null };
const live = { mock: false, model: 'some-model', execution };

describe('live label of a recording', () => {
  it('needs the named model in every typed message; buttons do not count', () => {
    const button = reply({ mock: true }, JSON.stringify({ action: { type: 'compare' } }));
    expect(() => assertLiveScene('a', 'some-model', [reply(live), button])).not.toThrow();
  });

  it.each([
    ['no message at all', []],
    ['only buttons', [reply({ mock: true }, JSON.stringify({ action: {} }))]],
    ['an answer of the rules', [reply(live), reply({ ...live, mock: true })]],
    ['a safety rule', [reply({ ...live, execution: { ...execution, planner: 'guard' } })]],
    [
      'a fallback',
      [reply({ ...live, execution: { planner: 'rules', fallback: 'planner_error' } })],
    ],
    [
      'a refused plan',
      [reply({ ...live, execution: { ...execution, fallback: 'ungrounded_plan' } })],
    ],
    ['another model', [reply({ ...live, model: 'other' })]],
    ['a reply that broke off', [recordedReply(typed, 'data: {"type":"text-delta"}')]],
  ])('is refused for %s', (_, replies) => {
    expect(() => assertLiveScene('a', 'some-model', replies)).toThrow('not a live recording');
  });
});
