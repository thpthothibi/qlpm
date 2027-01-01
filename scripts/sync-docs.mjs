import {readFileSync,writeFileSync} from 'node:fs';
const source=readFileSync(new URL('../public/index.html',import.meta.url),'utf8').split('\n');
const i=source.findIndex(x=>x.startsWith('const API_BASE = '));
if(i<0||!source[3].includes('charset'))throw Error('Kiểm tra vị trí API_BASE và charset');
source[i]="const API_BASE = 'https://qlpm-hothibi.pages.dev/api/state'; // đổi đúng URL Cloudflare nếu tên dự án khác";
source.splice(4,0,...["  <meta name=\"referrer\" content=\"no-referrer\" />", "  <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src https://qlpm-hothibi.pages.dev; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'\">"]);
writeFileSync(new URL('../docs/index.html',import.meta.url),source.join('\n'));
