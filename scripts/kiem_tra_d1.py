"""Kiểm thử khôi phục cục bộ từ database.sql do quản trị trường xuất."""
from pathlib import Path
import hashlib,sqlite3,sys,json
def check(path):
    path=Path(path)
    data=path.read_bytes()
    if hashlib.sha256(data).hexdigest()!=Path(str(path)+'.sha256').read_text(encoding='utf-8-sig').split()[0]:
        raise ValueError('Mã SHA-256 không khớp')
    db=sqlite3.connect(':memory:')
    db.set_authorizer(lambda op,*args:sqlite3.SQLITE_DENY if op in (sqlite3.SQLITE_ATTACH,sqlite3.SQLITE_DETACH) else sqlite3.SQLITE_OK)
    try:
        db.executescript(data.decode('utf-8-sig'))
        if db.execute('PRAGMA integrity_check').fetchall()!=[('ok',)] or db.execute('PRAGMA foreign_key_check').fetchall():raise ValueError('Dữ liệu không toàn vẹn')
        if not db.execute("SELECT COUNT(*) FROM users WHERE active=1 AND role='admin'").fetchone()[0]:raise ValueError('Không có quản trị viên hoạt động')
        for table in ['users','years','bookings','fault_reports','user_profiles','weekly_report_signatures','report_signature_assets','room_caretakers','audit_log']:
            print(table,db.execute('SELECT COUNT(*) FROM '+table).fetchone()[0])
        labels=set()
        for label, in db.execute('SELECT label FROM years'):
            key=''.join(label.split())
            if key in labels:raise ValueError('Trùng năm học '+key)
            labels.add(key)
            if not db.execute('SELECT 1 FROM year_state WHERE year_label=?',(label,)).fetchone():raise ValueError('Thiếu năm '+label)
            for room in ['PM1','PM2','PM3','PM4']:
                doc=json.loads(''.join(v for v, in db.execute('SELECT payload FROM form_parts WHERE year_label=? AND room_id=? ORDER BY part',(label,room))))
                print(label,room,len(doc['m01']))
        print('Kiểm tra SQLite hoàn tất. Chưa thay đổi Cloudflare D1.')
    finally:db.close()
if __name__=='__main__':check(sys.argv[1])
