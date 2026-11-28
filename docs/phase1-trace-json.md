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

## Phần 2. Cấu trúc file (đã gộp theo lượt)

Mỗi lần gọi model là **một object trong `turns`**. Không còn hàng trăm record phẳng.

```jsonc
{
  "meta": { "model": "high", "prompt": "...", "mode": "one-shot", "records": 15, "groupedTurns": 1 },

  "summary": {
    "turns": 2,              // số lần gọi model
    "toolCalls": 1,
    "failedToolCalls": 0,
    "usage": { "inputTokens": 2381, "outputTokens": 173, "estimated": true },
    "stopReason": "end_turn",
    "text": "The bug is in src/math.ts...",   // câu trả lời cuối
    "failed": false
  },

  "turns": [
    {
      "turn": 1,
      "request": {            // model NHẬN gì
        "model": "high",
        "system": "You are a coding agent...",
        "messages": [ { "role": "user", "content": "Read src/math.ts" } ],
        "tools": ["read_file", "write_file"]      // chỉ tên, không kèm schema
      },
      "http": {               // đi trên dây thế nào
        "url": ".../v1/messages", "method": "POST", "bodyBytes": 941,
        "status": 200, "elapsedMs": 430,
        "headers": { "x-api-key": "…f20288" }
      },
      "stream": {             // model TRẢ LỜI gì
        "text": "I'll read the file first.",      // đã nối sẵn, không phải từng delta
        "thinking": "...",                        // chỉ có nếu model phát thinking
        "usage": { "inputTokens": 2259, "outputTokens": 6, "estimated": true },
        "stopReason": "tool_use",
        "frameCount": 11,                         // bao nhiêu khung SSE
        "eventCount": 7,                          // bao nhiêu TurnEvent
        "toolCalls": [ { "id": "...", "name": "read_file", "input": { "path": "src/math.ts" } } ]
      },
      "tools": [              // tool chạy thật, input và output cạnh nhau
        {
          "name": "read_file", "id": "...", "input": { "path": "src/math.ts" },
          "result": { "content": "/** Adds two numbers...", "isError": false }
        }
      ],
      "assistant": [ { "type": "text", "text": "I'll read the file first." } ]
    },
    { "turn": 2, "request": { "messages": [ "...3 messages..." ] } }
  ],

  "raw": "omitted — set TRACE_RAW=1 to include all 15 records"
}
```

### Đọc theo thứ tự này

| Nhìn vào | Trả lời câu hỏi |
|---|---|
| `summary` | chạy xong chưa? bao nhiêu lượt? lỗi không? tốn bao nhiêu token? |
| `turns[n].request.messages` | lượt n đã gửi cho model đúng cái gì |
| `turns[n].stream.text` | model nói gì ở lượt đó (đã nối sẵn) |
| `turns[n].tools[]` | tool nào chạy, input gì, trả về gì, lỗi không |
| `turns[n].http` | status, thời gian, số byte |

### `raw` — chỉ khi cần

Mặc định **không có** `sse.frame` và `event` riêng lẻ: đó chính là thứ làm file không đọc nổi.
Khi cần xem từng khung (ví dụ nghi parser bỏ sót), bật:

```powershell
$env:TRACE_FILE="trace.json"; $env:TRACE_RAW="1"; corepack pnpm agent "..."
```

Lúc đó file có thêm mảng `raw` chứa đủ mọi record theo thứ tự.

### Vì sao vẫn giữ record thô trong code

Vì `record()` là chỗ **duy nhất** biết sự thật; việc gộp là *trình bày*. Tách hai thứ đó ra
nghĩa là thêm cách xem mới (bảng, HTML, log) không phải sửa loop. Hàm `groupTurns` là
hàm thuần: nhận mảng record, trả object — nên test được mà không cần chạy agent.

---

## Phần 3. Các loại record (tầng thô)

Bạn chỉ thấy những loại này khi `TRACE_RAW=1`, hoặc khi đọc code. Nhưng biết chúng giúp
hiểu `turns` được dựng từ đâu.

| `kind` | Ai ghi | Đi vào `turns` thành |
|---|---|---|
| `run.start` | loop | `summary.prompt`, `summary.system`, `summary.model` |
| `request` | loop | **mở một turn mới** → `turns[n].request` |
| `http.request` | provider | `turns[n].http` (url, bodyBytes, headers) |
| `http.response` | provider | `turns[n].http` (status, elapsedMs) |
| `http.error` | provider | `turns[n].http.error` + `summary.failure` |
| `sse.frame` | provider | chỉ tăng `stream.frameCount` |
| `event` | loop | cộng dồn thành `stream.text` / `thinking` / `usage` / `stopReason` |
| `assistant` | loop | `turns[n].assistant` + `stream.toolCalls` |
| `tool.start` | loop | thêm phần tử vào `turns[n].tools` |
| `tool.end` | loop | gắn `result` vào phần tử khớp `id` |
| `run.end` | loop | `summary.usage`, `summary.stopReason`, `summary.text` |
| `run.limit` | loop | `summary.failed = true` |

Thứ tự điển hình của một lượt:

```
request        ← mở turn mới
  http.request
  http.response
  sse.frame × N  ← chỉ đếm, không lưu (trừ TRACE_RAW=1)
  event × N      ← cộng dồn thành text/usage/stop
  assistant      ← chốt nội dung lượt
  tool.start
  tool.end
request        ← turn kế tiếp
```

Chú ý **`request` xuất hiện trước `http.request`**, và cả hai đều chứa body. Khác nhau:
- `request` = những gì **loop** định gửi (object TypeScript).
- `http.request` = những gì **thực sự lên dây** (đã map sang snake_case, đã đo byte).

---

## Phần 4. Đọc một trace thật

Chạy:

```powershell
$env:TRACE_FILE="trace.json"; corepack pnpm agent "Read src/math.ts and tell me the bug"; Remove-Item Env:\TRACE_FILE
```

Mở file. Bạn thấy ngay `summary` ở đầu — trả lời được 80% câu hỏi mà không cần đọc gì thêm.

### 4.1. Xem nhanh toàn cảnh (một lệnh)

Lệnh này in ra đúng thứ tự bạn cần đọc:

```powershell
node -e "const t=require('./trace.json');for(const x of t.turns){console.log('TURN '+x.turn+' | '+x.http.status+' '+x.http.elapsedMs+'ms | '+x.stream.frameCount+' frames -> '+(x.stream.stopReason||'-'));console.log('  sent: '+x.request.messages.length+' messages');for(const y of x.tools)console.log('  '+y.name+'('+JSON.stringify(y.input)+') -> '+(y.result&&y.result.isError?'ERROR ':'')+JSON.stringify((y.result&&y.result.content||'').slice(0,60)));}"
```

Kết quả thật:

```
TURN 1 | 200 430ms | 11 frames -> tool_use
  sent: 1 messages
  read_file({"path":"src/math.ts"}) -> "/** Adds two numbers. Intentionally buggy: fails on negative"
TURN 2 | 200 417ms | 60 frames -> end_turn
  sent: 3 messages
```

Hai dòng = hai lượt gọi model. Không còn 60 dòng `sse.frame` rải rác.

### 4.2. Agent gửi gì đi?

```powershell
$t = Get-Content trace.json -Raw | ConvertFrom-Json
$t.turns[0].http | Format-List url, method, bodyBytes, status, elapsedMs
```

```
url       : http://160.187.229.104:20128/v1/messages
method    : POST
bodyBytes : 941
status    : 200
elapsedMs : 430
```

`x-api-key` chỉ còn 6 ký tự cuối (`…f20288`). Trace không bao giờ chứa key thật.

Xem đúng messages gửi kèm:

```powershell
$t.turns[0].request.messages | ConvertTo-Json -Depth 10
```

### 4.3. Model trả lời gì?

`stream.text` đã được **nối sẵn** từ tất cả `text_delta` — đây chính là thứ bạn thấy
hiện dần trên màn hình:

```powershell
$t.turns | Select-Object turn, @{n="text";e={$_.stream.text.Substring(0,[Math]::Min(70,$_.stream.text.Length))}}, @{n="stop";e={$_.stream.stopReason}} | Format-Table -Wrap
```

```
turn text                                                                    stop
---- ----                                                                    ----
   1 I'll read the file first.                                               tool_use
   2 The bug is in `src/math.ts`, in the `add` function: ...                end_turn
```

`frameCount` cho biết một lượt cần bao nhiêu khung SSE (11 và 60 ở trên). Con số này
không còn chiếm chỗ trong file, nhưng vẫn được giữ vì nó nói lên chi phí stream.

### 4.4. Agent gọi tool gì, nhận lại gì?

`input` và `result` nằm **cạnh nhau** trong cùng một object, không phải ghép từ hai record:

```powershell
$t.turns | ForEach-Object { $_.tools } |
  Select-Object name, @{n="input";e={$_.input | ConvertTo-Json -Compress}}, @{n="error";e={$_.result.isError}}, @{n="result";e={$_.result.content.Substring(0,[Math]::Min(60,$_.result.content.Length))}} |
  Format-Table -Wrap
```

### 4.5. Quan trọng nhất: lượt 2 gửi gì cho model?

Đây là chỗ bạn thấy **tool result được nhét vào conversation như thế nào**:

```powershell
$t.turns[1].request.messages | ForEach-Object {
  "[$($_.role)] " + $(if ($_.content -is [string]) { $_.content } else { $_.content | ConvertTo-Json -Compress -Depth 5 })
}
```

```
[user] Read src/math.ts and tell me the bug
[assistant] [{"type":"text","text":"I'll read the file first."},{"type":"tool_use","id":"toolu_...","name":"read_file","input":{"path":"src/math.ts"}}]
[user] [{"type":"tool_result","tool_use_id":"toolu_...","content":"/** Adds two numbers...**/"}]
```

Ba dòng đó là **toàn bộ cơ chế agent**. Không có gì bí ẩn hơn: model nói "tôi cần
đọc file", ta chèn kết quả vào như một message `user`, model đọc tiếp.

Lưu ý `tool_use_id` ở dòng 2 và 3 **giống hệt nhau** — đó là cái nối hai block lại.
Nếu id khác nhau, model sẽ báo lỗi.

### 4.6. Tốn bao nhiêu, lỗi không?

```powershell
$t.summary | ConvertTo-Json -Depth 4
```

```json
{
  "turns": 2,
  "toolCalls": 1,
  "failedToolCalls": 0,
  "usage": { "inputTokens": 2381, "outputTokens": 173, "estimated": true },
  "stopReason": "end_turn",
  "failed": false
}
```

`failed: false` là quan trọng: khi gateway trả 503 (đã gặp thật), summary thành

```json
"failed": true,
"failure": { "turn": 1, "status": 503, "error": "upstream timeout" }
```

Không còn cảnh "chạy xong mà summary rỗng, tưởng parser hỏng".

---

## Phần 5. Bảng tra cứu nhanh (jq)

Format mới làm truy vấn đơn giản hơn hẳn: `turns` là mảng, không phải lọc theo `kind`.

```bash
# tổng quan
jq '.summary' trace.json

# mỗi lượt gửi bao nhiêu message, dừng vì gì
jq -r '.turns[] | "T\(.turn) msgs=\(.request.messages|length) stop=\(.stream.stopReason)"' trace.json

# text model nói ở từng lượt
jq -r '.turns[] | "--- T\(.turn) ---\n\(.stream.text)"' trace.json

# mọi tool call, kể cả lỗi
jq '.turns[].tools[] | {name, input, isError: .result.isError}' trace.json

# tool call lỗi
jq '.turns[].tools[] | select(.result.isError)' trace.json

# messages gửi trong lượt 2
jq '.turns[1].request.messages' trace.json

# bản thô (chỉ khi có TRACE_RAW=1)
jq '.raw[] | select(.kind=="sse.frame") | .data.event' trace.json
```

Trong PowerShell không có `jq`:

```powershell
$t = Get-Content trace.json -Raw | ConvertFrom-Json
$t.summary
$t.turns | Select-Object turn, @{n="msgs";e={$_.request.messages.Count}}, @{n="stop";e={$_.stream.stopReason}}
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