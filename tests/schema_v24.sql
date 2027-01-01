PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users (
 username TEXT PRIMARY KEY, full_name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','teacher')),
 rooms TEXT NOT NULL, salt TEXT NOT NULL, password_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
 expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
CREATE TABLE IF NOT EXISTS login_limits (key TEXT PRIMARY KEY, bucket INTEGER NOT NULL, attempts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS years (
 label TEXT PRIMARY KEY, data TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, actor TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
 id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL,
 target TEXT NOT NULL, revision INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER IF NOT EXISTS audit_year_create AFTER INSERT ON years BEGIN
 INSERT INTO audit_log(actor,action,target,revision) VALUES(NEW.actor,'create_year',NEW.label,NEW.revision);
END;
CREATE TRIGGER IF NOT EXISTS audit_year_update AFTER UPDATE ON years BEGIN
 INSERT INTO audit_log(actor,action,target,revision) VALUES(NEW.actor,'update_year',NEW.label,NEW.revision);
END;
-- Chạy một lần trên D1 qlpm-hothibi-v2 trước khi cập nhật mã nguồn.
-- Chỉ thêm bảng phân công, không xóa hay cập nhật dữ liệu cũ.
CREATE TABLE IF NOT EXISTS room_caretakers (
  username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  room_id TEXT NOT NULL CHECK(room_id IN ('PM1','PM2','PM3','PM4')),
  PRIMARY KEY(username,room_id)
);
-- Chạy sau migration_v2_1.sql; không xóa bảng/hồ sơ.
CREATE TABLE IF NOT EXISTS user_profiles (
 username TEXT PRIMARY KEY REFERENCES users(username) ON DELETE CASCADE,
 phone TEXT NOT NULL DEFAULT '',
 signature TEXT NOT NULL DEFAULT '',
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS report_signature_assets (
 digest TEXT PRIMARY KEY,
 image TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS weekly_report_signatures (
 year_label TEXT NOT NULL REFERENCES years(label) ON DELETE CASCADE,
 week INTEGER NOT NULL CHECK(week BETWEEN 1 AND 37),
 room_id TEXT NOT NULL CHECK(room_id IN ('PM1','PM2','PM3','PM4')),
 username TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('admin','teacher')),
 full_name TEXT NOT NULL,
 record_digest TEXT NOT NULL,
 asset_digest TEXT NOT NULL REFERENCES report_signature_assets(digest),
 signed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(year_label,week,room_id,username,role)
);
CREATE INDEX IF NOT EXISTS idx_weekly_report_range ON weekly_report_signatures(year_label,week,room_id);
