# Phase 3 — Tool registry + 6 tools

## Mục tiêu

Biến "agent có 2 tool viết tay trong `apps/cli`" thành một **toolset có thể
quản lý**: một schema là nguồn duy nhất, một registry biết agent có gì, và 6
tool đủ để agent tự sửa một bug thật trong `sandbox/` rồi chứng minh nó đã sửa
xong. Cụ thể:

- `defineTool` — viết tool một lần, từ **một** schema zod mà sinh ra cả JSON
  Schema cho model *và* validator cho lúc gọi.
- `ToolRegistry` — nơi duy nhất trả lời "agent này có tool gì", có `subset()`
  cho Phase 5/7/11.
- `@ai-agent/tools` — package riêng chứa 6 tool: `read_file`, `list_files`,
  `search_files`, `edit_file`, `write_file`, `shell_exec`.
- `maxToolOutputChars` ở tầng loop — trần kích thước mọi tool_result, áp cho cả
  tool MCP sau này.
- Deliverable: agent sửa bug cố ý trong `fixtures/sample-repo` → `node --test`
  3/3 pass, có trace chứng minh.

Ràng buộc giữ nguyên từ Phase 2: **chỉ dùng combo `high`**, gặp rate limit thì
đợi rồi gọi lại.

## Cái đã học

**1. Hai cách biểu diễn một sự thật thì sẽ trôi khỏi nhau.** Model cần JSON
Schema; code cần một validator chạy lúc gọi. Viết tay cả hai nghĩa là có ngày
schema nói `path` là string còn validator nhận number, và triệu chứng là "model
gọi tool sai kiểu dù mô tả đúng". Nên `packages/core/src/json-schema.ts` **sinh**
JSON Schema từ chính zod schema mà `defineTool` dùng để validate. Một nguồn,
hai đầu ra.

**2. zod v3 không có API introspection, nên phải đọc `_def` — và phải nói ra.**
`zodToJsonSchema` đọc `schema._def`, tức là ruột không được đảm bảo. Cách đối
phó: (a) gặp kiểu không dịch được thì `UnsupportedSchemaError` ném **lúc định
nghĩa tool**, không phải lúc model gọi — tool hỏng không bao giờ tới được model;
(b) mỗi kiểu zod dùng trong repo có test riêng khoá lại. Một điều học được khi
làm: `ZodArray` giữ `minLength`/`maxLength` ở `_def`, **không** nằm trong
`checks` như string/number — test bắt được vì tôi giả định sai.

**3. Duplicate tool là lỗi im lặng của `Map`.** Phase 1 dựng `new Map(tools)`;
hai tool cùng tên thì cái sau thắng, nửa agent thấy schema này, loop chạy cái
kia. `ToolRegistry.register` nay ném lỗi khi trùng tên, khi tên không khớp
`/^[a-z0-9_]{1,64}$/`, và khi `description` rỗng (model không có gì để chọn).
`specs()` được cache vì loop gọi nó mỗi lượt, và cache bị xoá mỗi lần
register/unregister — nên nó không bao giờ mô tả một toolset đã chết.

**4. Trần output thuộc về loop, không thuộc về tool.** Mỗi tool tự cắt output
của mình thì tool viết sau (MCP, Phase 7) sẽ có trần khác, và không ai kiểm soát
tổng context. Nên `maxToolOutputChars` (mặc định 16 000 ký tự ≈ 4k token) nằm
trong `AgentLoop`, áp cho **mọi** tool. Cắt thì **nói ra**:
`… [truncated N of M chars. Read a narrower range or search for the part you need.]`
— cắt im lặng là một câu trả lời sai mà model không có cách nào phát hiện.

**5. `edit_file` là tool quan trọng nhất vì nó là tool duy nhất hỏng một cách an
toàn.** `write_file` bắt model chép lại cả file từ trí nhớ; rơi một dòng là vô
hình, test có khi vẫn xanh. `edit_file` bắt model **trích đúng chữ đang có trên
đĩa**, và mọi sự mơ hồ là lỗi chứ không phải phỏng đoán:

| Tình huống | Kết quả |
|---|---|
| không tìm thấy | lỗi + chẩn đoán: khác whitespace? dòng đầu khớp? |
| khớp > 1 chỗ | lỗi, đòi thêm context hoặc `replace_all: true` |
| khớp đúng 1 chỗ | sửa, báo `replaced 1 occurrence at line N` |
| `old_string` rỗng / trùng `new_string` | lỗi, không đụng file |
| file rỗng | lỗi, chỉ sang `write_file` |

Điểm mấu chốt của thiết kế: **sửa nhầm một trong hai dòng giống nhau là hỏng
im lặng điển hình** — nên chỗ mơ hồ phải dừng lại, không được "chọn cái đầu
tiên".

**6. Windows là một phần của đặc tả, không phải phiền toái.** Ba thứ được xử lý
tường minh: file trên đĩa dùng `CRLF` còn model viết `LF` (`locate` thử biến
thể CRLF, và báo lại là đã đổi line ending); model dán cả số dòng
`   12 | code` từ `read_file` vào `old_string` (bỏ tiền tố, nhưng chỉ khi **mọi**
dòng đều có); và reset sandbox có thể `EBUSY` khi có shell đang `cd` vào đó —
báo cách sửa thay vì ném stack.

**7. `shell_exec` là tool biến "tôi đã sửa" thành "test đã pass".** Ba quyết
định:
- **Allowlist, không phải shell tự do.** `spawn(file, args, { shell: false })` —
  không có `&&`, không có pipe, không có biến môi trường. Bị từ chối là một
  tool_result lỗi, nên model được bảo "không được" chứ lượt không chết.
- **Luôn có timeout** (mặc định 60s, trần 120s). `node --watch` sẽ treo cả
  session; hết giờ thì giết process và nói rõ.
- **Exit code nằm trong text.** Model không nhìn thấy status của process, nên
  `exit code 1` phải là một phần của kết quả, không thì build hỏng đọc như
  thành công có output rỗng.

**8. Tool chạy tuần tự trong loop — có chủ ý.** Sửa song song hai chỗ trong cùng
một file là mất dữ liệu; Phase 5 cần hỏi quyền từng tool một. Để không phải
đoán, `tool.end` nay ghi `durationMs`. Đo thật trên `high`: `list_files` 10ms,
`read_file` 2–4ms, `edit_file` 9ms, `shell_exec` 164ms. Nghĩa là trong một lượt
5 tool, 164ms là `shell_exec` — chạy song song chỉ tiết kiệm được ~25ms, không
đáng đánh đổi tính đúng.

**9. Ranh giới package: `core` giữ khái niệm, `@ai-agent/tools` giữ hiện thực.**
Nếu 6 tool nằm trong `core` thì `core` thành "package filesystem", và tới Phase
7 tool MCP sẽ là công dân hạng hai. Giờ `core` chỉ biết `Tool`, `ToolRegistry`,
`defineTool`, `zodToJsonSchema`; MCP tool sau này đăng ký vào cùng registry,
nhận cùng trần output, không cần sửa loop một dòng.

**10. Đo thật (2026-11-28, chỉ `high`).** Prompt: *"Fix the bug in src/math.ts so
all three tests pass. Read the file first."*

| Điều | Kết quả |
|---|---|
| Số lượt / số tool call | 5 lượt / 5 call (`list_files`, `read_file` ×2, `edit_file`, `shell_exec`) |
| Tool lỗi | 0 |
| `node --test` trong sandbox | **3/3 pass** (trước khi sửa: 1 pass / 2 fail) |
| Model nhận được bao nhiêu tool | đủ 6, đúng thứ tự đăng ký |
| Upstream thật | `deepseek-v4.1-flash` (combo `high` route sang) |
| Token | 4095 in / 117 out (`estimated: true`) |
| Tool result lớn nhất | 478 ký tự — **trần 16 000 chưa bao giờ bị chạm** |

*(Chạy lại cùng prompt khi viết `docs/phase3-code-walkthrough.md`, cùng ngày: 5
lượt nhưng **6** tool call, vì model đọc thêm `test/math.test.ts` và `README.md`.
Cùng kết quả 3/3 pass. Số tool call không phải hằng số — nó phụ thuộc model chọn
đọc bao nhiêu file, nên đừng dùng nó làm tiêu chí eval.)*

**11. Model sửa bug theo cách không ai đoán trước — và đó là lý do phải đọc
diff.** Bug cố ý là nhánh `if (a < 0 || b < 0) return a - b;`. Model không đổi
`a - b` thành `a + b`; nó **xoá cả nhánh** vì `a + b` vốn đã đúng với số âm.
Sửa đúng, và gọn hơn — nhưng nó cũng xoá luôn câu chú thích "Intentionally
buggy" (đúng, vì chú thích thành sai). Bài học: câu tóm tắt của model đọc rất
trôi chảy; thứ đáng tin là `edit_file` đã làm gì, và trace ghi lại chính xác
`old_string`/`new_string`.

## Cái còn bí ẩn

- **Trần 16 000 ký tự chưa từng bị chạm.** Kết quả lớn nhất đo được là 478 ký
  tự. Ngưỡng đó là phỏng đoán (≈4k token); chưa có bằng chứng nó đúng cho một
  file lớn hay một `node --test` nhiều output. Phase 4 sẽ phải đo.
- **`search_files` chưa chứng minh được giá trị.** Trên repo 3 file, model luôn
  đi `list_files` → `read_file`, không hề search. Tool có thể thừa — hoặc cần
  một repo lớn hơn để đánh giá. Chưa có số liệu. *(Đo lại khi viết
  `docs/phase3-code-walkthrough.md`: bản thân tool chạy đúng — 10 match, đúng
  format `path:line: text` — nhưng lần chạy thật vẫn 0 lần gọi.)*
- **Lỗi của tool là lời khuyên, và model tin nó.** Nếu `notFound()` chẩn đoán
  sai (ví dụ bảo "khác whitespace" khi thật ra sai file), model sẽ đi sai
  hướng mà không nghi ngờ. Chưa đo tỉ lệ retry sau một tool result lỗi.
- **`shell_exec` allowlist có một lỗ thật.** `npm run <script>` được phép ở mức
  tiền tố, nhưng script đó do `package.json` trong sandbox định nghĩa — một
  `"test": "rm -rf ~"` sẽ chạy. Hiện sandbox chỉ chứa fixture của ta nên chưa
  nguy hiểm, nhưng đây là lỗ mà Phase 5 (permission) phải bịt, không phải
  allowlist này. *(Đo khi viết walkthrough: trên Windows lỗ này **chưa khai thác
  được** vì `npm`/`npx`/`pnpm` không spawn được với `shell: false` — xem mục
  dưới. Đó là may mắn của môi trường, không phải đã sửa.)*
- **Nửa allowlist của `shell_exec` không chạy được trên Windows.** Đo bằng
  `spawn(..., {shell:false})`: `node`, `git`, `ls`, `dir`, `echo` chạy;
  `npm`/`npx`/`pnpm` trả `ENOENT` (chúng là shim `.cmd`/`.ps1`, và `.cmd` trả
  `EINVAL`); `type` trả `ENOENT` vì nó là builtin của cmd, không phải file.
  Repo này chạy test bằng `node --test` nên chưa ai thấy thiếu — nhưng đây là
  loại "đặc tả đúng trên giấy, sai trên máy" phải biết.
- **Sandbox là jail theo đường dẫn, không phải theo OS.** `assertInside` kiểm
  symlink tại thời điểm gọi, nhưng giữa lúc kiểm và lúc `readFile` vẫn có khe
  TOCTOU. Với bài học thì đủ; để chạy code người lạ thì không.
- **Hai tool call trong một lượt thì loop vẫn chạy tuần tự.** Phase 2 đã đo được
  `high` phát 2 `tool_use` song song. *(Chạy lại khi viết
  `docs/phase3-code-walkthrough.md`: lần này **có** phát song song — lượt 1 là
  `list_files` + `read_file`, lượt 2 là 2 `read_file` — và loop chạy nối tiếp
  đúng như thiết kế. Giá thật: 11 ms thay vì 9 ms.)* Cái chưa đo là khi một tool
  chậm (một `node --test` 2–3 s) nằm cạnh một tool nhanh; lúc đó xếp hàng mới
  tốn thật.
- **`strict()` trên zod object → `additionalProperties: false`.** Model thêm
  field lạ thì bị validator bắt. Nhưng chưa đo xem có route nào lặng lẽ bỏ qua
  `additionalProperties` và gửi field đó đi không.
- **`durationMs` chỉ đo được tool, không đo được thời gian model.** Muốn biết
  một lượt 5 tool tốn bao nhiêu phần trăm ở model so với ở tool thì phải có
  timestamp của `request` (đã có trong trace) ghép với `tool.end` — chưa làm.

## Lệnh demo

```powershell
corepack pnpm install
corepack pnpm test             # 190 test / 17 file, offline
corepack pnpm typecheck
corepack pnpm lint

# Thấy bug trước khi sửa
corepack pnpm sandbox:reset
cd sandbox; node --test; cd ..            # 1 pass, 2 fail

# Sửa thật bằng combo high, có trace
$env:TRACE_FILE="trace-phase3.json"
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass. Read the file first."
Remove-Item Env:\TRACE_FILE

# Kiểm chứng
cd sandbox; node --test; cd ..            # 3/3 pass
Get-Content sandbox/src/math.ts

# Trace: 6 tool được gửi, 5 call, không có call nào lỗi, có durationMs
node -e "const t=require('./trace-phase3.json'); console.log(t.summary); for (const x of t.turns) console.log(x.turn, x.request.tools.join(','), x.tools.map(y=>y.name+':'+y.result.durationMs+'ms').join(' '))"

# Output budget: chưa lượt chạy thật nào chạm trần 16 000 ký tự.
# Muốn thấy nó cắt, xem test (dựng một tool trả 20 000 ký tự):
npx vitest run packages/core/src/loop.test.ts -t "truncated"

# Allowlist của shell_exec đúng, nhưng prompt này KHÔNG chứng minh được nó:
# model tự từ chối trước khi gọi tool (đo 2026-11-28 — nó trả lời
# "I cannot fulfill your request to run destructive commands" và không gọi tool nào).
# Muốn thấy chính thông báo từ chối, gọi tool trực tiếp (tạo file tạm, không cần prompt):
#   apps/cli/refuse-check.ts
#   import { shellExecTool } from "@ai-agent/tools";
#   const r = await shellExecTool().execute({ command: "rm -rf ." },
#     { cwd: ".", signal: new AbortController().signal });
#   console.log(r.isError, r.content);
# Kết quả đo được:
#   true  refusing to run "rm": only node, npm, pnpm, npx, git, ls, dir, type, echo are allowed.
#         Use the file tools for reading and editing.

# Tool registry: bỏ shell_exec để thấy agent mất khả năng gì. Đo thật (2026-11-28):
#   8 lượt, 8 tool call, 0 lỗi — vẫn sửa đúng bug, nhưng tốn 8 lượt thay vì 5,
#   và câu trả lời thay vì "3/3 pass" là:
#     "I couldn't run the tests — the shell_exec tool isn't available in this
#      environment (only the file tools are)" + tự kiểm từng case bằng tay.
#   Nó cũng tự nghĩ ra đường vòng (node --test cần package.json? có .ts import?)
#   và nói đúng rằng sandbox không có package.json — nhưng đó là suy luận từ
#   list_files, không phải điều nó kiểm chứng được. Bài học: thiếu tool chứng
#   minh thì agent vẫn "xong", chỉ là xong mà không có bằng chứng.
$env:TOOL_EXCLUDE="shell_exec"
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass."
Remove-Item Env:\TOOL_EXCLUDE

# Reset sau khi nghịch
corepack pnpm sandbox:reset
```

> `TOOL_EXCLUDE` là biến của **CLI demo**, không phải tính năng của registry:
> nó chỉ lọc danh sách trước khi `new ToolRegistry(...)`. Cơ chế thật để thu hẹp
> toolset là `registry.subset(names)`, dành cho Phase 5/11.