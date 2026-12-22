/**
 * Loaded with `node --import` before the CLI starts: an OpenAI-compatible gateway
 * (Responses API) in place of `fetch`, so nothing leaves the machine. Every
 * attempted request is appended to FETCH_LOG.
 */
/* global Headers, Request, Response, URL, process, setTimeout */
import { appendFileSync } from 'node:fs';

const ENDPOINT = process.env.FAKE_ENDPOINT ?? 'https://gw.example/v1/responses';
const {
  FETCH_LOG,
  FAKE_ERROR,
  FAKE_ERROR_AFTER,
  FAKE_MODEL,
  FAKE_NO_TOOLS,
  FAKE_DELAY_MS,
  FAKE_EMPTY,
} = process.env;
let sent = 0;

const response = (model, output) => ({
  id: 'resp_1',
  object: 'response',
  created_at: 1,
  model: FAKE_MODEL ?? model,
  status: 'completed',
  error: null,
  incomplete_details: null,
  output,
  usage: {
    input_tokens: 100,
    output_tokens: 20,
    total_tokens: 120,
    input_tokens_details: { cached_tokens: 40 },
    output_tokens_details: { reasoning_tokens: 0 },
  },
});
const message = (text) => ({
  type: 'message',
  id: 'm',
  role: 'assistant',
  status: 'completed',
  content: [{ type: 'output_text', text, annotations: [] }],
});

function toolFor(text) {
  if (/tiếng Anh/.test(text)) return ['searchProviders', { language: 'en' }];
  if (/bác sĩ/i.test(text))
    return ['searchProviders', { specialty: 'dermatology', district: 'cau-giay' }];
  return ['searchKnowledgeBase', { query: text.slice(0, 200) }];
}

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  appendFileSync(FETCH_LOG, `${url.hostname}\n`);
  if (url.href !== ENDPOINT) throw new Error(`Unexpected request to ${url.hostname}`);
  sent += 1;
  if (FAKE_DELAY_MS) await new Promise((resolve) => setTimeout(resolve, Number(FAKE_DELAY_MS)));
  if (FAKE_ERROR && sent > Number(FAKE_ERROR_AFTER ?? 0)) {
    const [status, code] = FAKE_ERROR.split(' ');
    const authorization = new Headers(init.headers).get('authorization');
    return Response.json(
      { error: { code, message: `refused ${authorization}` } },
      { status: Number(status) },
    );
  }
  const body = JSON.parse(init.body);
  if (body.stream) {
    const delta = { type: 'response.output_text.delta', item_id: 'm', output_index: 0 };
    const events = [
      { ...delta, content_index: 0, delta: 'Rehearsal [1].' },
      { type: 'response.completed', response: response(body.model, [message('Rehearsal [1].')]) },
    ];
    return new Response(
      events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  }
  if (FAKE_EMPTY) {
    const empty = response(body.model, []);
    return Response.json({ ...empty, usage: { ...empty.usage, output_tokens: 600 } });
  }
  const { content } = body.input.at(-1);
  const text = typeof content === 'string' ? content : content[0].text;
  const [name, args] = toolFor(text);
  return Response.json(
    response(body.model, [
      FAKE_NO_TOOLS
        ? message('I cannot use tools.')
        : {
            type: 'function_call',
            id: 'f',
            call_id: 'c',
            name,
            arguments: JSON.stringify(args),
            status: 'completed',
          },
    ]),
  );
};
