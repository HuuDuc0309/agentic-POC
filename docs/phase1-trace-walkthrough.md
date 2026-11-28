# Một lượt agent nhìn từ trace.json — từng bước

> Tài liệu này mổ một trace thật (2 lượt gọi model, 2 lần đọc file) để trả lời:
> **gửi lên cái gì → prompt trông thế nào → AI thấy gì → AI làm gì → kết quả ra sao →
> loop lại thế nào.** Đọc kèm `docs/phase1-trace-json.md` (mô tả cấu trúc file).

---

## Phần 0. Bức tranh lớn trước khi vào chi tiết

```
   BẠN                    CHƯƠNG TRÌNH                  MODEL (qua 9router)
    │                          │                              │
    │ "đọc math.ts..."         │                              │
    ├─────────────────────────►│                              │
    │                          │ ① dựng prompt                │
    │                          ├─────────────────────────────►│
    │                          │                              │ ② đọc prompt
    │                          │◄─────────────────────────────┤
    │                          │ ③ "tôi cần đọc 2 file"       │
    │                          │                              │
    │                          │ ④ chạy read_file 2 lần       │
    │                          │   (model KHÔNG tự chạy —     │
    │                          │    chương trình chạy)        │
    │                          │                              │
    │                          │ ⑤ ghép kết quả vào prompt    │
    │                          ├─────────────────────────────►│
    │                          │                              │ ⑥ đọc lại toàn bộ
    │                          │◄─────────────────────────────┤
    │                          │ ⑦ "bug ở dòng 3..."          │
    │◄─────────────────────────┤                              │
```

Hai điều dễ hiểu sai:

1. **Model không có quyền truy cập file, mạng, hay máy bạn.** Nó chỉ sinh ra *văn bản*
   nói rằng "hãy gọi read_file với tham số này". Chương trình của bạn mới là bên thực thi.
2. **Model không nhớ gì giữa các lượt.** Mỗi lần gọi là một lần gửi **toàn bộ** cuộc hội
   thoại. "Trí nhớ" chỉ là mảng `messages` mà bạn gửi lại. Đây là điểm quan trọng nhất —
   Phần 3 và Phần 5 sẽ chứng minh bằng dữ liệu thật.

---

## Phần 1. Prompt được xây từ đâu

Khi bạn gõ:

```powershell
corepack pnpm agent "Read src/math.ts and test/math.test.ts. Then tell me which test fails and why."
```

Code dựng 4 mảnh, xem ở `apps/cli/src/main.ts` và `packages/core/src/loop.ts`:

| Mảnh | Lấy từ đâu | Vai trò |
|---|---|---|
| `system` | hằng `SYSTEM` trong `main.ts` | luật chơi cố định, gửi mọi lượt |
| `messages` | `[{ role: "user", content: <câu bạn gõ> }]` | cuộc hội thoại |
| `tools` | object `Tool` truyền vào loop | danh sách tool model được phép xin |
| `model`, `max_tokens` | `.env` | model nào, trả lời dài tối đa bao nhiêu |

### `system` — thứ bạn không gõ nhưng model luôn đọc

```
You are a coding agent working inside a small sandbox repository.
Use read_file to inspect a file before editing it. Use write_file to save changes.
Paths are relative to the sandbox root. Never invent file contents.
When the task is done, reply with a short summary and stop calling tools.
```

Bốn câu này là "lập trình bằng lời". Chúng giải thích:
- bạn là ai (agent sửa code),
- có tool gì và khi nào dùng,
- đường dẫn tính từ đâu,
- **khi nào dừng** (câu cuối — không có nó, agent hay gọi tool mãi).

### `tools` — danh sách "đồ nghề" model được xin

Mỗi tool gửi kèm tên, mô tả, và JSON Schema tham số. Model **đọc mô tả** để biết khi nào
gọi. Đây là lý do `description` trong `tools.ts` phải viết rõ — nó là hướng dẫn cho model,
không phải comment cho người đọc.

```json
{
  "name": "read_file",
  "description": "Read a UTF-8 text file. Path is relative to the sandbox root.",
  "input_schema": {
    "type": "object",
    "properties": { "path": { "type": "string", "description": "Relative path, e.g. src/index.ts" } },
    "required": ["path"]
  }
}
```

---

## Phần 2. Payload thật gửi đi ở lượt 1

Đây là nội dung **nguyên văn** trong `trace.json → turns[0].request`:

```json
{
  "model": "high",
  "maxTokens": 2048,
  "system": "You are a coding agent working inside a small sandbox repository.\nUse read_file...",
  "messages": [
    {
      "role": "user",
      "content": "Read src/math.ts and test/math.test.ts. Then tell me which test fails and why."
    }
  ],
  "tools": ["read_file", "write_file"]
}
```

Đối chiếu với HTTP thật (`turns[0].http`):

```
POST http://160.187.229.104:20128/v1/messages
status   : 200
bodyBytes: 983          ← đã map sang snake_case + JSON Schema đầy đủ
elapsedMs: 599
```

Sau đó trên dây, body được dịch sang hình dạng Anthropic:

```json
{
  "model": "high",
  "system": "You are a coding agent...",
  "messages": [{ "role": "user", "content": "Read src/math.ts..." }],
  "tools": [{ "name": "read_file", "input_schema": { ... } }],
  "max_tokens": 2048,
  "stream": true
}
```

> `request` (TypeScript) và body HTTP khác tên field (`maxTokens` vs `max_tokens`).
> Nếu hai cái lệch nhau ở chỗ quan trọng, lỗi nằm ở `nineRouter.ts`.

---

## Phần 3. AI "nhìn thấy" gì

Model **không thấy** `trace.json`, không thấy code của bạn. Nó nhận một chuỗi văn bản
được dựng từ 3 phần, theo thứ tự cố định:

```
┌─ SYSTEM ──────────────────────────────────────────────────────┐
│ You are a coding agent working inside a small sandbox repo... │
│ Use read_file to inspect a file before editing it...          │
└───────────────────────────────────────────────────────────────┘
┌─ TOOLS (dạng khai báo, không phải text) ──────────────────────┐
│ read_file(path: string)                                       │
│ write_file(path: string, content: string)                     │
└───────────────────────────────────────────────────────────────┘
┌─ MESSAGES ────────────────────────────────────────────────────┐
│ USER: Read src/math.ts and test/math.test.ts. Then tell me... │
└───────────────────────────────────────────────────────────────┘
```

Nó trả lời bằng cách **sinh tiếp** văn bản, và văn bản đó có thể chứa một yêu cầu gọi tool
có cấu trúc. Model không "chạy" gì cả — nó chỉ nói ra ý định.

Ở lượt 1, nó trả về (`turns[0].stream`):

```
text      : "I'll read both files to compare the implementation against the tests."
stopReason: "tool_use"          ← tín hiệu "tôi muốn gọi tool"
toolCalls :
  - read_file {"path": "src/math.ts"}          id=call_b5978c10dcbd485c91212486
  - read_file {"path": "test/math.test.ts"}    id=call_deb3feba562542ba9db49b3e
```

Hai tool call trong **cùng một lượt** = model xin đọc song song. Mỗi cái có `id` riêng —
đây là "số hoá đơn" để ghép kết quả về sau.

> Trên dây, những gì bạn thấy gộp gọn ở trên thực ra đến dưới dạng **16 khung SSE**
> (`stream.frameCount = 16`): mở message, mở block, từng mẩu chữ, từng mẩu JSON tham số,
> đóng block, usage, kết thúc. `loop.ts` ghép 16 khung đó lại thành 1 assistant message.
> Đó là lý do không nên đọc raw trace trừ khi cần.

---

## Phần 4. Chương trình làm gì với yêu cầu đó

Đây là chỗ **bạn** kiểm soát, không phải model. `loop.ts` thấy `stopReason === "tool_use"`,
nên với **từng** tool call:

```
1. tìm tool theo tên        → read_file có tồn tại? không → trả "Unknown tool"
2. input đã parse sẵn       → {"path":"src/math.ts"}  (JSON đã nối từ các mẩu)
3. resolveInside(cwd, path) → chặn thoát sandbox
4. đọc file                 → chuỗi nội dung, hoặc lỗi
5. đóng gói thành tool_result, gắn đúng tool_use_id
```

Kết quả thật (`turns[0].tools`):

```
name  : read_file
input : {"path":"src/math.ts"}
result: {"content":"/** Adds two numbers. Intentionally buggy: fails on negatives. */\nexport function add(...","isError":false}
```

```
name  : read_file
input : {"path":"test/math.test.ts"}
result: {"content":"import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";...","isError":false}
```

Hai điểm cần nhớ:
- **Tool lỗi không làm sập lượt.** Nếu file không tồn tại, `result.isError = true` và model
  được bảo lỗi gì, rồi tự thử lại. Chỉ khi tool *làm chương trình crash* mới có ngoại lệ,
  và loop bắt cả trường hợp đó.
- **Đây là ranh giới an toàn.** Model xin gì cũng được; chương trình quyết định có làm hay
  không. Phase 5 sẽ chèn bước "hỏi người dùng trước khi chạy shell" đúng vào chỗ này.

---

## Phần 5. Loop lại — và đây là chỗ "trí nhớ" xuất hiện

Sau khi chạy tool, loop **không** gửi riêng kết quả. Nó gửi lại **toàn bộ cuộc hội thoại
đã dài thêm**. So sánh:

| | Lượt 1 | Lượt 2 |
|---|---|---|
| số message gửi đi | 1 | **3** |
| nội dung | chỉ câu hỏi của bạn | câu hỏi + câu trả lời của model + kết quả 2 file |

Đây là `turns[1].request.messages` nguyên văn, rút gọn:

```
--- message[0] role=user ---
Read src/math.ts and test/math.test.ts. Then tell me which test fails and why.

--- message[1] role=assistant ---
[text]      I'll read both files to compare the implementation against the tests.
[tool_use]  id=call_b5978c10dcbd485c91212486  name=read_file  input={"path":"src/math.ts"}
[tool_use]  id=call_deb3feba562542ba9db49b3e  name=read_file  input={"path":"test/math.test.ts"}

--- message[2] role=user ---
[tool_result] tool_use_id=call_b5978c10dcbd485c91212486  is_error=false  content="/** Adds two numbers. Intentionally buggy..."
[tool_result] tool_use_id=call_deb3feba562542ba9db49b3e  is_error=false  content="import assert from \"node:assert/strict\"..."
```

Ba điều đáng chú ý:

1. **`tool_result` nằm trong message `role: "user"`.** Nghe lạ nhưng đúng quy ước API:
   model đóng vai assistant, còn "kết quả tool" là thông tin do phía người dùng cung cấp.
2. **`tool_use_id` khớp chính xác** với id model sinh ra ở message[1]. Đây là sợi dây nối
   "tôi xin đọc" với "đây là nội dung". Lệch id là model báo lỗi ngay.
3. **Message[1] chứa cả `text` lẫn `tool_use`.** Một lượt model vừa nói vừa xin tool —
   lý do `content` là mảng block chứ không phải một chuỗi.

Nếu chạy REPL 5 câu, mảng này dài dần qua mỗi câu — đó cũng là lý do Phase 4 phải nén lịch sử.

---

## Phần 6. Lượt cuối: model trả lời và dừng

Lượt 2 gửi 3 message, model trả lời:

```
stopReason: "end_turn"        ← không phải "tool_use" → loop DỪNG
stream.text:
  I read both files. Here's the analysis:

  ## Failing tests
  **Two** tests fail, not one:
  1. **`adds negative numbers`** — add(-2, -3) returns 1, expected -5
  2. **`adds a negative and a positive`** — add(-2, 3) returns -5, expected 1
  ...
usage: {"inputTokens":2544,"outputTokens":384,"estimated":true}
```

`end_turn` là tín hiệu then chốt. Điều kiện dừng trong `loop.ts`:

```ts
if (stopReason !== "tool_use" || toolCalls.length === 0) {
  return { messages, text, stopReason, turns, usage };
}
```

Dừng vì một trong ba: model tự kết thúc, chạm `max_tokens`, hoặc chạm `maxTurns` (20) —
trường hợp cuối ném `LoopLimitError` thay vì treo.

Ghi chú `"estimated": true`: gateway tự đoán số token cho model này. Trace không giấu cờ
này vì nếu giấu, bạn sẽ tin một con số không đáng tin.

---

## Phần 7. Bảng đối chiếu: một khoảnh khắc, ba nơi lưu

Cùng một sự kiện "model xin đọc math.ts" xuất hiện ở ba chỗ khác nhau trong trace:

| Nơi | Hình dạng | Dùng khi nào |
|---|---|---|
| `turns[0].stream.toolCalls` | `{id, name, input}` — đã ghép | đọc nhanh |
| `turns[0].tools[0]` | `{name, input, result}` — input và output cạnh nhau | muốn thấy kết quả tool |
| `turns[1].request.messages[1]` | block `tool_use` trong mảng content | muốn thấy **đúng cái model nhận lại** |
| `raw[]` (nếu `TRACE_RAW=1`) | từng `sse.frame`, từng `tool_use_delta` | chỉ khi nghi parser hỏng |

Ba cái đầu là **ba góc nhìn của cùng dữ liệu**, không phải dữ liệu khác nhau. Nếu chúng
lệch nhau, đó là bug trong `loop.ts` (ghép sai), không phải bug mạng.

---

## Phần 8. Đọc trace theo câu hỏi

| Câu hỏi | Nhìn vào |
|---|---|
| Chạy xong chưa, lỗi gì? | `summary.failed`, `summary.failure` |
| Tốn bao nhiêu token, bao nhiêu lượt? | `summary.turns`, `summary.usage` |
| Lượt n gửi đi chính xác cái gì? | `turns[n].request.messages` |
| Model nói gì ở lượt n? | `turns[n].stream.text` |
| Model xin gọi tool gì? | `turns[n].stream.toolCalls` |
| Tool trả về gì, lỗi không? | `turns[n].tools[].result` |
| HTTP có ổn không, chậm không? | `turns[n].http` |
| Vì sao lượt 3 lại gửi dài thế? | đếm `turns[2].request.messages.length` |
| Stream có bao nhiêu khung? | `turns[n].stream.frameCount` |

Một lệnh in toàn cảnh:

```powershell
node -e "const t=require('./trace.json');for(const x of t.turns){console.log('T'+x.turn+' '+x.http.status+' '+x.http.elapsedMs+'ms msgs='+x.request.messages.length+' stop='+x.stream.stopReason);for(const y of x.tools)console.log('   '+y.name+'('+JSON.stringify(y.input)+') -> '+(y.result.isError?'ERROR':JSON.stringify(y.result.content.slice(0,50))))}"
```

---

## Phần 9. Ba hiểu lầm hay gặp

**"Model tự đọc file."** Không. Model sinh văn bản "gọi read_file với path X". Chương
trình bạn chạy `fs.readFile`. Nếu tắt tool, model sẽ nói nó không đọc được.

**"Model nhớ câu trước đó."** Không. Mỗi lượt là một HTTP request độc lập chứa **toàn bộ**
messages. Xem `turns[1].request.messages` có 3 phần tử — đó là toàn bộ "trí nhớ", do bạn gửi.

**"`tool_result` là model trả lời."** Ngược lại. `tool_result` là **bạn** gửi cho model,
nằm trong message `role: "user"`. Model chỉ là bên đọc nó ở lượt sau.

---

## Phần 10. Tự kiểm tra

Nhìn `trace.json` của lần chạy trên, trả lời không cần mở code:

- [ ] Lượt 1 gửi bao nhiêu message, nội dung là gì?
- [ ] Model trả lời gì ở lượt 1 — text và mấy tool call?
- [ ] Hai tool chạy với tham số gì, trả về chuỗi bắt đầu bằng gì?
- [ ] Lượt 2 gửi bao nhiêu message? Vì sao nhiều hơn lượt 1?
- [ ] `tool_use_id` ở message[1] và message[2] của lượt 2 có khớp không?
- [ ] Vì sao loop dừng sau lượt 2 mà không lặp tiếp?
- [ ] `estimated: true` nghĩa là gì?
- [ ] Nếu đổi `system` prompt, chỗ nào trong trace sẽ khác?