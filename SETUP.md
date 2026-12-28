# SETUP — đưa GTM System lên Vercel + Neon lần đầu (M0.12)

Runbook cho **bạn** tự làm, theo đúng thứ tự. Mỗi bước có: **làm gì**, **ở đâu**, **lệnh**, **cách kiểm**, **điều cấm**.
Mọi lệnh `pnpm …` chạy trong thư mục `app/` trên Mac. Kết quả kiểm (doctor, gate, check-db, backup) được lưu vào `~/GTM-evidence/`.

Nguyên tắc chung (áp cho mọi phase):

- **Không bao giờ** dán mật khẩu/secret vào chat, terminal, file `.env`, ghi chú, SQL editor hay issue. Secret được sinh thẳng vào Keychain và chỉ đi ra qua stdin của tiến trình con hoặc kết nối TLS.
- Mọi thao tác tài khoản trên web (tạo/đổi mật khẩu, MFA, nối/gỡ tích hợp, xoá biến) là **bạn** làm.
- Khi macOS hỏi quyền đọc Keychain cho `gtm-admin`, `gtm-auth-secret`, `gtm-pre-pii-key`, `gtm-backup-private-key`, `gtm-backup-cron-signing-key`, `gtm-backup-mac-signing-key` hoặc `gtm-backup-access-key`: chỉ bấm **Allow**. **Không bấm "Always Allow"** (bấm là `security` được tin vĩnh viễn, mất lớp bảo vệ; doctor sẽ báo FAIL).
- Lệnh ghi vào production (`db:migrate:prod`, `setup:roles`, `setup:vercel-env`, `create-admin`, `unlock-user`, `post-rebuild`) hỏi bạn **gõ lại tên database** (`neondb`). Không có cờ bỏ qua.
- Push lên `main` = deploy production. Chỉ push khi bạn chủ động muốn.
- Chạy `pnpm setup:doctor` bất cứ lúc nào: chỉ đọc, in PASS / WARN / FAIL / TODO kèm cách sửa, không in secret. WARN = rủi ro bạn đã chấp nhận, không chặn.
- Vận hành sau khi chạy thật (khôi phục, Attack Mode, CU-hour, rollback, quy tắc push): [docs/operations.md](docs/operations.md).

Vùng: database Neon ở **us-east-2 (Ohio)**, function Vercel ở **`cle1` (Cleveland)** cùng vùng (`vercel.json`). Dữ liệu khách hàng nằm ở Mỹ; mỗi request từ Việt Nam chậm thêm khoảng 200–250 ms.

---

## Phase 0 — Hiện trạng theo quyết định 17/12 và phạm vi tích hợp

Quyết định của bạn ngày 17/12 (đã ghi vào plan): (1) tích hợp Neon **vẫn nối** với project Vercel; (2) hiện **không có branch con** nào trong Neon; (3) mật khẩu `neondb_owner` **không reset**.

**Rủi ro còn lại (nói một lần, rõ ràng):** mật khẩu `neondb_owner` đã bị dán vào chat ngày 17/12 và **chưa đổi**, nên vẫn dùng được với bất kỳ ai có bản ghi cuộc chat đó; và chuỗi kết nối của role chủ (biến tích hợp `DATABASE_URL*`, `POSTGRES_*`, `PG*`) nằm trong **môi trường chạy của app** trên Vercel, nên lớp bảo vệ "app chỉ dùng `gtm_app`" mất tác dụng nếu env bị lộ hoặc có dependency độc. Chấp nhận được khi chưa có dữ liệu khách hàng. **Trước khi nạp dữ liệu thật** có cổng **G-PII** (trước M7.4): lệnh xác nhận in lại rủi ro này và bạn chọn `RESET-DONE`, `SCOPED` hoặc `ACCEPT-RISK`, kèm `check:db --pre-pii`.

1. **Giới hạn tích hợp chỉ ở Production (khuyến nghị):** Vercel → Storage → database GTM → tab Projects → project GTM → chỉnh environments chỉ còn **Production** (giữ nối, đúng quyết định 17/12). Rồi ghi lựa chọn:
   - Đã giới hạn: `pnpm setup:decide integration-scope production-only`
   - Giữ ở mọi môi trường và chấp nhận: `pnpm setup:decide integration-scope all-envs-accepted`
   Lựa chọn lưu ở `~/.config/gtm/decisions.json` (quyền 600, kèm thời điểm). Đổi ý thì chạy lại lệnh.
2. **Branch con:** hiện không có — đây là **hiện trạng**, không phải lệnh cấm. Diễn tập branch con ở M7.3 vẫn làm (tạo rồi xoá ngay). Nếu sau này có branch con ngoài diễn tập, xoá nó: branch con giữ bản sao riêng của các role.
- **Kiểm (sau phase 1, khi CLI đã link):** `pnpm setup:doctor`:
  - "Neon integration variables in Production" = **WARN** (đã chấp nhận 17/12) — bình thường.
  - "Neon integration variables outside Production": **FAIL** khi chưa ghi lựa chọn; **WARN** nếu đã chọn `all-envs-accepted`; **FAIL** nếu đã chọn `production-only` mà biến vẫn còn ở Preview/Development (chưa áp trong Vercel); PASS khi không còn biến nào ngoài Production.
- **Cấm:** **không bao giờ chạy `vercel env pull`**, `vercel pull`, `vercel build` hay `vercel dev` (kể cả qua `pnpm vercel …`), và trả lời **No** khi `vercel link` hỏi kéo biến về `.env.local`: các lệnh này ghi chuỗi kết nối của role chủ ra file trên ổ đĩa. Không dán mật khẩu role chủ vào chat lần nữa.

## Phase 1 — Mac

| Việc | Lệnh / nơi làm | Kiểm |
|---|---|---|
| U1: bật MFA cho GitHub, Vercel, email | trang bảo mật của từng tài khoản | bạn tự xác nhận (doctor ghi TODO "MFA") |
| U2: bật FileVault | System Settings → Privacy & Security → FileVault | doctor: `FileVault on` PASS |
| Cài Vercel CLI bản pin (thư mục riêng, có lockfile) | `pnpm vercel:install` | — |
| Đăng nhập Vercel CLI | `pnpm vercel login` | — |
| Nối thư mục với project | `pnpm vercel link` (**không** thêm `--yes`) → chọn **đúng** project GTM (tạo `.vercel/`, đã gitignore). Cuối cùng CLI 69.2.0 hỏi *"Pull development environment variables into .env.local?"* với mặc định **Yes**: gõ **`n`** rồi Enter (Enter trống = Yes = kéo biến về đĩa; `--yes` thì kéo luôn không hỏi) | doctor: `Vercel CLI 69.2.0`, `Vercel project linked` và `No env files written by the Vercel CLI` PASS |

- **Không cần cài Homebrew, libpq hay Postgres** (quyết định 27/12, U6 bỏ): backup và khôi phục do script của app làm (Node, chạy bằng `pnpm`); Postgres tạm cho diễn tập khôi phục được dựng tự động trong thư mục tạm rồi xoá.
- **`vercel link` với project nối Git (27/12):** CLI 69.2.0 có thể chọn **liên kết theo repo** — ghi `.vercel/repo.json` (không có `project.json`), **không hỏi** câu "Pull … into .env.local?", và **vẫn tự ghi `.env.local`** (lần chạy 27/12 ghi một `VERCEL_OIDC_TOKEN`). Doctor chấp nhận cả `project.json` lẫn `repo.json` (đúng một project có thư mục `.`). Thấy doctor FAIL "No env files written by the Vercel CLI" thì **xoá ngay file đó** (`rm .env.local`); quy tắc không đổi: không giữ file env nào do CLI ghi.
- **Cấm:** cài `vercel` global hay thêm vào `package.json` của app; chỉ dùng `pnpm vercel …` (bản pin `69.2.0` trong `tools/vercel-cli/`). Xong setup có thể `pnpm vercel logout`.
- **Cấm:** `vercel env pull`, `vercel pull`, `vercel build`, `vercel dev` (kể cả qua `pnpm vercel …`): cả bốn có thể ghi biến môi trường — gồm chuỗi kết nối role chủ của tích hợp Neon — ra file trên đĩa (`.env.local`, `.vercel/.env.*.local`). Lỡ chạy: xoá ngay các file đó; doctor FAIL khi thấy chúng.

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
# ID của Blob store backup (Vercel → Storage → store → ID, dạng store_…; không bí mật). Thêm sau phase 5b.
# backup:status / backup:pull chỉ tải từ <id>.private.blob.vercel-storage.com.
# GTM_BLOB_STORE_ID=store_xxxxxxxxxxxxxxxx
EOF
chmod 600 ~/.config/gtm/prod.env
```

- **Kiểm:** doctor dòng `prod.env valid` PASS (file của chính bạn, quyền 600, đủ khoá, cả hai host kết thúc bằng `.neon.tech`, host pooled có `-pooler`, host direct không có, URL là `https://` không có đường dẫn).
- **Cấm:** ghi mật khẩu hay chuỗi kết nối đầy đủ vào `prod.env`.

## Phase 3 — (bỏ) Backup thử trên Postgres trong máy

Không còn bước này: backup giờ do app tự làm (cron hằng ngày → Blob store private, mã hoá), diễn tập khôi phục làm ở phase 8 bằng `pnpm restore` (Postgres tạm tự dựng, không cài gì). Bài thử cục bộ với dữ liệu tổng hợp chạy trong bộ test (`tests/integration/backup-drill.test.ts`).

## Phase 4 — Keychain và role database

Trước khi chạy: **tắt Handoff / Universal Clipboard** (System Settings → General → AirDrop & Handoff → tắt "Allow Handoff between this Mac and your iCloud devices") để clipboard không đồng bộ sang iPhone/iPad, và **tạm dừng mọi trình quản lý clipboard** (Raycast, Alfred, Paste, Maccy…) để chúng không lưu lịch sử. Bật lại sau phase 4.

1. `pnpm setup:keychain`
   - Sinh thẳng vào Keychain (bỏ qua item đã có, **không bao giờ ghi đè**): `gtm-app`, `gtm-backup`, `gtm-cron-secret`, `gtm-auth-secret`, `gtm-pre-pii-key` và `gtm-backup-access-key` (ba item sau ACL hỏi mỗi lần đọc; `gtm-backup-access-key` là khoá ký các yêu cầu `backup:status`/`backup:pull` gửi tới app, đẩy lên Vercel ở phase 5), và **cặp khoá backup** RSA 4096: `gtm-backup-private-key` (khoá giải mã, ACL hỏi mỗi lần đọc, **không bao giờ rời Mac**) + `gtm-backup-public-key` (khoá công khai, không bí mật, đẩy lên Vercel ở phase 5), và **hai cặp khoá ký** Ed25519: `gtm-backup-cron-signing-key` (đẩy lên Vercel ở phase 5 cho cron) và `gtm-backup-mac-signing-key` (chỉ cho `backup:now` trên Mac), cả hai ACL hỏi mỗi lần đọc, kèm khoá kiểm chữ ký (`…-verify-key`, không bí mật). Đã chạy phase 4 từ trước: `pnpm setup:keychain --backup-key` chỉ tạo các khoá backup.
   - Lệnh **ghi khoá công khai vào `src/server/backup/trust.ts`** (key id mã hoá + hai khoá kiểm chữ ký; không có gì bí mật). **Commit và deploy file đó**: chưa ghim thì cron không ghi backup và `restore` từ chối mọi file. Không bao giờ thay khoá trong file mà không có lý do (doctor FAIL khi Keychain và file lệch nhau).
   - **Cất một bản khoá giải mã ngoài máy ngay** (bắt buộc): Keychain Access → tìm `gtm-backup-private-key` → mở → tick "Show password" (macOS hỏi mật khẩu máy) → copy → dán vào trình quản lý mật khẩu (ghi chú bảo mật, tên "GTM backup private key", kèm key id script in ra) → xoá clipboard (`pbcopy </dev/null`). Mất Mac **và** mất bản này = mọi backup không đọc được, không ai (kể cả Vercel) khôi phục được.
   - Mật khẩu `neondb_owner` (theo quyết định 17/12: không reset) lấy từ **biến tích hợp trên Vercel**: Vercel → project GTM → Settings → Environment Variables → `PGPASSWORD` (hoặc phần mật khẩu trong `DATABASE_URL_UNPOOLED`, giữa `neondb_owner:` và `@`) → **Reveal** → copy **chỉ mật khẩu**. Script giải thích nguồn này một lần, bạn nhấn Enter ⇒ script đọc clipboard, lưu `gtm-admin` (ACL hỏi mỗi lần đọc), **xoá clipboard**. Không có câu hỏi "đã reset chưa".
   - Clipboard phải **chỉ** chứa mật khẩu: 12–128 ký tự chữ, số hoặc `_` (dạng `npg_…`). Khác dạng đó (có khoảng trắng, ký tự khác, cả câu) ⇒ script từ chối, không lưu gì, vẫn xoá clipboard; copy lại cho đúng rồi chạy lại.
2. `pnpm setup:roles --target production` → gõ lại `neondb`.
   - Đăng nhập `neondb_owner` qua host **direct**, TLS verify-full; tạo `gtm_app`, `gtm_backup` **bằng SQL** (nên không vào `neon_superuser`) với mật khẩu lấy từ Keychain; đăng nhập thử từng role; dọn `pg_stat_statements` nếu có câu `CREATE ROLE … PASSWORD` (không đủ quyền thì in cảnh báo và hướng dẫn, không dừng).
   - **Rủi ro còn lại:** `CREATE/ALTER ROLE` không nhận tham số bind, nên mật khẩu nằm trong text câu lệnh (gửi qua TLS, không bao giờ in ra). Neon không nhận hash SCRAM dựng sẵn, nên không tránh được. Script kiểm `pg_roles` ngay trước mỗi câu để các lỗi đoán trước được (role đã có / chưa có) không xảy ra; nhưng nếu câu lệnh **vẫn lỗi** trên server, text của nó (kèm mật khẩu) có thể nằm trong log server của Neon hoặc `pg_stat_statements`. Khi đó: chạy `pnpm setup:roles --target production --rotate <role>` để đổi sang mật khẩu mới (câu `ALTER` thành công không để lại bản lỗi).
- **Kiểm:** `pnpm check:db --target production --roles-only` PASS: hai role tồn tại, đăng nhập được bằng mật khẩu Keychain, không `neon_superuser`/`SUPERUSER`/`CREATEROLE`/`CREATEDB`, không có role `authenticated`/`anonymous`.
- **Cấm:** tạo role trong Neon console/API/CLI (role đó thành thành viên `neon_superuser`); gõ mật khẩu role vào SQL editor; `vercel env pull` để lấy mật khẩu (ghi chuỗi role chủ ra `.env.local`).

Đổi mật khẩu role về sau: `pnpm setup:roles --target production --rotate gtm_app` (hoặc `gtm_backup`). Thứ tự an toàn: mật khẩu mới vào item tạm `gtm-app.next` → `ALTER ROLE` → đăng nhập thử → thay item chính, xoá item tạm. Lỗi giữa chừng: chạy lại với `--rotate gtm_app --resume`. `--rotate` không kèm `--resume` bị từ chối khi còn item `.next`. **Rotate `gtm_app` làm app ngừng chạy**, **rotate `gtm_backup` làm backup hằng ngày ngừng** (biến `GTM_BACKUP_DATABASE_URL`), cho tới khi chạy `pnpm setup:vercel-env --target production` và redeploy (phase 5, 7). Mỗi lần rotate thành công được ghi vào `~/.config/gtm/rotations.json`: cổng G-PII với lựa chọn `ACCEPT-RISK`/`SCOPED` đòi **cả hai** role đã rotate trong 7 ngày.

## Phase 5 — Biến môi trường Vercel

`pnpm setup:vercel-env --target production` → **gõ lại tên database** (`neondb`, như các lệnh ghi khác; chọn tên database thay vì tên project Vercel để mọi lệnh production hỏi cùng một thứ). macOS hỏi quyền đọc `gtm-auth-secret`, `gtm-backup-cron-signing-key`, `gtm-backup-access-key`: bấm **Allow**. Đẩy lên **Production** qua stdin, không xuống dòng:

| Biến | Giá trị | Loại |
|---|---|---|
| `APP_DATABASE_URL` | host **pooled**, role `gtm_app`, mật khẩu Keychain (ghép trong bộ nhớ), `?channel_binding=require` | secret |
| `BETTER_AUTH_SECRET` | Keychain `gtm-auth-secret` | secret |
| `CRON_SECRET` | Keychain `gtm-cron-secret` | secret |
| `BETTER_AUTH_URL` | `GTM_PROD_URL` | config |
| `APP_TIMEZONE` | `Asia/Ho_Chi_Minh` | config |
| `ENABLE_EXPERIMENTAL_COREPACK` | `1` (để Vercel dùng đúng `pnpm@12` ghi trong `packageManager`) | config |
| `GTM_BACKUP_DATABASE_URL` | host **direct**, role chỉ đọc `gtm_backup`, mật khẩu Keychain, `?channel_binding=require` (cron backup) | secret |
| `GTM_BACKUP_PUBLIC_KEY` | Keychain `gtm-backup-public-key` (chỉ khoá công khai: Vercel ghi được backup, không đọc được; cron từ chối khoá khác khoá ghim) | config |
| `GTM_BACKUP_SIGNING_KEY` | Keychain `gtm-backup-cron-signing-key` (khoá ký backup của cron) | secret |
| `BACKUP_ACCESS_KEY` | Keychain `gtm-backup-access-key` (app kiểm chữ ký HMAC của `backup:status`/`backup:pull` tại `POST /api/backup/access`; thiếu thì endpoint trả 503) | secret |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Keychain `gtm-google-client-id` / `gtm-google-client-secret`, **chỉ khi đã có cả hai** (phase 9; không có thì lệnh in "skipped") | config / secret |

- **Kiểm:** cuối lệnh in kết quả `vercel env ls`; doctor: "app variables only in Production" và "Production variables set" PASS. Biến tích hợp Neon được chấm theo phase 0 (WARN ở Production là bình thường).
- **Dự phòng** nếu CLI lỗi: nhập tay trong dashboard Vercel (Settings → Environment Variables, chỉ Production), không để ký tự xuống dòng ở cuối. Cách này **làm lộ secret**: bạn phải mở Keychain Access, bấm "Show password" (secret hiện trên màn hình) và copy qua clipboard. Làm với Handoff và trình quản lý clipboard đang tắt; xong thì **xoá clipboard** (`pbcopy </dev/null`). `APP_DATABASE_URL` phải đúng dạng `postgresql://gtm_app:<mật khẩu>@<host pooled>/neondb?channel_binding=require`.
- **Cấm:** đặt biến ở Preview/Development; dán secret vào chat hay file.

## Phase 5b — Blob store private cho backup (quyết định 27/12; xác thực OIDC từ 28/12)

Vercel Blob giờ xác thực bằng **OIDC**: function của app tự có token ngắn hạn cho từng request, **không có token tĩnh nào để copy** (CLI 69.2.0 in "Success" cho `--add-rw-token` nhưng không ghi `BLOB_READ_WRITE_TOKEN`). Mac không gọi Blob trực tiếp nữa: `backup:status` và `backup:pull` hỏi app qua `POST /api/backup/access` (ký HMAC bằng `gtm-backup-access-key`), app trả danh sách hoặc một URL tải có chữ ký, hạn 10 phút, chỉ GET đúng một file.

1. Vercel → **Storage** → **Create** → **Blob** → đặt tên (ví dụ `gtm-backups`), chọn **Private** (không phải Public), vùng gần `cle1` (US East).
2. Nối store vào project: tab **Projects** của store → **Connect Project** → project GTM → environments **chỉ Production** (hoặc `pnpm vercel storage connect` rồi chỉnh environments trong dashboard). Việc nối thêm biến `BLOB_STORE_ID` (và `BLOB_WEBHOOK_PUBLIC_KEY`), **không có token để copy**. Đây là store **riêng** cho backup; không dùng chung cho thứ khác.
3. `pnpm setup:keychain` (tạo `gtm-backup-access-key` nếu chưa có; item cũ giữ nguyên) rồi `pnpm setup:vercel-env --target production` (đẩy `BACKUP_ACCESS_KEY`).
3b. Ghi ID của store vào `~/.config/gtm/prod.env`: `GTM_BLOB_STORE_ID=store_…` (trang store trên Vercel; không bí mật). Mac chỉ tải backup từ đúng host của store này; thiếu dòng này `backup:status`/`backup:pull` từ chối chạy.
4. **Redeploy** production (biến mới chỉ có hiệu lực sau deploy).
- **Kiểm:** doctor: `GTM_BACKUP_DATABASE_URL`, `GTM_BACKUP_PUBLIC_KEY`, `GTM_BACKUP_SIGNING_KEY`, `BACKUP_ACCESS_KEY` có ở Production ("Production variables set" PASS); "Backup Blob store connected to Production (BLOB_STORE_ID, OIDC)" PASS (**FAIL** nếu store còn nối Preview/Development: deploy ở đó xoá hoặc cài file backup giả được bằng OIDC — sửa: Vercel → Storage → store backup → Projects: chỉ Production); "prod.env GTM_BLOB_STORE_ID" PASS; Keychain `gtm-backup-access-key` PASS; "Backup keys pinned" PASS. Hôm sau (sau 19:00–19:59 UTC): `pnpm backup:status` PASS; `pnpm backup:pull` tải, kiểm chữ ký và giải mã được bản đó. Sau đó **mỗi tuần** `pnpm backup:status`.
- **Lỗi thường gặp:** `backup:status` báo "refused the signature" ⇒ `BACKUP_ACCESS_KEY` trên Vercel khác Keychain: chạy lại bước 3–4. "no BACKUP_ACCESS_KEY yet" (503) ⇒ chưa đẩy biến hoặc chưa redeploy. "request time" ⇒ đồng hồ Mac lệch quá 120 giây.
- **Rủi ro đã chấp nhận:** Blob nằm chung tài khoản Vercel với app; function của app (OIDC) xoá được backup. Vì vậy giữ 14 bản theo ngày + 8 theo tuần, và thỉnh thoảng `pnpm backup:pull` để có bản trên Mac. Ai có `BACKUP_ACCESS_KEY` chỉ **đọc** được file đã mã hoá (không ghi, không xoá, không giải mã).
- **Cron tự kiểm:** nếu tên file của hôm nay đã có trong store, cron kiểm chữ ký (signer ghim), khoá mã hoá ghim và ngày ký; không khớp ⇒ lần chạy báo lỗi (`cron_backup_failed`, HTTP 500), không xoá gì. Gặp lỗi này: xem mục 1.5 của docs/operations.md.
- **Cấm:** store Public; nối store vào Preview/Development; tạo lại `BLOB_READ_WRITE_TOKEN` (doctor FAIL khi còn biến này); đưa khoá giải mã lên Vercel hay vào chat.

## Phase 6 — Gate M0.11 (P-7)

`pnpm gate:pooler-lock --target production`

- **Kiểm:** in `GATE M0.11 PASSED (P-7)` và lưu log `~/GTM-evidence/gate-m0.11-<thời điểm>.log`.
- **Không đạt:** `pnpm setup:vercel-env --target production --direct` (đổi `APP_DATABASE_URL` sang host direct), redeploy, chạy lại gate.

## Phase 7 — Bootstrap production

1. `pnpm db:migrate:prod` → gõ lại `neondb`. Script chạy backup trước (lần đầu "bỏ qua" vì chưa có schema), kiểm nhãn `app_meta.environment` **trước** khi áp migration, rồi ghi nhãn `production`.
2. `pnpm check:db --target production` → P-6 đầy đủ PASS.
3. **Redeploy** production: Vercel → Deployments → bản mới nhất → Redeploy (hoặc `pnpm vercel deploy --prod`), **sau** lần đổi biến cuối cùng.
4. **Tạo admin (U9).** Cách khuyên dùng cho bạn — **admin chỉ đăng nhập bằng Google, không giữ mật khẩu** (yêu cầu 28/12):
   `pnpm create-admin --google-only --email <gmail-của-bạn>@gmail.com --name "<tên hiển thị>" --target production`
   → gõ lại `neondb`; macOS hỏi quyền đọc `gtm-auth-secret`: **Allow**; gõ lại email. Script không hỏi, không tạo, không lưu mật khẩu nào: chỉ tạo một admin đã duyệt, email coi như đã xác minh, **chưa có cách đăng nhập nào**, kèm dòng `user_audit` `create_admin` (`google_only: true`).
   - Chỉ nhận email **`@gmail.com`**: Google chỉ tự liên kết vào admin `@gmail.com`; email khác cần `sub` Google nằm trong `GTM_GOOGLE_ADMIN_SUBS` (phase 9 bước 4b), mà `sub` chưa biết trước lần đăng nhập đầu — với email đó dùng cách có mật khẩu bên dưới. Email đã có trong database ⇒ từ chối, không đổi gì.
   - Admin này **chưa vào được app cho tới khi làm xong phase 9** (đăng nhập Google). Làm phase 9, rồi mới tới bước 5: bấm **Sign in with Google** bằng đúng Gmail đó ⇒ Google được liên kết vào chính admin này (cùng người dùng, quyền admin, không pending, không tạo mật khẩu). Đăng nhập email/mật khẩu với email này luôn bị từ chối.
   - Script in lại email và bắt **gõ lại email** (cả hai cách tạo admin); gõ khác ⇒ dừng, không ghi gì. Gõ nhầm một ký tự là trao quyền admin cho chủ Gmail đó ở lần đăng nhập Google đầu tiên của họ.
   - **Không đặt mật khẩu cho admin Google của bạn.** Về kỹ thuật, `pnpm create-admin --target production` (không `--google-only`, cùng email) vẫn thêm được mật khẩu khi admin chưa có cách đăng nhập nào (trước lần đăng nhập Google đầu tiên, hoặc ngay sau `post-rebuild`; `user_audit` ghi `after: google_only_fallback` / `post-rebuild`), nhưng không cần.
   - **`smoke:prod --perf --admin <email>` (G7b, M7.5) đăng nhập bằng mật khẩu:** dùng một **admin tạm riêng**: `pnpm create-admin --target production` với một email **không phải `@gmail.com`** (Google không tự liên kết vào admin đó) và mật khẩu mới; chạy smoke; **khoá ngay** sau đó ở trang **Users → Disable** (thu hồi mọi phiên của nó). Lần smoke sau: bấm **Enable** ở trang Users, chạy, rồi **Disable** lại.
   - Cách có mật khẩu: `pnpm create-admin --target production` → gõ lại `neondb`, nhập email, gõ lại email, tên, mật khẩu (ẩn, 12–128 ký tự).
5. Đăng nhập trên `GTM_PROD_URL` (admin `--google-only`: sau phase 9, bằng nút Google).
6. `pnpm check:db --target production --cron` → 401 (không header), 401 (sai secret), 200 (đúng secret).
7. **Canary HMAC:** trên web, đăng nhập **sai mật khẩu một lần** với một email canary (không cần tồn tại). Rồi
   `pnpm check:db --target production --hmac-canary <email>` (chỉ đọc) phải PASS: có dòng `auth_failures` với hash khớp khoá trong Keychain.
   Sau đó `pnpm unlock-user --target production <email>` xoá dòng đó (trả lời `N` khi hỏi đặt mật khẩu mới). **Nếu xoá 0 dòng: dừng lại**, khoá trong Keychain lệch với Vercel.
- **Kiểm:** P-6 PASS; deployment mới hơn lần đổi biến cuối; đăng nhập được; cron 401/401/200; canary khớp; unlock-user xoá ≥ 1 dòng.
- **Migration lỗi giữa chừng** (database chưa có dữ liệu): bằng role chủ chạy `DROP SCHEMA gtm CASCADE; DROP SCHEMA drizzle CASCADE;` (hoặc tạo lại database) rồi chạy lại bước 1.

## Phase 8 — Sau bootstrap

1. Backup đầu tiên: chờ cron hôm sau (hoặc `pnpm backup:now` ngay, file vào `~/GTM-backups`).
2. **Diễn tập khôi phục (AC-19, P-11):** `pnpm backup:pull` → `pnpm restore ~/GTM-backups/gtm-<ngày>.gtmbak` (macOS hỏi quyền đọc `gtm-backup-private-key`: **Allow**). Script giải mã, kiểm đủ, khôi phục vào Postgres **tạm** trên Mac, so từng bảng, chạy check-invariants + P-6, rồi xoá Postgres tạm. Không đụng production.
3. U12: Firewall Vercel nếu gói có rule giới hạn request.
4. `pnpm vercel logout` nếu không cần CLI nữa.
- **Kiểm:** bước 2 in "every table equal to the backup", `check-invariants: 0 problems`, `P-6 PASSED`; `~/GTM-evidence/backup.log` ghi lần `backup:now`.

## Phase 9 — Đăng nhập bằng Google (tuỳ chọn)

Quyết định 27/12: giữ email/mật khẩu, thêm nút **"Sign in with Google"**. Chưa làm phase này thì app vẫn chạy bằng email/mật khẩu, nút Google **ẩn**, `/api/auth/sign-in/social` trả 404. Claude không tạo tài khoản hay OAuth client thay bạn: các bước trên web dưới đây là **bạn** làm.

Cách app xử lý:
- Email Google (đã được Google xác minh) **trùng** tài khoản đã có (kể cả admin tạo bằng `create-admin`) ⇒ Google được **liên kết** vào đúng tài khoản đó: cùng người dùng, giữ vai trò và trạng thái. Không tạo người dùng thứ hai.
- **Admin:** chỉ liên kết tự động khi email admin là **`@gmail.com`**. Admin dùng email khác (ví dụ email công ty trên Google Workspace) thì Google bị từ chối, trừ khi `sub` (mã tài khoản Google) của bạn nằm trong `GTM_GOOGLE_ADMIN_SUBS` (bước 4b). Luật này kiểm ở **mỗi lần** đăng nhập Google: người đã liên kết Google rồi mới được nâng lên admin, hoặc `sub` bị gỡ khỏi danh sách, sẽ không vào được bằng Google nữa (ghi `google_admin_sign_in_refused`). Admin vẫn đăng nhập bằng mật khẩu như cũ, nếu có.
- Admin tạo bằng `create-admin --google-only` (phase 7 bước 4) **không có mật khẩu**: lần đăng nhập Google đầu tiên bằng đúng Gmail đó liên kết vào admin đó; trước lần đó không ai đăng nhập được vào tài khoản này.
- Email chưa có ⇒ tạo tài khoản **pending**, admin duyệt ở trang Users như đăng ký bằng email. Người bị khoá (disabled) hay chưa duyệt không vào được bằng Google.
- Google chưa xác minh email ⇒ từ chối, không liên kết.
- Tài khoản đăng ký bằng email/mật khẩu (app không gửi email nên email **chưa được xác minh**) khi được liên kết Google thì **mật khẩu cũ bị xoá và mọi phiên cũ bị đăng xuất**, dù đang pending hay đã duyệt: người đặt mật khẩu chưa chứng minh sở hữu email, Google vừa chứng minh. Từ đó tài khoản đó đăng nhập bằng Google. Admin tạo bằng `create-admin` được coi là đã xác minh (migration `0008_google_sign_in` đánh dấu admin cũ), nên **giữ mật khẩu** khi liên kết.
- `user_audit` ghi `sign_up_with_google` / `link_google`. App không lưu token Google, không lưu ảnh đại diện.
- Ô **"Remember me"** (tích sẵn) áp cho cả email lẫn Google: tích ⇒ phiên 30 ngày, tự gia hạn khi dùng; bỏ tích ⇒ hết khi đóng trình duyệt (phiên tối đa 1 ngày). Dù gia hạn bao nhiêu lần, một phiên quá **90 ngày** kể từ lúc đăng nhập bị từ chối, phải đăng nhập lại. Khoá tài khoản, đổi vai trò, đặt mật khẩu tạm vẫn đăng xuất ngay.

0. **Bảo vệ tài khoản Google của admin:** bật **2-Step Verification** cho Gmail bạn dùng làm admin (myaccount.google.com → Security → 2-Step Verification; nên dùng passkey hoặc app Authenticator, không dùng SMS). Ai chiếm được Gmail đó là vào được app với quyền admin.
1. **Màn hình đồng ý (OAuth consent screen)** — Google Cloud Console (`console.cloud.google.com`) → chọn hoặc tạo một project riêng cho GTM → **APIs & Services → OAuth consent screen** (giao diện mới: **Google Auth Platform → Branding / Audience / Data access**):
   - User type / Audience: **External**.
   - Tên app `GTM System`, email hỗ trợ và email liên hệ của bạn; Authorized domain: domain của `GTM_PROD_URL`.
   - Scopes (Data access): **chỉ** `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`. Không thêm scope nào khác (các scope này không cần Google duyệt app).
   - Publishing status: **Testing** thì chỉ các email bạn thêm vào "Test users" đăng nhập được (hợp với nhóm nhỏ; thêm Gmail của bạn và từng người cần vào). Bấm **Publish app** (In production) nếu muốn mọi tài khoản Google bấm được nút; người mới vẫn phải chờ admin duyệt.
2. **Tạo OAuth client** — **APIs & Services → Credentials → Create credentials → OAuth client ID** (hoặc Google Auth Platform → Clients → Create client):
   - Application type: **Web application**, tên `GTM System production`.
   - Authorized JavaScript origins: để trống (không cần).
   - **Authorized redirect URIs:** đúng một dòng `<GTM_PROD_URL>/api/auth/callback/google` (ví dụ `https://gtm.example.com/api/auth/callback/google`; phải khớp `BETTER_AUTH_URL` từng ký tự, có `https://`, không có `/` ở cuối).
   - Bấm **Create**. Cửa sổ hiện Client ID và Client secret: **không** copy vào chat, ghi chú hay file. Để cửa sổ mở (hoặc mở lại client sau) cho bước 3.
3. **Lưu vào Keychain** — tắt Handoff và trình quản lý clipboard như phase 4, rồi `pnpm setup:keychain --google`:
   - Script nhắc copy **Client ID** (dạng `…apps.googleusercontent.com`) → Enter ⇒ đọc clipboard, kiểm dạng, lưu `gtm-google-client-id`, xoá clipboard.
   - Rồi copy **Client secret** → Enter ⇒ lưu `gtm-google-client-secret` (ACL hỏi mỗi lần đọc), xoá clipboard. Sai dạng ⇒ không lưu, vẫn xoá clipboard, chạy lại. Item đã có không bị ghi đè (muốn đổi: xoá item trong Keychain Access rồi chạy lại).
4. **Đẩy lên Vercel** — `pnpm setup:vercel-env --target production` → gõ lại `neondb`; macOS hỏi quyền đọc `gtm-auth-secret` và `gtm-google-client-secret`: bấm **Allow** (không "Always Allow"). Lệnh đẩy thêm `GOOGLE_CLIENT_ID` (config) và `GOOGLE_CLIENT_SECRET` (secret) qua stdin, chỉ Production.
   - **4b (chỉ khi email admin không phải `@gmail.com`):** lấy `sub` của tài khoản Google đó: mở `https://developers.google.com/oauthplayground` bằng chính tài khoản đó → bước 1 chọn **Google OAuth2 API v2 → `.../auth/userinfo.email`** → Authorize → bước 2 **Exchange authorization code for tokens** → bước 3 gọi `https://www.googleapis.com/oauth2/v3/userinfo` → copy giá trị `"sub"` (chỉ gồm số; không phải bí mật). Thêm dòng `GTM_GOOGLE_ADMIN_SUBS=<sub>` vào `~/.config/gtm/prod.env` (nhiều admin: ngăn bằng dấu phẩy), rồi chạy lại `pnpm setup:vercel-env --target production` (đẩy `GOOGLE_ADMIN_SUBS`, config). Gỡ: xoá dòng đó **và** xoá biến `GOOGLE_ADMIN_SUBS` trên Vercel (lệnh không tự xoá).
5. **Redeploy** production (như phase 7 bước 3).
6. Mở `GTM_PROD_URL/login`: có nút **Sign in with Google**. Đăng nhập bằng Gmail trùng email admin ⇒ vào thẳng với quyền admin (đã liên kết).
- **Kiểm:** `pnpm setup:doctor` — "Keychain: Google OAuth client (optional)" và "Vercel: Google sign-in variables (optional)" PASS (thiếu chỉ là WARN). Trang Users → Log có dòng `link google`.
- **Lỗi `redirect_uri_mismatch`** trên trang Google: redirect URI ở bước 2 không khớp `BETTER_AUTH_URL` — sửa trong Console rồi thử lại (không cần redeploy).
- **Cấm:** thêm scope ngoài openid/email/profile; đặt biến Google ở Preview/Development; dán Client secret vào chat hay file; dùng chung OAuth client với app khác.
- **Gỡ Google:** xoá hai biến trên Vercel rồi redeploy ⇒ nút ẩn, endpoint 404; tài khoản đã liên kết vẫn đăng nhập bằng mật khẩu nếu có (admin `--google-only` không có mật khẩu thì không vào được cho tới khi bật lại Google). Đổi secret: tạo secret mới trong Console, xoá item `gtm-google-client-secret`, chạy lại bước 3–5, rồi tắt secret cũ.

---

## Còn lại cho G7 (bạn làm, theo thứ tự)

1. Phase 1–8 ở trên nếu chưa xong (phase 9 Google tuỳ chọn), **gồm phase 5b mới** (Blob store private nối bằng OIDC + `gtm-backup-access-key` / `BACKUP_ACCESS_KEY`) và cất bản khoá giải mã backup ngoài máy (phase 4). Không còn bước cài Homebrew/libpq (U6 bỏ). Trong bootstrap: `pnpm seed-goals --target production`.
2. **Đóng băng Excel** từ đây tới bước 8 (không sửa workbook).
3. **G7a:** `pnpm parity:real` (đổi file thì `--accept-new-source`, ghi số đếm mới).
4. **G7b (production chưa có dữ liệu khách hàng):** `pnpm smoke:prod --target production --mode pre-data --viewer <email viewer thử>` (tạo một tài khoản viewer thử trên trang Register, duyệt ở Users); `pnpm check:db --target production`; `pnpm smoke:prod --target production --perf --admin <email admin tạm> --no-import` (thời gian chuyển trang, G4; admin tạm có mật khẩu như phase 7 bước 4, khoá ngay sau đó); `pnpm backup:now` + `pnpm restore <file>`; diễn tập dựng lại vào một database tạm không nối project (operations §1.4, rồi xoá) và branch con (§1.2: tạo, `backup:now --host`, xoá); `pnpm vercel env ls`.
5. **Ghim khoá backup + backup đầu tiên (go/no-go trước G-PII):** `pnpm setup:keychain --backup-key` ghi `src/server/backup/trust.ts` → commit; **push lên `main` (Claude hỏi bạn ở bước này)** và redeploy; `pnpm setup:vercel-env --target production` nếu chưa đẩy `GTM_BACKUP_SIGNING_KEY`. Chờ cron đêm đầu tiên (19:00–19:59 UTC), rồi `pnpm backup:status` phải **PASS** (có file hôm nay, chữ ký `cron`, ngày ký khớp tên) và `pnpm backup:pull` + `pnpm restore <file>` chạy được. Chưa PASS thì **không** sang bước 6. (Probe giới hạn import file app-export chạy ở bước 8, sau khi đã nạp dữ liệu.)
6. **G-PII:** kiểm trong **Neon console** những thứ `check:db --pre-pii` không nhìn thấy: không có branch, API key, compute endpoint, thành viên project hay IP rule lạ (ghi vào bản ghi G-PII). Mật khẩu `neondb_owner` đã lộ thêm một lần trong chat ngày 27/12 — nên **reset** trong Neon (rồi `pnpm setup:keychain` không tự đổi item: xoá `gtm-admin` trong Keychain Access, chạy lại để lưu mật khẩu mới) và chọn `RESET-DONE`. Chọn `ACCEPT-RISK` hoặc `SCOPED` thì phải **rotate cả `gtm_app` và `gtm_backup`** trước (`pnpm setup:roles --target production --rotate gtm_app`, rồi `gtm_backup`; `setup:vercel-env` + redeploy), trong vòng 7 ngày trước khi nạp — `migrate-excel` từ chối nếu thiếu. Rồi `pnpm setup:decide g-pii <RESET-DONE|SCOPED|ACCEPT-RISK>` và `pnpm check:db --target production --pre-pii` (macOS hỏi `gtm-pre-pii-key`: Allow; bản PASS có chữ ký, hiệu lực 60 phút). FAIL ⇒ dừng, gửi tên các mục lạ.
7. **M7.4:** `pnpm migrate-excel --file <workbook> --dry-run --target production`, rồi bỏ `--dry-run` (tự `backup:now` trước, trong 60 phút sau `--pre-pii`); ngay sau đó `pnpm backup:now` + `pnpm restore <file>` (AC-19), so từng trường AC-1 và AC-5 theo số đã re-pin, `pnpm check:db --target production --pre-pii` lại.
8. **M7.5:** `pnpm smoke:prod --target production --mode with-data --viewer <email>`; perf AC-4 + probe giới hạn import (quyết định 27/12: giới hạn file app-export **10.000** dòng): `pnpm smoke:prod --target production --perf --admin <email admin tạm>` (**Enable** admin tạm ở trang Users, **Disable** lại ngay sau) — upload + xem trước một file tổng hợp 10.000 dòng rồi **Discard**, không bao giờ commit; script đếm mọi bảng nghiệp vụ trước/sau (chỉ được thêm đúng một dòng batch đã huỷ, `data_version` không đổi). Kết quả `PASS` (kèm gợi ý cân nhắc nâng giới hạn nếu xem trước dùng dưới một nửa ngân sách) hoặc `LOWER-CAP`. **M7.6:** đổi tên file Excel gốc thành `_ARCHIVED_<ngày>`.

## Ghi chú

- **Cron gói Hobby** chạy trong khoảng giờ đã đặt (19:00–19:59 UTC), không đúng phút.
- **Import repo vào Vercel** deploy `main` ngay khi chưa có biến: build qua, runtime 500, cron gọi lỗi — **bình thường**, hết sau redeploy ở phase 7.
- **Domain production chính tắc** không được nằm sau Deployment Protection (nếu có, cron và đăng nhập không chạy).
- **Branch protection** cho repo private cần gói GitHub trả phí: bỏ qua.
- **Gói Vercel Hobby** chỉ cho dùng phi thương mại; cân nhắc Pro là quyết định của bạn.
- Rotate `BETTER_AUTH_SECRET` / `CRON_SECRET` **không** thuộc runbook này; `setup:keychain` không bao giờ ghi đè hai item đó.
- Mọi lệnh production từ chối chạy khi biến `GTM_KEYCHAIN_PREFIX` khác mặc định (biến này chỉ dành cho test).
- Test chỉ chạy trên Mac (Keychain): `pnpm test:macos` (dùng keychain tạm, không đụng login keychain).
