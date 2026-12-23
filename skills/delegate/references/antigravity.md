# Antigravity desktop làm worker (qua `ag`)

Worker mặc định của `delegate`. Cách dùng `ag`, new chat hay continue, duyệt lệnh: skill `antigravity-desktop` (đọc nó trước). Chọn model theo bảng "Model mỗi phần" trong SKILL.md.

Cấu hình worker (đã chuyển từ Codex, 2026-11-30): rules `~/.gemini/config/AGENTS.md` (workflow, memory, máy thật/simulator qua devlock, Figma), skills `~/.gemini/config/skills/`, MCP `~/.gemini/config/mcp_config.json` (gitnexus, moniq-mcp-go, lark-mcp), quyền trong `~/.gemini/config/config.json` (sửa qua Settings > Permissions), hooks `~/.gemini/config/hooks.json`. `ag_env.py` in tóm tắt.

## Cảnh báo trước lần giao đầu (hiện cho người dùng một dòng)
FAQ Antigravity (https://antigravity.google/docs/faq/, đọc 2026-11-26) ghi dùng phần mềm bên thứ ba để truy cập Antigravity là vi phạm ToS, có thể bị đình chỉ tài khoản; có người báo bị khoá khi dùng cùng Claude Code. `ag` điều khiển app qua CDP nhiều khả năng thuộc diện này. Người dùng đã nêu tên Antigravity thì báo rủi ro rồi làm tiếp.

## Luồng
1. `python3 $d/ag_env.py <repo>` đã chạy ở bước lập kế hoạch (app, quota, máy thật, cấu hình). Ngay trước khi gửi: `ag status` của đúng pane, `state` phải là `idle`. Chạy song song với session khác: mỗi session một pane (`ag panes --new`, `AG_PANE`, xem skill `antigravity-desktop`).
2. Chạy `ag` với cwd là repo của task (`ag ask --new` tự chọn project chứa cwd).
3. Chọn chat trước (mục "New chat or continue" của skill `antigravity-desktop`, mặc định nói tiếp). **Nói tiếp** (phase/phần sau cùng tính năng): mở đúng chat như bước 6, chỉ gửi spec mới vì luật và schema đã có trong chat: `ag ask --no-wait "$(echo "Next task, same rules and same JSON report format as before. Spec file: $s.md"; cat $s.md)"`, rồi sang bước 4. **Chat dài** (`ag usage <id>`: `ctx` > ~200k, việc tiếp không nhỏ, agent đang `idle` và đã đọc report): nén rồi làm luôn trong một lượt, gửi lại schema phòng khi bản tóm tắt làm mất: `ag ask --no-wait "$(echo "/compact Keep the worker rules, all decisions and open findings. Next task, same rules. Spec file: $s.md"; cat $s.md; echo; echo 'Your final message is ONLY a JSON object matching this schema, no prose:'; cat $d/handoff.schema.json)"`. **Chat mới**: giao việc (gửi kèm schema vì Antigravity không có `--output-schema`, và footer giới hạn phạm vi), rồi ghi lại id hội thoại (8 ký tự, dòng `open` của `ag list -n 3`):
   ```bash
   d=~/.claude/skills/delegate/scripts; s=.ai/specs/<slug>
   ag ask --new --no-wait [--model "<tier>"] "$(cat $d/worker-rules.md; echo "Spec file: $s.md"; cat $s.md; echo; echo 'Work only inside this project folder. Do not explore the machine, other folders or tools the spec does not name. Your final message is ONLY a JSON object matching this schema, no prose:'; cat $d/handoff.schema.json)"
   ag list -n 3
   ```
   Footer này quan trọng: không có nó agent hay dò môi trường (một repo khác đo được 1,6M → 36k token cho cùng việc).
4. Chờ bằng Bash `run_in_background`: `ag wait --timeout 3000 --max-turns 150`; spec có build/test qua `devlock` thì thêm `--approve $d/../references/approve-ios.txt`. Output là trạng thái, dòng `[turns=… ctx=…]`, kèm report JSON khi `idle`: đọc thẳng, không gọi thêm `ag last`/`ag status`/`ag usage`.
   - `running (over 150 turns …)`: worker vẫn chạy, có thể đang lặp (trung vị 25 lượt/chat; 15/204 chat vượt 150). Xem `ag last -n 1 --max-chars 600` một lần: có tiến triển thì `ag wait` lại; lặp cùng một lỗi thì `ag steer` chỉ hướng, hoặc `ag stop` rồi chia nhỏ.
   - Dòng `long chat` (ctx > 200k): việc kế tiếp không nhỏ trong chat đó phải mở đầu bằng `/compact` (bước 3). Nếu `idle` mà tin cuối không phải JSON, xem mục "Bẫy" trước khi nhắc.
5. `waiting-input` (agent xin chạy lệnh): output đã kèm lệnh; duyệt bằng `ag answer <n>` theo luật của skill `antigravity-desktop`, rồi quay lại bước 4. `--approve` ở bước 4 đã tự duyệt một lần các lệnh `devlock` an toàn, chỉ dừng ở lệnh khác. MCP tool của Antigravity mặc định cũng hỏi duyệt.
6. Trả lời `needs_answer` / resume: luôn vào chính chat đó, không `/compact` trước khi trả lời. Continue: chạy song song thì pane của worker vẫn giữ chat, gửi thẳng bằng `AG_PANE=<pane>`; không split mà cửa sổ đang mở hội thoại khác thì `ag open <id>` trước, rồi `ag ask --no-wait "$(cat .ai/specs/<slug>.answer<n>.txt)"` và quay lại bước 4.
7. Xong hẳn: dọn file của `<slug>` theo mục 8 SKILL.md.

## Bẫy (đo được 2026-11-30, Orchestrator, planner Gemini Neon High)
- **Build nền rồi dừng lượt.** Gemini hay chạy `xcodebuild` dạng background task rồi kết thúc lượt; agent tự thức dậy khi task thoát. `ag status` báo `idle-bg` + `bg` (dòng trạng thái của chính hội thoại: "1 task running", "Waiting for subagent"; `tasks` là lệnh của cả app, chỉ để tham khảo), `ag wait` chờ qua `idle-bg` và thêm 90 giây sau khi task cuối thoát, nên một `ag wait` là đủ, không cần tự `pgrep`/nhắc. Spec có build/test vẫn ghi "Chạy xcodebuild ở FOREGROUND, chờ exit code" để bớt vòng.
- **Nhắn agent đang bận: `ag steer "<tin>"`.** Agent đọc ngay, lệnh nền (build, test) vẫn chạy tiếp (kiểm 2026-12-16). `ag ask` từ chối khi `running`/`idle-bg`; `ag ask --queue` chỉ bỏ tin vào "Queued Messages", agent đọc khi lượt và lệnh nền xong. `ag status` có `queued: n` là còn tin chưa đọc: `ag steer` (không tin) để đẩy đi. Chỉ steer khi tin đổi việc agent đang làm, tin khác thì chờ.
- **Chỉ nhắc khi chắc agent đã dừng hẳn:** `ag wait` trả `idle` (không phải `idle-bg`) và tin cuối không phải report JSON. Tối đa 2–3 lần, sau đó báo người dùng.
- **Nhiều session dùng chung app.** Session khác chạy `ag` có thể đổi hội thoại đang mở của cửa sổ, hoặc gửi tin vào hội thoại của bạn. Luôn dùng `AG_PANE` riêng (`ag panes --new`), trước mỗi `ag ask` / `ag answer` kiểm `ag status` đúng tiêu đề hội thoại, sai thì dừng và báo người dùng. Nhiều session dùng chung một cửa sổ được: `ag` tự khoá cửa sổ trong lúc gõ/mở menu.
- **"Always allow in this conversation"** cho quyền đọc file chỉ áp dụng cho đúng path đó, không cho cả thư mục.
- **`ag ask --new` báo "project … is not in the app's project menu"** dù sidebar có project: mở pane mới (`ag panes --new`), rồi `AG_PANE=<id> ag project <name>`.

## Khác Codex
- Không áp dụng `codex_env.py`, sandbox, `.codex/rules`: quyền chạy lệnh do preset quyền của Antigravity quyết định; mặc định `AUTO`, đặt bằng `scripts/ag_preset.py auto` khi app đã thoát, trước `ag start`. Báo người dùng preset đang dùng nếu worker sẽ build/test.
- Không có `report.py`/board tự động: tự thêm một dòng vào `.ai/specs/board.log` nếu đang chạy đợt.
- Cache Gemini trong hội thoại đo được ~86% (`ag usage`), turn đầu ~17–23k token; không có tài liệu chính thức về TTL.
- Không gọi `/run-workflow` qua `ag`. `/swarm` (preview, tốn quota nhanh) chỉ khi người dùng hoặc project yêu cầu; cách chạy ở mục Swarm.

## Swarm
1. Preset AUTO trước (bước 1 của SKILL.md), để ít câu hỏi quyền.
2. Gửi: `ag ask --new --no-wait --model "<model>" "/swarm $(cat <brief>)"`, ghi id hội thoại (`ag list -n 3`). Chat này thành coordinator.
   Model swarm (người dùng, 2026-12-07): chỉ `gemini neon medium` hoặc `gemini neon high` (cần `--after-fail`); Orchestrator: `--model "orchestrator"` (từ 2026-12-20 menu không còn mức effort cho Orchestrator; effort ghi kèm bị bỏ qua). Brief ghi cùng model đó cho mọi worker.
3. Theo dõi tới khi xong, không bỏ giữa chừng. Lặp: `ag wait --timeout 3000` (Bash `run_in_background`), rồi:
   - `waiting-input`: câu hỏi quyền của worker hiện trong chat coordinator; duyệt bằng `ag answer` theo luật của skill `antigravity-desktop`, rồi `ag wait` lại.
   - `idle`: `ag swarm` đọc board. Còn task chưa xong hoặc worker `Blocked` → đọc tin cuối (có sẵn trong output của `ag wait`), trả lời coordinator nếu nó hỏi, rồi `ag wait` lại. Mọi task xong → đọc report.
4. Worker swarm có thể không có MCP tool (2026-12-06, board ghi worker thiếu `moniq-mcp-go`): việc Figma giao cho một chat thường, không qua swarm.
