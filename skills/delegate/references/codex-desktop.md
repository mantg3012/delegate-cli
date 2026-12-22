# Codex desktop làm worker (qua `cdx`)

Giao việc vào **thread trong app Codex desktop** (ChatGPT.app), người dùng thấy và can thiệp được trong app, giống Antigravity qua `ag`. Khác `t-run.sh` (Codex CLI chạy ngầm, report JSON theo schema).

## Cơ chế
- Gửi: `codex queue --thread <id> --message …`. App chỉ chạy tin xếp hàng của thread nó đã nạp; sau ~5 giây tin vẫn chờ thì `cdx` mở thread bằng `codex://threads/<id>` (**đổi màn hình đang xem của app**).
- Đọc: chỉ đọc `~/.codex/state_*.sqlite` (thread), `thread_history_*.sqlite` (turn, trả lời), `queue_*.sqlite`. Không gọi model.
- Thread mới: `codex app-server` → `thread/start` + một turn nhỏ "ready" với model/effort đã chọn → đặt tên. Thread giữ model của turn đầu (queue không mang model); thiếu turn đầu thì app dùng model mặc định trong config. Tốn một turn nhỏ (~20k input) mỗi thread mới.

## Lệnh
```bash
cdx new --model gpt-6.2-sol --effort medium --name "<slug>" "<prompt>" --no-wait   # in "thread <id>"
cdx wait <id> --timeout 1800        # Bash run_in_background; in trả lời cuối
cdx send <id> "<trả lời câu hỏi / việc tiếp>"
cdx status <id> / cdx last <id> -n 2 / cdx list / cdx open <id>
```
Mặc định model/effort: `CODEX_MODEL` / `CODEX_EFFORT`, không có thì `gpt-6.2-sol medium`. Chạy `cdx` trong thư mục repo (thread lấy cwd đó).

## Giới hạn (đo trên app 159.0, codex-cli 0.179, 2026-12-20)
- **Duyệt lệnh:** thread trong app dùng `approval_policy` của app (`on-request`). Lệnh xin duyệt thì turn đứng ở `running`; DB không lưu trạng thái chờ duyệt, `cdx` không thấy và không duyệt được. `cdx wait` hết giờ → báo người dùng duyệt trong app.
- Không có output schema: spec phải yêu cầu report ngắn (mẫu trong `spec-template.md`), Claude đọc bằng `cdx wait`/`cdx last`.
- `~/.codex/ipc/ipc.sock` từ chối kết nối, nên không đánh thức được thread mà không mở nó.
- Xong hẳn: dọn file của `<slug>` theo mục 8 SKILL.md.
- Song song: mỗi phần một thread; `cdx wait` từng thread một lệnh nền.
