# Trace JSON — xem toàn bộ luồng thực thi

> Mỗi lần chạy agent có thể ghi lại **mọi thứ đi ra và đi về** vào một file JSON:
> request HTTP đầy đủ, từng khung SSE, từng `TurnEvent`, từng lần gọi tool.
> Tài liệu này giải thích cách bật, cách đọc, và từng loại record.

---

## Phần 1. Bật trace

Trace **tắt mặc định** vì nó chứa toàn bộ nội dung hội thoại và file. Bật bằng biến
môi trường `TRACE_FILE`:

```powershell
# Cách 1: bật lâu dài — bỏ comment trong .env, mọi lần chạy đều ghi
notepad .env
#   TRACE_FILE=trace.json

# Cách 2: bật cho một lần chạy trong PowerShell hiện tại
$env:TRACE_FILE="trace.json"; corepack pnpm agent "Fix the bug in src/math.ts"; Remove-Item Env:\TRACE_FILE
```

### Làm sao biết trace đang bật hay tắt

Mỗi lần chạy, CLI in ra **stderr** một trong hai dòng:

```
trace: off (set TRACE_FILE=trace.json in .env to enable)
trace: on -> E:\agentic-POC\trace.json
```

Khi xong:

```
trace written: E:\agentic-POC\trace.json
```

**Nếu bạn không thấy dòng `trace: on` → trace đang tắt, và sẽ không có file.**
Đây là câu trả lời cho "sao chạy mà không thấy file log nào".

Bốn lý do thường gặp khi tưởng là có file mà không có:

| Triệu chứng | Nguyên nhân | Cách sửa |
|---|---|---|
| Không có dòng `trace:` nào | Dòng `TRACE_FILE=` vẫn còn dấu `#` đầu dòng trong `.env` | Bỏ `#` trong `.env` |
| In `trace: off` | `TRACE_FILE` chưa được set | Set như trên, hoặc sửa `.env` |
| Tìm mãi không thấy file | File nằm ở repo root, không phải nơi bạn đứng | Đọc đường dẫn tuyệt đối ở dòng `trace: on ->` |
| `git status` sạch trơn | `trace*.json` bị gitignore | Dùng `Get-ChildItem trace*.json` |

> **Đường dẫn tương đối luôn tính từ repo root**, không phải thư mục bạn đang đứng.
> `TRACE_FILE=trace.json` luôn cho `E:\agentic-POC\trace.json` dù bạn ở đâu.
> Đường dẫn tuyệt đối (`E:\logs\x.json`) vẫn được tôn trọng.

> `.env` là file **riêng** của bạn và bị gitignore. `.env.example` chỉ là mẫu, sửa nó
> không ảnh hưởng gì tới lần chạy — phải sửa `.env`.

> `trace*.json` nằm trong `.gitignore`. Nó chứa nội dung file trong sandbox và toàn bộ
> hội thoại, nên không commit.

---

## Phần 2. Cấu trúc file

```jsonc
{
  "meta": {
    "app": "ai-agent",
    "phase": 1,
    "model": "high",
    "baseUrl": "http://160.187.229.104:20128",
    "sandboxDir": "E:\\agentic-POC\\sandbox",
    "prompt": "Fix the bug in src/math.ts so all three tests pass",
    "mode": "one-shot",          // hoặc "repl"
    "finishedAt": "2026-11-27T10:47:15.043Z",
    "records": 499
  },
  "records": [
    { "seq": 1, "at": "...", "kind": "run.start", "data": { ... } },
    { "seq": 2, "at": "...", "kind": "request",   "data": { ... } },
    ...
  ]
}
```

`records` là **mảng phẳng, sắp theo thời gian**. Mỗi phần tử có:

| Field | Nghĩa |
|---|---|
| `seq` | số thứ tự tăng dần, dùng khi hai record cùng timestamp |
| `at` | thời điểm ISO-8601 |
| `kind` | loại sự kiện (bảng dưới) |
| `data` | chi tiết tuỳ `kind` |

**Vì sao mảng phẳng thay vì cây lồng nhau?** Vì bạn đọc được bằng `jq`, `grep`, hay
`Where-Object` mà không cần hiểu cấu trúc. Muốn "mọi tool call" chỉ cần lọc `kind`.

---

## Phần 3. 10 loại record

| `kind` | Ai ghi | Nghĩa |
|---|---|---|
| `run.start` | loop | bắt đầu một lượt người dùng: model, tools, system prompt, câu hỏi |
| `request` | loop | **toàn bộ payload chuẩn bị gửi model** (messages + tools + system) |
| `http.request` | provider | request HTTP thật: URL, headers (key đã che), body, số byte |
| `http.response` | provider | status, headers trả về, thời gian phản hồi |
| `http.error` | provider | khi HTTP lỗi: status + body lỗi |
| `sse.frame` | provider | **từng khung SSE thô** gateway gửi về |
| `event` | loop | từng `TurnEvent` sau khi chuẩn hoá |
| `assistant` | loop | assistant message hoàn chỉnh sau một lượt (blocks đã ghép) |
| `tool.start` | loop | trước khi chạy tool: tên, id, input đã parse |
| `tool.end` | loop | sau khi tool chạy: nội dung trả về, `isError` |
| `run.end` | loop | kết thúc: tổng turns, stop reason, usage, text cuối |
| `run.limit` | loop | chạm `maxTurns` (chỉ khi lỗi) |

Thứ tự điển hình của một lượt:

```
run.start
  request        ← lượt 1 gửi gì
  http.request
  http.response
  sse.frame × N  ← gateway trả gì
  event × N      ← đã chuẩn hoá
  assistant      ← ghép thành message
  tool.start
  tool.end
  request        ← lượt 2, giờ đã có tool_result trong messages
  ...
  run.end
```

Chú ý **`request` xuất hiện trước `http.request`**, và cả hai đều chứa body. Khác nhau:
- `request` = những gì **loop** định gửi (object TypeScript).
- `http.request` = những gì **thực sự lên dây** (đã map sang snake_case, đã đo byte).

Nếu hai cái khác nhau, lỗi nằm ở `nineRouter.ts` `toWireMessage` / `toWireTool`.

---

## Phần 4. Đọc một trace thật

Chạy:

```powershell
$env:TRACE_FILE="trace.json"; corepack pnpm agent "Read src/math.ts and tell me the bug"; Remove-Item Env:\TRACE_FILE
```

### 4.1. Câu hỏi: agent gửi gì đi?

```powershell
$t = Get-Content trace.json -Raw | ConvertFrom-Json
($t.records | Where-Object kind -eq "http.request")[0].data |
  Select-Object url, bodyBytes, @{n="headers";e={$_.headers | ConvertTo-Json -Compress}} |
  Format-List
```

Kết quả:

```
url       : http://160.187.229.104:20128/v1/messages
bodyBytes : 3721
headers   : {"content-type":"application/json","x-api-key":"…f20288","anthropic-version":"2023-06-01"}
```

`x-api-key` **đã bị che**, chỉ còn 6 ký tự cuối. Trace không bao giờ chứa key thật.

Xem body đầy đủ:

```powershell
($t.records | Where-Object kind -eq "http.request")[0].data.body | ConvertTo-Json -Depth 10
```

Bạn sẽ thấy đúng cái model nhận: `model`, `system`, `messages`, `tools` (kèm
`input_schema`), `max_tokens`, `stream: true`.

### 4.2. Câu hỏi: gateway trả gì về?

```powershell
$t.records | Where-Object kind -eq "sse.frame" |
  Select-Object -First 8 |
  ForEach-Object { "[$($_.seq)] $($_.data.event)" }
```

```
[4] message_start
[6] content_block_start
[8] content_block_delta
...
```

Xem một khung đầy đủ:

```powershell
($t.records | Where-Object kind -eq "sse.frame")[2].data | ConvertTo-Json
```

```json
{
  "event": "content_block_delta",
  "data": "{\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"I\"}}"
}
```

`data` vẫn là **chuỗi JSON gốc**, chưa parse. Đây là bằng chứng "đúng byte gateway gửi".

### 4.3. Câu hỏi: agent gọi tool gì, nhận lại gì?

```powershell
$t.records | Where-Object { $_.kind -like "tool.*" } |
  ForEach-Object { "[$($_.seq)] $($_.kind) $($_.data.name) → $(if ($_.data.content) { $_.data.content.Substring(0, [Math]::Min(60, $_.data.content.Length)) } else { ($_.data.input | ConvertTo-Json -Compress) })" }
```

```
[16] tool.start read_file → {"path":"src/math.ts"}
[17] tool.end   read_file → /** Adds two numbers. Intentionally buggy: fails on negatives.
```

### 4.4. Câu hỏi quan trọng nhất: lượt 2 gửi gì cho model?

Đây là chỗ bạn thấy **tool result được nhét vào conversation như thế nào**:

```powershell
$req2 = ($t.records | Where-Object kind -eq "request")[1]
$req2.data.request.messages | ForEach-Object {
  "[$($_.role)] " + $(if ($_.content -is [string]) { $_.content } else { $_.content | ConvertTo-Json -Compress -Depth 5 })
}
```

```
[user] Read src/math.ts and tell me the bug
[assistant] {"type":"tool_use","id":"toolu_vrtx_01ToD...","name":"read_file","input":{"path":"src/math.ts"}}
[user] {"type":"tool_result","tool_use_id":"toolu_vrtx_01ToD...","content":"/** Adds two numbers...**/"}
```

Ba dòng đó là **toàn bộ cơ chế agent**. Không có gì bí ẩn hơn: model nói "tôi cần
đọc file", ta chèn kết quả vào như một message `user`, model đọc tiếp.

Lưu ý `tool_use_id` ở dòng 2 và 3 **giống hệt nhau** — đó là cái nối hai block lại.
Nếu id khác nhau, model sẽ báo lỗi.

### 4.5. Câu hỏi: tốn bao nhiêu, bao nhiêu lượt?

```powershell
($t.records | Where-Object kind -eq "run.end").data |
  ConvertTo-Json -Depth 4
```

```json
{
  "turns": 2,
  "stopReason": "end_turn",
  "text": "The bug is in the negative branch...",
  "messageCount": 5,
  "usage": { "inputTokens": 2898, "outputTokens": 300, "estimated": true }
}
```

`turns: 2` = 2 lần gọi HTTP. `messageCount: 5` = user + assistant + user(tool_result)
+ assistant... đọc lại `request #2` để đối chiếu.

---

## Phần 5. Bảng tra cứu nhanh (jq)

Nếu có `jq` (hoặc dùng `ConvertFrom-Json`):

```bash
# mọi loại record và số lượng
jq -r '.records[].kind' trace.json | sort | uniq -c

# request body của lượt 1
jq '.records[] | select(.kind=="request") | .data.request.messages' trace.json

# chỉ các tool call
jq '.records[] | select(.kind|startswith("tool"))' trace.json

# usage cuối cùng
jq '.records[] | select(.kind=="run.end") | .data.usage' trace.json

# các khung SSE thô
jq -r '.records[] | select(.kind=="sse.frame") | "\(.seq)\t\(.data.event)"' trace.json
```

Trong PowerShell không có `jq`:

```powershell
$t = Get-Content trace.json -Raw | ConvertFrom-Json
$t.records | Group-Object kind | Sort-Object Name | Format-Table Name, Count
```

---

## Phần 6. Trace hoạt động thế nào (trong code)

### 6.1. Interface nằm ở core, writer nằm ở app

```
packages/core/src/trace.ts          interface TraceSink  ← chỉ là hình dạng
apps/cli/src/json-trace.ts          class JsonFileTrace  ← ghi đĩa
```

Đây vẫn là ranh giới Phase 0: `core` **không biết** file là gì, chỉ biết có ai đó nhận
`record(kind, data)`. Muốn ghi ra console, ra HTTP, hay ra DB đều được — không sửa loop.

### 6.2. Trace đi qua ba đường

```
AgentLoop ──options.trace──► ghi run.* / request / event / assistant / tool.*
    │
    └──request.trace──► NineRouterProvider ──► ghi http.* / sse.frame
```

Loop truyền chính `trace` đó vào `TurnRequest`, nên provider cũng ghi được. Provider
không tự tạo trace, không tự biết file — nó chỉ dùng cái được đưa.

### 6.3. Ghi lúc cuối, không ghi từng dòng

`JsonFileTrace` giữ record trong RAM, `write()` một lần ở `finally` của `main.ts`:

```ts
try {
  await runTurn(loop, oneShot);
} finally {
  await trace?.write({ mode: "one-shot" });   // chạy cả khi throw
}
```

**Vì sao `finally`?** Vì lúc agent lỗi là lúc trace có giá trị nhất. Nếu chỉ ghi khi
thành công, bạn mất đúng cái bạn cần xem.

### 6.4. `sanitize` — chỗ dễ nổ

`JSON.stringify` ném lỗi khi gặp function hoặc circular. `sanitize` xử lý trước:

| Gặp gì | Làm gì |
|---|---|
| function | bỏ field đó |
| `Error` | chuyển thành `{ name, message, stack }` |
| `AbortSignal` | `{ aborted: boolean }` |
| circular | `"[circular]"` |
| BigInt | chuỗi có hậu tố `n` |

Đây là lý do `TurnRequest.trace` (một function-carrying object) phải bị strip **trước**
`structuredClone` trong `loop.ts`, nếu không clone ném `DataCloneError`.

---

## Phần 7. So sánh ba cách "nhìn vào trong"

| Cách | Ra đâu | Tốt cho | Hạn chế |
|---|---|---|---|
| Output CLI | màn hình | dùng hằng ngày | chỉ thấy text + tool, không thấy payload |
| `pnpm trace` | màn hình | xem frame và event cạnh nhau | không lưu lại, khó so sánh giữa các lần |
| `TRACE_FILE` | file JSON | đọc lại, so sánh, chia sẻ, viết test | file lớn, chứa nội dung nhạy cảm |

Dùng phối hợp: `TRACE_FILE` để có bằng chứng, `pnpm trace` để xem nhanh, CLI để làm việc.

---

## Phần 8. Bốn câu hỏi trace trả lời được mà log thường không

1. **Model thực sự nhận gì?** `request` record chứa đúng mảng `messages` đã gửi,
   kể cả `tool_result` chèn ở đâu. Đây là thứ không thể suy ra từ output.
2. **Có bao nhiêu khung SSE cho một câu trả lời?** `sse.frame` đếm được. Một câu ngắn
   thường 5–8 khung; câu dài hàng trăm. Giúp hiểu chi phí stream.
3. **Tool trả về đúng chưa?** `tool.end.content` là **nguyên văn** những gì model đọc.
   Nếu nội dung sai, đây là chỗ thấy trước tiên, không phải đoán qua câu trả lời.
4. **Lượt nào tốn bao nhiêu?** Mỗi `event` usage + `run.end` usage cho biết token tăng
   thế nào qua từng lượt — nền tảng cho Phase 4 (nén lịch sử).

---

## Phần 9. Lưu ý

- **File lớn nhanh.** Một lượt sửa bug 8 lượt HTTP ≈ 500 record, vài trăm KB. Chạy
  REPL 30 lượt có thể vài MB. Đặt tên theo lần chạy khi cần giữ nhiều:
  `$env:TRACE_FILE="traces/$(Get-Date -Format yyyyMMdd-HHmm).json"`.
- **Chứa nội dung nhạy cảm.** Toàn bộ file trong sandbox và hội thoại. Không commit,
  không paste công khai nếu có dữ liệu thật.
- **Key luôn bị che**, kể cả `count_tokens` không dùng trace nên không sao.
- Trace **không làm chậm** đáng kể: `record()` chỉ push vào mảng; I/O xảy ra một lần.

---

## Phần 10. Tự kiểm tra

Sau khi chạy một lần có `TRACE_FILE`, trả lời được là hiểu:

- [ ] `request` và `http.request` khác nhau ở đâu? Vì sao cần cả hai?
- [ ] `sse.frame.data` là chuỗi hay object? Vì sao giữ nguyên chuỗi?
- [ ] Lượt 2 gửi cho model những message nào, theo thứ tự nào?
- [ ] `tool_use_id` trong `assistant` và trong `tool_result` có khớp không?
- [ ] `run.end.usage.estimated` nghĩa là gì, và vì sao không được bỏ?
- [ ] Vì sao `write()` nằm trong `finally`?
- [ ] Vì sao `TraceSink` là interface trong `core` còn `JsonFileTrace` ở `apps/cli`?