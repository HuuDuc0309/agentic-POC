# Phase 4 — Bức tranh lớn: agent nhớ được bao lâu

> Tài liệu này để **hiểu**, không để đọc code. Muốn đọc từng dòng:
> `docs/phase4-code-walkthrough.md`.

---

## 1. Phase 4 sửa đúng một vấn đề

Ba phase đầu mở rộng thứ agent **làm được** (action space). Phase 4 mở thứ khác:
agent **nhớ được bao lâu** (memory).

```
        Phase 1 ── Phase 2 ── Phase 3        Phase 4
        └──── action space ────┘             └─ memory ─┘
                    │                            │
          "agent gọi được tool gì?"     "agent mang theo bao nhiêu lịch sử?"
```

Vấn đề có thật, đo được: **mỗi lượt gửi lại toàn bộ hội thoại**.
Lượt 1 gửi 3 286 token, lượt 5 gửi 4 230. Hội thoại chỉ dài ra, không bao giờ ngắn lại.

Không có Phase 4 thì sau 30 lượt bạn trả tiền cho một request khổng lồ, và độ trễ
tăng dần. Đó là lý do cần "nén ký ức".

---

## 2. Một ý tưởng duy nhất

> Khi request sắp vượt ngân sách: **thay phần cũ bằng một bản ghi chú, giữ phần mới nguyên văn.**

```
TRƯỚC khi nén                          SAU khi nén
┌─────────────────────────┐            ┌─────────────────────────┐
│ user: sửa bug           │            │ user: 📝 BẢN GHI CHÚ    │
│ assistant: [tool_use]   │            │  "đã sửa src/math.ts,   │  ← model tự viết
│ user: [tool_result]     │  ────────► │   test 3/3 pass,        │
│ assistant: [tool_use]   │            │   còn dở: README"       │
│ user: [tool_result]     │            ├─────────────────────────┤
│ assistant: [tool_use]   │            │ assistant: [tool_use]   │  ← giữ nguyên
│ user: [tool_result]     │            │ user: [tool_result]     │
│ 7 message, 2 013 token  │            │ 3 message, 1 845 token  │
└─────────────────────────┘            └─────────────────────────┘
```

Phần cũ mất đi, nhưng **không mất thông tin** — nó được thay bằng bản tóm tắt.
Phần mới (đang làm việc) vẫn là text thật, nên model không phải tin ai cả.

---

## 3. Luồng dữ liệu: một lượt chạy

Điểm chèn duy nhất vào loop là chỗ này — **trước mỗi lần gọi model**:

```
AgentLoop.run()
│
│  session = [history..., "sửa bug giúp tôi"]
│
├─► vòng lặp ──────────────────────────────────────────────────────┐
│                                                                  │
│     ┌──────────────────────────────────────────────┐             │
│     │  session = context.prepare(session)          │  ◄── MỚI    │
│     │         ↓                                    │             │
│     │  nén? ──không──► session giữ nguyên          │             │
│     │         └─có───► session = [note, ...mới]    │             │
│     └──────────────────────────────────────────────┘             │
│                          │                                       │
│                          ▼                                       │
│            gửi { system, session, tools } ──► model              │
│                          │                                       │
│                          ▼                                       │
│            model trả lời + gọi tool                              │
│                          │                                       │
│                          ▼                                       │
│            session.push(assistant, tool_results)                 │
│                          │                                       │
└──────────────────────────┴──────────────► lặp lại               │
                                                                   │
   dừng khi model không gọi tool nữa ──────────────────────────────┘
                          │
                          ▼
              trả { messages: session, compactions: [...] }
                          │
                          ▼
            REPL: history = result.messages   ← PHẢI gán lại
```

**Hai điều dễ sai nhất trong sơ đồ này:**

| Chỗ | Nếu làm sai | Hậu quả |
|---|---|---|
| `session = prepare(...)` | Không gán lại | Lượt sau nén lại từ đầu → trả tiền hai lần, không bao giờ nhỏ đi |
| `history = result.messages` | REPL giữ bản cũ | Y như trên, mỗi lượt user |

---

## 4. Luồng thực hiện: bên trong `prepare()`

Trước khi nén, phải trả lời **4 câu hỏi theo thứ tự**. Câu nào "không" thì dừng,
ghi lý do, và **không nén**.

```
                  prepare(session)
                         │
                         ▼
              ┌──────────────────────┐
         ①   │ đã vượt ngân sách?   │──── chưa ──► DỪNG "trong ngân sách"
              └──────────────────────┘
                         │ rồi
                         ▼
              ┌──────────────────────┐
         ②   │ ngân sách > sàn?     │──── không ─► DỪNG "dưới mức không thể nén"
              └──────────────────────┘         (system + tool schema = 1 214)
                         │ rồi
                         ▼
              ┌──────────────────────┐
         ③   │ có chỗ cắt an toàn?  │──── không ─► DỪNG "không có chỗ cắt"
              └──────────────────────┘
                         │ có
                         ▼
                 gọi model viết note
                         │
              ┌──────────┴──────────┐
          lỗi │                     │ xong
              ▼                     ▼
        DỪNG "tóm tắt lỗi"   ┌──────────────────────┐
                            ④│ nén xong có NHỎ hơn? │── không ─► DỪNG "không nhỏ hơn"
                             └──────────────────────┘
                                        │ có
                                        ▼
                              ✅ NÉN — trả session mới
```

**Câu ② và ④ là hai câu mà bản đầu tiên của tôi thiếu.** Thiếu ② thì nén 18 lần
trong một lượt mà vẫn vượt ngân sách. Thiếu ④ thì nén làm request **to hơn**
(đo được 1 661 → 1 770 token).

---

## 5. "Chỗ cắt an toàn" là gì

`tool_use` và `tool_result` là một cặp dính nhau. Cắt sai chỗ → API trả 400.

```
[0] user: "sửa bug"          ✂️ cắt được   (user nói thật)
[1] assistant: [tool_use]
[2] user: [tool_result]      ✂️ KHÔNG       (là role "user" nhưng là kết quả tool)
[3] assistant: [tool_use]    ✂️ cắt được   (ngay sau tool_result → bỏ trọn cặp)
[4] user: [tool_result]      ✂️ KHÔNG
[5] assistant: "xong"
[6] user: "thêm test đi"     ✂️ cắt được   (user nói thật)
```

Có **hai** loại chỗ cắt, không phải một. Loại thứ hai (`[3]`) tồn tại vì một lượt
user dài — đúng hình dạng thật của agent — chỉ có **một** message user text. Thiếu
luật này thì nén **không bao giờ bắn giữa lượt**.

---

## 6. Một run thật: nén bắn hai lần

```
Lượt  msg  token   tool                     context
 1     1   3 286   list_files, read_file    1 239 ≤ 1 800
 2     3   3 507   read_file, read_file     1 461 ≤ 1 800
 3     5   3 806   edit_file                1 759 ≤ 1 800
 4     3   3 891   read_file, shell_exec    ✅ 2 013 → 1 845
 5     3   3 872   —                        ✅ 2 077 → 1 825
```

Đọc cột `msg`: `1 → 3 → 5 → 3 → 3`. Nó **không tăng mãi**. Đó là dấu hiệu duy
nhất trên màn hình cho biết memory đang hoạt động.

Kết quả cuối: `node --test` **3/3 pass**.

---

## 7. Ba câu phải nhớ

1. **Nén trước mỗi lần gọi model, không phải mỗi lượt user.** Request to nhất
   thường nằm giữa lượt, sau một chuỗi tool result.
2. **"Đã nén" ≠ "đã giúp".** Chỉ tin `tokensAfter < tokensBefore`. Không thì nó
   chỉ là một model call đắt tiền.
3. **Note là model viết, nên nó có thể sai.** Vì vậy phần mới luôn giữ nguyên
   văn, và note cũ phải được **viết lại**, không cộng dồn.

---

## 8. Cách tự kiểm tra

```powershell
$env:CONTEXT_MAX_TOKENS="1800"; $env:TRACE_FILE="trace.json"
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass"

# Lý do từng lượt — đọc như đặc tả
node -e "const t=require('./trace.json'); for (const x of t.turns) console.log(x.turn, x.context ? (x.context.compacted ? x.context.tokensBefore+' -> '+x.context.tokensAfter : x.context.reason) : '-')"

# Note thật model nhận được — đọc như người đọc bàn giao
node -e "const t=require('./trace.json'); const m=t.turns.at(-1).request.messages[0]; console.log(typeof m.content==='string'?m.content:JSON.stringify(m.content))"
```

Ngân sách **phải trên 1 214** (system + 6 tool schema). Dưới ngưỡng đó thì
compaction không thể giúp — và nó sẽ nói thẳng ra như vậy.