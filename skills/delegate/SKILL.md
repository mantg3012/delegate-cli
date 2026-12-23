---
name: delegate
description: Claude làm coordinator, giao việc cho worker mặc định là agent trong app Antigravity desktop (qua `ag`); Codex CLI, gemini, opencode chỉ khi người dùng nêu tên. Kiểm môi trường, chia task thành phần, đề xuất chạy song song và model hợp từng phần, rồi giao - implement nhiều bước, viết và chạy test, research lấy context, review read-only - trả lời câu hỏi của worker và nhận report gọn, tiết kiệm token và quota. Gõ `/delegate <task>`, hoặc `/delegate codex …`. Dùng khi người dùng bảo "giao cho antigravity/ag/codex/gemini/opencode", "delegate", "để sub-agent làm", "chạy song song", hoặc khi một task tốn nhiều token. Không dùng ai-task.
argument-hint: "[codex|codex app|antigravity] [task]"
---

# Claude điều phối, worker làm

Đối số: `$ARGUMENTS`

Claude là COORDINATOR: plan, viết spec, giao việc, trả lời câu hỏi của worker, kiểm chất lượng qua report. Worker không thấy hội thoại, chỉ thấy spec. Mục tiêu: **việc đúng yêu cầu, với ít token Claude nhất**. Claude không đọc log, diff, xcresult hay code chi tiết: chat review đọc diff (mục 6), Claude đọc report. Skill này chỉ quyết định ai làm việc gì; luật của người dùng, project và skill khác (`ios-test`, `ios-engineering-rules`) giữ nguyên hiệu lực, và tiết kiệm token không phải lý do bỏ test, review hay câu cần hỏi người dùng.

## Mặc định giao ag (hook nhắc)
Từ lúc gọi skill này, cả phiên là coordinator: sửa code, tái hiện và đo lỗi, build, test, cài app đều giao một chat `ag`, kể cả lỗi người dùng vừa báo gấp. Claude chỉ tự làm việc rất nhỏ: khoảng 5 dòng trong một file, không cần build hay test để kiểm. Hook `scripts/coordinator-guard` nhắc lại luật này mỗi lần Claude định sửa file code, build, test hay thao tác simulator; nó không chặn.

## Workflow đang dùng: TIẾT KIỆM (gói Antigravity Ultra hết hạn 2026-12-20)
Cả hai workflow đều giao `ag`, chỉ khác mức tiêu quota. Người dùng nói đổi (vd "có Ultra lại rồi") thì sửa tên trên tiêu đề này; nói chỉ cho một task thì không sửa. Chỗ nào bên dưới khác bảng này thì theo bảng.
| | TIẾT KIỆM | ULTRA |
| --- | --- | --- |
| Model | Helium cho mọi phần, kể cả khó: `helium medium` việc dễ, `helium high` còn lại. `gemini neon medium` chỉ khi phần đó đã hỏng một lần ở `helium high` | Bảng ở bước 4 |
| Số chat | Một chat, các phần chạy nối tiếp, việc cùng chủ đề nói tiếp chat cũ. Song song hoặc swarm chỉ khi người dùng yêu cầu | Tối đa 3 lane song song (bước 5) |
| Spec | Hẹp: file:line và quyết định ghi sẵn để worker không đọc rộng; build/test gom một lượt cuối | Như mục 3 |
| Quota Gemini `THẤP` | Hỏi người dùng, kèm giờ reset của Gemini và dòng `quota Codex` mà `ag_env.py` in: chờ, chuyển Codex, hoặc một subagent Claude Sonnet | Bước 4 |

Review code của worker, test và luật "Mặc định giao ag" giữ nguyên ở cả hai.

## Chọn worker (trước mọi việc khác)
Mặc định **Antigravity**, không hỏi. Gói Codex còn hạn tới tháng 1/2027, dùng khi người dùng nêu tên hoặc chọn nó lúc quota Gemini thấp.
- Từ đầu tiên của đối số (hoặc lời người dùng) là `codex` → Codex CLI chạy ngầm; `codex app`/`codex desktop` hoặc người dùng muốn xem trong app Codex → Codex desktop qua `cdx`; `gemini`/`opencode`/`agy` → CLI đó; `antigravity`/`ag` hoặc không nêu → Antigravity. Phần còn lại là task.
- Lần giao Antigravity đầu tiên trong session: báo rủi ro ToS một dòng (`references/antigravity.md`) rồi làm tiếp.
- Không có task trong đối số: hỏi người dùng cần giao việc gì (văn bản thường, không cần dialog).

## Lập kế hoạch giao (sau khi có task, trước spec)
Mục tiêu: đúng việc, đúng model, song song chỉ khi lợi rõ, không tốn quota/token thừa.
1. **Môi trường** (không gọi model, ~10 giây): `python3 $d/ag_env.py <repo>` (`$d` = `~/.claude/skills/delegate/scripts`). Xử lý dòng bắt đầu bằng:
   - `THIẾU app/CDP` hoặc `PRESET` (preset quyền không phải AUTO) → tự chạy `ag quit && python3 $d/ag_preset.py auto && ag start`. `ag quit` từ chối khi app còn chạy việc: chờ xong rồi chạy lại, hoặc báo người dùng; không thoát app cách khác. App đang chạy thì không sửa file preset (app ghi đè).
   - `BẬN` → app đang chạy việc khác: chờ, hoặc mở pane riêng (`ag panes --new`, dùng `AG_PANE=<id>`), không gửi vào chat của người khác.
   - `THẤP` → quota còn < 20%: xem bước 4.
   - `KHÔNG CÓ máy thật` mà task cần build/test → giao build/test trên simulator qua `devlock test` (skill `ios-test`, tự xuống simulator khi project cho phép), báo người dùng, kết quả ghi simulator-verified; phần cần phần cứng (performance, camera, Vision) vào pending list. AGENTS.md của project cấm simulator → báo người dùng, không giao phần build/test.
   - `LUẬT:` → `AGENTS.md` của repo hoặc worktree thiếu, cũ hoặc quá 24.000 byte (Antigravity cắt phần cuối): worktree cũ thì chép `AGENTS.md` từ checkout chính; quá dài thì báo người dùng để rút gọn.
   - `THIẾU SKILL.md` / MCP `chưa kết nối lần nào` mà task cần → báo người dùng trước khi giao.
   Preset mặc định của worker là `AUTO` (người dùng, 2026-11-30). Lệnh vẫn hỏi duyệt thì worker dừng ở `waiting-input` cho tới khi duyệt (bước 5 của reference).
   Claude: `get_usage` nếu có tool đó (5 giờ/tuần, context %); không có thì ghi "không đo được".
2. **Task lớn thì plan trước:** nhiều bước, nhiều file, thiết kế chưa chốt, hoặc ước worker chạy > ~30 phút → đề xuất người dùng plan trước (EnterPlanMode; họ duyệt mới vào), khảo sát nhẹ và chốt thiết kế rồi mới viết spec. Task nhỏ hoặc đã rõ: bỏ qua.
3. **Chia nhỏ:** tách task thành phần (màn, module, section, câu hỏi research). Mỗi phần ghi: file sửa (hoặc read-only), phụ thuộc phần nào, cần máy thật không, ước phút. Hai phần phụ thuộc nhau hoặc sửa chung file (strings, project file, route, DI) → gộp thành một phần, hoặc chạy nối tiếp. Phần nhỏ thì gộp vào phần khác hoặc giao một chat Helium Medium; Claude chỉ tự làm khi rất nhỏ (~5 dòng, một file, không cần build/test).
4. **Model mỗi phần** (bảng này cho ULTRA; TIẾT KIỆM theo bảng workflow ở trên; thấp nhất mà đủ; Neon ≈ 2× Helium; tên đúng theo `ag model`):
   | Phần | Model (`--model`) |
   | --- | --- |
   | Dễ: giải thích, tóm tắt, docs, đổi tên, sửa 1 file rõ chỗ | `helium medium` |
   | Bình thường: feature/fix rõ nguyên nhân 1–3 file, viết test, UI nhỏ, research đọc nhiều file | `helium high` |
   | Khó: nhiều file, debug chéo file, refactor interface, implement + test dài | `gemini neon medium`; `orchestrator` chỉ khi cần tự chia việc (menu không có effort, mức đặt trong app: kiểm `model` ở `ag status` không phải Extra High) |
   | Rất khó: phần đã hỏng một lần ở Neon Medium (hay gặp: kiến trúc, migration, concurrency, performance, bảo mật; các việc này bắt đầu từ `gemini neon medium`) | `gemini neon high --after-fail <chat đã hỏng>` |
   Gemini `THẤP`: dùng quota riêng của Claude/GPT trong Antigravity: `claude sonnet 5.5 high` cho phần nhỏ; không dùng Opus (hết quota rất nhanh). Phần khó, hoặc cả hai family thấp: báo người dùng (chờ reset, hoặc dùng model khác). Phần tier 1–2 thất bại hoặc kẹt → thử lại một lần ở tier trên, chat mới.
5. **Song song hay nối tiếp** (ULTRA; TIẾT KIỆM mặc định nối tiếp). Đề xuất song song chỉ khi đủ cả 2: ≥2 phần độc lập, không chung file sửa; mỗi phần ước ≥ ~10 phút. Build và máy thật tự xếp hàng qua `devlock`: cộng thời gian chờ đó vào ước lượng. Giá mỗi worker thêm: ~17–23k token turn đầu (quota Antigravity, không cache); phía Claude tính theo số lượt gọi, không theo độ dài report: mỗi lượt đọc lại cả context (đo 2026-12-17: ~23k token quy đổi ở context 230k, ~5 lượt mỗi lần worker báo). Thời gian: song song ≈ phần lớn nhất + ~3 phút; nối tiếp ≈ tổng.
   Cách chạy (tối đa 3 phần cùng lúc, mỗi phần một pane `AG_PANE` trong cùng một cửa sổ để người dùng theo dõi; `ag panes --new` tự chia thành 2 cột / lưới 2x2, tối đa 4 pane kể cả review; hết chỗ thì `ag_turn.py` tự xếp hàng lượt review):
   - Read-only/research: N pane, chung checkout.
   - Sửa file, không build: N pane chung checkout được nếu không chung file.
   - Sửa + build/test: mỗi phần một worktree `t-wave.sh` + một pane (`references/wave.md`, mục Antigravity).
6. **Trình kế hoạch:** có ≥2 phần, hoặc ước > ~10 phút → AskUserQuestion, header `Chia việc`. Câu hỏi kèm bảng gọn: phần → model → song song/nối tiếp → ước phút; quota Gemini & Claude/GPT (5 giờ, tuần); Claude 5 giờ/context. Option: `Theo kế hoạch (Recommended)`; `1 chat duy nhất` (chậm nhất, rẻ nhất, cache ấm); có song song thì thêm `Nối tiếp từng phần`. Một phần, ước ≤ ~10 phút: không hỏi, báo một dòng "1 chat, <model>, ước X phút" rồi giao.
7. **Không lãng phí:**
   - Mặc định nói tiếp chat cũ khi cùng tính năng hoặc cùng file, **kể cả phase/plan sau**; tuổi chat hay số lượt không phải lý do mở chat mới. Chỉ mở chat mới theo các lý do ở mục "New chat or continue" của skill `antigravity-desktop` (khác chủ đề, song song/review độc lập, đổi model, chat hỏng), và ghi lý do đó cho người dùng trong một dòng. Chat dài (`ag usage <id>`: `ctx` > ~200k) mà việc tiếp không nhỏ → `/compact` rồi làm tiếp trong chat đó (`references/antigravity.md` bước 3). Không đổi model của chat đang dùng.
   - Prompt luôn có footer giới hạn phạm vi (reference bước 3): thiếu nó agent dò cả máy (đo được 1,6M → 36k token).
   - Ít lượt gọi: giao, chờ, review và report nằm trong một lệnh nền (mục 4), không poll. Khi được báo, gom quyết định, file trả lời và lệnh gửi tiếp vào một lượt.
   - Figma: worker giữ kết nối `moniq-mcp-go` (plugin chỉ nhận một MCP client). Khi đã giao việc Figma, Claude không gọi tool `moniq-mcp-go` cho tới khi worker xong.
   - Báo người dùng các chat/cửa sổ test đã tạo để họ archive.

Đọc reference của worker đã chọn khi dùng tới, **đọc hết** (output trên ~4 KB bị context-mode cắt: chia `offset`/`limit` và đọc mọi phần trong cùng một lượt). Skill `antigravity-desktop` cũng vậy.
| Worker / việc | Reference |
| --- | --- |
| Codex | `references/codex.md`: môi trường, sandbox, `.codex/rules`, `--trust`, chạy/resume, cache |
| Codex desktop (`cdx`): thread trong app, người dùng xem được | `references/codex-desktop.md`: cơ chế queue, lệnh, giới hạn duyệt lệnh |
| Antigravity desktop (`ag`), mặc định | `references/antigravity.md`: cảnh báo ToS, luồng `ag`, footer prompt, model, usage, bẫy |
| gemini, opencode, agy | `references/other-clis.md` |
| Nhiều worker song song | `references/wave.md`: `t-wave.sh`, worktree, board, gộp (Antigravity và Codex) |
| Viết spec | `references/spec-template.md` |

## Quản lý tài nguyên (coordinator chịu trách nhiệm suốt đợt)
Xem trước khi chia và mỗi lần một lane báo về: `devlock status`, hàng build, `vm.swapusage`, dung lượng đĩa, `ag quota`. Có tài nguyên rảnh mà lane đang chờ thì phân lại ngay, không đợi người dùng nhắc; `devlock status` in dòng `IDLE:` là phải xử lý trong chính lượt đó. Giới hạn nào nhận từ handoff hoặc bản tóm tắt đều phải có điều kiện hết hạn; không rõ còn hiệu lực thì hỏi người dùng ngay, không tự kéo dài.
| Tài nguyên | Tiêu chí |
| --- | --- |
| Song song / nối tiếp | Song song phần viết code không chung file. Nối tiếp phần chung file, phụ thuộc nhau, và lúc gộp. Số lane theo nút thắt (thường là build), không theo quota |
| Agent | `ag` đọc, code, test; subagent Claude chỉ khi `ag` không làm được. Xem mọi lane bằng một lệnh: `ag lanes`. Yêu cầu mới mà lane đang bận: `ag steer`; đổi phạm vi cho mọi lane đang chạy của repo, chỉ khi tất cả là lane của bạn: `ag steer --all "…"` |
| Model | Theo workflow đang dùng: thấp nhất mà đủ, chỉ lên một bậc sau khi phần đó hỏng một lần. `ag` từ chối Neon High nếu thiếu `--after-fail <chat đã hỏng>` |
| Build | Mọi lane chạy `devlock build` / `devlock test --only …` (skill `ios-test`): tự xếp một việc nặng một lúc, spec không cần ghi UDID, derived data hay đường dẫn package. Sửa gộp rồi mới build, chỉ build nền tảng sắp test. Build ít giá trị nhường chỗ |
| Derived data | Mỗi worktree một thư mục cho mỗi nền tảng. Giữ worktree cố định giữa các đợt (`t-wave.sh next lane <name>`, `references/wave.md`), không xóa derived data của chúng; chỉ xóa cái của worktree đã bỏ. Giữ đĩa trống > 15 GB |
| Context của worker | Chat Antigravity mới tự nhận `local.md`, memory chung và memory project (hook `ag_context.py`); không chép lại vào spec. Dòng `LUẬT:` của `ag_env.py` phải xử lý trước khi giao. Cùng chủ đề thì nói tiếp chat cũ; chat mới tốn ~250k token đọc lại trước lần sửa đầu, nên spec ghi sẵn file:line và quyết định cần đọc |
| Máy thật | Mặc định cho mọi test; không dùng được thì theo mục Target của `ios-test`, có lại thì quay về máy thật. Không bao giờ viết "không chạm máy thật" vào spec, bảng chung hay handoff: người dùng cần máy thì `devlock hold device <phút>` (tự hết hạn), test tự sang simulator rồi tự quay về |
| Simulator | Việc máy thật không làm được (ví dụ màn gập), hoặc khi máy thật không dùng được; gom một lượt sau khi gộp, xong thì tắt qua `devlock`. Màn gập: Claude mở bản lề trước mỗi lượt (`ios-test`) |

## Nhịp làm việc (đo 2026-12-17: chờ hàng 347 phút, build 136, test 117; máy trống ~30% thời gian)
- **Chốt điểm dừng trước khi giao:** spec ghi rõ AC và điều kiện gộp: AC đạt, test liên quan đạt, không còn P0/P1. P2/P3 sửa sau khi gộp, cùng đợt, không chặn gộp.
- **Phần đụng dữ liệu người dùng** (lưu, cắt, ghép, đồng bộ, undo): trước khi viết code, chat review đọc thiết kế; test ngẫu nhiên có seed so với một bản chuẩn nằm ngay trong AC đầu, không thêm lúc cuối.
- **Cùng một chỗ lỗi lại lần hai:** không vá nữa, đổi thiết kế chỗ đó. Vẫn P0 sau lần đổi: dừng, đưa người dùng cách đơn giản hơn để chọn.
- **Phần đang chặn phần khác:** cắt thành mảnh nhỏ gộp được sớm, làm trước. Lane bị chặn nhận phần không trùng file.
- **Ít lượt build/test:** sửa hết rồi chạy một lượt, chỉ class liên quan; cả bộ một lần sau khi gộp. Build lỗi: sửa hết các lỗi biên dịch trong log rồi chạy lại ngay. Chứng minh test trượt trên code cũ chỉ cho lỗi P0/P1.
- **Không để trống máy:** trước khi một lane xong, spec việc kế tiếp và spec review đã viết sẵn. Lane xong thì review và giao tiếp trong cùng lượt.
- **Mỗi lúc một build** trên máy 16 GB; không mở thêm simulator để test song song. Lúc máy rảnh thì build sẵn bản máy thật cho worktree chưa có (`devlock build --low`).

## Phân việc
| Việc | Ai làm |
| --- | --- |
| Planning từ context đã có | Claude |
| Việc rất nhỏ: ~5 dòng, một file, không cần build/test để kiểm | Claude tự sửa |
| Mọi việc khác: sửa code, tái hiện và đo lỗi người dùng báo, build, test, cài app | Worker |
| Implement nhiều bước, nhiều file, hoặc có khả năng tốn token | Worker |
| Viết test, chạy test (unit, XCUITest), đọc kết quả; kể cả chạy lại test chập chờn, so với code cũ, đọc log phân loại lỗi | Worker, report lại; Claude đọc report, xem ảnh nếu ít |
| Research lấy context (đọc nhiều file, tìm nguyên nhân, audit) | Worker như sub agent, report có kết luận + file:line |
| Đọc diff, review code của worker | Chat `ag` thứ hai, read-only, nhận context và yêu cầu từ Claude (mục 6) |
| Câu hỏi của worker | Claude trả lời (mục 5) |

**Tin worker:** worker đủ tốt để tin report. Muốn kiểm chứng một điểm thì resume và hỏi lại worker, không tự đọc code hay chạy lại lệnh. Tuân luật thiết bị/build trong global rules (`~/.agents/AGENTS.md`) và AGENTS.md của project.

## 0. Giữ context ngắn
- Đọc report bằng output của script, không mở file report/log trừ khi output báo thiếu.
- Mở session mới khi xong một đợt mà việc tiếp theo là việc khác, hoặc khi context tới ~200k token (`get_usage`; app chỉ tự nén ở ~370k và nén xong vẫn còn ~160k). Đang dở một lane thì chờ lane đó báo về rồi mới đề nghị người dùng. Trước đó ghi `.ai/specs/<slug>.handoff.md` (tối đa ~40 dòng): mục tiêu, spec, run số mấy, session id, pane và worktree của lane đang chạy, việc xong/còn lại, quyết định đã chốt, bẫy đã gặp.

## 1. Audit nhẹ
- Đọc `AGENTS.md`/`CLAUDE.md` của repo; grep đúng chỗ liên quan. Cần đọc quá ~3 file code để hiểu thì giao worker research.
- `git status` trước khi giao, để phân biệt thay đổi của worker với thay đổi có sẵn.
- Hỏi người dùng (tối đa 3 câu) chỉ khi điểm mơ hồ làm đổi thiết kế.

## 2. Môi trường
Antigravity: `ag_env.py` đã chạy ở bước lập kế hoạch; giao tiếp sau > ~30 phút thì chạy lại (phần tĩnh chỉ in khi đổi). Ngay trước mỗi `ag ask`: `ag status` đúng cửa sổ, `idle`. Codex: `python3 $d/codex_env.py <repo>` và `python3 $d/plan.py <repo>` (quota Codex, thời gian run trước); dòng `THIẾU`, `KHÔNG CÓ`, `BLOCKED`, `ĐÃ ĐỔI` xử lý trước khi giao (`references/codex.md`).

## 3. Spec
Lưu ở `.ai/specs/<slug>.md`, bằng ngôn ngữ người dùng, theo `references/spec-template.md`. Luật chung của worker (allowed-files, không commit, chỉ làm trong repo, format report) nằm trong `scripts/worker-rules.md` và được ghép tự động: **không viết lại trong spec**. Spec chỉ ghi cái riêng của task, đủ cụ thể để không phải đoán. Repo có gitnexus: ghi ở mục 0 của spec để worker dùng `impact`/`context` thay vì đọc rộng.

## 4. Chạy
**Antigravity (mặc định):** một lệnh Bash `run_in_background` cho mỗi phần, cwd là checkout của phần đó; song song thì gửi hết trong cùng một lượt:
```bash
AG_PANE=<pane> python3 $d/ag_turn.py new "<model bước 4>" .ai/specs/<slug>.md --review .ai/specs/<slug>-review.md
```
Chat đang có cùng tính năng (mặc định): thay `new "<model>"` bằng `next`; `ctx` > ~200k thì `next --compact` (`references/antigravity.md` bước 3). `new` chỉ khi có lý do mở chat mới. Script gửi spec, chờ, cho chat thứ hai review, trả P0/P1 cho author sửa, rồi in report cuối. `RESULT: coordinator must act` là cần Claude: câu hỏi, blocked, xin duyệt, hết giờ. Tiếp tục: `reply <file>` hoặc `wait` (`references/antigravity.md`). Phần dưới là Codex.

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
- `status=blocked` vì lỗi build/test ở file ngoài allowed-files: Claude mở rộng allowed-files nếu hợp lý, rồi resume "sửa X, build/test lại". Vì lỗi máy (khoá, mất kết nối, "Timed out while enabling automation mode"): nhờ người dùng xử lý, rồi resume "chỉ chạy lại, không sửa file".

## 6. Nhận kết quả và review
- Đủ để báo xong: `CODEX_EXIT=0`, `status=done`, không còn `open_questions`, `files_changed` nằm trong allowed-files (`git status --short` một lần), không có gì bị `git add`/commit (cả trong submodule); worker sửa code thì review dưới đây đã xong, không còn P0/P1.
- Test: đọc dòng `tests` và `findings`. Ảnh lỗi trong `artifacts` chỉ xem khi cần phân loại và ít ảnh. UI test: đọc `summary.json`, không mở `report.html`.
- **Review read-only** cho mọi thay đổi code của worker: viết `.ai/specs/<slug>-review.md` theo biến thể Review của `references/spec-template.md`, rồi chạy ở checkout đang có thay đổi. Antigravity: `ag_turn.py --review` chạy cả vòng (mục 4), nên viết spec review cùng lúc với spec chính; việc chỉ đọc thì bỏ `--review`. Codex (chỉ khi worker là Codex): `MODE=review zsh $d/t-run.sh <slug>-review 1` (sandbox read-only), có P0/P1 thì chép nguyên dòng finding vào answer file và resume author ngay. Tối đa 2 vòng, còn P0/P1 thì báo người dùng. P2/P3: Claude lọc, báo kèm.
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
- Truyền prompt dài bằng `"$(cat file)"`, không viết inline.
- Chạy `--help` của tool lạ luôn kèm timeout: `perl -e 'alarm 10; exec @ARGV' <cli> ... </dev/null` (có tool chạy task thật khi gặp `--help`).
- Không dùng `--yolo`, `--dangerously-*`, `danger-full-access`, `resume --last`.
