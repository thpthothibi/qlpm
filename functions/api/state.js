const ROOMS=['PM1','PM2','PM3','PM4'];
const MAX=1500000, TTL=8*3600;
const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const enc=new TextEncoder();
const bytes=s=>enc.encode(s);
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
const random=n=>hex(crypto.getRandomValues(new Uint8Array(n)));
const hash=async s=>hex(await crypto.subtle.digest('SHA-256',bytes(s)));
const eq=(a,b)=>{if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;};
async function passwordHash(p,salt){
 const k=await crypto.subtle.importKey('raw',bytes(p),'PBKDF2',false,['deriveBits']);
 return hex(await crypto.subtle.deriveBits({name:'PBKDF2',salt:bytes(salt),iterations:100000,hash:'SHA-256'},k,256));
}
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const reply=(data,status=200,extra={})=>new Response(JSON.stringify(data),{status,headers:{...headers,...extra}});
const run=(db,sql,...args)=>db.prepare(sql).bind(...args).run();
const first=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
const all=async(db,sql,...args)=>(await db.prepare(sql).bind(...args).all()).results;
const now=()=>Math.floor(Date.now()/1000);
const nameOk=s=>typeof s==='string'&&/^[a-z0-9][a-z0-9._-]{2,39}$/.test(s);
const yearOk=s=>typeof s==='string'&&/^\d{4}\s*-\s*\d{4}$/.test(s)&&Number(s.slice(-4))===Number(s.slice(0,4))+1;
const pwOk=s=>typeof s==='string'&&s.length>=8&&s.length<=128;
const roomOk=a=>Array.isArray(a)&&a.length>0&&a.length<=4&&new Set(a).size===a.length&&a.every(r=>ROOMS.includes(r));
const careRooms=u=>JSON.parse(u.caretaker_rooms||'[]').filter(r=>JSON.parse(u.rooms).includes(r));
const userView=u=>({username:u.username,fullName:u.full_name,role:u.role,rooms:JSON.parse(u.rooms),caretakerRooms:careRooms(u),active:!!u.active});
const userCols="u.*, (SELECT json_group_array(c.room_id) FROM room_caretakers c WHERE c.username=u.username) AS caretaker_rooms";
const canRoom=(u,r)=>ROOMS.includes(r)&&(u.role==='admin'||JSON.parse(u.rooms).includes(r));
const canCare=(u,r)=>canRoom(u,r)&&(u.role==='admin'||careRooms(u).includes(r));

const requireAdmin=u=>{if(u.role!=='admin')fail(403,'Chỉ quản trị viên được thực hiện.');};
const cookie=(v,max)=>'htb_qlpm_v2='+v+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+max;
const cookieToken=req=>(req.headers.get('Cookie')||'').match(/(?:^|;\s*)htb_qlpm_v2=([a-f0-9]{64})(?:;|$)/)?.[1];
const bearerToken=req=>(req.headers.get('Authorization')||'').match(/^Bearer ([a-f0-9]{64})$/)?.[1];
const crossOrigin=(req,env)=>req.headers.get('Origin')===env.GITHUB_ORIGIN&&env.GITHUB_ORIGIN==='https://thpthothibi.github.io';
async function session(db,req,cross=false){
 const token=cross?bearerToken(req):cookieToken(req);
 if(!token)return null;
 return await first(db,'SELECT '+userCols+' FROM sessions s JOIN users u ON s.username=u.username WHERE s.token_hash=? AND s.expires>? AND u.active=1',await hash(token),now());
}
async function rate(db,key,max){
 const bucket=Math.floor(now()/900);
 const r=await first(db,`INSERT INTO login_limits(key,bucket,attempts) VALUES(?,?,1)
 ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN bucket=excluded.bucket THEN attempts+1 ELSE 1 END,bucket=excluded.bucket RETURNING attempts`,key,bucket);
 if(r.attempts>max)fail(429,'Quá nhiều lần thử. Vui lòng chờ 15 phút.');
}
async function newSession(db,u,cross=false){
 const token=random(32);
 await run(db,'DELETE FROM sessions WHERE expires<=?',now());
 await run(db,'INSERT INTO sessions(token_hash,username,expires) VALUES(?,?,?)',await hash(token),u.username,now()+TTL);
 return cross?reply({ok:true,user:userView(u),token}):reply({ok:true,user:userView(u)},200,{'Set-Cookie':cookie(token,TTL)});
}
function cleanTree(x,depth=0){
 if(depth>16)fail(400,'Dữ liệu lồng quá sâu.');
 if(x===null||typeof x==='boolean'||typeof x==='number')return;
 if(typeof x==='string'){if(x.length>20000)fail(400,'Nội dung quá dài.');return;}
 if(typeof x!=='object')fail(400,'Dữ liệu không hợp lệ.');
 if(Array.isArray(x)){if(x.length>10000)fail(400,'Danh sách quá dài.');for(const v of x)cleanTree(v,depth+1);return;}
 for(const [k,v] of Object.entries(x)){if(['__proto__','constructor','prototype'].includes(k))fail(400,'Tên trường không hợp lệ.');cleanTree(v,depth+1);}
}
function validateYear(y,label){
 if(!yearOk(label)||!y||y.label!==label||!y.rooms||!Array.isArray(y.faultReports)||Object.keys(y.rooms).sort().join(',')!==ROOMS.join(','))fail(400,'Cấu trúc năm học không hợp lệ.');
 cleanTree(y);
 for(const r of ROOMS){
  const d=y.rooms[r];if(!d||!['m01','m02','m05'].every(k=>Array.isArray(d[k]))||!['m02aRows','m03','m04','m06','m07','m08'].every(k=>d[k]&&typeof d[k]==='object'&&!Array.isArray(d[k]))||!['m06','m07','m08'].every(k=>Array.isArray(d[k].rows)))fail(400,'Thiếu cấu trúc biểu mẫu '+r);
  for(const k of ['m01','m02','m05'])if(d[k].some(v=>!v||typeof v!=='object'||Array.isArray(v)))fail(400,'Dòng biểu mẫu không hợp lệ.');
  const codes=d.m01.map(v=>String(v.code||'').trim().toUpperCase());if(codes.some(c=>!c||['__PROTO__','CONSTRUCTOR','PROTOTYPE'].includes(c))||new Set(codes).size!==codes.length)fail(400,'Mã thiết bị trống hoặc trùng tại '+r);
  for(const k of ['m03','m04'])for(const rec of Object.values(d[k]))if(!rec||!Array.isArray(rec.rows)||rec.rows.some(row=>!row||typeof row!=='object'||(k==='m03'&&(!row.days||typeof row.days!=='object'))))fail(400,'Bảng kiểm tra không hợp lệ.');
 }
 const ids=y.faultReports.map(f=>f?.id);
 if(ids.some(id=>typeof id!=='string'||!/^BH-[A-Za-z0-9-]{1,80}$/.test(id))||new Set(ids).size!==ids.length||y.faultReports.some(f=>!ROOMS.includes(f.roomId)))fail(400,'Phiếu báo hỏng không hợp lệ hoặc trùng mã.');
 if(y.bookings!==undefined){
  if(!Array.isArray(y.bookings))fail(400,'Lịch đăng ký không hợp lệ.');
  const ids=new Set(),slots=new Set();
  for(const x of y.bookings){if(!validBooking(x)||ids.has(x.id))fail(400,'Lịch đăng ký không hợp lệ hoặc trùng mã.');ids.add(x.id);if(!x.cancelled){const k=[x.roomId,x.week,x.day,x.period].join('|');if(slots.has(k))fail(409,'Trùng phòng/tiết.');slots.add(k);}}
 }
 const s=JSON.stringify(y);if(bytes(s).length>MAX)fail(413,'Năm học vượt giới hạn 1,5 MB. Cần lưu trữ phân kỳ.');
 return s;
}
function validBooking(x){return x&&typeof x.id==='string'&&/^LH-[a-f0-9-]{36}$/.test(x.id)&&ROOMS.includes(x.roomId)&&Number.isInteger(x.week)&&x.week>=1&&x.week<=37&&Number.isInteger(x.day)&&x.day>=2&&x.day<=8&&Number.isInteger(x.period)&&x.period>=1&&x.period<=10&&typeof x.className==='string'&&x.className.trim().length>0&&x.className.length<=40&&typeof x.username==='string'&&typeof x.teacher==='string';}
function viewYear(row,u){
 let data=JSON.parse(row.data);data.bookings||=[];
 if(u.role!=='admin'){
  const rooms=JSON.parse(u.rooms);
  data={label:data.label,rooms:Object.fromEntries(rooms.map(r=>[r,{m01:data.rooms[r].m01,m01Note:data.rooms[r].m01Note,m05:[],caretaker:data.rooms[r].caretaker,...(canCare(u,r)?{m03:data.rooms[r].m03,m04:data.rooms[r].m04}:{})}])),faultReports:data.faultReports.filter(f=>rooms.includes(f.roomId)&&f.reporterUser===u.username),bookings:data.bookings.filter(x=>rooms.includes(x.roomId))};
 }
 return {data,revision:row.revision,updatedAt:row.updated_at};
}
async function body(req){
 if(!req.headers.get('Content-Type')?.startsWith('application/json'))fail(415,'Yêu cầu JSON.');
 const reader=req.body?.getReader();if(!reader)fail(400,'Không có dữ liệu.');
 let chunks=[],length=0;while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>MAX+20000){await reader.cancel();fail(413,'Dữ liệu quá lớn.');}chunks.push(value);}
 const data=new Uint8Array(length);let n=0;for(const c of chunks){data.set(c,n);n+=c.length;}
 try{return JSON.parse(new TextDecoder().decode(data));}catch{fail(400,'JSON không hợp lệ.');}
}
async function route({request:req,env}){
 const db=env.DB;if(!db)fail(503,'Chưa cấu hình D1 binding DB.');
 const url=new URL(req.url),action=url.searchParams.get('action')||'session',cross=crossOrigin(req,env);
 if(req.method==='GET'){
  if(action==='session'){
   const u=await session(db,req,cross);const exists=await first(db,'SELECT username FROM users LIMIT 1');
   return reply({ok:true,user:u?userView(u):null,needsSetup:!exists});
  }
  const u=await session(db,req,cross);if(!u)fail(401,'Vui lòng đăng nhập.');
  if(action==='years')return reply({ok:true,years:await all(db,'SELECT label,revision,updated_at FROM years ORDER BY label DESC')});
  if(action==='year'){const r=await first(db,'SELECT * FROM years WHERE label=?',url.searchParams.get('year'));if(!r)fail(404,'Không tìm thấy năm học.');return reply({ok:true,...viewYear(r,u)});}
  if(action==='users'){requireAdmin(u);return reply({ok:true,users:(await all(db,'SELECT '+userCols+' FROM users u ORDER BY username')).map(userView)});}
  if(action==='audit'){requireAdmin(u);return reply({ok:true,logs:await all(db,'SELECT * FROM audit_log ORDER BY id DESC LIMIT 200')});}
  fail(404,'API không tồn tại.');
 }
 if(req.method!=='POST')fail(405,'Phương thức không hỗ trợ.');
 if(!cross&&req.headers.get('Origin')!==url.origin)fail(403,'Nguồn yêu cầu không hợp lệ.');
 const b=await body(req);if(!b||typeof b!=='object'||Array.isArray(b))fail(400,'Dữ liệu không hợp lệ.');
 if(action==='setup'||action==='login'){
  await rate(db,'ip:'+ (req.headers.get('CF-Connecting-IP')||'unknown'),60);
  if(!nameOk(b.username)||typeof b.password!=='string'||b.password.length>128)fail(400,'Thông tin đăng nhập không hợp lệ.');
  await rate(db,'user:'+b.username,12);
  if(action==='setup'){
   if(cross)fail(403,'Khởi tạo Admin tại địa chỉ Cloudflare trước.');
   if(!env.SETUP_SECRET||env.SETUP_SECRET.length<24||!eq(b.setupSecret,env.SETUP_SECRET))fail(403,'Mã khởi tạo không hợp lệ.');
   if(b.username!=='admin'||!pwOk(b.password))fail(400,'Dùng tên admin và mật khẩu tối thiểu 8 ký tự.');
   const salt=random(16),ph=await passwordHash(b.password,salt);
   const result=await run(db,`INSERT INTO users(username,full_name,role,rooms,salt,password_hash)
    SELECT 'admin','Quản trị viên Tin học','admin',?,?,? WHERE NOT EXISTS(SELECT 1 FROM users)`,JSON.stringify(ROOMS),salt,ph);
   if(!result.meta.changes)fail(409,'Hệ thống đã khởi tạo.');
  }
  const u=await first(db,'SELECT '+userCols+' FROM users u WHERE u.username=?',b.username);
  const ph=await passwordHash(b.password,u?.salt||'00000000000000000000000000000000');
  if(!u||!u.active||!eq(ph,u.password_hash))fail(401,'Sai thông tin đăng nhập hoặc tài khoản đã khóa.');
  return newSession(db,u,cross);
 }
 const u=await session(db,req,cross);if(!u)fail(401,'Phiên đăng nhập hết hạn.');
 if(action==='logout'){
  const token=cross?bearerToken(req):cookieToken(req);if(token)await run(db,'DELETE FROM sessions WHERE token_hash=?',await hash(token));
  return reply({ok:true},200,{'Set-Cookie':cookie('',0)});
 }
 if(action==='password'){
  if(typeof b.oldPassword!=='string'||b.oldPassword.length>128||!pwOk(b.password))fail(400,'Mật khẩu mới tối thiểu 8 ký tự.');
  await rate(db,'password:'+u.username,12);
  if(!eq(await passwordHash(b.oldPassword,u.salt),u.password_hash))fail(401,'Mật khẩu hiện tại không đúng.');
  const salt=random(16),ph=await passwordHash(b.password,salt);
  await db.batch([db.prepare('UPDATE users SET salt=?,password_hash=? WHERE username=?').bind(salt,ph,u.username),db.prepare('DELETE FROM sessions WHERE username=?').bind(u.username)]);
  return reply({ok:true},200,{'Set-Cookie':cookie('',0)});
 }
 if(action==='fault'){
  if(!yearOk(b.year)||!ROOMS.includes(b.roomId)||!(u.role==='admin'||JSON.parse(u.rooms).includes(b.roomId)))fail(403,'Không có quyền báo hỏng tại phòng này.');
  for(const k of ['device','desc','period'])if(typeof b[k]!=='string'||b[k].length>2000)fail(400,'Nội dung phiếu không hợp lệ.');
  if(!b.device.trim()||!b.desc.trim()||!['Bình thường','Khẩn cấp','Nhẹ'].includes(b.severity))fail(400,'Thiếu thông tin phiếu.');
  if(typeof b.id!=='string'||!/^BH-[a-f0-9-]{36}$/.test(b.id))fail(400,'Mã yêu cầu không hợp lệ.');
  for(let i=0;i<5;i++){
   const row=await first(db,'SELECT * FROM years WHERE label=?',b.year);if(!row)fail(404,'Năm học không tồn tại.');
   const y=JSON.parse(row.data);
   const existing=y.faultReports.find(f=>f.id===b.id);
   if(existing){if(existing.reporterUser!==u.username)fail(409,'Trùng mã phiếu.');return reply({ok:true,...viewYear(row,u)});}
   y.faultReports.unshift({id:b.id,date:new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}).format(new Date()),roomId:b.roomId,device:b.device.trim(),desc:b.desc.trim(),period:b.period.trim(),severity:b.severity,reporter:u.full_name,reporterUser:u.username,status:'Mới',syncedM05:false});
   const data=validateYear(y,b.year);
   const r=await first(db,'UPDATE years SET data=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP,actor=? WHERE label=? AND revision=? RETURNING *',data,u.username,b.year,row.revision);
   if(r)return reply({ok:true,...viewYear(r,u)});
  }fail(409,'Đang có nhiều thay đổi. Gửi lại phiếu.');
 }
 if(action==='saveCare'){
  if(!canCare(u,b.roomId)||!yearOk(b.year))fail(403,'Không có quyền phụ trách phòng này.');
  if(!Number.isInteger(b.revision)||!b.m03||!b.m04||typeof b.m03!=='object'||typeof b.m04!=='object'||Array.isArray(b.m03)||Array.isArray(b.m04))fail(400,'Thiếu dữ liệu kiểm tra.');
  const row=await first(db,'SELECT * FROM years WHERE label=?',b.year);if(!row)fail(404,'Năm học không tồn tại.');if(row.revision!==b.revision)fail(409,'Dữ liệu đã thay đổi. Hãy làm mới.');
  const y=JSON.parse(row.data);y.rooms[b.roomId].m03=b.m03;y.rooms[b.roomId].m04=b.m04;
  const r=await first(db,'UPDATE years SET data=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP,actor=? WHERE label=? AND revision=? RETURNING revision',validateYear(y,b.year),u.username,b.year,b.revision);
  if(!r)fail(409,'Dữ liệu đã thay đổi. Hãy làm mới.');return reply({ok:true,revision:r.revision});
 }
 if(['bookRoom','cancelBooking','logBooking'].includes(action)){
  if(!yearOk(b.year))fail(400,'Năm học không hợp lệ.');
  if(action==='bookRoom'&&!canRoom(u,b.roomId))fail(403,'Không có quyền đăng ký phòng này.');
  let bookUser=u;
  if(action==='bookRoom'&&u.role==='admin'&&b.teacherUser&&b.teacherUser!==u.username){
   bookUser=await first(db,'SELECT * FROM users WHERE username=?',b.teacherUser);
   if(!bookUser||!bookUser.active||!canRoom(bookUser,b.roomId))fail(400,'Giáo viên không được phân công phòng này hoặc đã khóa.');
  }
  for(let i=0;i<5;i++){
   const row=await first(db,'SELECT * FROM years WHERE label=?',b.year);if(!row)fail(404,'Năm học không tồn tại.');
   const y=JSON.parse(row.data);y.bookings||=[];
   if(action==='bookRoom'){
    const x={id:b.id,roomId:b.roomId,week:b.week,day:b.day,period:b.period,className:b.className,username:bookUser.username,teacher:bookUser.full_name,cancelled:false,before:'',after:'',note:'',createdAt:new Date().toISOString()};
    if(!validBooking(x))fail(400,'Thông tin đăng ký không hợp lệ.');
    const old=y.bookings.find(q=>q.id===x.id);if(old){if(old.username!==bookUser.username)fail(409,'Trùng mã lịch.');return reply({ok:true,...viewYear(row,u)});}
    if(y.bookings.some(q=>!q.cancelled&&q.roomId===x.roomId&&q.week===x.week&&q.day===x.day&&q.period===x.period))fail(409,'Phòng đã có lịch tại tuần, thứ và tiết này.');
    y.bookings.push(x);
   }else{
    const x=y.bookings.find(q=>q.id===b.id);if(!x||!canRoom(u,x.roomId)||(u.role!=='admin'&&x.username!==u.username))fail(403,'Không có quyền sửa lịch này.');
    if(x.cancelled)fail(409,'Lịch đã hủy.');
    if(action==='cancelBooking'){if(x.before||x.after)fail(409,'Không hủy lịch đã ghi nhận bàn giao.');x.cancelled=true;}
    else{
     if(!['before','after'].includes(b.phase)||!['Bình thường','Có phát sinh'].includes(b.status)||typeof b.note!=='string'||b.note.length>1000)fail(400,'Thông tin nhận/trả phòng không hợp lệ.');
     if(b.phase==='after'&&!x.before)fail(409,'Ghi nhận nhận phòng trước.');
     x[b.phase]=b.status;x[b.phase+'At']=new Date().toISOString();x[b.phase+'Note']=b.note;
    }
   }
   const r=await first(db,'UPDATE years SET data=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP,actor=? WHERE label=? AND revision=? RETURNING *',validateYear(y,b.year),u.username,b.year,row.revision);
   if(r)return reply({ok:true,...viewYear(r,u)});
  }fail(409,'Có nhiều thay đổi đồng thời, vui lòng thử lại.');
 }
 requireAdmin(u);
 if(action==='createYear'){
  const data=validateYear(b.data,b.year);
  const r=await run(db,'INSERT OR IGNORE INTO years(label,data,actor) VALUES(?,?,?)',b.year,data,u.username);
  if(!r.meta.changes)fail(409,'Năm học đã tồn tại.');
  return reply({ok:true,revision:1});
 }
 if(action==='saveYear'||action==='restoreYear'){
  if(action==='restoreYear'&&b.confirmation!==b.year)fail(400,'Cần xác nhận đúng năm học.');
  if(!Number.isInteger(b.revision)||b.revision<1)fail(400,'Thiếu phiên bản dữ liệu.');
  const data=validateYear(b.data,b.year);
  const r=await first(db,'UPDATE years SET data=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP,actor=? WHERE label=? AND revision=? RETURNING revision',data,u.username,b.year,b.revision);
  if(!r)fail(409,'Dữ liệu đã được thay đổi trên máy khác. Hãy tải bản nháp trước khi làm mới.');
  return reply({ok:true,revision:r.revision});
 }
 if(action==='createUser'){
  if(!nameOk(b.username)||!pwOk(b.password)||typeof b.fullName!=='string'||!b.fullName.trim()||b.fullName.length>150||!['admin','teacher'].includes(b.role)||!roomOk(b.rooms))fail(400,'Thông tin tài khoản không hợp lệ.');
  const salt=random(16),ph=await passwordHash(b.password,salt);
  const r=await run(db,'INSERT OR IGNORE INTO users(username,full_name,role,rooms,salt,password_hash) VALUES(?,?,?,?,?,?)',b.username,b.fullName.trim(),b.role,JSON.stringify(b.role==='admin'?ROOMS:b.rooms),salt,ph);
  if(!r.meta.changes)fail(409,'Tên đăng nhập đã tồn tại.');await run(db,'INSERT INTO audit_log(actor,action,target) VALUES(?,?,?)',u.username,'createUser',b.username);return reply({ok:true});
 }
 if(action==='editCaretakers'){
  if(!nameOk(b.username)||!Array.isArray(b.rooms)||b.rooms.length>4||new Set(b.rooms).size!==b.rooms.length)fail(400,'Phân công không hợp lệ.');
  const target=await first(db,'SELECT * FROM users WHERE username=?',b.username);
  if(!target||target.role!=='teacher'||!b.rooms.every(r=>JSON.parse(target.rooms).includes(r)))fail(400,'Chỉ phân công phụ trách trong các phòng đã được cấp quyền.');
  await db.batch([db.prepare('DELETE FROM room_caretakers WHERE username=?').bind(b.username),...b.rooms.map(r=>db.prepare('INSERT INTO room_caretakers(username,room_id) VALUES(?,?)').bind(b.username,r)),db.prepare('DELETE FROM sessions WHERE username=?').bind(b.username),db.prepare('INSERT INTO audit_log(actor,action,target) VALUES(?,?,?)').bind(u.username,action,b.username)]);
  return reply({ok:true});
 }
 if(['resetUser','toggleUser','deleteUser','editRooms'].includes(action)){
  if(!nameOk(b.username)||b.username==='admin'||b.username===u.username)fail(403,'Không được thay đổi tài khoản này.');
  const target=await first(db,'SELECT '+userCols+' FROM users u WHERE u.username=?',b.username);if(!target)fail(404,'Không tìm thấy tài khoản.');
  let stmt;
  if(action==='resetUser'){if(!pwOk(b.password))fail(400,'Mật khẩu tối thiểu 8 ký tự.');const salt=random(16);stmt=db.prepare('UPDATE users SET salt=?,password_hash=? WHERE username=?').bind(salt,await passwordHash(b.password,salt),b.username);}
  if(action==='toggleUser')stmt=db.prepare('UPDATE users SET active=? WHERE username=?').bind(b.active===true?1:0,b.username);
  if(action==='deleteUser')stmt=db.prepare('DELETE FROM users WHERE username=?').bind(b.username);
  if(action==='editRooms'){if(target.role!=='teacher'||!roomOk(b.rooms))fail(400,'Phòng phân công không hợp lệ.');stmt=db.prepare('UPDATE users SET rooms=? WHERE username=?').bind(JSON.stringify(b.rooms),b.username);}
  await db.batch([db.prepare('DELETE FROM sessions WHERE username=?').bind(b.username),stmt,...(action==='editRooms'?[db.prepare('DELETE FROM room_caretakers WHERE username=? AND room_id NOT IN (SELECT value FROM json_each(?))').bind(b.username,JSON.stringify(b.rooms))]:[]),db.prepare('INSERT INTO audit_log(actor,action,target) VALUES(?,?,?)').bind(u.username,action,b.username)]);
  return reply({ok:true});
 }
 fail(404,'API không tồn tại.');
}
export async function onRequest(ctx){
 const req=ctx.request, origin=req.headers.get('Origin'), same=new URL(req.url).origin, cross=crossOrigin(req,ctx.env);
 if(origin&&origin!==same&&!cross)return reply({ok:false,error:'Nguồn yêu cầu không hợp lệ.'},403);
 let res;
 if(req.method==='OPTIONS'){
  if(!cross)return reply({ok:false,error:'Nguồn yêu cầu không hợp lệ.'},403);
  if(!['GET','POST'].includes(req.headers.get('Access-Control-Request-Method')))return reply({ok:false,error:'Phương thức không hỗ trợ.'},405);
  res=new Response(null,{status:204,headers:{'Cache-Control':'no-store'}});
 }else{
  try{res=await route(ctx);}catch(e){if(!e.status)console.error('QLPM API error',e.message);res=reply({ok:false,error:e.status?e.message:'Lỗi máy chủ hoặc cấu hình D1.'},e.status||500);}
 }
 if(cross){
  res.headers.set('Access-Control-Allow-Origin',origin);
  res.headers.set('Access-Control-Allow-Methods','GET, POST, OPTIONS');
  res.headers.set('Access-Control-Allow-Headers','Content-Type, Authorization');
  res.headers.set('Vary','Origin');
  res.headers.delete('Set-Cookie');
 }
 return res;
}
