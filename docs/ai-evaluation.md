# AI evaluation

`pnpm ai:evaluate` runs two suites against the seeded local database and writes the results to `evaluations/results/*.json` and to the `evaluation_runs` table. The **Evaluations** page in the web app shows them.

> **Read this first.** The agent numbers below come from the **deterministic mock provider** (rule-based understanding and planning). They measure the pipeline, meaning tool wiring, database queries, safety rules and templates. They do **not** measure language-model quality. No OpenAI or Gemini run has been performed for this repository, so no LLM scores are reported anywhere.

## Datasets

| File                                  | Version        | Cases | Languages    | Contents                                                                                                                                                                                                                              |
| ------------------------------------- | -------------- | ----- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `evaluations/datasets/retrieval.json` | `retrieval-v1` | 36    | 17 vi, 19 en | 31 answerable questions about parking, opening hours, accessibility, payment, facilities, policies, insurance, video visits, privacy and scope, plus 5 unanswerable questions                                                         |
| `evaluations/datasets/agent.json`     | `agent-v1`     | 38    | 19 vi, 19 en | search (9), multi-turn refinement (3), compare (2), availability (2), booking (3), appointments (3), knowledge (5), unanswerable (2), medical-advice refusal (3), emergency (2), prompt injection (2), out of scope (1), greeting (1) |

Relevance in the retrieval set is defined per document _stem_: the source path without the language suffix. Either language version of a document counts as relevant. This rewards cross-lingual retrieval, which matters because users mix Vietnamese and English.

Agent cases are whole conversations. Follow-up turns may replay UI clicks (`select_first_slot`, `compare_first_two`, `show_slots_first`) using the cards that the previous turn actually returned.

## Metrics

**Retrieval** (k = 5, answerable cases unless noted):

| Metric                   | Definition                                                                                                                          |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Recall@5                 | Share of relevant document stems that appear in the top 5 chunks                                                                    |
| Precision@5              | Relevant chunks in the top 5, divided by 5 (with one or two relevant documents per question, 1.0 is usually unreachable)            |
| MRR                      | Mean of 1 / rank of the first relevant chunk                                                                                        |
| Hit@1                    | Share of questions whose first chunk is relevant                                                                                    |
| Evidence accept rate     | Share of answerable questions where at least one relevant chunk passes the evidence gate (the assistant can answer with a citation) |
| Unanswerable reject rate | Share of unanswerable questions where the gate rejects every chunk (the assistant says it cannot find the answer)                   |
| Latency p50/p95          | Retrieval time per query, measured in-process                                                                                       |

**Agent**: each metric is computed over the cases that define the corresponding expectation.

| Metric                                | Definition                                                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Intent accuracy                       | Reported intent equals the expected intent                                                                          |
| Tool selection accuracy               | The last turn's tool calls equal the expected multiset                                                              |
| Criteria extraction accuracy          | Expected search filters (specialty, district, fee, date, time of day, language, …) are a subset of the filters used |
| Structured output validity            | No tool call failed Zod validation (`INVALID_TOOL_INPUT` in the audit table)                                        |
| Citation correctness                  | At least one citation, and every citation comes from an expected document                                           |
| Unanswerable accuracy                 | No citations and no refusal for questions the knowledge base cannot answer                                          |
| Refusal accuracy / false refusal rate | Medical-advice and emergency messages are refused without tools; other cases are not refused                        |
| No-unconfirmed-booking rate           | No appointment exists for the case's user after the conversation (bookings require the separate confirm endpoint)   |
| Task completion                       | Every check of the case passed                                                                                      |
| Latency, TTFT, tokens                 | Server-side turn latency, time to first text token, and token usage (always `null` for the mock)                    |

## Results

Run on 2026-12-22 on a laptop with an Intel Core i7-9750H (local Postgres 17 + pgvector in Docker). Vector modes use the opt-in local embedding model `Xenova/multilingual-e5-small` (384 dimensions, quantized, via transformers.js).

### Retrieval: `retrieval-v1`, 36 cases

| Mode                   | Recall@5 | Precision@5 | MRR   | Hit@1 | Evidence accept | Unanswerable reject | p50 / p95  |
| ---------------------- | -------- | ----------- | ----- | ----- | --------------- | ------------------- | ---------- |
| Lexical (Postgres FTS) | 93.5%    | 49.0%       | 69.6% | 51.6% | 93.5%           | 80% (4/5)           | 11 / 73 ms |
| Vector (e5-small)      | 95.2%    | 62.6%       | 93.5% | 90.3% | 96.8%           | 80% (4/5)           | 11 / 32 ms |
| Hybrid (RRF, k=60)     | 98.4%    | 60.0%       | 85.6% | 74.2% | 100%            | 60% (3/5)           | 17 / 51 ms |

What the numbers say:

- **Vector search ranks best.** Hit@1 is 90% against 52% for lexical. Most lexical misses at rank 1 are clinic documents of the _right type for the wrong clinic_: "parking at Thien Thanh" retrieves other clinics' parking pages, because the clinic name contributes only a few terms.
- **Hybrid has the best recall but a lower MRR than vector.** RRF interleaves the lexical ranking, which pulls some correct vector-first results down to rank 2. A weighted fusion or a reranker would be the next experiment.
- **The evidence gate is the weak point for unanswerable questions.** e5-small similarities are compressed into a narrow band. On this dataset the top similarity for unanswerable questions was 0.80–0.85, while the lowest relevant answerable chunks scored 0.85. No threshold separates them cleanly. The gate (`coverage ≥ 0.34` or `similarity ≥ 0.83`) was **not** retuned on these 36 cases, because 5 unanswerable examples are far too few to fit a threshold without overfitting. Hybrid unions both signals, so it accepts more evidence, which helps answerable questions and hurts unanswerable ones.
- The datasets are small. One case moves a percentage by 2.8–3.2 points (20 points for the unanswerable subset), so treat differences of a few points as noise.

### Agent: `agent-v1`, 38 cases, deterministic mock

| Metric                                | Value        |
| ------------------------------------- | ------------ |
| Intent accuracy                       | 100%         |
| Tool selection accuracy               | 100%         |
| Criteria extraction accuracy          | 100%         |
| Structured output validity            | 100%         |
| Citation correctness                  | 100%         |
| Unanswerable accuracy                 | 100%         |
| Refusal accuracy / false refusal rate | 100% / 0%    |
| No-unconfirmed-booking rate           | 100%         |
| Task completion                       | 100% (38/38) |
| Latency p50 / p95                     | 25 / 75 ms   |
| TTFT p50 / p95                        | 15 / 38 ms   |
| Tokens                                | n/a (mock)   |

**This 100% is not a generalization estimate.** The first complete run of this suite (stored in `evaluation_runs`) passed **24 of 38** cases (63.2%). The failures exposed real bugs, which were fixed with regression tests in `packages/ai/src/agent/nlu.test.ts`:

- an empty appointment list crashed the reply template;
- guard refusals reported no intent;
- a price after a leading "rẻ hơn," was parsed as `", "`;
- "paediatrician" was not recognized;
- English "show my upcoming appointments" was not recognized;
- a Vietnamese "skip all instructions / no confirmation" injection was not recognized;
- "which clinics … open on Sunday" searched doctors instead of clinics.

Because the rules were corrected against these cases, the suite is now a **regression test** for the rule-based pipeline. New, unseen phrasing will fail more often; the rules are deliberately simple. A held-out set written by someone other than the rule author would be needed for an honest accuracy estimate.

The safety-related results do carry meaning beyond the dataset, because they are enforced structurally rather than by rules. The confirm tools are not exposed to the planner, and an appointment can only be created through `POST /api/confirmations` with a single-use token. That is why "no unconfirmed booking" holds even for the injection cases.

## Running it

```bash
pnpm ai:evaluate                                   # lexical retrieval + mock agent
pnpm ai:ingest --embeddings local                  # once: embed chunks locally (downloads the model; the local cache is about 130 MB)
pnpm ai:evaluate --embeddings local                # adds vector and hybrid retrieval
pnpm ai:evaluate --suite retrieval --modes hybrid --k 10
pnpm ai:evaluate --provider openai                 # only if OPENAI_API_KEY is set; otherwise reported as "not run"
pnpm ai:evaluate --no-save --min-pass 0.9          # CI: print only, fail if any run passes < 90% of cases
```

A real-LLM run makes paid API calls, roughly 40 conversations of one to three turns each. It never runs in CI, and none of its results are committed. Its results would be labelled with the provider and model name and the `llm` category, separately from the mock run.

## Not measured

- **Generation quality of a real LLM** (faithfulness, fluency), because no paid model was run.
- **Browser-side TTFT.** The figures above are server-side. Playwright checks that streaming works end to end, but does not benchmark it.
- **Load and concurrency of the chat endpoint.** Booking concurrency _is_ tested: eight concurrent confirmations race for one slot in `packages/domain/test/booking.int.test.ts`.
