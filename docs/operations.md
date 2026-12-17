# Vận hành GTM System (sau bootstrap)

Tài liệu vận hành cho **bạn** (chủ hệ thống). Nguồn: PLAN M0.10, §6-5, Verification 12; plan thực thi G0a. Setup lần đầu xem [SETUP.md](../SETUP.md).
Mọi lệnh `pnpm …` chạy trong `app/` trên Mac. Lệnh ghi vào production luôn hỏi gõ lại tên database (`neondb`).

> Lệnh Vercel trong tài liệu này đối chiếu với tài liệu Vercel CLI ngày 17/12 (CLI pin 69.2.0); kiểm lại `pnpm vercel <lệnh> --help` nếu CLI đổi bản.

## 1. Khôi phục dữ liệu

**Nguyên tắc:** khôi phục **dữ liệu nghiệp vụ**, **giữ nguyên bảng truy cập đang chạy** (`auth_*`, `user_audit`, …). Nếu khôi phục cả bảng truy cập về thời điểm cũ, người đã bị khoá sau thời điểm đó sẽ vào lại được và mật khẩu tạm đặt sau sự cố quay về mật khẩu cũ.

**Cấm:** `pg_restore --clean` vào production (tạo lại bảng không qua migration ⇒ mất `REVOKE` và quyền của `gtm_app`, `gtm_backup`).

### 1.1 Các bước chung (mọi đường khôi phục vào production)
1. **Tạm dừng project** Vercel để không ai ghi trong lúc nạp lại: `pnpm vercel project pause` (phải gõ tên project để xác nhận; production trả trang lỗi trong lúc dừng). Bật lại: `pnpm vercel project resume`.
2. Ghi lại `data_version` hiện tại (`SELECT data_version FROM gtm.app_meta`).
3. Xoá rồi nạp lại **chỉ nhóm bảng nghiệp vụ**. Danh sách bảng lấy từ `src/server/db/table-groups.ts` (nguồn duy nhất; test fail nếu có bảng chưa xếp nhóm): `pnpm restore:business-sql` in ra
   - một câu `TRUNCATE gtm.<bảng 1>, gtm.<bảng 2>, … RESTRICT;` liệt kê **từng** bảng nghiệp vụ, **không có `CASCADE`**: thiếu một bảng nghiệp vụ có khoá ngoại tới bảng trong danh sách thì Postgres từ chối thay vì âm thầm xoá lan; bảng truy cập (`auth_*`, `user_audit`) không bao giờ nằm trong câu này;
   - các tham số `--table=…` cho `pg_restore --data-only --schema=gtm --single-transaction`.
   Chạy TRUNCATE và `pg_restore` bằng role chủ, khi project **đang tạm dừng**. (Từ G0b đã có đủ bảng nghiệp vụ: accounts, prospects, deals, tag, alias, timeline, `research_sources`, `merge_reviews`, `import_batches`, `sources`, `goals`, `goal_audit`, `campaign_audit`; `view_preferences` thuộc nhóm truy cập.) `app_meta` không bị TRUNCATE (giữ nhãn `environment`); `data_version` được nâng ở bước 4.
4. Đặt `data_version` = max(giá trị trước khi khôi phục, giá trị vừa nạp) **+ 1**, để preview cũ hay bước 2 của D13 không khớp nhầm.
5. `pnpm check:db --target production` (P-6) phải PASS.
6. **Bỏ tạm dừng** project.

Đường 1.2 và 1.3 chỉ nạp nhóm nghiệp vụ, sau bước tạm dừng của 1.1; bước tạo branch con / dump chỉ đọc nên có thể làm trước khi dừng. Chỉ đường 1.4 nạp bảng truy cập, và nó dừng project ở bước 0.

### 1.2 Lỗi trong 6 giờ gần nhất: branch con của Neon
1. Neon console → Branches → tạo **branch con** tại thời điểm ngay trước lỗi (không khôi phục đè branch production).
2. `pg_dump` nhóm bảng nghiệp vụ từ branch con (host của branch con, role chủ, TLS verify-full).
3. Làm 1.1 với bản dump đó.
4. **Xoá branch con** ngay sau khi xong (gói Free chỉ có 10 branch; branch con giữ bản sao riêng của các role).

### 1.3 Lỗi cũ hơn: bản backup trên Mac
Như 1.2 nhưng lấy dữ liệu nghiệp vụ từ `~/GTM-backups/gtm-<ngày>.dump` (kiểm sha256 và id migration theo manifest; thử trước bằng `pnpm restore:local <dump>`), rồi làm 1.1.

### 1.4 Dựng lại database (database cũ mất hẳn)
Đường này nạp lại **cả bảng truy cập** từ backup, nên project phải dừng suốt từ đầu tới khi `post-rebuild` xong: nếu app chạy trên database vừa nạp, tài khoản đã bị khoá sau thời điểm backup có thể đăng nhập lại.

0. `pnpm vercel project pause` (gõ tên project để xác nhận) **trước mọi bước khác**.
1. Tạo Postgres mới trong Storage của Vercel; làm lại SETUP phase 2, 4, 5 (prod.env, Keychain/role, biến Vercel).
2. `pnpm db:migrate:prod`, rồi bằng role chủ: `TRUNCATE gtm.app_meta`; `pg_restore --data-only -n gtm --single-transaction` bản backup mới nhất (**gồm** bảng truy cập, vì không còn bảng đang chạy nào).
3. `pnpm post-rebuild --target production --keep <email admin của bạn>`: từ chối nếu email đó không phải admin `approved`; trong một transaction đặt **mọi tài khoản khác** (cả admin khác) về `disabled` + khoá (giữ bất biến status ⇔ ban), thu hồi phiên, ghi `user_audit`, và tăng `data_version`. Lý do: khoá, hạ vai trò, đổi mật khẩu sau thời điểm backup đã mất.
4. `pnpm check:db --target production` (P-6) phải PASS.
5. **Redeploy** production để bản chạy dùng biến trỏ tới database mới (`APP_DATABASE_URL` từ bước 1), rồi mới `pnpm vercel project resume`. Không resume trước khi `post-rebuild` và `check:db` đã PASS và bản deploy mới đã sẵn sàng.
6. Smoke như M7.3; đăng nhập bằng admin được giữ, xem lại và mở khoá từng người trên trang Users.

Đường dựng lại và đường branch con được **diễn tập thật một lần ở M7.3** (database tạm không nối project, branch con tạo rồi xoá).

## 2. Bị tấn công: Vercel Attack Mode
- Dấu hiệu: log Vercel nhiều `auth_global_lock`, 429 dồn dập, CU-hour tăng bất thường.
- Bật: `pnpm vercel firewall attack-mode enable --duration 1h` (hoặc `6h`, `24h`; có hiệu lực ngay), hoặc trong dashboard: Project → **Firewall** → Attack Mode. Người truy cập phải qua thử thách bảo mật; bot hợp lệ đã biết vẫn qua. Cron của Vercel vẫn chạy.
- Tắt khi lưu lượng về bình thường. Nếu gói có rule giới hạn request (U12), kiểm rule cho `/api/auth/*` và `/register`.
- Email admin bị khoá do người khác cố tình gõ sai: `pnpm unlock-user --target production <email>`.

## 3. Kiểm CU-hour hằng tuần (gói Free Neon: 100 CU-hour/tháng)
- Mỗi tuần: Neon console → project → **Usage/Billing** → Compute (CU-hour) của tháng này.
- Ước tính: (CU-hour đã dùng / số ngày đã qua) × số ngày trong tháng. Vượt ~70 CU-hour ⇒ xem nguyên nhân (lưu lượng lạ → mục 2; autoscaling quá 0,5 CU → giảm lại) trước khi chạm 100 (database ngừng tới tháng sau).
- Tháng đầu sau go-live kiểm hai lần mỗi tuần (PLAN Verification 12).

## 4. Deploy lỗi: Vercel Instant Rollback
- `pnpm vercel rollback <url hoặc id của bản tốt trước đó>` rồi `pnpm vercel rollback status` để kiểm (hoặc dashboard: **Deployments** → bản tốt trước đó → Instant Rollback). Có hiệu lực ngay, không build lại.
- Rollback **không** đảo migration database. Vì migration chỉ mở rộng (mục 5), code cũ vẫn chạy được trên schema mới.
- Sửa lỗi trên nhánh, qua CI, rồi push `main` như mục 5.

## 5. Quy tắc push `main` sau bootstrap (push `main` = deploy production)
1. **Có migration mới:** chạy `pnpm db:migrate:prod` **trước** khi push (backup tự chạy trước; nhãn `production` được kiểm trước khi áp). Code mới không được chạy trên schema cũ.
2. **Migration chỉ mở rộng (expand-only):** thêm bảng/cột/index, không xoá hay đổi tên cột đang dùng trong cùng một lần deploy. Xoá cột cũ ở một lần deploy sau, khi không còn code nào đọc nó.
3. **Smoke rút gọn sau mỗi deploy:** đăng nhập, 401/403 đúng chỗ, `pnpm check:db --target production` (P-6), `pnpm check:db --target production --cron`.
4. CI phải xanh trên commit đó trước khi push.

## 6. Liên quan
- Mở khoá khẩn cấp: `pnpm unlock-user --target production <email>`.
- Backup: `pnpm backup`, `pnpm backup:check-fresh`, launchd (SETUP phase 8).
- Rotate mật khẩu role: `pnpm setup:roles --target production --rotate <role> [--resume]`.
