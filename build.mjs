// 用法: node build.mjs 密碼1 密碼2 ...  → 產生根目錄 index.html（資料以 AES-GCM 加密）
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { webcrypto as c } from 'node:crypto';

const pws = process.argv.slice(2);
if (!pws.length) { console.error('需要至少一組密碼'); process.exit(1); }
const sub = c.subtle, te = new TextEncoder(), IT = 200000;
const b64 = u => Buffer.from(u).toString('base64');
const rnd = n => c.getRandomValues(new Uint8Array(n));

const data = readFileSync('src/data.json');
const dkRaw = rnd(32);
const dk = await sub.importKey('raw', dkRaw, 'AES-GCM', false, ['encrypt']);
const iv = rnd(12);
const ct = await sub.encrypt({ name: 'AES-GCM', iv }, dk, data);

const slots = [];
for (const pw of pws) {
  const salt = rnd(16), siv = rnd(12);
  const base = await sub.importKey('raw', te.encode(pw), 'PBKDF2', false, ['deriveKey']);
  const k = await sub.deriveKey({ name: 'PBKDF2', salt, iterations: IT, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const wk = await sub.encrypt({ name: 'AES-GCM', iv: siv }, k, dkRaw);
  slots.push({ salt: b64(salt), iv: b64(siv), wk: b64(wk) });
}
const enc = { it: IT, iv: b64(iv), ct: b64(ct), slots };
const html = readFileSync('src/template.html', 'utf8').replace('/*ENC*/null', JSON.stringify(enc));

writeFileSync('index.html', html);
console.log('ok', html.length, 'bytes,', slots.length, 'slots');
