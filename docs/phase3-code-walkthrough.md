# Phase 3 — Đọc hiểu code: tool registry, 6 tool, và một lần chạy thật

> Cùng kiểu với `docs/phase1-code-walkthrough.md`. Mục tiêu: đọc xong bạn biết
> **6 tool hoạt động thế nào**, **một lần gọi tool đi qua những tầng nào**,
> **số đo thật của một lần chạy**, và **khi sai thì xem ở đâu**.
>
> Tài liệu này khác `docs/phases/03-tool-registry.md` ở chỗ: file kia là *nhật ký
> học* (4 mục, có "Cái còn bí ẩn"), file này là **bản đồ đọc code**. Đọc file này
> trước, quay lại file kia sau.

---

## Phần 1. Phase 3 thêm gì so với Phase 2

```
TRƯỚC (Phase 2)                        SAU (Phase 3)
──────────────────                     ────────────────────────────────────
apps/cli/src/tools.ts                  packages/tools/  (package riêng)
  2 tool viết tay                        6 tool, mỗi tool một file
  inputSchema viết tay                   JSON Schema sinh từ zod
  typeof path !== "string"               zod validate, báo đúng field sai
core: loop + provider contract         core: thêm defineTool, ToolRegistry,
                                              json-schema, output budget
test: 41 → 123                         test: 190
sandbox: chưa ai sửa được              sandbox: agent tự sửa 3/3 test pass
```

Đường đi của một lần chạy (chú ý: Phase 3 chỉ **thêm một tầng**, không sửa tầng cũ):

```
gõ lệnh
  → main.ts            dựng ToolRegistry(builtinTools())  ← MỚI
  → AgentLoop.run      this.tools.specs()                 ← ĐỔI: registry thay array
  → NineRouterProvider.streamTurn
  → ... (y nguyên Phase 1/2) ...
  → AgentLoop.runTool  this.tools.get(name)               ← ĐỔI
                       tool.execute(input, ctx)           ← zod validate ở đây
                       this.fitOutput(content)            ← MỚI: trần 16k
  → tool_result        quay lại model
```

Điểm cần nhớ: **loop không đổi cấu trúc**. Nó vẫn là một `while` như Phase 1. Cái
thay đổi là *ai biết về tool* — trước là array ai cũng sửa được, giờ là một object
có luật.

---

## Phần 2. Bản đồ file mới (16 file, 2 494 dòng)

Hai bảng đầu là 14 file logic (826 dòng `core` + 908 dòng `tools` = 1 734 dòng).
Hai file CLI đã có từ Phase 1–2, Phase 3 chỉ sửa chúng (`main.ts` 348 + `json-trace.ts`
412 = 760 dòng), nên tách riêng ở bảng thứ ba.

### Tầng `packages/core` — khái niệm, không biết filesystem

| File | Dòng | Làm gì (một câu) | Test |
|---|---:|---|---|
| `tools.ts` | 52 | Hợp đồng `Tool`: `name`, `description`, `inputSchema`, `execute` | qua các file khác |
| `define-tool.ts` | 71 | Viết tool một lần: zod schema → JSON Schema + validator | `define-tool.test.ts` (7) |
| `json-schema.ts` | 236 | Dịch zod → JSON Schema bằng cách đọc `_def` | `json-schema.test.ts` (10) |
| `registry.ts` | 108 | Nơi duy nhất trả lời "agent có tool gì" | `registry.test.ts` (8) |
| `loop.ts` | 359 | Vẫn là vòng lặp, thêm `fitOutput` + `durationMs` | `loop.test.ts` (23) |

### Tầng `packages/tools` — hiện thực (một backend, ngang hàng MCP sau này)

| File | Dòng | Làm gì | Test |
|---|---:|---|---|
| `index.ts` | 37 | `builtinTools()` trả 6 tool theo đúng thứ tự model thấy | — |
| `path.ts` | 64 | Sandbox jail: `resolveInside` (lexical) + `assertInside` (symlink) | `path.test.ts` (7) |
| `tools/read-file.ts` | 65 | Đọc file, có số dòng, đọc theo khoảng | `fs-tools.test.ts` (18) |
| `tools/list-files.ts` | 108 | Liệt kê thư mục, bỏ `node_modules`/`.git`/`dist` | ↑ |
| `tools/search-files.ts` | 162 | Tìm chuỗi/regex, trả `path:line: text` | ↑ |
| `tools/edit-file.ts` | 199 | Thay **đúng một** chuỗi; mơ hồ là lỗi | `edit-file.test.ts` (11) |
| `tools/write-file.ts` | 45 | Ghi cả file (tool "ít được khuyên dùng" nhất) | `fs-tools.test.ts` |
| `tools/shell-exec.ts` | 198 | Chạy lệnh trong allowlist, có timeout, exit code trong text | `shell-exec.test.ts` (10) |
| `testing.ts` | 30 | `sandbox()` / `write()` / `context()` cho test | — |

### Tầng CLI — chỉ hiển thị và lắp ráp

| File | Đổi gì ở Phase 3 |
|---|---|
| `src/main.ts` | `agentTools()` dựng registry; in dòng `tools: 6 (...)` ra stderr; `describeInput` hiện `path`/`command`/`pattern` |
| `src/json-trace.ts` | `tool.end` ghi thêm `durationMs` vào `turns[].tools[].result` |

Chia tầng như vậy để khi hỏng, biết hỏng ở đâu:

| Triệu chứng | Tầng nghi ngờ |
|---|---|
| Model gọi tool sai kiểu dù mô tả đúng | `json-schema.ts` (schema sinh sai) |
| Model "không thấy" tool | `registry.ts` (`register` ném lỗi) hoặc `main.ts` (`TOOL_EXCLUDE`) |
| Model sửa nhầm dòng | `edit-file.ts` (`locate` khớp >1 chỗ mà không báo) |
| Model sửa được nhưng không chứng minh được | `shell-exec.ts` (allowlist chặn `node --test`) |
| Tool trả lời dài quá, context phình | `loop.ts` (`maxToolOutputChars`) |
| `path escapes the sandbox` | `path.ts` (`resolveInside`) |

---

## Phần 3. Một lần chạy thật, đọc từng lượt

Lệnh đã chạy (2026-11-28, model `high`):

```powershell
corepack pnpm sandbox:reset
$env:TRACE_FILE="trace-walk.json"
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass. Read the file first."
```

Kết quả trên màn hình:

```
trace: on -> E:\agentic-POC\trace-walk.json
tools: 6 (read_file, list_files, search_files, edit_file, write_file, shell_exec)
I'll start by exploring the repository and reading the file.
→ list_files . recursive=true
✓ ./
→ read_file src/math.ts
✓ src/math.ts (7 lines)
→ read_file test/math.test.ts
✓ test/math.test.ts (15 lines)
→ read_file README.md
✓ README.md (15 lines)
The bug is clear: the negative branch returns `a - b` instead of `a + b`.
→ edit_file src/math.ts old_string="/** Adds two numbers. Intentionally buggy: fails on negatives. */\n
✓ edited src/math.ts: replaced 1 occurrence at line 1
→ shell_exec node --test
✓ ✔ adds positive numbers (0.6767ms)
Fixed `src/math.ts`: ... All three tests now pass (3 pass, 0 fail).

[4230 in / 53 out (estimated)]
via deepseek-v4.1-flash
```

Bây giờ mở trace ra và đọc **theo lượt**, vì màn hình làm phẳng 5 lượt thành một dòng chảy:

| Lượt | msg gửi đi | Tool trong lượt | Tool × thời gian | HTTP | usage (in/out) |
|---:|---:|---|---|---:|---|
| 1 | 1 | `list_files`, `read_file` | 9 ms, 2 ms | 880 ms | 3286 / 15 |
| 2 | 3 | `read_file`, `read_file` | 1 ms, 1 ms | 404 ms | 3505 / 4 |
| 3 | 5 | `edit_file` | 5 ms | 661 ms | 3898 / 40 |
| 4 | 7 | `shell_exec` | 146 ms | 536 ms | **0 / 0** |
| 5 | 9 | — | — | 401 ms | 4230 / 53 |

Tổng: **5 lượt, 6 tool call, 0 call lỗi, 164 ms ở tool, 2 882 ms ở model.**

> **Lưu ý con số:** `docs/phases/03-tool-registry.md` ghi "5 tool call" — đó là lần
> chạy trước, model chỉ đọc `src/math.ts`. Lần này nó đọc thêm `test/math.test.ts`
> và `README.md` nên thành 6. Cả hai đều đúng; **số tool call phụ thuộc model đọc
> bao nhiêu file**, không phải một hằng số. Tôi đã sửa lại câu trong `roadmap.md`
> cho khỏi thành một con số cứng.

### Ba điều đọc được ngay từ bảng này

**(1) Thời gian gần như toàn bộ là model, không phải tool.** 164 ms tool cộng
2 882 ms HTTP = 3 046 ms, nên tool chiếm **5,4%** tổng thời gian; tính riêng so với
thời gian model thì là 5,7%. Nghĩa là câu hỏi "có nên chạy tool song song không" có
đáp án bằng số: chạy song song 2 `read_file` tiết kiệm 1 ms. Không đáng đánh đổi
lấy rủi ro hai edit cùng một file. Đây là lý do Phase 3 chọn tuần tự **có chủ ý**,
và `durationMs` tồn tại để lần sau không phải đoán lại.

**(2) Model phát 2 tool call trong một lượt — loop vẫn chạy lần lượt.** Lượt 1 có
`list_files` + `read_file`, lượt 2 có 2 `read_file`. Đây là điều `03-tool-registry.md`
ghi là "chưa quan sát được" ở lần chạy trước; lần này **quan sát được**. Loop chạy
chúng nối tiếp (9 ms rồi 2 ms) vì `for (const call of toolCalls)` (`loop.ts:229`).
Giá phải trả đo được: 11 ms thay vì 9 ms. Bài học: **model không bị ta điều khiển** —
nó sẽ phát song song bất cứ khi nào nó muốn; ta chỉ chọn *cách thực thi*.

**(3) `usage` của lượt 4 là `0 / 0`, `estimated: false`.** Đây là hành vi đã ghi
trong `roadmap.md`: combo `high` route sang upstream báo usage 0 trên đường
tool-use. Hệ quả thực tế: dòng `[4230 in / 53 out]` trên màn hình là **usage của
lượt cuối**, không phải tổng. Tổng input qua 5 lượt là 3 286 + 3 505 + 3 898 + 0 +
4 230 = **14 919 token** (con số này đã thiếu phần của lượt 4, vì upstream không báo),
gần gấp 3,5 lần con số hiển thị — vì mỗi lượt gửi lại toàn bộ lịch sử. Nếu bạn đọc
con số trên màn hình như "giá của lần chạy này" thì bạn đang trả giá thật mà tưởng
rẻ. Phase 4 sẽ nói tiếp chuyện này.

### Một cảnh báo về giá: tool schema cũng bị gửi lại mỗi lượt

Đo thật: 6 tool spec (tên + mô tả + JSON Schema) nặng **4 358 ký tự**, và payload
này nằm trong **cả 5** request. Tổng 21 790 ký tự chỉ để nói với model "mày có 6
tool này". Lượt 4 báo usage 0 nên không đối chiếu được, nhưng trên 4 lượt có số
(14 919 input token), phần schema theo ước lượng `/4` là ~4 358 token — khoảng
**29%** input. Đây là lý do thật để giữ `description` ngắn nhưng đủ ý, và là lý do
`registry.subset()` sẽ có ích ở Phase 5/11: ít tool hơn = rẻ hơn, ngay cả khi model
không gọi tool nào.

---

## Phần 4. Từng file, đọc theo chiều dữ liệu

### 4.1. `packages/core/src/tools.ts` — hợp đồng

52 dòng, không logic. Ba thứ đáng chú ý:

```ts
export interface Tool extends ToolSpec {
  argsSchema?: z.ZodTypeAny;          // validator runtime (defineTool luôn set)
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
}
```

- **`input: unknown`, không phải `any`.** Model gửi gì cũng có thể — chuỗi, số,
  object rỗng, `null`. Tool phải validate, không được tin. `unknown` bắt compiler
  bắt bạn validate trước khi dùng.
- **`argsSchema` optional.** Tool viết tay vẫn hợp lệ. Nhưng tool của
  `builtinTools()` luôn có, vì tất cả đi qua `defineTool`.
- **`toolSpecOf(tool)`** chỉ lấy 3 field. Đây là cái nằm trên dây — `execute`
  không bao giờ bị serialize xuống model.

### 4.2. `packages/core/src/define-tool.ts` — viết tool một lần

Toàn bộ file gói trong 18 dòng logic:

```ts
export function defineTool<S extends z.ZodTypeAny>(definition: ToolDefinition<S>): Tool {
  const schema = definition.args;
  return {
    name: definition.name,
    description: definition.description,
    inputSchema: zodToJsonSchema(schema),     // ← sinh, không chép tay
    argsSchema: schema,
    async execute(input, ctx) {
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        return {
          content: `invalid arguments for "${definition.name}": ${explain(parsed.error)}`,
          isError: true,
        };
      }
      return definition.execute(parsed.data as z.infer<S>, ctx);
    },
  };
}
```

Ba quyết định:

1. **`safeParse`, không phải `parse`.** `parse` ném exception; exception sẽ bị loop
   bắt và biến thành `Tool "x" threw: ...` — mơ hồ. `safeParse` + `isError` cho model
   biết **field nào sai**, và model sửa được trong một lần thử. Đo thật:

   ```
   path: 42                → invalid arguments for "read_file": path: Expected string, received number
   thiếu old_string        → invalid arguments for "edit_file": old_string: Required; new_string: Required
   thêm field lạ           → invalid arguments for "read_file": (input): Unrecognized key(s) in object: 'nope'
   ```

   Dòng thứ ba là `additionalProperties: false` (từ `.strict()`) đang làm việc:
   model bịa field thì bị chặn, không lặng lẽ bỏ qua.

2. **`execute(parsed.data)` nhận dữ liệu đã parse.** Nghĩa là trong thân tool bạn
   được dùng `args.path` như `string`, không phải `unknown`. Kiểu an toàn đến từ
   zod, không từ `as`.

3. **Validation nằm ngoài `execute` của tool cụ thể.** Nên `read-file.ts` không có
   một dòng `typeof` nào — đó là toàn bộ mục đích.

### 4.3. `packages/core/src/json-schema.ts` — cầu nối đáng ngờ nhất, và tại sao vẫn đúng

Đây là file "xấu" nhất về mặt kỹ thuật trong Phase 3: nó đọc `schema._def`, tức
ruột không được zod đảm bảo. Đọc kỹ để hiểu **vì sao** đánh đổi này đúng.

```ts
function defOf(schema: z.ZodTypeAny): ZodDef {
  return (schema as unknown as { _def: ZodDef })._def;   // ← ruột của zod v3
}
```

Cách đối phó, theo đúng thứ tự quan trọng:

- **Gặp kiểu lạ thì ném `UnsupportedSchemaError` lúc định nghĩa.** Tool hỏng không
  bao giờ tới được model. Test `an unsupported type fails at definition time, not
  at call time` canh điều này.
- **Mỗi kiểu dùng trong repo có test riêng khoá lại** (10 test). Nếu zod đổi ruột,
  test đỏ trước khi tool hỏng.

Hai chi tiết dễ sai, cả hai đều đã từng làm tôi sai:

| Chi tiết | Sự thật |
|---|---|
| `minLength` của array | zod v3 để ở `_def.minLength`, **không** nằm trong `checks` (khác string/number). Test bắt được vì tôi giả định sai. |
| `.describe()` trên `.optional()` | description nằm ở **inner type**, nên `convert` phải đọc cả `def.description` và `innerOf(def).description`. |

Và một điều phải nói thẳng: **`.refine()` không dịch được sang JSON Schema.** Schema
công bố chỉ mô tả *hình dạng*; ràng buộc refine vẫn chạy lúc gọi
(`case "ZodEffects"`). Model có thể thấy schema hợp lệ mà vẫn bị từ chối — chấp
nhận được vì hướng an toàn, nhưng phải biết.

Đo thật — schema mà model nhận cho `edit_file`:

```json
{
  "type": "object",
  "properties": {
    "path":        { "type": "string", "minLength": 1, "description": "Path relative to the sandbox root" },
    "old_string":  { "type": "string", "minLength": 1, "description": "Exact existing text to replace, without line numbers" },
    "new_string":  { "type": "string", "description": "Replacement text (may be empty to delete)" },
    "replace_all": { "type": "boolean", "description": "Replace every occurrence instead of failing on more than one (default false)" }
  },
  "required": ["path", "old_string", "new_string"],
  "additionalProperties": false
}
```

> Muốn tự xem: dựng một file tạm import `builtinTools()` rồi `console.log(JSON.stringify(tool.inputSchema, null, 2))`.
> Đừng sửa `main.ts` chỉ để in nó.

### 4.4. `packages/core/src/registry.ts` — 108 dòng, ba lỗi im lặng bị chặn

`register()` ném lỗi trong ba trường hợp:

```ts
if (!NAME_PATTERN.test(tool.name)) throw ...        // /^[a-z0-9_]{1,64}$/
if (this.byName.has(tool.name)) throw ...           // duplicate
if (tool.description.trim() === "") throw ...       // model không có gì để chọn
```

Vì sao **tên** phải kiểm regex? Không phải vì thẩm mỹ. Một tool tên `read file`
(có dấu cách) vẫn chạy được trong code nhưng một số route sẽ từ chối hoặc tự đổi
tên trong `tool_use`, và triệu chứng là "agent không bao giờ dùng tool đó" — cách
rất xa nguyên nhân. Kiểm lúc đăng ký thì lỗi nổ ngay lần chạy đầu.

Vì sao **description rỗng** là lỗi? Vì description là **hướng dẫn cho model**, không
phải comment cho người. Tool không có mô tả là tool model không biết khi nào dùng.

Hai cơ chế phụ:

```ts
specs(): ToolSpec[] {                    // cache
  if (this.frozenSpecs === null) this.frozenSpecs = this.list().map(toolSpecOf);
  return this.frozenSpecs;
}
subset(names: string[]): ToolRegistry    // unknown name → throw, không bỏ qua
```

- `specs()` được cache vì loop gọi mỗi lượt; cache bị xoá trong `register()` **và**
  `unregister()`, nên nó không bao giờ mô tả một toolset đã chết. Đây là bug kinh
  điển của cache: quên invalidate ở một nhánh.
- `subset()` ném lỗi với tên lạ thay vì im lặng bỏ qua. Nếu nó bỏ qua, Phase 5 sẽ
  cấu hình "profile này có `edit_file`", gõ sai thành `edit-file`, và agent chạy
  **không có tool sửa file** mà không ai biết.

### 4.5. `packages/core/src/loop.ts` — chỉ 3 chỗ đổi

Đọc diff so với Phase 1, không đọc lại cả file:

**(a) `tools` nhận array *hoặc* registry** (`loop.ts:133`)

```ts
this.tools = options.tools instanceof ToolRegistry ? options.tools : new ToolRegistry(options.tools);
```

Array vẫn được nhận để test gọn, nhưng nó **bị bọc** — nên test cũng chịu luật
trùng tên. Test `a duplicate tool name fails at construction, not mid-run` canh điều này.

**(b) `fitOutput` — trần output thuộc về loop** (`loop.ts:339`)

```ts
private fitOutput(content: string): string {
  const limit = this.options.maxToolOutputChars ?? 16_000;
  if (content.length <= limit) return content;
  const kept = content.slice(0, limit);
  const dropped = content.length - limit;
  return `${kept}\n… [truncated ${dropped} of ${content.length} chars. ` +
         "Read a narrower range or search for the part you need.]";
}
```

Đo thật (dựng một tool trả 120 ký tự, đặt trần 40):

```
"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n… [truncated 80 of 120 chars. Read a narrower range or search for the part you need.]"
```

Ba điều phải hiểu:

1. **Giữ phần đầu, không phải phần đuôi.** Với search, hit đầu là hit liên quan;
   với file, ít nhất là bắt đầu từ đầu file. Không có lựa chọn nào hoàn hảo.
2. **Cắt thì phải nói ra.** Cắt im lặng là câu trả lời sai mà model không có cách
   phát hiện — nó sẽ "sửa" đoạn code nó chưa từng thấy, một cách tự tin.
3. **Đây là chỗ của loop, không phải của tool.** Tool không biết context còn bao
   nhiêu chỗ; và tool MCP ở Phase 7 sẽ tự động thừa hưởng trần này mà không phải
   viết gì.

**(c) `durationMs` trong `tool.end`** (`loop.ts:324`)

```ts
durationMs: Date.now() - startedAt,
```

Đo bằng `Date.now()` là đủ: sai số mili giây không đổi kết luận "146 ms vs 2 ms".

Một chỗ **không** đổi, nhưng cần nhớ vì nó là nền của Phase 4: tool result được
push vào `messages` như một message `role: "user"`, nên **mọi tool result trở thành
lịch sử vĩnh viễn** và bị gửi lại mỗi lượt. Đo thật: 6 tool result = 1 618 ký tự
nằm trong lần chạy; lượt 5 đã gửi lại toàn bộ. `fitOutput` chỉ chặn **một** kết quả
quá lớn, không dọn dẹp tổng — đó là việc của Phase 4.

### 4.6. `packages/tools/src/path.ts` — hàng rào hai lớp

```ts
export function resolveInside(cwd: string, path: string): string {   // lớp 1: lexical
  const root = resolve(cwd);
  const target = resolve(root, path);
  if (target !== root && !target.startsWith(root + sep)) throw ...
  return target;
}

export async function assertInside(cwd, absolutePath): Promise<void> {  // lớp 2: thật
  const root = await realpath(resolve(cwd));
  // ... realpath(absolutePath); nếu không tồn tại thì kiểm parent
  if (real !== root && !real.startsWith(root + sep)) throw ...
}
```

**Vì sao cần hai lớp?**

| Lớp | Chặn được | Không chặn được |
|---|---|---|
| `resolveInside` (đồng bộ, rẻ) | `../etc/passwd`, `/etc/passwd`, sibling `/tmp/sandbox-evil` | symlink trỏ ra ngoài |
| `assertInside` (async, đắt) | symlink trỏ ra ngoài | khe TOCTOU giữa lúc kiểm và lúc đọc |

Chi tiết `root + sep` không phải `root`: nếu chỉ kiểm `startsWith(root)` thì
`/tmp/sandbox-evil/x` lọt, vì nó bắt đầu bằng `/tmp/sandbox`. Test
`parent traversal, sibling prefixes and absolute paths are rejected` canh cả ba case.

Chi tiết "file chưa tồn tại" trong `assertInside`: `write_file` tạo file mới, nên
`realpath` sẽ ném. Cách xử lý là kiểm **parent** — đó là mức tốt nhất có thể trước
khi file tồn tại. Test `a file that does not exist yet is allowed when its parent is
inside` canh điều này.

Điều phải nói thẳng: **đây là jail theo đường dẫn, không phải theo OS.** Với mục
đích học là đủ; để chạy code người lạ thì phải dùng container/namespace. Đừng nhầm.

### 4.7. `packages/tools/src/tools/edit-file.ts` — tool quan trọng nhất

199 dòng, phần lớn là xử lý **trường hợp không nên sửa**. Đọc theo thứ tự thực thi:

**(a) Năm cửa chặn, trước khi đụng file**

| Điều kiện | Kết quả (đo thật) |
|---|---|
| file rỗng | `src/... is empty; use write_file to fill it` |
| `old_string === new_string` | `old_string and new_string are identical; nothing to do` |
| không tìm thấy | `old_string not found in src/math.ts (7 lines). Read the file first, then quote the text exactly as it is on disk.` |
| khớp > 1 chỗ | `old_string appears 2 times in src/math.ts. Include more surrounding lines so it is unique, or pass replace_all: true.` |
| khác whitespace | `old_string is in src/math.ts but the whitespace or line endings differ. Re-read the file and copy the text exactly, including indentation.` |

Cửa cuối là phần thông minh nhất: `notFound()` so sánh sau khi **xoá hết
whitespace**. Nếu khớp khi bỏ whitespace thì vấn đề là indent/line ending, không
phải sai text — và câu trả lời nói đúng như vậy, nên model sửa đúng chỗ.

**(b) `locate()` — tha thứ đúng hai lỗi không phải lỗi của model**

```ts
const crlf = !wanted.includes("\r\n") && raw.includes("\r\n");   // file CRLF, model gửi LF
const stripped = stripLineNumbers(wanted);                        // model dán "   4 | code"
```

Hai lỗi này **không** phải model ngu — đó là Windows và format của `read_file`.
Nếu để chúng thành "not found", model sẽ thử lại y nguyên và lặp vô hạn. Nhưng
`stripLineNumbers` chỉ bỏ khi **mọi** dòng không rỗng đều có tiền tố — nửa vời thì
không bỏ, tránh cắt nhầm text thật.

Điều quan trọng: **chỉ hai lỗi đó được tha.** Sai indent thật, sai đoạn thật → vẫn
fail lớn tiếng. Đây là ranh giới giữa "giúp model" và "đoán hộ model".

**(c) Ghi file — và vì sao dùng closure cho `replace`**

```ts
const updated = args.replace_all === true
  ? raw.split(match.text).join(replacement)
  : raw.replace(match.text, () => replacement);
```

`replace(match.text, replacement)` với string sẽ **diễn giải `$&`, `$1`** trong
replacement. Model viết `new_string` chứa `$` (ví dụ template string) thì file bị
sửa sai một cách khó hiểu. Dùng `() => replacement` để nó là **literal**. Đây là
loại bug mà test dễ bỏ sót, và chỉ xuất hiện khi nội dung có `$`.

**(d) Báo kết quả có chứng cứ**

```
edited src/math.ts: replaced 1 occurrence at line 1
```

Câu này chứa **file, số lần, dòng** — đủ để model biết nó vừa làm gì, và đủ để bạn
đối chiếu với trace. Đây cũng là chỗ phát hiện ra hành vi lạ của lần chạy thật:
model không đổi `a - b` thành `a + b`, nó **xoá cả nhánh `if`** và **xoá luôn câu
chú thích "Intentionally buggy"**. Sửa đúng và gọn hơn người viết fixture dự định —
nhưng bạn chỉ biết điều đó vì trace ghi `old_string`/`new_string` nguyên văn:

```json
"old_string": "/** Adds two numbers. Intentionally buggy: fails on negatives. */\nexport function add(a: number, b: number): number {\n  if (a < 0 || b < 0) {\n    return a - b;\n  }\n  return a + b;\n}",
"new_string": "/** Adds two numbers. */\nexport function add(a: number, b: number): number {\n  return a + b;\n}"
```

**Bài học:** câu tóm tắt của model đọc rất trôi chảy ("I removed the branch so it
always returns `a + b`"). Thứ đáng tin là `edit_file` đã làm gì. Trace giữ đúng
thứ đó.

### 4.8. `packages/tools/src/tools/read-file.ts` — vì sao có `start_line`

65 dòng. Điểm chính không phải "đọc file", mà là **đọc một phần**:

```ts
const header = first === 1 && last === lines.length
  ? `${args.path} (${lines.length} lines)`
  : `${args.path} lines ${first}-${last} of ${lines.length}`;
```

Vì sao cần? Vì tool result trở thành lịch sử và **bị gửi lại mỗi lượt**. Đọc 900
dòng để xem dòng 12 nghĩa là trả tiền cho 900 dòng đó ở mọi lượt sau. `start_line`
là công cụ duy nhất model có để tự tiết kiệm — và `fitOutput` là lưới an toàn khi
nó không tự tiết kiệm.

Format `   1 | text` là hợp đồng với `edit_file`: `read_file` hiện số dòng, model
dán lại, `edit_file` bỏ tiền tố. Hai tool phải thống nhất, không thì model mắc kẹt
giữa hai format.

### 4.9. `list-files.ts` và `search-files.ts` — hai tool "rẻ"

`list-files.ts` bỏ `node_modules`, `.git`, `dist`, `build`, `coverage`, `.next`,
`.cache`, `__pycache__`, `.venv`, `venv` — so khớp **tên**, không glob. Lý do bỏ
không phải vì đẹp: liệt kê `node_modules` tốn token, che mất entry thật, và bản
recursive có thể đầy context trước khi agent đọc được gì. Trần cứng 500 entry, và
khi bị cắt thì **nói ra** (`… and N more`).

`search-files.ts` là tool làm agent rẻ đi: "`add` nằm ở đâu" là một call trả vài
dòng, thay vì đọc mọi file. Hai quyết định:

- **Có trần kết quả** (mặc định 50, max 200) và **trần thì báo**:
  `showing the first 3 matches for "e": … … narrow the pattern or path to see the rest`.
  Một search trả 10 000 dòng cũng như không search.
- **Pattern là literal hoặc regex, không đoán.** Model viết `add(` mà quên
  `regex: true` thì được kết quả literal đúng như nó yêu cầu; bật `regex: true` với
  pattern hỏng thì lỗi **nói cách sửa**:

  ```
  invalid regex "add(": Invalid regular expression: /add(/: Unterminated group.
  Escape regex characters, or drop regex: true to search for the literal text.
  ```

  Đây là lựa chọn có ý: không "thử regex trước, fail thì literal" — vì như vậy cùng
  một pattern cho hai nghĩa khác nhau tuỳ dữ liệu, và không ai tái lập được.

`readLines()` bỏ file > 1 MB và file có byte 0 (binary). Bỏ qua tốt hơn giải mã sai.

**Đo thật nhưng đáng chú ý:** `search_files` hoạt động tốt (`10 matches` trên repo
3 file, đúng format `path:line: text`), nhưng trong lần chạy thật model **không dùng
nó một lần nào** — nó đi `list_files` → `read_file` ×3. Trên repo 3 file đó là hợp
lý. Còn trên repo thật thì chưa có số liệu, và đó là một mục trong "Cái còn bí ẩn".

### 4.10. `write-file.ts` — tool tự nói "đừng dùng tôi"

45 dòng, và mô tả của nó **tự khuyên dùng tool khác**:

> Prefer edit_file for a small change to an existing file: write_file needs the
> entire new content and discards anything you leave out.

Đây là cách viết description đúng: không chỉ "tool làm gì" mà "**khi nào chọn tool
này thay vì tool kia**". Model chỉ đọc description, nên description là chỗ duy nhất
để dạy nó thứ tự ưu tiên.

### 4.11. `shell-exec.ts` — tool biến "đã sửa" thành "test pass"

198 dòng, ba quyết định, mỗi cái là tiền thân của Phase 5.

**(a) Allowlist, và `shell: false` mới là hàng rào thật**

```ts
const ALLOWED: Record<string, string[][] | null> = {
  node: [["--test"], ["-v"], ["--version"]],
  npm:  [["test"], ["run"], ["-v"]],
  ...
  ls: null, dir: null, type: null, echo: null,
};
```

```ts
const child = spawn(file, args, { cwd, shell: false, windowsHide: true });
```

Đo thật — đây là ví dụ rõ nhất về việc **kiểm tra tĩnh không đủ**:

```
command: "node --test && rm -rf ."
kết quả: isError=true, "stderr:\nCould not find '&&, rm, -rf, .'\nexit code 1"
```

Chú ý điều gì đã xảy ra: `checkAllowed` **cho qua**, vì token đầu là `node` và
token thứ hai là `--test`. Nó không thấy gì sai. Nhưng `spawn(..., {shell:false})`
không có shell nào để diễn giải `&&` — node nhận `["--test", "&&", "rm", "-rf", "."]`
như danh sách file test, và báo không tìm thấy.

Nghĩa là: **allowlist là lớp thứ hai; `shell: false` là lớp thứ nhất.** Nếu ai đó
đổi thành `shell: true` để "cho tiện chạy `node --test | tail`", allowlist sẽ
không cứu được. Câu này nên viết lên bảng.

Bị từ chối thì sao:

```
refusing to run "rm": only node, npm, pnpm, npx, git, ls, dir, type, echo are allowed.
Use the file tools for reading and editing.
refusing "node --eval 1": allowed forms are node --test, node -v, node --version
```

Cả hai là `tool_result` lỗi, không phải exception. Model được bảo "không được", lượt
vẫn sống.

**(b) Timeout luôn có**

Mặc định 60 s, trần 120 s. `node --watch` sẽ treo cả session; hết giờ thì
`child.kill()` và nói rõ `timed out after Ns, killed`. Test
`a timeout kills the command and reports it` chạy thật một lệnh ngủ.

**(c) Exit code nằm trong text**

```ts
content: `${body}\n${note}`     // note = `exit code ${code ?? "none"}`
```

Model không nhìn thấy status của process. Không có `exit code 1` trong text thì một
build hỏng đọc như "thành công với output rỗng". Đo thật, trước khi sửa bug:

```
✔ adds positive numbers (0.5076ms)
✖ adds negative numbers (0.5801ms)
✖ adds a negative and a positive (0.1547ms)
ℹ pass 1
ℹ fail 2
exit code 1
```

Sau khi sửa: `ℹ pass 3 / ℹ fail 0 / exit code 0`. Đây là **bằng chứng**, không phải
lời khẳng định. Khác biệt giữa hai lần chạy này chính là toàn bộ lý do tool này tồn tại.

**(d) Một phát hiện khi viết tài liệu này: phần lớn allowlist chết trên Windows**

Đo trực tiếp bằng `spawn` với `shell: false`:

| Lệnh | Kết quả |
|---|---|
| `node`, `git`, `ls`, `dir`, `echo` | chạy được |
| `npm`, `npx`, `pnpm` | `ENOENT` — không tìm thấy |
| `npm.cmd`, `npx.cmd` | `EINVAL` — Windows không cho spawn `.cmd` khi không có shell |
| `type` | `ENOENT` (`type` là builtin của cmd, không có file `.exe`; trên máy này `where type` không ra gì) |

`npm`/`npx` có trong PATH nhưng là **script shim** (`npm`, `npm.cmd`, `npm.ps1`)
chứ không phải `.exe`; Windows không thực thi được chúng nếu không qua shell. Vì vậy
trên máy này, `npm test`, `pnpm test`, `npx vitest` đều trả
`cannot run "npm test": spawn npm ENOENT`.

Còn `ls`/`dir`/`echo` chạy được **không phải vì Windows có chúng**, mà vì máy này
cài Git for Windows và `where` trỏ tới `C:\Program Files\Git\usr\bin\{ls,dir,echo}.exe`.
Trên một máy Windows không có Git, ba lệnh đó cũng `ENOENT`. Nghĩa là allowlist này
phụ thuộc **PATH của máy chạy**, không phải một đặc tả.

Có hai hệ quả, cả hai đáng ghi:

1. **Lỗ `npm run <script>` trong allowlist hiện không khai thác được trên Windows**
   — nhưng đó là *may mắn vì môi trường*, không phải đã sửa. Trên Linux/macOS nó
   vẫn mở. Đừng lấy "máy tôi chạy không được" làm bằng chứng an toàn.
2. **Nửa allowlist là trang trí trên máy này.** Sandbox chạy test bằng
   `node --test` (không qua npm), nên agent vẫn xác minh được — và đó là lý do
   chưa ai thấy thiếu. Nhưng nếu ai tin `npx vitest` hay `npm test` dùng được thì
   họ sẽ thấy model báo `ENOENT` mà không hiểu tại sao. Đây là loại "đặc tả đúng
   trên giấy, sai trên máy" mà Phase 3 nên ghi lại.

### 4.12. `apps/cli/src/main.ts` — ba chỗ đổi

**(a) `agentTools()`** (`main.ts:81`) — dựng registry một lần, lọc `TOOL_EXCLUDE`
trước khi dựng. Comment trong code nói rõ đây là biến của **CLI demo**, không phải
tính năng của registry; cơ chế thật là `registry.subset()`.

**(b) Dòng `tools:` ra stderr** (`main.ts:154`)

```ts
process.stderr.write(`tools: ${registry.size} (${registry.names().join(", ")})\n`);
```

Vì sao phải in? Vì tuyên bố của Phase 3 là "toolset là registry, không phải array
rải rác ở các call site" — tuyên bố đó chỉ kiểm chứng được nếu danh sách **nhìn
thấy được**. stderr để nó không lẫn vào transcript khi pipe. Và `TOOL_EXCLUDE` làm
khác biệt lộ ra ngay dòng đầu.

**(c) `describeInput()`** (`main.ts:324`) — chỉ in **tham số nhận diện** call
(`path`, `command`, `pattern`), không in cả JSON. Lý do: `write_file` có thể mang cả
file trong `content`, in ra sẽ nhấn chìm transcript. Đo thật:

```
→ edit_file src/math.ts old_string="/** Adds two numbers. Intentionally buggy: fails on negatives. */\n
```

Dòng này cho thấy **path đầy đủ**, còn phần tham số phụ (`old_string=...`) bị cắt ở
80 ký tự — đủ để biết model đang sửa gì, không đủ để đọc hết. Đây là chủ ý:
`write_file` có thể mang cả file trong `content`, in ra sẽ nhấn chìm transcript.

### 4.13. `apps/cli/src/json-trace.ts` — thêm một field

`ToolView.result` nay có `durationMs`:

```ts
result?: { content: string; isError: boolean; durationMs?: number };
```

Optional vì file trace cũ (Phase 2) không có field này; đọc file cũ không được vỡ.
Đây là cách tương thích ngược rẻ nhất: **thêm field, không đổi shape**.

Phần còn lại của file không đổi — nó vẫn là chỗ **duy nhất** biết cách trình bày
trace. Loop chỉ phát record; nó không biết "turn" là gì.

---

## Phần 5. Cách trace Phase 3

### Mức 1 — màn hình

```
→ read_file src/math.ts       onToolStart (xanh)
✓ src/math.ts (7 lines)       onToolEnd thành công
✗ cannot read ...             onToolEnd lỗi (đỏ)
✓ edited src/math.ts: replaced 1 occurrence at line 1
✓ ✔ adds positive numbers     ← shell_exec thành công, firstLine của output
```

Không thấy `→` nào → model không gọi tool: kiểm dòng `tools: 6 (...)` xem tool có
được gửi không, rồi kiểm `SYSTEM` prompt.

### Mức 2 — trace theo lượt (hữu ích nhất cho Phase 3)

```powershell
$env:TRACE_FILE="trace.json"
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass. Read the file first."
Remove-Item Env:\TRACE_FILE
```

Đọc bảng lượt:

```powershell
node -e "const t=require('./trace.json'); console.log(t.summary); for (const x of t.turns) console.log(x.turn, '|', (x.request.tools||[]).length+' tools', '|', x.stream.frameCount+' frames', '|', x.tools.map(y=>y.name+':'+y.result.durationMs+'ms').join(' '))"
```

```
1 | 6 tools | 13 frames | list_files:9ms read_file:2ms
2 | 6 tools | 13 frames | read_file:1ms read_file:1ms
3 | 6 tools | 22 frames | edit_file:5ms
4 | 6 tools | 6 frames  | shell_exec:146ms
5 | 6 tools | 24 frames |
```

### Mức 3 — xem `edit_file` thật sự làm gì (quan trọng nhất)

```powershell
node -e "const t=require('./trace.json'); for (const x of t.turns) for (const b of (x.assistant||[])) if (b.type==='tool_use') console.log('---', b.name, JSON.stringify(b.input, null, 2))"
```

Đây là cách duy nhất để biết model **có sửa đúng chỗ không**, thay vì tin câu tóm
tắt của nó. Xem Phần 4.7(d) để thấy nó lộ ra chuyện gì.

### Mức 4 — đọc test như đặc tả

| Test | Chứng minh điều gì |
|---|---|
| `specs contain exactly name/description/inputSchema — never execute` | `execute` không bị serialize xuống model |
| `a duplicate name is refused instead of silently shadowing` | `Map` không lặng lẽ ghi đè |
| `subset narrows to named tools and errors on an unknown name` | Phase 5 dựa vào đây |
| `an unsupported type fails at definition time, not at call time` | tool hỏng không tới được model |
| `the specs cache is invalidated when a tool is registered later` | cache không mô tả toolset đã chết |
| `tool output longer than the budget is truncated, with a notice` | trần output + thông báo |
| `the tool's duration is in the trace` | `durationMs` tồn tại |
| `a whitespace-only difference is reported as such, not as not-found` | chẩn đoán đúng hướng |
| `two matches are an error unless replace_all is asked for` | mơ hồ là lỗi |
| `line numbers copied from read_file are tolerated and reported` | Windows/model thực tế |
| `a CRLF file is edited with an LF old_string, and the endings are preserved` | không đổi line ending của file |
| `old_string equal to new_string is refused instead of claiming a change` | không báo "đã sửa" khi không sửa |
| `a refused command never spawns anything` | từ chối là từ chối, không spawn rồi giết |
| `already-aborted signal resolves instead of hanging` | huỷ trước khi chạy không treo |

Chạy một nhóm:

```powershell
npx vitest run packages/tools/src/tools/edit-file.test.ts
npx vitest run -t "truncated"
```

### Mức 5 — chèn log tạm

Muốn thấy **mọi** tool call như loop thấy, thêm vào `onToolEnd` trong `main.ts`:

```ts
onToolEnd: (call, result) => {
  console.error("[tool]", call.name, JSON.stringify(call.input), result.is_error);  // ← thêm
  ...
}
```

`stderr` để không lẫn với câu trả lời của model trên `stdout`. Nhớ gỡ.

---

## Phần 6. Bảy bug im lặng mà Phase 3 chặn, và cách chúng lộ ra

Đây là phần đáng đọc nhất nếu bạn muốn hiểu *vì sao* registry và `edit_file` tồn tại.

| Nếu không có… | Chuyện gì xảy ra | Cách nó biểu hiện |
|---|---|---|
| kiểm trùng tên trong registry | hai tool `read_file`, `Map` giữ cái sau | model được mô tả schema A, loop chạy tool B. Không lỗi nào nổ. |
| `describe()` + `safeParse` | validator báo "Required" mà không nói field nào | model retry 3 lần rồi bỏ cuộc, hoặc tệ hơn: gọi tool với `{}` |
| `edit_file` từ chối khi khớp > 1 | model sửa dòng đầu tiên khớp | test vẫn có thể xanh; bug nằm ở chỗ khác, xuất hiện sau |
| `locate` tha CRLF + số dòng | model viết LF, file là CRLF | "not found" lặp vô hạn dù text đúng 100% |
| `shell: false` | `node --test && rm -rf .` được diễn giải bởi shell | đo thật: allowlist **cho qua**; chỉ `shell:false` cứu |
| `fitOutput` | một `read_file` file lớn nuốt cả context | model trả lời như thể file ngắn hơn, không có gì báo |
| `durationMs` | câu hỏi "tool có chậm không" trả lời bằng cảm giác | giờ có số: 164 ms tool vs 2 882 ms model |

Điểm chung của cả bảy: **không cái nào làm chương trình crash.** Chúng làm câu trả
lời *trông* đúng. Đó là lý do phải kiểm ở tầng thiết kế, không phải bằng cách chạy
thử vài lần.

---

## Phần 7. Những lỗi hay gặp (Phase 3)

| Triệu chứng | Nguyên nhân thường gặp | Xem ở |
|---|---|---|
| `invalid arguments for "x": field: Expected ...` | model gửi sai kiểu; **không phải bug** | `define-tool.ts` — model sẽ tự sửa |
| `Unknown tool "x". Available: ...` | model bịa tên, hoặc `TOOL_EXCLUDE` bỏ mất | `main.ts` `agentTools()` |
| `duplicate tool name "x"` lúc khởi động | hai lần gọi `builtinTools()` trộn vào một registry | `main.ts:149` |
| `cannot publish a zod Xxx as JSON Schema` lúc khởi động | dùng kiểu zod chưa hỗ trợ trong `defineTool` | `json-schema.ts` `convertType` |
| `old_string not found` dù mắt thấy có | indent/line ending khác, hoặc đọc file khác | `edit-file.ts` `notFound()` |
| `old_string appears N times` | model trích quá ngắn | `edit-file.ts` `locate()` |
| Model báo "couldn't run the tests" | `shell_exec` bị loại khỏi toolset | `TOOL_EXCLUDE` / dòng `tools:` |
| `refusing "npm test": ...` | trên Windows `npm` không spawn được | Phần 4.11(d) |
| Tool result bị `… [truncated ...]` | vượt `maxToolOutputChars` | `loop.ts` `fitOutput` |
| `path escapes the sandbox` | model gửi `../` hoặc đường dẫn tuyệt đối | `path.ts` `resolveInside` |
| `path resolves outside the sandbox` | symlink trỏ ra ngoài | `path.ts` `assertInside` |
| Trace không có `durationMs` | trace viết bởi bản Phase 2 | `json-trace.ts` `ToolResult` |

---

## Phần 8. Lệnh dùng hằng ngày

```powershell
# Lưu ý: máy này chưa enable được corepack shim (cần admin),
# nên dùng `corepack pnpm ...` thay vì `pnpm ...`.

corepack pnpm test                         # 190 test / 17 file, offline
corepack pnpm typecheck
corepack pnpm lint

# Xem bug trước khi sửa
corepack pnpm sandbox:reset
cd sandbox; node --test; cd ..             # 1 pass / 2 fail

# Chạy agent (cần .env)
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass. Read the file first."
cd sandbox; node --test; cd ..             # 3/3

# Xem toolset
$env:TOOL_EXCLUDE="shell_exec"; corepack pnpm agent "Fix the bug in src/math.ts"; Remove-Item Env:\TOOL_EXCLUDE

# Trace theo lượt
$env:TRACE_FILE="trace.json"; corepack pnpm agent "Fix the bug in src/math.ts"; Remove-Item Env:\TRACE_FILE

# Test một file
npx vitest run packages/tools/src/tools/edit-file.test.ts
```

---

## Phần 9. Checklist: bạn đã hiểu Phase 3 chưa?

Tự trả lời, không nhìn code:

- [ ] Vì sao `inputSchema` được **sinh** từ zod thay vì viết tay?
- [ ] `zodToJsonSchema` đọc `_def` — vì sao đánh đổi đó chấp nhận được, và nó được
      bù bằng hai cơ chế nào?
- [ ] `.refine()` không biểu diễn được trong JSON Schema — điều gì vẫn đúng, điều
      gì model không thấy?
- [ ] Vì sao `register` phải kiểm cả **tên** và **description**, không chỉ trùng tên?
- [ ] `specs()` cache — cache bị xoá ở những chỗ nào, và nếu quên một chỗ thì bug
      biểu hiện thế nào?
- [ ] Vì sao trần output nằm trong loop, không nằm trong từng tool?
- [ ] `fitOutput` giữ phần đầu — nêu một trường hợp điều đó là lựa chọn **tệ**, và
      vì sao vẫn chấp nhận.
- [ ] `edit_file` từ chối 5 trường hợp nào? Trường hợp nào là bug im lặng nguy hiểm
      nhất nếu bỏ kiểm?
- [ ] `read_file` in `   4 | ` — tool nào phụ thuộc format đó, và phụ thuộc thế nào?
- [ ] `shell: false` chặn được gì mà allowlist không chặn? Cho ví dụ đã đo.
- [ ] Trên Windows, lệnh nào trong allowlist không chạy được, và tại sao?
- [ ] `usage` trên màn hình là usage của **lượt nào**? Tổng thật của lần chạy đo được
      bao nhiêu?
- [ ] Vì sao tool chạy tuần tự? Số đo nào nói việc đó đúng?
- [ ] Vì sao core không chứa 6 tool? Điều gì sẽ hỏng ở Phase 7 nếu nó chứa?

Nếu trả lời được 12/14, bạn sẵn sàng cho Phase 4 (context + compaction) — phase
đầu tiên mà **giá token** trở thành chủ đề chính, và những con số ở Phần 3 của tài
liệu này là đầu vào trực tiếp.

---

## Phần 10. Còn gì chưa đo (đừng giả định)

Chi tiết đầy đủ ở `docs/phases/03-tool-registry.md` mục "Cái còn bí ẩn". Ở đây chỉ
liệt kê những cái **tài liệu này vừa chạm vào**:

- **Trần 16 000 ký tự vẫn chưa bị chạm trên lần chạy thật.** Kết quả lớn nhất đo
  được là 538 ký tự. Test chứng minh cơ chế chạy; chưa có bằng chứng 16k là con số
  đúng cho một file lớn.
- **`search_files` có chạy tốt, nhưng model không dùng.** Đo trực tiếp: 10 match,
  đúng format. Trong lần chạy: 0 lần gọi. Chưa biết trên repo lớn hơn thì sao.
- **`npm`/`pnpm`/`npx`/`type` không spawn được trên Windows** (Phần 4.11d). Đây là
  phát hiện khi viết tài liệu này, chưa được sửa — và không nên sửa bằng cách bật
  `shell: true`.
- **`roughTokenEstimate` lệch một hằng số, không lệch theo tỉ lệ.** Đo trên cả 5
  lượt: `ceil((system + tools + messages)/4)` rồi so với `usage.inputTokens`:

  | Lượt | ước lượng `/4` | gateway báo | chênh |
  |---:|---:|---:|---:|
  | 1 | 1 243 | 3 286 | +2 043 |
  | 2 | 1 463 | 3 505 | +2 042 |
  | 3 | 1 856 | 3 898 | +2 042 |
  | 5 | 2 187 | 4 230 | +2 043 |

  Chênh lệch **hằng số ~2 042 token**, không phải "ước lượng thấp 2,6 lần". Nghĩa
  là `chars/4` theo dõi **phần tăng** rất tốt (dùng được để quyết định khi nào
  nén — đúng mục đích của nó), nhưng có một mức nền ~2 042 token do route/upstream
  thêm vào mà ta không thấy trong body. Hệ quả thực tế: đừng so tuyệt đối con số
  ước lượng với con số gateway báo; so **hiệu giữa hai lượt**.
- **`looksEscaping()` trong `path.ts` không được ai gọi trong repo.** Nó là
  pre-check rẻ viết ra rồi không dùng — hoặc xoá, hoặc dùng. Hiện là code chết
  (đã export nên `typecheck` không kêu).
- **TOCTOU**: `assertInside` kiểm symlink tại thời điểm gọi; giữa lúc kiểm và lúc
  `readFile` vẫn có khe. Với fixture thì đủ; với code người lạ thì không.