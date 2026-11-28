# Đáp án Phase 1 Quiz

> ⚠️ **File này là đáp án.** Nếu bạn muốn thật sự đo mức hiểu, trả lời `phase1-quiz.md` trước
> rồi mới mở file này. Mọi đáp án dưới đây đều đối chiếu với source code hiện tại, kèm
> `file:dòng`.

> **Ghi chú về chất lượng đề:** đáp án phần A tập trung vào `b` và `c` (10 câu `b`,
> 5 câu `c`, không có `a`/`d`). Đề bị lệch — đoán mò vẫn đúng ~50%. Nếu muốn dùng để tự kiểm
> tra thật, nói tôi trộn lại thứ tự lựa chọn.

---

## Phần A — Trắc nghiệm (30 điểm)

| Câu | Đáp án | Vì sao | Nơi trong code |
|---|---|---|---|
| A1 | **b** | Loop tiếp tục khi `stopReason === "tool_use"` **và** có tool call. Code viết ngược lại: dừng khi `stopReason !== "tool_use" \|\| toolCalls.length === 0`. | `loop.ts:220` |
| A2 | **c** | `tool_result` đi trong `role: "user"` — quy ước Anthropic API, `TurnMessage` không có role `"tool"`. | `loop.ts:235`, `messages.ts:12` |
| A3 | **c** | `usage` chỉ có trên `message_delta`. `message_start` báo `input_tokens: 0`. | `anthropic.ts:115-125` |
| A4 | **b** | Nhiều `input_json_delta` phải nối rồi mới parse. Parse từng mảnh thì mảnh đầu `'{"path":'` không hợp lệ. | `loop.ts:108-114`, `loop.ts:122` |
| A5 | **b** | `\r` ở cuối buffer có thể là nửa đầu của `\r\n`; cắt ngay sẽ sai trên server dùng CRLF. | `sse.ts:86` |
| A6 | **c** | `try/catch` bọc `execute`, biến exception thành `tool_result` với `is_error: true`. | `loop.ts:266-280` |
| A7 | **b** | `startsWith(root + sep)` — thiếu `+ sep` thì `/tmp/sandbox-evil` lọt qua. | `tools.ts:21` |
| A8 | **b** | `turns += 1` mỗi vòng `while`, mỗi vòng là một lần gọi `provider.streamTurn`. | `loop.ts:183-184` |
| A9 | **b** | Để test loop offline, không cần mạng/API key. Nếu `core` import `providers`, test suite phụ thuộc mạng. | `loop.test.ts:6-11` (fake nằm trong file test) |
| A10 | **b** | `applyEvent` tạo block `thinking` trong message; `textOfLast` chỉ lọc `type === "text"` nên thinking không vào output. | `loop.ts:96-101`, `loop.ts:298-306` |
| A11 | **c** | `anthropic.ts` giữ `sawStop`; nếu thiếu `message_delta`, `message_stop` (và cuối generator) phát `stop: "other"`. | `anthropic.ts:132-140` |
| A12 | **b** | Callback cho caller in text ngay khi đến; loop vẫn giữ quyền điều khiển nhịp (generator không làm được vì phải chờ tool). | `loop.ts:11-13` (comment), `loop.ts:211` |
| A13 | **b** | `const messages = [...history, {...}]` — copy, không sửa mảng gốc. | `loop.ts:162`; test: `loop.test.ts` "the caller's history array is not mutated" |
| A14 | **b** | `for (const call of toolCalls) results.push(await this.runTool(...))` — tuần tự. | `loop.ts:232-234` |
| A15 | **c** | `stopReasonOf` map mọi giá trị lạ về `"other"`; vì `"other" !== "tool_use"` nên loop dừng — fail-safe. | `anthropic.ts:29-41` |

**Tự chấm:** mỗi câu đúng 2đ.

---

## Phần B — Giải thích flow (30 điểm)

### B1 (10đ) — Sáu chặng

```
1. apps/cli/src/main.ts        main()          đọc env, ensureSandbox(), dựng provider + loop
2. packages/core/src/loop.ts   AgentLoop.run   messages = history + câu mới; toolSpecs
3. packages/providers/src/nineRouter.ts  streamTurn
                                               dựng body, POST /v1/messages
4. packages/providers/src/sse.ts         readBody + parseSseStream
                                               bytes → text → SseFrame
5. packages/providers/src/anthropic.ts   anthropicEvents
                                               SseFrame → TurnEvent
6. packages/core/src/loop.ts   applyEvent / finalizeToolInputs / runTool
                                               event → block → chạy tool → lặp
```

Điểm chấm: mỗi chặng đúng tên file + đúng việc = 1,67đ. Thiếu tầng `sse` hoặc `anthropic`
thì mất 2 chặng — đây là chỗ hay bị gộp nhầm thành một.

Câu trả lời đủ ý cần nêu thêm: **loop lặp lại từ chặng 2** sau khi chạy tool, và **dừng ở
`loop.ts:220`**.

### B2 (10đ) — Lượt 2 gửi gì

**3 message:**

| # | role | Nội dung |
|---|---|---|
| 0 | `user` | "Read src/math.ts and tell me the bug" |
| 1 | `assistant` | `[text block]` "I'll read the file first." + `[tool_use]` id=`call_...`, name=`read_file`, input=`{"path":"src/math.ts"}` |
| 2 | `user` | `[tool_result]` tool_use_id khớp id trên, content = nội dung file |

**Vì sao `role: "user"`:** đó là quy ước của Anthropic Messages API — model đóng vai assistant,
còn kết quả tool là thông tin do phía người dùng cung cấp. Type `TurnMessage` chỉ cho
`"user" | "assistant"` (`messages.ts:12`), đúng như wire format, không có role `"tool"`.

Điểm chấm: 4đ cho 3 message đúng nội dung · 3đ cho việc `tool_use_id` khớp (phải nêu) ·
3đ cho lý do role.

### B3 (10đ) — Vì sao ghép theo `index`

Block **không** đến theo kiểu "mỗi thứ một loại". Trong một lượt, provider đánh `index`
tăng dần **xuyên qua mọi loại block**. Fixture combo (`fixtures/captures.ts`,
`SSE_COMBO_THINKING`) là ví dụ thật:

```
index 0: thinking   (model tự phát, không ai xin)
index 1: tool_use   read_file
```

**Tình huống sai cụ thể:** nếu ghép theo "tool xuất hiện thứ mấy" hoặc theo
`blocks.length`, khi có hai tool và một thinking xen giữa:

```
index 0: thinking
index 1: tool_use A  →  fragments cho A
index 2: tool_use B  →  fragments cho B
```

Cách sai thường gặp: dùng `draft.blocks.at(-1)` hoặc đếm `blocks.length` để tìm block đang
mở. Với thinking ở index 0, `blocks.length` = 1 khi tool A bắt đầu, nên fragments của A sẽ
được gán vào offset lệch một — tham số của B chui vào A. Kết quả: `read_file` nhận
`{"path": <đường dẫn của file B>}`. Model đọc file sai, không báo lỗi, và bạn debug rất lâu
vì mọi thứ "trông có vẻ chạy".

Điểm chấm: 5đ nêu đúng "index xuyên qua mọi loại block / có thinking xen giữa" ·
5đ cho ví dụ cụ thể gây hậu quả sai tham số.

---

## Phần C — Tìm lỗi (24đ)

### C1 — Parse từng fragment + tìm block theo `type`

**(1) Hậu quả:** hai lỗi chồng nhau.

- `JSON.parse(event.partialJson)` trên một fragment **luôn throw** với hầu hết fragment:
  `'{"path":'` không phải JSON hợp lệ. Exception nổi ra khỏi `applyEvent` → cả lượt chết.
- `.find(b => b.type === "tool_use")` luôn trả **block đầu tiên**, nên khi có 2 tool call,
  cả hai ghi đè lên A. B bị bỏ qua, A nhận tham số của B.

**(2) Sửa:** cộng dồn vào `Map<index, string>`, parse **một lần** trong `finalizeToolInputs`:

```ts
case "tool_use_delta":
  draft.jsonByIndex.set(event.index, (draft.jsonByIndex.get(event.index) ?? "") + event.partialJson);
```

rồi `JSON.parse` sau khi stream xong (`loop.ts:122-142`).

**Điểm:** 3đ hậu quả (nêu được cả hai lỗi thì trọn) · 3đ cách sửa.

### C2 — `startsWith(root)` thiếu `sep`

**(1) Hậu quả:** path jail bị vượt. `resolve("/tmp/sandbox", "../sandbox-evil/x")` =
`/tmp/sandbox-evil/x`, và chuỗi đó **bắt đầu bằng** `/tmp/sandbox` → lọt qua. Model có thể
đọc/ghi thư mục anh em ngoài sandbox.

**(2) Sửa:**

```ts
if (target !== root && !target.startsWith(root + sep)) throw ...
```

Lưu ý phải giữ nhánh `target !== root`, nếu không thì `resolveInside(root, ".")` bị từ chối
nhầm (root không bắt đầu bằng `root + sep`).

**Điểm:** 3đ hậu quả (nêu được ví dụ `sandbox-evil` là trọn) · 3đ cách sửa (có nhắc nhánh
`=== root` thì cộng thêm).

### C3 — Bỏ vế `toolCalls.length === 0`

**(1) Hậu quả:** nếu model trả `stop_reason: "tool_use"` nhưng **không kèm block tool_use
nào**, loop không dừng, không chạy tool, `messages` không thêm gì, rồi lặp lại gửi **đúng
payload cũ**. Nó quay vòng tới `maxTurns` (20) rồi mới ném `LoopLimitError` — 20 request
giống hệt nhau, tốn tiền, và thông báo lỗi gây hiểu nhầm ("chạm maxTurns" chứ không phải
"provider trả stop_reason vô lý").

Đây không phải giả thuyết: `anthropic.ts:132-140` là lưới an toàn cho upstream bỏ
`message_delta`, và một upstream lạ có thể trả `stop_reason: "tool_use"` với `content` rỗng.

**(2) Sửa:** giữ nguyên điều kiện gốc

```ts
if (stopReason !== "tool_use" || toolCalls.length === 0) return ...
```

**Điểm:** 4đ hậu quả (nêu "lặp lại payload cũ 20 lần") · 2đ cách sửa.

### C4 — Không `try/catch` quanh `execute`

**(1) Hậu quả:** ba đường hỏng:

- Tool throw (ví dụ `readFile` gặp `ENOENT` khi path không tồn tại và tool không tự bắt) →
  exception nổi ra `loop.run` → **cả session chết**, không phải chỉ lượt đó.
- Model sai tên tool → `tool.execute` là `undefined` → `TypeError`.
- Mất luôn khả năng tự phục hồi: model không bao giờ biết mình sai gì, vì không có
  `tool_result` nào được gửi lại.

**(2) Sửa:** giữ cả hai nhánh như code hiện tại — `toolsByName.get()` trả `undefined` thì
trả `Unknown tool ... Available: ...`, còn `execute` bọc `try/catch` và trả
`Tool "x" threw: <message>` với `is_error: true` (`loop.ts:250-284`).

**Điểm:** 3đ hậu quả · 3đ cách sửa.

---

## Phần D — Thêm tool `list_files` (16đ)

### D1 (4đ) — File cần sửa

| File | Sửa gì |
|---|---|
| `apps/cli/src/tools.ts` | thêm `export function listFilesTool(): Tool` |
| `apps/cli/src/main.ts` | `tools: [readFileTool(), writeFileTool(), listFilesTool()]` |
| `apps/cli/src/tools.test.ts` | thêm test (không bắt buộc để chạy, nhưng nên) |

**Không chạm `packages/core`.** Đó chính là bài học của ranh giới: loop nhận `Tool[]` qua
`LoopOptions.tools` và tra theo `name` trong `toolsByName`. Nó không biết tool nào tồn tại.
Nếu phải sửa `core` để thêm tool, ranh giới đã rò.

### D2 (4đ) — `inputSchema`

```json
{
  "type": "object",
  "properties": {
    "path": {
      "type": "string",
      "description": "Relative directory path, e.g. src. Use \".\" for the sandbox root."
    }
  },
  "required": ["path"]
}
```

Điểm chấm: 2đ đúng cấu trúc JSON Schema (`type`, `properties`, `required`) · 2đ có
`description` rõ — vì model đọc mô tả để biết khi nào gọi và truyền gì. Thiếu `description`
là mất điểm dù schema đúng.

### D3 (4đ) — Path jail

**Giống `read_file`:** dùng chung `resolveInside(ctx.cwd, path)`. Không viết lại, không tự
nối chuỗi.

**Khác biệt cần nêu:** `resolveInside` là kiểm tra **lexical** (`path.resolve`), không phải
`fs.realpath`. Nghĩa là một **symlink** nằm trong sandbox trỏ ra ngoài sẽ **lọt qua** kiểm
tra này — `resolve` không theo symlink. `read_file` hiện cũng có lỗ hổng tương tự. Với
`list_files` rủi ro thấp hơn (chỉ đọc tên), nhưng nếu tool mới ghi file hoặc đệ quy thì
phải thêm `realpath` + kiểm lại.

Ngoài ra: `readdir` nên bỏ qua entry không đọc được thay vì để nó làm hỏng cả lượt.

Điểm chấm: 2đ dùng chung `resolveInside` · 2đ nêu được giới hạn symlink hoặc cách xử lý
entry lỗi.

### D4 (4đ) — Test cần thêm

Ít nhất ba ca, mỗi ca phải khẳng định **không** đọc ra ngoài:

1. `path: "../.."` → `isError: true`, message chứa "escapes the sandbox".
2. `path: "C:/Windows"` (hoặc `/etc`) → bị từ chối.
3. `path` không phải string (`42`, `null`) → `isError: true` với "missing required string
   field", **không** throw ra ngoài.

Ca thứ tư đáng có (và hiện sẽ **fail**): tạo symlink trong `sandbox/` trỏ ra ngoài, gọi
`list_files` → phải bị chặn. Viết ca này là cách phát hiện giới hạn ở D3.

Điểm chấm: 3đ cho ba ca đầu · 1đ cho ca symlink (hoặc nêu lý do tại sao chưa làm được).

---

## Phần E — Không chấm điểm

Nhưng nếu bạn trả lời "chưa từng chạy `pnpm trace`", tôi khuyên làm ngay — đọc code mà không
xem dữ liệu thật thì phần B và C rất dễ hiểu sai. Một lệnh:

```powershell
corepack pnpm trace "Read src/math.ts" events
```

---

## Bảng quy đổi

| Điểm | Ý nghĩa | Nên làm gì |
|---|---|---|
| 90–100 | Hiểu sâu, tự viết được agent | Sang Phase 2 |
| 75–89 | Tốt, còn lỗ hổng nhỏ | Đọc lại phần sai, rồi sang Phase 2 |
| 60–74 | Đủ nền để tiếp | Ôn C1/C3 trước — đó là lỗi tinh vi nhất |
| < 60 | Còn lẫn giữa "model" và "chương trình" | Đọc `docs/phase1-trace-walkthrough.md` Phần 9 (ba hiểu lầm) |

Phần nào sai nhiều nhất, đọc lại tương ứng:

| Sai phần | Đọc lại |
|---|---|
| A1, A6, A11, C3, C4 | `docs/phase1-architecture.md` Phần 6 (loop) + Phần 2.3 (đường lỗi tool) |
| A2, A13, B2 | cùng file, Phần 3 (context) + Phần 5 (tool result) |
| A4, A5, A10, A11, B3, C1 | `docs/phase1-code-walkthrough.md` Phần 4.1–4.2 |
| A7, C2, D3, D4 | `docs/phase1-architecture.md` Phần 4.4 + `apps/cli/src/tools.ts` |
| B1, A9, D1 | cùng file, Phần 0 (bản đồ file) và Phần 9.2 (bốn chỗ mở rộng) |