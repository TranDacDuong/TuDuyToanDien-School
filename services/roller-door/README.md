# Cửa cuốn MindUp qua laptop

Trang **Hệ thống → Cửa cuốn** dùng hai RPC trong `SQL roller door laptop.sql`. Worker chạy trên laptop và chỉ kết nối đi ra tới Supabase và Tuya Cloud Singapore.

1. Áp dụng SQL cho dự án MindUp hiện tại. Tạo token cầu nối bằng `python -c "import secrets; print(secrets.token_hex(32))"` trong cửa sổ riêng. Lưu hash SHA-256 của token UTF-8 dạng hex trong cột `public.roller_door_bridge.token_hash` bằng `decode('<sha256_hex>', 'hex')`. Hàng cấu hình dùng `singleton = true`. Giữ token gốc trên laptop.
2. Tạo `%LOCALAPPDATA%\MindUp\Tuya\roller-door.json` với các trường `bridge_token`, `supabase_anon_key`, `tuya_access_id`, `tuya_access_secret`, và `enable_commands: false`. Dùng khóa công khai (anon) của Supabase. Giữ Access Secret và token cầu nối ngoài repo.
3. Chạy kiểm tra từ thư mục repo bằng `& "$env:LOCALAPPDATA\MindUp\Tuya\venv\Scripts\python.exe" services/roller-door/worker.py --config "$env:LOCALAPPDATA\MindUp\Tuya\roller-door.json" --once`. Xác minh kết quả **Tuya online: True**. Chạy lại bỏ `--once` để giữ cầu nối hoạt động ở chế độ chỉ đọc.
4. Khi có người quan sát cửa tại chỗ, cấp quyền điều khiển cho riêng thiết bị trong Tuya, đổi `enable_commands` thành `true` và khởi động lại worker. Kiểm tra từng nút qua web. Sau khi xác minh, có thể đăng ký worker khởi động cùng Windows. Chỉ chạy một worker với token này.

Lệnh quá 8 giây sẽ hết hạn. Worker kiểm tra các rơ-le trước lệnh di chuyển. Nếu mất phản hồi sau khi gửi, nhật ký hiển thị kết quả chưa xác nhận và worker không tự gửi lại. Nút **Dừng** hủy các lệnh còn chờ và được ưu tiên nhận. Trong tình huống cần dừng ngay, dùng bộ điều khiển tại cửa.

**Tuya đã nhận lệnh** là phản hồi API. Thiết bị hiện chưa cung cấp vị trí thực tế của cửa.
