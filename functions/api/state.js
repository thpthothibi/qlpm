const ROOMS=['PM1','PM2','PM3','PM4'];
import {candidates,appendBookings,readYear,persist,guard,retryable} from '../storage.js';
const MAX=16000000, TTL=8*3600;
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
const userView=u=>({username:u.username,fullName:u.full_name,role:u.role,rooms:JSON.parse(u.rooms),caretakerRooms:careRooms(u),phone:u.phone||'',hasSignature:!!u.has_signature,active:!!u.active});
const userCols="u.*, (SELECT json_group_array(c.room_id) FROM room_caretakers c WHERE c.username=u.username) AS caretaker_rooms, COALESCE((SELECT p.phone FROM user_profiles p WHERE p.username=u.username),'') AS phone, EXISTS(SELECT 1 FROM user_profiles p WHERE p.username=u.username AND p.signature<>'') AS has_signature";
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
const phoneOk=s=>typeof s==='string'&&(s===''||/^\+?[0-9]{8,15}$/.test(s));
function signatureOk(s){
 if(typeof s!=='string'||s.length>270000)return false;
 if(!s)return true;
 const m=s.match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/);if(!m)return false;
 try{const b=atob(m[2]);return m[1]==='png'?b.slice(0,8)==='\x89PNG\r\n\x1a\n':b.charCodeAt(0)===255&&b.charCodeAt(1)===216;}catch{return false;}
}
const classKey=s=>s.normalize('NFC').toUpperCase().replace(/\s/g,'');
const monday=(s,year)=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&s.startsWith(year.slice(0,4))&&new Date(s).getUTCDay()===1&&new Date(s).toISOString().startsWith(s);
function calendarDays(start,breaks=[]){
 if(!start)return [];
 const days=[];let ms=Date.parse(start);
 for(let w=1;w<=37;w++){
  days[w]=[];
  for(let d=2;d<=8;d++,ms+=86400000)days[w][d]=new Date(ms).toISOString().slice(0,10);
  ms+=(breaks.find(t=>t.after===w)?.count||0)*604800000;
 }
 return days;
}
function closure(y,date,room,period){
 return (y.closures||[]).find(t=>t.date===date&&(t.room==='ALL'||t.room===room)&&(t.session==='ALL'||t.session===(period<=5?'AM':'PM')));
}
function checkCalendar(y){
 const {breaks:pauses=[],closedDates:closed=[]}=y;
 if(!Array.isArray(pauses)||pauses.some(t=>!t||!Number.isInteger(t.after)||t.after<1||t.after>=37||!Number.isInteger(t.count)||t.count<1)||new Set(pauses.map(t=>t.after)).size!==pauses.length||pauses.reduce((n,t)=>n+t.count,0)>15)fail(400,'Tuần nghỉ phải đặt sau tuần 1–36, tổng cộng tối đa 15 tuần và không trùng mốc.');
 const dates=calendarDays(y.weekStart,pauses),allowed=new Set(dates.flat());
 if(!Array.isArray(closed)||new Set(closed).size!==closed.length||(!y.weekStart&&pauses.length)||closed.some(d=>typeof d!=='string'||!allowed.has(d)))fail(400,'Ngày nghỉ riêng lẻ phải thuộc 37 tuần học, không trùng nhau hoặc nằm trong tuần nghỉ.');
 const rules=y.closures===undefined?[]:y.closures;
 if(!Array.isArray(rules)||rules.length>500||rules.some(t=>!t||!allowed.has(t.date)||!['ALL',...ROOMS].includes(t.room)||!['ALL','AM','PM'].includes(t.session)||typeof t.reason!=='string'||t.reason.length>120))fail(400,'Kiểm tra lịch khóa phòng và buổi học.');
 for(const x of y.bookings||[])if(!x.cancelled&&closure(y,dates[x.week]?.[x.day],x.roomId,x.period))fail(409,'Tuần '+x.week+' · '+x.roomId+' · '+x.className+' đang có lịch trong buổi khóa. Hãy dời hoặc hủy trước.');
 for(const x of y.bookings||[])if(!x.cancelled&&closed.includes(dates[x.week]?.[x.day]))fail(409,'Ngày '+dates[x.week][x.day]+' có lịch '+x.roomId+' lớp '+x.className+'. Hãy chuyển lịch hoặc hủy trước khi đặt ngày nghỉ.');
}
const reportRows=(data,week,room,username)=> (data.bookings||[]).filter(x=>!x.cancelled&&x.week===week&&x.roomId===room&&(!username||x.username===username)).sort((a,b)=>a.day-b.day||a.period-b.period||a.id.localeCompare(b.id));
async function recordDigest(data,week,room,username){
 const shift=(data.breaks||[]).reduce((n,t)=>n+(t.after<week?t.count:0),0);
 return hash(JSON.stringify(reportRows(data,week,room,username).map(x=>[x.id,x.week,x.day,x.period,x.className,x.username,x.teacher,x.before||'',x.after||'',x.beforeNote||'',x.afterNote||'',x.beforeAt||'',x.afterAt||'',...(x.note||data.weekStart?[x.note||'',data.weekStart||'']:[]),...(shift?[shift]:[])])));
}
const validRange=(from,to)=>Number.isInteger(from)&&Number.isInteger(to)&&from>=1&&to<=37&&from<=to;
async function reportData(db,u,year,from,to,room){
 if(!yearOk(year)||!validRange(from,to)||!(room==='ALL'||canRoom(u,room)))fail(400,'Khoảng tuần/phòng không hợp lệ.');
 const row=await readYear(db,year,{from,to,room,username:u.role==='admin'?null:u.username});if(!row)fail(404,'Không tìm thấy năm học.');
 const y=JSON.parse(row.data),rooms=ROOMS.filter(r=>canRoom(u,r)&&(room==='ALL'||room===r)),result=[],assets={};
 const admins=new Set((await all(db,"SELECT username FROM users WHERE role='admin'")).map(a=>a.username));
 const signatures=await all(db,'SELECT s.*,a.image FROM weekly_report_signatures s JOIN report_signature_assets a ON a.digest=s.asset_digest WHERE s.year_label=? AND s.week BETWEEN ? AND ?',year,from,to);
 for(let w=from;w<=to;w++)for(const r of rooms){
  const full=reportRows(y,w,r),rows=u.role==='admin'?full:full.filter(x=>x.username===u.username);
  const names=new Map(rows.filter(x=>!admins.has(x.username)).map(x=>[x.username,x.teacher]));
  const signs=[],stale=[];
  for(const x of signatures.filter(x=>x.week===w&&x.room_id===r)){
   if(x.role==='teacher'&&u.role!=='admin'&&x.username!==u.username)continue;
   if(x.role==='admin'&&u.role!=='admin')continue; // report GV là phạm vi riêng, không dùng chữ ký của báo cáo toàn phòng
   if(x.record_digest!==await recordDigest(y,w,r,x.role==='teacher'?x.username:undefined)){stale.push({username:x.username,role:x.role,fullName:x.full_name});continue;}
   assets[x.asset_digest]=x.image;signs.push({username:x.username,fullName:x.full_name,role:x.role,asset:x.asset_digest,signedAt:x.signed_at});
  }
  result.push({week:w,roomId:r,recordDigest:await recordDigest(y,w,r,u.role==='teacher'?u.username:undefined),rows,teachers:[...names].map(([username,fullName])=>({username,fullName})),stale,signatures:signs});
 }
 return {year,from,to,rooms,result,assets,weekStart:y.weekStart||'',breaks:y.breaks||[]};
}
function cleanTree(x,depth=0){
 if(depth>16)fail(400,'Dữ liệu lồng quá sâu.');
 if(x===null||typeof x==='boolean'||typeof x==='number')return;
 if(typeof x==='string'){if(x.length>20000)fail(400,'Nội dung quá dài.');return;}
 if(typeof x!=='object')fail(400,'Dữ liệu không hợp lệ.');
 if(Array.isArray(x)){if(x.length>50000)fail(400,'Danh sách quá dài.');for(const v of x)cleanTree(v,depth+1);return;}
 for(const [k,v] of Object.entries(x)){if(['__proto__','constructor','prototype'].includes(k))fail(400,'Tên trường không hợp lệ.');cleanTree(v,depth+1);}
}
function validateYear(y,label){
 if(!yearOk(label)||!y||y.label!==label||!y.rooms||!Array.isArray(y.faultReports)||Object.keys(y.rooms).sort().join(',')!==ROOMS.join(','))fail(400,'Cấu trúc năm học không hợp lệ.');
 cleanTree(y);
 if(y.manualWeek!==undefined&&(!Number.isInteger(y.manualWeek)||y.manualWeek<0||y.manualWeek>37))fail(400,'Tuần chung không hợp lệ.');
 if(y.weekStart!==undefined&&!monday(y.weekStart,y.label))fail(400,'Ngày đầu tuần 1 không hợp lệ.');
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
 checkCalendar(y);
 const s=JSON.stringify(y);
 return s;
}
function validBooking(x){return x&&typeof x.id==='string'&&/^LH-[a-f0-9-]{36}$/.test(x.id)&&ROOMS.includes(x.roomId)&&Number.isInteger(x.week)&&x.week>=1&&x.week<=37&&Number.isInteger(x.day)&&x.day>=2&&x.day<=8&&Number.isInteger(x.period)&&x.period>=1&&x.period<=10&&typeof x.className==='string'&&x.className.trim().length>0&&x.className.length<=40&&typeof x.username==='string'&&typeof x.teacher==='string';}
function viewYear(row,u){
 let data=JSON.parse(row.data);data.bookings||=[];
 if(u.role!=='admin'){
  const rooms=JSON.parse(u.rooms);
  data={label:data.label,weekStart:data.weekStart,breaks:data.breaks,closedDates:data.closedDates,closures:data.closures,manualWeek:data.manualWeek,rooms:Object.fromEntries(rooms.map(r=>[r,{m01:data.rooms[r].m01,m01Note:data.rooms[r].m01Note,m05:[],caretaker:data.rooms[r].caretaker,...(canCare(u,r)?{m03:data.rooms[r].m03,m04:data.rooms[r].m04}:{})}])),faultReports:data.faultReports.filter(f=>rooms.includes(f.roomId)&&f.reporterUser===u.username),bookings:data.bookings.filter(x=>rooms.includes(x.roomId))};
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
  if(action==='profile'){const p=await first(db,'SELECT phone,signature FROM user_profiles WHERE username=?',u.username);return reply({ok:true,phone:p?.phone||'',signature:p?.signature||''});}
  if(action==='weeklyReport')return reply({ok:true,...await reportData(db,u,url.searchParams.get('year'),Number(url.searchParams.get('from')),Number(url.searchParams.get('to')),url.searchParams.get('room'))});
  if(action==='years')return reply({ok:true,years:await all(db,'SELECT label,revision,updated_at FROM years ORDER BY label DESC')});
  if(action==='currentWeek'){
   const r=await first(db,"SELECT coalesce(json_extract(data,'$.manualWeek'),0) AS manualWeek FROM years WHERE label=?",url.searchParams.get('year'));
   if(!r)fail(404,'Năm học không tồn tại.');
   return reply({ok:true,manualWeek:r.manualWeek});
  }
  if(action==='year'){const r=await readYear(db,url.searchParams.get('year'));if(!r)fail(404,'Không tìm thấy năm học.');return reply({ok:true,...viewYear(r,u)});}
  if(action==='users'){requireAdmin(u);return reply({ok:true,users:(await all(db,'SELECT '+userCols+' FROM users u ORDER BY username')).map(userView)});}
  if(action==='audit'){requireAdmin(u);const before=Number(url.searchParams.get('before'))||Number.MAX_SAFE_INTEGER;const logs=await all(db,'SELECT * FROM audit_log WHERE id<? ORDER BY id DESC LIMIT 201',before);return reply({ok:true,logs:logs.slice(0,200),more:logs.length>200});}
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
 if(action==='saveProfile'){
  if(!phoneOk(b.phone)||!signatureOk(b.signature))fail(400,'Số điện thoại hoặc ảnh chữ ký không hợp lệ. Chỉ ảnh PNG/JPEG tối đa 200 KB.');
  if(b.signature&&b.consent!==true)fail(400,'Cần xác nhận đồng ý lưu mẫu chữ ký.');
  await db.batch([db.prepare('INSERT INTO user_profiles(username,phone,signature) VALUES(?,?,?) ON CONFLICT(username) DO UPDATE SET phone=excluded.phone,signature=excluded.signature,updated_at=CURRENT_TIMESTAMP').bind(u.username,b.phone,b.signature),db.prepare('INSERT INTO audit_log(actor,action,target) VALUES(?,?,?)').bind(u.username,'saveProfile',u.username)]);
  return reply({ok:true,phone:b.phone,hasSignature:!!b.signature});
 }
 if(action==='signWeek'||action==='revokeWeek'){
  if(!yearOk(b.year)||!validRange(b.week,b.week)||!canRoom(u,b.roomId)||b.confirm!==true)fail(400,'Xác nhận báo cáo không hợp lệ.');
  const row=await readYear(db,b.year,{from:b.week,to:b.week,room:b.roomId});if(!row)fail(404,'Không tìm thấy năm học.');
  const y=JSON.parse(row.data),role=u.role==='admin'?'admin':'teacher',own=role==='teacher'?u.username:undefined;
  if(action==='revokeWeek'){
   await db.batch([db.prepare('DELETE FROM weekly_report_signatures WHERE year_label=? AND week=? AND room_id=? AND username=? AND role=?').bind(b.year,b.week,b.roomId,u.username,role),db.prepare('INSERT INTO audit_log(actor,action,target) VALUES(?,?,?)').bind(u.username,'revokeWeek',b.year+'|'+b.week+'|'+b.roomId)]);
   return reply({ok:true});
  }
  if(!reportRows(y,b.week,b.roomId,own).length)fail(400,'Không có tiết đăng ký để xác nhận.');
  const p=await first(db,'SELECT signature FROM user_profiles WHERE username=?',u.username);if(!p?.signature)fail(400,'Vui lòng đăng ký mẫu chữ ký tại Hồ sơ cá nhân.');
  const digest=await recordDigest(y,b.week,b.roomId,own);if(b.recordDigest!==digest)fail(409,'Nội dung báo cáo đã thay đổi. Tải lại trước khi xác nhận.');
  const asset=await hash(p.signature);
  await db.batch([guard(db,b.year,row.revision),db.prepare('INSERT OR IGNORE INTO report_signature_assets(digest,image) VALUES(?,?)').bind(asset,p.signature),db.prepare('INSERT INTO weekly_report_signatures(year_label,week,room_id,username,role,full_name,record_digest,asset_digest) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(year_label,week,room_id,username,role) DO UPDATE SET full_name=excluded.full_name,record_digest=excluded.record_digest,asset_digest=excluded.asset_digest,signed_at=CURRENT_TIMESTAMP').bind(b.year,b.week,b.roomId,u.username,role,u.full_name,digest,asset),db.prepare('INSERT INTO audit_log(actor,action,target) VALUES(?,?,?)').bind(u.username,'signWeek',b.year+'|'+b.week+'|'+b.roomId)]);
  return reply({ok:true});
 }
 if(action==='fault'){
  if(!yearOk(b.year)||!ROOMS.includes(b.roomId)||!(u.role==='admin'||JSON.parse(u.rooms).includes(b.roomId)))fail(403,'Không có quyền báo hỏng tại phòng này.');
  for(const k of ['device','desc','period'])if(typeof b[k]!=='string'||b[k].length>2000)fail(400,'Nội dung phiếu không hợp lệ.');
  if(!b.device.trim()||!b.desc.trim()||!['Bình thường','Khẩn cấp','Nhẹ'].includes(b.severity))fail(400,'Thiếu thông tin phiếu.');
  if(typeof b.id!=='string'||!/^BH-[a-f0-9-]{36}$/.test(b.id))fail(400,'Mã yêu cầu không hợp lệ.');
  const ticket={id:b.id,date:new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}).format(new Date()),roomId:b.roomId,device:b.device.trim(),desc:b.desc.trim(),period:b.period.trim(),severity:b.severity,reporter:u.full_name,reporterUser:u.username,status:'Mới',syncedM05:false};
  await run(db,`INSERT INTO fault_reports(year_label,id,room_id,reporter,status,changed_rev,sort_key,payload)
   SELECT year_label,?,?,?,?,0,0,? FROM year_state WHERE year_label=?
   ON CONFLICT(year_label,id) DO NOTHING`,b.id,b.roomId,u.username,ticket.status,JSON.stringify(ticket),b.year);
  const row=await readYear(db,b.year);if(!row)fail(404,'Năm học không tồn tại.');
  const existing=JSON.parse(row.data).faultReports.find(f=>f.id===b.id);
  if(!existing||existing.reporterUser!==u.username)fail(409,'Trùng mã phiếu hoặc phiếu đã bị xóa.');
  return reply({ok:true,...viewYear(row,u)});
 }
 if(['setWeek','bulkBookings','previewMatrix','bookRoom','bookMatrix','editBooking','cancelBooking','logBooking','setCalendar'].includes(action)){
  if(!yearOk(b.year))fail(400,'Năm học không hợp lệ.');
  const adding=['previewMatrix','bookRoom','bookMatrix'].includes(action),editing=action==='editBooking';
  if(action==='setCalendar'||action==='setWeek')requireAdmin(u);
  if((adding||editing)&&!canRoom(u,b.roomId))fail(403,'Không có quyền đăng ký phòng này.');
  const now=new Date().toISOString();
  let keyList;
  if(adding){
   const requested=action==='bookRoom'?[b]:b.slots;
   if(!Array.isArray(requested)||!requested.length||requested.length>2590||requested.some(x=>!x||typeof x.id!=='string'||x.id.length!==39||![x.week??b.week,x.day,x.period].every(Number.isInteger)))fail(400,'Ô lịch không hợp lệ.');
   keyList=JSON.stringify(requested.map(x=>[x.week??b.week,x.day,x.period,x.id]));
  }
  for(let attempt=0;attempt<8;attempt++){
   const row=adding?await candidates(db,b.year,keyList):await readYear(db,b.year);
   if(!row)fail(404,'Năm học không tồn tại.');
   const y=JSON.parse(row.data);y.bookings||=[];
   const byId=new Map(y.bookings.map(x=>[x.id,x]));
   function owned(id){
    const x=byId.get(id);
    if(!x||!canRoom(u,x.roomId)||(u.role!=='admin'&&x.username!==u.username))fail(403,'Không có quyền sửa lịch này.');
    if(x.cancelled)fail(409,'Lịch đã hủy.');
    if(b.revision!==undefined&&b.revision<row.versions.get(id))fail(409,'Tiết này vừa thay đổi. Hãy tải lại.');
    return x;
   }
   if(b.revision!==undefined&&(!Number.isInteger(b.revision)||b.revision>row.revision||b.revision<row.calendar_rev||(action==='setCalendar'&&b.revision<row.booking_rev)))fail(409,'Dữ liệu đã thay đổi. Mở lại lịch để kiểm tra.');
   if(action==='setWeek'){
    if(!Number.isInteger(b.revision)||!Number.isInteger(b.manualWeek)||b.manualWeek<0||b.manualWeek>37||(!b.manualWeek&&!y.weekStart))fail(400,'Chọn tuần từ 1 đến 37 hoặc cấu hình lịch tự động.');
    y.manualWeek=b.manualWeek;
   }else if(action==='setCalendar'){
    if(!monday(b.weekStart,b.year))fail(400,'Chọn ngày thứ Hai trong năm bắt đầu năm học.');
    const prior=calendarDays(y.weekStart,y.breaks);
    y.weekStart=b.weekStart;
    if(b.breaks!==undefined)y.breaks=b.breaks;
    if(b.closures!==undefined)y.closures=b.closures;
    if(b.closedDates!==undefined)y.closedDates=b.closedDates;
    checkCalendar(y);
    const next=calendarDays(y.weekStart,y.breaks);
    const moved=y.bookings.filter(x=>!x.cancelled&&prior[x.week]&&prior[x.week][x.day]!==next[x.week][x.day]);
    if(moved.some(x=>x.before||x.after))fail(409,'Không thể đổi ngày của tiết đã nhận hoặc trả phòng.');
    if(moved.length&&(!b.confirmMove||!Number.isInteger(b.revision)))fail(409,'Cần xác nhận dời '+moved.length+' tiết và kiểm tra phiên bản lịch.');
   }else if(action==='bulkBookings'){
    if(!Number.isInteger(b.revision)||!Array.isArray(b.ids)||!b.ids.length||b.ids.length>500||new Set(b.ids).size!==b.ids.length||!['move','cancel'].includes(b.mode))fail(400,'Chọn 1–500 tiết khác nhau.');
    const list=b.ids.map(owned),selected=new Set(b.ids);
    if(list.some(x=>x.before||x.after))fail(409,'Không được đổi hoặc hủy tiết đã bàn giao.');
    const conflicts=[],people=new Map(),busy=new Map();
    const key=x=>[x.week,x.day,x.period].join('/');
    const index=x=>{const k=key(x);if(!busy.has(k))busy.set(k,[]);busy.get(k).push(x)};
    for(const x of y.bookings)if(!x.cancelled&&!selected.has(x.id))index(x);
    if(b.mode==='move'){
     if(![b.weekDelta,b.dayDelta,b.periodDelta].every(Number.isInteger))fail(400,'Độ dời phải là số nguyên.');
     for(const x of list){
      const room=b.roomId||x.roomId;
      if(!canRoom(u,room))fail(403,'Không có quyền tại phòng đích.');
      if(!people.has(x.username))people.set(x.username,x.username===u.username?u:await first(db,'SELECT * FROM users WHERE username=?',x.username));
      const person=people.get(x.username);
      if(!person?.active||!canRoom(person,room))fail(400,'Giáo viên '+x.teacher+' không được phân '+room);
      const day=(x.week-1+b.weekDelta)*7+x.day-2+b.dayDelta;
      const next={...x,roomId:room,week:Math.floor(day/7)+1,day:day%7+2,period:x.period+b.periodDelta};
      if(!validBooking(next))fail(400,'Đích ngoài tuần 1–37 hoặc ngoài 10 tiết. Kiểm tra độ dời.');
      if(key(x)===key(next)&&x.roomId===next.roomId)fail(400,'Có tiết không thay đổi. Chọn lại vị trí đích.');
      const match=(busy.get(key(next))||[]).find(t=>t.roomId===room||t.username===x.username||classKey(t.className)===classKey(x.className));
      if(match)conflicts.push('Tuần '+next.week+' · '+(next.day===8?'CN':'Thứ '+next.day)+(next.period<=5?' sáng ':' chiều ')+((next.period-1)%5+1)+' trùng '+(match.roomId===room?'phòng':match.username===x.username?'giáo viên':'lớp'));
      Object.assign(x,next);index(x);
     }
    }else for(const x of list)Object.assign(x,{cancelled:true,cancelledBy:u.username,cancelledAt:now});
    if(conflicts.length)fail(409,conflicts.slice(0,20).join('\n'));
    validateYear(y,b.year);
    if(b.preview===true)return reply({ok:true,revision:row.revision,items:list.map(({id,week,day,period,roomId})=>({id,week,day,period,roomId}))});
    if(b.confirm!==true)fail(400,'Cần xác nhận thao tác hàng loạt.');
   }else if(adding||editing){
    const old=editing?owned(b.id):null;
    if(old?.before||old?.after)fail(409,'Không sửa lịch đã bàn giao.');
    const who=old?.username||(u.role==='admin'&&b.teacherUser)||u.username;
    const user=who===u.username?u:await first(db,'SELECT * FROM users WHERE username=?',who);
    if(!user||!user.active||!canRoom(user,b.roomId))fail(400,'Giáo viên chưa được phân phòng hoặc đã bị khóa.');
    const slots=['previewMatrix','bookMatrix'].includes(action)?b.slots:[b],note=b.note??'';
    if(!Array.isArray(slots)||!slots.length||slots.length>2590||typeof note!=='string'||note.length>300||typeof b.className!=='string')fail(400,'Kiểm tra ô lịch, lớp và bài dạy.');
    const conflictList=[],dates=calendarDays(y.weekStart,y.breaks);
    const keys=new Set(),ids=new Set(),pending=[],errors=[];
    const key=x=>[x.week,x.day,x.period].join('|');
    const index=new Map();
    for(const x of y.bookings)if(!x.cancelled&&x!==old){
     const k=key(x);if(!index.has(k))index.set(k,[]);index.get(k).push(x);
    }
    for(const slot of slots){
     const x={id:slot?.id,roomId:b.roomId,week:slot?.week??b.week,day:slot?.day,period:slot?.period,className:b.className.trim(),username:who,teacher:user.full_name,cancelled:false,before:'',after:'',note:note.trim(),createdAt:old?.createdAt||now};
     if(!validBooking(x)||keys.has(key(x))||ids.has(x.id))fail(400,'Ô lịch không hợp lệ hoặc trùng.');
     keys.add(key(x));ids.add(x.id);
     const q=byId.get(x.id);
     if(q&&!editing){
      if(!q.cancelled&&['username','roomId','week','day','period','className','note'].every(f=>(q[f]??'')===x[f]))continue;
      fail(409,'Trùng mã lịch. Vui lòng chọn lại tiết.');
     }
     const offset=errors.length,date=dates[x.week]?.[x.day];
     const rule=closure(y,date,x.roomId,x.period);
     if(rule)errors.push('Tuần '+x.week+' · '+date+' · '+x.roomId+' khóa '+(x.period<=5?'sáng':'chiều')+' tiết '+((x.period-1)%5+1)+' '+rule.reason);
     if(y.closedDates?.includes(date))errors.push('Tuần '+x.week+' · '+date+' nghỉ học · '+(x.period<=5?'sáng':'chiều')+' tiết '+((x.period-1)%5+1));
     for(const t of index.get(key(x))||[]){
      const why=[t.roomId===x.roomId&&'phòng',t.username===who&&'giáo viên',classKey(t.className)===classKey(x.className)&&'lớp'].filter(Boolean);
      if(why.length)errors.push('Tuần '+x.week+' · '+(x.day===8?'CN':'Thứ '+x.day)+(x.period<=5?' sáng':' chiều')+' tiết '+((x.period-1)%5+1)+' trùng '+why.join(', ')+(canRoom(u,t.roomId)?' tại '+t.roomId:' tại phòng khác'));
     }
     if(errors.length>offset)conflictList.push({id:x.id,reason:errors.slice(offset).join(' / ')});
     else pending.push(x);
    }
    if(action==='previewMatrix')return reply({ok:true,revision:row.revision,available:pending.map(x=>x.id),conflicts:conflictList});
    if(errors.length)fail(409,errors.slice(0,20).join('\n')+(errors.length>20?'\nCòn '+(errors.length-20)+' xung đột.':''));
    if(!pending.length)return reply({ok:true,...viewYear(await readYear(db,b.year),u)});
    if(action==='bookMatrix'&&b.previewRevision!==undefined&&(!Number.isInteger(b.previewRevision)||b.previewRevision<Math.max(row.booking_rev,row.calendar_rev)))fail(409,'Dữ liệu đã thay đổi. Kiểm tra lại các tiết trước khi đăng ký.');
    if(editing)Object.assign(old,pending[0]);
    else{
     if(!await appendBookings(db,row,keyList,pending,u.username,action))continue;
     return reply({ok:true,...viewYear(await readYear(db,b.year),u)});
    }
   }else if(action==='cancelBooking'){
    const x=owned(b.id);
    if(x.before||x.after)fail(409,'Không hủy lịch đã ghi nhận bàn giao.');
    Object.assign(x,{cancelled:true,cancelledBy:u.username,cancelledAt:now});
   }else{
    const ids=b.ids??[b.id];
    if(!Array.isArray(ids)||!ids.length||ids.length>5||new Set(ids).size!==ids.length||!['before','after'].includes(b.phase)||!['Bình thường','Có phát sinh'].includes(b.status)||typeof b.note!=='string'||b.note.length>1000)fail(400,'Thông tin nhận/trả phòng không hợp lệ.');
    const group=ids.map(owned).sort((a,b)=>a.period-b.period),firstSlot=group[0];
    for(const [i,x] of group.entries()){
     if(['roomId','week','day','username','className'].some(k=>x[k]!==firstSlot[k])||x.period!==firstSlot.period+i||(x.period<=5)!==(firstSlot.period<=5))fail(400,'Chỉ gộp tiết liền nhau cùng giáo viên, lớp, phòng và buổi.');
     if(b.phase==='after'&&!x.before)fail(409,'Cần nhận phòng trước.');
     if(x[b.phase]&&(!b.confirmEdit||!Number.isInteger(b.revision)))fail(409,'Cần xác nhận sửa và ký lại báo cáo.');
     x[b.phase]=b.status;x[b.phase+'At']||=now;x[b.phase+'Note']=b.note;
    }
   }
   validateYear(y,b.year);const r=await persist(db,row,y,u.username,action);
   if(r)return reply({ok:true,...viewYear(r,u)});
  }fail(409,'Có nhiều thay đổi đồng thời, vui lòng thử lại.');
 }
 if(action==='saveCare'){
  if(!canCare(u,b.roomId)||!yearOk(b.year))fail(403,'Không có quyền phụ trách phòng này.');
 }else requireAdmin(u);
 if(action==='createYear'){
  validateYear(b.data,b.year);
  await persist(db,null,b.data,u.username,action);
  return reply({ok:true,revision:1});
 }
 if(action==='saveYear'||action==='restoreYear'||action==='saveForms'||action==='saveCare'){
  if(action==='restoreYear'&&b.confirmation!==b.year)fail(400,'Cần xác nhận đúng năm học.');
  if(!Number.isInteger(b.revision)||b.revision<1)fail(400,'Thiếu phiên bản dữ liệu.');
  for(let attempt=0;attempt<8;attempt++){
   const row=await readYear(db,b.year);if(!row)fail(404,'Không có năm học.');
   if(b.revision>row.revision||b.revision<row.forms_rev||(['restoreYear','saveYear'].includes(action)&&b.revision!==row.revision))
    fail(409,'Hồ sơ đã thay đổi. Tải bản nháp trước khi làm mới.');
   let y=JSON.parse(row.data);
   if(action==='restoreYear')y=b.data;
   else if(action==='saveCare'){
    if(!b.m03||!b.m04)fail(400,'Thiếu dữ liệu kiểm tra.');
    Object.assign(y.rooms[b.roomId],{m03:b.m03,m04:b.m04});
   }else if(action==='saveForms'){
    y.rooms=b.rooms;
    if(!Array.isArray(b.faultChanges))fail(400,'Thiếu danh sách thay đổi.');
    for(const change of b.faultChanges){
     const i=y.faultReports.findIndex(x=>x.id===change?.old?.id);
     if(i<0||JSON.stringify(y.faultReports[i])!==JSON.stringify(change.old))fail(409,'Phiếu báo hỏng đã được cập nhật.');
     if(change.next===null)y.faultReports.splice(i,1);
     else if(change.next?.id===change.old.id)y.faultReports[i]=change.next;
     else fail(400,'Mã phiếu không hợp lệ.');
    }
   }else{
    // Legacy client cannot overwrite the schedule through a form save.
    validateYear(b.data,b.year);
    y.rooms=b.data.rooms;y.faultReports=b.data.faultReports;
   }
   validateYear(y,b.year);
   const r=await persist(db,row,y,u.username,action);
   if(r)return reply({ok:true,revision:r.revision});
  }
  fail(409,'Hệ thống đang cập nhật. Vui lòng thử lại.');
 }
 if(action==='createUser'){
  if(b.phone!==undefined&&!phoneOk(b.phone))fail(400,'Số điện thoại không hợp lệ.');
  if(!nameOk(b.username)||!pwOk(b.password)||typeof b.fullName!=='string'||!b.fullName.trim()||b.fullName.length>150||!['admin','teacher'].includes(b.role)||!roomOk(b.rooms))fail(400,'Thông tin tài khoản không hợp lệ.');
  const salt=random(16),ph=await passwordHash(b.password,salt);
  const r=await run(db,'INSERT OR IGNORE INTO users(username,full_name,role,rooms,salt,password_hash) VALUES(?,?,?,?,?,?)',b.username,b.fullName.trim(),b.role,JSON.stringify(b.role==='admin'?ROOMS:b.rooms),salt,ph);
  if(!r.meta.changes)fail(409,'Tên đăng nhập đã tồn tại.');if(b.phone)await run(db,'INSERT INTO user_profiles(username,phone) VALUES(?,?)',b.username,b.phone);await run(db,'INSERT INTO audit_log(actor,action,target) VALUES(?,?,?)',u.username,'createUser',b.username);return reply({ok:true});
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
  try{res=await route(ctx);}catch(e){if(retryable(e))e=Object.assign(Error('Dữ liệu vừa thay đổi. Kiểm tra lại trước khi ký.'),{status:409});if(!e.status)console.error('QLPM API error',e.message);res=reply({ok:false,error:e.status?e.message:'Lỗi máy chủ hoặc cấu hình D1.'},e.status||500);}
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