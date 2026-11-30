# Phase 4 — Đọc hiểu code: context manager, luật cắt, và sáu lần tự sửa sai

Tài liệu này đọc *code của Phase 4*, không phải đọc lý thuyết compaction. Mục
tiêu: sau khi đọc xong, bạn mở được `packages/context/src/compactor.ts` và biết
từng dòng đang chặn lỗi gì, và bạn phân biệt được **"compaction đã chạy"** với
**"compaction đã giúp"** — hai thứ khác nhau, và bản cài đặt đầu tiên của tôi chỉ
đạt cái thứ nhất.

Đọc kèm: `docs/phases/04-context.md` (bốn mục: mục tiêu / đã học / còn bí ẩn /
lệnh demo). File này là phần "đọc code" của nó.

---

## Phần 1. Phase 4 thêm gì so với Phase 3

Phase 3 mở rộng **action space**. Phase 4 mở trục thứ hai: **memory**. Nhưng
thay đổi ở tầng kiến trúc nhỏ hơn nhiều so với Phase 3 — chỉ **một** điểm chèn
vào loop.

```
Phase 3:   run(history, userText)
             for mỗi provider call:
               request = { model, system, messages, tools }
               → provider.streamTurn(request)

Phase 4:   run(history, userText)
             for mỗi provider call:
               session = await context.prepare({ system, messages: session, tools })   ← MỚI
               request = { model, system, messages: session, tools }
               → provider.streamTurn(request)
```

Ba khác biệt so với "chỉ chèn một dòng":

1. `session` **bị gán lại**, không chỉ được đọc. Đây là chỗ sinh ra bug đầu tiên
   (Phần 6, bug 1).
2. Manager được hỏi **trước mỗi lần gọi provider**, không phải mỗi lượt user.
3. `LoopResult` có thêm `compactions[]`, và caller **phải** dùng nó — vì REPL giữ
   `history` riêng của nó (Phần 6, bug 2).

Đường đi của dữ liệu, một lượt có nén:

```
main.ts   createCompactor(provider, { maxTokens: 1800 })
             │
             ▼
AgentLoop.run()
  session = [...history, userText]
  ┌── lượt 1 ─────────────────────────────────────────────┐
  │ session = prepare(session)      → compacted: false    │
  │ provider.streamTurn  (1 239 token)                    │
  │ session.push(assistant), session.push(tool_results)   │
  └───────────────────────────────────────────────────────┘
  ┌── lượt 2, 3 ... ──────────────────────────────────────┐
  │ session = prepare(session)      → compacted: false    │
  └───────────────────────────────────────────────────────┘
  ┌── lượt 4 ─────────────────────────────────────────────┐
  │ session = prepare(session)      → compacted: TRUE     │
  │                                  2 013 → 1 845 token  │
  │ provider.streamTurn  (3 message, không phải 7)        │
  └───────────────────────────────────────────────────────┘
```

Điểm cần nhớ: **request của lượt 4 nhỏ hơn request của lượt 3**, dù hội thoại
thật dài ra. Đó là toàn bộ mục đích.

---

## Phần 2. Bản đồ file (9 file mới, 8 file sửa)

Tổng: **+754 dòng code mới, +857 dòng test mới**, và **+272 / −15 dòng** trong
các file cũ (trong đó +104 là test mới cho trace).

### Tầng `packages/core` — hợp đồng, không biết provider

| File | Dòng | Vai trò |
|---|---:|---|
| `context.ts` | 70 | `ContextManager`, `ContextInput`, `ContextReport` — chỉ interface và kiểu |
| `loop.ts` | **+106 / −10** | Điểm chèn duy nhất: gọi `prepare()` trước mỗi provider call |
| `loop-context.test.ts` | 256 | 8 test về hợp đồng giữa loop và manager |
| `index.ts` | +1 | export `context.ts` |

`core/src/context.ts` **không** có logic. Nó trả lời: manager phải nhận gì, trả
gì, và báo cáo những trường nào. Đây là ranh giới giống hệt `Tool` ở Phase 3 —
`core` giữ khái niệm, package khác giữ hiện thực.

### Tầng `packages/context` — hiện thực

| File | Dòng | Vai trò | Đọc khi nào |
|---|---:|---|---|
| `cut.ts` | 159 | Tìm chỗ cắt an toàn | Khi hội thoại không nén được |
| `token-budget.ts` | 67 | Ước lượng vs đếm thật | Khi ngưỡng "không bao giờ bắn" hoặc "bắn sai lúc" |
| `compactor.ts` | 344 | Toàn bộ luật nén | File trung tâm của phase |
| `provider-summarizer.ts` | 110 | Nối provider vào summarizer | Khi summarizer hỏng / tốn tiền |
| `cut.test.ts` | 162 | 11 test cắt | Đọc như đặc tả ranh giới |
| `compactor.test.ts` | 311 | 14 test luật nén | Đọc như đặc tả "khi nào được nén" |
| `provider-summarizer.test.ts` | 128 | 7 test với FakeProvider | Đọc như đặc tả "summary call trông thế nào" |
| `index.ts` | 4 | export | — |

### Tầng CLI — lắp ráp và hiển thị

| File | Thay đổi |
|---|---|
| `main.ts` | **+53 / −1** — ba biến env, dựng compactor, in `context: ...`, `onCompact` |
| `json-trace.ts` | **+37** — `turns[].context`, `summary.compactions` |
| `json-trace.test.ts` | **+67** — 4 test về gắn `context` record vào đúng lượt |

### Bảng chẩn đoán: triệu chứng → file nào

| Triệu chứng | File chịu trách nhiệm |
|---|---|
| Nén bắn liên tục, mỗi lượt một lần | `compactor.ts` — guard sàn |
| Nén bắn rồi mà token **tăng** | `compactor.ts` — guard "did not shrink" |
| Nén không bao giờ bắn giữa lượt | `cut.ts` — luật boundary thứ hai |
| API trả 400 `tool_result` không có `tool_use` | `compactor.ts` — `withSummary` |
| Note mâu thuẫn với note trước | `compactor.ts` — `previousNote` |
| Ngưỡng đặt 8 000 mà mãi không nén | `token-budget.ts` — số là ước lượng, lệch thấp |
| Mỗi lượt chậm thêm ~400 ms vô cớ | `provider-summarizer.ts` — `remoteCount` bật nhầm |
| Trace không có `context` | `main.ts` — chưa đặt `CONTEXT_MAX_TOKENS` |
| `/trace` gắn `context` vào sai lượt | `json-trace.ts` — `pendingContext` |

---

## Phần 3. Một lần chạy thật, đọc từng lượt

Lệnh (2026-11-29, `high`, ngưỡng 1 800):

```powershell
$env:CONTEXT_MAX_TOKENS="1800"; $env:TRACE_FILE="trace-phase4.json"
corepack pnpm sandbox:reset
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass. Read the file first."
```

Kết quả trên trace:

| Lượt | msg gửi đi | Tool trong lượt | HTTP | usage (in/out) | context |
|-----:|---:|---|---:|---|---|
| 1 | 1 | `list_files`, `read_file` | 1 141 ms | 3 286 / 17 | 1 239 ≤ 1 800 |
| 2 | 3 | `read_file`, `read_file` | 439 ms | 3 507 / 28 | 1 461 ≤ 1 800 |
| 3 | 5 | `edit_file` | 572 ms | 3 806 / 77 | 1 759 ≤ 1 800 |
| 4 | **3** | `read_file`, `shell_exec` | 342 ms | 3 891 / 11 | **nén: 2 013 → 1 845, bỏ 5 msg** |
| 5 | 3 | — | 479 ms | 3 872 / 115 | **nén: 2 077 → 1 825, bỏ 2 msg** |

Tổng: 5 lượt, **7 tool call**, 0 lỗi, 2 973 ms HTTP, **2 lần nén**, `node --test`
3/3 pass.

### Ba điều đọc được ngay từ bảng này

**(1) Cột `msg gửi đi` không đơn điệu tăng.** 1 → 3 → 5 → **3** → 3. Nếu Phase 4
làm sai (bug 2 ở Phần 6), cột này sẽ là 1 → 3 → 5 → 7 → 9 và không bao giờ giảm.
Cột này chính là thứ cần nhìn đầu tiên khi nghi ngờ.

**(2) Cả hai lần nén đều xảy ra ở giữa lượt, không phải đầu lượt user.** Lượt 4
và 5 là cùng một lượt user (một prompt, 5 tool call). Đây là lý do phải nén
trước **mỗi** provider call: nếu chỉ nén ở đầu lượt thì cả hai lần này không tồn
tại, vì lúc đầu lượt hội thoại mới có 1 message.

**(3) `usage` gần như không giảm dù request đã nén.** 3 806 → 3 891 ở lượt 4, và
lượt 5 là 3 872. Con số này **không** phẳng theo request của ta, vì:
- `usage` của gateway là **ước lượng** (`estimated: true`) và lệch thấp khoảng
  2 000 so với thật (Phase 3 đã đo);
- phần lớn "token" của request không phải là hội thoại mà là **system + 6 tool
  schema ≈ 1 214 token cố định**.

Nên đừng dùng `usage` để đánh giá compaction. Dùng `context.tokensBefore/After`
(cùng một thang đo với nhau) và `msg gửi đi`.

### Chỗ đáng chú ý nhất: lượt 4 sau khi nén trông thế nào

```
turn4 request.messages:
  [0] user   (string)  ← note, vì head là assistant có tool_use
  [1] assistant blocks: thinking, text, tool_use
  [2] user    blocks: tool_result:call_0e4f1d8e...
```

Dòng `[0]` là một message **user dạng chuỗi** — note. Dòng `[1]` **giữ nguyên
block `tool_use`** của nó. Đó là nhánh thứ hai của `withSummary`, và chính là chỗ
mà bản cài đặt đầu tiên làm hỏng (Phần 6, bug 3).

Nếu bạn thấy dòng `[1]` là `string` thay vì blocks, thì `tool_result` ở `[2]`
đang mồ côi và request sẽ bị API từ chối.

---

## Phần 4. Từng file, đọc theo chiều dữ liệu

### 4.1. `packages/core/src/context.ts` — 70 dòng, không có logic

```ts
export interface ContextInput {
  model: string;
  system: string;       // ← KHÔNG được quên: nó là phần cố định ~128 token
  messages: TurnMessage[];
  tools: ToolSpec[];    // ← ~1 086 token, còn lớn hơn cả system
  signal?: AbortSignal;
}

export interface ContextReport {
  compacted: boolean;
  tokensBefore: number;
  tokensAfter: number;
  droppedMessages: number;
  summary: string | null;
  reason: string;              // ← luôn có, kể cả khi không nén
  tokenSource: "estimate" | "remote";
}
```

Hai quyết định trong đúng 70 dòng này:

**`system` nằm trong input.** Nó là một phần của request, và nó **không** nằm
trong `messages`. Quên nó là cách phổ biến nhất để ngân sách hụt đúng một khoảng
cố định — 511 ký tự system ≈ 128 token trên repo này. Nhìn thì nhỏ, nhưng nó cộng
với 1 086 token tool schema thành sàn 1 214, và sàn đó quyết định Phase 4 có chạy
được hay không.

**`reason` luôn tồn tại.** Không có `reason` thì "không nén" và "nén hỏng" trông
giống nhau, và một context phình dần sẽ ẩn được hàng tuần. Đây là lý do `reason`
là `string` bắt buộc, không phải `string | undefined`.

**`prepare()` không được ném lỗi vì lý do *quyết định*.** Hết ngân sách, không
có chỗ cắt, summary rỗng — tất cả là `compacted: false` kèm `reason`. Ném lỗi chỉ
dành cho bug của caller. Xem comment ở dòng 62 của file.

### 4.2. `packages/core/src/loop.ts` — chỉ một điểm chèn

Toàn bộ thay đổi ở loop nằm gọn trong `prepareMessages` và ba dòng gọi nó:

```ts
while (turns < maxTurns) {
  turns += 1;

  // Gán lại `session` — đây là toàn bộ điểm.
  session = await this.prepareMessages(session, toolSpecs, compactions);

  const request: TurnRequest = {
    model, system, messages: session, tools: toolSpecs, maxTokens,
  };
  ...
}
```

và hàm phụ:

```ts
private async prepareMessages(
  session: TurnMessage[],
  toolSpecs: ToolSpec[],
  compactions: ContextReport[],
): Promise<TurnMessage[]> {
  const context = this.options.context;
  if (context === undefined) return session;              // ← Phase 3 y nguyên

  const result = await context.prepare({
    model: this.options.model,
    system: this.options.system,
    messages: session,
    tools: toolSpecs,
    ...(this.options.signal === undefined ? {} : { signal: this.options.signal }),
  });

  this.trace("context", { report: { ...result.report, summary: undefined } });
  if (!result.report.compacted) return session;           // ← không đổi state

  compactions.push(result.report);
  this.trace("context.compacted", { ... });
  this.options.onCompact?.(result.report);
  return result.messages;                                 // ← đổi state
}
```

Bốn chi tiết đáng đọc kỹ:

**`if (context === undefined) return session;`** — một dòng này là toàn bộ cam kết
"Phase 4 là opt-in". Không có manager thì loop chạy đúng như Phase 3, không đo gì,
không tốn gì. Đây là cách đo *hiệu quả* của compaction: cùng prompt, bật/tắt, so
sánh.

**`summary: undefined` khi trace.** `report.summary` có thể là nội dung file (note
trích từ `tool_result`). Nó đã nằm trong `request.messages` của lượt sau rồi;
ghi thêm một bản nữa vào trace là trả gấp đôi dung lượng file. Test
`the summary text itself is not written into the trace` khoá lại điều này.

**Append vào `session`, không vào `request.messages`:**

```ts
// sai: chỉ đúng khi không có compaction, sai khi có
messages.push(assistant);
```

Sau khi nén, `request.messages` là bản **đã rút gọn**. Push vào đó là lấy bản rút
gọn làm gốc cho lượt sau — mất phần đuôi vừa giữ. `session` mới là state thật.

**`LoopResult.compactions` được trả về, không chỉ trace.** Vì REPL giữ `history`
riêng:

```ts
const result = await runTurn(loop, line, history);
history = result.messages;     // ← phải lấy bản đã nén, không giữ bản cũ
```

Nếu caller bỏ qua dòng này, mỗi lượt user lại nén lại từ `history` đầy: trả tiền
cho summary mỗi lượt và không bao giờ nhỏ đi.

### 4.3. `packages/context/src/token-budget.ts` — 67 dòng, hai con số

```ts
export function estimateTokens(system, messages, tools): number {
  const chars = system.length + JSON.stringify(messages).length + JSON.stringify(tools).length;
  return Math.ceil(chars / 4);
}
```

Một dòng, nhưng có ba thứ được cộng vào: `system`, `messages`, `tools`. Bỏ bất kỳ
cái nào thì ngưỡng bắn muộn hơn thực tế.

`measureTokens` là chỗ **không được phép đoán**:

```ts
const fallback = () => ({ tokens: estimateTokens(system, messages, tools), source: "estimate" });
if (options.counter === undefined) return fallback();
try {
  const tokens = await options.counter(messages, tools);
  if (!Number.isFinite(tokens) || tokens <= 0) return fallback();   // ← 0 là "không trả lời"
  return { tokens, source: "remote" };
} catch {
  return fallback();                                                // ← đếm là tối ưu hoá
}
```

Hai ca biên:

**Counter trả 0.** `FakeProvider.countTokens` có thể trả 0; một gateway không hỗ
trợ cũng vậy. 0 đọc là "hội thoại rỗng" → không bao giờ nén. Nên 0 bị coi là
không có câu trả lời, quay về ước lượng. Test
`a counter that answers 0 falls back to the estimate` khoá lại.

**Counter ném.** Đếm là tối ưu hoá, không phải chức năng. Ném thì bỏ qua, không
giết lượt.

Về độ chính xác — Phase 3 đo được một điều quan trọng: sai số **gần như hằng số
~2 000 token**, không phải sai số tỉ lệ.

| Lượt | Ước lượng | Thật | Lệch |
|---:|---:|---:|---:|
| 1 | 1 243 | 3 286 | 2 043 |
| 2 | 1 463 | 3 505 | 2 042 |
| 3 | 1 856 | 3 898 | 2 042 |
| 5 | 2 187 | 4 230 | 2 043 |

Hằng số thì **không làm đổi việc có vượt ngưỡng hay không** (trừ khi đặt ngưỡng
đúng sát biên). Đó là lý do mặc định là ước lượng: nó miễn phí, và một round trip
mạng để quyết định có tiết kiệm token là một đánh đổi tồi.

### 4.4. `packages/context/src/cut.ts` — file dễ làm hỏng run nhất

Đây là phần duy nhất của Phase 4 có thể tạo ra hội thoại **không hợp lệ**. Vì vậy
nó là hàm thuần: không provider, không mạng, không đồng hồ.

Bài toán: `tool_use` và `tool_result` là một cặp. API từ chối `tool_result` không
có `tool_use` phía trên, và từ chối `tool_use` không có câu trả lời. Nên chỗ cắt
không phải "index bất kỳ" mà là index mà hội thoại **đang nghỉ**.

Hình dạng thật của hội thoại (mỗi cặp tool là 2 message):

```
[0] user   "fix the bug"            ← boundary (user text)
[1] assistant [tool_use]
[2] user   [tool_result]            ← KHÔNG phải boundary
[3] assistant [tool_use]            ← boundary (ngay sau tool_result)
[4] user   [tool_result]            ← KHÔNG phải boundary
[5] assistant "done"
[6] user   "now add a test"         ← boundary (user text)
```

Luật, 25 dòng:

```ts
function isSafeBoundary(messages, index): boolean {
  const message = messages[index];
  if (message === undefined || index === 0) return false;
  if (isUserText(message)) return true;                      // luật 1
  if (message.role === "assistant") {                        // luật 2
    const previous = messages[index - 1];
    return previous !== undefined && isToolResultMessage(previous);
  }
  return false;
}
```

**Luật 2 không phải để cho đẹp.** Không có nó, một lượt user dài — đúng hình dạng
thật của agent, một prompt và 6 tool call — chỉ có **một** message user text, nên
**không có chỗ nào để cắt**, và "nén trước mỗi provider call" không bao giờ bắn
giữa lượt. Đo được: 5 lần gọi provider, 5 lần `no safe cut point`, 0 lần nén. Đó
là trạng thái của bản cài đặt trước khi sửa.

**Tại sao cắt ở `[3]` là an toàn:** mọi thứ **trước** `[3]` bị bỏ, nên cặp `[1]` +
`[2]` đi cùng nhau. Mọi `tool_use` còn lại trong phần đuôi đều có `tool_result`
của nó ở phía dưới. Không có gì mồ côi.

**`chooseCut` chọn theo trọng lượng, không theo số message:**

```ts
export function chooseCut(messages, keepFraction = 0.4): number {
  const total = messages.reduce((s, m) => s + messageWeight(m), 0);
  let kept = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    kept += messageWeight(messages[i]);
    if (kept / total >= keepFraction) return snapToBoundary(messages, i);
  }
  return -1;
}
```

Vì sao không "giữ N message": một `tool_result` của `read_file` có thể nặng hơn
hai mươi lượt chat. Giữ 40 % **trọng lượng** là chính sách tự co giãn theo nội
dung thật.

**`snapToBoundary` ưu tiên tiến, lùi chỉ khi không còn đường:**

```ts
export function snapToBoundary(messages, desired): number {
  const forward = findCutPoint(messages, desired);
  if (forward !== -1) return forward;
  for (let i = Math.min(desired, messages.length) - 1; i >= 1; i -= 1) {
    if (isSafeBoundary(messages, i)) return i;
  }
  return -1;
}
```

Tiến trước vì nó giữ **nhiều** ngữ cảnh hơn — sai theo hướng đó thì vô hại. Trả
`-1` mới là điều không được làm: một index không an toàn làm hỏng cả run.

### 4.5. `packages/context/src/compactor.ts` — bốn cổng chặn, theo thứ tự

`prepare()` là một chuỗi cổng. Đọc theo thứ tự, mỗi cổng trả về `compacted: false`
kèm `reason` riêng. **Thứ tự quan trọng** — cổng 2 phải đứng trước cổng 3, nếu
không thì nó nén xong mới phát hiện là không thể.

```
prepare(input)
  │
  ├─ Cổng 1: tokens ≤ maxTokens?              → "N tokens ≤ budget M"
  │
  ├─ Cổng 2: maxTokens < sàn?                 → "below the irreducible cost (...)"
  │           sàn = estimateTokens(system, [], tools)     ← 1 214 trên repo này
  │
  ├─ Cổng 3: có chỗ cắt an toàn không?        → "no safe cut point (...)"
  │           cut = chooseCut(messages.slice(pinned))
  │
  ├─ gọi summarize()   ──── lỗi ──→ "summary call failed, sending uncompacted: ..."
  │                    ──── rỗng ─→ "summary came back empty, keeping the full history"
  │
  ├─ Cổng 4: tokensAfter < tokensBefore?      → "summary did not shrink (...)"
  │
  └─ compacted: true, droppedMessages, summary
```

#### Cổng 2 — sàn không thể nén xuống dưới

```ts
const floor = estimateTokens(system, [], tools);
if (this.options.maxTokens < floor) {
  return { messages, report: report({
    reason: `budget ${this.options.maxTokens} is below the irreducible cost ` +
            `(system + tool schemas = ${floor} tokens), so compaction cannot help`,
  }) };
}
```

Sàn = `system` (128 token) + 6 tool schema (1 086 token) = **1 214 token**. Không
thể nén phần này: nó không phải hội thoại, nó là phần khai báo của request.

Không có cổng này thì compactor làm điều tệ nhất có thể: nén, vẫn vượt ngân sách,
rồi lần gọi sau lại nén. **Đo được với ngân sách 900: 18 lần nén trong một lượt**,
mỗi lần tốn một model call, lần nào cũng báo `compacted: true` và lần nào cũng vẫn
vượt. Đây là ranh giới giữa *"đã chạy"* và *"đã giúp"*.

Cổng này cũng có nghĩa: **sàn tăng mỗi lần thêm tool**. Ngân sách đặt đúng 1 214
hôm nay sẽ thành "không thể nén" ở Phase 7 khi có thêm tool MCP.

#### `pinned` — note cũ được viết lại, không bị chồng thêm

```ts
const pinned = messages[0] !== undefined && isSummaryMessage(messages[0]) ? 1 : 0;
const previousNote = pinned === 1
  ? String(messages[0]?.content ?? "").slice(SUMMARY_PREFIX.length).trim()
  : "";

const cut = chooseCut(messages.slice(pinned), keepFraction);
const adjustedCut = cut <= 0 ? -1 : cut + pinned;
const dropped = messages.slice(pinned, adjustedCut);   // bỏ note cũ ra khỏi phần bị bỏ
```

Note cũ **không** phải message để bỏ — nó là bản ghi duy nhất của mọi thứ đã bỏ
trước đó. Nhưng nó cũng **không** được cộng dồn: đo trên run thật, pin và cộng note
mới tạo ra hai note mâu thuẫn —

```
Earlier in this conversation (condensed):
**Files read (no modifications made): ...**     ← note cũ, giờ SAI
...
# Handover note
**Files modified: src/math.ts ...**              ← note mới
```

— và model đi đọc lại `src/math.ts` **13 lượt liên tiếp** để biết cái nào đúng.

Cách đúng: note cũ được đưa vào **làm input** để viết lại, kết quả là **một** note
duy nhất. Prompt nói rõ:

```
The note below was written earlier and is now partly superseded.
Rewrite it, do not append to it:
<earlier-note>...</earlier-note>
```

và system prompt nói rõ ai thắng khi mâu thuẫn:

```
When an earlier note is supplied, it describes work that happened BEFORE the
transcript. Merge it into one note and let the transcript win wherever the two
disagree — a later file edit makes an earlier 'unmodified' claim false.
```

#### `summaryPrompt` — biến message thành chữ, không phải JSON

```ts
function renderMessage(message: TurnMessage): string {
  if (typeof message.content === "string") return `${message.role}: ${message.content}`;
  for (const block of message.content) {
    switch (block.type) {
      case "text":        parts.push(block.text);
      case "thinking":    /* bỏ */ break;
      case "tool_use":    parts.push(`[called ${block.name} ${clip(JSON.stringify(block.input), 300)}]`);
      case "tool_result": parts.push(`[result${block.is_error ? " ERROR" : ""}: ${clip(block.content, 800)}]`);
    }
  }
}
```

Ba cắt tỉa có chủ ý:

- **`thinking` bị bỏ.** Nó là lý luận riêng. Một summary trích lại nó sẽ dạy lượt
  sau suy luận từ bản tóm tắt của chính nó.
- **`tool_use` input cắt 300 ký tự, `tool_result` cắt 800.** Summarizer không cần
  cả file để nói "đã đọc src/math.ts". Nhưng đây là một **mất mát chưa đo** — xem
  Phần 10.
- **Không dùng `JSON.stringify` cho cả message.** Nó toàn là escape noise và tiêu
  context của summarizer vào chỗ vô ích.

#### `withSummary` — chỗ sinh ra hội thoại không hợp lệ

```ts
function withSummary(summary: string, kept: TurnMessage[]): TurnMessage[] {
  const [head, ...rest] = kept;
  if (head === undefined) return [];

  // head có tool_use → note là message riêng, ĐỨNG TRƯỚC head
  if (Array.isArray(head.content) && head.content.some((b) => b.type === "tool_use")) {
    return [{ role: "user", content: `${SUMMARY_PREFIX}\n${summary}` }, head, ...rest];
  }

  // head là text → gộp vào
  const body = typeof head.content === "string"
    ? `— now, continuing:\n${head.content}`
    : "— now, continuing the work described above.";
  return [{ role: head.role, content: `${SUMMARY_PREFIX}\n${summary}\n\n${body}` }, ...rest];
}
```

Nhánh thứ hai là nhánh của run thật ở Phần 3 (lượt 4 `[0]` user string, `[1]`
assistant còn nguyên `tool_use`).

Nhánh thứ nhất là bản sửa của bug 3: gộp vô điều kiện thì **biến mất block
`tool_use`**, đổi nó thành một chuỗi. `tool_result` ở message sau mất cặp và API
từ chối. Test `mid-turn compaction keeps the tool pair` kiểm đúng điều này bằng
cách duyệt toàn bộ message và khẳng định mọi `tool_result` đều có `tool_use`
tương ứng **phía trước nó trong danh sách đã cắt**.

#### Cổng 4 — nén làm phình thì bỏ

```ts
if (after.tokens >= measure.tokens) {
  return { messages, report: report({
    reason: `summary did not shrink the request (${measure.tokens} → ${after.tokens} tokens), ` +
            "keeping the full history so the next attempt has the real text",
  }) };
}
```

Note là output của model. Một note dài trên một round trip ngắn **đắt hơn** hai
message nó thay. Đo được **1 661 → 1 770**. Nếu không có cổng này, một loop hỏi
trước mỗi provider call sẽ **làm phình** đúng cái hội thoại nó định thu nhỏ.

Đây là cổng dễ bỏ sót nhất khi đọc code, vì nó trông như kiểm tra thừa. Nó không
thừa: `tokensAfter >= tokensBefore` đã xảy ra thật, hai lần trong run đầu tiên.

### 4.6. `packages/context/src/provider-summarizer.ts` — 110 dòng, một quyết định

Đây là chỗ **duy nhất** trong `@ai-agent/context` import `@ai-agent/providers`.
Toàn bộ phần còn lại nhận một hàm `Summarize` được inject — giống hệt cách
`@ai-agent/tools` không nằm trong `core`.

```ts
export async function summarizeWithProvider(provider, request): Promise<string> {
  const events = provider.streamTurn({
    model: request.model,
    system: request.system,
    messages: [{ role: "user", content: request.prompt }],
    tools: [],                                            // ← KHÔNG có tool
    maxTokens: Math.max(request.maxTokens, MIN_SUMMARY_TOKENS),   // ← sàn 256
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  });

  let text = "";
  for await (const event of events) {
    if (event.type === "text_delta") text += event.text;   // ← thinking bị bỏ
  }
  return text;
}
```

Ba luật cứng:

**`tools: []`.** Một summarizer gọi được `shell_exec` sẽ chạy lệnh khi user không
còn trong vòng lặp. Test `the summary request carries no tools` khoá lại.

**Sàn `maxTokens = 256`.** Một note bị cắt ở 50 token là note cụt giữa câu, và
note cụt vẫn **thay thế** message thật. Test
`max_tokens is raised to at least 256`.

**`thinking_delta` bị bỏ.** Combo `high` phát thinking dù không được yêu cầu; nó
không được lọt vào note.

Quyết định lớn nhất nằm ở `createCompactor`:

```ts
export interface CreateCompactorOptions {
  model: string;
  maxTokens: number;
  keepFraction?: number;
  summaryMaxTokens?: number;
  remoteCount?: boolean;      // ← mặc định FALSE
}
```

```ts
...(options.remoteCount === true
  ? { counter: (messages, tools) => provider.countTokens(options.model, messages, tools) }
  : {}),
```

**`remoteCount` mặc định tắt**, và đây là quyết định đáng học nhất của file.

Loop hỏi manager **trước mỗi** provider call. `countTokens` là một HTTP round trip
tới `/v1/messages/count_tokens`. Bật vô điều kiện là **gấp đôi số request** của
một session — trả một round trip mạng để quyết định có tiết kiệm token hay không.

Bản đầu tiên của tôi bật nó. Đó là bug thứ tư của phase này, và là loại bug không
test nào bắt được — chỉ đọc lại design mới thấy.

### 4.7. `apps/cli/src/main.ts` — ba biến, một dòng stderr

```ts
const contextMaxTokens = Number(process.env.CONTEXT_MAX_TOKENS ?? 0);   // 0 = tắt
const contextKeepFraction = Number(process.env.CONTEXT_KEEP_FRACTION ?? 0.4);
const contextRemoteCount = process.env.CONTEXT_REMOTE_COUNT === "1";

const context = contextMaxTokens > 0
  ? createCompactor(provider, {
      model, maxTokens: contextMaxTokens,
      keepFraction: Number.isFinite(contextKeepFraction) ? contextKeepFraction : 0.4,
      summaryMaxTokens: 512,
      remoteCount: contextRemoteCount,
    })
  : undefined;

process.stderr.write(
  context === undefined
    ? "context: off (set CONTEXT_MAX_TOKENS=8000 to enable compaction)\n"
    : `context: compact above ${contextMaxTokens} tokens, keep ${contextKeepFraction}\n`,
);
```

**Mặc định tắt.** Phase 3 là baseline; Phase 4 là opt-in để đo được khác biệt
bằng cùng một prompt với cùng một model. Đây cùng triết lý với `TRACE_FILE`:
tính năng im lặng thì không ai biết nó đang tắt.

**In ra stderr, không phải stdout.** Một trạng thái runtime không phải một phần
câu trả lời. Cùng lý do với `tools: 6 (...)` của Phase 3.

**`summaryMaxTokens: 512`** — note là bàn giao, không phải câu trả lời. Cắt chặt
ở đây là cách rẻ nhất để compaction không tốn hơn phần nó tiết kiệm.

Callback khi nén:

```ts
onCompact: (report) => {
  process.stderr.write(
    `\n\x1b[35mcompacted\x1b[0m — ${report.droppedMessages} messages, ` +
      `${report.tokensBefore} → ${report.tokensAfter} tokens (${report.tokenSource})\n`,
  );
},
```

Dòng này là thứ phân biệt "nén đã chạy" với "nén đã giúp" trên màn hình: nếu
`tokensAfter >= tokensBefore` thì cổng 4 đã chặn nó và dòng này **không in ra**.

### 4.8. `apps/cli/src/json-trace.ts` — một dòng trễ, và tại sao

`context` record được loop ghi **trước** `request` record (phải quyết định gửi gì
thì mới gửi được). Nếu gắn trực tiếp như mọi record khác thì quyết định của lượt
N sẽ nằm trên lượt N−1. Nên có buffer:

```ts
let pendingContext: TurnView["context"] | undefined;

if (record.kind === "context") {
  const report = (data.report ?? {}) as Record<string, unknown>;
  pendingContext = {
    compacted: report.compacted === true,
    tokensBefore: Number(report.tokensBefore ?? 0),
    ...
  };
  continue;
}
if (record.kind === "request") {
  current = { ..., ...(pendingContext === undefined ? {} : { context: pendingContext }) };
  pendingContext = undefined;
  turns.push(current);
}
```

Và `summary` là **0** khi không có manager, không phải vắng mặt:

```ts
compactions: turns.filter((t) => t.context?.compacted === true).length,
```

Cùng lý do với `retries: 0` ở Phase 2: key vắng mặt đọc như "chưa đo"; key bằng 0
đọc đúng là "đã đo, và bằng 0".

---

## Phần 5. Cách trace Phase 4

### Mức 1 — màn hình

```
context: compact above 1800 tokens, keep 0.4
...
compacted — 5 messages, 2013 → 1845 tokens (estimate)
```

Nếu **không** thấy dòng `compacted`, ba khả năng: chưa đặt `CONTEXT_MAX_TOKENS`;
hội thoại chưa tới ngưỡng; hoặc một cổng đã chặn. Phân biệt bằng mức 2.

### Mức 2 — lý do từng lượt (hữu ích nhất)

```powershell
node -e "const t=require('./trace.json'); for (const x of t.turns) console.log(x.turn, x.context ? (x.context.compacted ? x.context.tokensBefore+' -> '+x.context.tokensAfter : x.context.reason) : '(no context)')"
```

Kỳ vọng khi mọi thứ đúng:

```
1 1239 tokens ≤ budget 1800
2 1461 tokens ≤ budget 1800
3 1759 tokens ≤ budget 1800
4 2013 -> 1845
5 2077 -> 1825
```

Đọc `reason` như đọc đặc tả. Bốn câu trả lời có nghĩa khác nhau hoàn toàn:

| `reason` | Nghĩa | Phải làm gì |
|---|---|---|
| `N tokens ≤ budget M` | Bình thường | Không gì |
| `below the irreducible cost (...)` | Ngân sách quá thấp | Nâng ngân sách trên sàn |
| `no safe cut point (...)` | Hội thoại quá ngắn | Không gì — chờ nó dài ra |
| `summary did not shrink (...)` | Note đắt hơn phần bị bỏ | Không gì — guard đang làm việc |
| `summary call failed: ...` | Provider lỗi | Xem `http.error` cùng lượt |

### Mức 3 — hình dạng message sau khi nén (quan trọng nhất)

```powershell
node -e "const t=require('./trace.json'); const x=t.turns[3]; console.log(x.request.messages.map(m=>m.role+(typeof m.content==='string'?'(str)':'['+m.content.map(b=>b.type).join(',')+']')).join('\n'))"
```

Kỳ vọng:

```
user(str)
assistant[thinking,text,tool_use]
user[tool_result]
```

Nếu thấy `assistant[str]` thay vì `assistant[tool_use]` → `withSummary` đang gộp
vô điều kiện. Đó là bug 3.

Nếu thấy hai dòng bắt đầu bằng `Earlier in this conversation` → note đang bị chồng.
Đó là bug 4.

### Mức 4 — đọc note thật sự model nhận được

```powershell
node -e "const t=require('./trace.json'); const m=t.turns.at(-1).request.messages[0]; console.log(typeof m.content==='string'?m.content:JSON.stringify(m.content))"
```

Đọc nó như một con người sẽ đọc bàn giao. Ba câu hỏi:

1. Nó có nói **file nào đã sửa** không, hay chỉ "đã sửa bug"?
2. Nó có nói **lệnh gì và kết quả gì** không, hay chỉ "test pass"?
3. Có câu nào nó **biết là sai** so với đĩa hiện tại không?

Đây là mức duy nhất kiểm được chất lượng nội dung. Ba mức trên chỉ kiểm được cơ chế.

### Mức 5 — đọc test như đặc tả

| Test | Đặc tả nó khoá |
|---|---|
| `two boundary kinds` | Chỉ user text và assistant-sau-tool_result được cắt |
| `a tool_result is a user message but not a boundary` | `role: "user"` không đủ để xác định chỗ cắt |
| `a long single user turn IS compactable mid-turn` | Nén giữa lượt phải hoạt động |
| `never leaves a tool_result without its tool_use` | Cặp tool không bao giờ bị tách |
| `mid-turn compaction ... lands note on the assistant turn` | Nhánh `tool_use` của `withSummary` |
| `a failed summary call leaves the conversation untouched` | Rate limit không giết session |
| `a budget below system + tools does not compact at all` | Cổng 2 |
| `a summary that does not shrink the request is discarded` | Cổng 4 |
| `an earlier note is rewritten, not stacked` | Note cũ không bị cộng dồn |
| `is consulted before every provider call` | Vị trí gọi trong loop |
| `a compaction shortens the session, and the shortened version is returned` | `session` được gán lại |
| `a manager that throws does not become a tool error` | Bug của caller phải nổi lên |

---

## Phần 6. Sáu bug của chính Phase 4, và chúng lộ ra thế nào

Phần này quan trọng hơn mọi phần khác, vì nó cho thấy Phase 4 không được viết
đúng ngay lần đầu — và cách nó sai mới là thứ đáng học.

Xếp theo cách chúng lộ ra, vì cách lộ ra quyết định loại bug:

| # | Bug | Lộ ra nhờ | Loại |
|---|---|---|---|
| 1 | Loop nén cho request, không nén cho state | Test đơn vị | Sai logic |
| 2 | Chỉ cắt ở user text → nén giữa lượt không bao giờ bắn | Chạy thật | Sai logic |
| 3 | Gộp note vô điều kiện làm mất `tool_use` | Test đơn vị | Sai logic |
| 4 | Không có sàn → nén 18 lần một lượt | Chạy thật | Sai mục tiêu |
| 5 | Pin note cũ → hai note mâu thuẫn | Chạy thật | Sai mục tiêu |
| 6 | `remoteCount` bật mặc định → gấp đôi request | Đọc lại design | Sai chi phí |

Ba bug đầu là **sai logic**: code không làm điều nó nói. Test bắt được.
Ba bug sau là **sai mục tiêu hoặc sai chi phí**: code làm đúng điều nó được
viết để làm, chỉ là điều đó không giúp gì — hoặc giúp nhưng tốn hơn phần giúp.
Loại này **không test nào bắt được**; chỉ đọc số đo hoặc đọc lại design.

### Bug 1 — loop nén cho request nhưng không nén cho state

**Viết sai:**

```ts
const messages = await this.prepareMessages(session, toolSpecs, compactions);
const request = { ..., messages };
// (không ai gán `session = messages`)
```

**Lộ ra thế nào:** test của loop, ngay lần chạy đầu. `context.calls` có
`messageCount` tăng đơn điệu 1, 3, 5, 7, 9... thay vì răng cưa.

**Triệu chứng nếu ra production:** mỗi lượt user trả tiền cho summary một lần, và
context của session **không bao giờ nhỏ đi**. Trên trace thì nó trông như đang
làm việc — vì `compacted: true` xuất hiện mỗi lượt.

**Sửa:** `session = await this.prepareMessages(...)`, và append vào `session`
chứ không vào `request.messages`.

### Bug 2 — cắt ở đầu lượt thì nén giữa lượt không bao giờ bắn

**Viết sai:** `findCutPoint` chỉ nhận `role === "user" && typeof content === "string"`.

**Lộ ra thế nào:** chạy thật với ngân sách 900 (lúc đó chưa có cổng 2). Trace:

```
turn 1 ... over budget but no safe cut point (needs at least two user turns)
turn 2 ... over budget but no safe cut point
turn 3 ... over budget but no safe cut point
turn 4 ... over budget but no safe cut point
turn 5 ... over budget but no safe cut point
```

Năm lần gọi provider, một prompt user, **không có chỗ cắt nào** — vì hội thoại chỉ
có một message user text, và mọi message sau đó là `tool_result`.

**Sửa:** thêm luật thứ hai — assistant ngay sau `tool_result` cũng là boundary.

**Bài học:** "nén trước mỗi provider call" nghe rất hợp lý và **không sai về vị
trí**, nhưng vô nghĩa nếu hàm cắt không có chỗ để trả về. Comment trong code lúc
đó khẳng định tính năng hoạt động; chỉ có chạy thật mới bác bỏ được nó.

### Bug 3 — gộp note vô điều kiện làm mất block `tool_use`

**Viết sai:**

```ts
function withSummary(summary, kept) {
  const [head, ...rest] = kept;
  return [{ role: head.role, content: `${SUMMARY_PREFIX}\n${summary}\n\n…` }, ...rest];
}
```

`head` có thể là assistant với `content: [{type:"tool_use", ...}]`. Gộp thành chuỗi
là **xoá block đó**.

**Lộ ra thế nào:** test `mid-turn compaction keeps the tool pair`. Nó duyệt từng
message, gặp `tool_result` thì đòi `tool_use` tương ứng đã xuất hiện. Bị `false`.

**Triệu chứng nếu ra production:** API trả 400 ngay lượt sau khi nén — không phải
lỗi im lặng, nhưng là lỗi giết **cả một lượt user** vì một quyết định nội bộ của
runtime.

**Sửa:** hai nhánh, dựa trên việc `head` có `tool_use` hay không.

### Bug 4 — không có sàn, nén 18 lần trong một lượt

**Viết sai:** chỉ kiểm `tokens > maxTokens`, không kiểm "ngân sách này có thể đạt
được không".

**Lộ ra thế nào:** chạy thật với `CONTEXT_MAX_TOKENS=900`. Trace:

```
turn 3  COMPACTED 1661->1770 dropped 3     ← nén mà TOKEN TĂNG
turn 4  COMPACTED 1897->1719 dropped 3
turn 5  COMPACTED 1934->1820 dropped 3
...
turn 18 COMPACTED 1883->1903 dropped 3     ← lại tăng
turn 19 COMPACTED 2004->1658 dropped 3
turn 20 COMPACTED 1910->1769 dropped 3
```

**18 lần nén, 18 model call, và request cuối vẫn vượt ngân sách.** Song song đó,
model đi đọc lại `src/math.ts` **13 lượt liên tiếp** vì note mỗi lần bị viết lại và
mâu thuẫn với note trước.

**Sửa:** hai cổng. Cổng 2 (sàn 1 214) để không cố làm điều không thể; cổng 4
(`after >= before → bỏ`) để nén không bao giờ làm phình.

### Bug 5 — pin note cũ tạo ra hai note mâu thuẫn

**Viết sai:**

```ts
const pinned = isSummaryMessage(messages[0]) ? 1 : 0;
const previousNote = pinned === 1 ? `${messages[0].content}\n\n` : "";
...
const next = withSummary(`${previousNote}${summary}`, kept);   // ← cộng dồn
```

Ý định: note cũ là bản ghi duy nhất của phần đã bỏ, nên phải giữ — đúng. Nhưng
cách giữ là **cộng dồn** vào note mới, tức là không bao giờ viết lại nó.

**Lộ ra thế nào:** chạy thật, đọc message `[0]` của lượt 7:

```
Earlier in this conversation (condensed):
**Handover note**
**Files read (no modifications made):**
- `src/math.ts` — 7 lines; `add(a, b)` returns `a - b` when either argument is negative...
...

# Handover note
## Request
...
## Files modified
- `src/math.ts` — removed the buggy negative branch...
```

Note trên khẳng định "no modifications made" và trích file **7 dòng**; note dưới
khẳng định "removed the buggy negative branch". File thật trên đĩa có **4 dòng**.

**Triệu chứng:** model đọc lại `src/math.ts` **13 lượt liên tiếp** trong cùng một
lượt user, vì nó không biết bản nào đúng. Trace cho thấy rõ: `read_file` lặp đi
lặp lại trả về cùng 4 dòng.

**Sửa:** note cũ không được cộng dồn — nó được đưa vào **làm input** để viết lại:

```ts
const previousNote = String(messages[0]?.content ?? "")
  .slice(SUMMARY_PREFIX.length)
  .trim();
const summary = await this.options.summarize({
  prompt: summaryPrompt(dropped, previousNote === "" ? undefined : previousNote),
});
const next = withSummary(summary, kept);      // ← chỉ một note
```

Và prompt nói rõ ai thắng khi mâu thuẫn: `let the transcript win wherever the two
disagree`.

**Bài học:** "giữ thông tin cũ" và "không bao giờ viết lại thông tin cũ" không
phải cùng một yêu cầu. Pin là cách dễ nhất để giữ, và nó sinh ra một chồng note
không ai đối chiếu.

### Bug 6 — `remoteCount` bật mặc định làm gấp đôi số request

**Viết sai:**

```ts
// createCompactor
const compactorOptions: CompactorOptions = {
  summarize,
  maxTokens: options.maxTokens,
  counter: (messages, tools) => provider.countTokens(options.model, messages, tools),  // ← luôn bật
};
```

Nghe rất hợp lý: con số chính xác tốt hơn con số ước lượng. Nhưng:

- Loop hỏi manager **trước mỗi** provider call, không phải mỗi lượt user.
- `countTokens` là một HTTP `POST /v1/messages/count_tokens`.

Nên một lượt 5 provider call có **5 request đếm + 5 request trả lời** — gấp đôi.
Và trên gateway này, `count_tokens` trả về **SSE**, không phải JSON (đã ghi ở
`docs/roadmap.md`), nên nó còn có xác suất lỗi parse cao hơn một request thường.

**Lộ ra thế nào:** không test nào bắt được. Test với `FakeProvider` vẫn xanh, vì
`FakeProvider.countTokens` là tính toán cục bộ — miễn phí. Cái đắt chỉ xuất hiện
khi có mạng thật. Bug lộ ra khi **đọc lại design** và tự hỏi "cái này chạy bao
nhiêu lần trong một session?".

**Sửa:** đổi `counter` thành opt-in qua `remoteCount`, mặc định tắt, và viết lý do
vào chính interface:

```ts
/**
 * **Off by default, and that is the important decision.** `countTokens` is an
 * HTTP round trip. The loop asks the manager before *every* provider call, so
 * wiring the remote counter in unconditionally doubles the number of requests.
 */
remoteCount?: boolean;
```

**Bài học:** đây là loại bug tệ nhất trong ba loại — nó không sai, nó chỉ **đắt**,
và **test offline không bao giờ thấy được**. Nó chỉ lộ ra khi bạn đếm số lần một
hàm được gọi trong một session thật.

### Bảng tổng kết: loại bug ↔ loại test bắt được

| Loại | Bug | Bắt bằng | Có tự động không? |
|---|---|---|---|
| Sai logic | 1, 3 | Test đơn vị | **Có** |
| Sai logic | 2 | Chạy thật, đọc `reason` | Không |
| Sai mục tiêu | 4, 5 | Chạy thật, đọc `tokensBefore/After` và note | Không |
| Sai chi phí | 6 | Đọc lại design | Không |

Ba trong bốn loại chỉ lộ ra bằng cách **chạy thật và đọc số đo**. Đó là lý do mỗi
lần sửa Phase 4 tôi đều chạy lại với `TRACE_FILE` bật, chứ không chỉ tin vào test
xanh.

---

## Phần 7. Những lỗi hay gặp

| Triệu chứng | Nguyên nhân | Sửa |
|---|---|---|
| Không thấy dòng `context:` khi khởi động | `CONTEXT_MAX_TOKENS` chưa đặt | Đặt, ví dụ `1800` |
| `compacted` không bao giờ xuất hiện, `reason` là `≤ budget` | Ngưỡng cao hơn hội thoại thật | Hạ ngưỡng, nhưng phải **trên** 1 214 |
| Mọi lượt đều `below the irreducible cost` | Ngưỡng dưới sàn | Nâng ngưỡng hoặc bỏ tool bớt (`TOOL_EXCLUDE`) |
| Nén xong model vẫn hỏi lại thông tin cũ | Note thiếu chi tiết | Xem Phần 5 mức 4 |
| Nén xong API trả 400 | `withSummary` gộp mất `tool_use` | Kiểm Phần 5 mức 3 |
| Mỗi lượt chậm thêm ~400 ms | `CONTEXT_REMOTE_COUNT=1` | Bỏ nó đi |
| REPL: lượt sau nén lại từ đầu | Caller không dùng `result.messages` | `history = result.messages` |
| Trace không có `turns[].context` | Manager chưa được truyền vào loop | Kiểm `...(context === undefined ? {} : { context })` |

---

## Phần 8. Lệnh dùng hằng ngày

```powershell
# máy này chưa enable được corepack shim (cần admin) → luôn dùng `corepack pnpm`
corepack pnpm test
corepack pnpm typecheck
corepack pnpm lint

# Tắt compaction (mặc định): hành vi Phase 3
corepack pnpm agent "Read src/math.ts and tell me the bug in one sentence."

# Bật, có trace
$env:CONTEXT_MAX_TOKENS="1800"; $env:TRACE_FILE="trace-phase4.json"
corepack pnpm sandbox:reset
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass. Read the file first."

# Lý do từng lượt
node -e "const t=require('./trace-phase4.json'); for (const x of t.turns) console.log(x.turn, x.context ? (x.context.compacted ? x.context.tokensBefore+' -> '+x.context.tokensAfter : x.context.reason) : '(no context)')"

# Hình dạng message sau khi nén
node -e "const t=require('./trace-phase4.json'); const x=t.turns[3]; console.log(x.request.messages.map(m=>m.role+(typeof m.content==='string'?'(str)':'['+m.content.map(b=>b.type).join(',')+']')).join('\n'))"

# Note thật model nhận được
node -e "const t=require('./trace-phase4.json'); const m=t.turns.at(-1).request.messages[0]; console.log(typeof m.content==='string'?m.content:JSON.stringify(m.content))"

cd sandbox; node --test; cd ..            # 3/3 pass
Remove-Item Env:\CONTEXT_MAX_TOKENS, Env:\TRACE_FILE
corepack pnpm sandbox:reset               # về baseline 1 pass / 2 fail

# Test nhanh từng file
npx vitest run packages/context/src/cut.test.ts
npx vitest run packages/context/src/compactor.test.ts
npx vitest run packages/core/src/loop-context.test.ts
npx vitest run -t "does not shrink"
```

---

## Phần 9. Checklist: bạn đã hiểu Phase 4 chưa?

1. Manager được gọi **trước mỗi provider call** hay **mỗi lượt user**? Vì sao?
2. `session` bị gán lại ở đâu, và điều gì xảy ra nếu không gán?
3. Có bao nhiêu loại boundary an toàn? Loại thứ hai tồn tại để chống lỗi gì?
4. Vì sao `tool_result` là `role: "user"` nhưng **không** phải boundary?
5. `chooseCut` chọn theo số message hay theo trọng lượng? Vì sao?
6. Sàn không thể nén xuống dưới là gì, gồm những gì, bằng bao nhiêu trên repo này?
7. Nếu ngân sách **thấp hơn** sàn mà không có cổng 2, chuyện gì xảy ra? Đo được bao nhiêu lần?
8. Vì sao phải kiểm `tokensAfter < tokensBefore`? Đã đo được con số nào?
9. Note cũ được xử lý thế nào — pin, cộng dồn, hay viết lại? Vì sao?
10. `withSummary` có hai nhánh. Nhánh nào bảo toàn `tool_use`, và test nào khoá nó?
11. Vì sao `remoteCount` mặc định **tắt**? Bật nó tốn gì?
12. Ước lượng token lệch theo kiểu gì — tỉ lệ hay hằng số? Số đo là bao nhiêu?
13. Vì sao `context` record phải buffer trong `json-trace.ts`?
14. Bốn câu `reason` khác nhau nói bốn điều gì, và bạn phản ứng thế nào với từng câu?

---

## Phần 10. Còn gì chưa đo (đừng giả định)

- **Chưa biết compaction có làm agent trả lời *đúng* hơn không.** Đo được: request
  nhỏ hơn, note đúng sự thật. Chưa có thí nghiệm so sánh chất lượng câu trả lời
  có/không nén trên cùng một task. Đó là việc của Phase 6.
- **`keepFraction = 0.4` là phỏng đoán.** Chưa quét giá trị. Trên repo 3 file thì
  mọi giá trị đều ổn; cần repo lớn hơn mới phân biệt được.
- **Sàn 1 214 token là của repo này, với 6 tool này.** Thêm tool thì sàn tăng. Chưa
  có cảnh báo tự động; chỉ có `reason` trong trace.
- **Cắt 800 ký tự cho một `tool_result` khi đưa vào prompt tóm tắt** là tuỳ ý. Một
  file 400 dòng bị cắt còn 800 ký tự. Chưa đo mất mát này.
- **Model đang tin note thay vì tin đĩa.** Trace cho thấy sau khi nén, model không
  đọc lại `test/math.test.ts` mà vẫn biết 3 test — vì note có ghi. Đó là tin tốt,
  nhưng chưa đo tỉ lệ note sai dẫn tới hành động sai.
- **`FakeProvider.countTokens` là ước lượng cục bộ**, nên test `remote` chỉ kiểm
  provenance, không kiểm con số thật. Chưa có test end-to-end với endpoint thật.
- **Chưa đo chi phí tổng của compaction.** Mỗi lần nén là một model call (~500
  output token). Trên một session 30 lượt có 10 lần nén, chi phí đó có thể lớn hơn
  phần tiết kiệm. Chưa có số.
- **Chưa thử nén khi có `write_file` nội dung lớn trong một `tool_result`.** Ngưỡng
  800 ký tự sẽ cắt mất phần lớn nội dung đó, và note có thể ghi sai file trông
  như thế nào.