# Phase 4 — Context + compaction

## Mục tiêu

Phase 1–3 mở rộng **action space** — agent làm được gì. Phase 4 là trục thứ hai:
**memory** — agent nhớ được bao lâu, và khi không mang nổi thì bỏ gì.

Cụ thể:

- `ContextManager` — một interface ở `core`, `@ai-agent/context` cài đặt. Cùng
  kiểu ranh giới như `Tool` ở Phase 3.
- Đo token trước mỗi lần gọi provider, và **ghi lại con số đó đến từ đâu**.
- Nén: thay phần cũ của hội thoại bằng một note do model tự viết, giữ nguyên phần mới.
- Trả lời được: nén có thật sự làm **nhỏ** request không, hay chỉ là "đã nén".
- Deliverable: `CONTEXT_MAX_TOKENS=1800` + một prompt sửa bug → trace có
  `compacted: true` với `tokensAfter < tokensBefore`, và sandbox vẫn 3/3 pass.

Ràng buộc giữ nguyên: **chỉ dùng combo `high`**.

## Cái đã học

**1. Context không bị chặn bởi giới hạn model — nó bị chặn bởi ngân sách bạn đặt.**
Đo trên repo 3 file: lượt 1 là 3 286 token, lượt 5 là 4 230. Một session 30 lượt
cỡ 12k token, không gần context window. Nghĩa là compaction ở đây **không phải**
để tránh lỗi 400; nó là để giữ chi phí và độ trễ. Hai mục tiêu đó dẫn tới hai
thiết kế khác nhau, và phải nói rõ mình đang nhắm cái nào.

**2. Số "đã đo" và số "đã ước lượng" không được lẫn.** `countTokens` của gateway
là một HTTP round trip. Loop hỏi context manager **trước mỗi** lần gọi provider,
nên nối thẳng counter vào là gấp đôi số request — trả một round trip mạng để
quyết định có tiết kiệm token hay không. Đo được: `roughTokenEstimate` lệch thấp
một khoảng **gần như hằng số ~2 000 token** (lượt 1: 1 243 ước lượng vs 3 286 thật;
lượt 2: 1 463 vs 3 505; lượt 3: 1 856 vs 3 898; lượt 5: 2 187 vs 4 230). Hằng số
thì không làm đổi việc *có vượt ngưỡng hay không*, trừ khi ngưỡng đặt đúng sát
biên. Nên mặc định là ước lượng, `CONTEXT_REMOTE_COUNT=1` khi cần hiệu chuẩn, và
`report.tokenSource` luôn nói rõ là cái nào.

**3. Cắt hội thoại là chỗ duy nhất làm hỏng được một run — và "an toàn" có hai
nghĩa khác nhau.** `tool_use` và `tool_result` là một cặp; cắt sai chỗ thì API
trả 400. Nhưng chỗ cắt an toàn **không chỉ** là "user message dạng chuỗi":
- user text → an toàn (bắt đầu một request thật);
- assistant ngay sau `tool_result` → **cũng an toàn** (bỏ trọn cả cặp).

Thiếu luật thứ hai thì một lượt user dài (một prompt, 6 tool call — đúng hình
dạng thật của agent) **không có chỗ nào để cắt**, nên "nén trước mỗi lần gọi"
không bao giờ bắn giữa lượt. Đo được: 5 lần gọi provider, 5 lần báo
`no safe cut point`, 0 lần nén.

**4. Gộp note vào message là chỗ sinh ra hội thoại không hợp lệ.** Khi cắt ở
assistant có `tool_use` mà vẫn gộp note thành string thì **block `tool_use` biến
mất**, để lại `tool_result` mồ côi. Test bắt được. Luật đúng: head là text thì
gộp; head có `tool_use` thì note là message `user` riêng, đứng **trước** head,
và head giữ nguyên mọi block.

**5. Nén phải ghi đè state, không chỉ ghi đè request.** Loop gọi manager trước
mỗi lần gọi provider nhưng phải gán lại `session`. Không gán lại thì lần sau lại
nén từ lịch sử đầy → trả tiền cho summary hai lần và **không bao giờ nhỏ đi**.
Đây là bug đầu tiên test của loop bắt được.

**6. "Đã nén" ≠ "đã nhỏ hơn".** Hai cái bẫy đo được trên chính bản cài đặt đầu:
- **Nén khi không thể thắng.** `system` + 6 tool schema ≈ **1 214 token** là sàn
  không thể bỏ. Ngân sách 900 < sàn → nén 18 lần trong **một** lượt, mỗi lần tốn
  một model call, và lần nào cũng vẫn vượt ngân sách. Đây là chỗ phân biệt một
  tính năng với một tính năng có ích. Sửa: có sàn thì dừng, nói rõ lý do.
- **Nén làm phình.** Note là output của model; một note dài trên một round trip
  ngắn có thể **đắt hơn** hai message nó thay. Đo được 1 661 → 1 770 token. Sửa:
  nếu `tokensAfter >= tokensBefore` thì **bỏ**, giữ nguyên lịch sử.
- **Nén chồng chất.** Pin note cũ rồi cộng note mới tạo ra hai note mâu thuẫn
  ("no modifications made" ở trên, "# Handover note … edited src/math.ts" ở dưới),
  và model đi đọc lại `src/math.ts` 13 lần để biết cái nào đúng. Sửa: note cũ được
  đưa vào **làm input để viết lại**, kết quả là **một** note duy nhất.

**7. Summary là model viết, nên nó có thể sai — và nó thay bằng chứng bằng lời kể.**
Nên: giữ phần đuôi nguyên văn (model còn `tool_result` thật), prompt đòi chi
tiết cụ thể (path, lệnh, đếm test, exit code, việc còn dở), và cấm chép
`thinking`. Một summary nói "agent đã sửa bug" là nợ; "edited src/math.ts,
`node --test` → 3/3 pass" là tài sản.

**8. Summary lỗi không được giết lượt.** Rate limit là chuyện có thật (Phase 2
đã chứng minh: 503 bọc 429). Nếu model call tóm tắt hỏng thì gửi nguyên hội
thoại và **nói ra**; context phình là vấn đề chi phí, session chết là vấn đề sản
phẩm. Điều **không** được nuốt: manager ném lỗi vì bug của caller — cái đó phải
nổi lên.

**9. Ranh giới package giống hệt Phase 3.** `core` giữ `ContextManager`; package
`@ai-agent/context` giữ ngưỡng, luật cắt, prompt tóm tắt. `@ai-agent/context`
**không** import provider — nó nhận một hàm `Summarize`. Vì vậy mọi luật ở trên
test được offline, và tool MCP ở Phase 7 thừa hưởng nguyên.

**10. Đo thật (2026-11-29, chỉ `high`, `CONTEXT_MAX_TOKENS=1800`).** Prompt:
*"Fix the bug in src/math.ts so all three tests pass. Read the file first."*

| Điều | Kết quả |
|---|---|
| Số lượt / số tool call | 5 lượt / 5 call |
| Compaction | **2 lần**: 1 947 → 1 809 và 2 185 → 1 921 |
| Trước khi sửa (ngưỡng 900) | **18 lần nén** trong 1 lượt, vẫn vượt ngân sách, model đọc lại file 13 lần |
| Note cuối cùng | 1 259 ký tự, **một** note, ghi đúng "removed the buggy negative branch" |
| `node --test` trong sandbox | **3/3 pass** |
| Token sàn (system + 6 tool schema) | 1 214 — nên ngân sách phải **cao hơn** con số này |

## Cái còn bí ẩn

- **Chưa đo được nén có làm agent trả lời *đúng* hơn không.** Đo được là nó làm
  request nhỏ hơn và note đúng sự thật; chưa có thí nghiệm so sánh chất lượng
  câu trả lời có/không compaction trên cùng một task. Đó là việc của Phase 6 (eval).
- **`keepFraction = 0.4` là phỏng đoán.** Chưa quét các giá trị để xem có điểm
  nào tốt hơn rõ rệt. Với repo 3 file thì gần như mọi giá trị đều ổn; cần một
  repo lớn hơn mới phân biệt được.
- **Sàn 1 214 token là của repo này, với 6 tool này.** Thêm tool (Phase 7) thì sàn
  tăng; một ngân sách đặt đúng bằng sàn hôm nay sẽ thành "không thể nén" ngày mai.
  Hiện chưa có cảnh báo tự động khi điều đó xảy ra — chỉ có dòng `reason` trong trace.
- **Giới hạn 800 ký tự cho một `tool_result` khi đưa vào prompt tóm tắt** là tuỳ
  ý. Một file 400 dòng bị cắt còn 800 ký tự; model có thể mất chi tiết nó vừa đọc.
  Chưa đo được mất mát này.
- **Nén mid-turn làm đổi *thứ tự* thông tin.** Trace cho thấy sau khi nén, model
  không đọc lại `test/math.test.ts` nhưng vẫn biết 3 test — vì note có ghi. Đó là
  tin tốt, nhưng nó nghĩa là model đang tin note thay vì tin đĩa. Chưa đo tỉ lệ
  lần note sai dẫn tới hành động sai.
- **Note có thể chứa nội dung file.** Nó nằm trong message tiếp theo, và trace chỉ
  ghi `summary: undefined` trong record `context` — nhưng `request.messages` thì
  ghi đầy đủ. Nghĩa là trace vẫn chứa nội dung file, chỉ là không hai lần.
- **`FakeProvider.countTokens` là ước lượng cục bộ**, nên test "remote" chỉ kiểm
  provenance chứ không kiểm con số thật. Chưa có test end-to-end với endpoint thật.

## Lệnh demo

```powershell
corepack pnpm install
corepack pnpm test             # 237 test / 21 file, offline
corepack pnpm typecheck
corepack pnpm lint

# Tắt compaction (mặc định) — hành vi y hệt Phase 3
corepack pnpm agent "Read src/math.ts and tell me the bug in one sentence."

# Bật compaction. Ngân sách PHẢI cao hơn sàn ~1 214 token, không thì nó từ chối
$env:CONTEXT_MAX_TOKENS="1800"
$env:TRACE_FILE="trace-phase4.json"
corepack pnpm sandbox:reset
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass. Read the file first."

# Đọc kết quả: mỗi lượt nén hay không, và vì sao
node -e "const t=require('./trace-phase4.json'); console.log('compactions:',t.summary.compactions); for (const x of t.turns) console.log(x.turn, x.context ? (x.context.compacted ? x.context.tokensBefore+' -> '+x.context.tokensAfter : x.context.reason) : '(no context)')"

# Đọc note thật sự model nhận được
node -e "const t=require('./trace-phase4.json'); const m=t.turns.at(-1).request.messages[0]; console.log(typeof m.content==='string'?m.content:JSON.stringify(m.content))"

cd sandbox; node --test; cd ..      # 3/3 pass
Remove-Item Env:\CONTEXT_MAX_TOKENS, Env:\TRACE_FILE
corepack pnpm sandbox:reset

# Ngân sách thấp hơn sàn: phải bị từ chối, không được nén liên tục
$env:CONTEXT_MAX_TOKENS="900"
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass"
# Kỳ vọng: "budget 900 is below the irreducible cost (system + tool schemas = 1214 tokens)"
Remove-Item Env:\CONTEXT_MAX_TOKENS

# Đếm token chính xác bằng endpoint (tốn thêm 1 round trip mỗi lần gọi)
$env:CONTEXT_MAX_TOKENS="1800"; $env:CONTEXT_REMOTE_COUNT="1"
corepack pnpm agent "Read src/math.ts"
# trace sẽ ghi tokenSource: remote thay vì estimate
Remove-Item Env:\CONTEXT_MAX_TOKENS, Env:\CONTEXT_REMOTE_COUNT

# Giữ nguyên tỉ lệ khác khi nén (mặc định 0.4)
$env:CONTEXT_MAX_TOKENS="1800"; $env:CONTEXT_KEEP_FRACTION="0.25"
corepack pnpm agent "Fix the bug in src/math.ts so all three tests pass"
Remove-Item Env:\CONTEXT_MAX_TOKENS, Env:\CONTEXT_KEEP_FRACTION
```

> `CONTEXT_MAX_TOKENS` là biến của **CLI demo**. Cơ chế thật là
> `new Compactor({ maxTokens })` do caller dựng — Phase 6 sẽ giữ nó trong session,
> không phải trong `process.env`.