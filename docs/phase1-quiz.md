# Bài kiểm tra Phase 1 — bạn hiểu đến đâu?

> **Cách làm:** trả lời trực tiếp vào file này (hoặc dán câu trả lời vào chat).
> Không cần đúng chữ, cần đúng ý. Đáp án không có trong file — tôi chấm sau khi bạn nộp.
>
> **Tổng: 100 điểm.** Cấu trúc bám theo deliverable của Phase 1 trong roadmap:
> *"`pnpm agent "..."` answers by calling 2 hardcoded tools"*.

| Phần | Nội dung | Điểm |
|---|---|---|
| A | Trắc nghiệm — khái niệm cốt lõi | 30 (15 × 2) |
| B | Giải thích flow | 30 (3 × 10) |
| C | Tìm lỗi trong code | 24 (4 × 6) |
| D | Thực hành: thêm tool | 16 |

**Thang điểm:** 90+ xuất sắc · 75–89 tốt · 60–74 đủ để sang Phase 2 · <60 cần ôn lại.

---

## Phần A — Trắc nghiệm (30 điểm)

Chọn **một** đáp án. Ghi `A1: b` ...

**A1.** Trong `AgentLoop.run`, loop tiếp tục lặp khi nào?

- a) `stopReason === "end_turn"`
- b) `stopReason === "tool_use"` **và** có ít nhất một tool call
- c) `toolCalls.length > 0`, bất kể `stopReason`
- d) `turns < maxTurns`

**A2.** `tool_result` nằm trong message có `role` gì?

- a) `assistant`
- b) `tool`
- c) `user`
- d) `system`

**A3.** Số token thật (`usage`) đến từ loại frame nào?

- a) `message_start`
- b) `content_block_stop`
- c) `message_delta`
- d) `message_stop`

**A4.** Tham số của tool đến dưới dạng nào?

- a) Một object JSON hoàn chỉnh ngay trong `content_block_start`
- b) Nhiều mảnh `partial_json`, phải nối lại rồi mới `JSON.parse`
- c) Parse được ngay từng mảnh rồi ghép object
- d) Không cần parse, dùng chuỗi thô

**A5.** Vì sao `SseDecoder.extractLine` phải giữ lại một `\r` nằm ở cuối buffer?

- a) Để in đúng trên terminal Windows
- b) Vì nó có thể là nửa đầu của `\r\n`, chưa biết chắc
- c) Vì SSE spec yêu cầu luôn giữ
- d) Để không mất dòng cuối cùng

**A6.** Một tool ném exception trong `execute`. Loop phản ứng thế nào?

- a) Ném lỗi ra CLI, kết thúc chương trình
- b) Dừng loop, trả `LoopResult` rỗng
- c) Đóng gói thành `tool_result` với `is_error: true` rồi tiếp tục
- d) Chạy lại tool lần hai

**A7.** Kiểm tra path jail đúng là kiểm gì?

- a) `target.startsWith(root)`
- b) `target.startsWith(root + sep)`
- c) `target.includes("..")`
- d) `resolve(target) === root`

**A8.** `maxTurns` đếm cái gì?

- a) Số lần gọi tool
- b) Số lần gọi provider (mỗi lượt hỏi model)
- c) Số message trong conversation
- d) Số giây chạy

**A9.** Vì sao `packages/core` không được import `@ai-agent/providers`?

- a) Để build nhanh hơn
- b) Để test loop offline, không phụ thuộc mạng và API key
- c) Vì sẽ tạo vòng import
- d) Vì package.json không khai báo

**A10.** `thinking_delta` được xử lý thế nào trong loop?

- a) Bị bỏ hoàn toàn, không lưu
- b) Được lưu thành block `thinking` trong message, nhưng không vào text cuối
- c) Được in ra màn hình luôn
- d) Được gửi lại cho model ở lượt sau

**A11.** Stream kết thúc mà upstream không gửi `message_delta`. Chuyện gì xảy ra?

- a) Loop treo mãi
- b) Throw lỗi
- c) Vẫn có `stop` event, nhờ lưới an toàn ở `message_stop` / cuối generator
- d) Trả về text rỗng và dừng

**A12.** `onEvent` trong `LoopOptions` dùng để làm gì?

- a) Ghi log ra file
- b) Cho caller in text **ngay khi nó đến**, trước khi lượt kết thúc
- c) Chặn tool trước khi chạy
- d) Đếm token

**A13.** Mảng `history` truyền vào `run` có bị sửa không?

- a) Có, loop `push` trực tiếp vào nó
- b) Không, loop copy ra mảng mới rồi mới thêm
- c) Tùy trường hợp
- d) Chỉ bị sửa khi có lỗi

**A14.** Hai `tool_use` trong **cùng một lượt** được thực thi thế nào?

- a) Song song bằng `Promise.all`
- b) Tuần tự, `await` trong vòng `for`
- c) Thứ tự ngẫu nhiên
- d) Chỉ cái đầu tiên được chạy

**A15.** `stop_reason` có giá trị lạ (không thuộc 4 loại đã biết) được map thành gì?

- a) `"tool_use"`
- b) `"end_turn"`
- c) `"other"`
- d) Throw lỗi

**Trả lời:**
```
A1:
A2:
A3:
A4:
A5:
A6:
A7:
A8:
A9:
A10:
A11:
A12:
A13:
A14:
A15:
```

---

## Phần B — Giải thích flow (30 điểm)

**B1 (10đ).** Kể lại đường đi từ lúc gõ `pnpm agent "..."` đến khi in ra câu trả lời cuối.
Nêu **ít nhất 6 chặng** và **tên file** của mỗi chặng. Không cần dán code.

```
(trả lời ở đây)
```

**B2 (10đ).** Giả sử lượt 1 model gọi `read_file {"path":"src/math.ts"}`.

- Lượt 2 gửi đi bao nhiêu message? Mỗi message chứa gì (role + nội dung chính)?
- Vì sao `tool_result` lại nằm trong message `role: "user"` chứ không phải role khác?

```
(trả lời ở đây)
```

**B3 (10đ).** Vì sao tham số tool phải ghép theo `index` của block, chứ không theo thứ tự
tool xuất hiện? Cho một tình huống cụ thể mà cách làm sai sẽ cho kết quả sai.

```
(trả lời ở đây)
```

---

## Phần C — Tìm lỗi (24 điểm, mỗi câu 6đ)

Mỗi đoạn dưới đây là một phiên bản **sai** của code hiện tại. Nêu: **(1) hậu quả**,
**(2) sửa thế nào**.

**C1.** Trong `applyEvent`, xử lý `tool_use_delta`:
```ts
case "tool_use_delta": {
  const block = draft.blocks.find((b) => b.type === "tool_use");
  if (block?.type === "tool_use") block.input = JSON.parse(event.partialJson);
  return;
}
```

```
(trả lời ở đây)
```

**C2.** Trong `apps/cli/src/tools.ts`:
```ts
const root = resolve(cwd);
const target = resolve(root, path);
if (!target.startsWith(root)) throw new Error("path escapes the sandbox");
return target;
```

```
(trả lời ở đây)
```

**C3.** Trong `loop.run`, điều kiện dừng:
```ts
if (stopReason !== "tool_use") {
  return { messages, text: textOfLast(messages), stopReason, turns, usage };
}
```

```
(trả lời ở đây)
```

**C4.** Trong `runTool`, thay vì đóng gói lỗi:
```ts
const result = await tool.execute(call.input, context);  // không try/catch
return { type: "tool_result", tool_use_id: call.id, content: result.content };
```

```
(trả lời ở đây)
```

---

## Phần D — Thực hành (16 điểm)

Thêm một tool thứ ba tên `list_files`, nhận `{ path: string }`, trả về **tên các file**
(nếu có thể thì kèm kích thước) trong thư mục đó, **không đệ quy**.

Trả lời (không cần code đầy đủ, nhưng phải nêu đúng các điểm):

**D1 (4đ).** Phải sửa những file nào? Có cần chạm `packages/core` không? Vì sao?

**D2 (4đ).** `inputSchema` (JSON Schema) viết thế nào?

**D3 (4đ).** Path jail áp dụng ra sao? Có gì khác `read_file` không?

**D4 (4đ).** Cần thêm test gì để chứng minh tool này không phá ranh giới sandbox?

```
(trả lời ở đây)
```

---

## Phần E — Tự đánh giá (không tính điểm)

Trả lời thật, dùng để tôi biết chỗ nào bạn cần đọc lại:

- Chỗ nào bạn **chắc chắn** hiểu nhất?
- Chỗ nào bạn **đoán** trong phần A?
- Bạn đã từng chạy `pnpm trace` hoặc bật `TRACE_FILE` chưa?

---

## Cách tôi chấm

- Phần A: mỗi câu đúng 2đ, không trừ câu sai.
- Phần B: chấm theo **ý đủ**, không theo chữ. Thiếu file/chặng nào trừ điểm chặng đó.
- Phần C: mỗi câu cần đủ cả **hậu quả** và **cách sửa** mới được điểm tối đa.
- Phần D: chấm theo 4 tiêu chí trên.
- Sau khi chấm, tôi sẽ chỉ ra **chính xác file/dòng** cho mỗi câu bạn sai, và gợi ý đọc lại
  phần nào trong `docs/phase1-architecture.md` hoặc `docs/phase1-trace-walkthrough.md`.

Nộp khi sẵn sàng — không cần làm hết cùng lúc.