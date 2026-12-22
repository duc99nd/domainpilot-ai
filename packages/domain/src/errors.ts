/** Typed business errors. The HTTP layer maps `status`; the agent maps `code`. */
export type DomainErrorCode =
  | 'NOT_FOUND'
  | 'VALIDATION_FAILED'
  | 'SLOT_UNAVAILABLE'
  | 'SLOT_TOO_SOON'
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED'
  | 'CONFIRMATION_USED'
  | 'CONFIRMATION_CANCELLED'
  | 'APPOINTMENT_OVERLAP'
  | 'APPOINTMENT_LIMIT'
  | 'CHANGE_WINDOW_CLOSED'
  | 'APPOINTMENT_NOT_ACTIVE'
  | 'PATIENT_NAME_REQUIRED'
  | 'RETURN_NOT_ALLOWED'
  | 'RETURN_ITEM_REQUIRED'
  | 'UNOPENED_REQUIRED'
  | 'UNKNOWN_DOMAIN'
  | 'DOMAIN_MISMATCH'
  | 'ACTION_NOT_ALLOWED'
  | 'AI_CONVERSATION_MODE';

const STATUS: Record<DomainErrorCode, number> = {
  NOT_FOUND: 404,
  VALIDATION_FAILED: 400,
  SLOT_UNAVAILABLE: 409,
  SLOT_TOO_SOON: 409,
  CONFIRMATION_INVALID: 404,
  CONFIRMATION_EXPIRED: 410,
  CONFIRMATION_USED: 409,
  CONFIRMATION_CANCELLED: 409,
  APPOINTMENT_OVERLAP: 409,
  APPOINTMENT_LIMIT: 409,
  CHANGE_WINDOW_CLOSED: 409,
  APPOINTMENT_NOT_ACTIVE: 409,
  PATIENT_NAME_REQUIRED: 400,
  RETURN_NOT_ALLOWED: 409,
  RETURN_ITEM_REQUIRED: 409,
  UNOPENED_REQUIRED: 400,
  UNKNOWN_DOMAIN: 400,
  DOMAIN_MISMATCH: 409,
  ACTION_NOT_ALLOWED: 400,
  AI_CONVERSATION_MODE: 409,
};

export class DomainError extends Error {
  readonly status: number;

  constructor(
    readonly code: DomainErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'DomainError';
    this.status = STATUS[code];
  }
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}

/**
 * Extract the PostgreSQL SQLSTATE from an error raised through Prisma's pg
 * driver adapter. Prisma wraps driver errors differently for raw queries and
 * model queries, so we walk the known shapes and the cause chain.
 */
export function pgErrorCode(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const record = current as Record<string, unknown>;
    if (typeof record['code'] === 'string' && /^[0-9A-Z]{5}$/.test(record['code']))
      return record['code'];
    if (typeof record['originalCode'] === 'string') return record['originalCode'];
    const meta = record['meta'] as Record<string, unknown> | undefined;
    if (meta) {
      if (typeof meta['code'] === 'string' && /^[0-9A-Z]{5}$/.test(meta['code']))
        return meta['code'];
      const adapterError = meta['driverAdapterError'] as Record<string, unknown> | undefined;
      if (adapterError) {
        current = adapterError['cause'] ?? adapterError;
        continue;
      }
    }
    current = record['cause'];
  }
  return undefined;
}

/** Prisma's own code for a unique-constraint violation on model queries. */
export function isUniqueViolation(error: unknown): boolean {
  return (
    (typeof error === 'object' &&
      error !== null &&
      (error as { code?: unknown }).code === 'P2002') ||
    pgErrorCode(error) === '23505'
  );
}

export function isExclusionViolation(error: unknown): boolean {
  if (pgErrorCode(error) === '23P01') return true;
  return error instanceof Error && error.message.includes('appointments_no_user_overlap');
}
