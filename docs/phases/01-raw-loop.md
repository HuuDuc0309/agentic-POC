# Phase 1 — Raw SSE loop

## Mục tiêu

Viết tay toàn bộ đường đi từ "gõ câu lệnh" đến "agent tự gọi tool và trả lời", không dùng
SDK: parse SSE, dựng event, lắp tool call, chạy vòng lặp. Kết thúc bằng một agent sửa được
bug trong `sandbox/` bằng 2 tool hardcode.

## Cái đã làm

| File | Vai trò |
|---|---|
| `packages/providers/src/sse.ts` | Bộ giải mã SSE: gom dòng, giữ phần dư, xử lý `\n`/`\r\n`/`\r` |
| `packages/providers/src/anthropic.ts` | Dịch frame Anthropic → `TurnEvent` |
| `packages/providers/src/nineRouter.ts` | `NineRouterProvider`: gọi HTTP, đọc stream, `countTokens` |
| `packages/providers/src/fake.ts` | `FakeProvider` cho test offline |
| `packages/providers/src/fixtures/captures.ts` | 5 fixture thật (đổi tên từ `sse.ts` để test chạy được) |
| `packages/core/src/loop.ts` | `AgentLoop`: vòng lặp, gom fragment, chạy tool, chống lặp vô hạn |
| `apps/cli/src/tools.ts` | `read_file`, `write_file` + path jail |
| `apps/cli/src/main.ts` | CLI: one-shot và REPL, giữ history |
| `apps/cli/src/tools.test.ts` | Test path jail + validation |

**Kiểm chứng:** `pnpm test` 41 test xanh, `pnpm typecheck` sạch, `pnpm lint` sạch.
Chạy thật: agent đọc `src/math.ts`, tự sửa, `node --test` trong sandbox ra 3/3 pass.

## Cái đã học

**1. TCP không tôn trọng ranh giới SSE.** Một `read()` có thể dừng giữa `data:` hoặc giữa
`\r` và `\n`. `SseDecoder` giữ `buffer` qua các lần `push`, và **luôn giữ lại một `\r` ở
cuối buffer** vì nó có thể là nửa đầu của `\r\n`. Hệ quả thực tế: test "chia 1 ký tự một"
cho ra kết quả y hệt test "đọc cả khối" — đó là cách chứng minh bộ đệm đúng.

**2. Multi-byte character có thể bị cắt đôi giữa hai chunk.** `TextDecoder` phải gọi với
`{ stream: true }`, và lần cuối phải gọi `decode()` không tham số để xả nốt. Thiếu một trong
hai là chữ tiếng Việt hoặc emoji bị hỏng, mà lỗi chỉ xuất hiện ngẫu nhiên.

**3. Frame kết thúc ở dòng trống, không phải ở mỗi `data:`.** Nhiều dòng `data:` trong cùng
một frame được nối bằng `\n` trước khi `JSON.parse`. Dòng bắt đầu bằng `:` là comment/keep-alive
và bị bỏ qua.

**4. `usage` chỉ có trên `message_delta`, không phải `message_start`.** `message_start` báo
`input_tokens: 0`. Nếu đọc usage ở đó, mọi con số đều là 0 và trace ở Phase 6 sẽ vô dụng.

**5. Fragment JSON phải được nối theo `index`, rồi parse khi block đóng.** Một lượt combo
có `thinking` ở index 0 và `tool_use` ở index 1 — nếu parse theo `blocks.length` thay vì
`index`, tham số của tool sẽ bị gắn nhầm. `loop.ts` giữ `Map<index, string>` vì lý do này.

**6. Tool không được phép làm sập lượt.** Tool throw, tool không tồn tại, JSON hỏng, path
thoát sandbox — tất cả đều thành `tool_result` với `is_error: true`. Model đọc lỗi và tự sửa.
Một tool sai không nên giết cả session.

**7. Tool phải validate tham số do model sinh.** `path: 42` là input có thể xảy ra. Validate
nằm **trong** `try` của tool để lỗi thành kết quả, không thành exception.

**8. Path jail cần kiểm `root + sep`, không phải `startsWith(root)`.** `/tmp/sandbox-evil`
bắt đầu bằng `/tmp/sandbox`; kiểm tra ngây thơ sẽ cho nó qua.

**9. Một vòng lặp agent cần phanh.** Model không bao giờ ngừng gọi tool là chuyện có thật.
`maxTurns` (mặc định 20) biến treo vô hạn thành `LoopLimitError` có thể bắt.

**10. REPL dùng `rl.question()` sẽ hỏng với stdin là pipe.** `question()` sau khi stdin EOF
ném `ERR_USE_AFTER_CLOSE`, và dòng thứ hai đã buffer bị mất. `for await (const line of rl)`
kết thúc sạch và xử lý được mọi dòng. Đây là bug tự gặp khi test, không phải đọc tài liệu ra.

## Câu hỏi Phase 0 đã có đáp án

| Câu hỏi | Kết quả đo |
|---|---|
| `thinking` block có `content_block_stop` không? | **Có.** Cả fixture và request thật đều có. Nhưng parser không giả định điều đó: `message_stop` là lưới an toàn phát `stop` nếu thiếu `message_delta`. |
| 9router có bảo toàn `tool_use.id` qua lượt sau không? | **Có.** Gửi lại đúng `toolu_vrtx_...` kèm `tool_result` và model chấp nhận. |
| `count_tokens` trên combo trả gì? | **Có endpoint thật**, trả `{"input_tokens":3}` cho cả `high` và `ag/claude-sonnet-4-6`. Vẫn giữ fallback `chars/4` vì combo có thể không có upstream ổn định. |
| Combo `high` có thật sự phát `usage: 0` không? | **Lần này không** — trả `2561/58`. Nghĩa là hành vi phụ thuộc upstream đang được route tới, không cố định. Củng cố quyết định: không tin số tuyệt đối, luôn giữ cờ `estimated`. |

## Cái còn bí ẩn

- **`stream: false` + tools (hình dạng OpenAI).** Fixture đã có nhưng Phase 1 chỉ đi đường
  streaming. `NON_STREAM_OPENAI_SHAPE` vẫn chưa có adapter — Phase 2.
- **Retry/backoff khi gateway trả 429 hoặc 5xx.** Hiện request lỗi là throw ngay. Chưa biết
  gateway có `Retry-After` không, và có nên retry giữa stream (đã tiêu token) hay không.
- **`thinking` có nên được gửi lại trong history không?** Hiện ta giữ nguyên. Anthropic thật
  yêu cầu gửi lại block thinking kèm signature khi dùng extended thinking; 9router có kiểm
  tra không thì chưa thử với lượt dài.
- **Model có gọi 2 tool song song thật không?** Test dựng tay thì đúng, nhưng chưa quan sát
  một lượt thật có 2 `tool_use` block. Cần thử trước Phase 7 (MCP thường gọi song song).
- **Token ước lượng lệch bao nhiêu?** `roughTokenEstimate` đếm cả JSON của tools, có thể
  phóng đại. Phase 4 sẽ so với `count_tokens` thật.

## Lệnh demo

```powershell
corepack pnpm install          # pnpm không có trên PATH, dùng corepack
corepack pnpm test             # 41 test, offline
corepack pnpm typecheck
corepack pnpm lint

# Agent một phát: đọc file
corepack pnpm agent "Read src/math.ts and tell me what the bug is"

# Agent sửa bug thật
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass"
cd sandbox; node --test; cd ..   # 3/3 pass

# REPL nhiều lượt (history được giữ; token lượt 2 lớn hơn lượt 1)
"Read src/math.ts`nNow fix it`n/exit" | corepack pnpm agent

# Model combo khác
$env:MODEL="high"; corepack pnpm agent "Read src/greet.ts"
```

> Ghi chú môi trường: `corepack enable` thất bại vì `C:\Program Files\nodejs` cần quyền
> admin. Dùng `corepack pnpm ...` là đủ, không cần bật shim.