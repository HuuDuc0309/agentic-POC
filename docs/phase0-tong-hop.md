# Phase 0 — Tổng hợp kiến thức & bản đồ repo

> Tài liệu cho người mới. Mục tiêu: đọc xong hiểu **repo này là gì**, **từng thư mục làm gì**,
> và **Phase 0 dạy những khái niệm gì**. Không cần biết trước về agent.

---

## Phần 1. Repo này là gì? (nhìn to bằng hình dung)

Ta đang **tự viết một con AI agent từ số 0**, không dùng framework nào.

"Agent" ở đây nghĩa là: một chương trình nhận câu hỏi của bạn, gọi model AI, model trả lời
"tôi cần đọc file X", chương trình **tự đi đọc file X**, đưa kết quả lại cho model, model trả lời
tiếp — lặp lại đến khi xong việc.

```
Bạn: "sửa bug trong src/math.ts"
  → gọi model
  ← model: "cho tôi xem src/math.ts"      (tool_use)
  → ta đọc file, gửi nội dung lại
  ← model: "dòng 3 sai, sửa thành a + b"  (tool_use: edit_file)
  → ta sửa file, chạy test, gửi kết quả
  ← model: "xong rồi"                     (end_turn)
```

Vòng lặp đó gọi là **agent loop**. Toàn bộ repo này là để xây cái vòng lặp đó, và xây
**3 lần** ở 3 mức độ:

| Lần | Cách làm | Học được gì |
|---|---|---|
| 1 | Tự viết tay: gọi HTTP, đọc stream, tự parse | Hiểu bản chất bên trong |
| 2 | Tách lớp "provider" ra, cắm được model khác | Hiểu thiết kế phần mềm |
| 3 | Dùng Claude Agent SDK có sẵn | Hiểu SDK làm hộ ta cái gì |

Ngoài ra còn tự viết **MCP server** — MCP là giao thức chuẩn để model gọi tool, giống USB
cho tool AI. Cuối cùng đem server đó cắm vào Claude Code thật.

**Ngân sách:** 31 giờ (T2–T6 mỗi ngày 3h, T7+CN mỗi ngày 8h).
**Trạng thái hiện tại:** xong Phase 0 (dựng khung), chưa có code agent thật.

---

## Phần 2. Kiến thức Phase 0 dạy

Phase 0 không viết tính năng gì. Nó dựng **nền móng** để Phase 1 viết code không bị đau.
Dưới đây là 9 khái niệm, giải thích theo kiểu "là gì → tại sao → nằm ở đâu trong repo".

### 2.1. Monorepo là gì, và pnpm workspace

**Là gì:** Một repo chứa nhiều "package" (thư viện con) thay vì nhiều repo riêng.

**Tại sao:** `core`, `providers`, `cli` phải gọi được nhau. Để riêng repo thì phải publish
lên npm rồi cài lại mỗi lần sửa — cực chậm khi đang học.

**pnpm workspace** là cách khai báo: file `pnpm-workspace.yaml` nói với pnpm rằng
"mọi thư mục trong `packages/*`, `apps/*`, `servers/*` là package của tôi".

Điểm hay: trong `package.json` của `apps/cli` có dòng

```json
"@ai-agent/core": "workspace:*"
```

`workspace:*` nghĩa là "lấy bản đang nằm trong ổ cứng, đừng tải từ mạng". Sửa `core`
là `cli` thấy ngay, không cần build lại.

**Trong repo:** `pnpm-workspace.yaml`, 6 file `package.json` con.

### 2.2. TypeScript project references

**Là gì:** TypeScript có cơ chế "project references" — mỗi package khai báo nó phụ thuộc
package nào, và `tsc --build` sẽ build theo đúng thứ tự, chỉ build lại cái đã đổi.

**Tại sao:** Build cả repo một lượt rất chậm khi repo lớn. References giúp build tăng dần.

**Cách đọc:** root `tsconfig.json` chỉ có danh sách 6 references, không chứa code:
```json
{ "files": [], "references": [ { "path": "packages/core" }, ... ] }
```
`packages/providers/tsconfig.json` có `"references": [{ "path": "../core" }]` → providers
phụ thuộc core. Nhìn vào đây là biết **ai được import ai**.

**Lưu ý cho newbie:** `composite: true` và `declaration: true` trong `tsconfig.base.json`
là bắt buộc để references hoạt động. Đừng tắt.

### 2.3. Ranh giới tầng: `core` không được biết `providers`

Đây là **bài học quan trọng nhất của Phase 0**, không phải chuyện thư mục.

**Vấn đề:** `core` chứa agent loop. Loop cần gọi model. Nếu `core` import thẳng code gọi
9router, thì:
- Muốn test loop → phải có mạng + API key + tốn tiền.
- Muốn đổi sang model khác → phải sửa `core`.
- Test chạy chậm, lúc xanh lúc đỏ không rõ vì sao.

**Giải pháp — đảo ngược phụ thuộc:** `core` định nghĩa một **hợp đồng** (interface)
tên `ModelProvider`, và chỉ nói chuyện qua hợp đồng đó. `providers` là bên *thực hiện*
hợp đồng. Chiều phụ thuộc thành:

```
core  ──định nghĩa──►  ModelProvider (interface)
                            ▲
                            │ thực hiện
providers ──────────────────┘
```

`core` không biết 9router là gì. Nó chỉ biết "có ai đó đưa tôi một thứ có hàm `streamTurn`".

**Lợi ích cụ thể:**
- Phase 1 test loop bằng dữ liệu ghi sẵn → không cần mạng.
- Phase 2 cắm `fake` provider cho test, `nineRouter` cho chạy thật, `claude-sdk` cho Phase 10.
  Cùng một loop, ba provider, không sửa `core` một dòng.

**Trong repo:** `packages/core/src/provider.ts` (hợp đồng),
`packages/core/package.json` **không** có dependency `@ai-agent/providers` — đó là bằng chứng.

> Quy tắc để tự kiểm: nếu bạn gõ `import ... from "@ai-agent/providers"` trong
> `packages/core/src/`, bạn đang làm sai kiến trúc.

### 2.4. Hợp đồng dữ liệu: `TurnMessage`, `TurnEvent`, `ToolSpec`

Ba file trong `packages/core/src/` là **ba hợp đồng**. Hiểu ba file này là hiểu 50% repo.

#### a) `messages.ts` — tin nhắn trông thế nào

Một cuộc hội thoại là một mảng `TurnMessage`. Mỗi message có `role` (`user` / `assistant`)
và `content` — hoặc một chuỗi text, hoặc một mảng các **block**:

```
content: [
  { type: "text",      text: "..." }         // chữ model nói
  { type: "thinking",  thinking: "..." }     // model nghĩ thầm (sẽ bỏ đi)
  { type: "tool_use",  id, name, input }     // model yêu cầu gọi tool
  { type: "tool_result", tool_use_id, content } // ta trả kết quả tool
]
```

**Tại sao dùng block thay vì chỉ text?** Vì một lượt model có thể vừa nói vừa gọi tool,
và kết quả tool phải gắn đúng với `tool_use_id` — như mã đơn hàng. Nếu gắn sai id,
model sẽ phàn nàn (Phase 1 sẽ gặp thật).

**Tại sao có `thinking` mà lại luôn bỏ?** Model combo `high` tự phát block suy nghĩ dù
không ai xin. Parser phải **nhận ra và bỏ qua**, không được crash. Nếu ta giấu kiểu này
khỏi hợp đồng, sau này gặp provider lạ sẽ phải sửa hợp đồng — tức là sửa vì một provider,
sai nguyên tắc.

**Tại sao tên `TurnMessage` chứ không phải `Message`?** `Message` trùng tên có sẵn trong
môi trường DOM/Node, dễ đè lên nhau. Đây là chi tiết nhỏ nhưng là thói quen tốt.

#### b) `provider.ts` — provider trả về cái gì

```ts
interface ModelProvider {
  readonly id: string;
  streamTurn(req: TurnRequest): AsyncIterable<TurnEvent>;
  countTokens(model, messages, tools): Promise<number>;
}
```

Provider **không trả về một câu trả lời hoàn chỉnh**, mà trả về một **dòng sự kiện**
(`AsyncIterable<TurnEvent>`) — giống như nghe radio trực tiếp thay vì chờ tải xong bài hát.

`TurnEvent` có 6 loại:

| Event | Nghĩa |
|---|---|
| `text_delta` | model vừa nhả thêm vài chữ |
| `thinking_delta` | model vừa nhả thêm suy nghĩ (bỏ) |
| `tool_use_start` | model bắt đầu gọi tool, biết tên + id |
| `tool_use_delta` | một mẩu JSON của tham số tool (phải nối lại) |
| `usage` | số token đã dùng (kèm cờ `estimated` = số đoán) |
| `stop` | hết lượt, kèm lý do (`end_turn`, `tool_use`, `max_tokens`) |

**Tại sao phải stream, không gọi một phát rồi lấy kết quả?** Vì 9router (gateway ta gọi)
trên đường không-stream **làm mất `usage`** và đổi hình dạng tool call sang kiểu OpenAI.
Streaming là đường duy nhất giữ đủ thông tin. Đây là kết luận **đo được**, không phải sở thích.

**Tại sao `estimated` không bị giấu?** Có upstream báo số token bằng cách đoán. Nếu bỏ cờ
này, log/trace ở Phase 6 sẽ nói dối rằng mọi con số đều chính xác.

**Tại sao có `countTokens` mà chưa ai dùng?** Để Phase 4 (nén lịch sử hội thoại) quyết định
khi nào phải tóm tắt. Giờ để đó làm hợp đồng.

#### c) `tools.ts` — tool trông thế nào

```ts
interface ToolSpec {
  name: string;
  description: string;   // model đọc cái này để biết khi nào gọi
  inputSchema: JsonSchema; // mô tả tham số, dạng JSON Schema
}
interface Tool extends ToolSpec {
  execute(input, ctx): Promise<ToolResult>;
}
```

Ba điểm đáng chú ý:

1. **`inputSchema` là JSON Schema, không phải zod.** Vì đó là thứ *đi trên dây* và là thứ
   MCP server công bố. Phase 3 sẽ thêm cầu nối zod → JSON Schema để vừa code dễ (zod)
   vừa publish đúng chuẩn (JSON Schema). (Hiện `zod` đã khai báo trong `packages/core/package.json`
   nhưng **chưa dùng** — để dành Phase 3.)
2. **`ToolResult.content` chỉ là chuỗi.** Model đọc chữ, không đọc object.
3. **`ToolContext.cwd` là gốc sandbox.** Tool **không được** đọc/ghi ra ngoài thư mục này.
   Đây là chốt an toàn cơ bản, Phase 3 và Phase 8 sẽ làm chặt hơn.

### 2.5. `input` là `unknown` — không phải `any`

Bạn sẽ thấy `input: unknown` chứ không `any`. Khác biệt:

- `any` = "tin tao đi, đừng kiểm tra" → bug lọt qua.
- `unknown` = "tao không biết, mày phải kiểm tra trước khi dùng" → buộc phải validate.

Vì tham số tool do **model tự sinh ra**, nó có thể bịa sai. Validate là bắt buộc, không phải
phòng xa. Lint của repo cũng **cấm `any`** (`biome.json`: `noExplicitAny: "error"`).

### 2.6. SSE là gì? (nền tảng cho Phase 1)

**SSE = Server-Sent Events.** Cách server đẩy dữ liệu về liên tục qua một kết nối HTTP.
Model trả lời theo kiểu này: chữ hiện dần ra.

Định dạng trên dây rất đơn giản:

```
event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"p"}}

event: content_block_delta
data: {...}

```

Mỗi gói gồm 2 dòng `event:` và `data:`, kết thúc bằng **một dòng trống**.

**Cạm bẫy mà newbie luôn dính:** dữ liệu TCP đến **không trùng khớp** với ranh giới gói.
Một lần `read()` có thể cắt giữa dòng `data:`. Nên parser phải:
1. Gom dữ liệu vào một buffer.
2. Cắt theo `\n\n`.
3. Giữ lại phần dư cho lần sau.

Không làm bước 3 thì test với file ghi sẵn sẽ xanh, chạy thật sẽ thỉnh thoảng crash.
Phase 1 là nơi bạn sẽ viết đúng chỗ này.

### 2.7. Fixtures vàng: test offline bằng dữ liệu thật

**Vấn đề:** test mà gọi mạng thì (a) chậm, (b) tốn tiền, (c) kết quả thay đổi mỗi lần,
(d) hết mạng là đỏ.

**Giải pháp:** Ghi lại **response thật** của server một lần, lưu thành file, test đọc file đó.

`packages/providers/src/fixtures/sse.ts` chứa 4 mẫu ghi từ 9router thật:

| Fixture | Chứa gì | Dạy ta điều gì |
|---|---|---|
| `SSE_TEXT_ONLY` | trả lời chữ thường | đường cơ bản |
| `SSE_TOOL_USE` | model gọi `read_file` | tham số tool đến từng mẩu `partial_json`, phải nối rồi mới `JSON.parse` |
| `SSE_COMBO_THINKING` | model combo `high` | có `thinking` block tự phát + `usage` toàn số 0 + **2 block liên tiếp** (index 0, 1) |
| `NON_STREAM_OPENAI_SHAPE` | response không stream | 9router trả kiểu **OpenAI `chat.completion`** dù ta gọi `/v1/messages` |

Comment trong file ghi rõ: *"Do not clean up this file — its quirks are the point"*.
Nghĩa là: đừng "sửa cho đẹp". Các nét lạ đó chính là thứ ta cần test.

**Bài học lớn hơn:** viết parser theo **dữ liệu thật**, không theo dữ liệu tưởng tượng.
Người mới hay tự bịa một mẫu JSON rồi viết code chạy đúng với mẫu bịa đó.

### 2.8. 9router là gì, và vì sao nó "kỳ lạ"

**9router** là một **gateway**: một cổng trung gian đứng trước nhiều nhà cung cấp model
khác nhau (Anthropic, OpenAI, Gemini, DeepSeek...). Ta gọi cùng một địa chỉ, nó tự chuyển
sang upstream phù hợp.

Vì nó phải **dịch giữa nhiều giao thức**, nên có mấy hành vi không "chuẩn":

| Hiện tượng | Giải thích | Xử lý |
|---|---|---|
| Model `high` phát `thinking` block | `high` là **combo**, route sang `deepseek-v4.1-flash` | Cứ nhận rồi bỏ |
| `usage` trả 0 trên đường tool | upstream không báo | Ghi nhận, đừng tin số tuyệt đối |
| `stream: false` + có tools → trả `chat.completion` | nó dịch sang chuẩn OpenAI | Phase 2 chuẩn hoá thêm đường này |
| `usage` chỉ có trên `message_delta` | bản chất streaming | Đọc usage ở đó |

**Kết luận thực dụng:** khi debug loop, dùng `ag/claude-sonnet-4-6` (chuẩn Anthropic),
đừng dùng `high`. `high` để test "chịu được đồ lạ".

### 2.9. Node 24 "chạy thẳng" TypeScript, và tại sao vẫn cần `tsx`

Node 24 có tính năng **type stripping**: nó bỏ phần kiểu TypeScript rồi chạy như JS.
Ưu điểm: không cần bước build cho script đơn giản.

Nhưng nó **không hiểu** một số thứ: alias `paths`, decorator, và một số cú pháp TS nâng cao.
`tsx` (dùng esbuild) xử lý hết.

**Trong repo:** script `pnpm agent` dùng `tsx --env-file=.env apps/cli/src/main.ts`,
còn `servers/fs-mcp` dùng `node --experimental-strip-types`. Đây là lựa chọn có ý thức:
chỗ nào cần chạy nhanh, đơn giản thì dùng Node; chỗ nào cần linh hoạt thì dùng tsx.

**Một vấn đề đã biết:** pnpm 10 **chặn build script** của esbuild. Hiện không sao vì tsx
vẫn chạy. Nếu sau này cần binary esbuild thật (build Docker), phải chạy
`pnpm approve-builds`.

---

## Phần 3. Bản đồ repo: từng thành phần làm gì

```
E:\agentic-POC
├── apps/
│   └── cli/                  ← chương trình người dùng gõ lệnh
├── packages/
│   ├── core/                 ← bộ não: loop + hợp đồng (QUAN TRỌNG NHẤT)
│   ├── providers/            ← cắm model: 9router, fake, claude-sdk
│   ├── context/              ← quản lý lịch sử + nén khi quá dài
│   └── mcp/                  ← client nói chuyện với MCP server
├── servers/
│   └── fs-mcp/               ← MCP server tự viết (đọc/ghi file)
├── fixtures/
│   └── sample-repo/          ← repo tí hon có bug cố ý, để agent sửa
├── scripts/
│   └── sandbox-reset.mjs     ← copy fixtures → sandbox
├── docs/                     ← tài liệu
├── sandbox/                  ← (chưa có, sinh ra khi chạy script) nơi agent làm việc
├── package.json              ← lệnh chung: test, lint, typecheck, agent
├── pnpm-workspace.yaml       ← khai báo monorepo
├── tsconfig.base.json        ← cấu hình TS chung
├── vitest.config.ts          ← cấu hình test
├── biome.json                ← cấu hình format + lint
├── .env.example              ← mẫu cấu hình bí mật
└── agent.config.example.json ← mẫu cấu hình agent
```

### 3.1. `packages/core` — bộ não

| File | Trạng thái | Vai trò |
|---|---|---|
| `src/messages.ts` | ✅ thật | Định nghĩa tin nhắn, block, hàm tiện ích |
| `src/provider.ts` | ✅ thật | Hợp đồng `ModelProvider` + `TurnEvent` |
| `src/tools.ts` | ✅ thật | Hợp đồng `Tool` + `ToolSpec` + `ToolContext` |
| `src/index.ts` | ✅ thật | Re-export cả 3 file |
| `src/messages.test.ts` | ✅ thật | 3 test nhỏ |

**Chưa có:** `AgentLoop`. Phase 1 sẽ viết. Đây là chỗ `while (stopReason === "tool_use")`
sẽ nằm.

Ba hàm tiện ích trong `messages.ts` — biết để không viết lại:

```ts
isToolUseBlock(b)     // kiểm tra + thu hẹp kiểu, tránh phải dùng `as`
isToolResultBlock(b)
isTextBlock(b)
textOf(message)       // nối tất cả text block, BỎ thinking
```

`textOf` là ví dụ của một quy ước: thinking không bao giờ đi vào output người dùng thấy.

### 3.2. `packages/providers` — cắm model

Trạng thái: **mới có fixture, chưa có code thật.** `src/index.ts` chỉ trả về tên package.

Phase 2 sẽ thêm:
- `nineRouter.ts` — parse SSE thật, gọi HTTP
- `fake.ts` — trả event dựng sẵn, dùng cho test
- `normalize.ts` — chuyển cả shape Anthropic lẫn OpenAI về `TurnEvent`

Hiện tại file `fixtures/sse.ts` là **tài sản giá trị nhất** trong package này.

### 3.3. `packages/context` — bộ nhớ

Trạng thái: stub 3 dòng.

Vai trò tương lai: hội thoại dài dần → vượt giới hạn context của model → phải **nén**:
giữ lại gần đây, tóm tắt phần cũ. Cái bẫy: khi cắt, **không được tách rời** một cặp
`tool_use` ↔ `tool_result` (API sẽ từ chối request). Phase 4 giải quyết.

### 3.4. `packages/mcp` — client MCP

Trạng thái: stub 3 dòng.

Vai trò tương lai: nói chuyện với MCP server bên ngoài. Khác SSE ở chỗ MCP dùng
**JSON-RPC 2.0**, transport stdio là **JSON phân cách bằng newline** (không phải `\n\n`).
Dễ nhầm — Phase 7 sẽ làm rõ.

### 3.5. `servers/fs-mcp` — MCP server tự viết

Trạng thái: chỉ có 2 hằng số `SERVER_NAME`, `SERVER_VERSION`.

Vai trò tương lai: 4 tool (đọc, ghi, liệt kê, sửa file) + 1 resource + 1 prompt,
chạy được qua stdio và HTTP. Phase 9 sẽ cắm vào Claude Code thật.

### 3.6. `apps/cli` — cửa vào

Trạng thái: stub. `src/main.ts` chỉ **in ra cấu hình** để chứng minh workspace chạy được:

```
ai-agent — Phase 0 scaffold
  model    : high
  baseUrl  : http://...
  api key  : present | MISSING
```

Phase 1 thay phần thân bằng loop thật, thêm REPL và `--resume`, `/model`, `/trace`.

### 3.7. `fixtures/sample-repo` — bãi tập có bug

Repo TypeScript tí hon, agent sẽ làm việc trên nó:

| File | Nội dung |
|---|---|
| `src/math.ts` | `add(a, b)` — **sai khi có số âm** |
| `src/greet.ts` | `greet(name)` |
| `src/index.ts` | `hello() → 42` |
| `test/math.test.ts` | 3 test của `node:test` |

Bug cố ý:
```ts
if (a < 0 || b < 0) return a - b;   // SAI — phải là a + b
```

Kết quả: `add(2,3)=5` ✅, `add(-2,-3)=1` ❌ (đúng phải `-5`), `add(-2,3)=-5` ❌ (đúng phải `1`)
→ **1 pass, 2 fail**.

**Tại sao phải hỏng sẵn?** Nếu repo mẫu xanh hết, Phase 3 không có gì để chứng minh agent
sửa được code. Đây là **eval seed** — bài kiểm tra cố định, có đáp án biết trước.

### 3.8. `scripts/sandbox-reset.mjs` — nút "chơi lại"

Xoá `sandbox/` rồi copy lại từ `fixtures/sample-repo/`.

**Tại sao không dùng `git checkout` để revert?** Vì agent sẽ ghi bừa, tạo file mới, xoá file.
Xoá sạch rồi copy lại đơn giản và chắc chắn hơn. `sandbox/` nằm trong `.gitignore` để không
bao giờ commit rác.

### 3.9. File cấu hình gốc

| File | Tác dụng | Ghi chú |
|---|---|---|
| `package.json` | Lệnh chung + `engines: node >=24` | `"type": "module"` = dùng ESM, phải import có đuôi `.js` |
| `pnpm-workspace.yaml` | Khai báo 3 nhóm thư mục là package | |
| `tsconfig.base.json` | Cấu hình TS chung, strict | 6 package `extends` file này |
| `tsconfig.json` | Chỉ liệt kê references | `tsc --build` đọc file này |
| `vitest.config.ts` | Chỉ chạy file `*.test.ts` trong `src/` | Đặt biến `AI_AGENT_TEST=1` để chặn gọi mạng |
| `biome.json` | Format + lint, 2 space, ngoặc kép, có `;` | Bỏ qua `sandbox/`, `fixtures/`, file `.md` |
| `.env.example` | Mẫu biến môi trường | `.env` thật bị gitignore |
| `agent.config.example.json` | Mẫu cấu hình agent | **Chưa có code nào đọc file này** |
| `.gitattributes` | Ép xuống dòng `LF` | Để Biome và git không cãi nhau trên Windows |
| `.gitignore` | Bỏ `node_modules`, `dist`, `.env`, `sandbox/`, `sessions/` | |

#### Vì sao `strict` + mấy cờ lạ trong `tsconfig.base.json`?

| Cờ | Nghĩa đơn giản | Bạn sẽ gặp |
|---|---|---|
| `strict` | Bật hết kiểm tra kiểu | cơ bản |
| `exactOptionalPropertyTypes` | `{ a?: string }` ≠ `{ a: string \| undefined }` | hay bị lỗi khi dựng object |
| `noUncheckedIndexedAccess` | `arr[0]` có thể là `undefined` | phải kiểm tra trước khi dùng |
| `verbatimModuleSyntax` | Phải viết `import type` khi chỉ import kiểu | hay quên → lỗi build |
| `noImplicitOverride` | Phải ghi `override` | Phase 10 có thể gặp |

Mấy cờ này làm code **khó viết hơn một chút lúc đầu nhưng ít bug hơn nhiều về sau**.
Đừng tắt để "cho nhanh" — bạn sẽ trả giá ở Phase 4.

#### Vì sao import có đuôi `.js` dù file là `.ts`?

```ts
export * from "./messages.js";   // trong src/index.ts, file thật là messages.ts
```

Vì Node chạy ESM (`"type": "module"`) và cần đường dẫn **đầy đủ có đuôi**. Khi build,
`.ts` thành `.js`, nên viết `.js` ngay từ đầu là đúng. Đây là quy ước của NodeNext,
không phải lỗi đánh máy.

---

## Phần 4. Một lượt agent sẽ chạy thế nào (để định hướng Phase 1)

Chưa có code, nhưng hình dung sẵn giúp bạn biết mình đang đi đâu:

```
1. Đọc .env → baseUrl, apiKey, model
2. messages = [{ role: "user", content: "sửa bug trong src/math.ts" }]

3. LẶP:
   a. provider.streamTurn({ model, system, messages, tools })
   b. Với mỗi event:
        text_delta      → in ra màn hình
        tool_use_start  → mở ô nhớ cho block này
        tool_use_delta  → nối vào chuỗi JSON
        usage           → ghi log
        stop            → thoát vòng đọc event
   c. Ghép các mảnh thành assistant message (text + tool_use blocks)
   d. Nếu stop.reason != "tool_use" → XONG
   e. Với mỗi tool_use block:
        - tìm Tool theo name
        - JSON.parse tham số
        - tool.execute(input, { cwd: sandbox, signal })
        - gom thành tool_result block (kèm is_error nếu lỗi)
   f. messages.push(assistant message, user message chứa tool_result)
   g. quay lại (a)

4. Lưu session, in trace
```

Bốn chỗ người mới hay sai, ghi trước để bạn cảnh giác:

1. **Không nối `partial_json`** → `JSON.parse` lỗi hoặc ra object rỗng.
2. **Parse JSON ở mỗi delta** thay vì đợi `content_block_stop` → luôn lỗi.
3. **Buffer không giữ phần dư** khi cắt SSE → thỉnh thoảng crash, khó tái hiện.
4. **Gắn `tool_use_id` sai** → model trả lỗi "unexpected tool_use_id".
   Phase 0 có ghi chú chưa biết 9router có bảo toàn id qua lượt sau không — phải thử thật.

---

## Phần 5. Lệnh cần biết

### Cài đặt (máy hiện tại chưa có pnpm)

```powershell
corepack enable
corepack prepare pnpm@10.34.9 --activate
pnpm install
```

### Lệnh thường dùng

| Lệnh | Làm gì | Kỳ vọng hiện tại |
|---|---|---|
| `pnpm test` | chạy vitest | **3 test xanh**, không gọi mạng |
| `pnpm typecheck` | `tsc --build --force` | không lỗi |
| `pnpm lint` | biome kiểm tra | không lỗi |
| `pnpm lint:fix` | biome tự sửa | |
| `pnpm sandbox:reset` | tạo lại `sandbox/` | |
| `cd sandbox; node --test` | chạy test của repo mẫu | **1 pass, 2 fail** ← đúng như thiết kế |
| `pnpm agent` | chạy CLI | in cấu hình (Phase 0 chưa gọi model) |

### Cấu hình bí mật

```powershell
Copy-Item .env.example .env
# rồi sửa NINE_ROUTER_KEY
```

`.env` **không bao giờ** commit. Nếu bạn thấy file này trong `git status`, dừng lại và kiểm tra.

---

## Phần 6. Những điều Phase 0 ghi là "còn bí ẩn"

Đây là phần quan trọng nhất của mỗi phase — ghi lại thứ **chưa biết**, để Phase sau trả lời.
Đừng bỏ qua, vì đây là input cho buổi tổng kết ngày 7.

| Câu hỏi | Sẽ trả lời ở |
|---|---|
| Block `thinking` có luôn có `content_block_stop` không? | Phase 1, khi parse thật |
| 9router có giữ nguyên `tool_use.id` qua lượt sau? | Phase 1, request thật |
| `count_tokens` với model combo trả gì? | Phase 4, có thể phải fallback `chars/4` |
| pnpm 10 chặn build esbuild có ảnh hưởng Docker không? | Phase 9 |

Cách làm đúng: **ghi lại dự đoán trước, thử, rồi ghi kết quả thật.** Đừng sửa lại dự đoán
cho khớp — cái sai mới là thứ dạy ta.

---

## Phần 7. Ba điều nhỏ phát hiện khi đọc repo

Không phải lỗi nghiêm trọng, nhưng biết thì tốt:

1. **Test trong `fixtures/sse.ts` không bao giờ chạy.** `vitest.config.ts` chỉ nhận file
   `*.test.ts`, còn file này tên `sse.ts`. Đó là lý do `pnpm test` ra 3 test chứ không 4.
   Phase 1 nên đổi tên thành `sse.fixtures.test.ts` hoặc chuyển test sang file riêng.
2. **`zod` đã khai báo nhưng chưa dùng.** Để dành Phase 3. Không phải lỗi, chỉ là
   dependency "đặt trước".
3. **`agent.config.example.json` chưa được đọc ở đâu.** Code hiện đọc `.env` qua
   `--env-file`. Sẽ hữu ích khi cần nhiều cấu hình (Phase 2 trở đi).

---

## Phần 8. Checklist trước khi sang Phase 1

- [ ] `corepack enable` + `pnpm install` thành công
- [ ] `pnpm test` → 3 test xanh
- [ ] `pnpm typecheck` → không lỗi
- [ ] `pnpm sandbox:reset`, rồi `cd sandbox; node --test` → thấy đúng 1 pass / 2 fail
- [ ] Copy `.env.example` → `.env`, điền key, `pnpm agent` in ra `api key : present`
- [ ] Đọc lại `packages/core/src/provider.ts` và tự trả lời: *vì sao loop cần event chứ
      không cần một object trả về?*
- [ ] `git tag phase-0` (repo hiện **chưa có tag nào**)

Khi checklist này xanh, bạn sẵn sàng cho Phase 1: viết SSE parser và agent loop bằng tay.