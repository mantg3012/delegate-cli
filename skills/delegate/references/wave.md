# Đợt worker song song (`t-wave.sh`)

Mượn luật của Antigravity `/swarm`: coordinator không làm việc kỹ thuật; brief là tất cả những gì worker có; chia theo file, chồng lấn là lỗi thiết kế chứ không phải thứ để quản lý; mỗi author một working copy; verifier chỉ báo, author sửa; board chung có thứ tự. Song song không tăng cache hit (mỗi `exec` cold ~30k token), nên chỉ đáng khi mỗi phần đủ lớn và thật sự độc lập.

## Khi nào
- ≥2 phần độc lập, không chung file sửa, mỗi phần là một task delegate bình thường.
- File dùng chung (strings, project file, route, DI): giao cho **một** worker, hoặc để Claude sửa sau khi gộp.
- Test trên máy thật hoặc simulator: chỉ qua `devlock test` và `devlock build` (skill `ios-test`), hàng đợi tự xếp lượt, mỗi lúc một việc nặng.

## Worktree cố định (ưu tiên khi repo đã có)
Repo iOS giữ tối đa 4 worktree `../<repo>-<name>` giữa các đợt, để build tăng dần (đo 2026-12-16: 0,1–0,5 phút, so với 2,6–3,8 phút khi build nguội). Đầu đợt, mỗi lane một lệnh, khi lane không còn chat nào chạy:
```bash
zsh $d/t-wave.sh next lane <name>
```
Gộp bằng `collect lane <name>`. Không `rm`. `new` chỉ dùng khi chưa có worktree cố định hoặc cần thêm lane.

## Bước
1. Hỏi người dùng nếu đĩa ít: mỗi worktree iOS build thêm vài GB DerivedData. `new` in dung lượng trống.
2. File gitignored mà worker cần (docs, scheme trong `xcshareddata`, `AGENTS.md`, scripts): liệt kê trong `.ai/wave.copy`, mỗi dòng một path.
3. Viết spec cho từng worker: `.ai/specs/<wave>-<name>.md` (template: mục "Đợt song song" trong `spec-template.md`). Lệnh check dùng đường dẫn tuyệt đối của **worktree** nếu rule `.codex/rules` khớp theo đường dẫn.
4. Tạo worktree (từ working tree hiện tại, kể cả thay đổi chưa commit và untracked; index thật không đổi):
   ```bash
   zsh $d/t-wave.sh new <wave> <name1> <name2> ...
   ```
   Worktree ở `../<repo>-<wave>-<name>`; snapshot giữ ở `refs/delegate/<wave>`.
5. Chạy mỗi worker bằng Bash `run_in_background` riêng:
   ```bash
   zsh $d/t-wave.sh run <wave> <name> [n]
   ```
   Spec được chép từ repo chính mỗi lần chạy (repo chính là bản gốc). Mỗi run/resume thêm một dòng vào `.ai/specs/<wave>.board`: đọc `tail` board thay vì từng report khi cần nhìn cả đợt.
6. Trả lời: viết `.ai/specs/<wave>-<name>.answer<n>.txt` ở repo chính, rồi `zsh $d/t-wave.sh resume <wave> <name> <n>`.
7. Review (mục 6 SKILL.md), trước khi gộp: spec `<wave>-<name>-review.md`, chạy trong worktree của author: chép spec review và các file answer vào `.ai/specs/` của worktree. Antigravity: `--review` ở bước 2 mục dưới đã làm việc này. Codex: `cd ../<repo>-<wave>-<name> && MODE=review DELEGATE_BOARD=<repo chính>/.ai/specs/<wave>.board zsh $d/t-run.sh <wave>-<name>-review 1`.
8. Gộp từng worker xong:
   ```bash
   zsh $d/t-wave.sh collect <wave> <name>
   ```
   Chép spec/log/report về, áp phần đổi (từ lần collect trước) vào working tree chính bằng 3-way qua index tạm. `CONFLICT`: sửa marker trong file được liệt kê rồi chạy lại collect (không áp lại). Dòng "gitignored khác nhau": gộp tay (vd `git merge-file`).
9. Sau khi gộp đủ: chạy check của cả đợt ở repo chính (một worker hoặc lệnh check), rồi xoá worktree:
   ```bash
   zsh $d/t-wave.sh rm <wave> <name>
   ```
   `rm` từ chối nếu chưa collect hoặc worktree đổi sau lần collect cuối. Không xoá DerivedData; hỏi người dùng.
10. Dọn spec/log/report (điều kiện ở SKILL.md mục 8), chạy ở repo chính: `zsh $d/clean.sh <wave>-<name>...`; cả đợt xong thì thêm `<wave>` để xoá board. Dọn trước `collect` cuối thì `collect` chép file về lại.
    Worktree cố định (`lane`) không `rm`, nên dọn cả bản trong đó: `(cd ../<repo>-<name> && zsh $d/clean.sh lane-<name>)`.

## Antigravity (mặc định)
Bước 1–4, 8–10 như trên (`new`, `collect`, `rm` không phụ thuộc worker). Thay bước 5–6 (`run`, `resume` chỉ dành cho Codex):
1. Mỗi worker một pane trong cùng một cửa sổ: `ag panes --new` → ghi id đúng như in ra (`6439F9C3/pane-5`, đã gồm cửa sổ nên không cần `AG_WINDOW`).
2. Gửi và chờ, mỗi worker một Bash `run_in_background` (cùng một lượt), cwd là worktree để `ag` chọn/tạo project của worktree; chép spec và spec review vào `.ai/specs/` của worktree trước:
   ```bash
   cd ../<repo>-<wave>-<name> && AG_PANE=<pane> python3 $d/ag_turn.py new "<model>" .ai/specs/<wave>-<name>.md --review .ai/specs/<wave>-<name>-review.md
   ```
3. Lane báo về: thêm một dòng vào `.ai/specs/<wave>.board` ở repo chính (`<name> <status> <tóm tắt>`), gộp vào cùng lượt với lệnh tiếp theo.
4. Trả lời: như bước 2, với `reply <repo chính>/.ai/specs/<wave>-<name>.answer<n>.txt`.
5. Quyền "always allow" file theo đúng path: worktree là path mới nên agent có thể hỏi duyệt lại; duyệt theo luật `antigravity-desktop`.
6. Máy thật/simulator: mọi build và test chạy qua `devlock build` và `devlock test`, tự xếp hàng.
7. Xong worker (đã đọc report, không còn follow-up): `AG_PANE=<pane> ag panes --close` để trả chỗ cho worker khác; chỉ đóng pane của mình. Đóng pane/cửa sổ không ngắt agent: cần xem lại thì `ag panes --open <chat id>`.

## Bẫy
- Mỗi worktree là một path mới với Codex: `--trust` (đã có trong `t-run.sh`) thêm một mục `trust_level` vào `~/.codex/config.toml` mỗi lần.
- Worktree từ snapshot là detached HEAD: worker không được commit (đã có trong `worker-rules.md`).
- Không commit/push thay người dùng; gộp xong để ở working tree.
