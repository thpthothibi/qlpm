# HTB QLPM V2.0.2 GitHub
Quản lý phòng tin học Trường THPT Hồ Thị Bi — 4 phòng máy, Mẫu 01–08 và 02A.
Bản nâng cấp giữ giao diện gốc, bỏ tài khoản/mật khẩu demo và LocalStorage chứa dữ liệu thật.

## 1. Triển khai chính thức (GitHub lưu mã nguồn, Cloudflare Pages chạy web)
1. Giải nén ZIP. Tạo repository riêng tư tên `qlpm` trong GitHub (ví dụ tài khoản thpthothibi).
2. Tải **nội dung bên trong** thư mục HTB_QLPM_V2_0_2_GitHub vào gốc repo. Gốc repo phải có `public/`, `functions/`, `schema.sql`, `README.md`, `package.json`, `tests/`.
   Có thể dùng GitHub Desktop hoặc Git CLI: git init, git add ., git commit, git branch -M main, git remote add origin URL_REPO, git push -u origin main.
3. Cloudflare Dashboard → Storage & Databases → D1 → Create database. Tên đề xuất **qlpm-hothibi-v2** (dùng DB mới, không xóa DB V1).
4. Mở database → Console; chạy toàn bộ SQL trong `schema.sql`. Nếu Console không hỗ trợ nhiều câu lệnh, dùng Wrangler CLI: `npx wrangler d1 execute qlpm-hothibi-v2 --remote --file=./schema.sql` (đăng nhập Cloudflare trước). Kiểm tra có users, sessions, years, audit_log, login_limits và hai trigger.
5. Workers & Pages → Create application → Pages → Import an existing Git repository → qlpm. Không chọn Workers riêng lẻ.
   - Project name: qlpm-hothibi
   - Production branch: main
   - Framework preset: None
   - Build command: exit 0
   - Build output directory: public
   - Root directory: để mặc định
6. Settings → Bindings → Add → D1 database, đặt variable name **DB**, chọn qlpm-hothibi-v2. Không dùng DB thật cho Preview; có thể tạo DB thử riêng hoặc tắt preview deploy.
7. Settings → Variables and Secrets → thêm **SETUP_SECRET** dạng Secret, chuỗi ngẫu nhiên ít nhất 24 ký tự (khuyên 32 ký tự trở lên). Không đưa secret lên GitHub hoặc chia sẻ qua chat.
8. Redeploy (Deployments → Retry deployment hoặc push commit mới). URL dự kiến `https://qlpm-hothibi.pages.dev/` tùy tên/project khả dụng.
9. Mở web HTTPS. Khi xuất hiện "Khởi tạo quản trị viên": nhập tên `admin`, mã SETUP_SECRET và mật khẩu do bạn tự chọn tối thiểu 8 ký tự. Không có mật khẩu mặc định.
10. Sau khi khởi tạo thành công, xóa SETUP_SECRET khỏi Cloudflare và triển khai lại. Mở trang Tài khoản giáo viên để tạo tài khoản; phân công đúng phòng. Mật khẩu tài khoản tạo hàng loạt được cấp ngẫu nhiên, sao chép thông tin cấp một lần rồi gửi riêng cho từng người.
11. Dùng hai trình duyệt hoặc cửa sổ riêng tư để xác nhận quyền và kiểm tra trước khi nhập dữ liệu thật.

Tài liệu: https://developers.cloudflare.com/pages/get-started/git-integration/
https://developers.cloudflare.com/pages/functions/bindings/
https://developers.cloudflare.com/pages/framework-guides/deploy-anything/

## 2. Địa chỉ GitHub Pages chính thức
- Repo đích: tài khoản thpthothibi, tên repo qlpm. GitHub Pages cần quyền bật Pages; với GitHub Free thường phải dùng repo public. Không tải dữ liệu thật, .dev.vars, backup JSON hoặc mật khẩu lên GitHub.
- Tải toàn bộ nội dung dự án lên repo. Hai thư mục public và docs là hai bản giao diện tương ứng Cloudflare / GitHub. Cloudflare build output vẫn public.
- Sau khi triển khai và khởi tạo Admin tại website Cloudflare, thêm biến môi trường **GITHUB_ORIGIN** (Text) = **https://thpthothibi.github.io** (không thêm /qlpm/ hay dấu / cuối); redeploy.
- Nếu Cloudflare cấp hostname khác https://qlpm-hothibi.pages.dev, sửa BOTH giá trị API_BASE và connect-src trong docs/index.html theo đúng hostname Cloudflare.
- GitHub → Settings → Pages → Source: Deploy from a branch → main → /docs → Save.
- URL dự kiến: https://thpthothibi.github.io/qlpm/ . Chờ GitHub Actions deploy; mở địa chỉ, đăng nhập bằng tài khoản đã tạo. Dữ liệu lưu trên Cloudflare D1, không chuyển hướng URL.
- GitHub dùng Bearer token phiên trong bộ nhớ tab, không dùng cookie cross-site, không dùng localStorage; tải lại trang sẽ yêu cầu đăng nhập lại. Cloudflare trực tiếp vẫn dùng cookie HttpOnly. API giới hạn CORS vào origin nói trên, không cho setup từ GitHub. Vì GitHub Pages của cùng tài khoản dùng chung origin, chỉ lưu mã nguồn tin cậy trên các repo Pages của trường; cân nhắc dùng Cloudflare trực tiếp nếu cần cách ly origin.
- Khi sửa giao diện, đồng bộ thay đổi public/index.html và docs/index.html nhưng giữ API_BASE, CSP và meta referrer riêng của docs.
- Không thay đổi DB schema so với V2.0.1.
## 3. Dữ liệu và sử dụng
- Admin có toàn quyền hồ sơ, tạo tài khoản, phân phòng, khóa/reset/xóa tài khoản khác. Tài khoản admin gốc không thể bị khóa/xóa/reset từ trang quản lý; đổi mật khẩu bằng menu cá nhân.
- GV chỉ nhận danh mục máy của phòng được phân công, xem phiếu báo hỏng của chính mình tại phòng đó, gửi phiếu qua API, không sửa biểu mẫu.
- Khi tạo năm học: sao chép danh mục máy, phần mềm từ năm đang chọn; không sao chép phiếu sự cố. Năm 2026–2027 khởi tạo rỗng. Nút khởi tạo 45 máy tạo khung danh sách trạng thái chưa kiểm tra.
- Lưu tự động khi sửa trường, chờ nhãn "Đã lưu D1". Nếu mất mạng, sửa lỗi kết nối và nhấn Lưu lại. Nếu xung đột phiên bản, xuất JSON bản nháp TRƯỚC khi bấm Làm mới, đối chiếu thủ công rồi nhập lại các thay đổi. Không có tự động hợp nhất hoặc lưu offline; tắt tab khi có bản nháp có thể mất thay đổi.
- Xuất JSON: chỉ hồ sơ năm đang chọn, không chứa tài khoản/mật khẩu. Có thể dùng để lưu bản nháp. Nhập JSON chỉ thay thế đúng năm đã chọn sau xác nhận.
- Nếu có JSON V1: xuất từ V1, bảo quản riêng vì có thể chứa mật khẩu plaintext; tại V2 tạo/chọn đúng năm, nhập file V1 (chỉ lấy hồ sơ của năm đó). Không nhập tài khoản cũ; tạo lại và đổi mật khẩu. Nếu cấu trúc/mã trùng không hợp lệ, sửa bản sao JSON rồi nhập. Không thay DB cũ bằng SQL mới.
- Nhật ký: tải 200 mục gần nhất gồm thay đổi năm học và một số thao tác tài khoản; thời gian UTC. Không phải chữ ký số hay lịch sử chi tiết từng ô.
- Sao lưu: định kỳ xuất JSON từng năm, đồng thời sao lưu DB qua D1 export/Time Travel; lưu bản sao riêng với quyền hạn chế. Không import SQL khi hệ thống đang hoạt động nếu chưa thử phục hồi trên DB riêng.

## 4. Kiến trúc và giới hạn
- Cookie phiên HttpOnly, Secure, SameSite=Strict; thời gian 8 giờ. Phiên lưu hash token trong DB. Kiểm tra origin cho POST; password PBKDF2 SHA-256 salt ngẫu nhiên, 100.000 vòng; giới hạn lần thử theo tài khoản/IP. Mật khẩu tối thiểu 8 ký tự, nên dùng mật khẩu dài hơn và khó đoán (đặc biệt với Admin), cân nhắc Cloudflare Access/MFA nếu trường có nhu cầu.
- API giới hạn quyền tại máy chủ, không gửi password hash cho trình duyệt. DB chia bảng users, sessions, years, audit_log, login_limits. Mỗi năm vẫn là một JSON có revision, không phải chuẩn hóa đến từng thiết bị/biểu mẫu; giới hạn 1,5 MB/năm. Nếu phát sinh nhiều dữ liệu cần tiếp tục tách bảng theo mẫu/thiết bị.
- CAS chống ghi đè phiên bản cũ; nhiều người gửi phiếu có retry CAS và mã UUID chống gửi trùng. Không có đồng bộ realtime, cần Làm mới để xem thay đổi mới.
- Form gốc còn dùng inline JS và Chart.js tải CDN. CSP hạn chế nguồn nhưng vẫn cho inline script; chưa kiểm toán bảo mật độc lập. Tạm giữ 2 vai trò Admin/GV, chưa có BGH riêng, ảnh minh chứng, Excel, duyệt, ký số, nhắc lịch.
- Bộ kiểm thử Node 24+: `npm test` (không cần npm install). D1 được mô phỏng bằng SQLite in-memory, không kết nối Cloudflare thật. Kiểm tra giao diện/in A4/Safari, tải đồng thời và D1 live trước khi đưa vào vận hành chính thức.
