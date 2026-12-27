# Hướng dẫn sử dụng — GTM System

Tài liệu cho người dùng app (admin và viewer). Các mục khác sẽ được bổ sung dần; mục đầu tiên là Export (gate G5).

## Export (chỉ admin)

Mở **Export** ở sidebar (hoặc nút Export ở Dashboard, hoặc nút "Export this list" / "Export N selected" trên trang Accounts).

### Hai loại file
- **Data export** (dùng hằng ngày): 3 sheet Accounts, Prospects, Deals, đúng tên và thứ tự cột như file Excel hiện tại. Status của account là status tự tính; tag của prospect nằm ở cột cuối "Campaign / List". Chọn phạm vi:
  - *Everything*: toàn bộ dữ liệu;
  - *Current filter*: đúng danh sách bạn đang xem trên trang Accounts (bộ lọc và ô tìm kiếm). Từ list Prospects thì file gồm các prospect khớp, account của họ và deal của các account đó;
  - *Selected rows*: các dòng bạn đã tích trên list.
- **Recovery file** (để quay lại quy trình Excel cũ): luôn là toàn bộ database, đủ 6 sheet mà `gtm_merge.py` đọc. Đổi tên thành `GTM_Prospect_Database.xlsx`, đặt vào một thư mục có thư mục `Inbox/` trống, rồi chạy `python3 tools/gtm_merge.py --root=<thư mục>`. File không chứa: timeline ngoài History và Notes, nguồn của mục Research, alias của prospect, khoá trường, người dùng app.

### Nhập lại file đã export
Trang Import nhận lại file Data export (sửa trong Excel rồi upload). App nhận ra đây là file export: mỗi cột ghi vào đúng trường cùng tên, sheet Deals bị bỏ qua, file chưa sửa thì không đổi gì. Giới hạn: tối đa 20.000 dòng Accounts + Prospects cho file export (file research thường: 5.000 dòng), 4 MB.

### Lưu ý an toàn
- Ô có nội dung bắt đầu bằng `=`, `+`, `-`, `@` (ví dụ một ghi chú "=SUM…") được ghi là **chữ**, định dạng Text, nên Excel không chạy nó như công thức, kể cả khi bạn sửa ô đó.
- **Đừng lưu file export sang CSV** (File → Save As → CSV) rồi mở lại: CSV không giữ định dạng Text, nên các ô đó có thể lại thành công thức khi mở bằng Excel. App cố ý không thêm dấu `'` vào đầu giá trị (như `gtm_merge.py` làm) để file nhập lại vào app không bị đổi dữ liệu.
- Ô dài hơn 32.767 ký tự (giới hạn của Excel) sẽ bị Excel cắt khi mở; app báo số ô như vậy sau khi tải.
- Mỗi lần export được ghi lại (ai, lúc nào, loại, phạm vi, số dòng) ở "Recent exports" và tab Nhật ký của Users; không ghi nội dung dữ liệu. Mỗi người chỉ chạy một export một lúc.
- Khi đăng xuất, bộ lọc và dòng đã chọn chuyển sang trang Export bị xoá khỏi trình duyệt.
