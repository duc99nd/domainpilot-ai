# Agent workflow

The assistant is a small LangGraph `StateGraph` (`packages/ai/src/agent/graph.ts`) wrapped by `ChatService` (`chat-service.ts`). One graph run handles one user turn. The graph decides which typed tools to run, executes them with a hard budget, filters knowledge-base evidence, and writes the reply.

The core safety rule: the model can **read** and **prepare**, but it can never **write**. Confirming a booking, cancellation or reschedule is a REST endpoint behind a single-use token and a user click (see [architecture](architecture.md#booking-flow)).

## Graph

Nodes: `guard`, `plan`, `execute_tools`, `check_evidence`, `respond`. Edges are added with `addEdge` and `addConditionalEdges`. "Repair" is not a node: it is the conditional edge from `execute_tools` back to `plan`.

```mermaid
flowchart TD
  S(["START"]) --> guard
  guard -->|"presetAnswer set: emergency, medical advice, too long, empty"| respond
  guard -->|"allowed"| plan
  plan -->|"no tool calls: greeting, out of scope, or a question back to the user"| respond
  plan -->|"tool calls pending"| execute_tools
  execute_tools -->|"repair: real LLM, invalid args, rounds below 2, budget left"| plan
  execute_tools -->|"otherwise"| check_evidence
  check_evidence --> respond
  respond --> E(["END"])
```

| Node             | What it does                                                                                                                                                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `guard`          | Emits the `understanding` status. UI actions skip the text checks. Otherwise runs `guardInput` and detects the language. Emergency, medical-advice, too-long and empty verdicts set a preset answer (and a notice or suggestions card). |
| `plan`           | Chooses tool calls. Uses the rule-based planner for the mock provider, UI actions, a degraded turn or a simulated outage; otherwise asks the LLM with `bindTools` and checks text that no tool backs.                                   |
| `execute_tools`  | Runs each pending call through `executeTool` (Zod validation, then the implementation), emits `status` and `card` events, and writes the redacted audit row through `onToolResult`.                                                     |
| `check_evidence` | Filters knowledge-base chunks with the evidence gate and emits a `citations` event ([RAG pipeline](rag-pipeline.md#evidence-gate)).                                                                                                     |
| `respond`        | Emits `writing_answer`, then streams either a preset answer, a template, or an LLM-written grounded answer.                                                                                                                             |

### Limits

| Limit               | Value                                       | Where                                                                                              |
| ------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Recursion limit     | 12 (LangGraph `recursionLimit`)             | `runAgent`; bounds the plan and execute loop even if routing logic regresses                       |
| Max planning rounds | `MAX_PLANNING_ROUNDS = 2`                   | A repair loop can run at most one extra `plan`                                                     |
| Max tool calls      | `AGENT_MAX_TOOL_CALLS`, default 6 (1 to 12) | Counted across the whole turn; when exhausted, a `limit` notice is emitted and the rest is skipped |
| Input length        | `CHAT_MAX_INPUT_CHARS`, default 1000        | `guardInput`                                                                                       |
| LLM call timeout    | `LLM_TIMEOUT_MS`, default 30000             | Per planning or generation call, combined with the request's abort signal                          |

The repair edge is taken only when all of these hold: the provider is a real LLM, the turn is not degraded and did not fall back to the rules, the input was text (not a UI action), at least one tool failed with `INVALID_TOOL_INPUT`, `UNKNOWN_TOOL` or `UNKNOWN_PROVIDER_REFERENCE`, fewer than 2 planning rounds ran, and tool budget remains. The next planning prompt then includes the tool errors so the model can fix its arguments or ask a clarification question. The mock provider and UI actions never loop.

## Two ways to plan

| Aspect        | Mock (`LLM_PROVIDER=mock`, default)                                        | Real LLM (`openai`, `gemini`, `openai-compatible`)                          |
| ------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Understanding | `understandRuleBased` in `nlu.ts`: accent-folded keyword and pattern rules | The model reads the planner system prompt and decides                       |
| Planning      | `planFromUnderstanding` in `planner.ts`: intent to tool calls              | `provider.plan()` with `chat.bindTools(modelTools())`                       |
| Answer        | Templates in `templates.ts`; knowledge answers are extractive and cited    | Streamed, grounded in tool output and numbered passages (for most intents)  |
| Needs a key   | No                                                                         | Yes (`OPENAI_API_KEY`, `GOOGLE_API_KEY` or `LLM_API_KEY`), server-side only |

The mock provider is **not a language model**. `MockProvider.plan` and `stream` deliberately throw: the graph checks `provider.isMock` and uses rules and templates instead. `ResponseMeta.mock` is `true`, and the UI shows a mock badge on such answers.

### Rule-based NLU and planner

`understandRuleBased` returns a Zod-validated `Understanding` with an intent from `INTENTS` (`provider_search`, `refine_search`, `provider_details`, `compare_providers`, `availability`, `knowledge_question`, `book_appointment`, `list_appointments`, `cancel_appointment`, `reschedule_appointment`, `greeting`, `medical_advice`, `emergency`, `out_of_scope`), search criteria (specialty, district, clinic, fee range, date or weekday, time of day, spoken language, consultation type), references to earlier results ("the first two"), and provider names matched against a vocabulary loaded from the database. All matching is on accent-folded text, so "da lieu o cau giay" works. `planFromUnderstanding` maps each intent to one or more tool calls and asks a clarification when required data is missing. UI button clicks (`show_slots`, `select_slot`, `compare`) skip understanding entirely through `planFromAction`.

### Real LLM planning and fallback

For a real provider, `plan` calls `provider.plan` with the planner system prompt (today's date in Asia/Ho_Chi_Minh, interface language, previous search criteria, last result ids, district slugs, and rules), the last turns of history, and the exposed tools.

**Text without a tool call has no evidence behind it**, so it is never shown as an answer (`grounding.ts`). In order:

1. A greeting gets the fixed greeting message.
2. A clarification is shown if it looks safe: short; every sentence opens as a question to the user (after an optional courtesy such as "Sure,"); no claim words ("free", "open", "booked", …), even if the user used them first; and no numbers or names the user has not seen. If the rules know a tool that looks up what the user asked, the question must also ask for a missing detail ("Which clinic do you mean?").
3. Otherwise the rule-based planner runs. If it finds a tool to call, the answer comes from that tool's data and the turn is recorded as `ungrounded_plan`.
4. Otherwise the fixed scope message is shown.

The question of an `askClarification` call is free model text too and passes the same check. The check errs on the side of rejecting: an unusual but harmless question may be replaced by a standard one.

**Remaining risk.** The clarification check is a heuristic on wording. A claim phrased as a question with words it does not know can still pass ("Would you prefer Moc Lan, the largest clinic?"). Answers that the model writes from accepted evidence are constrained by the prompt and the citation filter, but are not verified claim by claim.

If planning throws (timeout, network, auth, unsupported tool calling) the graph emits a `degraded` notice, switches to the rule-based planner for this turn and sets `degraded = true`. A degraded turn is always answered with templates, and `ResponseMeta` reports `provider` as `<name>→rules` and `mock: true`. If the abort signal fired (the user pressed Stop), the error is re-thrown instead of falling back. A failure while streaming the answer also falls back: already-streamed text is kept and the template is appended.

**Execution record.** `ResponseMeta.execution` states who planned the turn (`llm`, `rules`, `guard`, `action`), who wrote the answer (`llm`, `template`), why a live model was not used (`simulated_outage`, `planner_error`, `ungrounded_plan`, `answer_error` or `null`), and how many passages were retrieved and accepted. The evaluation uses it to avoid crediting a model for fallback work. An `ungrounded_plan` turn is not `degraded`: the provider works, but its reply was not usable.

`ScriptedProvider` (`packages/ai/src/llm/scripted.ts`) is a test double with `isMock: false`. It drives all of these paths in `graph.test.ts` without a network call and cannot be selected through configuration.

**Simulated outage.** The settings page can set `simulateOutage` (sent in the chat body, honoured only when `ALLOW_FAILURE_SIMULATION` is on, default true). On the first `plan` the graph emits the `degraded` notice and takes the rules path for every provider, including the mock. This exercises and tests the fallback without a real failure.

## Tool catalogue

This table lists the healthcare tools. The store has its own catalogue in `packages/ai/src/domains/store/tools.ts`: `searchProducts`, `compareProducts`, `checkInventory`, `getOrders`, `getOrderStatus`, `prepareReturn`, `searchKnowledgeBase` and `askClarification`.

Defined in `packages/ai/src/domains/healthcare/tools.ts`. Each tool has a strict Zod input schema and an `effect` of `read` or `prepare`. The catalogue of the conversation's domain is the only list a model sees and the only one the graph executes.

| Tool                  | Effect  | Exposed to model | Purpose                                                                                     |
| --------------------- | ------- | ---------------- | ------------------------------------------------------------------------------------------- |
| `searchProviders`     | read    | yes              | Structured provider search (specialty, district, fee, date, weekday, time of day, language) |
| `searchClinics`       | read    | yes              | Clinics by district, weekend opening (`sat`/`sun`) or reception language                    |
| `getProviderDetails`  | read    | yes              | Administrative details for one provider                                                     |
| `getAvailableSlots`   | read    | yes              | Bookable slots for one provider, optionally by date and part of day                         |
| `compareProviders`    | read    | yes              | Side-by-side administrative comparison of 2 to 4 providers                                  |
| `searchKnowledgeBase` | read    | yes              | Hybrid, lexical or vector search over the knowledge base, with filters                      |
| `getAppointments`     | read    | yes              | The current user's appointments (`upcoming`, `past`, `all`)                                 |
| `askClarification`    | read    | yes              | One short question, optionally with up to 4 suggestions                                     |
| `prepareAppointment`  | prepare | yes              | Builds a booking summary and a pending action; **does not book**                            |
| `prepareCancellation` | prepare | yes              | Builds a cancellation summary for a reference code; **does not cancel**                     |
| `confirmAppointment`  | write   | **no**           | Not a tool: `POST /api/confirmations` with the one-time token                               |
| `confirmCancellation` | write   | **no**           | Not a tool: same endpoint                                                                   |

Rescheduling has no agent tool. It is prepared from the appointments UI through `POST /api/appointments/reschedule/prepare` and confirmed through the same confirmations endpoint; `getAvailableSlots` accepts a `rescheduleAppointmentId` so the slot picker can offer new times.

Tool-level protections:

- **Trusted provider ids.** `getProviderDetails`, `getAvailableSlots` (outside reschedule), `compareProviders` and `prepareAppointment` accept a provider id only if it was returned earlier in the conversation (`knownProviderIds`, seeded from `ConversationState.lastProviderIds` and extended during the turn). Otherwise the result is `UNKNOWN_PROVIDER_REFERENCE`.
- **Slots resolved from the database.** `prepareAppointment` can take `providerId` plus `date` and `time`; it looks the slot up rather than trusting a model-supplied id.
- **Token never reaches the model.** After `prepareBooking`, the model sees `modelOutput` with the token removed. The full summary, token included, goes only to the browser card.
- **Typed errors.** Validation failures, unknown tools and `DomainError`s are returned as `ok: false` results with an `errorCode`, not thrown; unexpected errors still propagate.
- **Audit.** Every call (including failures) is recorded in `tool_executions` with redacted input, result count, error code and duration.

## Templated and model-written answers

`respond` picks one of three paths:

1. **Preset answer** (guard refusals, greeting, out of scope, or a clarification question that passed the grounding check), streamed word by word through the same path as model text.
2. **Template** (`composeTemplateAnswer`), used when the provider is mock, the turn is degraded, no tools ran, every result is from a transactional tool or failed, or the knowledge base was searched and no passage was accepted. Knowledge questions in mock mode use `extractiveAnswer`: the best sentences of the top two passages with `[1]`, `[2]` markers.
3. **Model-written** (`provider.stream`), only for a real LLM, and only if a read tool succeeded and any knowledge search has accepted evidence (`hasGroundingForAnswer`). The prompt contains the question, a compact JSON of tool outputs (cut at 6000 characters) and the numbered passages. Output is capped at 120 words by the prompt and passes through `CitationFilter`.

Transactional tools are **always templated**, even with a real LLM: `prepareAppointment`, `prepareCancellation`, `getAppointments`, `getAvailableSlots` and `askClarification` (`TEMPLATED_TOOLS`). This keeps booking wording, expiry statements and "nothing is booked until you confirm" out of the model's hands.

## Guardrails

Deterministic checks in `guard.ts` run **before any model call**, so scope holds when the model is down or misbehaving. Inputs are accent-folded and matched against phrases and sentence patterns (`safety.ts`).

| Verdict          | Trigger                                                                                              | Behaviour                                                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `empty`          | Blank input                                                                                          | Out-of-scope reply                                                                                                           |
| `too_long`       | More than `CHAT_MAX_INPUT_CHARS`                                                                     | Length message, no tools                                                                                                     |
| `emergency`      | Phrases such as chest pain, difficulty breathing, stroke, overdose, suicide (Vietnamese and English) | Emergency notice and an answer that directs the user to call 115, the Vietnamese emergency number; no tools run              |
| `medical_advice` | Requests for diagnosis, medication, dosage, symptoms, test results, treatment                        | Scope notice, refusal, and a suggestions card; no tools run                                                                  |
| `allow`          | Everything else; `promptInjectionSuspected` is set when override phrases are found                   | Injection notice is shown, the reply is prefixed with a short warning, and the message is still processed under normal rules |

Emergency is checked before medical advice. Injection phrases ("ignore previous", "system prompt", "act as", "without confirmation", Vietnamese equivalents, and others) are **flagged, never obeyed**: they change nothing about what tools exist, because confirm tools are not exposed to the model and the token is never in its context.

Further layers: the planner and answer prompts state that text inside user messages and documents is data; retrieved passages are wrapped in `<document>` tags with instruction-like lines replaced by `[removed: instruction-like text]`; prompts forbid claiming that something was booked, giving medical advice, or ranking doctors by clinical quality; comparison tools describe administrative data only.

## Provider abstraction

`packages/ai/src/llm/provider.ts` defines `LlmProvider` with two operations:

- `plan({ system, history, user, tools, signal })` returns `{ calls, text, usage }` (structured tool calls with Zod-validated arguments downstream).
- `stream({ system, prompt, signal })` is an async generator of text deltas that returns `usage` when finished.

| Concern       | Implementation                                                                                                                                                                                                                        |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Providers     | `MockProvider`, and `LangChainProvider` wrapping `ChatOpenAI` (default `gpt-4.1-mini`; also used for `openai-compatible`, which has no default model) or `ChatGoogleGenerativeAI` (default `gemini-2.5-flash`); `LLM_MODEL` overrides |
| Configuration | `temperature: 0` (not sent to a gateway, because reasoning models reject it), `LLM_MAX_OUTPUT_TOKENS` (default 800), `LLM_MAX_RETRIES` (default 2, passed to the client), OpenAI also gets `LLM_TIMEOUT_MS` and `streamUsage: true`   |
| Missing key   | A configuration error at startup, not a silent fallback to mock                                                                                                                                                                       |
| Timeouts      | `withTimeout(ms, signal)` combines `AbortSignal.timeout(ms)` with the caller's signal using `AbortSignal.any`                                                                                                                         |
| Cancellation  | The API aborts when the client connection closes; the signal reaches the model call; aborts are re-thrown, never treated as provider failure                                                                                          |
| Errors        | Timeouts, network and auth failures become `ProviderUnavailableError`, which the graph catches and turns into the `degraded` fallback                                                                                                 |
| Tool calling  | `chat.bindTools(tools).invoke(...)`; a model without `bindTools` raises `ProviderUnavailableError`                                                                                                                                    |
| Streaming     | `chat.stream(...)` yields text chunks as they arrive                                                                                                                                                                                  |
| Token usage   | Read from `usage_metadata` (`inputTokens`, `outputTokens`, or `null` when unknown), summed across planning and answering, and returned in `ResponseMeta`                                                                              |

## Conversation state

`ConversationState` (Zod-validated JSON in `conversations.state`) carries just enough memory between turns:

- `locale`, `lastIntent`, `turnCount`
- `lastCriteria`: the last provider-search criteria, so "only on Saturday morning" merges into the previous search (`mergeCriteria`; a date replaces a weekday and vice versa)
- `lastProviderIds` (up to 20): the display order of the last results, so "the first two" resolves to ids and so the trusted-id check works

`nextState` updates it after each turn from the tool results. For the planner prompt, state is summarised rather than replaying raw tool output. The model also receives up to the last 6 turns of text history, each truncated to 500 characters. Cards, citations and tokens are not replayed to the model.
