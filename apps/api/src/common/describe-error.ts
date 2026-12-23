/**
 * What a log line may say about an unexpected error: its type, its code and where it happened.
 * The message is left out, because those of the database or of a library can repeat the values
 * of a query, and those are what somebody typed.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return 'Unknown error';
  const { code } = error as { code?: unknown };
  // The stack begins with the message, which could imitate a line of it.
  const calls = (error.stack ?? '').split(error.message).at(-1)!;
  const place = /^\s+at .*?([^/\\(]+:\d+:\d+)\)?$/m.exec(calls)?.[1];
  return [
    error.name,
    typeof code === 'string' && /^\w{1,40}$/.test(code) ? code : null,
    place ? `at ${place}` : null,
  ]
    .filter(Boolean)
    .join(' ');
}
