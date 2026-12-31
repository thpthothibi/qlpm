-- Chạy một lần trên D1 qlpm-hothibi-v2 trước khi cập nhật mã nguồn.
-- Chỉ thêm bảng phân công, không xóa hay cập nhật dữ liệu cũ.
CREATE TABLE IF NOT EXISTS room_caretakers (
  username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  room_id TEXT NOT NULL CHECK(room_id IN ('PM1','PM2','PM3','PM4')),
  PRIMARY KEY(username,room_id)
);
