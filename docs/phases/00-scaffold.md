# Phase 0 — Scaffold

## Mục tiêu

Dựng khung monorepo 6 package, toolchain, và **fixtures SSE thật** để Phase 1 có
dữ liệu test trước khi gọi mạng.

## Cái đã học

**1. `core` không được biết `providers` tồn tại.** Đó là toàn bộ ranh giới. Loop
nhận `ModelProvider`, không nhận 9router. Nhờ vậy Phase 2 có thể cắm fake provider
và test chạy offline — nếu ranh giới này rò, test suite sẽ phụ thuộc mạng.

**2. `TurnEvent` là hợp đồng, không phải chi tiết implementation.** `thinking_delta`
có mặt trong union dù ta luôn bỏ nó đi. Lý do: model combo `high` phát block
`thinking` mà không ai request, nên parser ở Phase 1 *phải* nhận ra và bỏ qua thay
vì crash. Nếu ta giấu nó khỏi union, Phase 2 sẽ phải sửa union — tức là sửa hợp đồng
vì một provider lạ.

**3. `estimated: true` được giữ lại chứ không bị lặng lẽ bỏ.** 9router báo usage
của một số upstream là số đoán. Bỏ field này thì trace ở Phase 6 sẽ nói dối rằng
mọi con số đều chính xác.

**4. `stream:false` là đường khác, không phải "tắt stream".** Trên `/v1/messages`,
khi gửi `stream:false` *và* có tools, 9router trả về OpenAI `chat.completion`. Đây
không phải bug của nó — nó là gateway dịch 4 protocol. Fixture
`NON_STREAM_OPENAI_SHAPE` được lưu lại để Phase 2 normalize đường này.

**5. Node 24 + `tsx` thay vì `ts-node`.** Type stripping của Node chạy được `.ts`
đơn giản, nhưng không xử lý `paths`/decorator; `tsx` (esbuild) xử lý hết và là
devDependency duy nhất thêm vào.

**6. Bug cố ý trong `fixtures/sample-repo`.** `add()` sai với số âm → 1 pass, 2 fail.
Đó là eval task #2. Nó phải *hỏng sẵn*: nếu seed repo xanh, Phase 3 không có gì để
chứng minh agent sửa được code.

## Cái còn bí ẩn

- **`thinking` block có `content_block_stop` không?** Fixture combo có, nhưng có
  upstream không gửi. Phase 1 parser phải chịu được cả hai — chưa biết là có gặp thật không.
- **9router có bảo toàn `id` của `tool_use` qua lượt sau không?** Nếu nó rewrite id
  giữa lượt tool_use và lượt tool_result, Phase 1 sẽ sai `tool_use_id` và model phàn nàn.
  Phải kiểm bằng request thật ở Phase 1.
- **`count_tokens` trên model combo trả gì?** Với `high` nó có thể không có endpoint
  thật sau lưng. Phase 4 sẽ phải fallback sang ước lượng thô (`chars/4`).
- **pnpm 10 chặn build script của esbuild.** Đã bỏ qua vì `tsx` vẫn chạy; nhưng nếu
  sau này cần esbuild binary thật (Docker build), phải `pnpm approve-builds`.

## Lệnh demo

```powershell
pnpm install
pnpm typecheck        # tsc --build, 6 project references
pnpm test             # 3 test, offline
pnpm lint             # biome
pnpm sandbox:reset    # fixtures/sample-repo -> sandbox/
cd sandbox; node --test     # 1 pass, 2 fail  <- bug cố ý
pnpm agent            # in cấu hình, chưa gọi model
```