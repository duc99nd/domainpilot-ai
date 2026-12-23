# RAG pipeline

The assistant answers policy and practical questions (opening hours, parking, payment, cancellation, documents to bring, accessibility, demo insurance) from a small fictional knowledge base. This document describes how documents are ingested, indexed, retrieved and cited. Evaluation methodology and results are in [ai-evaluation.md](ai-evaluation.md).

Code: `packages/ai/src/rag/` (`documents.ts`, `embeddings.ts`, `ingest.ts`, `retrieval.ts`), the evidence gate in `packages/ai/src/agent/graph.ts`, and the citation filter in `packages/ai/src/agent/prompts.ts`.

```mermaid
flowchart TD
  MD["data/knowledge-base/**/*.md (118 files, vi and en)"] --> LOAD["loadKnowledgeBase: parse front matter, NFC, content hash"]
  LOAD --> CHUNK["chunkDocument: heading-aware chunks, title and heading prefix"]
  CHUNK --> FOLD["normalizeText: accent-folded search_text"]
  FOLD --> PG[("document_chunks with GIN FTS index")]
  CHUNK -.->|"optional, if an embedding provider is set"| EMB["embedDocuments: passage text"]
  EMB --> VEC[("chunk_embeddings: model, dimensions, vector")]

  Q["User question"] --> EXP["expandQueryTerms: fold, stopwords, synonyms, drop corpus stopwords"]
  EXP --> LEX["Lexical: to_tsquery OR, ts_rank_cd"]
  Q --> QE["embedQuery"]
  QE --> VS["Vector: cosine distance, exact scan"]
  LEX --> RRF["Reciprocal Rank Fusion, k = 60"]
  VS --> RRF
  PG --> LEX
  VEC --> VS
  RRF --> GATE["Evidence gate: coverage >= 0.34 or similarity >= 0.83"]
  GATE -->|"no chunk passes"| NONE["Answer: cannot find it in the documents, no citations"]
  GATE -->|"chunks kept"| CITE["Numbered citations, grounded answer"]
  CITE --> FILTER["CitationFilter strips invalid [n] markers while streaming"]
```

## Source documents

Knowledge-base files live in `data/knowledge-base/`: `general/` (policy documents such as booking procedure, cancellation, payment, privacy) and `clinics/<clinic-slug>/` (per-clinic facts such as parking and opening hours). Each topic exists in Vietnamese (`*.vi.md`) and English (`*.en.md`). 100 documents are generated from the catalog by `pnpm --filter @careguide/database kb:generate` (`generate-kb.ts`); the rest are hand-written.

Every file starts with flat `key: value` front matter, validated with Zod (`parseDocument`):

```text
---
title: Privacy and data retention
docType: parking
language: vi | en
clinic: <clinic slug or null>
---
```

`docType` is one of `opening-hours`, `booking-procedure`, `cancellation-policy`, `payment`, `documents`, `parking`, `accessibility`, `facilities`, `insurance`, `general`. `parseFrontMatter` is a deliberately minimal parser for this flat format. The body is NFC-normalized (`toNfc`) so precomposed and decomposed Vietnamese diacritics hash identically. A document whose `clinic` slug does not exist in the database makes ingestion fail loudly.

## Chunking

`chunkDocument` is heading-aware:

- the H1 is dropped (it repeats the title); each `##` or `###` section becomes one chunk unless it is longer than `chunkSize`
- longer sections are split by `splitText` at paragraph boundaries, then sentence boundaries, with a hard split as a last resort; consecutive pieces overlap by `overlap` characters starting at a word boundary
- every chunk's indexed text is `"<title> › <heading>\n<content>"`, so a chunk is meaningful on its own; `content` (shown as the citation snippet) holds only the section text

Defaults come from the environment: `CHUNK_SIZE=700` and `CHUNK_OVERLAP=100` characters. Token counts are an estimate (`length / 4`) used for bookkeeping, not billing.

The chunking **config key** is `heading-v1:<chunkSize>:<overlap>` (`chunkConfigKey`). It is stored on each document so changing the algorithm version or either parameter triggers re-chunking.

## Incremental, idempotent ingestion

`pnpm ai:ingest` runs `ingestKnowledgeBase` (`ingest.ts`):

1. Load every document and compute its content hash: `sha256(JSON(front matter) + "\n" + body)`. Metadata is hashed too, so a changed title or type re-indexes.
2. Skip documents whose `content_hash` **and** `chunk_config` equal the stored values (`unchanged`).
3. For new or changed documents, in one transaction: upsert the document, delete its old chunks (embeddings go with them by cascade), insert the new chunks. Document ids are `doc_<sha256(sourcePath)[0..16]>` and chunk ids are `<docId>_<index>`, so reruns update rows in place.
4. Delete documents that no longer exist on disk.
5. If an embedding provider is configured, embed only chunks that lack a current embedding for that model (see below).

The report (`created`, `updated`, `unchanged`, `removed`, `chunks`, `embedded`, `embeddingsUpToDate`) makes a second run on an unchanged corpus visibly a no-op. Flags: `--embeddings local|openai|gemini`, `--reembed`, `--verbose`. Remote embeddings (`openai`, `gemini`) can cost money and also need `--billing-confirmed`.

## Embeddings

Providers (`embeddings.ts`) declare `model` and `dimensions`; both are stored with every vector. Retrieval compares only vectors of the same model and dimension. There is intentionally no fake embedding provider: if none is configured, retrieval runs in lexical mode and says so.

| `EMBEDDING_PROVIDER` | Model (default)                 | Dimensions              | Notes                                                                                                                                                                                                            |
| -------------------- | ------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `none` (default)     | none                            | n/a                     | Lexical retrieval only.                                                                                                                                                                                          |
| `local`              | `Xenova/multilingual-e5-small`  | 384                     | Opt-in. Runs on CPU with transformers.js (`dtype: q8`), downloads the model on first use into `.cache/transformers`, mean-pooled and L2-normalized, uses the e5 `passage: ` / `query: ` prefixes, batches of 16. |
| `openai`             | `openai/text-embedding-3-small` | 1536                    | Needs `OPENAI_API_KEY`; via `@langchain/openai`.                                                                                                                                                                 |
| `gemini`             | `gemini/gemini-embedding-001`   | measured with one probe | Needs `GOOGLE_API_KEY`; the dimension is measured once instead of assumed.                                                                                                                                       |

`EMBEDDING_MODEL` overrides the model name. The text embedded for a chunk is `"<title> › <heading>\n<content>"`, in batches of 32.

**Model tracking.** `chunk_embeddings` has one row per `(chunk_id, model)` with `model`, `dimensions`, a `content_hash` copied from the chunk, and an unconstrained-dimension `vector` column, so several models can coexist. A chunk is re-embedded when no row exists for the model, its `content_hash` differs, its stored `dimensions` differ from the provider's, or `--reembed` is set. Rows are written with an `INSERT ... ON CONFLICT (chunk_id, model) DO UPDATE`. A `CHECK (vector_dims(embedding) = dimensions)` constraint stops a row from misreporting its size, and ingestion throws if a provider returns the wrong length.

## Vietnamese accent folding

Users type "cau giay" as often as "Cầu Giấy". `normalizeText` (`packages/shared/src/text.ts`) is the single normalization used on both the write path (`search_text` columns) and the query path:

1. Unicode NFD, then remove combining marks (`U+0300`-`U+036F`), which also handles mixed precomposed and decomposed input
2. map `đ` and `Đ` to `d`
3. lowercase, replace characters other than letters, digits, whitespace and `.,:/-` with spaces, collapse whitespace

This avoids depending on the Postgres `unaccent` extension. `tokenize` additionally removes a shared stopword list (Vietnamese folded and English). The chunk's `search_text` is `normalizeText` of the indexed text, and the GIN index is built on `to_tsvector('simple', search_text)`; the `simple` configuration behaves identically for both languages because folding already happened in the application.

## Retrieval

`KnowledgeRetriever.retrieve(query, mode, filter, topK)` resolves the requested mode with `effectiveMode`: `vector` and `hybrid` silently become `lexical` when no embedding provider exists, and the result `description` says so (for example `lexical(postgres-fts) — hybrid requested but no embedding model is configured`). Modes: `lexical` (default `RETRIEVAL_MODE`), `vector`, `hybrid`.

### Query terms

`expandQueryTerms` folds the query, tokenizes it, and adds bilingual **synonyms** from a small hand-written table. The table is keyed by folded words or phrases (for example `parking` maps to `gui`, `xe`, `do`; `huy` to `cancel`, `cancellation`; `doi lich` to `reschedule`), because documents exist in both languages and users mix them. It then removes **corpus stopwords** (`phong`, `kham`, `clinic`, `bac`, `si`, `doctor`, `benh`, `vien`, `demo`, `careguide`): terms present in almost every document, which Postgres FTS (no IDF weighting) would otherwise let generic chunks outrank specific ones. Only plain `[a-z0-9]` terms of length 2 or more reach the tsquery.

### Lexical

A tsquery joins the terms with OR (`a | b | c`) and chunks are ranked with `ts_rank_cd` (cover density: more and closer matches rank higher). Ties break by chunk id for determinism.

### Vector

The query is embedded with `embedQuery` and ranked by cosine distance (`embedding <=> query`), score `1 - distance`, restricted to the active model and dimension. Hits below `RETRIEVAL_MIN_SCORE` (default 0.0) are dropped.

### Hybrid and RRF

Hybrid runs lexical and vector retrieval in parallel to a depth of `max(4 * topK, 20)` and fuses them with **Reciprocal Rank Fusion**: `score = sum(1 / (k + rank))` with `k = 60` and 1-based ranks. Rank-based fusion avoids calibrating `ts_rank` against cosine similarity, which are on different scales. The fused list is cut to `topK` (`RETRIEVAL_TOP_K`, default 5).

### Filters

Every search names a **domain**, and both retrievers restrict the SQL query to it before scoring, so documents of the other domain are never ranked, merged or cited. The domain comes from the stored conversation, not from the model.

`KnowledgeFilter` supports `language`, `docType` and `clinicSlug`, applied in SQL for both retrievers. The `searchKnowledgeBase` tool retries once without the `language` filter if a language-filtered search returns nothing, because a question in one language may only be answered by the other language's document.

## Evidence gate

Retrieval returns candidates; the **evidence gate** decides which count as support (`selectEvidence` in `rag/evidence.ts`). A chunk is kept if either:

- its **term coverage** is at least `EVIDENCE_MIN_COVERAGE = 0.34`, where coverage is the share of the query's expanded terms that appear in the chunk's folded text, or
- its cosine **similarity** is at least `EVIDENCE_MIN_SIMILARITY = 0.83` (only set when a vector retriever scored the chunk).

Only kept chunks become numbered citations (`toCitations`: 1-based, rank order, 280-character snippet) and only they are passed to the answer prompt. The gate runs in the `check_evidence` node, so the lexical-only default and the vector modes share one definition of "supported".

### "Cannot find" behaviour

If the knowledge base was searched and nothing passes the gate, no citations are emitted and the answer is the template `MESSAGES.noEvidence`: it says the information was not found in the clinic documents, so it cannot answer with certainty, and points to the sources page or the clinic itself. This holds even with a real LLM: when a turn searched the knowledge base and has no accepted evidence, the graph skips model generation and uses the template, also if another tool succeeded in the same turn.

### What the gate does not do

The gate checks whether a passage is **on topic**, not whether it **contains the answer**. "Does Nhip Xanh have an MRI scanner?" retrieves passages about Nhip Xanh, and they pass. On the 24 held-out near-miss questions it rejected 3 in lexical mode and none in vector or hybrid mode ([results](ai-evaluation.md#results)). In those cases a real LLM receives irrelevant passages, and only the prompt tells it to say that the answer is missing. That behavior has not been tested with a real model. A reranker or an answerability check would be the next step.

## Citation filter

![An answer about parking with a numbered marker and the source card that it refers to.](screenshots/assistant-citations.png)

When a real LLM writes the answer, the prompt asks it to cite passages as `[1]`, `[2]`. `CitationFilter` (`prompts.ts`) sits in the token stream and removes any marker that does not refer to a kept passage (for example `[7]` when there are 3). It buffers only from `[` to `]` (at most 6 characters), so it does not delay the first token, and anything that is not a valid `[n]` marker is passed through unchanged. Passages reach the model inside `<document>` tags with instruction-like lines replaced (`sanitizeRetrievedText`), and the system prompt tells the model to treat them as untrusted data.

## Why no HNSW index

The seeded corpus is 472 chunks: 436 of healthcare and 36 of the store (126 files with the default 700/100 chunking). At that size an exact sequential cosine scan over one model's vectors is fast and gives exact results; an approximate index would add build cost, tuning and recall loss for no benefit. Because the vector column has no fixed dimension, an HNSW index would have to be a per-model partial index on a cast column. The migration documents the shape to use if the corpus grows:

```sql
CREATE INDEX ON chunk_embeddings
  USING hnsw ((embedding::vector(384)) vector_cosine_ops)
  WHERE model = 'Xenova/multilingual-e5-small';
```

## Configuration reference

| Variable              | Default   | Meaning                                                                                 |
| --------------------- | --------- | --------------------------------------------------------------------------------------- |
| `RETRIEVAL_MODE`      | `lexical` | `lexical`, `vector` or `hybrid`                                                         |
| `EMBEDDING_PROVIDER`  | `none`    | `none`, `local`, `openai`, `gemini`                                                     |
| `EMBEDDING_MODEL`     | (empty)   | Override the provider's default model                                                   |
| `EMBEDDING_OFFLINE`   | `true`    | The API reads the local model from the cache only and stops at startup if it is missing |
| `EMBEDDING_CACHE_DIR` | (empty)   | Folder of the local model; default `.cache/transformers`                                |
| `RETRIEVAL_TOP_K`     | `5`       | Chunks returned (1 to 20)                                                               |
| `RETRIEVAL_MIN_SCORE` | `0.0`     | Minimum cosine similarity for vector hits                                               |
| `CHUNK_SIZE`          | `700`     | Characters per chunk                                                                    |
| `CHUNK_OVERLAP`       | `100`     | Characters repeated between split chunks                                                |
