'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AiModeSchema, type AiMode, type AiStatus } from '@careguide/shared';
import { api } from './api';

/** The chosen mode of this tab. Nothing secret, and no count: the server keeps those. */
const MODE_KEY = 'cg_ai_mode';

interface AiValue {
  status: AiStatus | null;
  failed: boolean;
  mode: AiMode;
  /** Changes when another payer or model takes over: the chat then starts a new conversation. */
  context: number;
  refresh: () => Promise<void>;
  /** A write to /ai. Every one of them answers with the new status. */
  post: (path: string, body?: object) => Promise<AiStatus>;
  choose: (mode: AiMode) => void;
  /** Milliseconds until a time of the server, by the server's clock. */
  until: (time: string) => number;
}

const AiContext = createContext<AiValue | null>(null);

export function AiProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState<AiMode>('demo');
  const [context, setContext] = useState(0);
  const skew = useRef(0);
  const token = useRef('');

  const accept = useCallback((next: AiStatus) => {
    skew.current = Date.parse(next.now) - Date.now();
    token.current = next.csrfToken;
    setStatus(next);
    setFailed(false);
    return next;
  }, []);

  useEffect(() => {
    const stored = AiModeSchema.safeParse(window.sessionStorage.getItem(MODE_KEY));
    if (stored.success) setMode(stored.data);
  }, []);

  const refresh = useCallback(
    () =>
      api<AiStatus>('/ai/status').then(
        (next) => void accept(next),
        () => setFailed(true),
      ),
    [accept],
  );

  const choose = useCallback((next: AiMode) => {
    window.sessionStorage.setItem(MODE_KEY, next);
    setMode(next);
    setContext((n) => n + 1);
  }, []);

  const post = useCallback(
    async (path: string, body: object = {}) => {
      const next = await api<AiStatus>(`/ai/${path}`, {
        method: 'POST',
        headers: { 'x-csrf-token': token.current },
        body: JSON.stringify(body),
      });
      // The start of a sign-in answers with an address instead.
      return 'csrfToken' in next ? accept(next) : next;
    },
    [accept],
  );

  const until = useCallback((time: string) => Date.parse(time) - Date.now() - skew.current, []);

  const value = useMemo(
    () => ({ status, failed, mode, context, refresh, post, choose, until }),
    [status, failed, mode, context, refresh, post, choose, until],
  );
  return <AiContext.Provider value={value}>{children}</AiContext.Provider>;
}

export function useAi(): AiValue {
  const value = useContext(AiContext);
  if (!value) throw new Error('useAi must be used inside AiProvider');
  return value;
}

/** Remaining milliseconds, every second. Asks the server for the new state at zero. */
export function useCountdown(time: string | null | undefined): number | null {
  const { until, refresh } = useAi();
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!time) return setLeft(null);
    const tick = () => {
      const ms = until(time);
      setLeft(ms);
      if (ms > 0) return;
      clearInterval(timer);
      void refresh();
    };
    const timer = setInterval(tick, 1000);
    tick();
    return () => clearInterval(timer);
  }, [time, until, refresh]);
  return left;
}
