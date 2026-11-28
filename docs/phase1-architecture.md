# Kiến trúc Agent — giải thích từ đầu đến cuối

> Toàn bộ tài liệu này bám vào **source code hiện tại** (tag `phase-1` + commit trace).
> Không có phần nào là "kiến trúc dự kiến". Mỗi khẳng định đều kèm `file:function`.
> Không sửa file nào — chỉ đọc và mô tả.

---

## Phần 0. Bản đồ file — ai chịu trách nhiệm gì

```
apps/cli/src/main.ts        ← entry point, lắp ráp, hiển thị
apps/cli/src/tools.ts       ← 2 tool: read_file, write_file + path jail
apps/cli/src/json-trace.ts  ← ghi trace ra file (interface ở core, writer ở đây)
packages/core/src/loop.ts   ← AgentLoop: vòng lặp, ghép event, chạy tool
packages/core/src/messages.ts  ← định nghĩa TurnMessage / ContentBlock
packages/core/src/provider.ts  ← hợp đồng ModelProvider + TurnEvent
packages/core/src/tools.ts     ← hợp đồng Tool
packages/core/src/trace.ts     ← hợp đồng TraceSink
packages/providers/src/nineRouter.ts  ← gọi HTTP tới 9router
packages/providers/src/sse.ts         ← bytes → SSE frame
packages/providers/src/anthropic.ts   ← SSE frame → TurnEvent
packages/providers/src/fake.ts        ← provider giả cho test
```

Ranh giới duy nhất cần nhớ: **`core` không import `providers`**. Kiểm bằng:

```powershell
Select-String -Path packages/core/src/*.ts -Pattern "@ai-agent/providers"   # phải rỗng
```

| Tầng | Biết gì | Không biết gì |
|---|---|---|
| `core` | `ModelProvider`, `Tool`, `TurnEvent` | HTTP, SSE, 9router, file, MCP |
| `providers` | HTTP, SSE, 9router | loop, tool, sandbox |
| `apps/cli` | file system, terminal, env | cách parse SSE bên trong |

---

## Phần 1. Flow từ User Message đến Final Answer

### 1.1. Chuẩn bị (một lần, trước mọi lượt)

`main()` trong `apps/cli/src/main.ts:56`:

1. `ensureSandbox()` (`main.ts:178`) xoá `sandbox/` rồi copy lại từ `fixtures/sample-repo/`.
2. Dựng `NineRouterProvider({ baseUrl, apiKey })`.
3. Dựng `AgentLoop({ provider, tools, model, system, maxTokens, onEvent, onToolStart, onToolEnd })`
   (`main.ts:101`).
4. `AgentLoop` constructor (`loop.ts:148`) dựng `toolsByName: Map<string, Tool>` — tra tool
   theo tên O(1).

Cấu hình được chốt **một lần** ở đây; loop không đọc `process.env` ở đâu cả. Đó là lý do
test được loop mà không cần môi trường.

### 1.2. Một câu lệnh đi qua 6 chặng

```
main.ts:runTurn(loop, text, history)          ← main.ts:162
   └─ loop.run(history, text, sandboxDir)     ← loop.ts:159
        ├─ provider.streamTurn(request)       ← nineRouter.ts:67
        │    ├─ readBody(response.body)       ← sse.ts:168
        │    ├─ parseSseStream(...)           ← sse.ts:153
        │    └─ anthropicEvents(...)          ← anthropic.ts:59
        ├─ applyEvent(draft, event)           ← loop.ts:88
        ├─ finalizeToolInputs(draft)          ← loop.ts:122
        └─ runTool(call, cwd, turn)           ← loop.ts:246
             └─ tool.execute(input, ctx)      ← apps/cli/src/tools.ts:36 / 63
```

Sáu chặng này là toàn bộ chương trình. Không có gì khác.

---

## Phần 2. Sequence diagram — flow thật trong code

### 2.1. Lượt có gọi tool (trường hợp chính)

Ví dụ: `pnpm agent "Read src/math.ts and tell me the bug"`, model `high`.

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant CLI as main.ts<br/>main/runTurn
    participant Agent as AgentLoop<br/>loop.ts:run
    participant Prov as NineRouterProvider<br/>nineRouter.ts:streamTurn
    participant SSE as sse.ts<br/>parseSseStream
    participant Anth as anthropic.ts<br/>anthropicEvents
    participant Tool as read_file<br/>tools.ts:execute

    User->>CLI: "Read src/math.ts and tell me the bug"
    CLI->>CLI: ensureSandbox() — reset sandbox/
    CLI->>Agent: run([], userText, sandboxDir)

    Agent->>Agent: messages = [...history, {role:user, content:userText}]
    Agent->>Agent: toolSpecs = tools.map(name, description, inputSchema)

    rect rgb(235, 245, 255)
    Note over Agent,Anth: TURN 1
    Agent->>Agent: turns = 1
    Agent->>Agent: trace("request", payload)
    Agent->>Prov: streamTurn({model, system, messages, tools, maxTokens})

    Prov->>Prov: body = {..., stream: true}
    Prov->>Prov: fetch POST /v1/messages
    Prov-->>Agent: http.response 200 (trace)
    Prov->>SSE: readBody(response.body)
    SSE-->>Anth: SseFrame (message_start)
    Anth-->>Agent: (no event)
    SSE-->>Anth: SseFrame (content_block_start text)
    Anth-->>Agent: (no event — chỉ tool_use mới phát)
    SSE-->>Anth: content_block_delta text_delta
    Anth-->>Agent: {type:"text_delta", text:"I'll read..."}
    Agent->>Agent: applyEvent → draft.blocks[0] = text
    Agent->>CLI: onEvent → process.stdout.write(text)
    CLI-->>User: "I'll read the file first."

    SSE-->>Anth: content_block_start tool_use id=call_b597... name=read_file
    Anth-->>Agent: {type:"tool_use_start", index:1, id, name}
    Agent->>Agent: draft.blocks[1] = {type:tool_use, input:{}}

    SSE-->>Anth: content_block_delta input_json_delta partial_json='{"path":'
    Anth-->>Agent: {type:"tool_use_delta", index:1, partialJson}
    Agent->>Agent: jsonByIndex[1] += fragment
    SSE-->>Anth: input_json_delta partial_json='"src/math.ts"}'
    Anth-->>Agent: {type:"tool_use_delta", ...}
    Agent->>Agent: jsonByIndex[1] += fragment

    SSE-->>Anth: message_delta usage + stop_reason
    Anth-->>Agent: {type:"usage", ...}
    Anth-->>Agent: {type:"stop", reason:"tool_use"}
    Agent->>Agent: stopReason = "tool_use"

    Note over Agent: stream kết thúc
    Agent->>Agent: finalizeToolInputs(draft)<br/>JSON.parse('{"path":"src/math.ts"}')
    Agent->>Agent: messages.push({role:"assistant", content:draft.blocks})
    Agent->>Agent: toolCalls = [read_file{path:src/math.ts}]

    Agent->>Tool: runTool() → execute({path:"src/math.ts"}, {cwd, signal})
    Tool->>Tool: resolveInside(cwd, path) — chặn thoát sandbox
    Tool->>Tool: fs.readFile(...)
    Tool-->>Agent: {content:"/** Adds two numbers..."}
    Agent->>Agent: results.push({type:"tool_result", tool_use_id:"call_b597...", content})
    Agent->>Agent: messages.push({role:"user", content:results})
    end

    rect rgb(240, 255, 240)
    Note over Agent,Anth: TURN 2
    Agent->>Agent: turns = 2 — messages giờ có 3 phần tử
    Agent->>Prov: streamTurn(...)
    Prov->>SSE: readBody
    SSE-->>Anth: frames
    Anth-->>Agent: text_delta × N
    Anth-->>Agent: {type:"stop", reason:"end_turn"}
    Agent->>Agent: applyEvent → draft.blocks
    Agent->>Agent: messages.push(assistant)
    Agent->>Agent: toolCalls.length === 0 → return
    end

    Agent-->>CLI: {messages, text, stopReason:"end_turn", turns:2, usage}
    CLI->>CLI: in usage line
    CLI-->>User: Final Answer
```

### 2.2. Điều kiện kết thúc — nhìn bằng diagram

```mermaid
flowchart TD
    A[loop.run gọi] --> B[turns = 0<br/>messages = history + user]
    B --> C{turns < maxTurns?}
    C -- không --> Z1[throw LoopLimitError<br/>loop.ts:239]
    C -- có --> D["turns += 1<br/>request = {model, system, messages, tools, maxTokens}"]
    D --> E["for await provider.streamTurn(request)"]
    E --> F[applyEvent từng event<br/>ghi usage, stopReason, blocks]
    F --> G["finalizeToolInputs(draft)<br/>JSON.parse tham số tool"]
    G --> H["messages.push(assistant)"]
    H --> I{"stopReason !== 'tool_use'<br/>HOẶC toolCalls.length === 0 ?"}
    I -- đúng --> Z2["return {messages, text, stopReason, turns, usage}<br/>loop.ts:228"]
    I -- sai --> J["for call of toolCalls:<br/>runTool(call, cwd, turn)"]
    J --> K["messages.push({role:'user', content:results})"]
    K --> C
```

Ba điểm dừng, đúng ba nhánh trong code:

| Điều kiện | Nơi | Kết quả |
|---|---|---|
| `stopReason !== "tool_use"` **hoặc** không có tool call | `loop.ts:220` | trả `LoopResult` — đường bình thường |
| `turns >= maxTurns` (mặc định 20) | `loop.ts:183` + `loop.ts:239` | throw `LoopLimitError` |
| provider throw (mạng, 401, error frame) | `nineRouter.ts:121`, `anthropic.ts:67` | nổi lên `main.ts`, in lỗi |

Nhánh thứ nhất có **hai vế nối bằng `||`**. Vế thứ hai (`toolCalls.length === 0`) bảo vệ
trường hợp model nói `stop_reason: "tool_use"` nhưng không kèm block nào — không có vế này
thì loop quay lại gửi request mà không thêm gì, chạm `maxTurns` vô ích.

### 2.3. Đường lỗi tool

```mermaid
flowchart LR
    A[runTool] --> B{tool có trong<br/>toolsByName?}
    B -- không --> C["tool_result is_error:true<br/>'Unknown tool ... Available: ...'"]
    B -- có --> D["tool.execute(input, ctx)"]
    D -- promise resolve --> E["tool_result<br/>content = result.content"]
    D -- throw --> F["tool_result is_error:true<br/>'Tool ... threw: ...'"]
    C --> G[loop tiếp tục<br/>model đọc lỗi và thử lại]
    E --> G
    F --> G
```

Cả ba nhánh đều **trả về**, không nhánh nào throw ra khỏi `runTool`. Đây là quyết định cố ý
(`loop.ts:252-284`): một tool sai không được giết cả session.

---

## Phần 3. Quản lý Conversation, Messages, Context

### 3.1. Kiểu dữ liệu thật

`packages/core/src/messages.ts`:

```ts
export type Role = "user" | "assistant";

export interface TurnMessage {
  role: Role;
  content: string | ContentBlock[];
}

export type ContentBlock = TextBlock | ThinkingBlock | ToolUseBlock | ToolResultBlock;
```

Bốn loại block, mỗi loại một nhiệm vụ:

| Block | Ai tạo | Chứa |
|---|---|---|
| `TextBlock` | model, qua `text_delta` | chữ model nói |
| `ThinkingBlock` | model combo | suy nghĩ nội bộ, **không** vào output người dùng |
| `ToolUseBlock` | model, qua `tool_use_start` + delta | `id`, `name`, `input` |
| `ToolResultBlock` | ta, trong `runTool` | `tool_use_id`, `content`, `is_error?` |

`content` là `string | ContentBlock[]` vì API cho phép cả hai. Trong repo, message của ta
luôn dùng mảng block; dạng string chỉ xuất hiện khi `textOfLast` gặp message do probe tay.

### 3.2. Context là gì trong code này — nói thẳng

**Không có abstraction "context" ở Phase 1.** "Context" chính là biến `messages` trong
`loop.run`. Ba sự thật cần nhớ:

1. **Mỗi lượt gửi lại toàn bộ `messages`.** `loop.ts:185` dựng `request` với `messages`
   nguyên mảng. Không có delta, không có session id. Bằng chứng trong trace:
   lượt 1 `messages.length = 1`, lượt 2 `messages.length = 3`.

2. **Không có cắt tỉa, không có tóm tắt.** `messages` chỉ tăng trong một `run`. Không có
   giới hạn token nào được kiểm tra trước khi gửi; nếu vượt context window, model trả lỗi
   và `nineRouter.ts:121` ném nó lên.

3. **`history` được copy, không bị sửa.** `loop.ts:162`:
   ```ts
   const messages: TurnMessage[] = [...history, { role: "user", content: userText }];
   ```
   Caller giữ mảng gốc. Trong REPL, `main.ts:150` mới là chỗ nối tiếp:
   ```ts
   history = result.messages;
   ```
   Nghĩa là trí nhớ giữa các câu nằm ở **CLI**, không ở loop.

`packages/context/` hiện chỉ có `packageName(): string`. Đó là chỗ Phase 4 sẽ đặt
compaction. Đừng giả định nó đang làm gì — nó chưa làm gì.

### 3.3. `countTokens` — đã khai báo, chưa ai gọi

`provider.ts:57` và `nineRouter.ts:151` có `countTokens`, nhưng:

```powershell
Select-String -Path packages/**/src/*.ts -Pattern "countTokens"
```

chỉ ra khai báo + định nghĩa, **không có call site**. Đây là hợp đồng đặt trước cho Phase 4.
Nói cách khác: hiện tại không có cơ chế nào biết mình sắp vượt giới hạn.

### 3.4. Ba loại "state" trong hệ thống

| State | Sống ở đâu | Sống bao lâu |
|---|---|---|
| `messages` (trong một run) | biến local `loop.ts:162` | đến khi `run` return |
| `history` (giữa các câu REPL) | `main.ts:143` | đến khi process thoát |
| Trace records | `JsonFileTrace.records` | đến khi `write()` |

Không có persistence nào khác. Tắt process là mất hết. `--resume` thuộc Phase 6.

---

## Phần 4. LLM quyết định gọi Tool thế nào

### 4.1. Phía prompt — model được "mời" gọi tool

Model không tự biết có tool. `loop.ts:163` gửi kèm `toolSpecs`:

```ts
const toolSpecs = tools.map(({ name, description, inputSchema }) => ({
  name, description, inputSchema,
}));
```

Với `read_file` (`apps/cli/src/tools.ts:27`), model nhận:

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

`description` là **hướng dẫn cho model**, không phải comment cho người. Đổi mô tả là đổi
hành vi — đây là đòn điều khiển rẻ nhất khi agent chọn sai tool.

### 4.2. Phía model — quyết định thể hiện ra bằng `stop_reason`

Model không "gọi" gì. Nó **sinh văn bản** có cấu trúc. Tín hiệu nằm ở `stop_reason`:

| `stop_reason` | Nghĩa | Loop làm gì |
|---|---|---|
| `tool_use` | "tôi muốn gọi tool" | chạy tool, gửi lại, lặp |
| `end_turn` | "xong rồi" | dừng, trả kết quả |
| `max_tokens` | "hết chỗ viết" | dừng (vì khác `tool_use`) |
| khác | — | `anthropic.ts:stopReasonOf` map về `"other"` → dừng |

`stopReasonOf` (`anthropic.ts:29`) nhận `end_turn`, `stop_sequence`, `tool_use`, `max_tokens`;
mọi giá trị lạ quy về `"other"`. Vì `"other" !== "tool_use"`, một stop_reason lạ **dừng loop**
chứ không treo. Đó là lựa chọn fail-safe.

### 4.3. Phía parse — model nói "gọi tool" thành object

Ba event liên quan, đến theo thứ tự:

```
tool_use_start  { index, id, name }
tool_use_delta  { index, partialJson }   × N
```

`applyEvent` (`loop.ts:102-114`):

```ts
case "tool_use_start":
  draft.blocks.push({ type: "tool_use", id: event.id, name: event.name, input: {} });
  draft.jsonByIndex.set(event.index, "");
case "tool_use_delta":
  draft.jsonByIndex.set(event.index, (draft.jsonByIndex.get(event.index) ?? "") + event.partialJson);
```

Điểm dễ sai: **ghép theo `index`, không theo thứ tự block**. Lý do thấy trong fixture combo
(`fixtures/captures.ts`, `SSE_COMBO_THINKING`): một lượt có `thinking` ở index 0 và
`tool_use` ở index 1. Ghép theo vị trí sẽ gắn tham số của tool này sang tool khác.

`finalizeToolInputs` (`loop.ts:122`) parse **một lần** sau khi stream xong:

```ts
const indices = [...draft.jsonByIndex.keys()].sort((a, b) => a - b);
toolBlocks.forEach((block, i) => {
  const raw = index === undefined ? "" : (draft.jsonByIndex.get(index) ?? "");
  if (raw.trim() === "") { block.input = {}; return; }
  try { block.input = JSON.parse(raw); } catch { block.input = {}; }
});
```

Hai hành vi phòng thủ:
- Không có fragment → `{}`, không throw. Tool nào cần `path` sẽ tự từ chối ở bước validate.
- JSON hỏng → `{}`, không throw. Lỗi trở thành "thiếu tham số", model đọc và sửa.

### 4.4. Phía thực thi — backend quyết định có làm hay không

`runTool` (`loop.ts:246`) là hàng rào duy nhất. Nó:

1. Tra `this.toolsByName.get(call.name)`.
2. Dựng `ToolContext = { cwd, signal }` — `cwd` là `sandboxDir` do `main.ts` truyền.
3. `await tool.execute(call.input, context)`.
4. Bọc kết quả hoặc lỗi thành `ToolResultBlock`.

Bên trong tool, `resolveInside` (`apps/cli/src/tools.ts:17`) chặn thoát sandbox:

```ts
if (target !== root && !target.startsWith(root + sep)) {
  throw new Error(`path escapes the sandbox: ${path}`);
}
```

`root + sep` chứ không phải `root`: nếu chỉ `startsWith(root)`, đường dẫn
`/tmp/sandbox-evil` sẽ lọt.

**Đây là điểm quan trọng nhất của vai trò "backend thực thi".** Model đề xuất, chương trình
quyết định. Muốn thêm phê duyệt của người dùng, chèn vào `runTool` trước bước 3 — đó chính
là chỗ `onToolStart` (`loop.ts:247`) đang được gọi, và comment ở `loop.ts:39` nói rõ
"the Phase 5 permission hook lives here".

---

## Phần 5. Tool Result quay lại Messages thế nào

### 5.1. Ba bước trong code

```ts
// loop.ts:231-235
const results: ToolResultBlock[] = [];
for (const call of toolCalls) {
  results.push(await this.runTool(call, cwd, turns));
}
messages.push({ role: "user", content: results });
```

Bước 1: chạy **tuần tự** (`await` trong vòng `for`), không song song. Hai tool call trong
một lượt sẽ chạy lần lượt — đơn giản, dễ trace, và tránh tranh chấp file. Đổi sang
`Promise.all` là thay đổi một dòng, kèm rủi ro về thứ tự và lỗi.

Bước 2: gom tất cả kết quả vào **một** message `role: "user"`, không phải mỗi kết quả một
message. Phù hợp với cách API ghép `tool_use` ↔ `tool_result`.

Bước 3: vòng `while` quay lại đầu, gửi `messages` mới.

### 5.2. Hình dạng kết quả thật

Từ trace (xem `docs/phase1-trace-walkthrough.md`), lượt 2 gửi 3 message:

```
[0] user      : Read src/math.ts and test/math.test.ts...
[1] assistant : [text]      "I'll read both files..."
                [tool_use]  id=call_b597... name=read_file input={"path":"src/math.ts"}
                [tool_use]  id=call_deb3... name=read_file input={"path":"test/math.test.ts"}
[2] user      : [tool_result] tool_use_id=call_b597... content="/** Adds two numbers..."
                [tool_result] tool_use_id=call_deb3... content="import assert from..."
```

`tool_use_id` khớp chính xác id model sinh ở `[1]`. Đây là sợi dây duy nhất nối ý định với
kết quả; lệch id là API từ chối request.

### 5.3. Vì sao `role: "user"`

Đó không phải lựa chọn của repo — đó là quy ước của Anthropic Messages API: model đóng vai
assistant, kết quả tool là thông tin phía người dùng cung cấp. `TurnMessage` chỉ cho
`"user" | "assistant"` (`messages.ts:12`), không có role `"tool"`, đúng như wire format.

### 5.4. Trace chứng minh điều này

Nếu bạn muốn tự thấy, một lệnh:

```powershell
$env:TRACE_FILE="trace.json"; corepack pnpm agent "Read src/math.ts"; Remove-Item Env:\TRACE_FILE
node -e "const t=require('./trace.json');console.log(JSON.stringify(t.turns[1].request.messages,null,2))"
```

---

## Phần 6. Agent Loop — cơ chế lặp và kết thúc

### 6.1. Toàn bộ loop là 78 dòng

`loop.ts:183-236`. Đọc theo ba khối:

```
MỞ ĐẦU MỖI LƯỢT
  turns += 1
  request = { model, system, messages, tools: toolSpecs, maxTokens }
  trace("request", payload)

ĐỌC STREAM
  draft = newDraft()
  for await (event of provider.streamTurn(request))
      usage | stopReason | applyEvent(draft, event)
      onEvent(event)                    ← chỗ CLI in chữ ra
  finalizeToolInputs(draft)
  messages.push({ role: "assistant", content: draft.blocks })

QUYẾT ĐỊNH
  if (stopReason !== "tool_use" || toolCalls.length === 0) return ...
  chạy tool → messages.push({ role: "user", content: results })
  → quay lại MỞ ĐẦU
```

### 6.2. Ba thứ được reset mỗi lượt, ba thứ được giữ

| Reset mỗi lượt | Giữ qua các lượt |
|---|---|
| `draft` (`loop.ts:197`) | `messages` (`loop.ts:162`) |
| `stopReason` (`loop.ts:198`) | `turns` |
| `draft.jsonByIndex` | `usage` (lấy bản mới nhất) |

`usage` chỉ giữ **lượt cuối**. Nếu một lượt không có `usage` (ví dụ combo trả 0), giá trị
của lượt trước còn nguyên. Đây là lý do trace cần lưu usage theo từng lượt —
`json-trace.ts:applyEvent` làm việc đó, còn `LoopResult.usage` thì không.

### 6.3. Vì sao `onEvent` là callback, không phải generator

Comment ở `loop.ts:11-13` nói rõ: caller cần in chữ **ngay khi đến**. Nếu `run` trả về một
generator, caller phải tự điều khiển vòng lặp và không thể vừa in vừa chờ tool. Callback
cho phép loop giữ quyền điều khiển nhịp, caller chỉ quan sát.

Hệ quả thực tế: `main.ts:108` in `text_delta` ra stdout; toàn bộ phần hiển thị nằm ở CLI,
loop không biết gì về màu sắc hay terminal.

### 6.4. `maxTurns` — phanh chứ không phải giải pháp

`maxTurns` mặc định 20 (`loop.ts:161`). Comment ở `loop.ts:17-18` nói thẳng: đây là "cheap
defence", cái thật sự là **tool phải tạo ra tiến triển**. `maxTurns` chỉ biến treo vô hạn
thành lỗi bắt được.

Một điều đáng biết: `maxTurns` đếm **lượt gọi provider**, không phải lượt gọi tool. Một lượt
có thể chứa nhiều tool call song song, nên 20 lượt có thể là 40+ tool execution.

---

## Phần 7. Vai trò từng file / class / function

### `packages/core/src/loop.ts`

| Thành phần | Trách nhiệm | Ghi chú |
|---|---|---|
| `AgentLoop` (`:144`) | giữ options + `toolsByName` | khởi tạo một lần |
| `AgentLoop.run` (`:159`) | một user turn đến khi xong | hàm quan trọng nhất |
| `AgentLoop.runTool` (`:246`) | tra tool, chạy, bọc kết quả/lỗi | hàng rào an toàn |
| `AgentLoop.trace` (`:242`) | ghi trace, bỏ qua nếu không có sink | 1 dòng |
| `applyEvent` (`:88`) | TurnEvent → block | ghép text/thinking/tool |
| `finalizeToolInputs` (`:122`) | parse JSON đã ghép | sau khi stream xong |
| `newDraft` (`:77`) | khởi tạo buffer lượt | reset mỗi lượt |
| `textOfLast` (`:298`) | text của assistant message cuối | cho `LoopResult.text` |
| `LoopLimitError` (`:64`) | lỗi chạm `maxTurns` | caller có thể bắt riêng |

### `packages/providers/src/nineRouter.ts`

| Thành phần | Trách nhiệm |
|---|---|
| `NineRouterProvider.streamTurn` (`:67`) | dựng body, fetch, ghi trace, nối pipe |
| `NineRouterProvider.countTokens` (`:151`) | gọi `/v1/messages/count_tokens`, fallback `chars/4` — **chưa ai gọi** |
| `toWireMessage` (`:36`) | `TurnMessage` → hình dạng wire |
| `toWireTool` (`:40`) | `ToolSpec` → `input_schema` (snake_case) |
| `readHeader` (`:48`) | che key khi ghi trace |
| `traceFrames` (`:178`) | generator bọc, ghi từng frame — chỉ dùng khi có trace |
| `roughTokenEstimate` (`:192`) | ước lượng `chars/4` |

### `packages/providers/src/sse.ts`

| Thành phần | Trách nhiệm |
|---|---|
| `SseDecoder` (`:38`) | máy trạng thái: buffer + pending |
| `SseDecoder.push` (`:43`) | nhận chunk, trả frame đã hoàn chỉnh |
| `SseDecoder.flush` (`:57`) | xả phần dư khi stream kết thúc |
| `SseDecoder.extractLine` (`:77`) | cắt dòng, **giữ `\r` cuối buffer** |
| `SseDecoder.acceptLine` (`:97`) | xử lý field `data:`/`event:`/`id:`/`retry:` |
| `parseSseStream` (`:153`) | bytes → text (stream:true) → frame |
| `readBody` (`:168`) | `ReadableStream` → `AsyncIterable` |

### `packages/providers/src/anthropic.ts`

| Thành phần | Trách nhiệm |
|---|---|
| `anthropicEvents` (`:59`) | frame → `TurnEvent`, giữ `sawStop` làm lưới an toàn |
| `stopReasonOf` (`:29`) | map `stop_reason` lạ về `"other"` |
| `errorOf` (`:44`) | frame `{"type":"error"}` → throw |

### `apps/cli/src/tools.ts`

| Thành phần | Trách nhiệm |
|---|---|
| `resolveInside` (`:17`) | path jail, `root + sep` |
| `readFileTool` (`:27`) | tool `read_file`, validate trong `try` |
| `writeFileTool` (`:50`) | tool `write_file` |
| `pathOf` (`:82`) | validate `path` là string khác rỗng |

### `apps/cli/src/main.ts`

| Thành phần | Trách nhiệm |
|---|---|
| `main` (`:56`) | lắp ráp, chọn one-shot hay REPL |
| `runTurn` (`:162`) | gọi `loop.run`, in usage |
| `ensureSandbox` (`:178`) | reset `sandbox/` |
| `SYSTEM` (`:47`) | system prompt |
| `onEvent`/`onToolStart`/`onToolEnd` (`:108`) | toàn bộ hiển thị |

### `packages/core/src/{messages,provider,tools,trace}.ts`

Chỉ có type + vài helper (`isToolUseBlock`, `textOf`, `stopReasonOf` nằm ở provider phía
9router). Không có logic chạy. Đó là hợp đồng giữa các tầng.

---

## Phần 8. Ví dụ thực tế, đi hết một vòng

**Input:** `corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass"`

| Bước | Nơi | Dữ liệu |
|---|---|---|
| 1 | `main.ts:66` | `sandbox/` reset về bản có bug |
| 2 | `loop.ts:162` | `messages = [{user, "Fix the bug..."}]` |
| 3 | `loop.ts:185` | request lượt 1, 1 message, 2 tool |
| 4 | `anthropic.ts:59` | nhận stream, phát ~7 event |
| 5 | `loop.ts:220` | `stopReason = "tool_use"` → không dừng |
| 6 | `loop.ts:246` | chạy `read_file {path:"src/math.ts"}` |
| 7 | `loop.ts:235` | thêm message `user` chứa `tool_result` |
| 8 | `loop.ts:183` | lượt 2, giờ 3 message |
| 9 | `loop.ts:220` | `stopReason = "tool_use"` (write_file) |
| 10 | `tools.ts:63` | ghi file đã sửa |
| 11 | `loop.ts:235` | thêm `tool_result` "wrote 94 chars..." |
| 12 | `loop.ts:183` | lượt 3 |
| 13 | `loop.ts:220` | `stopReason = "end_turn"` → **return** |
| 14 | `main.ts:167` | in `[N in / M out]` |
| 15 | `main.ts:128` | ghi trace nếu bật |

Kết quả đo được (lần chạy trong phiên trước): `turns: 3`, sandbox `node --test` **3/3 pass**.

---

## Phần 9. Những gì bạn cần hiểu để tự phát triển

Xếp theo mức quan trọng, mỗi mục kèm "sửa ở đâu" và "test nào canh".

### 9.1. Ba bất biến của loop

| Bất biến | Nếu vi phạm | Nơi giữ |
|---|---|---|
| `tool_result.tool_use_id` phải khớp `tool_use.id` | API từ chối request | `loop.ts:246` |
| Fragment JSON phải ghép **theo index** rồi mới parse | tool nhận sai tham số | `loop.ts:108-141` |
| Mỗi lượt phải kết thúc bằng `stop` event, kể cả stream thiếu | loop treo | `anthropic.ts:132-140` |

Ba bất biến này có test riêng: `two tool blocks in one turn keep their own input`,
`fragments are joined and parsed before the tool runs`, `a stream that ends without
message_delta still stops`.

### 9.2. Bốn chỗ để mở rộng

| Muốn thêm | Chạm vào | Không cần chạm |
|---|---|---|
| Tool mới | thêm file tool + truyền vào `AgentLoop({tools})` | loop, provider |
| Provider mới | implement `ModelProvider`, cắm vào `AgentLoop` | loop, tools, CLI |
| Chặn tool theo quyền | `runTool` trước `tool.execute` (hoặc hook `onToolStart`) | provider |
| Đổi cách hiển thị | callback `onEvent`/`onToolStart`/`onToolEnd` | loop, provider |

Đây là lợi ích thật của ranh giới `core` ↔ `providers`: mỗi mục bên trên là một file.

### 9.3. Ba thứ Phase 1 **chưa** có — đừng giả định

| Thiếu gì | Hệ quả hiện tại | Thuộc phase |
|---|---|---|
| Cắt tỉa / tóm tắt lịch sử | hội thoại dài sẽ vượt context window và lỗi | 4 |
| Gọi `countTokens` trước khi gửi | không biết mình sắp vượt giới hạn | 4 |
| Persistence (`--resume`) | tắt process là mất hội thoại | 6 |

Ngoài ra: tool chạy **tuần tự**, không song song (`loop.ts:232`); thinking được giữ trong
`messages` nguyên vẹn và sẽ được gửi lại ở lượt sau.

### 9.4. Thứ tự học tiếp nếu muốn tự viết agent

1. **Đọc `loop.ts:159-240`** cho đến khi kể lại được bằng lời mà không nhìn code.
2. **Tự trả lời:** vì sao `tool_result` là `role: "user"`? Vì sao parse JSON một lần?
   Vì sao `toolCalls.length === 0` cần thiết khi đã kiểm `stopReason`?
3. **Chạy một trace có `TRACE_FILE`**, đối chiếu `turns[1].request.messages` với những gì
   bạn vừa đọc. Nếu khớp, bạn hiểu đúng.
4. **Thử thêm một tool** (`list_files`) — chỉ sửa `apps/cli/src/tools.ts` và `main.ts`.
   Nếu không phải chạm `core`, ranh giới đang lành.
5. **Thử viết một fake provider** cho test riêng, xem `apps/cli/src/json-trace.test.ts`
   hoặc `packages/core/src/loop.test.ts` (fake nằm ngay trong file test).

---

## Phần 10. Ba chỗ code hiện tại còn thô (đọc để không bị bất ngờ)

Không phải bug, nhưng biết trước sẽ tránh mất thời gian:

1. **`AssistantDraft.openIndex`** (`loop.ts:73`) được gán ở `loop.ts:104` nhưng **không
   bao giờ được đọc**. Tên cho thấy ý định "block đang mở", nhưng logic thực tế dựa vào
   `blocks.at(-1)` và `jsonByIndex`. Có thể xoá mà không đổi hành vi.

2. **`jsonByIndex` ghép với tool block theo thứ tự đã sắp index** (`loop.ts:126-127`).
   Đúng trong thực tế vì provider đánh index tăng dần, nhưng là ghép **theo vị trí**, không
   theo khoá. Nếu một provider đánh index không tăng dần hoặc bỏ số, ghép sẽ lệch. Đây là
   chỗ nên siết khi thêm provider thứ ba (Phase 2).

3. **Tool chạy tuần tự.** `for (const call of toolCalls) await this.runTool(...)`. Với
   4 tool call song song, thời gian là tổng chứ không phải max. Đổi sang `Promise.all`
   đơn giản nhưng phải quyết định thứ tự `results` và cách xử lý một cái fail.

---

## Phần 11. Câu hỏi tự kiểm tra

Trả lời không mở code. Nếu trả lời được cả 12, bạn đã hiểu kiến trúc:

- [ ] Ai quyết định dừng loop — model hay chương trình? Bằng tín hiệu nào?
- [ ] Vì sao `stopReason !== "tool_use"` **và** `toolCalls.length === 0` cần cả hai?
- [ ] Điều gì xảy ra nếu model gửi `tool_use` với JSON tham số bị cắt giữa?
- [ ] Vì sao tham số tool phải ghép theo `index` chứ không theo thứ tự block?
- [ ] `tool_result` đi trong message role gì, và vì sao?
- [ ] `tool_use_id` dùng để làm gì, sai thì hậu quả ra sao?
- [ ] Tool throw exception thì loop phản ứng thế nào?
- [ ] `history` do ai giữ, và `run` có sửa nó không?
- [ ] `countTokens` hiện có được gọi ở đâu không?
- [ ] `maxTurns` đếm gì — lượt gọi model hay lượt gọi tool?
- [ ] Muốn thêm tool mới, phải sửa những file nào?
- [ ] Vì sao `core` không được import `@ai-agent/providers`?