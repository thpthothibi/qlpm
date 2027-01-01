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
const DB={prepare:q=>new Statement(q),async batch(stmts){await new Promise(resolve=>setImmediate(resolve));sql.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.all());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
const env={DB,GITHUB_ORIGIN:'https://thpthothibi.github.io',SETUP_SECRET:'test-secret-for-local-only-123456789'};
const base='https://test.example/api/state';
const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const frontend=html.match(/<script>([\s\S]*?)<\/script>/)[1].split('// Boot')[0];
const ctx=vm.createContext({window:{addEventListener(){}},console,structuredClone,crypto,TextEncoder});
vm.runInContext(frontend,ctx);
const evaluate=s=>vm.runInContext(s,ctx);
const year='2026 - 2027';const data=JSON.parse(evaluate('JSON.stringify(createEmptyYear("2026 - 2027"))'));
// Isolated QA only. No HTTP connections. Independent pre-issued test sessions.
import {createHash,randomBytes} from 'node:crypto';
import {persist} from '../functions/storage.js';
const rooms=['PM1','PM2','PM3','PM4'];
const users=Array.from({length:109},(_,i)=>{
 const name='gv'+(100+i),token=randomBytes(32).toString('hex');
 sql.prepare("INSERT INTO users(username,full_name,role,rooms,salt,password_hash) VALUES(?,?,'teacher',?,'fixture','fixture')").run(name,'Giáo viên '+i,JSON.stringify(rooms));
 sql.prepare('INSERT INTO sessions VALUES(?,?,?)').run(createHash('sha256').update(token).digest('hex'),name,Math.floor(Date.now()/1000)+3600);
 return {name,token,i};
});
data.bookings=[];
for(let week=1;week<=37;week++)for(let day=2;day<=7;day++)for(let period=1;period<=5;period++)for(const roomId of rooms){
 const i=data.bookings.length%109;
 data.bookings.push({week,day,period,roomId,id:'LH-'+crypto.randomUUID(),username:users[i].name,teacher:'Giáo viên '+i,className:'10A0'+roomId.slice(-1),before:'Bình thường',after:'Bình thường',beforeAt:'2026-09-07T08:00:00Z',afterAt:'2026-09-07T09:00:00Z',note:'Thực hành tin học tại phòng máy',beforeNote:'Kiểm tra máy',afterNote:'Bàn giao đủ thiết bị',cancelled:false});
}
await persist(DB,null,data,'qa','createYear');
console.log('Fixture',data.bookings.length,Buffer.byteLength(JSON.stringify(data)));
async function call(user,action,b,query=''){
 const request=new Request(base+'?action='+action+'&year='+encodeURIComponent(year)+query,{method:b?'POST':'GET',headers:{Cookie:'htb_qlpm_v2='+user.token,Origin:'https://test.example','Content-Type':'application/json'},body:b?JSON.stringify({...b,year}):undefined});
 const res=await onRequest({request,env}),raw=await res.text(),j=JSON.parse(raw);
 if(res.ok&&action==='year')assert.equal(j.data.bookings.length,4440);
 if(res.ok&&action==='weeklyReport')assert(j.result.every(r=>r.rows.every(x=>x.username===user.name)));
 return {status:res.status,error:j.error,bytes:Buffer.byteLength(raw)};
}
async function wave(label,arr,fn){
 const start=performance.now();
 const rows=await Promise.all(arr.map(async u=>({...await fn(u),ms:Math.round(performance.now()-start)})));
 const times=rows.map(r=>r.ms).sort((a,b)=>a-b),pct=p=>times[Math.ceil(p*times.length)-1];
 console.log(JSON.stringify({label,n:arr.length,status:rows.reduce((a,r)=>(a[r.status]=(a[r.status]||0)+1,a),{}),p50:pct(.5),p95:pct(.95),max:pct(1),totalBytes:rows.reduce((a,r)=>a+r.bytes,0),errors:[...new Set(rows.map(r=>r.error).filter(Boolean))]}));
 return rows;
}
const count=t=>sql.prepare('SELECT count(*) n FROM '+t).get().n;
await wave('year',users,u=>call(u,'year'));
await wave('weeklyReport',users,u=>call(u,'weeklyReport',null,'&from=12&to=12&room=ALL'));
await wave('fault',users,u=>call(u,'fault',{id:'BH-'+crypto.randomUUID(),roomId:'PM1',device:'PC-'+u.i,desc:'Kiểm thử',period:'Tiết 1',severity:'Nhẹ'}));
assert.equal(count('fault_reports'),109);
const book=(i,same=false)=>({id:'LH-'+crypto.randomUUID(),roomId:'PM1',week:same?37:1+Math.floor(i/5),day:2,period:same?6:6+i%5,className:'TEST'+i});
const batch=users.map(u=>book(u.i));
const firstWave=await wave('distinct',users,u=>call(u,'bookRoom',batch[u.i]));
const failed=users.filter(u=>firstWave[u.i].status===409);
assert.equal(count('bookings'),4440+109-failed.length);
if(failed.length)await wave('retry-sequential', [users[0]],async()=>{let bytes=0;for(const u of failed){const r=await call(u,'bookRoom',batch[u.i]);assert.equal(r.status,200);bytes+=r.bytes}return {status:200,bytes}});
assert.equal(count('bookings'),4549);
const race=await wave('sameSlot',users.slice(0,10),u=>call(u,'bookRoom',book(u.i,true)));
assert.equal(race.filter(r=>r.status===200).length,1);
assert.equal(count('bookings'),4550);
console.log('Final:',count('bookings'),'bookings,',count('fault_reports'),'faults');
