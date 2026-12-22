# Antigravity desktop làm worker (qua `ag`)

Worker mặc định của `delegate`. Cách dùng `ag`, new chat hay continue, duyệt lệnh: skill `antigravity-desktop` (đọc nó trước). Chọn model theo bảng "Model mỗi phần" trong SKILL.md.

Cấu hình worker (đã chuyển từ Codex, 2026-11-30): rules `~/.gemini/config/AGENTS.md` (workflow, memory, máy thật/simulator qua devlock, Figma), skills `~/.gemini/config/skills/`, MCP `~/.gemini/config/mcp_config.json` (gitnexus, moniq-mcp-go, lark-mcp), quyền trong `~/.gemini/config/config.json` (sửa qua Settings > Permissions), hooks `~/.gemini/config/hooks.json`. `ag_env.py` in tóm tắt.

## Cảnh báo trước lần giao đầu (hiện cho người dùng một dòng)
FAQ Antigravity (https://antigravity.google/docs/faq/, đọc 2026-11-26) ghi dùng phần mềm bên thứ ba để truy cập Antigravity là vi phạm ToS, có thể bị đình chỉ tài khoản; có người báo bị khoá khi dùng cùng Claude Code. `ag` điều khiển app qua CDP nhiều khả năng thuộc diện này. Người dùng đã nêu tên Antigravity thì báo rủi ro rồi làm tiếp.

## Luồng
1. `python3 $d/ag_env.py <repo>` đã chạy ở bước lập kế hoạch (app, quota, máy thật, cấu hình). Ngay trước khi gửi: `ag status` của đúng pane, `state` phải là `idle`. Chạy song song với session khác: mỗi session một pane (`ag panes --new`, `AG_PANE`, xem skill `antigravity-desktop`).
2. Chạy `ag` với cwd là repo của task (`ag ask --new` tự chọn project chứa cwd).
3. Chọn chat trước (mục "New chat or continue" của skill `antigravity-desktop`, mặc định nói tiếp), rồi giao bằng `ag_turn.py` (SKILL.md mục 4):
   - **Nói tiếp** (phase/phần sau cùng tính năng): mở đúng chat như bước 6, `ag_turn.py next <spec.md>`. Chỉ gửi spec mới, vì luật và schema đã có trong chat.
   - **Chat dài** (`ag usage <id>`: `ctx` > ~200k, việc tiếp không nhỏ, agent đang `idle` và đã đọc report): `ag_turn.py next <spec.md> --compact` nén rồi làm luôn trong một lượt, gửi lại footer và schema phòng khi bản tóm tắt làm mất.
   - **Chat mới**: `ag_turn.py new "<model>" <spec.md>`.
   Script tự ghép `worker-rules.md`, spec, schema report và footer giới hạn phạm vi; footer này quan trọng: không có nó agent hay dò môi trường (một repo khác đo được 1,6M → 36k token cho cùng việc).
4. Script chờ bằng `ag wait`, tự duyệt một lần các lệnh `devlock` trong `references/approve-ios.txt`, rồi in report JSON, đọc thẳng. `RESULT: coordinator must act` kèm `STOPPED:` nói lý do: `(timed out)` là chưa xong, chạy lại với `wait`; `idle without a JSON report` thì xem mục "Bẫy" trước khi nhắc. Chat review bị dừng giữa chừng thì pane của nó đã đóng; `wait --review` mở lượt review mới. Script lỗi: gửi tay bằng `ag ask --new --no-wait`, `ag wait`, `ag last -n 1` (skill `antigravity-desktop`).
5. `waiting-input` (agent xin chạy lệnh khác): output đã kèm lệnh; duyệt bằng `ag answer <n>` theo luật của skill `antigravity-desktop`, rồi `ag_turn.py wait` với cùng `--review`. MCP tool của Antigravity mặc định cũng hỏi duyệt.
6. Trả lời `needs_answer` / resume: luôn vào chính chat đó, không `/compact` trước khi trả lời. Continue: chạy song song thì pane của worker vẫn giữ chat, gửi thẳng bằng `AG_PANE=<pane>`; không split mà cửa sổ đang mở hội thoại khác thì `ag open <id>` trước, rồi `ag_turn.py reply .ai/specs/<slug>.answer<n>.txt` với cùng `--review`.
7. Xong hẳn: dọn file của `<slug>` theo mục 8 SKILL.md.

## Bẫy (đo được 2026-11-30, Orchestrator Gemini Neon High)
- **Build nền rồi dừng lượt.** Gemini hay chạy build/test dạng background task rồi kết thúc lượt; agent tự thức dậy khi task thoát. `ag status` báo `idle-bg` + `bg` (dòng trạng thái của chính hội thoại: "1 task running", "Waiting for subagent"; `tasks` là lệnh của cả app, chỉ để tham khảo), `ag wait` chờ qua `idle-bg` và thêm 90 giây sau khi task cuối thoát, nên không cần tự `pgrep`/nhắc. Spec chỉ ghi lệnh `devlock`, cách chờ theo `ios-test`.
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
   Model swarm (người dùng, 2026-12-07): chỉ `gemini neon medium` hoặc `gemini neon high` (cần `--after-fail`); Orchestrator cũng chỉ medium/high, không bao giờ Extra High: `--model "orchestrator"` (từ 2026-12-20 menu không còn mức effort, mức đặt trong app: xem `model` ở `ag status`). Brief ghi cùng model đó cho mọi worker.
3. Theo dõi tới khi xong, không bỏ giữa chừng. Lặp: `ag wait --timeout 3000` (Bash `run_in_background`), rồi:
   - `waiting-input`: câu hỏi quyền của worker hiện trong chat coordinator; duyệt bằng `ag answer` theo luật của skill `antigravity-desktop`, rồi `ag wait` lại.
   - `idle`: `ag swarm` đọc board. Còn task chưa xong hoặc worker `Blocked` → đọc `ag last -n 1`, trả lời coordinator nếu nó hỏi, rồi `ag wait` lại. Mọi task xong → đọc report.
4. Worker swarm có thể không có MCP tool (2026-12-06, board ghi worker thiếu `moniq-mcp-go`): việc Figma giao cho một chat thường, không qua swarm.
