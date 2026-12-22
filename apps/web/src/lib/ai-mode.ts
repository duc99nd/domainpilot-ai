import {
  AI_ERROR_CODES,
  type AiErrorCode,
  type AiMode,
  type AiStatus,
  type ChatAi,
} from '@careguide/shared';

/** Why the mode cannot answer a message now. Null when it can. The server decides again. */
export function modeProblem(mode: AiMode, status: AiStatus | null): AiErrorCode | null {
  if (mode === 'demo') return null;
  if (!status) return 'AI_STORE_UNAVAILABLE';
  if (mode === 'sponsored') {
    const { enabled, grant, reason } = status.sponsored;
    if (!enabled) return 'AI_MODE_DISABLED';
    if (grant?.state === 'exhausted') return 'GRANT_EXHAUSTED';
    if (grant && grant.state !== 'active') return 'GRANT_EXPIRED';
    return reason ?? (grant ? null : 'GRANT_REQUIRED');
  }
  const { enabled, connection, reason } = status.byok;
  if (!enabled) return 'AI_MODE_DISABLED';
  if (reason) return reason;
  if (!connection) return 'BYOK_NOT_CONNECTED';
  if (connection.blockedReason) return connection.blockedReason;
  if (connection.state !== 'active') return 'BYOK_CONSENT_REQUIRED';
  if (connection.maxCostUsd === 0) return 'BYOK_SPENDING_LIMIT';
  return connection.usage.calls >= connection.usage.callLimit ? 'BYOK_LIMIT' : null;
}

/** The part of a chat request that names the mode. Each submission gets an id of its own. */
export function chatAi(mode: AiMode, status: AiStatus | null, turnId: string): ChatAi {
  if (mode === 'sponsored') return { mode, turnId };
  const connection = status?.byok.connection;
  // The API refuses an unknown connection; it never answers in another mode instead.
  if (mode === 'byok')
    return {
      mode,
      turnId,
      connectionId: connection?.id ?? 'not-connected-anymore',
      version: connection?.version ?? 1,
    };
  return { mode: 'demo' };
}

/** The error code in a failed reply: a JSON body before the stream, or bare text inside it. */
export function aiErrorCode(message: string): AiErrorCode | null {
  return AI_ERROR_CODES.find((code) => new RegExp(`\\b${code}\\b`).test(message)) ?? null;
}

/** 125000 -> "2:05" */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
