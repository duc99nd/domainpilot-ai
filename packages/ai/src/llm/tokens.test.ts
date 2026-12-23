import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getEncoding } from 'js-tiktoken';
import { catalog } from '@careguide/database';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { answerUserPrompt } from '../agent/prompts.js';
import { modelTools } from '../agent/tool-runtime.js';
import { answerSystemPrompt, plannerSystemPrompt } from '../domains/healthcare/prompts.js';
import { createHealthcareTools } from '../domains/healthcare/tools.js';
import { answerPrompt, plannerPrompt } from '../domains/store/prompts.js';
import { StoreStateSchema } from '../domains/store/state.js';
import { createStoreTools } from '../domains/store/tools.js';
import { ConversationStateSchema } from '@careguide/shared';
import { catalogRoute } from './catalog.js';
import { createExternalProvider } from './external.js';
import { DEFAULT_CALL_LIMITS, tokenBound } from './metered.js';
import type { ChatTurn } from './provider.js';

/**
 * Compares the bound with two public tokenizers. The current models use others, so this is
 * evidence for the margin and not a proof; see `tokenBound`.
 */
const encodings = [getEncoding('o200k_base'), getEncoding('cl100k_base')];
const tokens = (text: string) =>
  Math.max(...encodings.map((encoding) => encoding.encode(text, 'all').length));

const KB_ROOT = fileURLToPath(new URL('../../../../data/knowledge-base', import.meta.url));
const ROUTE = catalogRoute('openrouter', 'openai/gpt-6-luna')!;
const LIMIT = DEFAULT_CALL_LIMITS.maxInputTokens;

const CLINICS = catalog.CLINICS.map(({ slug, name }) => ({ slug, name }));
const PROVIDER_IDS = catalog.PROVIDERS.slice(0, 6).map((p) => `prov_${p.slug}`);
const PRODUCT_IDS = catalog.PRODUCTS.slice(0, 6).map((p) => p.id);

/** Prompts and tools as a long conversation sees them. */
const DOMAINS = {
  healthcare: {
    planner: plannerSystemPrompt(
      ConversationStateSchema.parse({
        locale: 'vi',
        lastProviderIds: PROVIDER_IDS,
        lastCriteria: { specialty: 'dermatology', maxFeeVnd: 500_000 },
      }),
      new Date('2026-12-23T03:00:00Z'),
      'vi',
      CLINICS,
    ),
    answer: answerSystemPrompt('vi'),
    tools: createHealthcareTools({} as never, async () => ({}) as never),
  },
  store: {
    planner: plannerPrompt(
      StoreStateSchema.parse({
        lastProductIds: PRODUCT_IDS,
        selectedProductIds: PRODUCT_IDS.slice(0, 2),
        lastOrders: [{ reference: 'OD-AAAAAAAA', productIds: PRODUCT_IDS.slice(0, 3) }],
      }),
      'vi',
    ),
    answer: answerPrompt('vi'),
    tools: createStoreTools({} as never),
  },
};

let sent: string[] = [];
async function provider() {
  sent = [];
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    sent.push(String(init.body));
    return new Response(
      JSON.stringify({
        model: ROUTE.model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0 },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  });
  return createExternalProvider({
    route: ROUTE,
    gate: { reserve: async () => 't', release: async () => {}, settle: async () => {} },
    credential: () => 'sk-fake',
    timeoutMs: 1000,
  });
}

/** Repeatable pseudo-random text: the worst case that a visitor could type. */
function noise(alphabet: string[], length: number): string {
  let seed = 7;
  return Array.from({ length }, () => {
    seed = (seed * 48271) % 2147483647;
    return alphabet[seed % alphabet.length];
  }).join('');
}
const range = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => String.fromCodePoint(from + i));

const VIETNAMESE =
  'Cho tôi hỏi phòng khám Mộc Lan có chỗ gửi xe máy không ạ, và mở cửa chủ nhật không? ';
const TYPED = {
  'plain English': 'Is there parking at Moc Lan clinic on Sunday morning, and what is the fee? ',
  Vietnamese: VIETNAMESE,
  'Vietnamese in decomposed form': VIETNAMESE.normalize('NFD'),
  'random letters': noise(range(97, 26), 1000),
  'letters and digits': noise([...range(97, 26), ...range(65, 26), ...range(48, 10)], 1000),
  punctuation: noise([...'!@#$%^&*()_+-=[]{}|;:,.<>/?~`"\\'], 1000),
  emoji: noise(range(0x1f600, 80), 500),
  'rare Chinese characters': noise(range(0x4e00, 20_000), 1000),
  'invisible characters': noise([...'\t\n \u200b\u0300\u0301'], 1000),
};

beforeAll(() => import('@langchain/openai'), 30_000);
afterEach(() => vi.unstubAllGlobals());

describe('token bound', () => {
  it.each(Object.entries(DOMAINS))(
    'covers prompts and tool schemas of %s and leaves room',
    async (_, domain) => {
      const { provider: model } = await provider();
      const question = 'Is it open on Sunday?';
      await model.plan({
        system: domain.planner,
        history: [],
        user: question,
        tools: modelTools(domain.tools),
      });
      const bound = tokenBound(sent[0]!, null);
      expect(bound).toBeGreaterThanOrEqual(tokens(sent[0]!));
      // Otherwise a short question would not fit any more.
      expect(LIMIT - bound).toBeGreaterThan(900);
    },
  );

  it.each(Object.entries(TYPED))(
    'covers %s, as a question and in earlier messages',
    async (_, typed) => {
      for (const domain of Object.values(DOMAINS)) {
        const { provider: model, transport } = await provider();
        const text = typed.repeat(20).slice(0, 1000);
        const history: ChatTurn[] = Array.from({ length: 12 }, (_, i) => ({
          role: i % 2 ? 'assistant' : 'user',
          content: (i % 2 ? 'Parking is free for two hours. '.repeat(20) : text).slice(0, 500),
        }));
        for (const user of [text, text.slice(0, 60)])
          await model
            .plan({ system: domain.planner, history, user, tools: modelTools(domain.tools) })
            .catch(() => expect(transport.isTooLarge()).toBe(true));
        // The short question is always sent, with the messages that fit.
        expect(sent.length).toBeGreaterThan(0);
        for (const body of sent) {
          expect(tokenBound(body, null)).toBeLessThanOrEqual(LIMIT);
          expect(tokens(body)).toBeLessThanOrEqual(tokenBound(body, null));
        }
      }
    },
  );

  it('covers every document of the knowledge base as passages of an answer', () => {
    const files = globSync('**/*.md', { cwd: KB_ROOT });
    expect(files.length).toBeGreaterThan(100);
    // Encoding is slow, so documents are joined; the bound is a sum over its parts anyway.
    for (const language of ['vi', 'en']) {
      const texts = files
        .filter((file) => file.endsWith(`.${language}.md`))
        .map((file) => readFileSync(`${KB_ROOT}/${file}`, 'utf8'));
      for (let i = 0; i < texts.length; i += 10) {
        const content = texts.slice(i, i + 10).join('\n');
        const body = JSON.stringify({
          model: ROUTE.model,
          messages: [
            { role: 'system', content: DOMAINS.healthcare.answer },
            {
              role: 'user',
              content: answerUserPrompt('?', [], [{ title: '', heading: '', content } as never]),
            },
          ],
        });
        expect(tokenBound(body, '?')).toBeGreaterThanOrEqual(tokens(body));
      }
    }
  }, 60_000);
});
