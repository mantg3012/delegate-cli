---
name: delegate
description: Claude làm coordinator, giao việc cho worker mặc định là agent trong app Antigravity desktop (qua `ag`); Codex CLI, gemini, opencode chỉ khi người dùng nêu tên. Kiểm môi trường, chia task thành phần, đề xuất chạy song song và model hợp từng phần, rồi giao - implement nhiều bước, viết và chạy test, research lấy context, review read-only - trả lời câu hỏi của worker và nhận report gọn, tiết kiệm token và quota. Gõ `/delegate <task>`, hoặc `/delegate codex …`. Dùng khi người dùng bảo "giao cho antigravity/ag/codex/gemini/opencode", "delegate", "để sub-agent làm", "chạy song song", hoặc khi một task tốn nhiều token. Không dùng ai-task.
argument-hint: "[codex|codex app|antigravity] [task]"
---

# Claude điều phối, worker làm

Đối số: `$ARGUMENTS`

Claude là COORDINATOR: plan, viết spec, giao việc, trả lời câu hỏi của worker, kiểm chất lượng ở mức report. Worker không thấy hội thoại, chỉ thấy spec. Mục tiêu số một là **tiết kiệm token của Claude**: không đọc log, diff, xcresult hay code chi tiết khi report đã đủ.

## Chọn worker (trước mọi việc khác)
Mặc định **Antigravity**, không hỏi (gói Codex hết hạn 2026-11-30, không gia hạn).
- Từ đầu tiên của đối số (hoặc lời người dùng) là `codex` → Codex CLI chạy ngầm (nhắc một dòng: gói đã hết, có thể lỗi đăng nhập/quota); `codex app`/`codex desktop` hoặc người dùng muốn xem trong app Codex → Codex desktop qua `cdx`; `gemini`/`opencode`/`agy` → CLI đó; `antigravity`/`ag` hoặc không nêu → Antigravity. Phần còn lại là task.
- Lần giao Antigravity đầu tiên trong session: báo rủi ro ToS một dòng (`references/antigravity.md`) rồi làm tiếp.
- Không có task trong đối số: hỏi người dùng cần giao việc gì (văn bản thường, không cần dialog).

## Lập kế hoạch giao (sau khi có task, trước spec)
Mục tiêu: đúng việc, đúng model, song song chỉ khi lợi rõ, không tốn quota/token thừa.
1. **Môi trường** (không gọi model, ~10 giây): `python3 $d/ag_env.py <repo>`. Xử lý dòng bắt đầu bằng:
   - `THIẾU app/CDP` hoặc `PRESET` (preset quyền không phải AUTO) → tự chạy `ag quit && python3 $d/ag_preset.py auto && ag start`. `ag quit` từ chối khi app còn chạy việc: chờ xong rồi chạy lại, hoặc báo người dùng; không thoát app cách khác. App đang chạy thì không sửa file preset (app ghi đè).
   - `BẬN` → app đang chạy việc khác: chờ, hoặc mở pane riêng (`ag panes --new`, dùng `AG_PANE=<id>`), không gửi vào chat của người khác.
   - `THẤP` → quota còn < 20%: xem bước 4.
   - `KHÔNG CÓ máy thật` mà task cần build/test → giao build/test trên simulator qua `devlock test` (skill `ios-test`, tự xuống simulator khi project cho phép), báo người dùng, kết quả ghi simulator-verified; phần cần phần cứng (performance, camera, Vision) vào pending list. AGENTS.md của project cấm simulator → báo người dùng, không giao phần build/test.
   - `LUẬT:` → `AGENTS.md` của repo hoặc worktree thiếu, cũ hoặc quá 24.000 byte (Antigravity cắt phần cuối): worktree cũ thì chép `AGENTS.md` từ checkout chính; quá dài thì báo người dùng để rút gọn.
   - `THIẾU SKILL.md` / MCP `chưa kết nối lần nào` mà task cần → báo người dùng trước khi giao.
   Preset mặc định của worker là `AUTO` (người dùng, 2026-11-30). Lệnh vẫn hỏi duyệt thì worker dừng ở `waiting-input` cho tới khi duyệt (bước 5 của reference).
   Claude: `get_usage` nếu có tool đó (5 giờ/tuần, context %); không có thì ghi "không đo được".
2. **Task lớn thì plan trước:** nhiều bước, nhiều file, thiết kế chưa chốt, hoặc ước worker chạy > ~30 phút → đề xuất người dùng plan trước (EnterPlanMode; họ duyệt mới vào), khảo sát nhẹ và chốt thiết kế rồi mới viết spec. Task nhỏ hoặc đã rõ: bỏ qua.
3. **Chia nhỏ:** tách task thành phần (màn, module, section, câu hỏi research). Mỗi phần ghi: file sửa (hoặc read-only), phụ thuộc phần nào, cần máy thật không, ước phút. Hai phần phụ thuộc nhau hoặc sửa chung file (strings, project file, route, DI) → gộp thành một phần, hoặc chạy nối tiếp. Phần nhỏ đến mức spec dài hơn code → Claude tự làm.
4. **Model mỗi phần** (thấp nhất mà đủ; Neon ≈ 2× Helium; tên đúng theo `ag model`):
   | Phần | Model (`--model`) |
   | --- | --- |
   | Dễ: giải thích, tóm tắt, docs, đổi tên, sửa 1 file rõ chỗ | `helium medium` |
   | Bình thường: feature/fix rõ nguyên nhân 1–3 file, viết test, UI nhỏ, research đọc nhiều file | `helium high` |
   | Khó: nhiều file, debug chéo file, refactor interface, implement + test dài | `gemini neon medium`; `orchestrator` chỉ khi cần tự chia việc (menu không còn chọn effort cho Orchestrator) |
   | Rất khó: phần đã hỏng một lần ở model thấp hơn (hay gặp: kiến trúc, migration, concurrency, performance, bảo mật; các việc này bắt đầu từ `gemini neon medium`) | `gemini neon high --after-fail <chat đã hỏng>` |
   Gemini `THẤP`: dùng quota riêng của Claude/GPT trong Antigravity: `claude sonnet 5.5 high` thay cho Helium/Orchestrator, `claude opus 5.5 high` thay cho Neon. Cả hai family thấp: báo người dùng (chờ reset, hoặc Claude tự làm phần nhỏ). Phần tier 1–2 thất bại hoặc kẹt → thử lại một lần ở tier trên, chat mới.
5. **Song song hay nối tiếp.** Đề xuất song song chỉ khi đủ cả 4: ≥2 phần độc lập, không chung file sửa; mỗi phần ước ≥ ~10 phút; family model dùng còn ≥ 40% ở giới hạn 5 giờ; không hai phần cùng cần máy thật (máy thật: một phần một lúc, phần cần máy chạy nối tiếp ở cuối). Giá mỗi worker thêm: ~17–23k token turn đầu (quota Antigravity, không cache) + ~3k token Claude (1 spec + 1 report). Thời gian: song song ≈ phần lớn nhất + ~3 phút; nối tiếp ≈ tổng.
   Cách chạy (tối đa 3 phần cùng lúc, mỗi phần một pane `AG_PANE` trong cùng một cửa sổ để người dùng theo dõi; `ag panes --new` tự chia thành 2 cột / lưới 2x2, quá 4 pane thì mở cửa sổ mới):
   - Read-only/research: N pane, chung checkout.
   - Sửa file, không build: N pane chung checkout được nếu không chung file.
   - Sửa + build/test: mỗi phần một worktree `t-wave.sh` + một pane (`references/wave.md`, mục Antigravity).
6. **Trình kế hoạch:** có ≥2 phần, hoặc ước > ~10 phút → AskUserQuestion, header `Chia việc`. Câu hỏi kèm bảng gọn: phần → model → song song/nối tiếp → ước phút; quota Gemini & Claude/GPT (5 giờ, tuần); Claude 5 giờ/context. Option: `Theo kế hoạch (Recommended)`; `1 chat duy nhất` (chậm nhất, rẻ nhất, cache ấm); có song song thì thêm `Nối tiếp từng phần`. Một phần, ước ≤ ~10 phút: không hỏi, báo một dòng "1 chat, <model>, ước X phút" rồi giao.
7. **Không lãng phí:**
   - Mặc định nói tiếp chat cũ khi cùng tính năng hoặc cùng file, **kể cả phase/plan sau**; tuổi chat hay số lượt không phải lý do mở chat mới. Chỉ mở chat mới theo các lý do ở mục "New chat or continue" của skill `antigravity-desktop` (khác chủ đề, song song/review độc lập, đổi model, chat hỏng), và ghi lý do đó cho người dùng trong một dòng. Chat dài (`ag usage <id>`: `ctx` > ~200k) mà việc tiếp không nhỏ → `/compact` rồi làm tiếp trong chat đó (`references/antigravity.md` bước 3). Không đổi model của chat đang dùng.
   - Prompt luôn có footer giới hạn phạm vi (reference bước 3): thiếu nó agent dò cả máy (đo được 1,6M → 36k token).
   - Không poll: một `ag wait --timeout 3000 --max-turns 150` chạy nền cho mỗi worker, chờ thông báo; output có sẵn report. Mỗi lần thức dậy Claude đọc lại cả context của mình (đo được trung bình ~230k token).
   - Không chờ bằng `sleep N; <kiểm tra>` lặp lại. Chờ build, file hay tiến trình: một lệnh `run_in_background` tự thoát khi xong hoặc hết giờ, ví dụ `for i in {1..600}; do [[ -f <file> ]] && exit 0; sleep 5; done; exit 1`. `sleep` ngắn trong một lệnh (chờ app mở) thì được.
   - Figma: worker giữ kết nối `moniq-mcp-go` (plugin chỉ nhận một MCP client). Khi đã giao việc Figma, Claude không gọi tool `moniq-mcp-go` cho tới khi worker xong.
   - Báo người dùng các chat/cửa sổ test đã tạo để họ archive.

Scripts ở `~/.claude/skills/delegate/scripts/` (gọi tắt `$d`). Đọc reference của worker đã chọn khi dùng tới, **đọc hết**: context-mode cắt `Read` file > ~4 KB còn vài mảnh, nên đọc bằng `Read` có `offset`/`limit` (~60 dòng một lần) cho tới cuối file. Skill `antigravity-desktop` cũng vậy.
| Worker / việc | Reference |
| --- | --- |
| Codex | `references/codex.md`: môi trường, sandbox, `.codex/rules`, `--trust`, chạy/resume, cache |
| Codex desktop (`cdx`): thread trong app, người dùng xem được | `references/codex-desktop.md`: cơ chế queue, lệnh, giới hạn duyệt lệnh |
| Antigravity desktop (`ag`), mặc định | `references/antigravity.md`: cảnh báo ToS, luồng `ag`, footer prompt, model, usage, bẫy |
| gemini, opencode, agy | `references/other-clis.md` |
| Nhiều worker song song | `references/wave.md`: `t-wave.sh`, worktree, board, gộp (Antigravity và Codex) |
| Viết spec | `references/spec-template.md` |

## Quản lý tài nguyên (coordinator chịu trách nhiệm suốt đợt)
Xem trước khi chia và mỗi lần một lane báo về: `devlock status`, hàng build, `vm.swapusage`, dung lượng đĩa, `ag quota`. Có tài nguyên rảnh mà lane đang chờ thì phân lại ngay, không đợi người dùng nhắc.
| Tài nguyên | Tiêu chí |
| --- | --- |
| Song song / nối tiếp | Song song phần viết code không chung file. Nối tiếp phần chung file, phụ thuộc nhau, và lúc gộp. Số lane theo nút thắt (thường là build), không theo quota |
| Agent | `ag` đọc, code, test; subagent Claude chỉ khi `ag` không làm được. Xem mọi lane bằng một lệnh: `ag lanes`. Yêu cầu mới mà lane đang bận: `ag steer`; đổi phạm vi cho mọi lane đang chạy của repo, chỉ khi tất cả là lane của bạn: `ag steer --all "…"` |
| Model | Bảng ở bước 4: thấp nhất mà đủ, chỉ lên một bậc sau khi phần đó hỏng một lần. `ag` từ chối Neon High nếu thiếu `--after-fail <chat đã hỏng>` |
| Build | Mọi lane chạy `devlock build` / `devlock test --only …` (skill `ios-test`): tự xếp một việc nặng một lúc, spec không cần ghi UDID, derived data hay đường dẫn package. Sửa gộp rồi mới build, chỉ build nền tảng sắp test. Build ít giá trị nhường chỗ |
| Derived data | Mỗi worktree một thư mục cho mỗi nền tảng. Giữ worktree cố định giữa các đợt (`t-wave.sh next lane <name>`, `references/wave.md`), không xóa derived data của chúng; chỉ xóa cái của worktree đã bỏ. Giữ đĩa trống > 15 GB |
| Context của worker | Chat Antigravity mới tự nhận `local.md`, memory chung và memory project (hook `ag_context.py`); không chép lại vào spec. Dòng `LUẬT:` của `ag_env.py` phải xử lý trước khi giao. Cùng chủ đề thì nói tiếp chat cũ; chat mới tốn ~250k token đọc lại trước lần sửa đầu, nên spec ghi sẵn file:line và quyết định cần đọc |
| Máy thật | Mặc định cho mọi test. Bị chặn thì thử lại sau khi người dùng xử lý, không ở lại simulator |
| Simulator | Chỉ việc máy thật không làm được (ví dụ màn gập); gom một lượt sau khi gộp, xong thì tắt qua `devlock` |

## Phân việc
| Việc | Ai làm |
| --- | --- |
| Planning từ context đã có | Claude |
| Tweak thật sự nhỏ (vài dòng, biết rõ chỗ sửa), hoặc spec sẽ dài hơn code | Claude tự sửa |
| Implement nhiều bước, nhiều file, hoặc có khả năng tốn token | Worker |
| Viết test, chạy test (unit, XCUITest), đọc kết quả | Worker, report lại; Claude đọc report, xem ảnh nếu ít |
| Research lấy context (đọc nhiều file, tìm nguyên nhân, audit) | Worker như sub agent, report có kết luận + file:line |
| Review thay đổi của worker | Worker khác, read-only (mục 6) |
| Câu hỏi của worker | Claude trả lời (mục 5) |

**Tin worker:** worker đủ tốt để tin report. Muốn kiểm chứng một điểm thì resume và hỏi lại worker, không tự đọc code hay chạy lại lệnh. Tuân luật thiết bị/build trong global rules (`~/.agents/AGENTS.md`) và AGENTS.md của project.

## 0. Giữ context ngắn
- Đọc report bằng output của script, không mở file report/log trừ khi output báo thiếu.
- **Gợi ý `/compact` cho người dùng** khi context của Claude > ~150k token (`get_usage`; không có tool đó thì sau mỗi đợt giao việc dài) và còn việc tiếp. Chỉ gợi ý giữa hai đợt: đã đọc hết report, không worker nào đang chạy hay chờ trả lời.
  1. Ghi `.ai/specs/<slug>.handoff.md` (tối đa ~40 dòng): mục tiêu, spec, run số mấy, session/chat id và pane, việc xong/còn lại, quyết định đã chốt, bẫy đã gặp.
  2. Đưa người dùng lệnh đã điền sẵn để dán (Claude không tự chạy được `/compact`), kèm một dòng lý do (context đang bao nhiêu):
     ```text
     /compact Giữ lại: file handoff .ai/specs/<slug>.handoff.md (đọc lại đầu tiên); các rule đang áp dụng (skill delegate, AGENTS.md, yêu cầu người dùng đã nêu trong phiên); quyết định đã chốt; chat id/pane của worker; việc còn lại: <việc tiếp>. Bỏ: nội dung report đã xử lý, output lệnh, log.
     ```
  3. Sau compact: đọc handoff và phần skill cần cho bước tiếp rồi làm tiếp. Người dùng không muốn compact thì cứ tiếp tục, không nhắc lại trong đợt đó. Chỉ đề nghị session mới khi đổi sang việc khác.

## 1. Audit nhẹ
- Đọc `AGENTS.md`/`CLAUDE.md` của repo; grep đúng chỗ liên quan. Phần đọc nhiều thì giao worker research.
- `git status` trước khi giao, để phân biệt thay đổi của worker với thay đổi có sẵn.
- Hỏi người dùng (tối đa 3 câu) chỉ khi điểm mơ hồ làm đổi thiết kế.

## 2. Môi trường
Antigravity: `ag_env.py` đã chạy ở bước lập kế hoạch; giao tiếp sau > ~30 phút thì chạy lại (phần tĩnh chỉ in khi đổi). Ngay trước mỗi `ag ask`: `ag status` đúng cửa sổ, `idle`. Codex: `python3 $d/codex_env.py <repo>` và `python3 $d/plan.py <repo>` (quota Codex, thời gian run trước); dòng `THIẾU`, `KHÔNG CÓ`, `BLOCKED`, `ĐÃ ĐỔI` xử lý trước khi giao (`references/codex.md`).

## 3. Spec
Lưu ở `.ai/specs/<slug>.md`, bằng ngôn ngữ người dùng, theo `references/spec-template.md`. Luật chung của worker (allowed-files, không commit, chỉ làm trong repo, format report) nằm trong `scripts/worker-rules.md` và được ghép tự động: **không viết lại trong spec**. Spec chỉ ghi cái riêng của task, đủ cụ thể để không phải đoán. Repo có gitnexus: ghi ở mục 0 của spec để worker dùng `impact`/`context` thay vì đọc rộng.

## 4. Chạy
**Antigravity (mặc định):** theo `references/antigravity.md` (chat đang có cùng tính năng: `ag ask --no-wait`; chỉ khi có lý do mở chat mới: `ag ask --new --no-wait --model "<model bước 4>"`; chờ bằng `ag wait` chạy nền). Song song: mỗi phần một cửa sổ, gửi hết trong cùng một lượt, mỗi `ag wait` một lệnh Bash `run_in_background` riêng. Phần dưới là Codex.

**Codex desktop:** theo `references/codex-desktop.md` (`cdx new --model … --effort … --name <slug> "<spec>" --no-wait`, chờ bằng `cdx wait <id>` chạy nền, trả lời bằng `cdx send`).

**Codex**, chạy bằng Bash `run_in_background` (Claude được báo khi tiến trình thoát):
```bash
zsh $d/t-run.sh <slug> <n>
```
Output: dòng `CODEX_EXIT`, session, status, số test; `summary`; `usage` (turns, cached %, ctx); rồi mỗi mục một dòng. Đó là thứ duy nhất Claude cần đọc. Mỗi run thêm một dòng vào `.ai/specs/board.log`.
- Báo người dùng model/effort đã dùng. Chỉ đổi CLI/model khi người dùng yêu cầu.
- Máy thật và simulator dùng chung chỉ qua hàng đợi `devlock` (skill `ios-test`): không cần hỏi người dùng, devlock tự chờ khi người dùng đang giữ máy.
- Chạy theo cách đã chốt ở "Lập kế hoạch giao". `Chia N worker` không chung file: mỗi `t-run.sh` một lệnh Bash `run_in_background` riêng, gửi cùng một lượt. `Chia N trong 1 worker`: spec mục 4 ghi "mỗi <phần> một subagent spawn_agent, chạy song song; gộp kết quả vào <file>", allowed-files chỉ file gộp.

## 5. Trả lời câu hỏi của worker
Khi `status=needs_answer`, **Claude tự trả lời** (worker kèm đề xuất cho từng câu; đồng ý thì chỉ cần xác nhận).
- Dựa vào spec, quy tắc repo và context đã có. Cần biết lý do một cấu hình có sẵn: `git log -S "<chuỗi>" -- <file>`, đừng đọc rộng.
- Chỉ hỏi người dùng (AskUserQuestion, có option khuyến nghị) khi đó là quyết định của họ: sửa module core dùng chung, mở rộng phạm vi làm đổi hành vi, quyết định sản phẩm có nhiều hướng ngang nhau, hoặc quy tắc repo bảo phải hỏi.
- Ghi câu trả lời vào `.ai/specs/<slug>.answer<n>.txt`, đánh số theo câu hỏi, nói rõ phạm vi ("chỉ xoá dòng X"). Antigravity: gửi theo bước 6 của reference. Codex: `zsh $d/t-resume.sh <slug> <n> .ai/specs/<slug>.answer<n>.txt` (background).
- Codex: `t-resume.sh` từ chối (exit 2, in `NGUỘI`) khi lượt cuối > 10 phút và context > 60k: resume lúc đó đọc lại cả lịch sử không cache (đo được: 288k token full giá). Khi đó: nếu lịch sử khó viết lại thì chạy lại với `RESUME_STALE=1`; còn lại viết handoff ngắn vào spec mới và `t-run.sh` (turn đầu chỉ ~30k). Trả lời sớm để tránh nguội.
- `status=blocked` vì lỗi build/test ở file ngoài allowed-files: Claude tự sửa nếu nhỏ (hoặc mở rộng allowed-files nếu hợp lý), rồi resume với "đã sửa X, build/test lại". Vì lỗi máy (khoá, mất kết nối, "Timed out while enabling automation mode"): nhờ người dùng xử lý, rồi resume "chỉ chạy lại, không sửa file".

## 6. Nhận kết quả và review
- Đủ để báo xong: `CODEX_EXIT=0`, `status=done`, không còn `open_questions`, `files_changed` nằm trong allowed-files (`git status --short` một lần), không có gì bị `git add`/commit (cả trong submodule).
- Test: đọc dòng `tests` và `findings`. Ảnh lỗi trong `artifacts` chỉ xem khi cần phân loại và ít ảnh. UI test: đọc `summary.json`, không mở `report.html`.
- **Review read-only** cho thay đổi nhiều file hoặc rủi ro: viết `.ai/specs/<slug>-review.md` (mục tiêu = thay đổi của `<slug>`, base so sánh, allowed-files, AC của spec gốc), rồi chạy. Antigravity: chat mới, `helium high`, prompt = `scripts/review-rules.md` + spec review + footer (không sửa file); Codex (chỉ khi worker là Codex): `MODE=review zsh $d/t-run.sh <slug>-review 1` (sandbox read-only). Có finding P0/P1: chép nguyên các dòng finding vào answer file và **resume author ngay** (cache còn ấm). Tối đa 2 vòng, sau đó báo người dùng. P2/P3: Claude lọc, báo kèm.
- Kiểm chứng một điểm đáng ngờ: resume và hỏi ("AC-2 pass dựa trên gì? trả lời path:line"), không tự đọc code. Kết quả có thể chạy trên build cũ (phiên khác vừa sửa code): resume để chạy lại.
- Chỉ đọc `.notes<n>.md`, log hay diff khi người dùng yêu cầu hoặc khi report mâu thuẫn mà hỏi lại không giải quyết được.
- File đổi giữa hai lần kiểm trong khi worker đã thoát: có tiến trình khác đang sửa repo. Dừng lại, hỏi người dùng.

## 7. Báo người dùng
Ngắn: kết luận, số test, lỗi chính (nguyên dòng finding), câu đã trả lời thay người dùng và lý do, review đã chạy hay chưa, cái chưa kiểm. Việc đã xong thì không dẫn đường dẫn spec/report (sẽ bị xoá ở mục 8): điều cần giữ viết thẳng vào tin báo. Ghi rõ "theo report của <worker>". Không commit.

## 8. Dọn dẹp (bắt buộc, ngay trước tin báo cuối)
Việc đã xong hẳn thì tự xoá spec, prompt, answer, log, report, notes của nó, không hỏi người dùng:
```bash
zsh $d/clean.sh <slug>...
```
- **Xong hẳn** = đạt mục 6 (`status=done`, đã đọc report), vòng review đã đóng, không còn câu hỏi hay lượt resume nào. Còn `needs_answer`, `blocked`, lỗi, đang chạy, hoặc việc còn dở phải chuyển session (`.handoff.md`) → giữ nguyên: resume cần log. Nhiều phần: dọn từng phần đã xong.
- Chỉ dọn slug do mình giao trong đợt này; file của việc khác hoặc có sẵn từ trước không đụng.
- Người dùng yêu cầu chính file đó (bài research, audit trong `.notes<n>.md`) → chuyển ra ngoài `.ai/specs/` trước, báo đường dẫn mới.
- Prompt/log tạm do mình ghi ở chỗ khác (scratchpad) hoặc đặt tên khác `<slug>.*`: tự xoá đúng file đó. Không xoá `summary.json`, ảnh lỗi test, derived data.
- Đợt song song: dọn sau `collect` và `rm` (`references/wave.md` bước 10).
- Việc mới sau khi đã dọn: Antigravity vẫn nói tiếp chat cũ được; Codex CLI thì viết spec mới, `t-run.sh`.

## Mẹo
- Output Bash/Read lớn hơn khoảng 4 KB bị context-mode cắt: ghi ra file trong scratchpad rồi đọc từng phần bằng `sed -n` hoặc `Read` có `offset`/`limit`.
- Truyền prompt dài bằng `"$(cat file)"`, không viết inline.
- Chạy `--help` của tool lạ luôn kèm timeout: `perl -e 'alarm 10; exec @ARGV' <cli> ... </dev/null` (có tool chạy task thật khi gặp `--help`).
- Không dùng `--yolo`, `--dangerously-*`, `danger-full-access`, `resume --last`.
