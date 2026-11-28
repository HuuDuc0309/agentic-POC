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
corepack pnpm test          # 123 test xanh
corepack pnpm typecheck     # không in gì = OK
corepack pnpm lint          # "Checked 66 files ... No fixes applied"
```

Chạy một file test cụ thể:

```powershell
npx vitest run packages/providers/src/sse.test.ts
npx vitest run packages/core/src/loop.test.ts
npx vitest run packages/providers/src/nineRouter.test.ts   # retry + cả hai shape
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

Chi tiết đầy đủ: `docs/phase1-trace-json.md`.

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
git tag -l                    # phase-1, phase-2 (phase-0 không có tag)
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