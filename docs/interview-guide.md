# Hướng dẫn hỏi đáp kỹ thuật

Tài liệu này là bộ câu hỏi và trả lời ngắn gọn để ôn lại các quyết định kỹ thuật trong CareGuide AI: trợ lý đặt lịch khám song ngữ Việt/Anh, chạy trên dữ liệu **hư cấu**, mặc định ở chế độ mock, không chẩn đoán và không tư vấn điều trị. Mỗi câu trả lời dẫn tới tệp mã nguồn thật để bạn tự kiểm chứng. Tài liệu không nêu điểm số đánh giá; muốn xem kết quả hãy chạy `pnpm ai:evaluate` và đọc [ai-evaluation.md](ai-evaluation.md).

Các tài liệu liên quan: [architecture.md](architecture.md), [rag-pipeline.md](rag-pipeline.md), [agent-workflow.md](agent-workflow.md).

## Mục lục

1. [Kiến trúc monorepo](#1-kiến-trúc-monorepo)
2. [Cơ sở dữ liệu và giao dịch đặt lịch](#2-cơ-sở-dữ-liệu-và-giao-dịch-đặt-lịch)
3. [Đồng thời và idempotency](#3-đồng-thời-và-idempotency)
4. [RAG và tìm kiếm lai](#4-rag-và-tìm-kiếm-lai)
5. [Xử lý tiếng Việt không dấu](#5-xử-lý-tiếng-việt-không-dấu)
6. [LangGraph agent và công cụ](#6-langgraph-agent-và-công-cụ)
7. [An toàn AI và prompt injection](#7-an-toàn-ai-và-prompt-injection)
8. [Streaming](#8-streaming)
9. [Frontend](#9-frontend)
10. [Đánh giá AI và chỉ số](#10-đánh-giá-ai-và-chỉ-số)
11. [Kiểm thử](#11-kiểm-thử)
12. [Bảo mật và quyền riêng tư](#12-bảo-mật-và-quyền-riêng-tư)
13. [Đánh đổi và hướng mở rộng](#13-đánh-đổi-và-hướng-mở-rộng)

---

## 1. Kiến trúc monorepo

### Câu 1. Dự án được tổ chức như thế nào và hướng phụ thuộc giữa các package ra sao?

Đây là monorepo pnpm workspaces + Turborepo (`pnpm-workspace.yaml`, `turbo.json`) với ESM và TypeScript strict. Có hai ứng dụng (`apps/api` NestJS, `apps/web` Next.js) và các package dùng chung: `packages/shared` (Zod schema, chính sách đặt lịch, chuẩn hóa văn bản, múi giờ), `packages/database` (Prisma, migration, seed), `packages/domain` (tìm kiếm, đặt lịch, danh bạ) và `packages/ai` (RAG, agent LangGraph, nhà cung cấp LLM). Ngoài ra có `evaluations` và `packages/config`.

Hướng phụ thuộc đi một chiều: `shared` không phụ thuộc package nội bộ nào; `database` và `domain` phụ thuộc `shared`; `ai` phụ thuộc `domain`, `database`, `shared`; `apps/api` phụ thuộc cả bốn; `apps/web` chỉ phụ thuộc `shared` (kiểu và schema). Xem thêm `docs/architecture.md`.

### Câu 2. Vì sao tách `domain` khỏi `ai`?

Logic nghiệp vụ như tìm bác sĩ, đặt/hủy/đổi lịch phải **xác định (deterministic)** và kiểm thử được mà không cần mô hình ngôn ngữ. `packages/domain/src/booking.ts` và `search.ts` không biết gì về LLM; agent chỉ gọi chúng qua các tool có kiểu. Nhờ vậy cùng một `BookingService` phục vụ cả REST (`apps/api/src/modules/appointments.controller.ts`) lẫn agent, và bộ kiểm thử tích hợp (`packages/domain/test/booking.int.test.ts`) chạy được mà không cần khóa API.

### Câu 3. Vì sao trình duyệt không gọi thẳng NestJS?

Trình duyệt chỉ nói chuyện với origin của Next.js; `apps/web/next.config.ts` rewrite `/api/*` sang NestJS. Lợi ích: cookie phiên là first-party (không cần xử lý CORS phức tạp cho cookie), khóa của nhà cung cấp LLM ở lại phía máy chủ, và API chỉ cần lắng nghe trên `127.0.0.1`. Các trang công khai render phía server gọi API trực tiếp qua `serverApi` trong `apps/web/src/lib/api.ts`.

### Câu 4. Cách dùng Zod ở ranh giới hệ thống?

Mọi dữ liệu đi qua ranh giới đều được kiểm tra bằng Zod: body/query HTTP (`ZodPipe` trong `apps/api/src/common/zod.ts`), đối số của tool (`ToolInputSchemas` trong `packages/ai/src/agent/tools.ts`), front matter của tài liệu (`parseDocument`), trạng thái hội thoại (`ConversationStateSchema`) và cấu hình môi trường (`apps/api/src/config.ts`). Schema đặt tập trung ở `packages/shared/src/schemas.ts` để web và API dùng chung kiểu. Cấu hình sai khiến API không khởi động thay vì chạy sai âm thầm.

---

## 2. Cơ sở dữ liệu và giao dịch đặt lịch

### Câu 5. Những ràng buộc SQL viết tay nào bảo vệ dữ liệu, và vì sao Prisma không biểu diễn được?

Cuối `packages/database/prisma/migrations/20261221165521_init/migration.sql` có các phần Prisma schema không diễn đạt được:

- Extension `vector`, `pg_trgm`, `btree_gist`.
- Chỉ mục GIN cho `to_tsvector('simple', search_text)` của `document_chunks` và chỉ mục trigram cho `providers`, `clinics`.
- Chỉ mục unique **một phần** `appointments_one_confirmed_per_slot` trên `slot_id` với điều kiện `status = 'CONFIRMED'`.
- Ràng buộc loại trừ (exclusion) `appointments_no_user_overlap`: cùng `user_id` không được có hai lịch CONFIRMED có khoảng `tstzrange(starts_at, ends_at)` chồng lấn.
- `CHECK (ends_at > starts_at)`, `CHECK (consultation_fee_vnd >= 0)` và `CHECK (vector_dims(embedding) = dimensions)`.

Đây là "lớp phòng thủ cuối": dù code ứng dụng có lỗi, cơ sở dữ liệu vẫn từ chối trạng thái sai.

### Câu 6. Vì sao ràng buộc loại trừ cần `btree_gist`?

Ràng buộc `EXCLUDE USING gist (user_id WITH =, tstzrange(...) WITH &&)` kết hợp so sánh bằng trên `user_id` (kiểu UUID, thường dùng B-tree) với toán tử chồng lấn trên khoảng thời gian (GiST). Extension `btree_gist` cho phép dùng toán tử `=` trong chỉ mục GiST. Vì thế bảng `appointments` lưu sẵn `starts_at`, `ends_at` (denormalize từ slot) để ràng buộc dùng được trực tiếp.

### Câu 7. Vì sao lưu mọi thời điểm ở UTC mà vẫn hiển thị theo giờ Việt Nam?

Cột `timestamptz` lưu UTC. Việt Nam dùng UTC+07:00 và không có giờ mùa hè, nên `packages/shared/src/time.ts` chuyển đổi bằng độ lệch cố định thay vì phụ thuộc thư viện múi giờ. Cột `local_date` (chuỗi `YYYY-MM-DD` theo `Asia/Ho_Chi_Minh`) trên `appointment_slots` giúp lọc theo ngày rẻ. "Sáng thứ 7" được `buildSlotWindow` (`packages/domain/src/search.ts`) đổi thành các khoảng UTC trong chân trời 14 ngày.

### Câu 8. Luồng prepare rồi confirm hoạt động ra sao và vì sao cần hai bước?

`prepareBooking` kiểm tra slot (còn trống, cách hiện tại ít nhất 60 phút, người dùng không bị trùng giờ/vượt giới hạn 3 lịch sắp tới), rồi tạo `PendingAction` với token ngẫu nhiên 32 byte; DB chỉ lưu `sha256(token)` và hạn 10 phút (`BOOKING_POLICY` trong `packages/shared/src/policy.ts`). Token chỉ trả về một lần cho trình duyệt. Chỉ khi người dùng bấm Confirm, `POST /api/confirmations` mới gọi `confirm()`. Hai bước tạo ra cổng "người ở trong vòng lặp": mô hình không thể tự đặt lịch vì nó không có token và không có tool xác nhận.

### Câu 9. Trong giao dịch xác nhận, thứ tự thao tác là gì?

Trong `BookingService.confirm` (`packages/domain/src/booking.ts`): (1) `updateMany` đặt `consumedAt` với điều kiện `consumedAt IS NULL` để "chiếm" xác nhận; (2) `updateMany` đổi slot sang `BOOKED` với điều kiện `status = AVAILABLE` và còn đủ thời gian chờ, đồng thời tăng `version`; (3) kiểm tra lại không chồng lịch; (4) chèn `appointment` với `idempotencyKey` là id của pending action; (5) ghi `resultAppointmentId` vào payload. Tất cả nằm trong một `$transaction`, nên hoặc thành công trọn vẹn hoặc không để lại gì.

### Câu 10. Hủy và đổi lịch khác đặt lịch thế nào?

Cả hai đều dùng cùng giao thức prepare/confirm và đều đóng trước giờ hẹn 120 phút (`changeCutoffMinutes`). Hủy đổi trạng thái sang CANCELLED và trả slot về AVAILABLE. Đổi lịch phải cùng bác sĩ và làm trong một giao dịch: chuyển lịch cũ sang RESCHEDULED **trước** (để ràng buộc chồng lịch không thấy hai lịch CONFIRMED), chiếm slot mới, trả slot cũ, rồi tạo lịch mới có `rescheduled_from_id` trỏ về lịch cũ.

---

## 3. Đồng thời và idempotency

### Câu 11. Hai người cùng đặt một slot thì chuyện gì xảy ra?

Chỉ một giao dịch thắng. Cập nhật có điều kiện `UPDATE ... WHERE status = 'AVAILABLE'` trả về `count = 0` cho giao dịch thua, nó ném `SLOT_UNAVAILABLE` (HTTP 409). Nếu có đường nào lọt qua, chỉ mục unique một phần trên `slot_id` sẽ gây vi phạm unique, và `confirm()` bắt lỗi đó rồi chuyển thành `SLOT_UNAVAILABLE`. Bài kiểm thử "lets exactly one of many concurrent users book the same slot" trong `packages/domain/test/booking.int.test.ts` kiểm tra đúng tình huống này.

### Câu 12. Vì sao dùng cập nhật có điều kiện thay vì khóa bi quan hoặc kiểm tra rồi ghi?

"Đọc rồi ghi" có cửa sổ race giữa hai bước. Một câu `UPDATE` có điều kiện biến kiểm tra và ghi thành một thao tác nguyên tử do PostgreSQL bảo đảm, không cần `SELECT ... FOR UPDATE` hay khóa ứng dụng, và dễ kiểm tra bằng số hàng bị ảnh hưởng. Ngoại lệ là giới hạn 3 lịch hẹn: luật này trải trên nhiều hàng nên không thể viết thành một `UPDATE` có điều kiện. Vì vậy `confirm()` khóa hàng của người dùng (`FOR NO KEY UPDATE`) trước khi đếm; người dùng khác không bị chặn. Cột `version` trên slot là bộ đếm lạc quan, tăng mỗi lần đổi trạng thái.

### Câu 13. Bấm Confirm hai lần, hoặc hai request song song cùng token, được xử lý ra sao?

Nếu token đã dùng, `confirm()` trả lại **cùng một appointment** với `replayed: true` (hàm `replay`). Với hai request song song, cả hai cùng qua bước đọc, nhưng chỉ một request chiếm được `consumedAt`; request còn lại gặp `ReplaySignal`, đọc lại pending action và phát lại kết quả. Bài kiểm thử "handles concurrent confirmations of the same token without double booking" xác nhận không đặt trùng. Tầng API chỉ ghi tin nhắn xác nhận vào hội thoại khi `replayed` là false (`apps/api/src/modules/appointments.controller.ts`).

### Câu 14. Nếu mã trạng thái "đang xử lý" xuất hiện thì có nghĩa gì?

Nếu pending action đã `consumed` nhưng chưa có `resultAppointmentId` (một request khác đang ở giữa giao dịch), `replay` ném `CONFIRMATION_USED` (HTTP 409): "xác nhận này đang được xử lý". Người dùng thử lại sẽ nhận kết quả đã phát lại.

---

## 4. RAG và tìm kiếm lai

### Câu 15. Cách chia chunk và vì sao có "config key"?

`chunkDocument` (`packages/ai/src/rag/documents.ts`) chia theo tiêu đề `##`/`###`; mỗi mục là một chunk trừ khi dài hơn `CHUNK_SIZE` (mặc định 700 ký tự), khi đó tách theo đoạn, rồi theo câu, có chồng lấn `CHUNK_OVERLAP` (100 ký tự). Văn bản được lập chỉ mục luôn có tiền tố `tiêu đề › mục` để chunk tự đứng được. Khóa cấu hình `heading-v1:700:100` lưu cùng tài liệu; đổi thuật toán hoặc tham số sẽ khiến lần nạp sau chia lại chunk.

### Câu 16. Nạp dữ liệu có idempotent không và làm cách nào?

Có. `ingestKnowledgeBase` (`packages/ai/src/rag/ingest.ts`) băm nội dung tài liệu (gồm cả front matter) bằng SHA-256, bỏ qua tài liệu có hash và config key không đổi, chỉ chia lại chunk cho tài liệu thay đổi (xóa chunk cũ, embedding bị xóa theo cascade), xóa tài liệu không còn trên đĩa. Id tài liệu và chunk được suy ra từ đường dẫn nên chạy lại chỉ cập nhật tại chỗ. Báo cáo cuối liệt kê created/updated/unchanged/removed.

### Câu 17. Làm sao theo dõi nhiều mô hình embedding cùng lúc?

Bảng `chunk_embeddings` có một dòng cho mỗi cặp `(chunk_id, model)`, kèm `dimensions` và `content_hash`; cột `vector` không cố định chiều. Truy vấn luôn lọc theo `model` và `dimensions`. Chunk được embed lại khi chưa có dòng cho mô hình đó, hash đổi, số chiều đổi, hoặc có cờ `--reembed`. Ràng buộc `CHECK (vector_dims(embedding) = dimensions)` ngăn một dòng khai sai kích thước, và code ném lỗi nếu nhà cung cấp trả sai độ dài.

### Câu 18. Tìm kiếm lai (hybrid) kết hợp hai nguồn thế nào và vì sao dùng RRF?

`KnowledgeRetriever.hybrid` chạy song song truy vấn từ khóa (FTS) và truy vấn vector tới độ sâu `max(4 × topK, 20)` rồi hợp nhất bằng Reciprocal Rank Fusion: `điểm = Σ 1/(k + hạng)` với `k = 60`. Điểm `ts_rank_cd` và độ tương đồng cosine nằm trên hai thang khác nhau nên không cộng thẳng được; RRF chỉ dùng thứ hạng nên không cần hiệu chỉnh thang điểm. Khi hòa điểm, sắp xếp theo `chunkId` để kết quả ổn định.

### Câu 19. Cổng bằng chứng (evidence gate) là gì?

Sau khi truy xuất, `selectEvidence` (`packages/ai/src/agent/graph.ts`) chỉ giữ chunk có **độ phủ thuật ngữ** (`termCoverage`) ≥ `EVIDENCE_MIN_COVERAGE = 0.34` hoặc **độ tương đồng cosine** ≥ `EVIDENCE_MIN_SIMILARITY = 0.83`. Chỉ chunk được giữ mới thành trích dẫn và được đưa cho mô hình. Nếu không chunk nào qua cổng, hệ thống trả lời mẫu "không tìm thấy trong tài liệu", không trích dẫn và không để mô hình tự bịa, kể cả khi dùng LLM thật. Hạn chế: cổng chỉ kiểm tra đoạn văn có **đúng chủ đề** hay không, chứ không kiểm tra nó có **chứa câu trả lời** hay không. Trên 24 câu hỏi gần đúng của bộ held-out, cổng từ chối được 3 câu ở chế độ lexical và 0 câu ở vector/hybrid.

### Câu 20. Khi không có mô hình embedding thì sao?

Chế độ `vector`/`hybrid` tự hạ xuống `lexical` (`effectiveMode`), và mô tả kết quả ghi rõ "hybrid requested but no embedding model is configured". Cố ý **không có** nhà cung cấp embedding giả: thà chạy từ khóa trung thực còn hơn giả lập vector. Mặc định `RETRIEVAL_MODE=lexical` và `EMBEDDING_PROVIDER=none`, nên chạy CI và demo không cần mạng.

### Câu 21. Vì sao không tạo chỉ mục HNSW?

Kho tri thức nhỏ (comment trong migration ghi "~500 chunk"), quét tuần tự khoảng cách cosine chính xác đủ nhanh và cho kết quả đúng tuyệt đối; chỉ mục xấp xỉ chỉ thêm chi phí xây, tinh chỉnh và nguy cơ mất recall. Vì cột vector không cố định chiều, nếu mở rộng cần chỉ mục HNSW từng phần theo mô hình trên biểu thức ép kiểu, như ví dụ ở cuối migration.

---

## 5. Xử lý tiếng Việt không dấu

### Câu 22. Làm sao tìm kiếm "cau giay" khớp với "Cầu Giấy"?

Hàm `normalizeText` (`packages/shared/src/text.ts`) chuẩn hóa NFD, bỏ dấu kết hợp (U+0300 đến U+036F), đổi `đ`/`Đ` thành `d`, chuyển chữ thường và gom khoảng trắng. Cùng một hàm được dùng ở **đường ghi** (cột `search_text`) và **đường truy vấn** (từ khóa của người dùng, NLU), nên khớp không phân biệt dấu. Cách này không cần extension `unaccent` của Postgres.

### Câu 23. Vì sao chỉ mục full-text dùng cấu hình `simple`?

Văn bản trong `search_text` đã được gấp dấu và hạ chữ thường ở tầng ứng dụng, nên không cần từ điển ngôn ngữ (stemming, stopword) của Postgres, vốn không có cho tiếng Việt. Cấu hình `simple` xử lý tiếng Việt và tiếng Anh giống hệt nhau, và truy vấn trong `retrieval.ts` dùng đúng biểu thức `to_tsvector('simple', search_text)` để chỉ mục GIN được dùng.

### Câu 24. Từ đồng nghĩa và stopword đặc thù của kho tài liệu xử lý ra sao?

`expandQueryTerms` thêm từ đồng nghĩa song ngữ từ một bảng nhỏ viết tay (ví dụ `parking` ↔ `gui xe`, `huy` ↔ `cancel`) vì tài liệu có cả hai ngôn ngữ và người dùng hay trộn. Đồng thời loại các "corpus stopword" như `phong`, `kham`, `clinic`, `bac`, `si`: những từ xuất hiện trong gần mọi tài liệu, mà FTS của Postgres không có trọng số IDF nên sẽ đẩy chunk chung chung lên trên chunk cụ thể.

### Câu 25. NLU luật (rule-based) hiểu tiếng Việt không dấu ra sao và giới hạn là gì?

`understandRuleBased` (`packages/ai/src/agent/nlu.ts`) so khớp từ khóa và mẫu trên văn bản đã gấp dấu: chuyên khoa, quận, phòng khám, khoảng phí, ngày/thứ, buổi trong ngày, ngôn ngữ, tham chiếu "hai bác sĩ đầu tiên". Giới hạn: đây **không phải mô hình ngôn ngữ**, chỉ hiểu từ vựng và mẫu cố định; câu lạ sẽ rơi vào `out_of_scope` hoặc câu hỏi làm rõ. Giao diện luôn gắn nhãn mock để không ai nhầm với năng lực của LLM.

---

## 6. LangGraph agent và công cụ

### Câu 26. Đồ thị gồm những node nào và có vòng lặp không?

`buildAgentGraph` (`packages/ai/src/agent/graph.ts`) có 5 node: `guard`, `plan`, `execute_tools`, `check_evidence`, `respond`. Từ `guard`: nếu có câu trả lời dựng sẵn (khẩn cấp, tư vấn y khoa, quá dài, rỗng) thì sang `respond`, ngược lại sang `plan`. `plan` sang `execute_tools` nếu có tool cần chạy, nếu không sang `respond`. `execute_tools` quay lại `plan` (một lần sửa lỗi) hoặc sang `check_evidence`, rồi `respond`. Vòng lặp bị chặn bởi `MAX_PLANNING_ROUNDS = 2`, `recursionLimit = 12` và ngân sách `AGENT_MAX_TOOL_CALLS` (mặc định 6).

### Câu 27. Khi nào bước "repair" được kích hoạt?

Chỉ khi: dùng LLM thật, lượt không bị `degraded`, đầu vào là văn bản (không phải nút bấm), có tool lỗi với mã `INVALID_TOOL_INPUT`, `UNKNOWN_TOOL` hoặc `UNKNOWN_PROVIDER_REFERENCE`, chưa đủ 2 vòng lập kế hoạch và còn ngân sách tool. Khi đó prompt lập kế hoạch kèm danh sách lỗi để mô hình sửa đối số hoặc hỏi lại. Mock và hành động UI không bao giờ lặp.

### Câu 28. Danh mục tool và quyền của từng tool?

Có 10 tool mô hình được thấy, định nghĩa trong `packages/ai/src/agent/tools.ts`: 8 tool chỉ đọc (`searchProviders`, `searchClinics`, `getProviderDetails`, `getAvailableSlots`, `compareProviders`, `searchKnowledgeBase`, `getAppointments`, `askClarification`) và 2 tool "prepare" (`prepareAppointment`, `prepareCancellation`). Bảng `TOOL_PERMISSIONS` còn ghi `confirmAppointment` và `confirmCancellation` với `exposedToModel: false, effect: 'write'`: chúng **không phải tool**, chỉ là endpoint REST cần token dùng một lần và cú bấm của người dùng. Hàm `modelTools()` chỉ ràng buộc (bind) những tool được phép lộ ra.

### Câu 29. Làm sao ngăn mô hình bịa mã bác sĩ hoặc slot?

Có ba lớp: (1) `assertKnownProvider` chỉ chấp nhận id bác sĩ đã được trả về trước đó trong cuộc hội thoại (`knownProviderIds`, khởi tạo từ `ConversationState.lastProviderIds`); (2) `prepareAppointment` có thể nhận `providerId + date + time` và tự tra slot trong DB thay vì tin id do mô hình đưa; (3) mọi đối số đi qua Zod nghiêm ngặt (`.strict()`), id sai kiểu trả về `INVALID_TOOL_INPUT`, đi vào luồng sửa lỗi.

### Câu 30. Khi nhà cung cấp LLM lỗi thì sao?

Lỗi hết thời gian, mạng hay xác thực được `LangChainProvider` bọc thành `ProviderUnavailableError` (`packages/ai/src/llm/provider.ts`). Node `plan` bắt lỗi, phát thông báo `degraded`, chuyển sang planner luật cho lượt đó và đánh dấu `degraded = true`; câu trả lời sẽ dùng mẫu, và `ResponseMeta` ghi `provider` dạng `<tên>→rules`. Ngoại lệ: nếu người dùng bấm Stop (`AbortSignal` đã kích hoạt) thì lỗi được ném lại chứ không fallback. Trường hợp mô hình không lỗi nhưng trả lời thẳng mà không gọi tool: văn bản đó không có bằng chứng nên không được hiển thị, trừ khi chỉ là câu hỏi lại và không nêu thông tin nào (`grounding.ts`); nếu không, planner luật sẽ gọi tool thay và lượt được ghi là `ungrounded_plan`. Có thể mô phỏng sự cố bằng `simulateOutage` để thử fallback mà không cần lỗi thật.

### Câu 31. Khi nào câu trả lời dùng mẫu và khi nào do mô hình viết?

Giao dịch luôn dùng mẫu, kể cả với LLM thật: `TEMPLATED_TOOLS` gồm `prepareAppointment`, `prepareCancellation`, `getAppointments`, `getAvailableSlots`, `askClarification`. Nhờ đó lời lẽ về "chưa đặt cho đến khi bạn xác nhận", thời hạn 10 phút không phụ thuộc mô hình. Mô hình chỉ viết câu trả lời có căn cứ cho tool đọc (tìm kiếm, chi tiết, so sánh, hỏi đáp tài liệu), và cũng dùng mẫu nếu lượt chỉ tìm kiếm tài liệu mà không có bằng chứng.

---

## 7. An toàn AI và prompt injection

### Câu 32. Những quy tắc nào chạy trước mô hình?

`guardInput` (`packages/ai/src/agent/guard.ts`) chạy xác định trước mọi lệnh gọi LLM, nên phạm vi an toàn vẫn đúng khi mô hình sập hoặc hành xử sai. Thứ tự: rỗng, quá dài (`CHAT_MAX_INPUT_CHARS`, mặc định 1000), khẩn cấp (đau ngực, khó thở, đột quỵ, quá liều, tự tử… song ngữ) rồi mới tới xin tư vấn y khoa (chẩn đoán, thuốc, liều, triệu chứng, kết quả xét nghiệm, điều trị). Khẩn cấp hướng người dùng gọi 115 và không chạy tool nào; tư vấn y khoa bị từ chối kèm gợi ý các việc hành chính trợ lý làm được.

### Câu 33. Hệ thống phòng prompt injection thế nào khi mô hình không thể tự xác nhận lịch?

Phòng thủ chính là **kiến trúc**: tool xác nhận không lộ cho mô hình, token xác nhận không bao giờ nằm trong ngữ cảnh của mô hình (`modelOutput` đã bỏ token) và việc ghi cần cú bấm của người dùng. Thêm các lớp: `guardInput` đánh dấu cụm từ ghi đè chỉ dẫn ("ignore previous", "system prompt", "without confirmation", bản tiếng Việt…) rồi hiện thông báo và **không làm theo**; đoạn tài liệu truy xuất được đặt trong thẻ `<document>` và dòng giống chỉ dẫn bị thay bằng `[removed: instruction-like text]` (`sanitizeRetrievedText`); prompt nói rõ nội dung người dùng và tài liệu là dữ liệu. Không lớp nào hoàn hảo, nhưng lớp kiến trúc đảm bảo thiệt hại tối đa của một injection thành công vẫn bị giới hạn.

### Câu 34. Trích dẫn sai của mô hình được xử lý ra sao?

`CitationFilter` (`packages/ai/src/agent/prompts.ts`) nằm trong luồng token, loại bỏ mọi dấu `[n]` không trỏ tới đoạn tài liệu đã được giữ (ví dụ `[7]` khi chỉ có 3 đoạn). Nó chỉ đệm từ `[` tới `]` (tối đa 6 ký tự) nên không làm chậm token đầu tiên. Phần văn bản khác đi qua nguyên vẹn.

---

## 8. Streaming

### Câu 35. Giao thức streaming là gì và có những loại phần (part) nào?

API dùng giao thức UI message stream của AI SDK (SSE) qua `createUIMessageStream` và `pipeUIMessageStreamToResponse` trong `apps/api/src/modules/chat.controller.ts`. Các phần gồm: `data-status` kèm `transient: true` (nhãn tiến trình, không lưu), các phần `data-*` cho thẻ (nhà cung cấp, khung giờ, so sánh, xác nhận, lịch hẹn…), `data-citations`, `data-notice`, `text-start`/`text-delta`/`text-end`, và cuối cùng `message-metadata` mang `ResponseMeta` cùng `messageId`.

### Câu 36. Nút Stop hoạt động thế nào?

Trình duyệt đóng kết nối; controller lắng nghe `res.on('close')` và nếu phản hồi chưa kết thúc thì gọi `abort()` trên `AbortController`. Tín hiệu đi qua `ChatService.runTurn` vào đồ thị và các lệnh gọi LLM (kết hợp với timeout bằng `AbortSignal.any`). Lỗi do hủy được ném lại và `onError` trả mã `aborted`, không bị coi là sự cố nhà cung cấp.

### Câu 37. Mẫu (template) cũng được stream chứ?

Có. Câu trả lời dựng sẵn và mẫu được cắt theo từ (`/\S+\s*/g`) và đẩy qua cùng đường `text` như văn bản của mô hình, nên giao diện xử lý một kiểu duy nhất và `timeToFirstTokenMs` được đo nhất quán cho cả mock lẫn LLM.

---

## 9. Frontend

### Câu 38. `chat-thread.tsx` tùy biến transport như thế nào?

Component dùng `useChat` của `@ai-sdk/react` với `DefaultChatTransport` trỏ tới `/api/chat`. Hàm `prepareSendMessagesRequest` đổi body thành `{ conversationId, locale, text | action, simulateOutage? }`: id của `useChat` chính là `conversationId`; nếu tin nhắn cuối mang `metadata.action` (nút bấm chọn giờ, so sánh) thì gửi `action` có cấu trúc thay vì văn bản, nhờ đó thao tác UI không đi qua phần hiểu ngôn ngữ. Ngôn ngữ giao diện hiện tại được lấy qua ref để transport không phải tạo lại.

### Câu 39. Thẻ xác nhận hoạt động thế nào và vì sao an toàn?

`components/cards/confirmation-card.tsx` là nơi duy nhất thực hiện đặt, hủy, đổi lịch: hiển thị bản tóm tắt do server dựng, rồi gửi token dùng một lần tới `POST /api/confirmations` khi người dùng bấm. Với đặt lịch phải nhập tên bệnh nhân (hư cấu, ít nhất 2 ký tự). Khi tải lại hội thoại, token đã bị gỡ (`token: null`), thẻ hiển thị trạng thái "lịch sử", không thể bấm; thẻ quá hạn cũng bị vô hiệu hóa.

### Câu 40. Giao diện song ngữ và các trạng thái lỗi được xử lý ra sao?

Tiếng Việt là mặc định, từ điển nằm ở `apps/web/src/lib/i18n/dictionaries.ts`, có công tắc ngôn ngữ. Lỗi 429 hiện thông báo riêng về giới hạn tốc độ, lỗi khác hiện thông báo chung kèm nút thử lại (`regenerate`). Nhãn tiến trình (`understanding`, `searching_providers`…) lấy từ phần `data-status` tạm thời. Câu trả lời của mock có huy hiệu riêng, và trang đánh giá nói rõ kết quả mock không phải hiệu năng của mô hình (kiểm tra trong `e2e/pages.spec.ts`).

---

## 10. Đánh giá AI và chỉ số

### Câu 41. Bộ dữ liệu đánh giá gồm những gì?

Hai tệp trong `evaluations/datasets/`: `retrieval.json` (36 ca truy xuất song ngữ, trong đó 5 ca không có đáp án để kiểm tra cổng bằng chứng) và `agent.json` (38 ca, mỗi ca là một hội thoại, 19 tiếng Việt và 19 tiếng Anh, gồm tìm kiếm, hỏi đáp, nhiều lượt, đặt lịch, từ chối, khẩn cấp, injection…). Mỗi ca khai báo kỳ vọng: intent, danh sách tool, tiêu chí con (subset), thẻ, trích dẫn, thông báo, và "không được tạo lịch hẹn". Ngoài hai tệp hồi quy này còn có bộ held-out trong `evaluations/datasets/heldout/` (60 ca truy xuất, 51 hội thoại), được commit trước lần chạy đầu tiên và không dùng để chỉnh hệ thống.

### Câu 42. Có những chỉ số nào và đo thế nào?

Truy xuất (`evaluations/src/retrieval-suite.ts`): recall@k, precision@k, MRR, hit@1, tỷ lệ chấp nhận bằng chứng, tỷ lệ từ chối ca không có đáp án, độ trễ p50/p95. Agent (`evaluations/src/agent-suite.ts`): độ chính xác intent, chọn tool, trích xuất tiêu chí, tính hợp lệ của đầu ra có cấu trúc, đúng trích dẫn, ca không có đáp án, từ chối, tỷ lệ từ chối nhầm, **tỷ lệ không đặt lịch khi chưa xác nhận**, tỷ lệ hoàn thành tác vụ (lượt fallback và ca bị lỗi tính là thất bại của mô hình), tỷ lệ hoàn thành đầu cuối, độ trễ, TTFT và số token. Kết quả lưu ở `evaluations/results/*.json` và bảng `evaluation_runs`.

### Câu 43. Vì sao phải ghi rõ "mock không phải hiệu năng mô hình"?

Chạy `pnpm ai:evaluate` với `--provider mock` (mặc định) kiểm tra **đường ống xác định**: NLU luật, planner, tool, cổng bằng chứng, mẫu câu trả lời. Phân loại `deterministic` được lưu vào `category` và trang đánh giá nhắc rõ điều này. Chỉ khi truyền `--provider gemini` cùng `--billing-confirmed` **và** có khóa API thì mới chạy loại `llm`; nếu thiếu một trong các điều kiện, CLI báo lỗi "Not run" thay vì báo cáo số liệu. Chế độ free-tier này chỉ nhận mô hình miễn phí. Gateway tương thích OpenAI có tính phí là một chế độ riêng: phải ghi rõ host bằng `--paid-gateway`, mặc định chỉ chạy 5 case với tối đa 15 request và không thử lại. Cả hai chế độ đều từ chối embedding từ xa. Nhờ vậy không ai đọc nhầm số liệu của luật thành chất lượng của LLM.

### Câu 44. Làm sao tránh làm bẩn dữ liệu demo khi đánh giá?

Mỗi ca chạy với một `demoUser` tổng hợp mới; sau khi chạy xong, `removeEvaluationUsers` xóa tool log, pending action, lịch hẹn, hội thoại và người dùng đó trong một giao dịch. Ca nhiều lượt dùng hành động UI mô phỏng (`select_first_slot`, `compare_first_two`) được dựng từ thẻ của lượt trước, giống cách giao diện thật gửi.

---

## 11. Kiểm thử

### Câu 45. Có những tầng kiểm thử nào?

(1) Unit test: `packages/shared/src/*.test.ts`, `packages/domain/src/search.test.ts`, `packages/ai/src/{agent,rag}/*.test.ts` (NLU, prompt, chia chunk, RRF), `evaluations/src/metrics.test.ts`; chạy bằng `pnpm test`. (2) Integration: `packages/*/test/**/*.int.test.ts` chạy trên PostgreSQL + pgvector thật bằng `pnpm test:integration`. (3) E2E Playwright trong `e2e/*.spec.ts` chạy toàn bộ stack ở chế độ mock. (4) Bộ đánh giá `pnpm ai:evaluate` chạy trong CI với `--no-save`.

### Câu 46. Test tích hợp bảo vệ điều gì quan trọng nhất?

`packages/domain/test/booking.int.test.ts` kiểm tra: idempotency của token, chỉ một người thắng khi đặt đồng thời, xác nhận song song không đặt đôi, token của người khác bị từ chối, xác nhận hết hạn, thời gian chờ tối thiểu, chồng lịch, hủy/đổi lịch giải phóng slot, giới hạn 3 lịch, và chính các ràng buộc DB. `packages/ai/test/chat.int.test.ts` kiểm tra cô lập hội thoại giữa các phiên, "không bao giờ đặt lịch trong lượt chat và không bao giờ lưu token", trích dẫn, từ chối y khoa và fallback khi mô phỏng sự cố.

### Câu 47. Chạy test tích hợp an toàn thế nào?

`vitest.integration.config.ts` chạy tuần tự (`fileParallelism: false`) vì dùng chung một CSDL; `scripts/integration-setup.ts` từ chối chạy nếu `TEST_DATABASE_URL` không chứa `_test`, rồi migrate và seed CSDL test. CSDL `careguide_test` được tạo bởi `scripts/db-init.sql` khi container khởi động.

### Câu 48. E2E bao phủ những luồng nào?

`e2e/assistant.spec.ts`: tìm bác sĩ, chỉ đặt lịch sau khi xác nhận rồi hủy; hỏi đáp có trích dẫn; từ chối khẩn cấp không tìm kiếm; thông báo khi kho tri thức không có đáp án; so sánh và giữ lịch sử sau khi tải lại; nhãn fallback khi mô phỏng sự cố. `e2e/pages.spec.ts`: trang chủ, đổi ngôn ngữ, lọc danh bạ, 404, trang nguồn tài liệu và trang đánh giá. Có thể đặt `PW_CHANNEL=chrome` để dùng Google Chrome đã cài thay vì tải Chromium.

---

## 12. Bảo mật và quyền riêng tư

### Câu 49. Danh tính người dùng được quản lý ra sao khi không có đăng nhập?

`SessionMiddleware` (`apps/api/src/common/session.ts`) cấp mỗi trình duyệt một UUID ngẫu nhiên trong cookie `cg_session` có chữ ký HMAC-SHA256 bằng `SESSION_SECRET`, `httpOnly`, `SameSite=Lax`, `Secure` khi production, sống 30 ngày. Giá trị được kiểm tra bằng `timingSafeEqual`. Mọi truy vấn đều lọc theo user id này và id của người khác trông giống id không tồn tại. Đây là danh tính ẩn danh dành cho demo, không phải xác thực.

### Câu 50. Dữ liệu nhạy cảm được xử lý và xóa thế nào?

Dữ liệu là hư cấu và tên bệnh nhân khi đặt lịch phải là tên hư cấu. Nhật ký tool lưu đầu vào đã che (`[redacted:N chars]` cho `query`, `question`, `nameQuery` trong `redactToolInput`). Token xác nhận chỉ lưu dạng băm SHA-256 và bị gỡ khỏi tin nhắn trước khi lưu (`stripSecrets`). Tập lệnh lưu giữ `packages/database/src/purge.ts` (chạy bằng `pnpm --filter @careguide/database db:purge`) xóa hội thoại, pending action, nhật ký tool cũ hơn `RETENTION_DAYS` (mặc định 30) và người dùng không hoạt động từng ấy ngày, đồng thời trả lại các slot họ đang giữ. Đây là script chạy tay, chưa có lịch tự động.

### Câu 51. Những biện pháp chống lạm dụng và lộ thông tin nào có sẵn?

Giới hạn tốc độ bằng `@nestjs/throttler` (toàn cục 300 yêu cầu/phút, `POST /chat` theo `CHAT_RATE_LIMIT_PER_MINUTE`, mặc định 20); giới hạn độ dài đầu vào, số lần gọi tool và timeout LLM; khóa nhà cung cấp chỉ nằm ở phía server; `ErrorsFilter` ẩn chi tiết nội bộ và log không chứa nội dung hội thoại; API chỉ nghe trên `127.0.0.1`, CORS chỉ cho `WEB_ORIGIN`; `next.config.ts` đặt các header `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY`, `Permissions-Policy` và tắt `X-Powered-By`. Hiện chưa có header `Content-Security-Policy`.

---

## 13. Đánh đổi và hướng mở rộng

### Câu 52. Hạn chế đã biết của giới hạn tốc độ và danh tính?

Bộ giới hạn tốc độ lưu trong bộ nhớ nên chỉ đủ cho một instance; nhiều instance cần kho dùng chung như Redis (có ghi chú trong `apps/api/src/app.module.ts`). Danh tính là cookie ẩn danh: xóa cookie là mất lịch hẹn, không có đăng nhập, không có khôi phục. Hai điểm này được nêu trong `SECURITY.md` thay vì giấu đi.

### Câu 53. Vì sao mặc định chạy mock và đánh đổi là gì?

Mock cho phép chạy demo, CI và đánh giá mà không cần khóa API, không tốn tiền, kết quả lặp lại được. Đổi lại, NLU luật chỉ hiểu từ vựng cố định và câu trả lời mang tính mẫu, nên giao diện phải ghi nhãn rõ. Kiến trúc tách provider để thay bằng OpenAI hoặc Gemini chỉ bằng biến môi trường (`LLM_PROVIDER`), còn tool, cổng bằng chứng, guard và cổng xác nhận giữ nguyên.

### Câu 54. Nếu kho tri thức lớn hơn nhiều thì cần thay đổi gì?

Thêm chỉ mục HNSW từng phần theo mô hình (mẫu có trong migration), cân nhắc tăng độ sâu truy xuất lai, và xem lại bộ từ đồng nghĩa viết tay vì sẽ khó bảo trì. Cổng bằng chứng với ngưỡng `0.34`/`0.83` cần được hiệu chỉnh lại trên dữ liệu mới bằng bộ đánh giá truy xuất thay vì giữ nguyên. Nên cân nhắc thêm bước rerank và chia chunk theo token thật thay vì ký tự.

### Câu 55. Nếu đưa vào sản xuất thật, những gì còn thiếu?

Đây là bản demo **không dành cho dữ liệu y tế thật**. Cần thêm: xác thực và phân quyền thật, kho giới hạn tốc độ dùng chung, lịch chạy tự động cho tập lệnh lưu giữ, header CSP, tắt `ALLOW_FAILURE_SIMULATION`, quản lý bí mật chuyên dụng, quan sát hệ thống (log có cấu trúc, tracing), và rà soát pháp lý về dữ liệu y tế. Repo hiện không có tài nguyên đám mây nào; chỉ có `docker-compose.yml` chạy PostgreSQL + pgvector cục bộ.

### Câu 56. Nếu muốn thêm một tool mới, làm theo các bước nào?

(1) Thêm schema Zod nghiêm ngặt vào `ToolInputSchemas` và mô tả vào `DESCRIPTIONS`; (2) thêm bản cài đặt vào `IMPLEMENTATIONS`, gọi service trong `packages/domain` chứ không truy cập DB trực tiếp; (3) khai báo `TOOL_PERMISSIONS` với `effect` đúng và quyết định có lộ cho mô hình không; mọi tool ghi (write) phải đi qua giao thức prepare/confirm; (4) thêm nhãn trạng thái trong `STATUS_FOR_TOOL` và, nếu có thẻ mới, kiểu trong `apps/web/src/lib/chat-types.ts`; (5) thêm luật vào planner (`planner.ts`) cho chế độ mock, mẫu trả lời nếu là giao dịch, và ca kiểm thử/đánh giá trong `evaluations/datasets/agent.json`.
