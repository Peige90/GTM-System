# SETUP — đưa GTM System lên Vercel + Neon lần đầu (M0.12)

Runbook cho **bạn** tự làm, theo đúng thứ tự. Mỗi bước có: **làm gì**, **ở đâu**, **lệnh**, **cách kiểm**, **điều cấm**.
Mọi lệnh `pnpm …` chạy trong thư mục `app/` trên Mac. Kết quả kiểm (doctor, gate, check-db, backup) được lưu vào `~/GTM-evidence/`.

Nguyên tắc chung (áp cho mọi phase):

- **Không bao giờ** dán mật khẩu/secret vào chat, terminal, file `.env`, ghi chú, SQL editor hay issue. Secret được sinh thẳng vào Keychain và chỉ đi ra qua stdin của tiến trình con hoặc kết nối TLS.
- Mọi thao tác tài khoản trên web (tạo/đổi mật khẩu, MFA, nối/gỡ tích hợp, xoá biến) là **bạn** làm.
- Khi macOS hỏi quyền đọc Keychain cho `gtm-admin` hoặc `gtm-auth-secret`: chỉ bấm **Allow**. **Không bấm "Always Allow"** (bấm là `security` được tin vĩnh viễn, mất lớp bảo vệ; doctor sẽ báo FAIL).
- Lệnh ghi vào production (`db:migrate:prod`, `setup:roles`, `create-admin`, `unlock-user`) hỏi bạn **gõ lại tên database** (`neondb`). Không có cờ bỏ qua.
- Push lên `main` = deploy production. Chỉ push khi bạn chủ động muốn.
- Chạy `pnpm setup:doctor` bất cứ lúc nào: chỉ đọc, in PASS / FAIL / TODO kèm cách sửa, không in secret.

Vùng: database Neon ở **us-east-2 (Ohio)**, function Vercel ở **`cle1` (Cleveland)** cùng vùng (`vercel.json`). Dữ liệu khách hàng nằm ở Mỹ; mỗi request từ Việt Nam chậm thêm khoảng 200–250 ms.

---

## Phase 0 — Khẩn (làm trước mọi thứ)

Mật khẩu role chủ `neondb_owner` đã bị dán vào chat ⇒ coi là đã lộ. Nó còn nằm trong **bản ghi (transcript) của cuộc chat** đó, nên chỉ đổi mật khẩu mới vô hiệu hoá được nó.

1. **Gỡ nối database khỏi project Vercel** — *ở đâu:* Vercel → Storage → database GTM → tab Projects → **Disconnect** project.
   Nếu không gỡ được: Vercel → Project → Settings → Environment Variables → xoá **mọi** biến `DATABASE_URL*`, `POSTGRES_*`, `PG*` (và `NEON_*` nếu có) ở **cả ba** môi trường Production, Preview, Development.
2. **Xoá mọi branch con** của project Neon (Neon console → Branches): chỉ giữ branch chính (`main`/production). Branch con (kể cả branch preview do tích hợp tạo) giữ **bản sao riêng của các role, với mật khẩu cũ đã lộ**; reset trên branch chính không đổi mật khẩu trên branch con.
3. **Sau đó** mới reset mật khẩu `neondb_owner` — *ở đâu:* Neon console (mở từ Vercel Storage → Open in Neon) → Roles → `neondb_owner` → Reset password. Neon hiện mật khẩu mới **một lần**: **chưa copy vội**, để đó tới phase 4 (hoặc reset lại lúc phase 4).
4. **Xác nhận reset đã xảy ra thật:** trong Neon console, mục Roles của branch chính phải ghi thời điểm đổi mật khẩu vừa rồi (hoặc reset thêm một lần nữa cho chắc). `pnpm setup:keychain` sẽ hỏi bạn gõ `yes` để xác nhận điều này; đừng gõ nếu chưa chắc. Sau phase 4, `check:db` đăng nhập bằng mật khẩu trong Keychain: chạy được tức là Keychain giữ mật khẩu **mới**.
- **Kiểm:** sau phase 1, `pnpm setup:doctor` dòng "Vercel: no DB variable except APP_DATABASE_URL" là PASS; Neon console chỉ còn branch chính.
- **Cấm:** làm ngược thứ tự (reset trước, gỡ nối sau): tích hợp còn nối có thể đẩy mật khẩu mới vào lại Vercel.

## Phase 1 — Mac

| Việc | Lệnh / nơi làm | Kiểm |
|---|---|---|
| U1: bật MFA cho GitHub, Vercel, email | trang bảo mật của từng tài khoản | bạn tự xác nhận (doctor ghi TODO "MFA") |
| U2: bật FileVault | System Settings → Privacy & Security → FileVault | doctor: `FileVault on` PASS |
| Homebrew | https://brew.sh | `brew --version` |
| U6: công cụ Postgres | `brew install libpq postgresql@17` (major ≥ bản của Neon, ghi ở phase 2) | doctor: `pg_dump … major >= GTM_PROD_PG_MAJOR` PASS |
| Cài Vercel CLI bản pin (thư mục riêng, có lockfile) | `pnpm vercel:install` | — |
| Đăng nhập Vercel CLI | `pnpm vercel login` | — |
| Nối thư mục với project | `pnpm vercel link` → chọn **đúng** project GTM (tạo `.vercel/`, đã gitignore) | doctor: `Vercel CLI 69.2.0` và `Vercel project linked` PASS |

- **Cấm:** cài `vercel` global hay thêm vào `package.json` của app; chỉ dùng `pnpm vercel …` (bản pin `69.2.0` trong `tools/vercel-cli/`). Xong setup có thể `pnpm vercel logout`.

## Phase 2 — Neon console + `prod.env`

1. Trong Neon console:
   - **Data API: tắt.** **Neon Auth: tắt.** (Bật chúng tạo role `authenticated`/`anonymous` và endpoint HTTP; check-db sẽ FAIL.)
   - **Không** tạo branch cho preview deployment.
   - Autoscaling tối đa **0,25–0,5 CU**.
   - Ghi lại **major version** Postgres (ví dụ 17).
2. Tạo file `~/.config/gtm/prod.env` (chỉ giá trị **không bí mật**), rồi `chmod 600`:

```sh
mkdir -p ~/.config/gtm
cat > ~/.config/gtm/prod.env <<'EOF'
# GTM production — non-secret coordinates only. Passwords live in Keychain.
GTM_PROD_POOLER_HOST=ep-little-leaf-begnih20-pooler.c-9.us-east-2.aws.neon.tech
GTM_PROD_DIRECT_HOST=ep-little-leaf-begnih20.c-9.us-east-2.aws.neon.tech
GTM_PROD_DATABASE=neondb
GTM_PROD_OWNER_ROLE=neondb_owner
# Domain production chính tắc (cũng là BETTER_AUTH_URL). Không đặt sau Deployment Protection.
GTM_PROD_URL=https://<domain-production-của-bạn>
# Major version Postgres ghi ở bước 1
GTM_PROD_PG_MAJOR=17
EOF
chmod 600 ~/.config/gtm/prod.env
```

- **Kiểm:** doctor dòng `prod.env valid` PASS (file của chính bạn, quyền 600, đủ khoá, cả hai host kết thúc bằng `.neon.tech`, host pooled có `-pooler`, host direct không có, URL là `https://` không có đường dẫn).
- **Cấm:** ghi mật khẩu hay chuỗi kết nối đầy đủ vào `prod.env`.

## Phase 3 — Backup thử trên Postgres trong máy

Chạy một Postgres trong máy (ví dụ `brew services start postgresql@17`), rồi:

```sh
createdb gtm_selftest
GTM_LOCAL_DATABASE_URL=postgres://$USER@localhost:5432/gtm_selftest pnpm db:migrate
GTM_LOCAL_BACKUP_URL=postgres://$USER@localhost:5432/gtm_selftest pnpm exec tsx tools/backup/backup.ts --target local
GTM_LOCAL_RESTORE_URL=postgres://$USER@localhost:5432/postgres pnpm restore:local ~/GTM-backups/gtm-<ngày>.dump
```

- Chưa migrate (chưa có schema `gtm`) ⇒ backup "bỏ qua" là đúng. Đã migrate (có thể thêm dữ liệu tổng hợp) ⇒ restore phải báo "row counts match the manifest".
- **Kiểm:** restore PASS.
- **Cấm:** dùng dữ liệu khách hàng thật cho bài thử này.

## Phase 4 — Keychain và role database

Trước khi chạy: **tắt Handoff / Universal Clipboard** (System Settings → General → AirDrop & Handoff → tắt "Allow Handoff between this Mac and your iCloud devices") để clipboard không đồng bộ sang iPhone/iPad, và **tạm dừng mọi trình quản lý clipboard** (Raycast, Alfred, Paste, Maccy…) để chúng không lưu lịch sử. Bật lại sau phase 4.

1. `pnpm setup:keychain`
   - Sinh thẳng vào Keychain (bỏ qua item đã có, **không bao giờ ghi đè**): `gtm-app`, `gtm-backup`, `gtm-cron-secret`, `gtm-auth-secret` (ACL hỏi mỗi lần đọc).
   - Hỏi bạn xác nhận đã làm phase 0 (gõ `yes`), rồi bảo bạn **copy mật khẩu mới** của `neondb_owner` từ Neon console và nhấn Enter ⇒ script đọc clipboard, lưu `gtm-admin` (ACL hỏi mỗi lần đọc), **xoá clipboard**. Neon console là nơi duy nhất mật khẩu đó hiện ra.
   - Clipboard phải **chỉ** chứa mật khẩu: 12–128 ký tự chữ, số hoặc `_` (dạng `npg_…`). Khác dạng đó (có khoảng trắng, ký tự khác, cả câu) ⇒ script từ chối, không lưu gì, vẫn xoá clipboard; copy lại cho đúng rồi chạy lại.
2. `pnpm setup:roles --target production` → gõ lại `neondb`.
   - Đăng nhập `neondb_owner` qua host **direct**, TLS verify-full; tạo `gtm_app`, `gtm_backup` **bằng SQL** (nên không vào `neon_superuser`) với mật khẩu lấy từ Keychain; đăng nhập thử từng role; dọn `pg_stat_statements` nếu có câu `CREATE ROLE … PASSWORD` (không đủ quyền thì in cảnh báo và hướng dẫn, không dừng).
   - **Rủi ro còn lại:** `CREATE/ALTER ROLE` không nhận tham số bind, nên mật khẩu nằm trong text câu lệnh (gửi qua TLS, không bao giờ in ra). Neon không nhận hash SCRAM dựng sẵn, nên không tránh được. Script kiểm `pg_roles` ngay trước mỗi câu để các lỗi đoán trước được (role đã có / chưa có) không xảy ra; nhưng nếu câu lệnh **vẫn lỗi** trên server, text của nó (kèm mật khẩu) có thể nằm trong log server của Neon hoặc `pg_stat_statements`. Khi đó: chạy `pnpm setup:roles --target production --rotate <role>` để đổi sang mật khẩu mới (câu `ALTER` thành công không để lại bản lỗi).
- **Kiểm:** `pnpm check:db --target production --roles-only` PASS: hai role tồn tại, đăng nhập được bằng mật khẩu Keychain, không `neon_superuser`/`SUPERUSER`/`CREATEROLE`/`CREATEDB`, không có role `authenticated`/`anonymous`.
- **Cấm:** tạo role trong Neon console/API/CLI (role đó thành thành viên `neon_superuser`); gõ mật khẩu role vào SQL editor.

Đổi mật khẩu role về sau: `pnpm setup:roles --target production --rotate gtm_app` (hoặc `gtm_backup`). Thứ tự an toàn: mật khẩu mới vào item tạm `gtm-app.next` → `ALTER ROLE` → đăng nhập thử → thay item chính, xoá item tạm. Lỗi giữa chừng: chạy lại với `--rotate gtm_app --resume`. `--rotate` không kèm `--resume` bị từ chối khi còn item `.next`. **Rotate `gtm_app` làm app ngừng chạy** cho tới khi chạy `pnpm setup:vercel-env --target production` và redeploy (phase 5, 7).

## Phase 5 — Biến môi trường Vercel

`pnpm setup:vercel-env --target production` → **gõ lại tên database** (`neondb`, như các lệnh ghi khác; chọn tên database thay vì tên project Vercel để mọi lệnh production hỏi cùng một thứ). macOS hỏi quyền đọc `gtm-auth-secret`: bấm **Allow**. Đẩy lên **Production** qua stdin, không xuống dòng:

| Biến | Giá trị | Loại |
|---|---|---|
| `APP_DATABASE_URL` | host **pooled**, role `gtm_app`, mật khẩu Keychain (ghép trong bộ nhớ), `?channel_binding=require` | secret |
| `BETTER_AUTH_SECRET` | Keychain `gtm-auth-secret` | secret |
| `CRON_SECRET` | Keychain `gtm-cron-secret` | secret |
| `BETTER_AUTH_URL` | `GTM_PROD_URL` | config |
| `APP_TIMEZONE` | `Asia/Ho_Chi_Minh` | config |
| `ENABLE_EXPERIMENTAL_COREPACK` | `1` (để Vercel dùng đúng `pnpm@12` ghi trong `packageManager`) | config |

- **Kiểm:** cuối lệnh in kết quả `vercel env ls`; doctor: "variables only in Production" và "Production variables set" PASS, không biến DB nào khác.
- **Dự phòng** nếu CLI lỗi: nhập tay trong dashboard Vercel (Settings → Environment Variables, chỉ Production), không để ký tự xuống dòng ở cuối. Cách này **làm lộ secret**: bạn phải mở Keychain Access, bấm "Show password" (secret hiện trên màn hình) và copy qua clipboard. Làm với Handoff và trình quản lý clipboard đang tắt; xong thì **xoá clipboard** (`pbcopy </dev/null`). `APP_DATABASE_URL` phải đúng dạng `postgresql://gtm_app:<mật khẩu>@<host pooled>/neondb?channel_binding=require`.
- **Cấm:** đặt biến ở Preview/Development; dán secret vào chat hay file.

## Phase 6 — Gate M0.11 (P-7)

`pnpm gate:pooler-lock --target production`

- **Kiểm:** in `GATE M0.11 PASSED (P-7)` và lưu log `~/GTM-evidence/gate-m0.11-<thời điểm>.log`.
- **Không đạt:** `pnpm setup:vercel-env --target production --direct` (đổi `APP_DATABASE_URL` sang host direct), redeploy, chạy lại gate.

## Phase 7 — Bootstrap production

1. `pnpm db:migrate:prod` → gõ lại `neondb`. Script chạy backup trước (lần đầu "bỏ qua" vì chưa có schema), kiểm nhãn `app_meta.environment` **trước** khi áp migration, rồi ghi nhãn `production`.
2. `pnpm check:db --target production` → P-6 đầy đủ PASS.
3. **Redeploy** production: Vercel → Deployments → bản mới nhất → Redeploy (hoặc `pnpm vercel deploy --prod`), **sau** lần đổi biến cuối cùng.
4. `pnpm create-admin --target production` (U9) → gõ lại `neondb`, nhập email, tên, mật khẩu (ẩn, 12–128 ký tự).
5. Đăng nhập trên `GTM_PROD_URL`.
6. `pnpm check:db --target production --cron` → 401 (không header), 401 (sai secret), 200 (đúng secret).
7. **Canary HMAC:** trên web, đăng nhập **sai mật khẩu một lần** với một email canary (không cần tồn tại). Rồi
   `pnpm check:db --target production --hmac-canary <email>` (chỉ đọc) phải PASS: có dòng `auth_failures` với hash khớp khoá trong Keychain.
   Sau đó `pnpm unlock-user --target production <email>` xoá dòng đó (trả lời `N` khi hỏi đặt mật khẩu mới). **Nếu xoá 0 dòng: dừng lại**, khoá trong Keychain lệch với Vercel.
- **Kiểm:** P-6 PASS; deployment mới hơn lần đổi biến cuối; đăng nhập được; cron 401/401/200; canary khớp; unlock-user xoá ≥ 1 dòng.
- **Migration lỗi giữa chừng** (database chưa có dữ liệu): bằng role chủ chạy `DROP SCHEMA gtm CASCADE; DROP SCHEMA drizzle CASCADE;` (hoặc tạo lại database) rồi chạy lại bước 1.

## Phase 8 — Sau bootstrap

1. `tools/backup/install-launchd.sh` (backup hằng tuần + cảnh báo khi bản mới nhất cũ hơn 8 ngày).
2. Backup thật đầu tiên (đã có schema): `pnpm backup` hoặc nhấp đúp `tools/backup/Backup_GTM.command`.
3. U12: Firewall Vercel nếu gói có rule giới hạn request.
4. `pnpm vercel logout` nếu không cần CLI nữa.
- **Kiểm:** `pnpm backup:check-fresh` PASS; có `~/GTM-backups/gtm-<ngày>.dump` + `.manifest.json`; `~/GTM-evidence/backup.log` ghi lần chạy.

---

## Ghi chú

- **Cron gói Hobby** chạy trong khoảng giờ đã đặt (19:00–19:59 UTC), không đúng phút.
- **Import repo vào Vercel** deploy `main` ngay khi chưa có biến: build qua, runtime 500, cron gọi lỗi — **bình thường**, hết sau redeploy ở phase 7.
- **Domain production chính tắc** không được nằm sau Deployment Protection (nếu có, cron và đăng nhập không chạy).
- **Branch protection** cho repo private cần gói GitHub trả phí: bỏ qua.
- **Gói Vercel Hobby** chỉ cho dùng phi thương mại; cân nhắc Pro là quyết định của bạn.
- Rotate `BETTER_AUTH_SECRET` / `CRON_SECRET` **không** thuộc runbook này; `setup:keychain` không bao giờ ghi đè hai item đó.
- Mọi lệnh production từ chối chạy khi biến `GTM_KEYCHAIN_PREFIX` khác mặc định (biến này chỉ dành cho test).
- Test chỉ chạy trên Mac (Keychain): `pnpm test:macos` (dùng keychain tạm, không đụng login keychain).
