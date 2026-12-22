import { fileURLToPath } from 'node:url';

/**
 * Embedding providers. Each declares its model id and dimension, which are
 * stored with every vector; retrieval only compares vectors of the same model.
 * There is intentionally no "fake" embedding provider: when no real model is
 * configured, retrieval runs in lexical mode and says so.
 */
export interface EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

export type EmbeddingProviderName = 'none' | 'local' | 'openai' | 'gemini';

export interface EmbeddingConfig {
  provider: EmbeddingProviderName;
  model?: string;
  openaiApiKey?: string;
  googleApiKey?: string;
  /** Where the local model is cached (default: <repo>/.cache/transformers). */
  cacheDir?: string;
  /** Local provider only: never contact the model hub; fail if the model is not cached. */
  offline?: boolean;
}

export const DEFAULT_LOCAL_EMBEDDING_MODEL = 'Xenova/multilingual-e5-small';

/**
 * Local multilingual embeddings on CPU via transformers.js (ONNX runtime).
 * multilingual-e5-small supports Vietnamese and English and expects
 * "query: " / "passage: " prefixes. Vectors are mean-pooled and L2-normalized,
 * so cosine distance is appropriate.
 */
export class LocalEmbeddings implements EmbeddingProvider {
  readonly dimensions = 384;
  private extractor: Promise<
    (texts: string[], options: Record<string, unknown>) => Promise<{ tolist(): number[][] }>
  > | null = null;

  constructor(
    readonly model: string = DEFAULT_LOCAL_EMBEDDING_MODEL,
    private readonly cacheDir: string = fileURLToPath(
      new URL('../../../../.cache/transformers', import.meta.url),
    ),
    private readonly offline = false,
  ) {}

  /** A failed load is not remembered: a retry works once the model is in the cache. */
  private load() {
    this.extractor ??= this.open().catch((error: unknown) => {
      this.extractor = null;
      throw error;
    });
    return this.extractor;
  }

  private async open() {
    const { env, pipeline } = await import('@huggingface/transformers');
    if (this.offline) {
      // Library-wide settings: some of its file checks ignore the options passed below.
      env.allowRemoteModels = false;
      env.cacheDir = this.cacheDir;
    }
    const extractor = await pipeline('feature-extraction', this.model, {
      cache_dir: this.cacheDir,
      dtype: 'q8',
      local_files_only: this.offline,
    }).catch((cause: unknown) => {
      if (!this.offline) throw cause;
      throw new Error(
        `The local embedding model "${this.model}" is not in the cache. Download it once ` +
          'with: pnpm ai:ingest --embeddings local',
        { cause },
      );
    });
    return extractor as unknown as (
      texts: string[],
      options: Record<string, unknown>,
    ) => Promise<{ tolist(): number[][] }>;
  }

  private async embed(texts: string[]): Promise<number[][]> {
    const extractor = await this.load();
    const output: number[][] = [];
    for (let i = 0; i < texts.length; i += 16) {
      const batch = texts.slice(i, i + 16);
      const tensor = await extractor(batch, { pooling: 'mean', normalize: true });
      output.push(...tensor.tolist());
    }
    return output;
  }

  embedDocuments(texts: string[]): Promise<number[][]> {
    return this.embed(texts.map((t) => `passage: ${t}`));
  }

  async embedQuery(text: string): Promise<number[]> {
    const [vector] = await this.embed([`query: ${text}`]);
    return vector!;
  }
}

/** Wraps a LangChain embeddings integration and records its dimension. */
class LangChainEmbeddings implements EmbeddingProvider {
  constructor(
    readonly model: string,
    readonly dimensions: number,
    private readonly inner: {
      embedDocuments(t: string[]): Promise<number[][]>;
      embedQuery(t: string): Promise<number[]>;
    },
  ) {}

  embedDocuments(texts: string[]) {
    return this.inner.embedDocuments(texts);
  }

  embedQuery(text: string) {
    return this.inner.embedQuery(text);
  }
}

export async function createEmbeddingProvider(
  config: EmbeddingConfig,
): Promise<EmbeddingProvider | null> {
  switch (config.provider) {
    case 'none':
      return null;
    case 'local':
      return new LocalEmbeddings(
        config.model ?? DEFAULT_LOCAL_EMBEDDING_MODEL,
        config.cacheDir,
        config.offline,
      );
    case 'openai': {
      if (!config.openaiApiKey)
        throw new Error('EMBEDDING_PROVIDER=openai requires OPENAI_API_KEY');
      const { OpenAIEmbeddings } = await import('@langchain/openai');
      const model = config.model ?? 'text-embedding-3-small';
      const dimensions = 1536;
      return new LangChainEmbeddings(
        `openai/${model}`,
        dimensions,
        new OpenAIEmbeddings({ model, dimensions, apiKey: config.openaiApiKey, maxRetries: 2 }),
      );
    }
    case 'gemini': {
      if (!config.googleApiKey)
        throw new Error('EMBEDDING_PROVIDER=gemini requires GOOGLE_API_KEY');
      const { GoogleGenerativeAIEmbeddings } = await import('@langchain/google-genai');
      const model = config.model ?? 'gemini-embedding-001';
      const inner = new GoogleGenerativeAIEmbeddings({
        model,
        apiKey: config.googleApiKey,
        maxRetries: 2,
      });
      // The dimension depends on the model; measure it once instead of assuming.
      const probe = await inner.embedQuery('dimension probe');
      return new LangChainEmbeddings(`gemini/${model}`, probe.length, inner);
    }
  }
}

export function toVectorLiteral(vector: number[]): string {
  if (!vector.every((v) => Number.isFinite(v)))
    throw new Error('Embedding contains non-finite values');
  return `[${vector.join(',')}]`;
}
