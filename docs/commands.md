# Danh sách câu lệnh — copy/paste được

> Chạy từ `E:\agentic-POC`. Máy này **chưa** `corepack enable` được (cần admin ghi
> `C:\Program Files\nodejs`), nên mọi lệnh dùng dạng `corepack pnpm <script>`.
> Nếu bạn đã enable thành công thì `pnpm <script>` cũng y hệt.

---

## 1. Cài đặt (chỉ một lần)

```powershell
cd E:\agentic-POC
corepack pnpm install
```

Kỳ vọng: `Done in ...`. Có cảnh báo `Ignored build scripts: esbuild` — **bình thường**,
tsx vẫn chạy.

---

## 2. Kiểm tra sức khoẻ (không cần mạng, không cần key)

```powershell
corepack pnpm test          # 190 test xanh
corepack pnpm typecheck     # không in gì = OK
corepack pnpm lint          # "Checked 87 files ... No fixes applied"
```

Chạy một file test cụ thể:

```powershell
npx vitest run packages/providers/src/sse.test.ts
npx vitest run packages/core/src/loop.test.ts
npx vitest run packages/providers/src/nineRouter.test.ts   # retry + cả hai shape
npx vitest run packages/tools/src/tools/edit-file.test.ts  # tool quan trọng nhất
npx vitest run -t "trailing CR"                    # theo tên test
```

Sửa lỗi format tự động:

```powershell
corepack pnpm lint:fix
```

---

## 3. Sandbox — nơi agent làm việc

```powershell
corepack pnpm sandbox:reset         # copy fixtures/sample-repo -> sandbox/
cd sandbox; node --test; cd ..      # kỳ vọng: 1 pass, 2 fail  ← bug cố ý
```

> `sandbox/` bị gitignore và **bị reset mỗi lần chạy `pnpm agent`**.
> Agent ghi file vào đây, không phải repo root hay `fixtures/`.
> Nghĩa là: mọi file agent tạo ra sẽ **mất ở lần chạy agent tiếp theo**.
> Muốn giữ, copy ra ngoài trước: `Copy-Item sandbox\<file> .`

Sau khi agent sửa bug:

```powershell
cd sandbox; node --test; cd ..      # 3/3 pass
```

---

## 4. Chạy agent (cần `.env` có key)

```powershell
# một phát, chỉ đọc
corepack pnpm agent "Read src/math.ts and tell me what the bug is"

# một phát, sửa thật
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass"

# kiểm chứng
cd sandbox; node --test; cd ..
```

Kiểm tra `.env` trước nếu nghi thiếu key:

```powershell
Get-Content .env | Select-String "NINE_ROUTER|MODEL"
```

Nếu chưa có `.env`:

```powershell
Copy-Item .env.example .env
notepad .env      # điền NINE_ROUTER_KEY
```

### 4b. Agent có 6 tool (Phase 3)

| Tool | Làm gì | Ghi chú |
|---|---|---|
| `list_files` | liệt kê thư mục (đệ quy tuỳ chọn) | tự bỏ qua `node_modules`, `.git`, `dist`… |
| `read_file` | đọc file, có số dòng, đọc theo khoảng dòng | output là `   1 \| text` |
| `search_files` | tìm chuỗi / regex trong cây thư mục | trả `path:line: text` |
| `edit_file` | thay **đúng một chuỗi** đã có trong file | mơ hồ là lỗi, không đoán |
| `write_file` | ghi cả file mới | ưu tiên `edit_file` với file đã có |
| `shell_exec` | chạy lệnh trong allowlist | `node --test`, `git status`, `ls`… |

Xem agent đang có tool nào — mỗi lần chạy in một dòng ra stderr:

```
tools: 6 (read_file, list_files, search_files, edit_file, write_file, shell_exec)
```

Bỏ bớt tool để thấy agent mất khả năng gì (demo của Phase 3, không phải tính năng
của registry):

```powershell
$env:TOOL_EXCLUDE="shell_exec"
corepack pnpm agent "Fix the bug in src/math.ts"
# sửa được file nhưng KHÔNG chứng minh được test pass
Remove-Item Env:\TOOL_EXCLUDE
```

> Cơ chế thật để thu hẹp toolset là `registry.subset(names)` trong
> `packages/core/src/registry.ts` — dành cho Phase 5 (permission) và Phase 11
> (subagent). `TOOL_EXCLUDE` chỉ lọc trước khi dựng registry.

Kiểm tra tool chạy nhanh/chậm thế nào: `tool.end.durationMs` trong trace (Phase 3
thêm vào). Trên `high`, một lượt 5 tool có `shell_exec` 164ms, các tool file 2–10ms.

### 4c. Compaction (Phase 4) — tắt mặc định

`CONTEXT_MAX_TOKENS` là công tắc duy nhất. Không đặt thì loop không có context
manager và hành vi **y hệt Phase 3**.

```powershell
$env:CONTEXT_MAX_TOKENS="1800"     # PHẢI cao hơn sàn ~1214, xem dưới
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass"
Remove-Item Env:\CONTEXT_MAX_TOKENS
```

Mỗi lần chạy in một dòng ra stderr:

```
context: compact above 1800 tokens, keep 0.4
```

Khi nén xảy ra:

```
compacted — 5 messages, 1947 -> 1809 tokens (estimate)
```

Đọc lý do từng lượt (kể cả khi **không** nén — đó mới là chỗ hay):

```powershell
node -e "const t=require('./trace.json'); for (const x of t.turns) console.log(x.turn, x.context ? (x.context.compacted ? x.context.tokensBefore+' -> '+x.context.tokensAfter : x.context.reason) : '(no context)')"
```

Ba biến phụ:

| Biến | Mặc định | Nghĩa |
|---|---|---|
| `CONTEXT_KEEP_FRACTION` | `0.4` | Tỉ lệ **trọng lượng** hội thoại giữ nguyên văn (không phải số message) |
| `CONTEXT_REMOTE_COUNT` | `0` | `1` = đếm token bằng endpoint thật, tốn thêm 1 round trip **mỗi lượt** |
| `CONTEXT_MAX_TOKENS` | `0` | `0` = tắt |

**Sàn không thể nén xuống dưới: ~1 214 token** (`system` + 6 tool schema) trên
repo này. Đặt ngân sách thấp hơn thì nén bị từ chối và nói rõ:

```
compacted: false — budget 900 is below the irreducible cost (system + tool schemas = 1214 tokens)
```

Đó là cố ý: bản đầu tiên không có guard này đã nén **18 lần trong một lượt**,
mỗi lần tốn một model call, và không lần nào xuống dưới ngân sách. Sàn tăng lên
mỗi khi thêm tool, nên con số này sẽ hết đúng ở Phase 7.

Chi tiết đầy đủ: `docs/phases/04-context.md`. Bức tranh lớn kèm sơ đồ:
`docs/phase4-overview.md`. Đọc code Phase 4 theo từng file:
`docs/phase4-code-walkthrough.md`.

---

## 5. REPL (nhiều lượt, giữ history)

```powershell
corepack pnpm agent
# gõ câu hỏi, /exit để thoát
```

Dạng pipe để test tự động:

```powershell
@("Read src/math.ts", "Now fix it so add() works with negatives", "/exit") |
  corepack pnpm agent
```

Kiểm chứng history được giữ: dòng `[N in / M out ...]` của lượt 2 phải có `N` lớn hơn lượt 1.

---

## 6. Trace — xem bên trong (lệnh hữu ích nhất khi debug)

```powershell
corepack pnpm trace "Say exactly: pong"              # cả hai tầng
corepack pnpm trace "Say exactly: pong" frames       # chỉ khung SSE thô
corepack pnpm trace "Read src/math.ts" events        # chỉ TurnEvent + tool call
```

Đọc output:
- `frames` = gateway gửi gì. So với `packages/providers/src/fixtures/captures.ts`.
- `events` = loop tiêu thụ gì. Thiếu `tool_use_delta` = tham số tool sẽ rỗng.
- `total frames: N` / `events: N  turns: N  stop: ...` / `usage: {...}` = dòng tổng kết.

### 6b. Ghi toàn bộ luồng ra file JSON

```powershell
# bật cho một lần chạy
$env:TRACE_FILE="trace.json"; corepack pnpm agent "Fix the bug in src/math.ts"; Remove-Item Env:\TRACE_FILE

# hoặc bật lâu dài: bỏ dấu # ở dòng TRACE_FILE trong .env
notepad .env

# xem kết quả (file luôn nằm ở repo root)
Get-Item trace.json | Select-Object Length
(Get-Content trace.json -Raw | ConvertFrom-Json).summary
```

`summary` (thêm ở Phase 2) trả lời nhanh bốn câu: chạy đường nào (`wire`), ai trả lời
(`answeredBy`), có phải chờ quota không (`retries`), và hỏng ở đâu nếu hỏng (`failure`).

Kiểm tra trace đang bật hay tắt — dòng đầu của mỗi lần chạy:

```
trace: off (set TRACE_FILE=trace.json in .env to enable)
trace: on -> E:\agentic-POC\trace.json
```

**Phase 3:** `turns[].tools[].result.durationMs` = tool đó chạy mất bao lâu.
Cùng với `request` của lượt, nó là dữ liệu để Phase 4/5 quyết định có nên chạy
tool song song không.

Chi tiết đầy đủ: `docs/phase1-trace-json.md`. Cách đọc code Phase 3 theo từng file:
`docs/phase3-code-walkthrough.md`.

---

## 6c. Đường non-streaming (`--complete`)

```powershell
# một phát
corepack pnpm agent --complete "Read src/math.ts and tell me what the bug is"

# hoặc đặt qua env, dùng cho cả REPL
$env:TURN_MODE="complete"; corepack pnpm agent "Read src/greet.ts"; Remove-Item Env:\TURN_MODE
```

Mặc định là `stream`. `--complete` xin cả lượt một lần: đường này đi qua
`normalizeCompletion` nên nó là cách duy nhất chạm vào phần dịch shape OpenAI. Xem lại bằng
`summary.wire` và `summary.answeredBy` trong trace.

---

## 6d. Retry khi gateway rate-limit

Gateway trả 503 bọc lỗi 429 kèm `retry-after`. Provider tự đợi rồi gọi lại; CLI in một dòng
mỗi lần chờ:

```
rate limited — HTTP 503, retrying in 8s (server asked for 27s) (attempt 2/2)
```

```powershell
# trần chờ mỗi lần thử (mặc định 300s), số lần thử (mặc định 4)
$env:RETRY_MAX_WAIT_S="8"; $env:RETRY_ATTEMPTS="2"
corepack pnpm agent "Say hi."
Remove-Item Env:\RETRY_MAX_WAIT_S, Env:\RETRY_ATTEMPTS

# hỏng nhanh thay vì đợi
$env:RETRY_MAX_WAIT_S="0"; corepack pnpm agent "Say hi."; Remove-Item Env:\RETRY_MAX_WAIT_S
```

Khi hết lượt thử, CLI in một dòng `run failed — ...` kèm gợi ý, không phải stack trace. Chi
tiết từng lần nằm trong `summary.retries` của trace.

---

## 7. Đổi model

```powershell
$env:MODEL="high"; corepack pnpm agent "Read src/greet.ts"; Remove-Item Env:\MODEL
$env:MODEL="ag/claude-sonnet-4-6"; corepack pnpm agent "Read src/greet.ts"; Remove-Item Env:\MODEL

# xem model đang nghĩ gì (chỉ combo như `high` mới có thinking)
$env:SHOW_THINKING="1"; corepack pnpm agent "Read src/greet.ts"; Remove-Item Env:\SHOW_THINKING
```

---

## 8. Xem file agent đã ghi

```powershell
ls sandbox                                    # liệt kê sandbox
Get-Content sandbox/fixtures-note.txt         # đọc một file
git status --short                            # KHÔNG thấy sandbox/ (bị gitignore)
git status --short --ignored | Select-String sandbox   # thấy nó
```

---

## 9. Git

```powershell
git log --oneline
git tag -l                    # phase-1, phase-2, phase-3 (phase-0 không có tag)
git status --short
```

---

## Thứ tự đề nghị cho lần đầu

```powershell
cd E:\agentic-POC
corepack pnpm install
corepack pnpm test
corepack pnpm sandbox:reset
cd sandbox; node --test; cd ..                 # thấy 1 pass / 2 fail
corepack pnpm trace "Read src/math.ts" events  # thấy tool call thật
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass"
cd sandbox; node --test; cd ..                 # thấy 3 pass
```