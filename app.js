/* 掌機 GBA 模擬器 — 外殼程式（卡帶櫃、存檔、輸入、全螢幕…）
   遊戲核心跑在 player.html 的 iframe 裡，每次換遊戲就重建一個 iframe。 */
(() => {
'use strict';

/* ---------- 小工具 ---------- */
const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) { if (kid == null || kid === false) continue; el.append(kid.nodeType ? kid : document.createTextNode(kid)); }
  return el;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fmtTime = t => new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

/* ---------- 壓縮 / zip 寫入 ---------- */
async function pipeBytes(u8, stream) {
  const out = new Blob([u8]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}
const gz = u8 => pipeBytes(u8, new CompressionStream('gzip'));
const gunz = u8 => pipeBytes(u8, new DecompressionStream('gzip'));
const deflateRaw = u8 => pipeBytes(u8, new CompressionStream('deflate-raw'));
async function packState(st) { try { return { data: await gz(st), z: 'gzip' }; } catch (e) { return { data: st, z: null }; } }
async function unpackState(rec) { const d = new Uint8Array(rec.data); return rec.z === 'gzip' ? gunz(d) : d; }

const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
async function makeZip(files) {
  const enc = new TextEncoder(), parts = [], central = []; let offset = 0;
  for (const f of files) {
    const nameB = enc.encode(f.name), raw = f.data, crc = crc32(raw);
    let comp = raw, method = 0;
    if (raw.length > 256) { try { const c = await deflateRaw(raw); if (c.length < raw.length) { comp = c; method = 8; } } catch (e) {} }
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, method, true);
    lh.setUint16(12, 0x21, true); lh.setUint32(14, crc, true); lh.setUint32(18, comp.length, true); lh.setUint32(22, raw.length, true); lh.setUint16(26, nameB.length, true);
    parts.push(new Uint8Array(lh.buffer), nameB, comp);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, method, true);
    ch.setUint16(14, 0x21, true); ch.setUint32(16, crc, true); ch.setUint32(20, comp.length, true); ch.setUint32(24, raw.length, true); ch.setUint16(28, nameB.length, true); ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), nameB);
    offset += 30 + nameB.length + comp.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

/* ---------- 下載（透過平台的 downloads 能力）---------- */
// 嵌在別的網站裡（例如 claude.ai）時，iPhone／iPad 會在關閉後清掉資料；獨立網址則會保留
const EMBEDDED = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function saveFileStandalone(filename, data) {
  const type = filename.endsWith('.png') ? 'image/png' : 'application/zip';
  const file = new File([data], filename, { type });
  const viaLink = () => { const u = URL.createObjectURL(file), a = h('a', { href: u, download: filename }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); };
  if (IS_IOS && navigator.canShare && navigator.canShare({ files: [file] })) {
    openModal(h('div', {}, h('h3', {}, '檔案準備好了'), h('p', { class: 'sub' }, filename + '：按下面的按鈕，再選「儲存到檔案」。'),
      h('div', { class: 'mrow' }, h('button', { class: 'btn', type: 'button', onclick: () => closeModal() }, '取消'),
        h('button', { class: 'btn primary', type: 'button', onclick: async () => {
          try { await navigator.share({ files: [file] }); closeModal(); } catch (e) { if (e.name !== 'AbortError') { viaLink(); closeModal(); } }
        } }, '儲存檔案'))));
  } else { viaLink(); toast('已下載：' + filename, 'ok'); }
  return true;
}
let dlCap = null;
try { if (window.claude && window.claude.use) window.claude.use('downloads').then(d => { dlCap = d; }).catch(() => {}); } catch (e) {}
async function saveFile(filename, data) {
  if (!dlCap && !EMBEDDED) return saveFileStandalone(filename, data);
  if (!dlCap) { toast('這個環境無法下載檔案', 'warn'); return false; }
  try { await dlCap.save({ filename, data }); toast('已儲存：' + filename, 'ok'); return true; }
  catch (e) {
    if (e && e.code === 'declined') return false;
    toast('下載失敗：' + ((e && e.message) || e), 'err', 4200); return false;
  }
}

/* ---------- 通知（右上角）---------- */
function toast(msg, kind = '', ms = 2600) {
  const root = $('#toasts');
  const el = h('div', { class: 'toast ' + kind }, msg);
  root.appendChild(el);
  while (root.children.length > 4) root.firstChild.remove();
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 280); }, ms);
}

/* ---------- 儲存（IndexedDB，失敗時退回記憶體）---------- */
const DB = (() => {
  const STORES = ['meta', 'roms', 'sram', 'states'];
  const mem = { meta: new Map(), roms: new Map(), sram: new Map(), states: new Map() };
  let db = null, persistent = false;
  const run = (store, mode, f) => new Promise((res, rej) => {
    const t = db.transaction(store, mode); const r = f(t.objectStore(store));
    t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
  return {
    get persistent() { return persistent; },
    async open() {
      try {
        if (!window.indexedDB) throw new Error('no idb');
        db = await new Promise((res, rej) => {
          const r = indexedDB.open('gba-shell', 1);
          r.onupgradeneeded = () => STORES.forEach(s => r.result.createObjectStore(s));
          r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('blocked'));
        });
        persistent = true;
        try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) {}
      } catch (e) { db = null; persistent = false; }
      return persistent;
    },
    get: (s, k) => db ? run(s, 'readonly', o => o.get(k)) : Promise.resolve(mem[s].get(k)),
    put: (s, k, v) => db ? run(s, 'readwrite', o => o.put(v, k)) : (mem[s].set(k, v), Promise.resolve()),
    del: (s, k) => db ? run(s, 'readwrite', o => o.delete(k)) : (mem[s].delete(k), Promise.resolve()),
    all: s => db ? run(s, 'readonly', o => o.getAll()) : Promise.resolve([...mem[s].values()]),
    keys: s => db ? run(s, 'readonly', o => o.getAllKeys()) : Promise.resolve([...mem[s].keys()])
  };
})();

/* ---------- 設定與外觀 ---------- */
const DEFAULTS = { layout: 'classic', shell: 'indigo', shellCustom: '#6a5acd', bg: 'night', scale: 'fill', ffMode: 'toggle', ctlSize: 100, ctlOpacity: 100, haptic: true, dpadMode: '4', startMode: 'ask' };
const S = Object.assign({}, DEFAULTS, lsGet('gba.settings', {}));
const saveSettings = () => lsSet('gba.settings', S);

const SHELLS = [
  { id: 'indigo', name: '靛藍', c: ['#7d6ef5', '#5442c9', '#3d2f9f'], glyph: '#40329d' },
  { id: 'violet', name: '葡萄紫', c: ['#b496e6', '#8a62c9', '#5f3d9a'], glyph: '#4d2f86' },
  { id: 'grey', name: '經典灰', c: ['#d4d4dc', '#acacb8', '#82828f'], glyph: '#464654' },
  { id: 'red', name: '火焰紅', c: ['#ff7a7a', '#df3f3f', '#a82626'], glyph: '#8d1f1f' },
  { id: 'mint', name: '薄荷綠', c: ['#8cecc9', '#43c79b', '#2b9573'], glyph: '#1e6b52' },
  { id: 'yellow', name: '蒲公英', c: ['#ffe680', '#f5be12', '#c78f00'], glyph: '#7d5700' },
  { id: 'pink', name: '蜜桃粉', c: ['#ffc2dc', '#ff86b9', '#dc5592'], glyph: '#b02f6c' },
  { id: 'blue', name: '海洋藍', c: ['#74c0ff', '#378ce8', '#2262b8'], glyph: '#1b4f99' },
  { id: 'black', name: '午夜黑', c: ['#5b5a72', '#38374f', '#222136'], glyph: '#2d2755' },
  { id: 'matte', name: '霧面黑', c: ['#3b3b42', '#28282e', '#17171b'], glyph: '#2a2a30' },
  { id: 'metalblue', name: '金屬藍', c: ['#7fb0ff', '#3468d0', '#1c3c88'], glyph: '#1d3f8f' },
  { id: 'silver', name: '銀灰', c: ['#eef0f4', '#bfc4cd', '#8d939e'], glyph: '#4a505c' }
];
const DARK_VARS = { '--bg': '#14121f', '--bg2': '#1c1930', '--card': '#221f38', '--line': '#35305a', '--ink': '#ece9ff', '--mute': '#a39fc9', '--mute2': '#7f7aa6', '--toast': 'rgba(30,26,52,.96)' };
const LIGHT_VARS = { '--bg': '#ecebf6', '--bg2': '#ffffff', '--card': '#ffffff', '--line': '#d3cfe8', '--ink': '#1d1a33', '--mute': '#5f5a80', '--mute2': '#7a759b', '--toast': 'rgba(255,255,255,.97)' };
const BGS = [
  { id: 'night', name: '夜空', page: 'radial-gradient(1200px 600px at 20% -10%,#2a2058 0,transparent 60%),radial-gradient(900px 500px at 100% 0,#3a1f4f 0,transparent 55%),#14121f', vars: DARK_VARS, sw: 'linear-gradient(135deg,#2a2058,#14121f)' },
  { id: 'black', name: '純黑', page: '#07060c', vars: Object.assign({}, DARK_VARS, { '--bg': '#07060c' }), sw: '#07060c' },
  { id: 'ocean', name: '深海', page: 'linear-gradient(160deg,#06202e,#0b3c55 60%,#0f5a73)', vars: DARK_VARS, sw: 'linear-gradient(135deg,#06202e,#0f5a73)' },
  { id: 'forest', name: '森林', page: 'linear-gradient(160deg,#0a1d16,#133a2b 60%,#1d5a41)', vars: DARK_VARS, sw: 'linear-gradient(135deg,#0a1d16,#1d5a41)' },
  { id: 'sunset', name: '夕陽', page: 'linear-gradient(160deg,#241033,#5a2145 55%,#9a4a3a)', vars: DARK_VARS, sw: 'linear-gradient(135deg,#241033,#9a4a3a)' },
  { id: 'grid', name: '像素格', page: 'linear-gradient(rgba(139,123,255,.07) 1px,transparent 1px) 0 0/24px 24px,linear-gradient(90deg,rgba(139,123,255,.07) 1px,transparent 1px) 0 0/24px 24px,#12101d', vars: DARK_VARS, sw: 'linear-gradient(rgba(139,123,255,.35) 1px,transparent 1px) 0 0/8px 8px,linear-gradient(90deg,rgba(139,123,255,.35) 1px,transparent 1px) 0 0/8px 8px,#12101d' },
  { id: 'light', name: '霧白', page: 'linear-gradient(160deg,#f4f2fc,#e3e0f3)', vars: LIGHT_VARS, sw: 'linear-gradient(135deg,#f4f2fc,#cfcae8)' }
];
let bgImageUrl = null;

function shade(hex, dl) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex); if (!m) return hex;
  const n = parseInt(m[1], 16); let r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let hh = 0, ss = 0, ll = (mx + mn) / 2;
  if (mx !== mn) { const d = mx - mn; ss = ll > .5 ? d / (2 - mx - mn) : d / (mx + mn); hh = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; hh *= 60; }
  return `hsl(${Math.round(hh)} ${Math.round(ss * 100)}% ${Math.round(Math.min(92, Math.max(10, ll * 100 + dl)))}%)`;
}
function applyTheme() {
  const root = document.documentElement, st = root.style;
  let c, glyph;
  const imgShell = S.shell === 'image' && shellImageUrl;
  document.body.classList.toggle('shellimg', !!imgShell);
  st.setProperty('--shellimg', imgShell ? `url("${shellImageUrl}")` : 'none');
  if (S.shell === 'custom' || imgShell) { const base = imgShell ? (S.shellImgColor || '#6a5acd') : S.shellCustom; c = [shade(base, 12), shade(base, 0), shade(base, -14)]; glyph = shade(base, -26); }
  else { const sh = SHELLS.find(x => x.id === S.shell) || SHELLS[0]; c = sh.c; glyph = sh.glyph; }
  st.setProperty('--shell1', c[0]); st.setProperty('--shell2', c[1]); st.setProperty('--shell3', c[2]); st.setProperty('--glyph', glyph);
  let bg = BGS.find(x => x.id === S.bg);
  if (S.bg === 'image' && bgImageUrl) bg = { page: `linear-gradient(rgba(12,10,24,.55),rgba(12,10,24,.7)),url("${bgImageUrl}") center/cover`, vars: DARK_VARS };
  if (!bg || S.bg === 'image') { if (!(S.bg === 'image' && bgImageUrl)) bg = BGS[0]; }
  for (const k in bg.vars) st.setProperty(k, bg.vars[k]);
  document.body.style.background = bg.page;
  document.body.style.backgroundAttachment = 'fixed';
  document.body.classList.toggle('flip', S.layout === 'flip');
  document.body.classList.toggle('metal', ['metalblue', 'silver'].includes(S.shell));
  placeShoulders();
  fitControls();
  st.setProperty('--co', String(S.ctlOpacity / 100));
  const tc = document.querySelector('meta[name=theme-color]'); if (tc) tc.setAttribute('content', bg.vars['--bg']);
}
let shellImageUrl = null;
// 觸控鍵大小：依設定放大，但不超過實際寬度（十字鍵 138 + AB 150）
function fitControls() {
  const box = document.querySelector('.controls'); let k = S.ctlSize / 100;
  if (box && box.clientWidth) { const cs = getComputedStyle(box); k = Math.min(k, (box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 8) / 288); }
  document.documentElement.style.setProperty('--cs', String(Math.max(0.6, k)));
}
window.addEventListener('resize', fitControls);
// 翻蓋版型：把 L/R 移到上蓋與下半部之間的轉軸上；其他情況放回原位
function placeShoulders() {
  const sh = document.querySelector('.shoulders'), face = document.querySelector('.face'), bezel = document.querySelector('.bezel');
  if (!sh || !face || !bezel) return;
  const flip = document.body.classList.contains('flip') && !document.body.classList.contains('immersive');
  if (flip && sh.parentNode !== face) bezel.after(sh);
  else if (!flip && sh.parentNode === face) face.before(sh);
}
new MutationObserver(() => { placeShoulders(); fitControls(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
async function loadBgImage() {
  try { const blob = await DB.get('roms', '__bg'); if (blob) { if (bgImageUrl) URL.revokeObjectURL(bgImageUrl); bgImageUrl = URL.createObjectURL(new Blob([blob], { type: 'image/jpeg' })); } } catch (e) {}
  try { const blob = await DB.get('roms', '__shell'); if (blob) { if (shellImageUrl) URL.revokeObjectURL(shellImageUrl); shellImageUrl = URL.createObjectURL(new Blob([blob], { type: 'image/jpeg' })); } } catch (e) {}
}

/* ---------- 狀態 ---------- */
const SAMPLE_ID = 'sample';
let carts = [];            // 卡帶中繼資料（不含 ROM）
let cur = null;            // 目前正在玩的遊戲
let busy = false;
let muted = lsGet('gba.muted', false);
const SPEEDS = [1, 2];
const pauseReasons = new Set();

/* ---------- ZIP（只靠瀏覽器內建的 DecompressionStream）---------- */
/* zip 檔名編碼：標準是 UTF-8，但很多繁中軟體壓出來的是 Big5，所以依序嘗試 */
function decodeZipName(bytes, utf8Flag) {
  const tryDec = (enc, fatal) => { try { return new TextDecoder(enc, { fatal }).decode(bytes); } catch (e) { return null; } };
  if (utf8Flag) return tryDec('utf-8', false);
  return tryDec('utf-8', true) || tryDec('big5', true) || tryDec('gbk', true) || tryDec('shift_jis', true) || tryDec('utf-8', false);
}

async function readZip(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let e = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('不是有效的 zip 檔');
  const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
  const out = [];
  for (let i = 0; i < n; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
    const flags = dv.getUint16(p + 8, true);
    const name = decodeZipName(u8.subarray(p + 46, p + 46 + nl), !!(flags & 0x800));
    out.push({
      name,
      async data() {
        const l = dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
        const raw = u8.subarray(lho + 30 + l, lho + 30 + l + csize);
        if (method === 0) return raw.slice();
        if (method === 8) {
          const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
          return new Uint8Array(await new Response(stream).arrayBuffer());
        }
        throw new Error('不支援的 zip 壓縮方式');
      }
    });
    p += 46 + nl + el + cl;
  }
  return out;
}

async function hashId(u8) {
  try {
    const d = await crypto.subtle.digest('SHA-1', u8);
    return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
  } catch (e) {
    let x = 2166136261 >>> 0;
    for (let i = 0; i < u8.length; i++) { x ^= u8[i]; x = Math.imul(x, 16777619) >>> 0; }
    return 'f' + x.toString(16) + '-' + u8.length.toString(16);
  }
}
const baseName = n => n.split(/[\\/]/).pop().replace(/\.[^.]+$/, '').trim() || '未命名';
const extOf = n => (n.split('.').pop() || '').toLowerCase();

/* ---------- 卡帶櫃 ---------- */
async function addRom(name, ext, data) {
  if (!data || data.length < 1024) throw new Error('檔案太小，看起來不是遊戲');
  if (data.length > 64 * 1024 * 1024) throw new Error('檔案超過 64 MB');
  const id = await hashId(data);
  const exist = carts.find(c => c.id === id);
  if (exist) return { dup: true, meta: exist };
  const meta = { id, name, ext, size: data.length, added: Date.now(), played: 0, cover: null };
  await DB.put('roms', id, data);
  await DB.put('meta', id, meta);
  carts.push(meta);
  const hasSave = !!(await DB.get('sram', id)) || (await Promise.all([1, 2, 3, 4, 'auto'].map(n => DB.get('states', id + ':' + n)))).some(Boolean);
  return { dup: false, meta, hasSave };
}

async function addFiles(list) {
  const files = [...list]; if (!files.length) return;
  const savs = files.filter(f => ['sav', 'srm', 'sa1', 'fla'].includes(extOf(f.name)));
  const patches = files.filter(f => ['ips', 'ups', 'bps'].includes(extOf(f.name)));
  let added = 0, dup = 0, resumed = 0, firstName = '';
  const note = r => {
    if (r.dup) { dup++; return; }
    added++; if (!firstName) firstName = r.meta.name; if (r.hasSave) resumed++;
  };
  for (const f of files) {
    const ext = extOf(f.name);
    if (savs.includes(f) || patches.includes(f)) continue;
    try {
      if (ext === 'zip') {
        const all = await readZip(await f.arrayBuffer());
        if (all.some(e => e.name === 'manifest.json') && all.some(e => /^(sram|states)\//.test(e.name))) { await restoreBackup(all); continue; }
        const ents = all.filter(e => /\.(gba|gbc|gb)$/i.test(e.name));
        if (!ents.length) { toast(`「${f.name}」裡沒有 .gba / .gb / .gbc 檔`, 'warn'); continue; }
        for (const e of ents) note(await addRom(baseName(e.name), extOf(e.name), await e.data()));
      } else if (['gba', 'gb', 'gbc'].includes(ext)) {
        note(await addRom(baseName(f.name), ext, new Uint8Array(await f.arrayBuffer())));
      } else toast(`不支援的檔案：${f.name}`, 'warn');
    } catch (err) { toast(`「${f.name}」加入失敗：${err.message || err}`, 'err', 4200); }
  }
  render();
  for (const f of patches) { try { await importPatch(f); } catch (e) { toast('套用失敗：' + (e.message || e), 'err', 4200); } }
  for (const f of savs) { try { await importSav(f); } catch (e) { toast('匯入存檔失敗：' + (e.message || e), 'err', 4200); } }
  if (added) toast(added === 1 ? `已加入卡帶「${firstName}」${resumed ? '，找到先前的存檔' : ''}` : `已加入 ${added} 張卡帶${resumed ? `（其中 ${resumed} 張找到舊存檔）` : ''}`, 'ok');
  if (dup) toast(dup === 1 ? '這張卡帶已經在櫃子裡了' : `${dup} 張卡帶已在櫃子裡，已略過`, 'warn');
  if (added && !DB.persistent) toast('此環境無法永久儲存，重新整理後卡帶會消失', 'warn', 5000);
}

function hue(id) { let x = 0; for (let i = 0; i < id.length; i++) x = (x * 31 + id.charCodeAt(i)) % 360; return x; }
const ICON_EDIT = '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';
const ICON_DEL = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';

function render() {
  const q = $('#search').value.trim().toLowerCase();
  const list = carts.filter(c => !q || c.name.toLowerCase().includes(q))
    .sort((a, b) => (b.id === SAMPLE_ID) - (a.id === SAMPLE_ID) || (b.played - a.played) || (b.added - a.added));
  const grid = $('#grid'); grid.replaceChildren();
  if (!list.length) { grid.append(h('div', { class: 'empty' }, q ? '找不到符合的卡帶' : '還沒有卡帶，上傳你自己的 ROM 吧')); return; }
  for (const c of list) {
    const hu = hue(c.id);
    const label = h('div', { class: 'label', style: c.cover ? `background-image:url(${c.cover})` : `background-image:linear-gradient(135deg,hsl(${hu} 60% 38%),hsl(${(hu + 60) % 360} 65% 24%))` },
      c.cover ? null : h('div', { class: 'glyph' }, [...c.name][0] || '?'),
      h('span', { class: 'badge' }, c.ext.toUpperCase()),
      c.id === SAMPLE_ID ? h('span', { class: 'badge sample' }, '內建範例') : null,
      c.auto ? h('span', { class: 'badge resume' }, '可繼續') : null);
    const acts = h('div', { class: 'acts' },
      h('button', { type: 'button', 'aria-label': '改名', title: '改名', html: ICON_EDIT, onclick: e => { e.stopPropagation(); renameCart(c); } }),
      c.id === SAMPLE_ID ? null : h('button', { type: 'button', 'aria-label': '移除', title: '移除（保留存檔）', html: ICON_DEL, onclick: e => { e.stopPropagation(); removeCart(c); } }));
    const card = h('div', { class: 'cart' + (cur && cur.id === c.id ? ' active' : ''), role: 'button', tabindex: '0', 'aria-label': '玩 ' + c.name,
      onclick: () => play(c.id), onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); play(c.id); } } },
      label, acts,
      h('div', { class: 'name' }, c.name),
      h('div', { class: 'meta' }, c.played ? '上次：' + fmtTime(c.played) : (c.id === SAMPLE_ID ? '點我先試玩' : '尚未遊玩')));
    grid.append(card);
  }
}

/* ---------- 彈窗 ---------- */
let closeModalFn = null;
function openModal(node, { onClose } = {}) {
  closeModal();
  const root = $('#modalRoot');
  root.replaceChildren(h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' }, node));
  root.hidden = false;
  releaseAll();
  pauseReasons.add('modal'); applyPause();
  const onBackdrop = e => { if (e.target === root) closeModal(); };
  root.addEventListener('pointerdown', onBackdrop);
  closeModalFn = () => {
    root.removeEventListener('pointerdown', onBackdrop);
    root.hidden = true; root.replaceChildren(); closeModalFn = null;
    pauseReasons.delete('modal'); applyPause();
    if (onClose) onClose();
  };
  return closeModalFn;
}
function closeModal() { if (closeModalFn) closeModalFn(); }

function renameCart(c) {
  const input = h('input', { type: 'text', maxlength: '40', value: c.name, 'aria-label': '卡帶名稱' });
  const done = async () => {
    const v = input.value.trim();
    closeModal();
    if (!v || v === c.name) return;
    c.name = v; await DB.put('meta', c.id, c); render(); toast('已改名為「' + v + '」', 'ok');
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); done(); } });
  openModal(h('div', {}, h('h3', {}, '卡帶改名'), h('p', { class: 'sub' }, '只會改名稱，不影響存檔。'), input,
    h('div', { class: 'mrow' }, h('button', { class: 'btn', type: 'button', onclick: closeModal }, '取消'), h('button', { class: 'btn primary', type: 'button', onclick: done }, '儲存'))));
  setTimeout(() => { input.focus(); input.select(); }, 60);
}

function removeCart(c) {
  const go = async () => {
    closeModal();
    if (cur && cur.id === c.id) await stop();
    await DB.del('roms', c.id); await DB.del('meta', c.id);
    carts = carts.filter(x => x.id !== c.id); render();
    toast('已移除「' + c.name + '」，存檔仍保留', 'ok', 3600);
  };
  openModal(h('div', {}, h('h3', {}, '移除這張卡帶？'),
    h('p', { class: 'sub' }, '「' + c.name + '」會從卡帶櫃移除，但遊戲內存檔與 4 格即時存檔都會保留。之後重新上傳同一個遊戲檔，就能接著玩。'),
    h('div', { class: 'mrow' }, h('button', { class: 'btn', type: 'button', onclick: closeModal }, '取消'), h('button', { class: 'btn danger', type: 'button', onclick: go }, '移除卡帶'))));
}

/* ---------- 縮圖 ---------- */
async function toThumb(png) {
  try {
    const bmp = await createImageBitmap(new Blob([png], { type: 'image/png' }));
    const cv = document.createElement('canvas'); cv.width = 240; cv.height = 160;
    const g = cv.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, 240, 160);
    const s = Math.min(240 / bmp.width, 160 / bmp.height), w = bmp.width * s, hh = bmp.height * s;
    g.imageSmoothingEnabled = false; g.drawImage(bmp, (240 - w) / 2, (160 - hh) / 2, w, hh);
    return cv.toDataURL('image/jpeg', 0.82);
  } catch (e) { return null; }
}

/* ---------- 遊戲流程 ---------- */
function setLoading(on, text) { $('#loading').hidden = !on; if (text) $('#loading').textContent = text; }

async function askResume(meta, rec) {
  return new Promise(resolve => {
    let done = false;
    const pick = v => { if (done) return; done = true; closeModal(); resolve(v); };
    openModal(h('div', {}, h('h3', {}, '接續上次進度？'),
      h('p', { class: 'sub' }, '「' + meta.name + '」上次離開時自動記下了進度（' + fmtTime(rec.time) + '）。'),
      h('div', { class: 'th resume-th', style: rec.thumb ? `background-image:url(${rec.thumb})` : '' }, rec.thumb ? '' : '（無縮圖）'),
      h('div', { class: 'mrow col' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => pick(true) }, '繼續上次進度'),
        h('button', { class: 'btn', type: 'button', onclick: () => pick(false) }, '從遊戲存檔開始（回到遊戲內最後一次存檔）'))),
      { onClose: () => pick(null) });
  });
}

function hasWebGL() { try { const c = document.createElement('canvas'), g = c.getContext('webgl2') || c.getContext('webgl'); if (!g) return false; const x = g.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); return true; } catch (e) { return false; } }
async function play(id, opts = {}) {
  if (busy) return; busy = true;
  const meta = carts.find(c => c.id === id);
  try {
    if (!meta) throw new Error('找不到卡帶');
    const autoRec = await DB.get('states', id + ':auto');
    let resume = false;
    if (autoRec) {
      if (typeof opts.resume === 'boolean') resume = opts.resume;
      else if (S.startMode === 'continue') resume = true;
      else if (S.startMode === 'save') resume = false;
      else { resume = await askResume(meta, autoRec); if (resume === null) { busy = false; return; } }
    }
    if (!hasWebGL()) throw new Error('這個瀏覽器沒有開啟 3D 繪圖（WebGL）。請更新瀏覽器，或到瀏覽器設定開啟「圖形／硬體加速」再試');
    await stop();
    setLoading(true, '載入中…');
    let rom;
    if (id === SAMPLE_ID) rom = new Uint8Array(await (await fetch('brickbounce-rom.txt')).arrayBuffer());
    else { const r = await DB.get('roms', id); if (!r) throw new Error('卡帶資料遺失，請重新上傳'); rom = new Uint8Array(r); }
    const sram = await DB.get('sram', id);
    const frame = h('iframe', { src: 'player.html', title: '遊戲畫面', allow: 'autoplay; fullscreen' });
    $('#screen').appendChild(frame);
    await new Promise((res, rej) => { frame.addEventListener('load', res, { once: true }); setTimeout(() => rej(new Error('核心載入逾時')), 20000); });
    const P = frame.contentWindow.Player;
    if (!P) throw new Error('核心初始化失敗');
    await P.start({ rom, ext: meta.ext, sram: sram ? new Uint8Array(sram) : null, volume: muted ? 0 : 1, comp: lsGet('gba.comp2', 1), scale: S.scale });
    cur = { id, meta, frame, P, lastSram: sram ? new Uint8Array(sram) : null, speedIdx: 0, timers: [], t0: Date.now(), cheats: [] };
    pauseReasons.clear(); if (closeModalFn) closeModal();
    cur.timers.push(setInterval(() => flushSram(cur), 3000));
    cur.timers.push(setInterval(audioWatchdog, 1500));
    { const me = cur; me.timers.push(setInterval(() => { if (cur === me && !me.paused) saveAuto(me); }, 30000)); }
    cur.timers.push(setInterval(perfCheck, 4000));
    cur.timers.push(setTimeout(() => captureCover(cur), 6000));
    meta.played = Date.now(); DB.put('meta', id, meta).catch(() => {});
    setLoading(false); setUI(); render();
    P.resumeAudio();
    toast('已插入卡帶：' + meta.name + (sram ? '（已載入遊戲存檔）' : ''), 'ok');
    if (document.hidden) { pauseReasons.add('hidden'); applyPause(); }
    // 遊戲跑起來之後再接續進度與套用作弊碼
    const c = cur;
    (async () => {
      for (let i = 0; i < 60 && cur === c; i++) { try { if (P.frameNum() > 8) break; } catch (e) {} await sleep(50); }
      if (cur !== c) return;
      if (resume && autoRec) {
        try { P.loadState(await unpackState(autoRec)); toast('已接續上次進度', 'ok'); } catch (e) { toast('接續進度失敗，已從遊戲存檔開始', 'warn'); }
      }
      try { c.cheats = ((await DB.get('states', id + ':cheats')) || {}).list || []; pushCheats(c); } catch (e) {}
    })();
  } catch (err) {
    console.error(err);
    const f = $('#screen iframe'); if (f) f.remove();
    cur = null; setLoading(false); setUI();
    toast('無法執行：' + (err.message || err), 'err', 5000);
  } finally { busy = false; }
}

/* ---------- 自動進度（離開時記下，下次可以接續）---------- */
async function saveAuto(c, raw) {
  if (!c || !c.P || Date.now() - c.t0 < 2500) return;
  try {
    const st = new Uint8Array(c.P.getState());
    const p = raw ? { data: st, z: null } : await packState(st);
    const t = Date.now();
    await DB.put('states', c.id + ':auto', { data: p.data, z: p.z, thumb: c.lastShot || c.meta.cover || null, time: t });
    if (c.meta.auto !== t) { c.meta.auto = t; await DB.put('meta', c.id, c.meta); }
  } catch (e) { console.warn('自動進度失敗', e); }
}

/* ---------- 作弊碼 ---------- */
const normCode = t => String(t).toUpperCase().split(/[\r\n+]+/).map(x => x.replace(/[^0-9A-F]/g, ' ').trim().replace(/\s+/g, ' ')).filter(Boolean).join('+');
function pushCheats(c) {
  if (!c || !c.P) return;
  try { c.P.setCheats((c.cheats || []).map(x => ({ on: !!x.on, code: normCode(x.code) }))); } catch (e) {}
}
async function openCheats() {
  if (!cur) return; const c = cur;
  const box = h('div', { class: 'cheat-list' });
  const save = async () => { await DB.put('states', c.id + ':cheats', { list: c.cheats }); pushCheats(c); };
  const draw = () => {
    box.replaceChildren();
    if (!c.cheats.length) box.append(h('div', { class: 'empty small' }, '還沒有作弊碼'));
    c.cheats.forEach((x, i) => {
      const cb = h('input', { type: 'checkbox', 'aria-label': x.name }); cb.checked = !!x.on;
      cb.addEventListener('change', () => { x.on = cb.checked; save(); });
      box.append(h('div', { class: 'cheat-row' }, h('label', {}, cb, h('span', {}, x.name)),
        h('button', { class: 'x', type: 'button', 'aria-label': '刪除', onclick: () => { c.cheats.splice(i, 1); save(); draw(); } }, '×')));
    });
  };
  draw();
  const nameIn = h('input', { type: 'text', placeholder: '名稱，例如：無限金錢', maxlength: '30' });
  const codeIn = h('textarea', { placeholder: '每行一組代碼，例如：\n82025840 0001', rows: '3', spellcheck: 'false' });
  const add = async () => {
    const code = normCode(codeIn.value), name = nameIn.value.trim() || '作弊碼 ' + (c.cheats.length + 1);
    if (!code) { toast('請輸入有效的十六進位代碼', 'warn'); return; }
    c.cheats.push({ name, code: codeIn.value.trim(), on: true }); nameIn.value = ''; codeIn.value = '';
    await save(); draw(); toast('已新增並啟用：' + name, 'ok');
  };
  openModal(h('div', {}, h('h3', {}, '作弊碼'),
    h('p', { class: 'sub' }, '支援 GameShark／Action Replay／CodeBreaker 十六進位碼（每行一組）。勾選即生效，只對目前這個遊戲有效，並且會記住。代碼若不適用這個遊戲版本，可能沒有效果或造成當機，建議先存檔再試。'),
    box, h('div', { class: 'cheat-add' }, nameIn, codeIn, h('button', { class: 'btn primary', type: 'button', onclick: add }, '新增')),
    h('div', { class: 'mrow' }, h('button', { class: 'btn', type: 'button', onclick: closeModal }, '關閉'))));
}

async function stop() {
  if (!cur) return;
  const c = cur;
  c.timers.forEach(t => { clearInterval(t); clearTimeout(t); });
  if (!c.paused) await captureCover(c);
  await flushSram(c, true);
  await saveAuto(c);
  saveComp(c);
  try { c.P.destroy(); } catch (e) {}
  c.frame.remove();
  cur = null; pauseReasons.clear(); releaseAll();
  setUI(); render();
}

async function flushSram(c, quiet) {
  if (!c || !c.P) return;
  try {
    const s = c.P.getSram(); if (!s) return;
    const a = new Uint8Array(s);
    const old = c.lastSram;
    let same = old && old.length === a.length;
    if (same) for (let i = 0; i < a.length; i++) if (a[i] !== old[i]) { same = false; break; }
    if (!same) { c.lastSram = a; await DB.put('sram', c.id, a); }
  } catch (e) { if (!quiet) console.warn('存檔失敗', e); }
}

async function captureCover(c) {
  if (!c || c.paused) return null;
  try {
    const png = await c.P.screenshot(); if (!png) return null;
    const url = await toThumb(png); if (!url) return null;
    c.lastShot = url; c.meta.cover = url;
    await DB.put('meta', c.id, c.meta);
    if (cur === c) render();
    return url;
  } catch (e) { return null; }
}

/* ---------- 速度校正 ---------- */
function saveComp(c) { try { const v = c.P.getComp(); if (v >= 1 && v <= 1.5) lsSet('gba.comp2', Math.round(v * 100) / 100); } catch (e) {} }
function perfCheck() {
  if (!cur || cur.paused || document.hidden) return;
  try {
    const p = cur.P.perf();
    if (p.limited && !cur.warnedSlow) { cur.warnedSlow = true; toast('這台裝置跑不到完整速度，可試著關閉其他分頁或省電模式', 'warn', 5200); }
    saveComp(cur);
  } catch (e) {}
}

/* ---------- 暫停 ---------- */
function applyPause() {
  if (!cur) return;
  const want = pauseReasons.size > 0;
  if (want !== !!cur.paused) {
    try { want ? cur.P.pause() : cur.P.resume(); cur.paused = want; } catch (e) {}
  }
  const user = pauseReasons.has('user');
  $('#pausedTag').hidden = !user;
  $('#pauseLabel').textContent = user ? '繼續' : '暫停';
  $('#icPause').innerHTML = user ? '<path d="M7 4l13 8-13 8z"/>' : '<path d="M8 5v14M16 5v14"/>';
}
function togglePause() { if (!cur) return; pauseReasons.has('user') ? pauseReasons.delete('user') : pauseReasons.add('user'); applyPause(); }

/* ---------- 加速（1× / 2×；可選「點一下切換」或「按住才加速」）---------- */
function setSpeedIdx(i, quiet) {
  if (!cur) return;
  cur.speedIdx = i;
  const n = SPEEDS[i];
  try { cur.P.setSpeed(n); } catch (e) {}
  updateSpeedUI();
  if (!quiet) toast(n === 1 ? '速度：1×（正常）' : '加速 2×', n > 1 ? 'warn' : '', 1400);
}
function updateSpeedUI() {
  const fast = cur && cur.speedIdx === 1;
  $('#speedLabel').textContent = fast ? '2×' : (S.ffMode === 'hold' ? '按住' : '1×');
  $('#fnSpeed').classList.toggle('hot', !!fast);
}
const cycleSpeed = () => { if (cur) setSpeedIdx((cur.speedIdx + 1) % SPEEDS.length); };

/* ---------- 即時存檔 4 格 ---------- */
async function openSlots(mode) {
  if (!cur) return;
  const c = cur;
  let pending = null;
  if (mode === 'save') {
    try {
      const state = new Uint8Array(c.P.getState());
      let thumb = c.lastShot || null;
      if (!c.paused) { const png = await c.P.screenshot(); if (png) { thumb = await toThumb(png); c.lastShot = thumb; } }
      pending = { state, thumb };
    } catch (e) { toast('目前無法建立存檔：' + (e.message || e), 'err'); return; }
  }
  const recs = await Promise.all([1, 2, 3, 4].map(n => DB.get('states', c.id + ':' + n)));
  const grid = h('div', { class: 'slots' });
  recs.forEach((rec, i) => {
    const n = i + 1;
    const th = h('div', { class: 'th', style: rec && rec.thumb ? `background-image:url(${rec.thumb})` : '' }, rec ? (rec.thumb ? '' : '（無縮圖）') : '空格');
    const b = h('button', { class: 'slot', type: 'button', disabled: mode === 'load' && !rec,
      onclick: async () => {
        try {
          if (mode === 'save') {
            const pk = await packState(pending.state);
            await DB.put('states', c.id + ':' + n, { data: pk.data, z: pk.z, thumb: pending.thumb, time: Date.now() });
            closeModal(); toast(`已存入第 ${n} 格`, 'ok');
          } else {
            c.P.loadState(await unpackState(rec)); closeModal(); toast(`已讀取第 ${n} 格`, 'ok');
          }
        } catch (e) { toast((mode === 'save' ? '存檔' : '讀檔') + '失敗：' + (e.message || e), 'err', 4000); }
      } }, th, h('b', {}, '第 ' + n + ' 格'), h('small', {}, rec ? fmtTime(rec.time) : (mode === 'save' ? '點選存入' : '沒有存檔')));
    grid.append(b);
  });
  openModal(h('div', {}, h('h3', {}, mode === 'save' ? '存檔：選一格' : '讀檔：選一格'),
    h('p', { class: 'sub' }, mode === 'save' ? '會存下按下「存檔」那一刻的畫面，已有存檔的格子會被覆蓋。' : '讀取後會回到那個時間點。'),
    grid, h('div', { class: 'mrow' }, h('button', { class: 'btn', type: 'button', onclick: closeModal }, '取消'))));
}

/* ---------- 聲音 ---------- */
function setMuted(m) {
  muted = m; lsSet('gba.muted', m);
  $('#muteLabel').textContent = m ? '靜音' : '聲音';
  $('#icVol').innerHTML = m ? '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M17 9l5 6M22 9l-5 6"/>' : '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 010 6M18.5 6.5a8 8 0 010 11"/>';
  if (cur) try { cur.P.setVolume(m ? 0 : 1); } catch (e) {}
}
function resumeAudio() { if (cur && !muted) try { cur.P.resumeAudio(); } catch (e) {} }
function audioWatchdog() {
  if (!cur || cur.paused || muted || document.hidden) return;
  try { const s = cur.P.audioState(); if (/suspended|interrupted/.test(s)) cur.P.resumeAudio(); } catch (e) {}
}

/* ---------- 全螢幕 / 沉浸模式 ---------- */
let fsNative = false;
const immersive = () => document.body.classList.contains('immersive');
function updateFullUI() { $('#fullLabel').textContent = immersive() ? '還原' : '全螢幕'; $('#fnFull').classList.toggle('hot', immersive()); }
async function toggleFull() {
  if (immersive()) { leaveFull(); return; }
  let native = false;
  try {
    const el = document.documentElement, rq = el.requestFullscreen || el.webkitRequestFullscreen;
    if (rq && (document.fullscreenEnabled || document.webkitFullscreenEnabled)) { await rq.call(el, { navigationUI: 'hide' }); native = true; }
  } catch (e) { native = false; }
  fsNative = native;
  document.body.classList.add('immersive'); updateFullUI(); window.scrollTo(0, 0);
  toast(native ? '已進入全螢幕' : '無法使用原生全螢幕，已切換為沉浸模式', native ? 'ok' : 'warn', 2200);
}
function leaveFull() {
  document.body.classList.remove('immersive');
  if (fsNative && (document.fullscreenElement || document.webkitFullscreenElement)) { try { (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch (e) {} }
  fsNative = false; updateFullUI();
}
const onFsChange = () => { if (fsNative && !(document.fullscreenElement || document.webkitFullscreenElement)) { fsNative = false; document.body.classList.remove('immersive'); updateFullUI(); } };
document.addEventListener('fullscreenchange', onFsChange);
document.addEventListener('webkitfullscreenchange', onFsChange);

/* ---------- 介面狀態 ---------- */
function setUI() {
  const on = !!cur;
  ['fnSave', 'fnLoad', 'fnSpeed', 'fnPause', 'fnEject'].forEach(id => { $('#' + id).disabled = !on; });
  $('#idle').hidden = on; $('#led').classList.toggle('on', on);
  if (!on) { $('#speedLabel').textContent = S.ffMode === 'hold' ? '按住' : '1×'; $('#fnSpeed').classList.remove('hot'); $('#pausedTag').hidden = true; $('#pauseLabel').textContent = '暫停'; $('#icPause').innerHTML = '<path d="M8 5v14M16 5v14"/>'; }
}

/* ---------- 輸入：鍵盤 / 觸控 / 手把 ---------- */
const IDX = { B: 0, SELECT: 2, START: 3, UP: 4, DOWN: 5, LEFT: 6, RIGHT: 7, A: 8, L: 10, R: 11 };
const KEYMAP = { ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT', KeyX: 'A', KeyZ: 'B', KeyA: 'L', KeyS: 'R', Enter: 'START', ShiftLeft: 'SELECT', ShiftRight: 'SELECT', Backspace: 'SELECT' };
const kbd = new Set(), touch = new Set(); let pad = new Set();
const sent = {};
function sync() {
  const want = new Set([...kbd, ...touch, ...pad]);
  for (const n in IDX) {
    const v = want.has(n);
    if (v !== !!sent[n]) { sent[n] = v; if (cur) try { cur.P.press(IDX[n], v); } catch (e) {} }
  }
  const d = $('#dpad');
  d.classList.toggle('d-up', want.has('UP')); d.classList.toggle('d-down', want.has('DOWN'));
  d.classList.toggle('d-left', want.has('LEFT')); d.classList.toggle('d-right', want.has('RIGHT'));
  document.querySelectorAll('[data-btn]').forEach(el => el.classList.toggle('on', want.has(el.dataset.btn)));
}
function releaseAll() { kbd.clear(); touch.clear(); pad = new Set(); sync(); }
const haptic = () => { if (!S.haptic) return; try { navigator.vibrate && navigator.vibrate(8); } catch (e) {} };

function bindButton(el, name) {
  el.addEventListener('pointerdown', e => { e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch (x) {} touch.add(name); haptic(); sync(); resumeAudio(); });
  const up = () => { if (touch.delete(name)) sync(); };
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(t => el.addEventListener(t, up));
}
document.querySelectorAll('[data-btn]').forEach(el => bindButton(el, el.dataset.btn));

// 四方向：只取較明顯的一軸，並帶一點黏性，避免在交界處跳來跳去；八方向：接近 45 度才算斜的
function dpadDirs(dx, dy, prev) {
  if (Math.hypot(dx, dy) < 0.16) return [];
  const ax = Math.abs(dx), ay = Math.abs(dy), H = dx < 0 ? 'LEFT' : 'RIGHT', V = dy < 0 ? 'UP' : 'DOWN';
  const wasH = prev.length === 1 && (prev[0] === 'LEFT' || prev[0] === 'RIGHT'), wasV = prev.length === 1 && !wasH;
  if (S.dpadMode === '8' && Math.min(ax, ay) > Math.max(ax, ay) * (prev.length === 2 ? 0.5 : 0.6)) return [H, V];
  const stick = 1.2;
  if (wasH) return ay > ax * stick ? [V] : [H];
  if (wasV) return ax > ay * stick ? [H] : [V];
  return ax >= ay ? [H] : [V];
}
(function bindDpad() {
  const el = $('#dpad'), ALL = ['UP', 'DOWN', 'LEFT', 'RIGHT']; let pid = null, now = [], rect = null;
  const apply = d => {
    if (d.join() === now.join()) return;
    if (d.length) haptic();
    now = d; ALL.forEach(k => d.includes(k) ? touch.add(k) : touch.delete(k)); sync();
  };
  const upd = e => apply(dpadDirs((e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2), (e.clientY - (rect.top + rect.height / 2)) / (rect.height / 2), now));
  const end = e => { if (e.pointerId !== pid) return; pid = null; now = []; ALL.forEach(k => touch.delete(k)); sync(); };
  el.addEventListener('pointerdown', e => { e.preventDefault(); pid = e.pointerId; rect = el.getBoundingClientRect(); now = []; try { el.setPointerCapture(e.pointerId); } catch (x) {} upd(e); resumeAudio(); });
  el.addEventListener('pointermove', e => { if (e.pointerId === pid) upd(e); });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(t => el.addEventListener(t, end));
})();

// 防止玩的時候頁面跟著手指捲動：按鍵區一律鎖住；遊戲進行中整台主機都鎖住（卡帶櫃仍可捲動）
const noScroll = e => { if (e.cancelable && (cur || immersive() || e.target.closest('.controls,.shoulders'))) e.preventDefault(); };
document.querySelector('.shell').addEventListener('touchmove', noScroll, { passive: false });
document.querySelectorAll('.controls,.shoulders').forEach(el => el.addEventListener('touchstart', e => { if (e.cancelable) e.preventDefault(); }, { passive: false }));

const typing = e => { const t = e.target; return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable); };
window.addEventListener('keydown', e => {
  resumeAudio();
  if (e.key === 'Escape') { if (closeModalFn) { closeModal(); e.preventDefault(); } else if (immersive() && !fsNative) leaveFull(); return; }
  if (typing(e) || closeModalFn || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'KeyF') { if (!e.repeat) (S.ffMode === 'hold' ? setSpeedIdx(1, true) : cycleSpeed()); e.preventDefault(); return; }
  if (e.code === 'KeyP') { if (!e.repeat) togglePause(); e.preventDefault(); return; }
  const n = KEYMAP[e.code];
  if (n && cur) { e.preventDefault(); kbd.add(n); sync(); }
});
window.addEventListener('keyup', e => {
  if (e.code === 'KeyF' && S.ffMode === 'hold' && cur && cur.speedIdx === 1) setSpeedIdx(0, true);
  const n = KEYMAP[e.code]; if (n && kbd.delete(n)) sync();
});
window.addEventListener('blur', () => { kbd.clear(); touch.clear(); sync(); });

function pollPad() {
  if (cur) {
    const pads = (navigator.getGamepads && navigator.getGamepads()) || [];
    const s = new Set();
    for (const g of pads) {
      if (!g || !g.connected) continue;
      const b = i => g.buttons[i] && g.buttons[i].pressed;
      if (b(0) || b(2)) s.add('B'); if (b(1) || b(3)) s.add('A');
      if (b(4) || b(6)) s.add('L'); if (b(5) || b(7)) s.add('R');
      if (b(8)) s.add('SELECT'); if (b(9)) s.add('START');
      if (b(12)) s.add('UP'); if (b(13)) s.add('DOWN'); if (b(14)) s.add('LEFT'); if (b(15)) s.add('RIGHT');
      const ax = g.axes[0] || 0, ay = g.axes[1] || 0;
      if (ax < -0.5) s.add('LEFT'); if (ax > 0.5) s.add('RIGHT'); if (ay < -0.5) s.add('UP'); if (ay > 0.5) s.add('DOWN');
    }
    if (s.size !== pad.size || [...s].some(k => !pad.has(k))) { pad = s; sync(); }
  }
  requestAnimationFrame(pollPad);
}
window.addEventListener('gamepadconnected', e => toast('手把已連線：' + (e.gamepad.id || '').replace(/\(.*$/, '').slice(0, 36), 'ok'));
window.addEventListener('gamepaddisconnected', () => toast('手把已中斷', 'warn'));
requestAnimationFrame(pollPad);

/* ---------- 長按不跳出選取／複製選單 ---------- */
const guard = e => { if (!typing(e)) e.preventDefault(); };
['contextmenu', 'selectstart', 'dragstart'].forEach(t => document.addEventListener(t, guard));
['gesturestart', 'gesturechange'].forEach(t => document.addEventListener(t, e => e.preventDefault()));

/* ---------- 回到視窗時恢復（聲音與執行）---------- */
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (cur) { flushSram(cur, true); saveAuto(cur, true); pauseReasons.add('hidden'); applyPause(); } }
  else { pauseReasons.delete('hidden'); applyPause(); resumeAudio(); setTimeout(resumeAudio, 300); setTimeout(resumeAudio, 1200); }
});
window.addEventListener('focus', () => { resumeAudio(); setTimeout(resumeAudio, 400); });
window.addEventListener('pageshow', resumeAudio);
window.addEventListener('pointerdown', resumeAudio, { capture: true, passive: true });
window.addEventListener('pagehide', () => { if (cur) { flushSram(cur, true); saveAuto(cur, true); } });
window.addEventListener('beforeunload', () => { if (cur) flushSram(cur, true); });

/* ---------- 上傳 / 拖放 ---------- */
const fileInput = $('#file');
const openPicker = () => fileInput.click();
$('#btnAdd').addEventListener('click', openPicker);
$('#dropzone').addEventListener('click', openPicker);
$('#dropzone').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPicker(); } });
fileInput.addEventListener('change', () => { const f = [...fileInput.files]; fileInput.value = ''; addFiles(f); });
let dragDepth = 0;
const hasFiles = e => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
window.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('#dropveil').hidden = false; });
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', e => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#dropveil').hidden = true; });
window.addEventListener('drop', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth = 0; $('#dropveil').hidden = true; addFiles(e.dataTransfer.files); });


/* ---------- 確認 / 選卡帶小視窗 ---------- */
function confirmModal(title, text, okLabel, danger) {
  return new Promise(resolve => {
    let done = false;
    const fin = v => { if (done) return; done = true; closeModal(); resolve(v); };
    openModal(h('div', {}, h('h3', {}, title), h('p', { class: 'sub' }, text),
      h('div', { class: 'mrow' }, h('button', { class: 'btn', type: 'button', onclick: () => fin(false) }, '取消'),
        h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), type: 'button', onclick: () => fin(true) }, okLabel))),
      { onClose: () => fin(false) });
  });
}
function pickCart(title, sub, guessName) {
  return new Promise(resolve => {
    let done = false;
    const fin = v => { if (done) return; done = true; closeModal(); resolve(v); };
    const g = (guessName || '').toLowerCase();
    const list = carts.slice().sort((a, b) => (g && b.name.toLowerCase().includes(g)) - (g && a.name.toLowerCase().includes(g)));
    openModal(h('div', {}, h('h3', {}, title), h('p', { class: 'sub' }, sub),
      h('div', { class: 'pick-list' }, list.map(c => h('button', { class: 'morerow', type: 'button', onclick: () => fin(c) }, h('b', {}, c.name), h('small', {}, c.ext.toUpperCase())))),
      h('div', { class: 'mrow' }, h('button', { class: 'btn', type: 'button', onclick: () => fin(null) }, '取消'))),
      { onClose: () => fin(null) });
  });
}

/* ---------- 存檔備份 / 匯入 ---------- */
const stateKeySplit = k => { const i = k.lastIndexOf(':'); return [k.slice(0, i), k.slice(i + 1)]; };
const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; };

async function exportBackup() {
  try {
    const files = [], m = { format: 'gba-shell-backup', v: 1, created: Date.now(), carts: {}, states: {}, cheats: {}, settings: Object.assign({}, S) };
    for (const k of ['__bg', '__shell']) { const im = await DB.get('roms', k); if (im) files.push({ name: 'images/' + k + '.jpg', data: new Uint8Array(im) }); }
    carts.forEach(c => { m.carts[c.id] = { name: c.name, ext: c.ext }; });
    let nS = 0, nT = 0;
    for (const k of await DB.keys('sram')) { const d = await DB.get('sram', k); if (d) { files.push({ name: 'sram/' + k + '.sav', data: new Uint8Array(d) }); nS++; } }
    for (const k of await DB.keys('states')) {
      const rec = await DB.get('states', k); if (!rec) continue;
      const [id, slot] = stateKeySplit(k);
      if (slot === 'cheats') { m.cheats[id] = rec.list || []; continue; }
      if (!rec.data) continue;
      m.states[k] = { time: rec.time, z: rec.z || null, thumb: rec.thumb || null };
      files.push({ name: 'states/' + k.replace(':', '_') + '.bin', data: new Uint8Array(rec.data) }); nT++;
    }
    if (!nS && !nT && !files.length) { toast('目前沒有任何存檔可以備份', 'warn'); return; }
    files.unshift({ name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(m)) });
    const blob = await makeZip(files);
    await saveFile('gba-saves-' + stamp() + '.zip', blob);
  } catch (e) { toast('備份失敗：' + (e.message || e), 'err', 4200); }
}

async function restoreBackup(ents) {
  const mf = ents.find(e => e.name === 'manifest.json');
  const m = JSON.parse(new TextDecoder().decode(await mf.data()));
  if (m.format !== 'gba-shell-backup') throw new Error('不是這個模擬器的備份檔');
  const sramEnts = ents.filter(e => /^sram\/.+\.sav$/.test(e.name));
  const keys = Object.keys(m.states || {});
  const ok = await confirmModal('匯入存檔備份', `備份裡有 ${sramEnts.length} 份遊戲存檔、${keys.length} 個即時存檔／進度。會覆蓋同一款遊戲目前的存檔，確定匯入嗎？（備份不含 ROM，沒有對應卡帶的存檔會先收著，之後上傳同一個遊戲就能用。）`, '匯入備份', true);
  if (!ok) return;
  const ids = new Set(sramEnts.map(e => e.name.slice(5, -4)).concat(keys.map(k => stateKeySplit(k)[0])));
  if (cur && ids.has(cur.id)) await stop();
  for (const e of sramEnts) await DB.put('sram', e.name.slice(5, -4), await e.data());
  for (const k of keys) {
    const f = ents.find(e => e.name === 'states/' + k.replace(':', '_') + '.bin'); if (!f) continue;
    const info = m.states[k];
    await DB.put('states', k, { data: await f.data(), z: info.z || null, thumb: info.thumb || null, time: info.time || Date.now() });
    const [id, slot] = stateKeySplit(k), c = carts.find(x => x.id === id);
    if (c && slot === 'auto') { c.auto = info.time || Date.now(); await DB.put('meta', id, c); }
  }
  for (const k of ['__bg', '__shell']) { const im = ents.find(e => e.name === 'images/' + k + '.jpg'); if (im) await DB.put('roms', k, await im.data()); }
  if (m.settings) { for (const k in DEFAULTS) if (typeof m.settings[k] === typeof DEFAULTS[k]) S[k] = m.settings[k]; if (/^#[0-9a-f]{6}$/i.test(m.settings.shellImgColor || '')) S.shellImgColor = m.settings.shellImgColor; saveSettings(); await loadBgImage(); applyTheme(); updateSpeedUI(); }
  for (const id in (m.cheats || {})) await DB.put('states', id + ':cheats', { list: m.cheats[id] });
  render();
  toast(`已匯入 ${sramEnts.length} 份遊戲存檔、${keys.length} 個即時存檔`, 'ok', 3600);
}

async function importSav(file) {
  const data = new Uint8Array(await file.arrayBuffer());
  if (data.length < 256 || data.length > 1024 * 1024) { toast(`「${file.name}」大小不像遊戲存檔`, 'warn'); return; }
  const cart = await pickCart('這個存檔要匯入哪張卡帶？', `檔案：${file.name}（${data.length} bytes）`, baseName(file.name));
  if (!cart) return;
  const ok = await confirmModal('覆蓋遊戲存檔？', `會用這個檔案取代「${cart.name}」目前的遊戲內存檔，並清除它的「上次進度」（否則續玩會蓋掉剛匯入的存檔）。4 格即時存檔不受影響。`, '匯入存檔', true);
  if (!ok) return;
  if (cur && cur.id === cart.id) await stop();
  await DB.put('sram', cart.id, data);
  try { await DB.del('states', cart.id + ':auto'); } catch (e) {}
  if (cart.auto) { cart.auto = null; await DB.put('meta', cart.id, cart); }
  render(); toast(`已匯入存檔到「${cart.name}」`, 'ok', 3200);
}


/* ---------- 修補檔（.ips / .ups / .bps）---------- */
function applyIPS(rom, p) {
  if (String.fromCharCode(...p.slice(0, 5)) !== 'PATCH') throw new Error('不是有效的 IPS 檔');
  let out = new Uint8Array(rom), i = 5;
  const grow = n => { if (n > out.length) { const o = new Uint8Array(n); o.set(out); out = o; } };
  while (i + 3 <= p.length) {
    const off = (p[i] << 16) | (p[i + 1] << 8) | p[i + 2]; i += 3;
    if (off === 0x454f46) break; // EOF
    let len = (p[i] << 8) | p[i + 1]; i += 2;
    if (len) { grow(off + len); out.set(p.subarray(i, i + len), off); i += len; }
    else { const rl = (p[i] << 8) | p[i + 1], v = p[i + 2]; i += 3; grow(off + rl); out.fill(v, off, off + rl); }
  }
  return out;
}
function vlqReader(p, start) {
  let i = start;
  return { get pos() { return i; }, set pos(v) { i = v; }, byte: () => p[i++],
    num() { let n = 0, s = 1; for (;;) { const x = p[i++]; n += (x & 0x7f) * s; if (x & 0x80) return n; s *= 128; n += s; } } };
}
const u32le = (p, o) => (p[o] | (p[o + 1] << 8) | (p[o + 2] << 16) | (p[o + 3] << 24)) >>> 0;
function applyUPS(rom, p) {
  if (String.fromCharCode(...p.slice(0, 4)) !== 'UPS1') throw new Error('不是有效的 UPS 檔');
  const r = vlqReader(p, 4), inSize = r.num(), outSize = r.num();
  const inCrc = u32le(p, p.length - 12), outCrc = u32le(p, p.length - 8);
  if (rom.length !== inSize || crc32(rom) !== inCrc) throw new Error('ROM 版本不符：這個修補檔要套在另一個版本的遊戲上');
  const out = new Uint8Array(outSize); out.set(rom.subarray(0, Math.min(rom.length, outSize)));
  let pos = 0;
  while (r.pos < p.length - 12) {
    pos += r.num();
    for (;;) { const x = r.byte(); if (x === 0) { pos++; break; } if (pos < outSize) out[pos] ^= x; pos++; }
  }
  if (crc32(out) !== outCrc) throw new Error('套用後檢查碼不符，檔案可能損壞');
  return out;
}
function applyBPS(rom, p) {
  if (String.fromCharCode(...p.slice(0, 4)) !== 'BPS1') throw new Error('不是有效的 BPS 檔');
  const r = vlqReader(p, 4), srcSize = r.num(), tgtSize = r.num(), metaSize = r.num(); r.pos += metaSize;
  if (rom.length !== srcSize || crc32(rom) !== u32le(p, p.length - 12)) throw new Error('ROM 版本不符：這個修補檔要套在另一個版本的遊戲上');
  const out = new Uint8Array(tgtSize); let op = 0, srcRel = 0, tgtRel = 0;
  while (r.pos < p.length - 12) {
    const d = r.num(), cmd = d & 3, len = Math.floor(d / 4) + 1;
    if (cmd === 0) { out.set(rom.subarray(op, op + len), op); op += len; }
    else if (cmd === 1) { for (let k = 0; k < len; k++) out[op++] = r.byte(); }
    else { const v = r.num(), off = (v & 1 ? -1 : 1) * Math.floor(v / 2);
      if (cmd === 2) { srcRel += off; for (let k = 0; k < len; k++) out[op++] = rom[srcRel++]; }
      else { tgtRel += off; for (let k = 0; k < len; k++) out[op++] = out[tgtRel++]; } }
  }
  if (crc32(out) !== u32le(p, p.length - 8)) throw new Error('套用後檢查碼不符，檔案可能損壞');
  return out;
}
async function importPatch(file) {
  const ext = extOf(file.name), patch = new Uint8Array(await file.arrayBuffer());
  const real = carts.filter(c => c.id !== SAMPLE_ID);
  if (!real.length) { toast('請先上傳原本的遊戲，再套用修補檔', 'warn', 4000); return; }
  const cart = await pickCart('這個修補檔要套在哪張卡帶？', `修補檔：${file.name}。原本的卡帶會保留，套用後會多一張新卡帶。`, '');
  if (!cart || cart.id === SAMPLE_ID) return;
  setLoading(true, '套用修補檔中…');
  try {
    const rom = new Uint8Array(await DB.get('roms', cart.id));
    const out = ext === 'ips' ? applyIPS(rom, patch) : ext === 'ups' ? applyUPS(rom, patch) : applyBPS(rom, patch);
    const name = cart.name + '＋' + baseName(file.name);
    const r = await addRom(name, cart.ext, out);
    setLoading(false);
    if (r.dup) { toast('這個修補版本已經在卡帶櫃裡了', 'warn'); return; }
    const hasOld = !!(await DB.get('sram', cart.id)) || (await Promise.all([1, 2, 3, 4, 'auto'].map(n => DB.get('states', cart.id + ':' + n)))).some(Boolean);
    if (hasOld && !r.hasSave && await confirmModal('複製存檔？', `要把「${cart.name}」的遊戲存檔和即時存檔複製到新卡帶嗎？同一款遊戲的修補版通常可以直接沿用。`, '複製存檔')) {
      const sr = await DB.get('sram', cart.id); if (sr) await DB.put('sram', r.meta.id, sr);
      for (const n of [1, 2, 3, 4, 'auto', 'cheats']) { const st = await DB.get('states', cart.id + ':' + n); if (st) await DB.put('states', r.meta.id + ':' + n, st); }
      if (cart.auto) { r.meta.auto = cart.auto; await DB.put('meta', r.meta.id, r.meta); }
    }
    render(); toast('已建立新卡帶：' + name, 'ok', 3600);
  } catch (e) { setLoading(false); toast('套用失敗：' + (e.message || e), 'err', 5000); }
}

/* ---------- 截圖 / 重置 ---------- */
async function takeShot() {
  if (!cur) return;
  try {
    const png = await cur.P.screenshot();
    if (!png) { toast('截圖失敗', 'err'); return; }
    await saveFile(cur.meta.name.replace(/[^\p{L}\p{N} ._-]/gu, '') + '-' + stamp() + '.png', new Uint8Array(png));
  } catch (e) { toast('截圖失敗：' + (e.message || e), 'err'); }
}
async function confirmReset() {
  if (!cur) return;
  if (!(await confirmModal('重新開始遊戲？', '就像按下主機的重置鍵。沒存的進度會消失（遊戲內存檔不受影響）。', '重新開始', true))) return;
  try { cur.P.reset(); toast('已重新開始', 'ok'); } catch (e) { toast('重置失敗', 'err'); }
}

/* ---------- 更多 / 設定 ---------- */
function openMore() {
  const row = (label, sub, fn) => h('button', { class: 'morerow', type: 'button', onclick: () => { closeModal(); setTimeout(fn, 0); } }, h('b', {}, label), h('small', {}, sub));
  openModal(h('div', {}, h('h3', {}, '更多'),
    h('div', { class: 'pick-list' },
      cur ? row('作弊碼', '輸入並啟用這個遊戲的作弊碼', openCheats) : null,
      cur ? row('截圖', '把目前畫面存成 PNG', takeShot) : null,
      cur ? row('重新開始遊戲', '像按下主機的重置鍵', confirmReset) : null,
      row('設定', '外觀、背景、畫面、操作、存檔備份', openSettings)),
    h('div', { class: 'mrow' }, h('button', { class: 'btn', type: 'button', onclick: closeModal }, '關閉'))));
}

function seg(options, val, onPick) {
  return h('div', { class: 'seg' }, options.map(o => h('button', { type: 'button', class: val === o.v ? 'on' : '', onclick: () => onPick(o.v) }, o.t)));
}
async function reloadCurrent() { if (!cur) return; const id = cur.id; if (closeModalFn) closeModal(); await stop(); await play(id, { resume: true }); }

async function storeImage(file, key, maxSide) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(bmp.width * k)); cv.height = Math.max(1, Math.round(bmp.height * k));
  const ctx = cv.getContext('2d'); ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
  const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.85));
  await DB.put('roms', key, new Uint8Array(await blob.arrayBuffer()));
  // 取平均色，讓肩鍵、AB 字色跟圖片搭配
  const t = document.createElement('canvas'); t.width = t.height = 1; const tc = t.getContext('2d'); tc.drawImage(cv, 0, 0, 1, 1);
  const [r, g, b] = tc.getImageData(0, 0, 1, 1).data;
  return '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
}
async function setBgImage(file) {
  try { await storeImage(file, '__bg', 1920); await loadBgImage(); S.bg = 'image'; saveSettings(); applyTheme(); return true; }
  catch (e) { toast('背景圖片載入失敗：' + (e.message || e), 'err', 4000); return false; }
}
async function setShellImage(file) {
  try { S.shellImgColor = await storeImage(file, '__shell', 1200); await loadBgImage(); S.shell = 'image'; saveSettings(); applyTheme(); return true; }
  catch (e) { toast('主機圖片載入失敗：' + (e.message || e), 'err', 4000); return false; }
}

function openSettings() {
  const wrap = h('div', { class: 'settings' });
  const sec = (t, ...kids) => h('section', { class: 'sset' }, h('h4', {}, t), ...kids);
  const set = (k, v, redraw = true) => { S[k] = v; saveSettings(); applyTheme(); if (redraw) build(); };
  const bgFile = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const shellFile = h('input', { type: 'file', accept: 'image/*', hidden: true });
  shellFile.addEventListener('change', async () => { const f = shellFile.files[0]; shellFile.value = ''; if (f && await setShellImage(f)) build(); });
  bgFile.addEventListener('change', async () => { const f = bgFile.files[0]; bgFile.value = ''; if (f && await setBgImage(f)) build(); });
  const colorIn = h('input', { type: 'color', value: S.shellCustom, 'aria-label': '自訂主機顏色' });
  colorIn.addEventListener('input', () => { S.shell = 'custom'; S.shellCustom = colorIn.value; saveSettings(); applyTheme(); });
  colorIn.addEventListener('change', build);
  const range = (key, min, max, label) => {
    const out = h('b', {}, S[key] + '%');
    const r = h('input', { type: 'range', min, max, value: S[key], 'aria-label': label });
    r.addEventListener('input', () => { S[key] = +r.value; out.textContent = r.value + '%'; applyTheme(); });
    r.addEventListener('change', saveSettings);
    return h('label', { class: 'rangerow' }, h('span', {}, label), r, out);
  };
  function build() {
    wrap.replaceChildren(
      h('h3', {}, '設定'),
      sec('主機版型',
        seg([{ v: 'classic', t: '直式' }, { v: 'flip', t: '翻蓋式' }], S.layout, v => set('layout', v)),
        h('p', { class: 'note' }, '翻蓋式：上蓋是螢幕、中間是轉軸（L／R 鍵在轉軸兩端）、下半部是按鍵。搭配「霧面黑／金屬藍／銀灰」最有感覺。')),
      sec('主機外觀',
        h('div', { class: 'swatches' }, SHELLS.map(sh => h('button', { type: 'button', class: 'sw' + (S.shell === sh.id ? ' on' : ''), onclick: () => set('shell', sh.id) },
          h('i', { style: `background:linear-gradient(135deg,${sh.c[0]},${sh.c[2]})` }), h('span', {}, sh.name))),
          h('label', { class: 'sw' + (S.shell === 'custom' ? ' on' : '') }, h('i', { style: `background:conic-gradient(#f66,#fc4,#6d8,#4cf,#a6f,#f66)` }), h('span', {}, '自訂顏色'), colorIn),
          h('button', { type: 'button', class: 'sw' + (S.shell === 'image' ? ' on' : ''), onclick: () => shellImageUrl && S.shell !== 'image' ? set('shell', 'image') : shellFile.click() },
            h('i', { style: shellImageUrl ? `background:url(${shellImageUrl}) center/cover` : 'background:#2a2646', class: 'plus' }, shellImageUrl ? '' : '＋'), h('span', {}, '自訂圖片'))),
        shellImageUrl ? h('div', { class: 'btnrow' },
          h('button', { class: 'btn small', type: 'button', onclick: () => shellFile.click() }, '換一張圖片'),
          h('button', { class: 'btn small', type: 'button', onclick: async () => { try { await DB.del('roms', '__shell'); } catch (e) {} if (shellImageUrl) URL.revokeObjectURL(shellImageUrl); shellImageUrl = null; set('shell', 'indigo'); } }, '移除主機圖片')) : null,
        h('p', { class: 'note' }, '自訂圖片會鋪滿整台主機（建議用直式圖片），按鍵顏色會自動配合圖片。'),
        shellFile),
      sec('頁面背景',
        h('div', { class: 'swatches' }, BGS.map(b => h('button', { type: 'button', class: 'sw' + (S.bg === b.id ? ' on' : ''), onclick: () => set('bg', b.id) }, h('i', { style: `background:${b.sw}` }), h('span', {}, b.name))),
          h('button', { type: 'button', class: 'sw' + (S.bg === 'image' ? ' on' : ''), onclick: () => bgFile.click() },
            h('i', { style: bgImageUrl ? `background:url(${bgImageUrl}) center/cover` : 'background:#2a2646', class: 'plus' }, bgImageUrl ? '' : '＋'), h('span', {}, '自訂圖片'))),
        bgImageUrl ? h('button', { class: 'btn small', type: 'button', onclick: async () => { try { await DB.del('roms', '__bg'); } catch (e) {} if (bgImageUrl) URL.revokeObjectURL(bgImageUrl); bgImageUrl = null; set('bg', 'night'); } }, '移除自訂圖片') : null,
        bgFile),
      sec('畫面縮放',
        seg([{ v: 'fill', t: '填滿' }, { v: 'integer', t: '整數倍（最銳利）' }, { v: 'smooth', t: '平滑' }], S.scale, v => {
          set('scale', v); if (cur) { toast('已套用，重新載入遊戲…', '', 1600); reloadCurrent(); }
        }),
        h('p', { class: 'note' }, '像素字（例如中文版 RPG）覺得糊糊的，可以試「整數倍」，畫面周圍會多一圈黑邊。')),
      sec('操作',
        h('div', { class: 'lbl' }, '方向鍵'),
        seg([{ v: '4', t: '四方向（寶可夢等 RPG）' }, { v: '8', t: '八方向（動作遊戲）' }], S.dpadMode, v => set('dpadMode', v)),
        h('p', { class: 'note', style: 'margin-bottom:12px' }, '四方向不會誤觸斜的，走路和選單最準；需要斜走或斜跳的遊戲再改八方向。'),
        h('div', { class: 'lbl' }, '加速方式'),
        seg([{ v: 'toggle', t: '點一下切換 1× / 2×' }, { v: 'hold', t: '按住才加速' }], S.ffMode, v => { set('ffMode', v); if (cur && v === 'hold' && cur.speedIdx === 1) setSpeedIdx(0, true); updateSpeedUI(); }),
        range('ctlSize', 80, 130, '觸控鍵大小'), range('ctlOpacity', 40, 100, '觸控鍵透明度'),
        h('label', { class: 'check' }, h('input', Object.assign({ type: 'checkbox', onchange: e => { set('haptic', e.target.checked, false); if (e.target.checked) haptic(); } }, S.haptic ? { checked: '' } : {})), h('span', {}, '按鍵震動回饋（手機）'))),
      sec('開啟有進度的遊戲時',
        seg([{ v: 'ask', t: '每次詢問' }, { v: 'continue', t: '自動接續' }, { v: 'save', t: '從遊戲存檔' }], S.startMode, v => set('startMode', v))),
      sec('存檔備份',
        h('p', { class: 'note' }, '存檔只在這個瀏覽器裡，清除瀏覽器資料就會消失。建議偶爾備份。匯入支援這裡匯出的備份 .zip，以及其他模擬器的 .sav／.srm。'),
        h('div', { class: 'btnrow' },
          h('button', { class: 'btn', type: 'button', onclick: () => { exportBackup(); } }, '匯出全部存檔'),
          h('button', { class: 'btn', type: 'button', onclick: () => { closeModal(); fileInput.click(); } }, '匯入備份／.sav'))),
      h('div', { class: 'mrow' }, h('button', { class: 'btn', type: 'button', onclick: () => { set('shell', 'indigo', false); S.layout = 'classic'; S.bg = 'night'; S.shellCustom = '#6a5acd'; saveSettings(); applyTheme(); build(); } }, '外觀還原預設'), h('button', { class: 'btn primary', type: 'button', onclick: closeModal }, '完成')));
  }
  build();
  openModal(wrap);
}

/* ---------- 按鈕 ---------- */
$('#fnSave').addEventListener('click', () => openSlots('save'));
$('#fnLoad').addEventListener('click', () => openSlots('load'));
$('#fnSpeed').addEventListener('click', () => { if (S.ffMode !== 'hold') cycleSpeed(); });
$('#fnSpeed').addEventListener('pointerdown', e => { if (S.ffMode === 'hold' && cur) { e.preventDefault(); try { e.currentTarget.setPointerCapture(e.pointerId); } catch (x) {} setSpeedIdx(1, true); } });
['pointerup', 'pointercancel', 'lostpointercapture'].forEach(t => $('#fnSpeed').addEventListener(t, () => { if (S.ffMode === 'hold' && cur && cur.speedIdx === 1) setSpeedIdx(0, true); }));
$('#fnPause').addEventListener('click', togglePause);
$('#fnMute').addEventListener('click', () => { setMuted(!muted); toast(muted ? '已靜音' : '聲音開啟', '', 1200); });
$('#fnFull').addEventListener('click', toggleFull);
$('#fnMore').addEventListener('click', openMore);
$('#btnSettings').addEventListener('click', openSettings);
$('#fnEject').addEventListener('click', async () => { if (!cur) return; const n = cur.meta.name; await stop(); toast('已退出卡帶「' + n + '」，遊戲存檔已保存', 'ok'); });
$('#search').addEventListener('input', render);

/* ---------- 啟動 ---------- */
(async function init() {
  setMuted(muted); applyTheme(); setUI(); updateFullUI();
  await DB.open();
  await loadBgImage(); applyTheme();
  try { carts = await DB.all('meta'); } catch (e) { carts = []; }
  if (!carts.find(c => c.id === SAMPLE_ID)) {
    const m = { id: SAMPLE_ID, name: '磚塊彈珠', ext: 'gba', size: 32768, added: 1, played: 0, cover: null, sample: true };
    carts.push(m); try { await DB.put('meta', SAMPLE_ID, m); } catch (e) {}
  }
  render();
  if (!DB.persistent) toast('此環境無法永久儲存，重新整理後卡帶與存檔會消失', 'warn', 5200);
  if (EMBEDDED && IS_IOS) {
    const bar = h('div', { class: 'warnbar' }, h('span', {}, 'iPhone／iPad 上，從這個頁面玩的卡帶和存檔，關掉後可能會消失。離開前請先匯出。'), h('button', { class: 'btn small', type: 'button', onclick: exportBackup }, '匯出存檔'));
    document.querySelector('#console').before(bar);
  }
  if (!EMBEDDED && 'serviceWorker' in navigator && document.querySelector('link[rel=manifest]')) navigator.serviceWorker.register('sw.js').catch(() => {});
  window.__gba = { dpadDirs, touch, setDl: f => { dlCap = f; }, play, addFiles, S, openSettings, openMore, exportBackup, saveAuto, get cur() { return cur; }, carts: () => carts, DB };
})();
})();
