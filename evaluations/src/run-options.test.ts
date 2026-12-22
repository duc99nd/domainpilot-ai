import { describe, expect, it } from 'vitest';
import { SMOKE_CASES } from './datasets.js';
import { parseEvaluationOptions, parseIngestOptions, selectAgentCases } from './run-options.js';

const KEY = { GOOGLE_API_KEY: 'not-a-real-key' };
const live = (args = '', env: Record<string, string> = KEY) =>
  parseEvaluationOptions(
    ['--provider', 'gemini', '--billing-confirmed', ...args.split(' ').filter(Boolean)],
    env,
  );
const parse = (args: string, env: Record<string, string> = {}) =>
  parseEvaluationOptions(args.split(' ').filter(Boolean), env);

describe('billing confirmation', () => {
  it('is required even when a key is set', () => {
    expect(() => parse('--provider gemini', KEY)).toThrow('--billing-confirmed');
  });

  it.each([
    '--billing-confirmed false',
    '--billing-confirmed=false',
    '--billing-confirmed no',
    '--billing-confirmed 0',
    '--billing-confirmed=',
    '--billing-confirmed --billing-confirmed false',
  ])('rejects %s', (args) => {
    expect(() => parse(`--provider gemini ${args}`, KEY)).toThrow('--billing-confirmed');
  });

  it.each(['--billing-confirmed', '--billing-confirmed=true', '--billing-confirmed true'])(
    'accepts %s',
    (args) => expect(parse(`--provider gemini ${args}`, KEY).live).not.toBeNull(),
  );

  it('does not replace the key', () => {
    expect(() => live('', {})).toThrow('GOOGLE_API_KEY is not set');
  });

  it('is required before remote embeddings are used for ingestion', () => {
    for (const provider of ['openai', 'gemini']) {
      expect(() => parseIngestOptions(['--embeddings', provider], KEY)).toThrow(
        '--billing-confirmed',
      );
      expect(() => parseIngestOptions([], { ...KEY, EMBEDDING_PROVIDER: provider })).toThrow(
        '--billing-confirmed',
      );
    }
    expect(parseIngestOptions(['--embeddings', 'local'], {}).embeddings).toBe('local');
  });
});

describe('free-tier mode', () => {
  it('rejects paid providers and models that are not free of charge', () => {
    expect(() => parse('--provider openai --billing-confirmed', { OPENAI_API_KEY: 'x' })).toThrow(
      'free-tier mode',
    );
    expect(() => live('--model gemini-3.5-pro')).toThrow('not allowed');
  });

  it.each(['openai', 'gemini'])('rejects %s embeddings for every evaluation', (provider) => {
    expect(() => live(`--embeddings ${provider}`)).toThrow('remote embedding API');
    expect(() => parse(`--suite retrieval --embeddings ${provider}`)).toThrow('remote embedding');
    expect(() => parse('--suite retrieval', { EMBEDDING_PROVIDER: provider })).toThrow(
      'remote embedding API',
    );
  });

  it('uses fixed defaults for a live run, whatever .env says', () => {
    const options = live('', {
      ...KEY,
      EMBEDDING_PROVIDER: 'openai',
      RETRIEVAL_MODE: 'lexical',
      LLM_MODEL: 'gemini-3.5-pro',
    });
    expect(options).toMatchObject({ embeddings: 'local', retrievalMode: 'hybrid' });
    expect(options.live).toEqual({
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      requestsPerMinute: 5,
      maxRequests: 60,
      maxRetries: 2,
      gateway: null,
      restart: false,
      rescore: false,
    });
  });
});

describe('paid gateway mode', () => {
  const GATEWAY = {
    LLM_BASE_URL: 'https://gw.example/v1',
    LLM_API_KEY: 'not-a-real-key',
    LLM_MODEL: 'some-model',
  };
  const gateway = (args = '', env: Record<string, string> = GATEWAY) =>
    parse(`--provider openai-compatible ${args}`, env);
  const ALLOWED = '--paid-gateway gw.example';

  it('needs the host on the command line, not only in .env', () => {
    expect(() => gateway('--smoke')).toThrow('--paid-gateway gw.example');
    expect(() => gateway('--smoke --paid-gateway other.example')).toThrow('gw.example');
    expect(() => gateway('--smoke --paid-gateway')).toThrow('needs a value');
  });

  it('is not enabled by the free-tier confirmation, and does not loosen the free tier', () => {
    expect(() => gateway('--smoke --billing-confirmed')).toThrow('--paid-gateway');
    expect(() => parse(`--provider gemini ${ALLOWED}`, KEY)).toThrow('openai-compatible');
    expect(() => parse('--full-run-approved')).toThrow('openai-compatible');
    expect(() => live('--model gpt-5.6-luna')).toThrow('not allowed');
  });

  it('is limited to the smoke test without retries until more is approved', () => {
    expect(gateway(`--smoke ${ALLOWED}`)).toMatchObject({
      caseIds: SMOKE_CASES,
      embeddings: 'local',
      retrievalMode: 'hybrid',
      maxOutputTokens: 512,
      requestTimeoutMs: 60_000,
      live: {
        provider: 'openai-compatible',
        model: 'some-model',
        maxRequests: 15,
        maxRetries: 0,
        gateway: { host: 'gw.example', protocol: 'chat-completions', reasoningEffort: null },
      },
    });
    for (const args of [
      '',
      '--cases a-kb-en-01',
      '--smoke --max-requests 16',
      '--smoke --max-output-tokens 513',
    ])
      expect(() => gateway(`${args} ${ALLOWED}`)).toThrow('--full-run-approved');
    // A larger limit in .env, meant for the app, does not apply.
    const env = { ...GATEWAY, LLM_MAX_OUTPUT_TOKENS: '4000' };
    expect(gateway(`--smoke ${ALLOWED}`, env).maxOutputTokens).toBe(512);
  });

  it('needs an explicit budget for a full run', () => {
    expect(() => gateway(`--full-run-approved ${ALLOWED}`)).toThrow('--max-requests');
    const options = gateway(`--full-run-approved --max-requests 100 ${ALLOWED}`);
    expect(options.live!.maxRequests).toBe(100);
    expect(options.caseIds).toBeNull();
  });

  it.each([
    ['LLM_API_KEY', ''],
    ['LLM_MODEL', ''],
    ['LLM_BASE_URL', ''],
    ['LLM_BASE_URL', 'http://gw.example/v1'],
    ['LLM_API_PROTOCOL', 'soap'],
    ['LLM_REASONING_EFFORT', 'extreme'],
  ])('rejects %s="%s"', (name, value) => {
    expect(() => gateway(`--smoke ${ALLOWED}`, { ...GATEWAY, [name]: value })).toThrow(name);
  });

  it('scores saved cases again without a key, an approval or a budget', () => {
    const { LLM_API_KEY: _, ...noKey } = GATEWAY;
    expect(gateway('--rescore', noKey)).toMatchObject({
      suites: ['agent'],
      live: { rescore: true, gateway: { host: 'gw.example' } },
    });
    expect(parse('--provider gemini --rescore', {}).live).toMatchObject({ rescore: true });
    expect(() => parse('--rescore')).toThrow('--provider');
    expect(() => gateway('--rescore --restart')).toThrow('--restart');
    expect(() => gateway('--rescore --suite retrieval')).toThrow('agent cases');
  });

  it('never uses remote embeddings', () => {
    for (const provider of ['openai', 'gemini'])
      expect(() => gateway(`--smoke ${ALLOWED} --embeddings ${provider}`)).toThrow('remote');
    const env = { ...GATEWAY, EMBEDDING_PROVIDER: 'openai' };
    expect(gateway(`--smoke ${ALLOWED}`, env).embeddings).toBe('local');
  });
});

describe('strict parsing', () => {
  it.each([
    ['--max-request 10', 'Unknown option'],
    ['--max-requests', 'needs a value'],
    ['--max-requests 0', 'positive integer'],
    ['--max-requests 1.5', 'positive integer'],
    ['--max-requests ten', 'positive integer'],
    ['--rpm -1', 'positive number'],
    ['--max-requests 10 --max-requests 500', 'more than once'],
    ['10', 'Unexpected argument'],
    ['--toString x', 'Unknown option'],
  ])('rejects %s', (args, message) => {
    const attempt = () => parse(`--provider=gemini --billing-confirmed=true ${args}`, KEY);
    expect(attempt).toThrow(message);
  });

  it('understands --name=value', () => {
    expect(live('--max-requests=7 --rpm=2.5').live).toMatchObject({
      maxRequests: 7,
      requestsPerMinute: 2.5,
    });
  });

  it('rejects settings that would silently disable a check', () => {
    expect(() => parse('--min-pass high')).toThrow('--min-pass');
    expect(() => live('', { ...KEY, LLM_TIMEOUT_MS: 'soon' })).toThrow('LLM_TIMEOUT_MS');
    expect(() => parse('--retrieval hybrid')).toThrow('needs embeddings');
  });

  it('keeps the offline defaults that CI relies on', () => {
    expect(parse('--no-save --dataset all --min-pass 0.9')).toMatchObject({
      suites: ['retrieval', 'agent'],
      splits: ['regression', 'heldout'],
      persist: false,
      minPass: 0.9,
      embeddings: 'none',
      retrievalMode: 'lexical',
      live: null,
    });
  });
});

describe('case selection', () => {
  it('covers five different behaviors in the smoke test, not the first five cases', () => {
    const options = live('--smoke');
    expect(options).toMatchObject({ suites: ['agent'], splits: ['regression'] });
    const [run, ...others] = selectAgentCases(options);
    expect(others).toEqual([]);
    expect(run!.selected.map((c) => c.id).sort()).toEqual([
      'a-book-vi-01',
      'a-kb-en-01',
      'a-refine-vi-01',
      'a-search-vi-01',
      'a-unans-vi-01',
    ]);
    expect(new Set(run!.selected.map((c) => c.category)).size).toBe(SMOKE_CASES.length);
    expect(new Set(run!.selected.map((c) => c.language))).toEqual(new Set(['vi', 'en']));
  });

  it('does not combine the smoke test with another selection', () => {
    expect(() => live('--smoke --cases a-kb-en-01')).toThrow('--cases');
    expect(() => live('--smoke --dataset heldout')).toThrow('regression');
    expect(() => live('--smoke --suite retrieval')).toThrow('agent cases');
  });

  it('rejects unknown ids', () => {
    expect(() => selectAgentCases(live('--cases a-kb-en-01,nope'))).toThrow('nope');
  });
});

describe('--domain', () => {
  const parse = (args: string) => parseEvaluationOptions(args.split(' ').filter(Boolean), {});

  it('evaluates healthcare unless asked, so existing results stay comparable', () => {
    expect(parse('').domains).toEqual(['healthcare']);
    expect(parse('--domain all').domains).toEqual(['healthcare', 'store']);
    expect(() => parse('--domain travel')).toThrow('--domain');
  });

  it('keeps the datasets of two domains apart', () => {
    const runs = selectAgentCases(parse('--domain all --dataset all'));
    expect(runs.map((r) => `${r.domain}:${r.split}`)).toEqual([
      'healthcare:regression',
      'healthcare:heldout',
      'store:regression',
    ]);
    expect(runs.at(-1)!.dataset.version).toMatch(/^store-/);
  });
});
