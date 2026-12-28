# Vận hành GTM System (sau bootstrap)

Tài liệu vận hành cho **bạn** (chủ hệ thống). Nguồn: PLAN M0.10, §6-5, Verification 12; plan thực thi G0a. Setup lần đầu xem [SETUP.md](../SETUP.md).
Mọi lệnh `pnpm …` chạy trong `app/` trên Mac. Lệnh ghi vào production luôn hỏi gõ lại tên database (`neondb`).

> Lệnh Vercel trong tài liệu này đối chiếu với tài liệu Vercel CLI ngày 17/12 (CLI pin 69.2.0); kiểm lại `pnpm vercel <lệnh> --help` nếu CLI đổi bản.

## 1. Backup và khôi phục dữ liệu

**Backup (quyết định 27/12, không cài gì lên Mac):** cron hằng ngày của Vercel (19:00–19:59 UTC, cùng lần chạy với việc dọn dẹp) đọc toàn bộ schema `gtm` bằng role chỉ đọc `gtm_backup`, **mã hoá bằng khoá công khai** và **ký** (Ed25519) rồi ghi vào **Blob store private** riêng: `gtm-backups/gtm-YYYY-MM-DD.gtmbak`, không ghi đè, giữ 14 bản theo ngày + 8 bản theo tuần. Vercel chỉ có khoá công khai nên **ghi được nhưng không đọc được** backup; khoá giải mã chỉ nằm trong Keychain Mac (`gtm-backup-private-key`) và bản bạn cất ngoài máy. Mỗi file còn mang **chữ ký** của người ghi (cron trên Vercel, hoặc `backup:now` trên Mac); khoá kiểm chữ ký được ghim trong repo (`src/server/backup/trust.ts`), nên ai ghi được vào Blob + có khoá công khai cũng không tạo được bản backup giả mà `restore` chấp nhận. App vào Blob bằng **OIDC** (không có token tĩnh); Mac đọc backup qua app: `POST /api/backup/access`, ký HMAC bằng Keychain `gtm-backup-access-key` (= biến Vercel `BACKUP_ACCESS_KEY`), app trả danh sách hoặc URL tải có chữ ký hạn 10 phút; không ghi, không xoá được gì qua đường này. Dữ liệu phiên đăng nhập, mã xác minh, bộ đếm sai mật khẩu và IP tin cậy **không** được backup (khôi phục ra rỗng).
- **Kiểm hằng tuần: `pnpm backup:status`** (liệt kê Blob qua app, ký bằng `gtm-backup-access-key`, chỉ in số file + ngày mới nhất; FAIL nếu bản mới nhất cũ hơn 2 ngày; `setup:doctor` đọc kết quả lần chạy gần nhất). Log Vercel chỉ giữ ngắn, đừng dựa vào nó. Một lần mỗi tháng `pnpm backup:pull` rồi `pnpm restore <file>` (diễn tập: khôi phục vào Postgres tạm trên Mac rồi xoá, in số dòng + check-invariants + P-6).
- Trước thao tác rủi ro: `pnpm backup:now` (bản mã hoá vào `~/GTM-backups`; `db:migrate:prod` và `migrate-excel --target production` tự chạy trước).
- Mất khoá giải mã = mọi backup thành vô dụng. Không tạo khoá mới đè khoá cũ (`setup:keychain` không bao giờ ghi đè).

**Nguyên tắc khôi phục:** khôi phục **dữ liệu nghiệp vụ**, **giữ nguyên bảng truy cập đang chạy** (`auth_*`, `user_audit`, …). Nếu khôi phục cả bảng truy cập về thời điểm cũ, người đã bị khoá sau thời điểm đó sẽ vào lại được và mật khẩu tạm đặt sau sự cố quay về mật khẩu cũ. Mọi lần khôi phục đều kiểm từng bảng (số dòng + sha256) so với manifest **trong cùng transaction** trước khi COMMIT; lệch là không giữ gì.

**Cấm:** tạo lại bảng không qua migration (mất `REVOKE` và quyền của `gtm_app`, `gtm_backup`); khôi phục vào database còn dữ liệu trừ đường `--business-only` bên dưới.

### 1.1 Các bước chung (khôi phục dữ liệu nghiệp vụ vào production)
1. **Tạm dừng project** Vercel để không ai ghi trong lúc nạp lại: `pnpm vercel project pause` (phải gõ tên project để xác nhận; production trả trang lỗi trong lúc dừng). Bật lại: `pnpm vercel project resume`.
2. Lấy bản backup cần dùng (1.2 hoặc 1.3), thử trước: `pnpm restore <file>` (Postgres tạm trên Mac, không đụng production).
3. `pnpm restore <file> --target production --business-only` → gõ lại `neondb`. Trong **một** transaction: `TRUNCATE` liệt kê **từng** bảng nghiệp vụ (từ `src/server/db/table-groups.ts`), **không** `CASCADE`, `RESTRICT` (thiếu bảng có khoá ngoại thì Postgres từ chối thay vì xoá lan; bảng truy cập không bao giờ nằm trong câu này); nạp lại bảng nghiệp vụ theo thứ tự khoá ngoại; `data_version` = max(giá trị hiện tại, giá trị trong backup) **+ 1** (preview cũ hay bước 2 của D13 không khớp nhầm); kiểm từng bảng với manifest rồi mới COMMIT. Cần cùng migration với backup (lệch thì checkout commit của backup).
4. `pnpm check:db --target production` (P-6) phải PASS.
5. **Bỏ tạm dừng** project.

### 1.2 Lỗi trong 6 giờ gần nhất: branch con của Neon
1. Neon console → Branches → tạo **branch con** tại thời điểm ngay trước lỗi (không khôi phục đè branch production).
2. `pnpm backup:now --host <host direct của branch con>` (branch con mang cùng role và mật khẩu `gtm_backup`) → file `…-branch.gtmbak` trong `~/GTM-backups`.
3. Làm 1.1 với file đó.
4. **Xoá branch con** ngay sau khi xong (gói Free chỉ có 10 branch; branch con giữ bản sao riêng của các role).

### 1.3 Lỗi cũ hơn: bản backup hằng ngày
`pnpm backup:pull --date <YYYY-MM-DD>` (bản của ngày trước lỗi; tải về `~/GTM-backups`, giải mã, kiểm đủ), rồi làm 1.1 với file đó.

### 1.4 Dựng lại database (database cũ mất hẳn)
Đường này nạp lại **cả bảng truy cập** từ backup, nên project phải dừng suốt từ đầu tới khi `post-rebuild` xong: nếu app chạy trên database vừa nạp, tài khoản đã bị khoá sau thời điểm backup có thể đăng nhập lại.

0. `pnpm vercel project pause` (gõ tên project để xác nhận) **trước mọi bước khác**.
1. Tạo Postgres mới trong Storage của Vercel; làm lại SETUP phase 2, 4, 5 (prod.env, Keychain/role, biến Vercel).
2. `pnpm backup:pull` (bản mới nhất), rồi `pnpm restore <file> --target production` → gõ lại `neondb`: database phải **rỗng** (chưa migrate, hoặc vừa `db:migrate:prod` mà chưa có dòng nào); script migrate nếu cần, nạp mọi bảng, kiểm từng bảng, chạy check-invariants.
3. `pnpm post-rebuild --target production --keep <email admin của bạn>`: từ chối nếu email đó không phải admin `approved`; trong một transaction đặt **mọi tài khoản khác** (cả admin khác) về `disabled` + khoá (giữ bất biến status ⇔ ban), thu hồi **mọi** phiên (cả của bạn), **xoá mọi cách đăng nhập của tài khoản được giữ** (mật khẩu và Google), ghi `user_audit`, và tăng `data_version`. Lý do: khoá, hạ vai trò, đổi mật khẩu sau thời điểm backup đã mất, và bản backup có thể mang thông tin đăng nhập cũ.
3b. `pnpm create-admin --target production` với **cùng email** → đặt mật khẩu mới cho tài khoản được giữ (chỉ chạy được khi tài khoản đó là admin `approved` và không còn cách đăng nhập nào). Google liên kết lại ở lần đăng nhập Google kế tiếp. Admin `--google-only` (`@gmail.com`, không giữ mật khẩu) bỏ qua bước này: đăng nhập lại bằng Google là liên kết mới (không có mật khẩu nào bị đặt).
4. `pnpm check:db --target production` (P-6) phải PASS.
5. **Redeploy** production để bản chạy dùng biến trỏ tới database mới (`APP_DATABASE_URL`, `GTM_BACKUP_DATABASE_URL` từ bước 1), rồi mới `pnpm vercel project resume`. Không resume trước khi `post-rebuild` và `check:db` đã PASS và bản deploy mới đã sẵn sàng.
6. Smoke như M7.3 (`pnpm smoke:prod --target production --mode with-data --viewer <email>`); đăng nhập bằng admin được giữ, xem lại và mở khoá từng người trên trang Users.

### 1.5 Sau sự cố Vercel hoặc Blob (tài khoản Vercel bị lộ, `BACKUP_ACCESS_KEY` lộ, file lạ trong store, cron báo file hôm nay không kiểm được chữ ký)
Khoá ký của cron nằm trên Vercel: ai chiếm được Vercel có thể ký một file backup giả hợp lệ. Vì vậy sau mọi sự cố như vậy:
1. Coi mọi file trong Blob **từ thời điểm sự cố** là không tin được. Chỉ khôi phục từ **file do Mac ký** (`pnpm restore <file> --signer mac`, tức các file `backup:now`) hoặc **file đã tải về Mac trước sự cố** (`~/GTM-backups`, `backup:pull` cũ). `restore` in người ký và thời điểm ký trước khi làm gì; tên file phải khớp ngày đã ký (file cũ đặt tên mới bị từ chối).
2. Thay khoá ký của cron: xoá `gtm-backup-cron-signing-key` và `gtm-backup-cron-verify-key` trong Keychain Access, `pnpm setup:keychain --backup-key` (tạo cặp mới, ghi lại `trust.ts`), commit + deploy, `pnpm setup:vercel-env --target production`, redeploy. Thay khoá truy cập backup: xoá `gtm-backup-access-key` trong Keychain Access, `pnpm setup:keychain` (tạo khoá mới), `pnpm setup:vercel-env --target production`, redeploy. **Lưu ý:** khoá mới chỉ có trong deploy mới. Mỗi deploy production cũ vẫn chạy ở URL riêng của nó (`<project>-<hash>.vercel.app`, không đổi được) với **khoá cũ**, nên ai có khoá cũ vẫn gọi được `/api/backup/access` ở đó (chỉ đọc file đã mã hoá). Sau khi thay khoá: kiểm Vercel → project → Settings → **Deployment Protection** đang bật và phủ các URL sinh tự động của production (Standard Protection: mọi URL trừ domain production), **hoặc** xoá các deploy production cũ (Deployments → … → Delete), chỉ giữ deploy hiện tại. Doctor không kiểm được mục này từ Mac; tự xác nhận. Không có token Blob tĩnh nào để thay: nếu có ai tạo lại `BLOB_READ_WRITE_TOKEN` thì xoá biến đó (doctor FAIL khi còn).
3. `pnpm backup:now` ngay sau khi xong (bản Mac ký, mới nhất).
4. Store chỉ được nối vào **Production** (doctor FAIL nếu nối thêm Preview/Development): deploy ở môi trường khác cũng có OIDC vào store, xoá hay cài file được.

Đường dựng lại và đường branch con được **diễn tập thật một lần ở M7.3** (database tạm không nối project, branch con tạo rồi xoá). Diễn tập cục bộ (P-11, AC-19) chạy trong bộ test integration: `tests/integration/backup-drill.test.ts`.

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
- Backup: cron hằng ngày → Blob (mục 1), `pnpm backup:now`, `pnpm backup:pull`, `pnpm restore`.
- Rotate mật khẩu role: `pnpm setup:roles --target production --rotate <role> [--resume]`.
