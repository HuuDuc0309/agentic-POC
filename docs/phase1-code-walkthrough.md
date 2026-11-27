# Phase 1 — Đọc hiểu code: luồng, từng file, cách trace

> Tài liệu cho người mới, cùng kiểu với `docs/phase0-tong-hop.md`.
> Mục tiêu: đọc xong bạn biết **code nào làm gì**, **một câu lệnh đi qua những tầng nào**,
> và **khi sai thì xem ở đâu**.

---

## Phần 1. Phase 1 thêm gì so với Phase 0

Phase 0 chỉ có **hợp đồng** (interface) và dữ liệu mẫu, chưa có gì chạy.
Phase 1 lấp đầy khoảng trống đó:

```
TRƯỚC (Phase 0)                      SAU (Phase 1)
─────────────────                    ──────────────────────────────
cli → in config                      cli → loop → provider → HTTP → model
core: chỉ có type                    core: có AgentLoop thật
providers: chỉ có fixture            providers: SSE parser + 9router + fake
tools: chưa có                       tools: read_file, write_file
test: 3                               test: 41
```

Toàn bộ đường đi của một câu lệnh:

```
gõ lệnh
  → main.ts          (CLI: đọc .env, dựng loop)
  → AgentLoop.run    (vòng lặp)
  → NineRouterProvider.streamTurn   (gọi HTTP, POST /v1/messages)
  → readBody          (ReadableStream → từng cục bytes)
  → parseSseStream    (bytes → chữ → SSE frame)
  → anthropicEvents   (frame → TurnEvent)
  → AgentLoop         (TurnEvent → block → gọi tool → lặp lại)
  → màn hình
```

Mỗi mũi tên là một file. Đọc theo đúng thứ tự này sẽ dễ nhất.

---

## Phần 2. Bản đồ file mới

| File | Tầng | Làm gì (một câu) | Test |
|---|---|---|---|
| `packages/providers/src/sse.ts` | wire | Biến luồng bytes thành các "khung" SSE hoàn chỉnh | `sse.test.ts` |
| `packages/providers/src/anthropic.ts` | wire | Dịch khung SSE thành sự kiện chuẩn `TurnEvent` | `anthropic.test.ts` |
| `packages/providers/src/nineRouter.ts` | network | Gọi HTTP tới 9router, đọc stream, đếm token | — (cần mạng) |
| `packages/providers/src/fake.ts` | test | Provider giả, trả kịch bản dựng sẵn | — |
| `packages/providers/src/fixtures/captures.ts` | test | 5 mẫu ghi thật từ gateway | `sse.test.ts` |
| `packages/core/src/loop.ts` | logic | Vòng lặp agent: hỏi model → chạy tool → hỏi lại | `loop.test.ts` |
| `apps/cli/src/tools.ts` | tool | `read_file`, `write_file` + chặn thoát sandbox | `tools.test.ts` |
| `apps/cli/src/main.ts` | UI | CLI one-shot và REPL, in màu, giữ history | — (chạy tay) |
| `apps/cli/src/trace.ts` | debug | In khung SSE thô + `TurnEvent` cạnh nhau | — (chạy tay) |

Chia tầng như vậy để khi hỏng, bạn biết hỏng ở tầng nào:

| Triệu chứng | Tầng nghi ngờ |
|---|---|
| Treo mãi, không ra chữ | network (`nineRouter`) hoặc loop không nhận `stop` |
| Ra chữ bị lỗi font/emoji | `sse.ts` (TextDecoder) |
| `JSON.parse` lỗi, tool nhận `{}` | `loop.ts` (nối fragment) hoặc `anthropic.ts` |
| Tool trả sai đường dẫn | `tools.ts` (path jail) |
| Model trả lời "unknown tool" | `main.ts` (quên truyền tool) |

---

## Phần 3. Luồng hoạt động — đi từng bước với ví dụ thật

Giả sử bạn chạy:

```powershell
corepack pnpm agent "Fix the bug in src/math.ts"
```

### Bước 0 — `main.ts` chuẩn bị

`main.ts:45` làm 4 việc:

1. Đọc `.env` (qua `tsx --env-file=.env`) lấy `NINE_ROUTER_BASE_URL`, `NINE_ROUTER_KEY`, `MODEL`.
2. `ensureSandbox()` xoá `sandbox/` và copy lại từ `fixtures/sample-repo/`.
   > ⚠️ **Mỗi lần chạy agent, sandbox bị reset.** Đây là chủ ý: để eval luôn bắt đầu từ
   > trạng thái đã biết. Nhưng nếu bạn đang sửa tay trong `sandbox/`, chạy agent sẽ xoá mất.
3. Dựng `NineRouterProvider` và `AgentLoop`, truyền 2 tool.
4. Nếu có tham số dòng lệnh → chạy một lượt rồi thoát. Không có → vào REPL.

### Bước 1 — `AgentLoop.run` dựng request

`loop.ts:153`

```ts
const messages = [...history, { role: "user", content: userText }];
const toolSpecs = tools.map(({ name, description, inputSchema }) => ({ ... }));
```

`toolSpecs` là **bản mô tả tool gửi cho model** (tên + mô tả + JSON Schema tham số).
Model đọc phần này để biết mình có tool gì. Đây là lý do `description` trong `tools.ts`
phải rõ ràng — nó là "hướng dẫn sử dụng" cho model, không phải comment cho người.

### Bước 2 — gọi HTTP

`NineRouterProvider.streamTurn` (`nineRouter.ts:59`) dựng body:

```json
{
  "model": "ag/claude-sonnet-4-6",
  "system": "You are a coding agent...",
  "messages": [...],
  "tools": [...],
  "max_tokens": 2048,
  "stream": true
}
```

Gửi tới `POST {baseUrl}/v1/messages` với header `x-api-key`, `anthropic-version`.
Nếu status không phải 2xx → đọc body lỗi rồi throw (gateway đặt lý do thật trong body,
không phải status line).

### Bước 3 — bytes thành chữ

`readBody` (`sse.ts:168`) bọc `response.body` (một `ReadableStream`) thành vòng lặp
`for await` cho ra từng `Uint8Array`.

`parseSseStream` (`sse.ts:153`) nhận từng cục bytes, dùng
`TextDecoder("utf-8").decode(chunk, { stream: true })` để biến thành chữ.

**Tại sao cần `{ stream: true }`?** Vì một ký tự tiếng Việt hoặc emoji chiếm nhiều byte
và có thể bị cắt đôi giữa hai cục. Không có `stream: true` thì nửa sau bị giải mã thành
ký tự rác.

### Bước 4 — chữ thành khung SSE

`SseDecoder.push` (`sse.ts:43`) gom chữ vào `buffer`, rồi cắt theo dòng.

Dữ liệu thật trông thế này:

```
event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"I"}}

```

Ba điểm cần nhớ:

- Dòng trống (`""`) là **dấu kết thúc khung**, không phải mỗi dòng `data:`.
- Dòng bắt đầu bằng `:` là comment/keep-alive → bỏ qua.
- Nếu cục dữ liệu dừng giữa dòng, phần dư **ở lại buffer** chờ cục sau.

Kết quả là một `SseFrame`:

```ts
{ event: "content_block_delta", data: '{"type":"content_block_delta",...}' }
```

### Bước 5 — khung thành sự kiện

`anthropicEvents` (`anthropic.ts:59`) đọc từng khung, `JSON.parse` phần `data`, rồi
dịch sang `TurnEvent` của repo:

| Khung wire | `TurnEvent` |
|---|---|
| `text_delta` | `{ type: "text_delta", text }` |
| `thinking_delta` | `{ type: "thinking_delta", thinking }` |
| `content_block_start` + `tool_use` | `{ type: "tool_use_start", index, id, name }` |
| `input_json_delta` | `{ type: "tool_use_delta", index, partialJson }` |
| `message_delta` + usage | `{ type: "usage", inputTokens, outputTokens, estimated }` |
| `message_delta` + stop_reason | `{ type: "stop", reason }` |

Hai chi tiết dễ bỏ sót:

- `usage` **chỉ có trên `message_delta`**. `message_start` báo `input_tokens: 0` —
  đọc ở đó là luôn ra 0.
- `message_stop` là **lưới an toàn**: nếu upstream quên `message_delta`, vẫn phát
  `stop: "other"`. Không có nó, loop sẽ chờ mãi.

### Bước 6 — sự kiện thành block (trong loop)

`applyEvent` (`loop.ts:82`) gom các delta lại thành block:

```
text_delta "I"     → block { type: "text", text: "I" }
text_delta "'ll"   → cùng block, text thành "I'll"
tool_use_start     → block { type: "tool_use", id: "toolu_...", name: "read_file", input: {} }
tool_use_delta     → cộng dồn JSON theo index, CHƯA parse
usage / stop       → không đụng block
```

**Điểm quan trọng nhất của cả Phase 1:** JSON tham số tool đến **từng mẩu**, không bao
giờ là JSON hợp lệ cho đến mẩu cuối:

```
'{"path":'  →  '"src/math.ts"'  →  '}'
```

Nên ta cộng dồn vào `Map<index, string>`, đến khi stream xong mới `JSON.parse`
(`finalizeToolInputs`, `loop.ts:116`). Parse ngay từng mẩu → lỗi 100%.

Vì sao phải theo `index`? Vì một lượt có thể có nhiều block: `thinking` ở index 0,
`tool_use` ở index 1. Nếu theo thứ tự "block thứ mấy" thay vì index, tham số sẽ bị
gắn nhầm tool.

### Bước 7 — quyết định: dừng hay chạy tool

`loop.ts:192`

```ts
if (stopReason !== "tool_use" || toolCalls.length === 0) {
  return { messages, text, stopReason, turns, usage };   // xong
}
```

Nếu model dừng vì `tool_use`, ta chạy từng tool (`runTool`, `loop.ts:206`), gom kết quả
thành `tool_result`, nhét vào một message `role: "user"`, rồi **lặp lại từ bước 1**.

Lý do kết quả tool phải nằm trong message `role: "user"`: đó là quy ước của Anthropic
Messages API. Model trả lời assistant, ta "nói lại" kết quả với tư cách user.

### Bước 8 — vòng lặp kết thúc

Có 3 cách kết thúc:

| Cách | Khi nào | Kết quả |
|---|---|---|
| Bình thường | `stop` không phải `tool_use` | trả `LoopResult` |
| `LoopLimitError` | quá `maxTurns` (mặc định 20) lần gọi provider | throw |
| Throw từ provider | mạng lỗi, 401, gateway trả `error` frame | throw ra CLI |

### Toàn cảnh một lượt thật

```
Bạn: Fix the bug in src/math.ts
  ↓ provider call #1
  ← text: "I'll start by reading the file."
  ← tool_use: read_file { path: "src/math.ts" }   (stop_reason = tool_use)
  ↓ chạy read_file
  → tool_result: "/** Adds two numbers. Intentionally buggy... */"
  ↓ provider call #2
  ← tool_use: write_file { path: "src/math.ts", content: "..." }
  ↓ chạy write_file
  → tool_result: "wrote 94 chars to src/math.ts"
  ↓ provider call #3
  ← text: "Fixed. The branch returned a - b..."   (stop_reason = end_turn)
  ↓ xong
```

`turns: 3` trong `LoopResult` chính là số provider call.

---

## Phần 4. Từng file làm gì — giải thích chi tiết

### 4.1. `packages/providers/src/sse.ts` — bộ giải mã SSE

Đây là file "khó" nhất về mặt kỹ thuật, nhưng chỉ có 3 ý.

**(a) `SseDecoder` là máy trạng thái, không phải hàm thuần.**

```ts
const decoder = new SseDecoder();
decoder.push("event: message_start\nda");   // → []
decoder.push('ta: {...}\n\n');              // → [frame]
```

Nó giữ 2 thứ giữa các lần gọi:
- `buffer`: chữ chưa cắt hết thành dòng
- `pending`: các field đã đọc được của khung đang dở (`event`, `data[]`, `id`, `retry`)

Tách khỏi `parseSseStream` để test có thể "đẩy từng ký tự một" mà không cần server.

**(b) `extractLine` — chỗ dễ viết sai nhất** (`sse.ts:77`)

```ts
if (ch === "\r") {
  if (i === this.buffer.length - 1) return null;   // ← dòng này quan trọng
  ...
}
```

Nếu `\r` nằm ở **cuối** buffer, ta **không thể biết** nó là xuống dòng kiểu cũ (`\r`)
hay nửa đầu của `\r\n`. Nên phải giữ lại chờ cục sau. Đây là bug kinh điển: bỏ dòng đó
thì test đọc-cả-khối xanh, chạy thật thỉnh thoảng sai.

Test tương ứng: `"a trailing CR is held back: it may be half of CRLF"`.

**(c) `flush()` — kết thúc stream** (`sse.ts:57`)

Server có thể không gửi dòng trống cuối. `flush` xả nốt dòng treo và khung còn chờ.
Nếu không gọi `flush`, khung cuối có thể bị mất.

**Cách test nó:** `sse.test.ts` có test "chia 1 ký tự một" cho cả 5 fixture, so với
đọc cả khối. Hai kết quả phải **giống hệt**. Đó là bằng chứng buffer đúng.

### 4.2. `packages/providers/src/anthropic.ts` — dịch nghĩa

File này **không** giữ trạng thái phức tạp. Nó chỉ:

1. Bỏ qua `event: ping` và khung rỗng.
2. Nếu `data` chứa `{"type":"error"}` → throw (xem `errorOf`, dòng 44).
3. Nếu JSON hỏng → **bỏ qua khung đó**, không giết cả lượt.
4. Map từng loại sang `TurnEvent`.

Chỗ đáng chú ý: **nó không nối fragment JSON**. Nó chuyển tiếp `partialJson` nguyên
xi. Việc nối là của loop, vì chỉ loop biết block index nào đang mở trong tổng thể.
Đây là ví dụ của nguyên tắc "mỗi tầng chỉ biết việc của mình".

### 4.3. `packages/providers/src/nineRouter.ts` — tầng mạng

Ba việc:

1. **Dựng body** đúng hình dạng Anthropic API (snake_case: `max_tokens`, `input_schema`).
2. **Xử lý lỗi HTTP** đọc body để lấy lý do thật.
3. **`countTokens`**: gọi `/v1/messages/count_tokens`; nếu lỗi → ước lượng `chars/4`.

`fetchImpl` được inject qua constructor để test có thể truyền fetch giả. Đây là kỹ thuật
nhỏ nhưng quan trọng: code gọi mạng vẫn test được nếu không tự gọi `fetch` toàn cục.

`roughTokenEstimate` (`nineRouter.ts:134`) cố tình thô. Nó chỉ dùng để quyết định
**khi nào** nén lịch sử ở Phase 4; ước lượng cao thì nén sớm — sai về phía an toàn.

### 4.4. `packages/providers/src/fake.ts` — provider giả

```ts
const provider = new FakeProvider([
  [ /* sự kiện của lượt 1 */ ],
  [ /* sự kiện của lượt 2 */ ],
]);
```

Mỗi lần `streamTurn` được gọi, nó lấy mảng tiếp theo và `yield` từng sự kiện.
Nó cũng lưu `requests` để test kiểm tra "loop đã gửi cái gì đi".

Đây là lý do `core` không được import `providers`: provider giả cho phép test loop
**không cần mạng, không cần key**. (Trong `loop.test.ts` tôi còn viết một bản fake
riêng ngay trong file test, để chứng minh `core` không phụ thuộc `providers`.)

### 4.5. `packages/core/src/loop.ts` — trái tim

Đọc theo thứ tự: `run` → `applyEvent` → `finalizeToolInputs` → `runTool`.

**(a) `run` là một `while`** (`loop.ts:166`)

```ts
while (turns < maxTurns) {
  // 1. gọi provider, đọc hết event
  // 2. ghép assistant message, push vào messages
  // 3. nếu không phải tool_use → return
  // 4. chạy tool, push tool_result, lặp
}
```

**(b) Vì sao dùng callback `onEvent` chứ không trả về generator?**

Vì CLI cần in chữ **ngay khi nó đến**. Nếu `run` trả generator, caller phải tự điều
khiển vòng lặp và không thể vừa in vừa chờ tool. Callback cho phép loop tự quyết định
nhịp, còn caller chỉ quan sát.

**(c) Tool lỗi không làm sập lượt** (`loop.ts:206`)

Ba loại lỗi, cùng một cách xử lý — trả `tool_result` với `is_error: true`:

| Lỗi | Nội dung trả cho model |
|---|---|
| Tool không tồn tại | `Unknown tool "x". Available: read_file, write_file` |
| Tool throw exception | `Tool "x" threw: <message>` |
| Tool trả `{ isError: true }` | nội dung tool tự viết |

Model đọc lỗi rồi thử lại. Nếu ta throw, một lần gọi sai tên tool sẽ giết cả session.

**(d) `history` được copy, không sửa** (`loop.ts:156`)

```ts
const messages = [...history, { role: "user", content: userText }];
```

Caller giữ mảng gốc; lượt hỏng không làm bẩn lịch sử. Test "the caller's history array
is not mutated" canh điều này.

**(e) `maxTurns` là phanh** — model không bao giờ ngừng gọi tool là chuyện có thật.
Không có phanh thì treo vô hạn.

### 4.6. `apps/cli/src/tools.ts` — hai tool và hàng rào

**(a) `resolveInside`** (`tools.ts:17`)

```ts
if (target !== root && !target.startsWith(root + sep)) throw ...
```

Kiểm `root + sep` chứ không phải `root`: nếu chỉ kiểm `startsWith(root)`, đường dẫn
`/tmp/sandbox-evil` sẽ lọt qua vì nó bắt đầu bằng `/tmp/sandbox`.

**(b) Validate nằm trong `try`** (`tools.ts:37`)

```ts
try {
  const content = await readFile(resolveInside(ctx.cwd, pathOf(input)), "utf8");
  return { content };
} catch (error) {
  return { content: `cannot read: ${messageOf(error)}`, isError: true };
}
```

`pathOf` throw khi model gửi `path: 42`. Nếu để ngoài `try`, exception bay thẳng lên
loop và biến thành "tool threw" — vẫn sống, nhưng thông báo mơ hồ hơn. Để trong `try`
thì model nhận đúng lý do: `missing required string field "path"`.

**(c) `inputSchema` là JSON Schema, không phải zod**

Đó là thứ đi trên dây. Phase 3 sẽ thêm cầu nối zod → JSON Schema.

### 4.7. `apps/cli/src/main.ts` — cửa vào

**(a) `SYSTEM` prompt** (dòng 36) — dạy model quy tắc: đọc trước khi sửa, path tương
đối, không bịa nội dung. Prompt là một phần của "lập trình" agent, không phải trang trí.

**(b) `onEvent` / `onToolStart` / `onToolEnd`** — toàn bộ phần hiển thị nằm ở đây.
Loop không biết gì về màu sắc hay `console.log`. Đây là lý do CLI mỏng và loop test được.

**(c) REPL dùng `for await (const line of rl)`** (dòng 95)

Không dùng `rl.question()`. Lý do đã gặp thật: khi stdin là pipe (test, `echo ... |`),
`question()` ném `ERR_USE_AFTER_CLOSE` và **dòng thứ hai đã buffer bị mất**. `for await`
kết thúc sạch khi gặp EOF và xử lý đủ mọi dòng.

**(d) `runTurn` in dòng usage** (dòng 116)

```
[2856 in / 64 out (estimated)]
```

`estimated` xuất hiện khi gateway tự đoán. Không bao giờ giấu cờ này — nếu giấu, bạn
sẽ tin một con số không đáng tin.

---

## Phần 5. Cách trace — xem cái gì đang xảy ra

Có 5 mức trace, từ thô đến sâu. Trong thực tế 95% lỗi chỉ cần mức 1 và mức 3.

### Mức 1 — Đọc output của CLI (đủ 90% trường hợp)

```
I'll start by reading the file.          ← text_delta, in dần ra
→ read_file src/math.ts                  ← onToolStart (chữ xanh)
✓ /** Adds two numbers. Intentionally...  ← onToolEnd thành công (✓ xanh)
✗ cannot read: ENOENT ...                ← onToolEnd lỗi (✗ đỏ)
[2707 in / 88 out (estimated)]           ← runTurn, từ event usage
```

Cách đọc:
- Không có `→` nào → model không gọi tool. Kiểm `description` của tool và prompt.
- Có `→` nhưng không có `✓`/`✗` → tool treo.
- `✗ Unknown tool "x". Available: ...` → model gọi tên sai; xem `tools` truyền vào loop.
- Không có dòng `[...]` → stream không có `message_delta`; xem `anthropic.ts`.

### Mức 2 — Xem model nghĩ gì (thinking)

```powershell
$env:SHOW_THINKING="1"; corepack pnpm agent "Read src/greet.ts"; Remove-Item Env:\SHOW_THINKING
```

Chỉ có tác dụng với model combo như `high`. Chữ xám là `thinking_delta` — bình thường
bị bỏ, chỉ hiện khi bật cờ.

### Mức 3 — Xem wire thật: `pnpm trace` (khuyên dùng)

Lệnh này in **cả hai tầng** cạnh nhau, nên bạn thấy ngay frame gốc và event đã chuẩn hoá:

```powershell
corepack pnpm trace "Say exactly: pong"              # cả hai
corepack pnpm trace "Say exactly: pong" frames       # chỉ khung SSE thô
corepack pnpm trace "Read src/math.ts" events        # chỉ TurnEvent + tool call
```

Output `frames` (in từ `apps/cli/src/trace.ts`):

```
# 1  event=message_start
    data={"type":"message_start","message":{...}}

# 3  event=content_block_delta
    data={"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"p"}}
...
total frames: 6
```

Output `events`:

```
{"type":"tool_use_start","index":0,"id":"toolu_...","name":"read_file"}
{"type":"tool_use_delta","index":0,"partialJson":"{\"path\":\"src/math.ts\"}"}
{"type":"usage","inputTokens":2322,"outputTokens":273,"estimated":true}
{"type":"stop","reason":"end_turn"}
  → running tool read_file {"path":"src/math.ts"}
  ← result: /** Adds two numbers. Intentionally buggy...
events: 105  turns: 2  stop: end_turn
```

Ba câu hỏi nó trả lời ngay:
- **Gateway gửi gì?** → `frames`. Đối chiếu với `captures.ts`; nếu khác, đó là lý do
  parser hỏng, không phải parser sai.
- **Loop tiêu thụ gì?** → `events`. Nếu `tool_use_delta` không có mà vẫn có
  `tool_use_start`, tham số sẽ rỗng và đó là manh mối.
- **Ai trả `stop` sai?** → thấy `stop` đến từ `message_delta` hay từ lưới an toàn
  `message_stop`.

Ghi chú: `trace` chạy tool trong `sandbox/` giống CLI, nên path trong prompt phải
tương đối với `sandbox/` (`src/math.ts`, không phải `apps/...`).

### Mức 3b — curl trần (khi muốn thấy đúng byte thô)

Nếu cần chắc chắn không có tầng nào của mình xen vào, gọi thẳng bằng curl. Lưu ý: biến
`NINE_ROUTER_*` chỉ có trong `.env`, **không có** trong shell, nên phải truyền tay:

```powershell
$u = "http://160.187.229.104:20128"
$k = (Get-Content .env | Select-String '^NINE_ROUTER_KEY=').ToString().Split('=',2)[1]
curl.exe -N "$u/v1/messages" -H "content-type: application/json" -H "x-api-key: $k" `
  -H "anthropic-version: 2023-06-01" `
  --data-raw '{\"model\":\"ag/claude-sonnet-4-6\",\"max_tokens\":50,\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}'
```

`-N` tắt buffer để thấy từng khung ngay khi đến.

### Mức 4 — Đọc test như tài liệu

Test không chỉ để bắt lỗi; chúng là **đặc tả chạy được**. Muốn biết `SseDecoder` xử lý
CRLF thế nào, đọc `sse.test.ts` nhanh hơn đọc code:

| Test | Chứng minh điều gì |
|---|---|
| `decoder is chunk-boundary agnostic` (5 test) | cùng fixture, đọc cả khối và chia 1 ký tự cho kết quả giống nhau |
| `a trailing CR is held back` | `\r` cuối buffer không bị cắt sớm |
| `flush emits a trailing frame` | khung cuối không có dòng trống vẫn ra |
| `text-only turn yields deltas, usage, and a stop` | usage lấy từ `message_delta` |
| `combo model: thinking is surfaced, not swallowed` | index 1 được theo dõi đúng |
| `an error frame throws instead of ending silently` | error frame không bị nuốt |
| `fragments are joined and parsed before the tool runs` | nối JSON trước khi chạy tool |
| `two tool blocks in one turn keep their own input` | index → đúng tool |
| `a throwing tool becomes an is_error result` | tool lỗi không sập lượt |
| `the caller's history array is not mutated` | history không bị sửa |
| `a model that never stops is cut off at maxTurns` | phanh hoạt động |
| `a model-supplied path cannot escape the sandbox` | path jail |

Chạy một test cụ thể:

```powershell
npx vitest run packages/providers/src/sse.test.ts
npx vitest run -t "trailing CR"
```

### Mức 5 — Chèn log tạm

Muốn thấy **mọi** `TurnEvent` như loop thấy, sửa tạm `main.ts`:

```ts
onEvent: (event) => {
  console.error("[event]", JSON.stringify(event));   // ← thêm dòng này
  ...
}
```

In ra `stderr` để không lẫn với câu trả lời của model trên `stdout`. Nhớ gỡ sau khi xong.

Muốn xem loop gửi gì đi (đầy đủ messages), chèn ngay trước `provider.streamTurn` trong
`loop.ts`. Hoặc dùng `FakeProvider` trong một test nhỏ — nó có sẵn `requests` lưu lại.

---

## Phần 6. Cách đọc repo này (thứ tự cho người mới)

Đừng đọc từ `sse.ts`. Đọc theo chiều **dữ liệu chảy**:

```
1. packages/core/src/provider.ts     ← hợp đồng: có những event gì (15 phút)
2. packages/core/src/tools.ts        ← hợp đồng: tool là gì
3. apps/cli/src/main.ts              ← nơi mọi thứ được lắp lại, đọc trước khi vào loop
4. packages/core/src/loop.ts         ← vòng lặp; đọc run() rồi applyEvent()
5. packages/providers/src/sse.ts     ← chỉ khi tò mò cách cắt khung
6. packages/providers/src/anthropic.ts  ← bảng map ở Phần 3 Bước 5
7. apps/cli/src/tools.ts             ← đơn giản, đọc lúc nào cũng được
```

Với mỗi file, hỏi 4 câu:

1. **Input là gì, output là gì?** (ví dụ: `SseDecoder.push: string → SseFrame[]`)
2. **Nó giữ trạng thái gì giữa các lần gọi?** (buffer, pending, history)
3. **Nếu tôi xoá file này, ai sẽ gãy?** (đọc import)
4. **Test nào canh nó?** (tên file `.test.ts` cùng thư mục)

Câu 3 rất hữu ích để hiểu ranh giới kiến trúc. Ví dụ, grep `from "@ai-agent/providers"`
trong `packages/core/src` phải ra **rỗng** — đó là ranh giới Phase 0 đang dạy.

---

## Phần 7. Những lỗi hay gặp và cách nhận ra

| Triệu chứng | Nguyên nhân thường gặp | Xem ở |
|---|---|---|
| Tool nhận `input: {}` dù model có gửi tham số | Parse JSON từng fragment thay vì nối | `loop.ts` `finalizeToolInputs` |
| Hai tool bị lẫn tham số của nhau | Ghép theo thứ tự block thay vì `index` | `loop.ts` `draft.jsonByIndex` |
| Chữ tiếng Việt/emoji bị `` | `TextDecoder` thiếu `{ stream: true }` | `sse.ts` `parseSseStream` |
| Thỉnh thoảng mất một khung | Không giữ phần dư trong buffer | `sse.ts` `extractLine` |
| Mất khung cuối cùng | Không gọi `flush()` | `sse.ts` `parseSseStream` |
| Treo mãi không kết thúc | Stream không có `stop` event | `anthropic.ts` nhánh `message_stop` |
| `usage` luôn 0 | Đọc từ `message_start` | `anthropic.ts` |
| `401` / `API key required` | Thiếu `x-api-key` hoặc key sai | `.env`, `nineRouter.ts` |
| REPL crash `ERR_USE_AFTER_CLOSE` | Dùng `rl.question()` với stdin pipe | `main.ts` dòng 95 |
| Model bảo "unknown tool" | `tools` truyền vào loop không khớp tên | `main.ts` dòng 60 |
| `path escapes the sandbox` | Model gửi `../` hoặc đường dẫn tuyệt đối | `tools.ts` `resolveInside` |

---

## Phần 8. Lệnh dùng hằng ngày

```powershell
# Lưu ý: máy này chưa enable được corepack shim (cần admin),
# nên dùng `corepack pnpm ...` thay vì `pnpm ...`.

corepack pnpm install
corepack pnpm test                  # 41 test, offline, không cần key
corepack pnpm typecheck             # tsc --build
corepack pnpm lint                  # biome
corepack pnpm sandbox:reset         # đưa sandbox về trạng thái hỏng sẵn
corepack pnpm trace "Read src/math.ts"   # in frame thô + TurnEvent để debug

# Chạy agent (cần .env)
corepack pnpm agent "Read src/math.ts and explain the bug"
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass"
cd sandbox; node --test; cd ..      # kỳ vọng 3/3 pass sau khi sửa

# REPL
corepack pnpm agent                 # gõ /exit để thoát
"Read src/math.ts`nNow fix it`n/exit" | corepack pnpm agent   # dạng pipe

# Model khác
$env:MODEL="high"; corepack pnpm agent "Read src/greet.ts"; Remove-Item Env:\MODEL

# Test một file
npx vitest run packages/core/src/loop.test.ts
```

---

## Phần 9. Checklist: bạn đã hiểu Phase 1 chưa?

Tự trả lời, không nhìn code:

- [ ] Vì sao `SseDecoder` phải giữ `buffer` giữa các lần `push`?
- [ ] Vì sao `\r` ở cuối buffer không thể cắt ngay?
- [ ] Vì sao `usage` phải đọc ở `message_delta`, không phải `message_start`?
- [ ] Vì sao JSON tham số tool phải nối theo `index`, rồi mới parse?
- [ ] Vì sao `tool_result` nằm trong message `role: "user"`?
- [ ] Vì sao tool lỗi phải trả `is_error` thay vì throw?
- [ ] Vì sao path jail kiểm `root + sep` chứ không phải `root`?
- [ ] Vì sao `core` không được import `@ai-agent/providers`?
- [ ] `LoopResult.turns` đếm cái gì?
- [ ] `maxTurns` bảo vệ chống điều gì?

Nếu trả lời được cả 10, bạn sẵn sàng cho Phase 2 (provider layer): chuẩn hoá thêm
đường `stream: false` kiểu OpenAI, retry khi lỗi, và tách phần normalize ra khỏi
`nineRouter.ts` để cắm được provider mới mà không sửa loop.