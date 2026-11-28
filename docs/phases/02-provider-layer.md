# Phase 2 — Provider layer

## Mục tiêu

Làm cho `AgentLoop` không còn biết gì về 9router: provider tự lo hình dạng wire, tự retry khi
gateway từ chối, và báo lại bằng một event chuẩn. Cụ thể:

- normalize `stream: false` — cả shape Anthropic lẫn OpenAI `chat.completion` — thành đúng
  danh sách `TurnEvent` mà đường streaming sinh ra.
- retry 429/5xx có backoff, tôn trọng `retry-after`, có trần chờ.
- tách phần lắp event ra khỏi provider để provider mới chỉ cần viết một hàm dịch.
- siết cách ghép tool block với fragment JSON (`docs/phase1-architecture.md` §10.2).

Ràng buộc của người dùng trong phase này: **chỉ dùng combo `high`**;
`ag/claude-sonnet-4-6` đang cạn quota upstream. Gặp rate limit thì **đợi rồi gọi lại**, không
đổi model.

## Cái đã học

**1. Hai HTTP 503 giống nhau, quyết định ngược nhau.** Gateway bọc lỗi upstream vào 503:
quota hết là `[429] RESOURCE_EXHAUSTED`, model không tồn tại là `[404] ... is not found`.
Đọc mỗi status line thì cả hai đều "503, retry đi" — và retry cái 404 là đốt sạch quota để
đổi lấy đúng một câu trả lời. `providerErrorOf` vì thế đọc cả status được trích trong body,
rồi loại các ca vĩnh viễn bằng `isPermanent` (`not found`, `invalid`, `unauthorized`…).
Test dùng hai fixture thật `QUOTA_503_BODY` và `NOT_FOUND_503_BODY` để khoá lại cặp này.

**2. Chờ ít hơn server yêu cầu là tự chuốc thêm 429.** `retry-after` của gateway nói 95s;
trần mặc định 30s cắt nó xuống, thử lại, lại 503. Đã sửa hai chỗ: mặc định `maxDelayMs` lên
5 phút, và khi trần thật sự cắt một yêu cầu của server thì CLI in ra
`retrying in 8s (server asked for 27s)` — người dùng cần biết vì sao lần sau vẫn có thể hỏng.

**3. Không được jitter một yêu cầu của server.** Jitter sinh ra để nhiều client không đập vào
nhau cùng lúc; nó không có nghĩa khi server đã nói giờ. `delayFor` trả đúng `retryAfterMs`
(chỉ cắt trần, không cộng trừ ±50%). Test từng bắt được lỗi này: trả 983ms cho một yêu cầu
1000ms.

**4. `count_tokens` trả SSE chứ không phải JSON.** Endpoint nhận `POST` JSON nhưng body trả về
là `event: message_start` + `data: {"message":{"usage":{"input_tokens":N}}}`. Bản cũ
`response.json()` nằm trong `try/catch` nên luôn rơi về ước lượng `chars/4` — im lặng, không
log, không ai thấy. Giờ `parseTokenCount` đọc frame, và vẫn nhận JSON phẳng vì đó là hợp đồng
được document trên deployment khác.

**5. Cùng một gateway, hai shape cho `stream: false`.** `high` trả `anthropic.message`; model
route qua Gemini trả `openai chat.completion` với `tool_calls[].function.arguments` là **chuỗi
JSON**, đôi khi có `id` dạng `call_read_file_<timestamp>_0`, đôi khi không có `id` (sinh
`call_${index}`), đôi khi `name` rỗng (bỏ call đó thay vì gửi tool call vô danh lên model).
Normalize về `TurnEvent` — không phải về block — là điều làm loop không phải sửa một dòng nào.

**6. Event grammar phải nằm ở `core`, nơi định nghĩa `TurnEvent`.** Phase 1 lắp block ngay
trong `loop.ts`; Phase 2 cần đúng logic đó cho đường batch. Chép sang provider thì hai đường
sẽ trôi khỏi nhau. Nên `packages/core/src/events.ts` giữ `applyEvent` /
`finalizeToolInputs` / `blocksFromEvents`, và `packages/providers/src/blocks.ts` bị xoá.

**7. Ghép tool block với fragment theo thứ tự index, không theo vị trí block.** Provider có
thể đánh số lệch hoặc nhảy cóc; `fragmentFor` lấy index theo thứ tự *xuất hiện lần đầu* trong
`jsonByIndex`, nên block thứ n luôn nhận fragment thứ n dù số là 1, 2 hay 7. Đây là bản sửa
cho §10.2.

**8. Streaming vẫn phải là mặc định.** Đường batch đã chạy thật, nhưng nếu mặc định nó thì mất
khả năng thấy tham số tool đang hình thành, và `usage` mất ở một số route. `TurnMode` chỉ có
`"stream" | "complete"`, `complete` khi caller xin **và** provider khai
`capabilities.completeTurn` — xin `complete` từ provider chỉ-stream thì lặng lẽ dùng stream,
không nổ lúc 2 giờ sáng.

**9. Ai retry, ai quyết định.** Provider sở hữu HTTP nên nó sở hữu vòng retry; `core` sở hữu
policy (`withRetry`, `delayFor`). Provider báo từng lần chờ qua `request.onRetry` →
`LoopOptions.onRetry` → CLI in một dòng. Nhờ vậy test khẳng định được "chờ đúng 1000ms" mà
không cần đồng hồ thật, và provider khác dùng lại cùng policy miễn phí.

**10. Lỗi mạng không có status là retryable theo cấu trúc; 400 `invalid_request_error` thì
không.** Retry một request sai chỉ che bug và tốn round trip. `isRetryableStatus` phủ
408/409/425/429/5xx; lỗi không status (socket chết trước khi có reply) cũng đáng thử lại.

**11. Combo model không phải upstream.** `message_start` nói `deepseek-v4.1-flash` đã trả lời
`high`. Phát `model_info` để loop ghi `answeredBy`, CLI in `via deepseek-v4.1-flash`, và trace
đặt `summary.answeredBy`. Không có dòng đó thì usage của upstream bị ghi công cho `high`.

**12. Trace phải phân biệt "đã chờ" với "đã hỏng".** Trước đây một lần 503 rồi thành công vẫn
làm `summary.failed = true`. Giờ `http.retry` là record riêng (`http.retries[]`,
`summary.retries`), và một `http.response` 2xx xoá `error` của lần trước — retry thành công là
run xanh có ghi chú, không phải run đỏ.

**13. Cờ CLI không phải prompt.** `args.join(" ")` gửi nguyên `--complete` cho model như chữ
người dùng gõ. Lọc `--*` trước khi ghép one-shot. Lỗi chỉ lộ ra khi đọc `trace.json` thấy
prompt có tiền tố `--complete`.

**14. Đo thật (2026-11-28, chỉ `high`).**
| Điều | Kết quả |
|---|---|
| Hai tool song song trong một lượt | **Có.** Text ở index 0, `tool_use` ở 1 và 2, mỗi call giữ đúng `{path}` của mình (`SSE_PARALLEL_TOOL_USE`) |
| `stream: false` + tools trên `high` | `anthropic.message`, usage thật (`2296/42`, `estimated: false`) |
| `stream: false` trên route Gemini | `chat.completion`, `finish_reason: "tool_calls"` |
| `count_tokens` | SSE, `input_tokens: 37` cho `"hello world"` |
| Rate limit | 503 bọc `[429]`, `retry-after` + `(reset after 1m 44s)` |
| `ag/claude-sonnet-4-6` | Cạn quota upstream: `RESOURCE_EXHAUSTED`, reset 118h — lý do chỉ dùng `high` |

## Cái còn bí ẩn

- **Retry giữa stream.** Nếu stream đứt *sau khi* đã phát chữ, ta không retry: lặp lại sẽ nhân
  đôi nội dung. Hiện chỉ retry trước khi có byte nào (`http.retry` xảy ra trước `sse.frame`).
  Muốn retry giữa stream cần biết chắc upstream không tính token lần đứt — chưa đo.
- **Combo đổi upstream giữa session.** `high` route sang `deepseek-v4.1-flash` lần này; id
  `toolu_vrtx_…` (Anthropic) và `call_…` (OpenAI) cùng xuất hiện trong một phiên. Chưa biết
  gửi lại `tool_result` cho một id do upstream *khác* sinh ra có được chấp nhận không.
- **`retry-after` khi nào có, khi nào không.** Quota từ chối có header; một số 503 khác chỉ có
  text trong body. Chưa lập được bảng route ↔ header.
- **Ước lượng `chars/4` lệch bao nhiêu so với `count_tokens` thật.** Chỉ mới có một điểm đo
  (37 cho `"hello world"`). Phase 4 sẽ so trên history dài trước khi tin nó để quyết định
  compact.
- **`thinking` gửi lại kèm signature.** Vẫn như Phase 1: `high` phát thinking block không được
  yêu cầu, ta giữ nguyên trong history, chưa thử lượt dài xem gateway có kiểm tra không.
- **Tool call không có `id`.** Ta tự sinh `call_${index}`. Chưa đo xem upstream có chấp nhận
  id tự sinh khi trả `tool_result` hay không (mới kiểm ở mức normalize).

## Lệnh demo

```powershell
corepack pnpm install
corepack pnpm test             # 123 test, offline (AI_AGENT_TEST=1, fetch giả)
corepack pnpm typecheck
corepack pnpm lint

# Đường streaming (mặc định): thấy tham số tool hình thành
corepack pnpm agent "Read src/math.ts and tell me what the bug is"

# Đường batch: normalize shape non-streaming
corepack pnpm agent --complete "Read src/math.ts and tell me what the bug is"
$env:TURN_MODE="complete"; corepack pnpm agent "Read src/greet.ts"; Remove-Item Env:TURN_MODE

# Cả hai đường ghi cùng một dạng trace
$env:TRACE_FILE="trace-complete.json"
corepack pnpm agent --complete "Read src/math.ts and say what is wrong"
node -e "const t=require('./trace-complete.json'); console.log(t.summary.wire, t.summary.answeredBy, t.summary.retries)"

# Demo retry thật: ép chờ ngắn để thấy thông báo, rồi thấy nó bỏ cuộc gọn gàng
$env:MODEL="ag/claude-sonnet-4-6"; $env:RETRY_MAX_WAIT_S="8"; $env:RETRY_ATTEMPTS="2"
corepack pnpm agent "Say hi."
# rate limited — HTTP 503, retrying in 8s (server asked for 27s) (attempt 2/2)
# run failed — gave up after 2 attempts: ...
Remove-Item Env:MODEL, Env:RETRY_MAX_WAIT_S, Env:RETRY_ATTEMPTS

# Sửa bug thật bằng combo high
corepack pnpm agent "Fix the bug in src/math.ts so all tests pass. Read the file first."
cd sandbox; node --test; cd ..   # 3/3 pass
```

> `RETRY_MAX_WAIT_S` là trần chờ mỗi lần thử; `RETRY_ATTEMPTS` là tổng số lần.
> Để `RETRY_MAX_WAIT_S=0` nếu muốn hỏng nhanh thay vì đợi.