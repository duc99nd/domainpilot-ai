/** Error returned by the API: `{ code, message, issues? }`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function parse<T>(response: Response): Promise<T> {
  if (response.ok) return (await response.json()) as T;
  let code = response.status === 429 ? 'RATE_LIMITED' : 'INTERNAL_ERROR';
  let message = response.statusText;
  try {
    const body = (await response.json()) as { code?: string; message?: string };
    code = body.code ?? code;
    message = body.message ?? message;
  } catch {
    // Non-JSON error body.
  }
  throw new ApiError(response.status, code, message);
}

/** Browser-side call through the Next.js /api proxy (first-party session cookie). */
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
  return parse<T>(response);
}

/** The user declined a prepared action: its token stops working on the server too. */
export async function dismissConfirmation(path: string, token: string): Promise<void> {
  const response = await fetch(`/api${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  if (!response.ok) await parse(response);
}

/** Server-side call for public, session-independent data (directory, knowledge, evaluations). */
export async function serverApi<T>(path: string): Promise<T> {
  const origin = process.env['API_ORIGIN'] ?? 'http://127.0.0.1:4000';
  const response = await fetch(`${origin}/api${path}`, { cache: 'no-store' });
  return parse<T>(response);
}

export function errorMessage(
  error: unknown,
  errors: Record<string, string> & { generic: string },
): string {
  if (error instanceof ApiError && error.code in errors) return errors[error.code]!;
  return errors.generic;
}
