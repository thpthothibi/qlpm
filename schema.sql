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
-- V2.5. Run with writes paused. The final INSERT migrates every legacy year atomically.
CREATE TABLE IF NOT EXISTS year_state(
 year_label TEXT PRIMARY KEY REFERENCES years(label) ON DELETE CASCADE,
 forms_rev INTEGER NOT NULL,calendar_rev INTEGER NOT NULL,booking_rev INTEGER NOT NULL,fault_rev INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS form_parts(
 year_label TEXT NOT NULL REFERENCES years(label) ON DELETE CASCADE,
 room_id TEXT NOT NULL,part INTEGER NOT NULL,payload TEXT NOT NULL,
 PRIMARY KEY(year_label,room_id,part));
CREATE TABLE IF NOT EXISTS bookings(
 year_label TEXT NOT NULL REFERENCES years(label) ON DELETE CASCADE,
 id TEXT NOT NULL,room_id TEXT NOT NULL,week INTEGER NOT NULL CHECK(week BETWEEN 1 AND 37),
 day INTEGER NOT NULL CHECK(day BETWEEN 2 AND 8),period INTEGER NOT NULL CHECK(period BETWEEN 1 AND 10),
 username TEXT NOT NULL,class_name TEXT NOT NULL,cancelled INTEGER NOT NULL CHECK(cancelled IN(0,1)),
 changed_rev INTEGER NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(year_label,id));
CREATE UNIQUE INDEX IF NOT EXISTS booking_room ON bookings(year_label,week,day,period,room_id) WHERE cancelled=0;
CREATE UNIQUE INDEX IF NOT EXISTS booking_teacher ON bookings(year_label,week,day,period,username) WHERE cancelled=0;
CREATE INDEX IF NOT EXISTS booking_class ON bookings(year_label,week,day,period,class_name);
CREATE INDEX IF NOT EXISTS booking_report ON bookings(year_label,room_id,week,username);
CREATE TABLE IF NOT EXISTS fault_reports(
 year_label TEXT NOT NULL REFERENCES years(label) ON DELETE CASCADE,
 id TEXT NOT NULL,room_id TEXT NOT NULL,reporter TEXT,status TEXT,changed_rev INTEGER NOT NULL,
 sort_key INTEGER NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(year_label,id));
CREATE INDEX IF NOT EXISTS fault_owner ON fault_reports(year_label,room_id,reporter,status);
CREATE TABLE IF NOT EXISTS write_check(ok INTEGER NOT NULL CONSTRAINT qlpm_retry CHECK(ok=1));
CREATE TABLE IF NOT EXISTS snapshot_v24(label TEXT PRIMARY KEY,original TEXT NOT NULL,revision INTEGER NOT NULL,actor TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS split_v25 AFTER INSERT ON snapshot_v24 BEGIN
 SELECT CASE WHEN json_type(NEW.original,'$.rooms') IS NOT 'object'
  OR (SELECT count(*) FROM json_each(NEW.original,'$.rooms') WHERE key IN ('PM1','PM2','PM3','PM4'))<>4
  OR (SELECT count(*) FROM json_each(NEW.original,'$.rooms'))<>4
  OR coalesce(json_type(NEW.original,'$.bookings'),'array')<>'array'
  OR json_type(NEW.original,'$.faultReports') IS NOT 'array'
  THEN RAISE(ABORT,'Invalid legacy year') END;
 INSERT INTO year_state VALUES(NEW.label,NEW.revision,NEW.revision,NEW.revision,NEW.revision);
 INSERT INTO form_parts SELECT NEW.label,key,0,value FROM json_each(NEW.original,'$.rooms');
 INSERT INTO bookings
 SELECT NEW.label,json_extract(value,'$.id'),json_extract(value,'$.roomId'),json_extract(value,'$.week'),
 json_extract(value,'$.day'),json_extract(value,'$.period'),json_extract(value,'$.username'),
 json_extract(value,'$.className'),coalesce(json_extract(value,'$.cancelled'),0),NEW.revision,value
 FROM json_each(NEW.original,'$.bookings');
 INSERT INTO fault_reports
 SELECT NEW.label,json_extract(value,'$.id'),json_extract(value,'$.roomId'),json_extract(value,'$.reporterUser'),
 json_extract(value,'$.status'),NEW.revision,key,value FROM json_each(NEW.original,'$.faultReports');
 SELECT CASE WHEN (SELECT count(*) FROM bookings WHERE year_label=NEW.label)<>coalesce(json_array_length(NEW.original,'$.bookings'),0)
 OR (SELECT count(*) FROM fault_reports WHERE year_label=NEW.label)<>json_array_length(NEW.original,'$.faultReports')
 THEN RAISE(ABORT,'Migration count mismatch') END;
 UPDATE years SET data=json_remove(NEW.original,'$.rooms','$.bookings','$.faultReports') WHERE label=NEW.label;
END;
CREATE TRIGGER IF NOT EXISTS reject_legacy_update BEFORE UPDATE OF data ON years
WHEN EXISTS(SELECT 1 FROM year_state WHERE year_label=NEW.label) AND
 (json_type(NEW.data,'$.rooms') IS NOT NULL OR json_type(NEW.data,'$.bookings') IS NOT NULL OR json_type(NEW.data,'$.faultReports') IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Upgrade API to 2.5'); END;
INSERT INTO snapshot_v24(label,original,revision,actor,updated_at)
 SELECT label,data,revision,actor,updated_at FROM years y
 WHERE NOT EXISTS(SELECT 1 FROM year_state WHERE year_label=y.label);
-- New reports use revision zero only during this INSERT. One transaction,
-- even if many teachers send reports concurrently.
CREATE TRIGGER IF NOT EXISTS accept_fault_v25 AFTER INSERT ON fault_reports
WHEN NEW.changed_rev=0 BEGIN
 UPDATE years SET revision=revision+1,updated_at=CURRENT_TIMESTAMP,actor=NEW.reporter WHERE label=NEW.year_label;
 UPDATE year_state SET fault_rev=(SELECT revision FROM years WHERE label=NEW.year_label) WHERE year_label=NEW.year_label;
 UPDATE fault_reports SET changed_rev=(SELECT revision FROM years WHERE label=NEW.year_label),
 sort_key=-(SELECT revision FROM years WHERE label=NEW.year_label)*100000 WHERE year_label=NEW.year_label AND id=NEW.id;
 INSERT INTO audit_log(actor,action,target,revision)
 SELECT NEW.reporter,'fault',NEW.year_label||' · '||NEW.room_id||' · '||NEW.id,revision FROM years WHERE label=NEW.year_label;
END;
