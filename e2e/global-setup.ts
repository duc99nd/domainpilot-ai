/** A reused local server may run with a real model, which every test would pay for. */
export default async function requireMockProvider(): Promise<void> {
  const response = await fetch(`http://127.0.0.1:${process.env['E2E_API_PORT'] ?? 4100}/api/ready`);
  const { llmProvider } = (await response.json()) as { llmProvider?: string };
  if (llmProvider !== 'mock')
    throw new Error(
      `The running API uses LLM_PROVIDER=${llmProvider ?? 'unknown'}. Restart it with LLM_PROVIDER=mock.`,
    );
}
