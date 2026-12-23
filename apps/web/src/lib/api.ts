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

export async function parse<T>(response: Response): Promise<T> {
  // A deletion answers without a body.
  if (response.status === 204) return undefined as T;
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

let session: Promise<unknown> | null = null;

/**
 * `fetch` for our own API. The first reply sets the session cookie, so nothing else is sent
 * before it: two first requests at once would each get a session of their own, and later
 * messages would land in another one than the first.
 */
export async function sessionFetch(input: RequestInfo | URL, init?: RequestInit) {
  if (session) {
    await session;
    return fetch(input, init);
  }
  const first = fetch(input, init);
  session = first.then(
    (response) => {
      if (!response.ok) session = null;
    },
    () => {
      session = null;
    },
  );
  return first;
}

/** Browser-side call through the Next.js /api proxy (first-party session cookie). */
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await sessionFetch(`/api${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...init?.headers },
  });
  return parse<T>(response);
}

/** The user declined a prepared action: its token stops working on the server too. */
export async function dismissConfirmation(path: string, token: string): Promise<void> {
  const response = await sessionFetch(`/api${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  if (!response.ok) await parse(response);
}

export function errorMessage(
  error: unknown,
  errors: Record<string, string> & { generic: string },
): string {
  if (error instanceof ApiError && error.code in errors) return errors[error.code]!;
  return errors.generic;
}
