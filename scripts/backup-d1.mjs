// Run from the administrator workstation, never from the Pages frontend.
import {spawnSync} from 'node:child_process';
import {chmodSync,mkdirSync,statSync,writeFileSync,createReadStream,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
const name=process.argv[2];
if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(name||''))throw Error('Nhập tên D1. Ví dụ node scripts/backup-d1.mjs qlpm-hothibi-v2');
const dir=resolve(process.argv[3]||join(homedir(),'HTB-D1-Backup'));
mkdirSync(dir,{recursive:true,mode:0o700});
const diff=relative(realpathSync(fileURLToPath(new URL('../',import.meta.url))),realpathSync(dir));
if(!isAbsolute(diff)&&!/^\.\.([/\\]|$)/.test(diff))throw Error('Phải lưu bản sao ngoài thư mục mã nguồn.');
const folder=join(dir,name+'-'+new Date().toISOString().replace(/[:.]/g,'-'));
mkdirSync(folder,{mode:0o700});
const file=join(folder,'database.sql');
const args=['wrangler','d1','export',name,'--remote','--output=database.sql'];
const p=process.platform==='win32'
 ?spawnSync('cmd.exe',['/d','/s','/c','npx '+args.join(' ')],{cwd:folder,stdio:'inherit'})
 :spawnSync('npx',args,{cwd:folder,stdio:'inherit'});
if(p.status!==0||!statSync(file).size)throw Error('Xuất D1 chưa hoàn tất. Không dùng tệp này để khôi phục.');
chmodSync(file,0o600);
const sha=createHash('sha256');
for await(const block of createReadStream(file))sha.update(block);
writeFileSync(file+'.sha256',sha.digest('hex')+'  database.sql\n',{mode:0o600});
console.log('Đã xuất SQL và mã kiểm tra vào',folder);
console.log('Dữ liệu nhạy cảm. Bảo quản trên ổ mã hóa, kiểm thử nhập trên D1 trống và xóa phiên đăng nhập sau khôi phục.');
