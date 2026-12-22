import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const BASE = { DATABASE_URL: 'postgresql://x', SESSION_SECRET: 'change-me-0123456789' };
const GATEWAY = {
  ...BASE,
  LLM_PROVIDER: 'openai-compatible',
  LLM_BASE_URL: 'https://gw.example/v1',
  LLM_API_KEY: 'not-a-real-key',
  LLM_MODEL: 'some-model',
};

describe('LLM configuration', () => {
  it('defaults to the mock provider, with the empty values of .env.example', () => {
    const empty = { LLM_BASE_URL: '', LLM_API_KEY: '', LLM_API_PROTOCOL: '' };
    expect(loadConfig({ ...BASE, ...empty, LLM_REASONING_EFFORT: '' }).LLM_PROVIDER).toBe('mock');
  });

  it('accepts a complete gateway', () => {
    expect(loadConfig({ ...GATEWAY, LLM_API_PROTOCOL: 'responses' })).toMatchObject({
      LLM_PROVIDER: 'openai-compatible',
      LLM_API_PROTOCOL: 'responses',
    });
  });

  it.each(['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL'])('needs %s', (name) => {
    expect(() => loadConfig({ ...GATEWAY, [name]: '' })).toThrow(name);
  });

  it('rejects an insecure gateway without printing the configuration', () => {
    const load = () => loadConfig({ ...GATEWAY, LLM_BASE_URL: 'http://gw.example/v1' });
    expect(load).toThrow('https');
    expect(load).not.toThrow('not-a-real-key');
  });
});
