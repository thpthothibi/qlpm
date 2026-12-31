import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync} from 'node:fs';
import vm from 'node:vm';
import {onRequest} from '../functions/api/state.js';
const sql=new DatabaseSync(':memory:');sql.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'));
class Statement{
 constructor(q,args=[]){this.q=q;this.args=args;}bind(...a){return new Statement(this.q,a);}
 async first(){return sql.prepare(this.q).get(...this.args)||null;}
 async all(){return {results:sql.prepare(this.q).all(...this.args)};}
 async run(){return {meta:{changes:Number(sql.prepare(this.q).run(...this.args).changes)}};}
}
const DB={prepare:q=>new Statement(q),async batch(stmts){sql.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
const env={DB,GITHUB_ORIGIN:'https://thpthothibi.github.io',SETUP_SECRET:'test-secret-for-local-only-123456789'};
const base='https://test.example/api/state';
let passes=0;
async function req(action,b,cookie='',status=200,query='',origin='https://test.example'){
 const request=new Request(base+'?action='+action+query,{method:b===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:origin,'Content-Type':'application/json','CF-Connecting-IP':'127.0.0.1'},body:b===undefined?undefined:JSON.stringify(b)});
 const res=await onRequest({request,env});const j=await res.json();assert.equal(res.status,status,action+': '+JSON.stringify(j));passes++;return {...j,cookie:res.headers.get('Set-Cookie')?.split(';')[0]};
}
const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const frontend=html.match(/<script>([\s\S]*?)<\/script>/)[1].split('// Boot')[0];
const ctx=vm.createContext({window:{addEventListener(){}},console,structuredClone,crypto,TextEncoder});
vm.runInContext(frontend,ctx);
const evaluate=s=>vm.runInContext(s,ctx);
const year='2026 - 2027';const data=JSON.parse(evaluate('JSON.stringify(createEmptyYear("2026 - 2027"))'));
delete data.bookings; // existing V2.0.2 record without new field
assert.equal(data.rooms.PM1.m01.length,0);assert.equal(data.faultReports.length,0);
assert.equal((await req('session')).needsSetup,true);
await req('year',undefined,'',401,'&year='+encodeURIComponent(year));
await req('setup',{username:'admin',password:'Testing-Admin-123!',setupSecret:'bad'},'',403);
await req('setup',{username:'admin',password:'Abcd123',setupSecret:env.SETUP_SECRET},'',400);
const admin=(await req('setup',{username:'admin',password:'Abcd123!',setupSecret:env.SETUP_SECRET})).cookie;
await req('setup',{username:'admin',password:'Testing-Admin-123!',setupSecret:env.SETUP_SECRET},'',409);
await req('createYear',{year,data},admin);
await req('saveYear',{year,data,revision:1},'',401);
await req('saveYear',{year,data,revision:1},admin,403,'','https://other.example');
await req('createUser',{username:'gv.test',password:'Abcd123',fullName:'GV Kiểm thử',role:'teacher',rooms:['PM1']},admin,400);
await req('createUser',{username:'gv.test',password:'Gv12345!',fullName:'GV Kiểm thử',role:'teacher',rooms:['PM1']},admin);
const teacher=(await req('login',{username:'gv.test',password:'Gv12345!'})).cookie;
const adminUsers=(await req('users',undefined,admin)).users;
assert(!JSON.stringify(adminUsers).includes('password_hash'));
assert.equal(sql.prepare('select password_hash from users where username=?').get('admin').password_hash.length,64);
await req('users',undefined,teacher,403);
const t=(await req('year',undefined,teacher,200,'&year='+encodeURIComponent(year)));
assert.deepEqual(Object.keys(t.data.rooms),['PM1']);
assert(!('m02' in t.data.rooms.PM1));
await req('saveYear',{year,data,revision:1},teacher,403);
const f={id:'BH-'+crypto.randomUUID(),year,roomId:'PM1',device:'Máy 01',desc:'Không khởi động',period:'Tiết 1',severity:'Khẩn cấp'};
await req('fault',{...f,roomId:'PM4'},teacher,403);
const report=await req('fault',f,teacher);assert.equal(report.revision,2);
const duplicate=await req('fault',f,teacher);assert.equal(duplicate.data.faultReports.length,1);assert.equal(duplicate.revision,2);
await req('saveYear',{year,data,revision:1},admin,409);
const fresh=await req('year',undefined,admin,200,'&year='+encodeURIComponent(year));assert.equal(fresh.data.faultReports.length,1);
const bad=structuredClone(fresh.data);bad.rooms.PM1.m01=[{code:'M1'},{code:'m1'}];
await req('saveYear',{year,data:bad,revision:2},admin,400);
await req('saveYear',{year,data:fresh.data,revision:2},admin);
const two=await Promise.all([req('fault',{...f,id:'BH-'+crypto.randomUUID(),desc:'A'},teacher),req('fault',{...f,id:'BH-'+crypto.randomUUID(),desc:'B'},teacher)]);
const finalYear=await req('year',undefined,admin,200,'&year='+encodeURIComponent(year));assert.equal(finalYear.data.faultReports.length,3);
await req('audit',undefined,admin);
const careRequest={year,roomId:'PM1',revision:finalYear.revision,m03:{},m04:{}};
await req('saveCare',careRequest,teacher,403);
await req('editCaretakers',{username:'gv.test',rooms:['PM4']},admin,400);
await req('editCaretakers',{username:'gv.test',rooms:['PM1']},admin);
await req('year',undefined,teacher,401,'&year='+encodeURIComponent(year));
const care=(await req('login',{username:'gv.test',password:'Gv12345!'})).cookie;
const cv=await req('year',undefined,care,200,'&year='+encodeURIComponent(year));
assert('m03' in cv.data.rooms.PM1);assert(!('m02' in cv.data.rooms.PM1));
await req('saveCare',{...careRequest,roomId:'PM2'},care,403);
await req('saveCare',{...careRequest,revision:1},care,409);
const savedCare=await req('saveCare',careRequest,care);
const booking={id:'LH-'+crypto.randomUUID(),year,roomId:'PM1',week:20,day:2,period:1,className:'10A01'};
await req('bookRoom',{...booking,roomId:'PM4'},care,403);
const booked=await req('bookRoom',booking,care);assert.equal(booked.data.bookings.length,1);
await req('bookRoom',{...booking,id:'LH-'+crypto.randomUUID()},admin,409);
await req('logBooking',{year,id:booking.id,phase:'after',status:'Bình thường',note:''},care,409);
await req('logBooking',{year,id:booking.id,phase:'before',status:'Bình thường',note:''},care);
await req('logBooking',{year,id:booking.id,phase:'after',status:'Có phát sinh',note:'Máy lỗi'},care);
await req('cancelBooking',{year,id:booking.id},care,409);
const other={...booking,id:'LH-'+crypto.randomUUID(),period:2};
await req('bookRoom',other,care);
await req('cancelBooking',{year,id:other.id},care);
await req('bookRoom',{...other,id:'LH-'+crypto.randomUUID()},care);
const newY=await req('year',undefined,admin,200,'&year='+encodeURIComponent(year));assert.equal(newY.data.faultReports.length,3);assert.equal(newY.data.bookings.length,3);
await req('restoreYear',{year,revision:newY.revision,data:newY.data,confirmation:'wrong'},admin,400);
await req('restoreYear',{year,revision:newY.revision,data:newY.data,confirmation:year},care,403);
await req('editRooms',{username:'gv.test',rooms:['PM2']},admin);
await req('year',undefined,teacher,401,'&year='+encodeURIComponent(year));
await req('toggleUser',{username:'gv.test',active:false},admin);
await req('year',undefined,teacher,401,'&year='+encodeURIComponent(year));
await req('login',{username:'gv.test',password:'Gv12345!'},'',401);
await req('resetUser',{username:'gv.test',password:'Short77'},admin,400);
await req('resetUser',{username:'gv.test',password:'Reset77!'},admin);
await req('password',{oldPassword:'Abcd123!',password:'Short77'},admin,400);
await req('password',{oldPassword:'Abcd123!',password:'NewPass!'},admin);
const admin2=(await req('login',{username:'admin',password:'NewPass!'})).cookie;
await req('logout',{},admin2);
await req('users',undefined,admin,401);
const githubOrigin='https://thpthothibi.github.io';
async function crossReq(action,b,token='',status=200,origin=githubOrigin,query=''){
 const res=await onRequest({env,request:new Request(base+'?action='+action+query,{method:b===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',Authorization:token?'Bearer '+token:'','CF-Connecting-IP':'127.0.0.2'},body:b===undefined?undefined:JSON.stringify(b)})});
 assert.equal(res.status,status,action);if(origin===githubOrigin)assert.equal(res.headers.get('Access-Control-Allow-Origin'),githubOrigin);
 assert.equal(res.headers.get('Set-Cookie'),null);passes++;return res.json();
}
const preflight=await onRequest({env,request:new Request(base,{method:'OPTIONS',headers:{Origin:githubOrigin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'authorization,content-type'}})});
assert.equal(preflight.status,204);assert.equal(preflight.headers.get('Access-Control-Allow-Origin'),githubOrigin);passes++;
await crossReq('login',{username:'admin',password:'NewPass!'},'',403,'https://evil.example');
const ghLogin=await crossReq('login',{username:'admin',password:'NewPass!'});assert.match(ghLogin.token,/^[a-f0-9]{64}$/);
await crossReq('year',undefined,'',401,githubOrigin,'&year='+encodeURIComponent(year));
await crossReq('year',undefined,ghLogin.token,200,githubOrigin,'&year='+encodeURIComponent(year));
await crossReq('year',undefined,ghLogin.token,403,'https://evil.example','&year='+encodeURIComponent(year));
await crossReq('logout',{},ghLogin.token);
await crossReq('year',undefined,ghLogin.token,401,githubOrigin,'&year='+encodeURIComponent(year));
evaluate('currentUser={username:"admin",fullName:"Admin",role:"admin",rooms:ROOMS.map(r=>r.id)};appState.activeYear="2026 - 2027"; appState.years[appState.activeYear]=createEmptyYear(appState.activeYear)');
for(const tab of ['dashboard','faults','m01','m02','m02a','m03','m04','m05','m06','m07','m08','users','bookings','backup']){
 assert(evaluate('uiState.tab='+JSON.stringify(tab)+';renderMainContent().length')>100,tab);passes++;
}
evaluate('currentUser={username:"gv.test",fullName:"GV",role:"teacher",rooms:["PM1"]};uiState.roomId="PM1"');
assert(!evaluate('renderFaults()').includes('value="PM4"'));passes++;
assert.equal(evaluate('computeDashboardStats().perRoom.length'),1);passes++;
evaluate('currentUser={username:"admin",fullName:"Admin",role:"admin",rooms:ROOMS.map(r=>r.id)};game=0'.replace(';game=0',''));
evaluate('getRoomData("PM1").m01=Array.from({length:49},(_,i)=>({code:"M"+i,name:"Máy",status:""}))');
assert.equal(evaluate('computeDashboardStats().unknown'),49);passes++;
assert(evaluate('renderDashboard()').includes('Chưa cập nhật trạng thái: <b>49'));passes++;
assert(evaluate('renderDashboard()').includes('Chưa phát sinh sự cố trong năm học'));passes++;
assert.equal(evaluate('computeDashboardStats().total'),49);passes++;
const xlsx=evaluate('makeXlsx(excelRows("m01"))');assert.equal(xlsx[0],80);passes++;
if(process.env.XLSX_TEST_FILE)writeFileSync(process.env.XLSX_TEST_FILE,Buffer.from(xlsx));
console.log('PASS:',passes,'kiểm tra API/render; SQLite giả lập D1, không phải Cloudflare thật.');
