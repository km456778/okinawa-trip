// 用法: node tools/extract.mjs 密碼 → 從 index.html 解出明文資料到 src/data.json（此檔已在 .gitignore，不可提交）
import { readFileSync, writeFileSync } from 'node:fs';
import { webcrypto as c } from 'node:crypto';
const pw = process.argv[2];
if (!pw) { console.error('需要密碼'); process.exit(1); }
const html = readFileSync('index.html', 'utf8');
const enc = JSON.parse(html.match(/const ENC=(\{.*?\});\n/)[1]);
const sub = c.subtle, b = s => Uint8Array.from(Buffer.from(s, 'base64'));
const base = await sub.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
for (const sl of enc.slots) {
  try {
    const k = await sub.deriveKey({ name: 'PBKDF2', salt: b(sl.salt), iterations: enc.it, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const raw = await sub.decrypt({ name: 'AES-GCM', iv: b(sl.iv) }, k, b(sl.wk));
    const dk = await sub.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    const pt = await sub.decrypt({ name: 'AES-GCM', iv: b(enc.iv) }, dk, b(enc.ct));
    writeFileSync('src/data.json', JSON.stringify(JSON.parse(new TextDecoder().decode(pt)), null, 1));
    console.log('ok → src/data.json'); process.exit(0);
  } catch (e) {}
}
console.error('密碼錯誤'); process.exit(1);
