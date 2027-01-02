// D1 storage adapter. A read batch gives a consistent snapshot. Every write
// is one guarded transaction. No SQL bind ever contains the whole school year.
const stmt=(db,q,...args)=>db.prepare(q).bind(...args);
const json=JSON.stringify;
const parse=JSON.parse;
export async function readYear(db,label,range){
 const query=(q,...args)=>stmt(db,q,label,...args);
 const queries=[query('SELECT y.*,s.* FROM years y LEFT JOIN year_state s ON y.label=s.year_label WHERE y.label=?')];
 if(range){
  const {from,to,room,username}=range;
  queries.push(query('SELECT payload FROM bookings WHERE year_label=? AND cancelled=0 AND week BETWEEN ? AND ?'+(room==='ALL'?'':' AND room_id=?')+(username?' AND username=?':''),
   from,to,...(room==='ALL'?[]:[room]),...(username?[username]:[])));
 }else{
  queries.push(query('SELECT payload,changed_rev FROM bookings WHERE year_label=? ORDER BY rowid'),
   query('SELECT payload,sort_key FROM fault_reports WHERE year_label=? ORDER BY sort_key'),
   query('SELECT room_id,payload FROM form_parts WHERE year_label=? ORDER BY room_id,part'));
 }
 const [meta,book,faults,parts]=await db.batch(queries);
 const row=meta.results[0];if(!row)return null;
 if(!row.year_label)throw Object.assign(Error('Chưa chuyển dữ liệu năm học sang V2.5.'),{status:503});
 const y=parse(row.data);y.bookings=book.results.map(t=>parse(t.payload));
 if(!range){
  row.versions=new Map(y.bookings.map((x,i)=>[x.id,book.results[i].changed_rev]));
  y.faultReports=faults.results.map(t=>parse(t.payload));row.ranks=new Map(y.faultReports.map((x,i)=>[x.id,faults.results[i].sort_key]));y.rooms={};
  for(const t of parts.results)y.rooms[t.room_id]=(y.rooms[t.room_id]||'')+t.payload;
  for(const k in y.rooms)y.rooms[k]=parse(y.rooms[k]);
 }
 row.data=json(y);return row;
}
export function guard(db,label,revision){
 return stmt(db,'INSERT INTO write_check(ok) SELECT 0 WHERE NOT EXISTS(SELECT 1 FROM years WHERE label=? AND revision=?)',label,revision);
}
export const retryable=e=>/qlpm_retry|CHECK constraint failed: ok=1/i.test(e.message);
function chunks(items){
 const out=[];let size=0,batch=[];
 for(const t of items){
  const n=json(t).length+1;
  if(size+n>180000&&batch.length){out.push(json(batch));batch=[];size=0}
  batch.push(t);size+=n;
 }
 if(batch.length)out.push(json(batch));
 return out;
}
function changes(old,next){
 const previous=new Map(old.map(x=>[x.id,json(x)])),put=[];
 for(const x of next){
  if(previous.get(x.id)===json(x))previous.delete(x.id);
  else put.push(x);
 }
 return {remove:[...previous.keys()],put};
}
export async function persist(db,row,y,actor,action){
 const {bookings=[],faultReports,rooms,...metadata}=y;
 const label=y.label,prev=row?parse(row.data):{rooms:{},bookings:[],faultReports:[]};
 const rev=(row?.revision||0)+1;
 const batch=[],add=(q,...args)=>batch.push(stmt(db,q,...args));
 const forms=Object.keys(rooms).filter(k=>json(rooms[k])!==json(prev.rooms[k]));
 const calendar=['setWeek','setCalendar','createYear','restoreYear'].includes(action);
 const diff=changes(prev.bookings,bookings),hasBookings=!!(diff.remove.length||diff.put.length);
 const hasFaults=json(prev.faultReports)!==json(faultReports);
 if(row){
  batch.push(guard(db,label,row.revision));
  add('UPDATE years SET revision=?,actor=?,updated_at=CURRENT_TIMESTAMP'+(calendar?',data=?':'')+' WHERE label=?',rev,actor,...(calendar?[json(metadata)]:[]),label);
  add('UPDATE year_state SET forms_rev=?,calendar_rev=?,booking_rev=?,fault_rev=? WHERE year_label=?',
    forms.length||action==='saveYear'||action==='restoreYear'?rev:row.forms_rev,calendar?rev:row.calendar_rev,
    hasBookings?rev:row.booking_rev,hasFaults?rev:row.fault_rev,label);
 }else{
  // Compare the numeric year pair within the same D1 transaction, including old spaced labels.
  add("INSERT INTO write_check(ok) SELECT 0 WHERE EXISTS(SELECT 1 FROM years WHERE substr(label,1,4)=? AND substr(label,-4)=?)",label.slice(0,4),label.slice(-4));
  add('INSERT INTO years(label,data,actor) VALUES(?,?,?)',label,json(metadata),actor);
  add('INSERT INTO year_state VALUES(?,?,?,?,?)',label,rev,rev,rev,rev);
 }
 for(const k of forms){
  add('DELETE FROM form_parts WHERE year_label=? AND room_id=?',label,k);
  const s=json(rooms[k]);
  for(let start=0,i=0;start<s.length;i++){
   let end=Math.min(start+180000,s.length);
   if(end<s.length&&/[\uD800-\uDBFF]/.test(s[end-1]))end--;
   add('INSERT INTO form_parts VALUES(?,?,?,?)',label,k,i,s.slice(start,end));start=end;
  }
 }
 // Remove only changed or deleted rows first, so moves can exchange slots.
 for(const ids of chunks(diff.remove))add('DELETE FROM bookings WHERE year_label=? AND id IN (SELECT value FROM json_each(?))',label,ids);
 for(const part of chunks(diff.put))add(`INSERT INTO bookings
  SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.roomId'),json_extract(value,'$.week'),
  json_extract(value,'$.day'),json_extract(value,'$.period'),json_extract(value,'$.username'),
  json_extract(value,'$.className'),coalesce(json_extract(value,'$.cancelled'),0),?,value FROM json_each(?)`,label,rev,part);
 if(hasFaults){
  const delta=changes(prev.faultReports,faultReports);
  for(const ids of chunks(delta.remove))add('DELETE FROM fault_reports WHERE year_label=? AND id IN (SELECT value FROM json_each(?))',label,ids);
  // New reports sort ahead of existing reports. Preserve explicit snapshot order on restore.
  if(action==='restoreYear')add('DELETE FROM fault_reports WHERE year_label=?',label);
  const write=action==='restoreYear'?faultReports:delta.put;
  const rank=new Map(faultReports.map((x,i)=>[x.id,i]));
  for(const part of chunks(write.map(x=>({rank:action==='restoreYear'?rank.get(x.id):(row?.ranks?.get(x.id)??rank.get(x.id)),x}))))add(`INSERT INTO fault_reports
   SELECT ?,json_extract(value,'$.x.id'),json_extract(value,'$.x.roomId'),json_extract(value,'$.x.reporterUser'),
   json_extract(value,'$.x.status'),?,json_extract(value,'$.rank'),json_extract(value,'$.x') FROM json_each(?)`,label,rev,part);
 }
 add('INSERT INTO audit_log(actor,action,target,revision) VALUES(?,?,?,?)',actor,action,
  label+' · '+(hasBookings?diff.put.length+' tiết '+diff.put.slice(0,3).map(x=>x.roomId+'/T'+x.week).join(', '):hasFaults?'Phiếu báo hỏng':forms.join(', ')),rev);
 try{await db.batch(batch)}catch(e){
  if(!row&&retryable(e))throw Object.assign(Error('Năm học đã tồn tại. Kiểm tra cả cách viết có dấu cách.'),{status:409});
  if(retryable(e))return null;
  if(/UNIQUE constraint failed: years.label/i.test(e.message))throw Object.assign(Error('Năm học đã tồn tại.'),{status:409});
  throw e;
 }
 return {data:json(y),revision:rev,updated_at:new Date().toISOString()};
}

// Read the candidates for a new booking, including cancelled IDs for replay checks.
// The same predicate is used in the transactional guard before inserting.
function candidateSql(guarded){
 const suffix=guarded?' AND b.changed_rev>?':'';
 return ['b.week=json_extract(j.value,\'$[0]\') AND b.day=json_extract(j.value,\'$[1]\') AND b.period=json_extract(j.value,\'$[2]\') AND b.cancelled=0',
  "b.id=json_extract(j.value,'$[3]')"].map(test=>
  'SELECT '+(guarded?'1':'b.payload')+' FROM json_each(?) j CROSS JOIN bookings b WHERE b.year_label=? AND '+test+suffix
 ).join(' UNION ALL ');
}
export async function candidates(db,label,keys){
 const [meta,found]=await db.batch([
  stmt(db,'SELECT y.*,s.* FROM years y JOIN year_state s ON y.label=s.year_label WHERE y.label=?',label),
  stmt(db,candidateSql(false),keys,label,keys,label)
 ]);
 const row=meta.results[0];if(!row)return null;
 const y=parse(row.data);
 y.bookings=[...new Set(found.results.map(t=>t.payload))].map(s=>parse(s));
 row.data=json(y);
 return row;
}
export async function appendBookings(db,row,keys,pending,actor,action){
 const year=row.label,rev=row.revision;
 const ops=[],add=(q,...args)=>ops.push(stmt(db,q,...args));
 add('INSERT INTO write_check(ok) SELECT 0 WHERE NOT EXISTS(SELECT 1 FROM year_state WHERE year_label=? AND calendar_rev=?) OR EXISTS('+candidateSql(true)+')',
  year,row.calendar_rev,keys,year,rev,keys,year,rev);
 add('UPDATE years SET revision=revision+1,actor=?,updated_at=CURRENT_TIMESTAMP WHERE label=?',actor,year);
 add('UPDATE year_state SET booking_rev=(SELECT revision FROM years WHERE label=?) WHERE year_label=?',year,year);
 for(const part of chunks(pending))add(`INSERT INTO bookings
 SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.roomId'),json_extract(value,'$.week'),
 json_extract(value,'$.day'),json_extract(value,'$.period'),json_extract(value,'$.username'),
 json_extract(value,'$.className'),0,(SELECT revision FROM years WHERE label=?),value FROM json_each(?)`,year,year,part);
 add('INSERT INTO audit_log(actor,action,target,revision) SELECT ?,?,?,revision FROM years WHERE label=?',
 actor,action,year+' · '+pending.length+' tiết '+pending[0].roomId,year);
 try{await db.batch(ops);return true}catch(e){if(retryable(e))return false;throw e}
}
