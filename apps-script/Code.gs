/*** ห้องสมุดนิยาย — Apps Script backend (complete file) ***
 *
 * Everything the app needs, in one file: library (add / edit / delete, reading
 * status, date added, date finished), cover upload, 🔔 reminders + push,
 * 💡 suggestions, 🔖 bookmarks, 💾 backup / restore, 🏷️ tag tools, ☑️ bulk edits,
 * ✨ filling the add form from a ReadAWrite, Wattpad or MEB link.
 *
 * HOW TO INSTALL
 *  1. In the app: 🔑 → "📋 คัดลอก Code.gs".
 *  2. Apps Script editor: open your script file, select ALL its text, paste, Save (💾).
 *  3. Deploy ▾ → Manage deployments → ✏️ → Version: New version → Deploy.
 *  4. Once: function dropdown → backfillAddedDates → ▶ Run (fills "date added" for old novels).
 *  5. Once: function dropdown → makePublicTab → ▶ Run, then File › Share › Publish to web:
 *     publish ONLY the tab "public" (CSV) — never the library tab, which holds your 📝 notes.
 *
 * THE SECRET lives in the script's own settings (Project Settings › Script properties ›
 * SECRET), not in this file. The first time, the copy from the app has it filled in
 * below; the script moves it into Script properties by itself. After that the app
 * copies this file WITHOUT the secret, and a new secret is made with 🔑 › 🔄.
 */

// ---------------- settings ----------------
const SECRET = 'PASTE_YOUR_SECRET_HERE';   // first time only — then it's kept in Script properties (see above)
const APP_URL = 'https://parepiy.github.io/novel/';   // where 🆕 push notices open (never taken from a request)
const SHEET_GID = 1147646991;              // the tab the app reads / writes
const PUBLIC_TAB = 'public';               // the only tab published to the web: columns A–I, no 📝 notes (makePublicTab)
const IMG_FOLDER = 'novel-covers';         // Google Drive folder for uploaded covers
// Optional: store covers on GitHub instead of Google Drive (avoids Drive permission errors).
// Put a GitHub token here once; it's then remembered in the script's own settings
// (Script Properties), so later copies of this file with an empty token keep using it.
// No token anywhere → covers go to Google Drive.
const GITHUB_TOKEN = '';
const GH_REPO = 'parepiy/novel';
const GH_BRANCH = 'main';
const GH_COVER_DIR = 'covers';
const ADDED_TZ = 'Asia/Bangkok';

// ---------------- helpers ----------------
function getSheet_() {
  const ss = SpreadsheetApp.getActive();
  const sheets = ss.getSheets();
  for (const s of sheets) if (s.getSheetId() === SHEET_GID) return s;
  return sheets[0];
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// Column I "date added" → "yyyy-MM-dd" (also handles a cell Sheets turned into a real date)
function addedText_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, ADDED_TZ, 'yyyy-MM-dd');
  return (v || '').toString().trim();
}

function today_() { return Utilities.formatDate(new Date(), ADDED_TZ, 'yyyy-MM-dd'); }

// Write today's date as plain text into column I of a row
function stampAdded_(sh, row) {
  if (!sh.getRange(1, 9).getValue()) sh.getRange(1, 9).setValue('added_at');
  sh.getRange(row, 9).setNumberFormat('@').setValue(Utilities.formatDate(new Date(), ADDED_TZ, 'yyyy-MM-dd'));
}

// 📖 progress (chapter read up to), last-read date and 📝 note live in their OWN
// columns, found by their header name. The first time, they are added after your
// last used column — the script never writes into a column you already use.
const META_HEADERS = { progress: 'nv_progress', progress_at: 'nv_progress_at', note: 'nv_note', finished_at: 'nv_finished_at', fav: 'nv_fav' };
function metaCols_(sh, create) {
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const head = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h == null ? '' : h).trim());
  const out = {};
  let next = lastCol + 1;
  let added = false;
  Object.keys(META_HEADERS).forEach(k => {
    const i = head.indexOf(META_HEADERS[k]);
    if (i >= 0) out[k] = i + 1;
    else if (create) { sh.getRange(1, next).setValue(META_HEADERS[k]); out[k] = next++; added = true; }
  });
  if (added) metaMigrate_(sh, head, out);
  return out;
}
// One-time move of what an earlier version saved in columns J–L (headers
// "progress" / "progress_at" / "note"). Only plain text is copied; nothing is deleted.
function metaMigrate_(sh, head, cols) {
  if (head[9] !== 'progress' || head[10] !== 'progress_at' || head[11] !== 'note') return;
  const last = sh.getLastRow();
  if (last < 2) return;
  const old = sh.getRange(2, 10, last - 1, 3).getValues();
  old.forEach((r, i) => {
    const p = cellText_(r[0]), a = cellText_(r[1]), n = cellText_(r[2]);
    if (p && p !== 'CellImage') sh.getRange(i + 2, cols.progress).setNumberFormat('@').setValue(sgText_(p));
    if (a && /^\d{4}-\d{2}-\d{2}$/.test(a)) sh.getRange(i + 2, cols.progress_at).setNumberFormat('@').setValue(a);
    if (n && n !== 'CellImage') sh.getRange(i + 2, cols.note).setNumberFormat('@').setValue(sgText_(n));
  });
}
function metaSet_(sh, row, d) {
  const want = Object.keys(META_HEADERS).filter(k => d[k] !== undefined && d[k] !== null);
  if (!want.length) return;   // not sent → keep what's there
  const cols = metaCols_(sh, true);
  want.forEach(k => sh.getRange(row, cols[k]).setNumberFormat('@').setValue(sgText_(String(d[k]))));
}
// a cell as text; a picture placed in a cell (CellImage) or other object is not text
function cellText_(v) {
  if (v == null) return '';
  if (v instanceof Date) return addedText_(v);
  if (typeof v === 'object') return '';
  return String(v);
}

// Columns A..I = title, summary, url, tags(|-joined), source, cover, star, status, added_at; + the nv_ columns above
function readAll_() {
  const sh = getSheet_();
  const last = sh.getLastRow();
  const books = [];
  if (last >= 2) {
    const mc = metaCols_(sh, false);
    const vals = sh.getRange(2, 1, last - 1, Math.max(9, sh.getLastColumn())).getValues();
    const meta = (r, k) => mc[k] ? cellText_(r[mc[k] - 1]) : '';
    vals.forEach((r, i) => {
      const title = (r[0] || '').toString().trim();
      if (!title) return;
      books.push({
        row: i + 2,
        title: title,
        summary: (r[1] || '').toString(),
        url: (r[2] || '').toString(),
        tags: (r[3] || '').toString(),
        source: (r[4] || '').toString().trim(),
        cover: (r[5] || '').toString(),
        star: parseInt(r[6], 10) || 0,
        status: (r[7] || '').toString().trim(),
        added: addedText_(r[8]),
        progress: meta(r, 'progress'),
        progress_at: meta(r, 'progress_at'),
        note: meta(r, 'note'),
        finished_at: meta(r, 'finished_at'),
        fav: meta(r, 'fav')
      });
    });
  }
  return books;
}

// ---------------- cover upload (GitHub if a token is set, otherwise Google Drive) ----------------
function ghToken_() {
  const props = PropertiesService.getScriptProperties();
  if (GITHUB_TOKEN) {
    if (props.getProperty('GITHUB_TOKEN') !== GITHUB_TOKEN) props.setProperty('GITHUB_TOKEN', GITHUB_TOKEN);
    return GITHUB_TOKEN;
  }
  return props.getProperty('GITHUB_TOKEN') || '';
}

function saveImage_(b64, type, name) {
  return ghToken_() ? saveImageGitHub_(b64, type, name) : saveImageDrive_(b64, type, name);
}

function saveImageDrive_(b64, type, name) {
  const folders = DriveApp.getFoldersByName(IMG_FOLDER);
  const folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(IMG_FOLDER);
  const bytes = Utilities.base64Decode(b64);
  const blob = Utilities.newBlob(bytes, type || 'image/jpeg', name || ('cover_' + Date.now()));
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return 'https://lh3.googleusercontent.com/d/' + file.getId();
}

function saveImageGitHub_(b64, type, name) {
  const ext = (type && type.indexOf('png') >= 0) ? 'png' : 'jpg';
  const base = (name || 'cover').replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'cover';
  const path = GH_COVER_DIR + '/' + Date.now() + '_' + base + '.' + ext;
  const res = UrlFetchApp.fetch('https://api.github.com/repos/' + GH_REPO + '/contents/' + path, {
    method: 'put',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + ghToken_(), Accept: 'application/vnd.github+json', 'User-Agent': 'novel-app' },
    payload: JSON.stringify({ message: 'Add cover ' + path, content: b64, branch: GH_BRANCH }),
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) throw new Error('GitHub upload failed (' + code + '): ' + res.getContentText().slice(0, 200));
  // the app's own address for it ("covers/…", served by GitHub Pages about a minute after this
  // commit): works offline from the app's cover cache, unlike a raw.githubusercontent.com link
  return path;
}

// ---------------- the secret ----------------
// Kept in Script properties. A secret written in this file is only used to fill that
// in the first time (so an older copy pasted later can't change the secret back).
function secret_() {
  const props = PropertiesService.getScriptProperties();
  const saved = props.getProperty('SECRET');
  if (saved) return saved;
  if (SECRET && SECRET !== 'PASTE_YOUR_SECRET_HERE') { props.setProperty('SECRET', SECRET); return SECRET; }
  return '';
}
// same length → compare every character, so the time taken doesn't hint at the secret
function sameSecret_(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------------- endpoints ----------------
// Nothing is readable without the secret (the app reads the library with a POST).
function doGet(e) {
  return json_({ ok: false, error: 'unauthorized' });
}

// Changes run one at a time (iPhone + Mac + the bookmarklet + the reminder sender can
// all write at once). Plain reads don't wait for the lock. link_titles / fill_covers read
// web pages first (slow) and take the lock only for their final write (withLock_).
const NO_LOCK = { list: 1, remind_list: 1, push_pull: 1, sg_state: 1, cw_state: 1, bm_list: 1, log_list: 1, backup_dump: 1, novel_info: 1, link_titles: 1, fill_covers: 1 };
const BUSY = 'busy: มีการบันทึกอื่นกำลังทำงานอยู่ — ลองใหม่อีกครั้ง';
// What this script can do, so a newer app knows (an older script doesn't send it):
// patch = edit writes only the fields sent · rid = a resent request (same rid) isn't run twice · claim = remind_claim
// pin = writes take pin_url / pin_source (keyRow_) · fav = add / edit save ❤️ เรื่องโปรด (column nv_fav)
const CAPS = { patch: 1, rid: 1, claim: 1, pin: 1, fav: 1 };
function doPost(e) {
  let action = '', rid = '';
  try { const p = JSON.parse(e.postData.contents); action = String(p.action || ''); rid = String(p.rid || ''); } catch (x) {}
  if (NO_LOCK[action]) return doPost_(e);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return json_({ ok: false, error: BUSY });
  try {
    const out = doPost_(e);
    // a request id (💾 restore): keep the answer 6 h, so the same request sent again isn't run again
    if (rid) try { if (JSON.parse(out.getContent()).ok) CacheService.getScriptCache().put('rid_' + rid.slice(0, 64), out.getContent(), 21600); } catch (x) {}
    return out;
  } finally { lock.releaseLock(); }
}
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) throw new Error(BUSY);
  try { return fn(); } finally { lock.releaseLock(); }
}

// Which row is this novel? Rows shift when a novel is deleted on another device, and one title
// can be in the library twice (e.g. a MEB and a RAW copy) — then the title alone can't say which.
// The app sends the row it knows + the title, and (this app version on) the novel's link + source
// (pin_url / pin_source), which tell two copies apart. Exactly ONE row must be that novel, else
// nothing is written (row_moved): never the first row with that title, never both copies.
// keys = columns A..E of the library tab (row 1 = header), read once per request (readKeys_).
const ROW_GONE = 'row_moved: ไม่พบเรื่องนี้ในชีตแล้ว (อาจถูกลบจากอีกเครื่อง) — โหลดใหม่แล้วลองอีกครั้ง';
const ROW_CHANGED = 'row_moved: ลิงก์หรือแหล่งของเรื่องนี้ถูกแก้จากอีกเครื่อง — โหลดใหม่แล้วลองอีกครั้ง';
const ROW_MANY = 'row_moved: มีหลายเรื่องชื่อนี้ — แยกไม่ออกว่าเป็นเรื่องไหน จึงยังไม่ได้บันทึก (โหลดแอปใหม่ให้เป็นเวอร์ชันล่าสุด แล้วลองอีกครั้ง)';
const ROW_TWINS = 'row_moved: มีเรื่องนี้ซ้ำกันหลายแถว (ชื่อ ลิงก์ และแหล่งเดียวกัน) — แยกไม่ออกว่าเป็นแถวไหน จึงยังไม่ได้บันทึก โหลดใหม่แล้วลองอีกครั้ง';
const ROW_HIDDEN = 'row_moved: มีเรื่องนี้ซ้ำกันหลายแถว แต่ต่างกันในช่องที่แอปไม่ได้แสดง — แยกไม่ออกว่าเป็นแถวไหน จึงยังไม่ได้บันทึก (แก้ในชีตโดยตรง)';
const ROW_SNAP = 'row_moved: เรื่องนี้มีหลายแถวที่ซ้ำกัน และมีแถวหนึ่งถูกแก้หรือลบจากอีกเครื่อง — โหลดใหม่แล้ว ลองอีกครั้ง';
function readKeys_(sh) { return sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 5).getValues(); }
function keyRow_(keys, row, title, url, source, tw, sh) {
  const want = String(title == null ? '' : title).trim();
  const src = v => String(v == null ? '' : v).trim().toLowerCase() || 'meb';
  row = parseInt(row, 10) || 0;
  let hits = [];
  if (want) for (let i = 1; i < keys.length; i++) if (String(keys[i][0]).trim() === want) hits.push(i + 1);
  const titled = hits.length;
  if (url !== undefined && url !== null) {   // link + source must match too
    const u = String(url).trim(), s = src(source);
    hits = hits.filter(r => String(keys[r - 1][2]).trim() === u && src(keys[r - 1][4]) === s);
  } else if (hits.length > 1) return { error: ROW_MANY };   // an older app: can't tell the copies apart
  if (tw && tw.snap && hits.length) return twinRow_(sh, hits, row, tw);   // the app sees 2+ exact copies (twins)
  if (hits.length === 1) return hits[0] === row ? { row: row } : { row: hits[0], moved: true };
  return { error: hits.length ? ROW_TWINS : titled ? ROW_CHANGED : ROW_GONE };
}
// the row of a novel for edit / delete (a unique title that moved is still found by its title)
function rowFor_(sh, row, expect, url, source, tw) {
  row = parseInt(row, 10);
  if (!row || row < 2) return { error: 'bad row' };
  if (expect === undefined || expect === null) return { row: row };   // a very old app: as before
  return keyRow_(readKeys_(sh), row, expect, url, source, tw, sh);
}

// Exact twins: 2+ rows with the same title + link + source (e.g. a novel added twice). The app then also
// sends pin_snap = that copy as it sees it (every field it shows, incl. the date added in column I, which
// is the third key) and pin_set = every such copy as it sees them (snapOf_ / twinSnap in the app: same
// normalising on both sides). Written only when the copies in the Sheet are exactly the ones the app saw;
// then the row equal to pin_snap. Copies equal in EVERY column are interchangeable: exactly one of them
// (the row sent if it's one of them, else the first) — never both. A resend after the first write no
// longer finds the set the app saw (one copy changed / is gone): refused, so it can't land on the other copy.
const twin_ = o => o && o.pin_snap ? { snap: o.pin_snap, set: o.pin_set } : null;
const STATUS_ALIAS_ = { reading: 'reading', finished: 'finished', dropped: 'dropped', read: 'finished', done: 'finished',
  complete: 'finished', completed: 'finished', drop: 'dropped', abandoned: 'dropped', 'กำลังอ่าน': 'reading', 'อ่านจบ': 'finished',
  'จบ': 'finished', 'เลิกอ่าน': 'dropped', 'ดรอป': 'dropped', wishlist: 'wishlist', wish: 'wishlist', want: 'wishlist',
  'want to buy': 'wishlist', 'อยากซื้อ': 'wishlist', bought: 'bought', owned: 'bought', purchased: 'bought', 'ซื้อแล้ว': 'bought' };
function normDay_(v) {   // = normAdded in the app
  const s = String(v == null ? '' : v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/), y, mo, dd;
  if (m) { y = +m[1]; mo = +m[2]; dd = +m[3]; }
  else if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) { dd = +m[1]; mo = +m[2]; y = +m[3]; }
  else return '';
  if (y > 2400) y -= 543;
  if (mo < 1 || mo > 12 || dd < 1 || dd > 31) return '';
  return y + '-' + String(mo).padStart(2, '0') + '-' + String(dd).padStart(2, '0');
}
function snapOf_(v, mc, ks) {   // a row as the app sees it (readAll_ + fromGas), only the fields in ks, in that order
  const meta = k => mc[k] ? cellText_(v[mc[k] - 1]) : '';
  const st = String(v[7] || '').trim();
  const all = { summary: String(v[1] || '').replace(/\r\n?/g, '\n').trim(), tags: splitTags_(v[3]).join('|'), cover: String(v[5] || '').trim(),
    star: parseInt(v[6], 10) || 0, status: st ? STATUS_ALIAS_[st.toLowerCase()] || STATUS_ALIAS_[st] || '' : '', added: normDay_(addedText_(v[8])),
    progress: meta('progress').trim(), progress_at: normDay_(meta('progress_at')), note: meta('note').trim(), finished_at: normDay_(meta('finished_at')),
    fav: /^(1|true)$/i.test(meta('fav').trim()) ? '1' : '' };   // = favOf in the app
  const o = {};
  ks.forEach(k => { o[k] = k in all ? all[k] : null; });
  return JSON.stringify(o);
}
function rawKey_(v) {   // a whole row, every column, for "equal in every column" (a date by its day, as shown; a picture by its link, else never equal)
  return v.map(c => {
    if (c instanceof Date) return 's' + addedText_(c);
    if (c && typeof c === 'object') { let id = ''; ['getUrl', 'getContentUrl'].forEach(f => { try { id = id || (c[f] && c[f]()) || ''; } catch (e) {} }); return 'o' + (id || Math.random()); }
    return 's' + String(c == null ? '' : c);
  }).join('\u0001');
}
function twinRow_(sh, hits, row, tw) {   // tw.taken: rows already chosen in this request (☑️ both copies)
  let want, set;
  try { want = JSON.parse(tw.snap); set = (Array.isArray(tw.set) ? tw.set : []).map(x => JSON.stringify(JSON.parse(x))); } catch (e) { return { error: ROW_SNAP }; }
  const ks = Object.keys(want), snap = JSON.stringify(want), mc = metaCols_(sh, false), w = Math.max(9, sh.getLastColumn());
  const vals = hits.map(r => sh.getRange(r, 1, 1, w).getValues()[0]);
  const snaps = vals.map(v => snapOf_(v, mc, ks));
  if (snaps.slice().sort().join('\n') !== set.sort().join('\n')) return { error: ROW_SNAP };   // a copy changed / added / deleted since
  const m = [];
  snaps.forEach((x, i) => { if (x === snap) m.push(i); });
  if (m.length > 1 && m.some(i => rawKey_(vals[i]) !== rawKey_(vals[m[0]]))) return { error: ROW_HIDDEN };
  const free = m.map(i => hits[i]).filter(r => !tw.taken || tw.taken.indexOf(r) < 0);
  if (!free.length) return { error: ROW_SNAP };
  const pick = free.indexOf(row) >= 0 ? row : free[0];
  return { row: pick, moved: pick !== row, twin: true };
}

function doPost_(e) {
  try {
    let d;
    try { d = JSON.parse(e.postData.contents); }
    catch (err) { return json_({ ok: false, error: 'bad json' }); }

    const action = d.action;
    const secret = secret_();
    if (!secret) return json_({ ok: false, error: 'ยังไม่ได้ใส่รหัสลับ (SECRET) ในสคริปต์' });
    // everything below requires the secret
    if (!sameSecret_(d.token, secret)) return json_({ ok: false, error: 'unauthorized' });
    if (d.rid) {   // this exact request already ran → its answer again, nothing done twice
      const seen = CacheService.getScriptCache().get('rid_' + String(d.rid).slice(0, 64));
      if (seen) return ContentService.createTextOutput(seen).setMimeType(ContentService.MimeType.JSON);
    }

    ghToken_();   // remember the GitHub token (if this file has one) for future copies of the script

    // secret_saved: the app may now copy this file without the secret in it
    if (action === 'list') return json_({ ok: true, books: readAll_(), secret_saved: true, caps: CAPS });

    // 🔄 a new secret (from 🔑 in the app). At least 24 characters.
    if (action === 'secret_rotate') {
      const nt = String(d.new_token || '');
      if (nt.length < 24 || /\s/.test(nt)) return json_({ ok: false, error: 'รหัสใหม่ต้องยาวอย่างน้อย 24 ตัวอักษร และไม่มีช่องว่าง' });
      PropertiesService.getScriptProperties().setProperty('SECRET', nt);
      return json_({ ok: true, rotated: true });
    }

    const rr = reminderRouter_(action, d);
    if (rr) return rr;
    const sr = suggestRouter_(action, d);
    if (sr) return sr;
    const lr = linkTitlesRouter_(action, d);
    if (lr) return lr;
    const cr = chapterWatchRouter_(action, d);
    if (cr) return cr;
    const br = bookmarksRouter_(action, d);
    if (br) return br;
    const tr = toolsRouter_(action, d);
    if (tr) return tr;
    const nr = novelInfoRouter_(action, d);
    if (nr) return nr;

    const sh = getSheet_();

    if (action === 'add') {
      let cover = d.cover || '';
      if (d.imageB64) cover = saveImage_(d.imageB64, d.imageType, d.imageName);
      const row = nextRow_(sh);
      plain_(sh.getRange(row, 1, 1, 6), [[d.title, d.summary, d.url, d.tags, d.source || 'meb', cover]]);
      sh.getRange(row, 7, 1, 2).setValues([[d.star || 0, d.status || '']]);
      stampAdded_(sh, row);
      if (d.status === 'finished' && d.finished_at === undefined) d.finished_at = today_();
      metaSet_(sh, row, d);
      return json_({ ok: true, row: row, cover: cover, meta: true });
    }

    if (action === 'edit') {
      const at = rowFor_(sh, d.row, d.expect_title, d.pin_url, d.pin_source, twin_(d));
      if (at.error) return json_({ ok: false, error: at.error });
      const row = at.row;
      // only the fields the app sent are written (a ★ tap sends just the star), so an
      // edit from a device with an old copy can't undo changes made elsewhere
      let cover = d.cover === undefined ? undefined : (d.cover || '');
      if (d.imageB64) cover = saveImage_(d.imageB64, d.imageType, d.imageName);
      // 🏁 set to Finished just now → remember the day (unless the app sent a date)
      const wasStatus = String(sh.getRange(row, 8).getValue() || '').trim().toLowerCase();
      if (d.status === 'finished' && wasStatus !== 'finished' && d.finished_at === undefined) d.finished_at = today_();
      // columns A..H only — the date added (column I) is kept as it is
      const ah = [d.title, d.summary, d.url, d.tags, d.source === undefined ? undefined : (d.source || 'meb'), cover];
      if (ah.every(v => v !== undefined)) plain_(sh.getRange(row, 1, 1, 6), [ah]);
      else ah.forEach((v, j) => { if (v !== undefined) plain_(sh.getRange(row, j + 1), [[v]]); });
      if (d.star !== undefined) sh.getRange(row, 7).setValue(d.star || 0);
      if (d.status !== undefined) sh.getRange(row, 8).setValue(d.status || '');
      metaSet_(sh, row, d);   // progress / note / finished date, only when sent
      if (cover === undefined) cover = cellText_(sh.getRange(row, 6).getValue());
      return json_({ ok: true, row: row, moved: !!at.moved, cover: cover, meta: true, patch: true });
    }

    // 📖 "read up to": set after ✓ เสร็จ on a reminder or a new 🔖 — on that novel's row (keyRow_)
    if (action === 'progress') {
      const at = keyRow_(readKeys_(sh), d.row, d.title, d.pin_url, d.pin_source, twin_(d), sh);
      if (at.error) return json_({ ok: false, error: at.error });
      metaSet_(sh, at.row, { progress: d.progress, progress_at: d.progress_at });
      return json_({ ok: true, row: at.row, moved: !!at.moved });
    }

    if (action === 'delete') {
      const at = rowFor_(sh, d.row, d.expect_title, d.pin_url, d.pin_source, twin_(d));
      if (at.error) return json_({ ok: false, error: at.error });
      sh.deleteRow(at.row);
      return json_({ ok: true, row: at.row, moved: !!at.moved });
    }

    return json_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return json_({ ok: false, error: (err && err.message) ? err.message : String(err) });
  }
}

// ---------------- 🔔 reminders + web push ----------------
function remindersSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName('reminders');
  if (!sh) { sh = ss.insertSheet('reminders'); sh.appendRow(['id', 'title', 'url', 'remind_at', 'sent', 'created_at']); }
  return sh;
}

function subsSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName('push_subs');
  if (!sh) { sh = ss.insertSheet('push_subs'); sh.appendRow(['endpoint', 'p256dh', 'auth', 'created_at']); }
  return sh;
}

function readReminders_() {
  const vals = remindersSheet_().getDataRange().getValues();
  const out = [];
  for (let i = 1; i < vals.length; i++) {
    if (!vals[i][0]) continue;
    out.push({ id: String(vals[i][0]), title: vals[i][1], url: vals[i][2], remind_at: Number(vals[i][3]) || 0, sent: Number(vals[i][4]) || 0 });
  }
  return out;
}

function readSubs_() {
  const vals = subsSheet_().getDataRange().getValues();
  const out = [];
  for (let i = 1; i < vals.length; i++) {
    if (!vals[i][0]) continue;
    out.push({ endpoint: vals[i][0], p256dh: vals[i][1], auth: vals[i][2] });
  }
  return out;
}

const CLAIM_MS = 30 * 60 * 1000;
function reminderRouter_(action, d) {
  if (action === 'remind_list') return json_({ ok: true, reminders: readReminders_() });
  if (action === 'push_pull')   return json_({ ok: true, reminders: readReminders_(), subs: readSubs_(), notices: sgRead_('push_queue', NOTICE_COLS) });
  // the GitHub sender delivered these one-off notices (e.g. 🆕 new chapters)
  if (action === 'notice_done') {
    const ids = (Array.isArray(d.ids) ? d.ids : [d.id]).map(String);
    const sh = sgSheet_('push_queue', NOTICE_COLS);
    const vals = sh.getDataRange().getValues();
    for (let i = vals.length - 1; i >= 1; i--) if (ids.indexOf(String(vals[i][0])) >= 0) sh.deleteRow(i + 1);
    return json_({ ok: true });
  }

  if (action === 'remind_add') {
    const sh = remindersSheet_();
    const id = 'r' + Date.now() + Math.floor(Math.random() * 1000);
    const row = nextRow_(sh);
    sh.getRange(row, 1, 1, 6).setValues([[id, '', '', Number(d.remind_at) || 0, 0, new Date().toISOString()]]);
    plain_(sh.getRange(row, 2, 1, 2), [[d.title, d.url]]);
    return json_({ ok: true, id: id });
  }

  // one reminder (id) or several at once (ids — e.g. "delete all of this novel")
  if (action === 'remind_delete') {
    const sh = remindersSheet_();
    const ids = (Array.isArray(d.ids) ? d.ids : [d.id]).map(String);
    const vals = sh.getDataRange().getValues();
    let deleted = 0;
    for (let i = vals.length - 1; i >= 1; i--) if (ids.indexOf(String(vals[i][0])) >= 0) { sh.deleteRow(i + 1); deleted++; }
    return json_({ ok: true, deleted: deleted });
  }

  // ⏩ snooze: a new time for one reminder (it will be sent again at the new time)
  if (action === 'remind_move') {
    const sh = remindersSheet_();
    const vals = sh.getDataRange().getValues();
    const ms = Number(d.remind_at) || 0;
    if (!ms) return json_({ ok: false, error: 'bad time' });
    for (let i = 1; i < vals.length; i++) if (String(vals[i][0]) === String(d.id)) {
      sh.getRange(i + 1, 4, 1, 2).setValues([[ms, 0]]);
      if (vals[0].length >= 7) sh.getRange(i + 1, 7).setValue('');   // a new time: free to send again
      return json_({ ok: true, moved: true, id: String(d.id), remind_at: ms });
    }
    return json_({ ok: false, error: 'ไม่พบการแจ้งเตือนนี้ (อาจถูกลบไปแล้ว)' });
  }

  // the GitHub sender takes a reminder before sending it, so a second run (or a failed
  // remind_mark) never sends it twice. A claim that is never marked or released (the run
  // died) expires after CLAIM_MS and the reminder is sent on a later run.
  if (action === 'remind_claim' || action === 'remind_release') {
    const sh = remindersSheet_();
    const vals = sh.getDataRange().getValues();
    const now = Date.now();
    for (let i = 1; i < vals.length; i++) if (String(vals[i][0]) === String(d.id)) {
      if (action === 'remind_release') { if (vals[0].length >= 7) sh.getRange(i + 1, 7).setValue(''); return json_({ ok: true }); }
      if (Number(vals[i][4])) return json_({ ok: true, claimed: false, sent: true });
      if (now - (Number(vals[i][6]) || 0) < CLAIM_MS) return json_({ ok: true, claimed: false });
      if (String(vals[0][6] || '') !== 'claim_at') sh.getRange(1, 7).setValue('claim_at');
      sh.getRange(i + 1, 7).setValue(now);
      return json_({ ok: true, claimed: true });
    }
    return json_({ ok: true, claimed: false, gone: true });
  }

  if (action === 'remind_mark') {   // used by the GitHub Action after sending
    const sh = remindersSheet_();
    const vals = sh.getDataRange().getValues();
    for (let i = 1; i < vals.length; i++) if (String(vals[i][0]) === String(d.id)) { sh.getRange(i + 1, 5).setValue(1); break; }
    return json_({ ok: true });
  }

  if (action === 'sub_save') {
    const sh = subsSheet_();
    const vals = sh.getDataRange().getValues();
    for (let i = 1; i < vals.length; i++) if (String(vals[i][0]) === String(d.endpoint)) {
      plain_(sh.getRange(i + 1, 1, 1, 4), [[d.endpoint, d.p256dh, d.auth, new Date().toISOString()]]);
      return json_({ ok: true, updated: true });
    }
    plain_(sh.getRange(nextRow_(sh), 1, 1, 4), [[d.endpoint, d.p256dh, d.auth, new Date().toISOString()]]);
    return json_({ ok: true, added: true });
  }

  if (action === 'sub_remove') {    // prune a dead subscription (410/404)
    const sh = subsSheet_();
    const vals = sh.getDataRange().getValues();
    for (let i = vals.length - 1; i >= 1; i--) if (String(vals[i][0]) === String(d.endpoint)) { sh.deleteRow(i + 1); break; }
    return json_({ ok: true });
  }

  return null;
}

// ---------------- 💡 suggestions (ReadAWrite) ----------------
const SG_COLS = ['tab', 'guid', 'uid', 'name', 'author', 'cat', 'ch', 'views', 'hearts', 'end', 'thumb', 'tags', 'hl', 'syn', 'is_new'];
const SG_MARK_COLS = ['guid', 'uid', 'name', 'mark', 'marked_at', 'reason', 'author', 'thumb', 'tab'];

function sgSheet_(name, header) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.getRange(1, 1, 1, header.length).setValues([header]); }
  return sh;
}

// plain text; a leading ' stops text like "=..." becoming a formula
function sgText_(v) {
  const s = v == null ? '' : String(v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
// Text typed in the app or taken from a web page, stored as plain text: never a formula
// ("=…", "+…", "-…", "@…"), a number ("007") or a date ("1/2"). rows = [[...], ...]
// Plain-text format keeps it as typed; if a formula slipped through anyway, it is
// written again with sgText_'s leading ' (which Sheets then reads as "this is text").
function plain_(range, rows) {
  rows = rows.map(r => r.map(v => v == null ? '' : String(v)));
  range.setNumberFormat('@').setValues(rows);
  if (range.getFormulas().some(r => r.some(Boolean))) range.setValues(rows.map(r => r.map(sgText_)));
  return range;
}
// the first empty row at the bottom (adds one if the tab is full, as appendRow does)
function nextRow_(sh) {
  const r = sh.getLastRow() + 1;
  if (r > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 1);
  return r;
}

function sgRead_(name, header) {
  const vals = sgSheet_(name, header).getDataRange().getValues();
  const out = [];
  for (let i = 1; i < vals.length; i++) {
    if (!vals[i][0] && !vals[i][1]) continue;
    const o = {};
    header.forEach((c, j) => { o[c] = vals[i][j]; });
    out.push(o);
  }
  return out;
}

function sgReasons_() {
  try {
    const v = JSON.parse(PropertiesService.getScriptProperties().getProperty('sg_reasons') || 'null');
    return Array.isArray(v) ? v : null;   // null = never saved → the app uses its defaults
  } catch (e) { return null; }
}

// the 4 lists' settings; null = never saved → the app uses its defaults
function sgLists_() {
  try {
    const v = JSON.parse(PropertiesService.getScriptProperties().getProperty('sg_lists') || 'null');
    return Array.isArray(v) ? v : null;
  } catch (e) { return null; }
}

function suggestRouter_(action, d) {
  if (action === 'sg_state') {
    return json_({
      ok: true,
      list: sgRead_('suggest_list', SG_COLS),
      marks: sgRead_('suggest_marks', SG_MARK_COLS),
      reasons: sgReasons_(),
      lists: sgLists_(),
      updated_at: PropertiesService.getScriptProperties().getProperty('sg_updated_at') || ''
    });
  }

  if (action === 'sg_mark') {
    const guid = String(d.guid || '');
    const uid = String(d.uid || '');
    if (!guid) return json_({ ok: false, error: 'missing guid' });
    const sh = sgSheet_('suggest_marks', SG_MARK_COLS);
    const vals = sh.getDataRange().getValues();
    let found = -1;
    for (let i = 1; i < vals.length; i++) {
      const g = String(vals[i][0]), u = String(vals[i][1]);
      if (g === guid || (uid && (u === uid || g === uid))) { found = i + 1; break; }
    }
    if (!d.mark) {
      if (found > 0) sh.deleteRow(found);
      return json_({ ok: true, cleared: true });
    }
    sh.getRange(1, 1, 1, SG_MARK_COLS.length).setValues([SG_MARK_COLS]);   // adds new columns to an old sheet
    const reason = Array.isArray(d.reason) ? d.reason.join('|') : (d.reason || '');
    const row = [guid, uid, d.name || '', d.mark, new Date().toISOString(),
      d.mark === 'not_interested' ? reason : '', d.author || '', d.thumb || '', d.tab || ''].map(sgText_);
    const r = found > 0 ? found : sh.getLastRow() + 1;
    sh.getRange(r, 1, 1, SG_MARK_COLS.length).setNumberFormat('@').setValues([row]);
    return json_({ ok: true, reason_saved: true });
  }

  // your list of "not interested" reasons (shared by all your devices)
  if (action === 'sg_reasons') {
    const list = (Array.isArray(d.list) ? d.list : [])
      .map(x => String(x || '').trim()).filter(Boolean).slice(0, 60);
    PropertiesService.getScriptProperties().setProperty('sg_reasons', JSON.stringify(list));
    return json_({ ok: true, reasons: list });
  }

  if (action === 'sg_lists') {
    const lists = (Array.isArray(d.lists) ? d.lists : []).slice(0, 4).map(l => {
      const s = k => String((l && l[k]) || '').trim().slice(0, 120);
      return { name: s('name'), tags: s('tags'), title: s('title'), not: s('not') };
    });
    PropertiesService.getScriptProperties().setProperty('sg_lists', JSON.stringify(lists));
    return json_({ ok: true, lists: lists });
  }

  if (action === 'sg_save') {
    const list = Array.isArray(d.list) ? d.list : [];
    const sh = sgSheet_('suggest_list', SG_COLS);
    sh.clearContents();
    sh.getRange(1, 1, 1, SG_COLS.length).setValues([SG_COLS]);
    if (list.length) {
      const rows = list.map(o => SG_COLS.map(c => sgText_(o[c])));
      sh.getRange(2, 1, rows.length, SG_COLS.length).setNumberFormat('@').setValues(rows);
    }
    PropertiesService.getScriptProperties().setProperty('sg_updated_at', String(d.updated_at || new Date().toISOString()));
    return json_({ ok: true, count: list.length });
  }

  return null;
}

// ---------------- 🔔 chapter titles for reminder links ----------------
// The app sends the reminder links; Google fetches each page once and reads its
// title. Results are kept in the "link_titles" sheet so each link is fetched
// only once (failed ones are retried after 6 hours).
const LT_COLS = ['url', 'title', 'status', 'fetched_at', 'page_title', 'og_title', 'parent', 'image', 'novel'];
const LT_RETRY_MS = 6 * 3600 * 1000;

function ltDecode_(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}

function ltMeta_(html, prop) {
  const p = prop.replace(/[.:]/g, '\\$&');
  const m = html.match(new RegExp('<meta[^>]+(?:property|name)=["\']' + p + '["\'][^>]*content=["\']([^"\']*)["\']', 'i')) ||
            html.match(new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + p + '["\']', 'i'));
  return m ? ltDecode_(m[1]) : '';
}

// title = og:title (usually the cleanest) or <title>; the rest helps the app
// work out the novel's name: the page <title>, og:title, and the novel's own
// page (the first readawrite.com/a/… link on a chapter page)
function ltExtract_(html) {
  const og = ltMeta_(html, 'og:title');
  const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const page = t ? ltDecode_(t[1]) : '';
  const a = html.match(/href=["'](?:https?:\/\/(?:www\.)?readawrite\.com)?\/a\/([0-9a-z]{6,})["'?#]/i);
  return { title: og || page, page: page, og: og, parent: a ? 'https://www.readawrite.com/a/' + a[1] : '',
    image: ltMeta_(html, 'og:image') || ltMeta_(html, 'twitter:image') };   // 🖼️ the cover shown when the link is shared
}
// a relative or protocol-less image link → a full https link
function ltAbs_(img, pageUrl) {
  img = String(img || '').trim();
  if (!img) return '';
  if (/^\/\//.test(img)) return 'https:' + img;
  if (/^\//.test(img)) { const o = String(pageUrl).match(/^https?:\/\/[^\/]+/); return o ? o[0] + img : ''; }
  return /^https?:\/\//i.test(img) ? img : '';
}

// an anti-bot / error page instead of the real chapter
function ltBlocked_(title) {
  return /just a moment|attention required|access denied|security check|captcha|cloudflare|ยืนยันตัวตน|forbidden|not found|404/i.test(title);
}

const UA_ = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
function ltFetch_(urls) {
  const req = u => ({
    url: u, muteHttpExceptions: true, followRedirects: true,
    headers: { 'User-Agent': UA_, 'Accept-Language': 'th,en;q=0.8' }
  });
  try { return UrlFetchApp.fetchAll(urls.map(req)); }
  catch (e) {   // one bad link fails the whole batch → fetch one by one
    return urls.map(u => { try { return UrlFetchApp.fetch(u, req(u)); } catch (err) { return null; } });
  }
}

function linkTitlesRouter_(action, d) {
  if (action !== 'link_titles') return null;
  return json_({ ok: true, titles: ltLookup_(d.urls) });
}

// url → { title, status, page, og, parent, image, novel }; read from the sheet, fetched when new
function ltLookup_(list) {
  const urls = [];
  (Array.isArray(list) ? list : []).forEach(u => {
    u = String(u || '').trim();
    if (/^https?:\/\//i.test(u) && urls.indexOf(u) < 0 && urls.length < 30) urls.push(u);
  });
  const sh = sgSheet_('link_titles', LT_COLS);
  const vals = sh.getDataRange().getValues();
  const rowOf = {};
  for (let i = 1; i < vals.length; i++) if (vals[i][0]) rowOf[String(vals[i][0])] = i + 1;
  const out = {};
  const todo = [];
  urls.forEach(u => {
    const r = rowOf[u];
    if (r) {
      const v = vals[r - 1];
      const fresh = Date.now() - new Date(v[3]).getTime() < LT_RETRY_MS;
      const ok = String(v[2]) === 'ok';
      // saved before page_title/og_title, covers ('image' empty = never looked) or the novel's
      // name from its own page ('novel' empty while there is a novel page) → read it once more
      // a Wattpad chapter read before Wattpad was supported (no story link) → read it again
      const old = ok && ((!v[4] && !v[5]) || !v[7] || (v[6] && !v[8]) || (WP_PART_RE.test(u) && !/wattpad\.com\/story\//i.test(v[6])));
      if (!old && (ok || fresh)) {
        const none = x => String(x || '') === 'none' ? '' : String(x || '');
        out[u] = { title: String(v[1] || ''), status: String(v[2] || ''), page: String(v[4] || ''), og: String(v[5] || ''), parent: String(v[6] || ''),
          image: none(v[7]), novel: none(v[8]) };
        return;
      }
    }
    todo.push(u);
  });
  if (todo.length) {
    const resps = ltFetch_(todo.map(u => wpPartApi_(u) || u));   // 🧡 Wattpad chapters: its API (the page needs JavaScript)
    const got = todo.map((u, i) => {
      const res = resps[i];
      let info = { title: '', page: '', og: '', parent: '', image: '' }, status = 'error';
      if (res) {
        const code = res.getResponseCode();
        if (code === 200 && WP_PART_RE.test(u)) {   // the part's own title, its story's name, link and cover
          const j = wpJson_(res), s = j && j.group, t = j ? String(j.title || '').trim() : '';
          if (t && s) info = { title: t, page: t, og: '', parent: String(s.url || ''), image: wpCover_(s.cover), novel: String(s.title || '').trim() };
          status = t && s ? 'ok' : 'no_title';
        } else if (code === 200) {
          info = ltExtract_(res.getContentText('UTF-8').slice(0, 300000));
          status = !info.title ? 'no_title' : ltBlocked_(info.title) ? 'blocked' : 'ok';
          if (status !== 'ok') info = { title: '', page: '', og: '', parent: '', image: '' };
          info.image = ltAbs_(info.image, u);
        } else status = 'http_' + code;
      }
      return { u: u, info: info, status: status };
    });
    // the novel's own page (readawrite.com/a/…): its real name, and its cover when the chapter has none.
    // A chapter page's title is usually "novel - chapter", but not always (e.g. collections).
    const parents = [];
    got.forEach(g => { if (g.status === 'ok' && g.info.parent && g.info.novel === undefined && parents.indexOf(g.info.parent) < 0 && parents.length < 20) parents.push(g.info.parent); });
    const pImg = {}, pName = {};
    if (parents.length) {
      const pr = ltFetch_(parents);
      parents.forEach((pu, i) => {
        const res = pr[i];
        if (!res || res.getResponseCode() !== 200) return;
        const x = ltExtract_(res.getContentText('UTF-8').slice(0, 300000));
        pImg[pu] = ltAbs_(x.image, pu);
        if (x.title && !ltBlocked_(x.title)) pName[pu] = x.title;
      });
    }
    got.forEach(g => {
      const info = g.info;
      if (g.status === 'ok' && !info.image && info.parent) info.image = pImg[info.parent] || '';
      if (info.novel === undefined) info.novel = g.status === 'ok' && info.parent ? (pName[info.parent] || '') : '';
      out[g.u] = { title: info.title, status: g.status, page: info.page, og: info.og, parent: info.parent, image: info.image, novel: info.novel };
    });
    withLock_(() => {   // the pages were read without the lock; only saving them takes it
      sh.getRange(1, 1, 1, LT_COLS.length).setValues([LT_COLS]);
      const now = {};   // rows as they are now (another call may have added some meanwhile)
      sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues().forEach((r, i) => { if (i && r[0]) now[String(r[0])] = i + 1; });
      got.forEach(g => {
        const info = out[g.u];
        const r = now[g.u] || sh.getLastRow() + 1;
        now[g.u] = r;
        sh.getRange(r, 1, 1, LT_COLS.length).setNumberFormat('@')
          .setValues([[g.u, info.title, g.status, new Date().toISOString(), info.page, info.og, info.parent,
            g.status === 'ok' ? (info.image || 'none') : '', g.status === 'ok' && info.parent ? (info.novel || 'none') : ''].map(sgText_)]);
      });
    });
  }
  return out;
}

// ---------------- 🆕 new-chapter alerts ----------------
// The 💡 bookmarklet looks up your Reading novels on ReadAWrite and sends their
// chapter counts here. chapters = latest count, seen = the count you last
// acknowledged (✓ รับทราบ), so "new" = chapters - seen. When a count goes up,
// one push notice is queued for the GitHub sender (push_pull → notice_done).
const CW_COLS = ['aid', 'title', 'chapters', 'seen', 'end', 'found', 'updated', 'checked_at'];
const NOTICE_COLS = ['id', 'title', 'body', 'url', 'created_at'];

function chapterWatchRouter_(action, d) {
  if (action === 'cw_state') return json_({ ok: true, items: sgRead_('chapter_watch', CW_COLS) });

  if (action === 'cw_save' || action === 'cw_ack') {
    const sh = sgSheet_('chapter_watch', CW_COLS);
    const vals = sh.getDataRange().getValues();
    const norm = t => String(t || '').trim().toLowerCase();
    const findRow = (aid, title) => {
      for (let i = 1; i < vals.length; i++) {
        if (aid && String(vals[i][0]) === aid) return i + 1;
        if (norm(vals[i][1]) && norm(vals[i][1]) === norm(title)) return i + 1;
      }
      return 0;
    };
    const write = (r, row) => {
      sh.getRange(r, 1, 1, CW_COLS.length).setNumberFormat('@').setValues([row.map(v => sgText_(v))]);
      while (vals.length < r) vals.push([]);
      vals[r - 1] = row;
    };

    if (action === 'cw_ack') {
      const r = findRow(String(d.aid || ''), d.title);
      if (!r) return json_({ ok: false, error: 'not found' });
      const v = vals[r - 1];
      const row = CW_COLS.map((c, j) => v[j] == null ? '' : v[j]);
      row[3] = String(parseInt(d.seen, 10) || parseInt(v[2], 10) || 0);
      write(r, row);
      return json_({ ok: true });
    }

    const now = new Date().toISOString();
    const fresh = [];
    (Array.isArray(d.items) ? d.items : []).forEach(it => {
      const title = String(it.title || '').trim();
      if (!title) return;
      const aid = String(it.aid || '');
      const ch = parseInt(it.chapters, 10) || 0;
      const found = it.found && ch > 0;
      const r = findRow(aid, title);
      if (r) {
        const v = vals[r - 1];
        const prev = parseInt(v[2], 10) || 0;
        let seen = parseInt(v[3], 10) || 0;
        if (!found) {   // not found this time: keep the old counts
          write(r, [v[0], title, prev, seen, v[4], 0, v[6], now]);
          return;
        }
        if (!prev && !seen) seen = ch;   // first real count → nothing "new" yet
        if (prev && ch > prev && ch > seen) fresh.push({ title: title, n: ch - seen });
        write(r, [aid || v[0], title, ch, seen, it.end ? 1 : 0, 1, it.updated || '', now]);
      } else {
        write(sh.getLastRow() + 1, [aid, title, found ? ch : 0, found ? ch : 0, it.end ? 1 : 0, found ? 1 : 0, it.updated || '', now]);
      }
    });
    if (fresh.length) {
      const body = fresh.map(f => f.title + ' +' + f.n + ' ตอน').join(' · ');
      const q = sgSheet_('push_queue', NOTICE_COLS);
      q.appendRow(['n' + Date.now() + Math.floor(Math.random() * 1000), fresh.length > 1 ? '🆕 มีตอนใหม่ ' + fresh.length + ' เรื่อง' : '🆕 มีตอนใหม่', body,
        APP_URL + '#newch', now].map(sgText_));
    }
    return json_({ ok: true, items: sgRead_('chapter_watch', CW_COLS), fresh: fresh.length });
  }
  return null;
}

// ---------------- 🔖 bookmarks ----------------
// One row per bookmark. The app makes the id, so saving the same bookmark twice
// (a retry) just updates it. title = the novel's name (in your library or not).
const BM_COLS = ['id', 'title', 'source', 'chapter', 'note', 'url', 'created_at', 'updated_at'];

function bookmarksRouter_(action, d) {
  if (action === 'bm_list') return json_({ ok: true, items: sgRead_('bookmarks', BM_COLS) });

  if (action === 'bm_save') {
    const id = String(d.id || '').trim();
    const title = String(d.title || '').trim();
    const chapter = String(d.chapter || '').trim();
    if (!id || !title || !chapter) return json_({ ok: false, error: 'ต้องมีชื่อเรื่องและเลขตอน' });
    const sh = sgSheet_('bookmarks', BM_COLS);
    const vals = sh.getDataRange().getValues();
    let r = 0;
    for (let i = 1; i < vals.length; i++) if (String(vals[i][0]) === id) { r = i + 1; break; }
    const now = new Date().toISOString();
    const created = r ? String(vals[r - 1][6] || now) : now;
    const row = [id, title, d.source === 'raw' || d.source === 'wattpad' ? d.source : 'meb', chapter, String(d.note || ''), String(d.url || ''), created, now];
    sh.getRange(r || sh.getLastRow() + 1, 1, 1, BM_COLS.length).setNumberFormat('@').setValues([row.map(sgText_)]);
    return json_({ ok: true, item: BM_COLS.reduce((o, c, j) => { o[c] = row[j]; return o; }, {}) });
  }

  if (action === 'bm_delete') {
    const sh = sgSheet_('bookmarks', BM_COLS);
    const vals = sh.getDataRange().getValues();
    for (let i = vals.length - 1; i >= 1; i--) if (String(vals[i][0]) === String(d.id)) sh.deleteRow(i + 1);
    return json_({ ok: true });
  }
  return null;
}

// ---------------- 💾 backup / 🏷️ tags / ☑️ bulk edits / 🖼️ covers / 📖 reading log ----------------
const RL_COLS = ['id', 'date', 'title', 'chapter', 'url', 'via', 'created_at'];
const BK_PREFIX = 'backup_';   // safety copies made before a restore
const BK_KEEP = 3;             // safety copies kept per tab

// a cell for the backup file: a date → text, a picture in a cell → '' (pictures can't go in a file)
function bkCell_(v) {
  if (v == null) return '';
  if (v instanceof Date) {
    const t = Utilities.formatDate(v, ADDED_TZ, 'HH:mm:ss');
    return t === '00:00:00' ? Utilities.formatDate(v, ADDED_TZ, 'yyyy-MM-dd') : v.toISOString();
  }
  if (typeof v === 'object') return '';
  return v;
}

function splitTags_(s) { return String(s == null ? '' : s).split('|').map(t => t.trim()).filter(Boolean); }

function toolsRouter_(action, d) {
  // 💾 everything in the spreadsheet (every tab except the safety copies), as plain values
  if (action === 'backup_dump') {
    const ss = SpreadsheetApp.getActive();
    const libId = getSheet_().getSheetId();
    const sheets = {};
    ss.getSheets().forEach(sh => {
      const name = sh.getName();
      if (name.indexOf(BK_PREFIX) === 0 || name === PUBLIC_TAB) return;   // public = a live copy of the library
      const vals = sh.getLastRow() ? sh.getDataRange().getValues().map(r => r.map(bkCell_)) : [];
      sheets[name] = { library: sh.getSheetId() === libId, values: vals };
    });
    return json_({ ok: true, app: 'novel', version: 1, created_at: new Date().toISOString(), spreadsheet: ss.getName(), sheets: sheets });
  }

  // 💾 put one tab back from a backup file. A copy of the tab as it is now is kept first
  // (backup_<tab>_<time>), so a restore can always be undone. In the library tab, pictures
  // placed in cells (they can't be in the file) stay with their novel, matched by title.
  if (action === 'backup_restore') {
    const vals = Array.isArray(d.values) ? d.values.filter(r => Array.isArray(r)) : [];
    const name = String(d.name || '').trim();
    if (!vals.length || !name) return json_({ ok: false, error: 'ไฟล์สำรองไม่มีข้อมูลของแท็บนี้' });
    if (name.indexOf(BK_PREFIX) === 0 || name === PUBLIC_TAB) return json_({ ok: false, error: 'skip' });
    const ss = SpreadsheetApp.getActive();
    const sh = d.library ? getSheet_() : (ss.getSheetByName(name) || ss.insertSheet(name));
    let copyName = '';
    if (sh.getLastRow() > 0) {
      const stamp = Utilities.formatDate(new Date(), ADDED_TZ, 'yyyyMMdd_HHmmss');
      const base = BK_PREFIX + sh.getName().slice(0, 60) + '_';
      const copy = sh.copyTo(ss);
      copyName = base + stamp;
      copy.setName(copyName);
      ss.getSheets().filter(s => s.getName().indexOf(base) === 0).map(s => s.getName()).sort().reverse()
        .slice(BK_KEEP).forEach(n => ss.deleteSheet(ss.getSheetByName(n)));
    }
    const width = Math.max(1, ...vals.map(r => r.length));
    const rows = vals.map(r => { const a = r.slice(0, width); while (a.length < width) a.push(''); return a.map(v => typeof v === 'string' ? sgText_(v) : (v == null ? '' : v)); });
    const lastRow = Math.max(sh.getLastRow(), 1), lastCol = Math.max(sh.getLastColumn(), width);
    const keep = {};   // picture columns (library only)
    if (d.library && sh.getLastRow() > 0) {
      const cur = sh.getRange(1, 1, lastRow, Math.max(sh.getLastColumn(), 1)).getValues();
      cur.forEach(r => r.forEach((v, j) => { if (v && typeof v === 'object' && !(v instanceof Date)) keep[j + 1] = true; }));
    }
    let kept = 0, moved = 0;
    const cur = Object.keys(keep).length ? sh.getRange(1, 1, lastRow, Math.max(sh.getLastColumn(), 1)).getValues() : [];
    for (let c = 1; c <= lastCol; c++) {
      if (keep[c]) {
        // each picture goes with its novel (found by title), so pictures don't end up beside the wrong novel
        try {
          // (a title in the library twice: by title + link, so each copy keeps its own picture)
          const pic = {}, n = {}, tk = r => String(r[0] || '').replace(/^'/, '').trim(), uk = r => tk(r) + '\n' + String(r[2] || '').replace(/^'/, '').trim();
          cur.forEach((r, i) => { const t = tk(r); if (i && t) n[t] = (n[t] || 0) + 1; });
          cur.forEach((r, i) => { const t = tk(r), v = r[c - 1]; if (i && t && v && typeof v === 'object' && !(v instanceof Date)) { if (!pic[uk(r)]) pic[uk(r)] = v; if (n[t] === 1) pic[t] = v; } });
          const col = rows.slice(1).map(r => [pic[uk(r)] || pic[tk(r)] || '']);
          if (col.length) sh.getRange(2, c, col.length, 1).setValues(col);
          if (lastRow > rows.length) sh.getRange(rows.length + 1, c, lastRow - rows.length, 1).clearContent();
          moved++;
        } catch (e) { kept++; }   // couldn't move them: the column is left as it was (the safety copy has them)
        continue;
      }
      if (lastRow > rows.length || c > width) sh.getRange(c > width ? 1 : rows.length + 1, c, lastRow - (c > width ? 0 : rows.length), 1).clearContent();
      if (c <= width) sh.getRange(1, c, rows.length, 1).setNumberFormat('@').setValues(rows.map(r => [r[c - 1]]));
    }
    return json_({ ok: true, name: sh.getName(), rows: rows.length - 1, copy: copyName, picture_columns: moved, kept_picture_columns: kept });
  }

  // 🏷️ rename / merge / delete tags in every novel. from = the tags to change, to = the new name ('' = delete)
  if (action === 'tag_edit') {
    const from = (Array.isArray(d.from) ? d.from : [d.from]).map(t => String(t || '').trim()).filter(Boolean);
    const to = String(d.to || '').trim();
    if (!from.length) return json_({ ok: false, error: 'ไม่มีแท็กที่จะแก้' });
    const sh = getSheet_();
    const last = sh.getLastRow();
    if (last < 2) return json_({ ok: true, changed: 0 });
    const rng = sh.getRange(2, 4, last - 1, 1);
    const vals = rng.getValues();
    let changed = 0;
    const out = vals.map(r => {
      const tags = splitTags_(r[0]);
      if (!tags.some(t => from.indexOf(t) >= 0)) return [r[0]];
      const next = [];
      tags.forEach(t => {
        const nt = from.indexOf(t) >= 0 ? to : t;
        if (nt && next.indexOf(nt) < 0) next.push(nt);
      });
      changed++;
      return [next.join('|')];
    });
    if (changed) plain_(rng, out);
    return json_({ ok: true, changed: changed });
  }

  // ☑️ many novels at once: items = [{row, title, pin_url, pin_source}]; status and/or add_tags / remove_tags.
  // Each novel's row as in keyRow_; one that can't be told for sure is left out and listed in refused.
  if (action === 'bulk_edit') {
    const sh = getSheet_();
    const keys = readKeys_(sh);
    const add = (Array.isArray(d.add_tags) ? d.add_tags : []).map(t => String(t || '').trim()).filter(Boolean);
    const rem = (Array.isArray(d.remove_tags) ? d.remove_tags : []).map(t => String(t || '').trim()).filter(Boolean);
    const setStatus = typeof d.status === 'string';
    let changed = 0;
    const refused = [];
    const taken = [];   // every novel's row first (twins: compared as they are before this request), then the writes
    (Array.isArray(d.items) ? d.items : []).map(it => {
      const tw = twin_(it);
      if (tw) tw.taken = taken;
      const at = keyRow_(keys, it.row, it.title, it.pin_url, it.pin_source, tw, sh);
      if (at.error) { refused.push({ row: it.row, title: String(it.title || ''), error: at.error }); return 0; }
      taken.push(at.row);
      return at.row;
    }).forEach(row => {
      if (!row) return;
      if (add.length || rem.length) {
        const tags = splitTags_(sh.getRange(row, 4).getValue()).filter(t => rem.indexOf(t) < 0);
        add.forEach(t => { if (tags.indexOf(t) < 0) tags.push(t); });
        plain_(sh.getRange(row, 4), [[tags.join('|')]]);
      }
      if (setStatus) {
        const was = String(sh.getRange(row, 8).getValue() || '').trim().toLowerCase();
        sh.getRange(row, 8).setValue(d.status);
        if (d.status === 'finished' && was !== 'finished') metaSet_(sh, row, { finished_at: today_() });
      }
      changed++;
    });
    return json_({ ok: true, changed: changed, missing: refused.length, refused: refused });
  }

  // ☑️ delete many novels. Only a novel still on the row the app sent, and surely that novel
  // (keyRow_: never the other copy of the same title), is deleted (bottom first, so rows don't shift).
  if (action === 'bulk_delete') {
    const sh = getSheet_();
    const keys = readKeys_(sh);
    const rows = [];
    (Array.isArray(d.items) ? d.items : []).forEach(it => {
      const row = parseInt(it.row, 10) || 0, tw = twin_(it);
      if (tw) tw.taken = rows;   // ☑️ both copies of a twin: two different rows
      const at = keyRow_(keys, row, it.title, it.pin_url, it.pin_source, tw, sh);
      // a twin is found by what's in it (twinRow_), so it may have moved; anything else: still on the row sent
      if (row >= 2 && at.row && (at.twin || (at.row === row && !at.moved)) && rows.indexOf(at.row) < 0) rows.push(at.row);
    });
    rows.sort((a, b) => b - a).forEach(r => sh.deleteRow(r));
    return json_({ ok: true, deleted: rows.length });
  }

  // 🖼️ library novels with a link but no cover: read the cover from the link's page (a few per call)
  if (action === 'fill_covers') {
    const sh = getSheet_();
    const last = sh.getLastRow();
    if (last < 2) return json_({ ok: true, filled: [], tried: 0, remaining: 0 });
    const vals = sh.getRange(2, 1, last - 1, 6).getValues();
    const lt = sgSheet_('link_titles', LT_COLS).getDataRange().getValues();
    const seen = {};
    for (let i = 1; i < lt.length; i++) if (lt[i][0]) seen[String(lt[i][0])] = lt[i];
    // no use asking again: read fine but the page has no picture, or failed in the last 6 hours
    const hopeless = u => {
      const v = seen[u];
      if (!v) return false;
      if (String(v[2]) === 'ok') return String(v[7]) === 'none';
      return Date.now() - new Date(v[3]).getTime() < LT_RETRY_MS;
    };
    const todo = [];
    vals.forEach((r, i) => {
      const title = String(r[0] || '').trim(), url = String(r[2] || '').trim(), cover = cellText_(r[5]).trim();
      if (title && !cover && /^https?:\/\//i.test(url) && !hopeless(url)) todo.push({ row: i + 2, title: title, url: url, source: r[4] });
    });
    const n = Math.min(Math.max(parseInt(d.limit, 10) || 8, 1), 15);
    const batch = todo.slice(0, n);
    const info = batch.length ? ltLookup_(batch.map(x => x.url)) : {};
    const filled = [];
    withLock_(() => { const keys = readKeys_(sh); batch.forEach(x => {   // pages read without the lock: find that novel again (keyRow_), still without a cover
      const img = info[x.url] && info[x.url].status === 'ok' ? info[x.url].image : '';
      if (!img) return;
      const at = keyRow_(keys, x.row, x.title, x.url, x.source);
      if (at.error || cellText_(sh.getRange(at.row, 6).getValue()).trim()) return;
      sh.getRange(at.row, 6).setValue(img);
      filled.push({ row: at.row, title: x.title, cover: img });
    }); });
    return json_({ ok: true, filled: filled, tried: batch.length, remaining: todo.length - batch.length });
  }

  // 📖 reading log: one row per chapter you finished (✓ เสร็จ) or bookmarked; the same chapter counts once
  if (action === 'log_list') return json_({ ok: true, items: sgRead_('read_log', RL_COLS) });
  if (action === 'log_read') {
    const title = String(d.title || '').trim();
    if (!title) return json_({ ok: false, error: 'missing title' });
    const chapter = String(d.chapter || '').trim(), url = String(d.url || '').trim();
    const sh = sgSheet_('read_log', RL_COLS);
    const vals = sh.getDataRange().getValues();
    const norm = s => String(s || '').toLowerCase().replace(/\s+/g, '');
    const key = norm(title) + '|' + norm(chapter || url);
    if (chapter || url) for (let i = 1; i < vals.length; i++) {
      if (norm(vals[i][2]) + '|' + norm(vals[i][3] || vals[i][4]) === key) return json_({ ok: true, dup: true });
    }
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(d.date || '')) ? String(d.date) : today_();
    const row = ['l' + Date.now() + Math.floor(Math.random() * 1000), date, title, chapter, url, String(d.via || ''), new Date().toISOString()];
    sh.getRange(sh.getLastRow() + 1, 1, 1, RL_COLS.length).setNumberFormat('@').setValues([row.map(sgText_)]);
    return json_({ ok: true, item: RL_COLS.reduce((o, c, j) => { o[c] = row[j]; return o; }, {}) });
  }
  return null;
}

// ---------------- ✨ novel info from a link (the ＋ add form) ----------------
// Paste a ReadAWrite link (the novel's page /a/… or any chapter /c/…) and Google reads
// the novel's name, cover, synopsis, tags, pen name, category, chapter count and
// whether it has ended — from its page and from ReadAWrite's own search.
const NI_CAT = { 32: 'Lovely Room', 55: 'Party Room', 54: 'Secret Room' };

// HTML → text that keeps line breaks (for the synopsis)
function niText_(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/[​-‍﻿]/g, '')
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
// "ชื่อเรื่อง : นิยาย Boy Love Lovely Room" / "… | ReadAWrite" → "ชื่อเรื่อง"
function niName_(t) {
  return String(t || '').trim()
    .replace(/\s*:\s*นิยาย(?:\s|$).*$/, '')
    .replace(/\s*[|\-–—:•]+\s*(read\s*a\s*write|readawrite)[^|\-–—]*$/i, '').trim();
}
function niNorm_(s) { return String(s || '').toLowerCase().replace(/[^฀-๿a-z0-9]/g, ''); }

// the synopsis block of the page, when it holds more than the short og:description
function niSynopsis_(html) {
  const re = /<(div|p|section|span)[^>]*(?:class|id)=["'][^"']*(?:synopsis|abstract|article-detail|story-detail)[^"']*["'][^>]*>([\s\S]*?)<\/\1>/gi;
  let best = '', m;
  while ((m = re.exec(html))) { const t = niText_(m[2]); if (t.length > best.length) best = t; }
  return best.slice(0, 4000);
}
// tag links on the page (…tag_name=xxx or /tag/xxx)
function niTags_(html) {
  const out = [];
  const add = t => {
    try { t = decodeURIComponent(String(t).replace(/\+/g, ' ')); } catch (e) {}
    t = niText_(t).replace(/^#/, '').trim();
    if (t && t.length <= 40 && out.indexOf(t) < 0 && out.length < 40) out.push(t);
  };
  let m;
  const re1 = /[?&]tag_name=([^"'&#<>]+)/gi;
  while ((m = re1.exec(html))) add(m[1]);
  const re2 = /href=["'][^"']*\/tag\/([^"'\/?#<>]+)/gi;
  while ((m = re2.exec(html))) add(m[1]);
  return out;
}

// ReadAWrite's own search (what the 💡 bookmarklet uses): tags, pen name, chapters, ended
function niApi_(name, id) {
  const p = {
    api_call: 'Search', method_call: 'userSearchArticlesBySearchService', token: '',
    article_name: name, author_name: '', article_synopsis: '', publisher_name: '', category_name: '',
    article_species: 'ALL', article_type: 'ALL', category_id_2: '', tag_name: '', is_end: '', is_yourname: '', is_fanfiction: '',
    sort_by: 'view_count', sort_type: 'DESC', app_id: 'RAW', app_platform: 'WEB', result_per_page: 20,
    more_than_one_chapter: 0, is_user_verified: 0, required_verify: 1, exact_search: 0, page_no: 1
  };
  const body = Object.keys(p).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(p[k]))
    .concat(['CARTOON', 'TOPIC', 'CHAT'].map(x => encodeURIComponent('excluded_article_species[]') + '=' + x)).join('&');
  const res = UrlFetchApp.fetch('https://www.readawrite.com/?action=ajax&ajax=1&ajax_case=CallWrapper', {
    method: 'post', payload: body, muteHttpExceptions: true, followRedirects: true,
    contentType: 'application/x-www-form-urlencoded; charset=UTF-8',
    headers: { 'X-Requested-With': 'XMLHttpRequest', 'Referer': 'https://www.readawrite.com/', 'Origin': 'https://www.readawrite.com',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36', 'Accept-Language': 'th,en;q=0.8' }
  });
  if (res.getResponseCode() !== 200) throw new Error('http_' + res.getResponseCode());
  let j;
  try { j = JSON.parse(res.getContentText('UTF-8')); } catch (e) { throw new Error('not json'); }
  if (!j || !j.status || !j.status.success) throw new Error((j && j.status && j.status.message) || 'no success');
  const list = (j.data && j.data.article_list) || [];
  const want = String(id || '').toLowerCase(), wn = niNorm_(name);
  let hit = list.filter(a => [a.article_guid, a.article_short_guid].some(g => g && String(g).toLowerCase() === want))[0];
  if (!hit) hit = list.filter(a => niNorm_(niText_(a.article_name)) === wn)[0];
  if (!hit) return null;
  const path = hit.article_thumbnail_path ? String(hit.article_thumbnail_path) : '';
  return {
    name: niText_(hit.article_name), author: niText_(hit.author_name),
    category: NI_CAT[parseInt(hit.category_id_v2, 10)] || niText_(hit.category_name_v2 || hit.category_name || ''),
    chapters: parseInt(hit.chapter_count, 10) || 0, end: String(hit.is_end) === '1',
    tags: (hit.tag_list || []).map(t => niText_(t && t.tag_name)).filter(Boolean),
    synopsis: niText_(hit.article_synopsis || ''),
    image: path ? path + 'large.gif?web_' + (hit.thumbnail_edition || '') : ''
  };
}

function novelInfoRouter_(action, d) {
  if (action !== 'novel_info') return null;
  const url = String(d.url || '').trim();
  if (/wattpad\.com|(^|[\/.])w\.tt\//i.test(url)) return json_(wpNovelInfo_(url));
  if (/mebmarket\.com/i.test(url)) return json_(mebNovelInfo_(url));
  if (!/readawrite\.com/i.test(url)) return json_({ ok: false, error: 'ตอนนี้ดึงข้อมูลได้เฉพาะลิงก์ ReadAWrite, Wattpad และ MEB' });
  const src = {};
  let id = (url.match(/readawrite\.com\/a\/([0-9a-z]{6,})/i) || [])[1] || '';
  if (!id) {   // a chapter link → the novel's own page
    const r = ltFetch_([url])[0];
    src.chapter = r ? r.getResponseCode() : 'error';
    if (r && r.getResponseCode() === 200) id = ((ltExtract_(r.getContentText('UTF-8').slice(0, 300000)).parent || '').match(/\/a\/([0-9a-z]+)/i) || [])[1] || '';
  }
  if (!id) return json_({ ok: false, error: 'หาหน้านิยายจากลิงก์นี้ไม่เจอ — ลองใช้ลิงก์หน้าเรื่อง (readawrite.com/a/…)', src: src });
  const novelUrl = 'https://www.readawrite.com/a/' + id;
  const info = { url: novelUrl, id: id, name: '', synopsis: '', image: '', author: '', category: '', chapters: 0, end: null, tags: [] };
  const res = ltFetch_([novelUrl])[0];
  src.page = res ? res.getResponseCode() : 'error';
  if (res && res.getResponseCode() === 200) {
    const html = res.getContentText('UTF-8');
    const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const name = niName_(ltMeta_(html, 'og:title') || (t ? ltDecode_(t[1]) : ''));
    if (name && !ltBlocked_(name)) {
      info.name = name;
      info.image = ltAbs_(ltMeta_(html, 'og:image') || ltMeta_(html, 'twitter:image'), novelUrl);
      const og = niText_(ltMeta_(html, 'og:description') || ltMeta_(html, 'description'));
      const syn = niSynopsis_(html);
      info.synopsis = syn.length > og.replace(/[.…]+$/, '').length ? syn : og;
      info.tags = niTags_(html);
      info.author = niText_(ltMeta_(html, 'author'));
    } else src.page = 'blocked';
  }
  try {
    const a = niApi_(info.name || d.name || '', id);
    src.api = a ? 'ok' : 'not_found';
    if (a) {
      if (!info.name) info.name = a.name;
      if (a.author) info.author = a.author;
      info.category = a.category; info.chapters = a.chapters; info.end = a.end;
      if (a.tags.length) info.tags = a.tags;
      if (!info.image) info.image = a.image;
      if (a.synopsis.replace(/[.…]+$/, '').length > info.synopsis.replace(/[.…]+$/, '').length) info.synopsis = a.synopsis;
    }
  } catch (e) { src.api = 'error: ' + (e && e.message ? e.message : e); }
  if (!info.name) return json_({ ok: false, error: 'ReadAWrite ไม่ให้อ่านหน้านี้ตอนนี้ (' + src.page + ') — ลองใหม่อีกครั้งภายหลัง', src: src });
  return json_({ ok: true, info: info, src: src });
}

// ---------------- 📗 MEB (the book's public page, no login) ----------------
// …/ebook-123-… or …book_id=123 → the book's name, cover, synopsis, tags and writer.
// An 18+ book shows only its name and cover without a login: locked = true.
function mebNovelInfo_(url) {
  const id = (url.match(/(?:\/ebook-|[?&]book_id=)(\d+)/i) || [])[1];
  if (!id) return { ok: false, error: 'ลิงก์ MEB นี้ไม่ใช่หน้าหนังสือ' };
  const page = 'https://www.mebmarket.com/ebook-' + id + '-';
  const res = ltFetch_([page])[0], code = res ? res.getResponseCode() : 'error';
  const html = code === 200 ? res.getContentText('UTF-8') : '';
  // "ชื่อเรื่อง เล่ม 1:: e-book นิยาย โดย นามปากกา"
  const t = ltDecode_((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').match(/^(.+?)\s*::\s*e-?book(?:.*?\sโดย\s+(.*))?/i);
  if (!t) return { ok: false, error: 'MEB ไม่ให้อ่านหน้านี้ตอนนี้ (' + code + ')' };
  const syn = html.match(/id=["']description_listing["'][^>]*>([\s\S]*?)<\/div>/i);
  const tags = html.match(/id=["']wrap_genre_tag["'][^>]*>([\s\S]*?)<\/div>/i);
  return { ok: true, info: {
    site: 'meb', url: page, id: id, name: t[1], author: t[2] || '',
    image: 'https://cdn-local.mebmarket.com/meb/server1/' + id + '/Thumbnail/large.gif',
    synopsis: syn ? niText_(syn[1].replace(/<br\s*\/?>\s*\n/gi, '\n')).slice(0, 4000) : '',
    tags: tags ? niTags_(tags[1]) : [], locked: !syn
  } };
}

// ---------------- 🧡 Wattpad (its public API, no login) ----------------
// A story link (wattpad.com/story/123-…), a chapter link (wattpad.com/456-…) or a share
// link (w.tt/…) → the story's name, cover, synopsis, tags, writer, parts, ended, language;
// a chapter link also gives that part's title (📖 อ่านถึง and chapter names).
const WP_FIELDS = 'id,title,description,cover,tags,user(name),numParts,completed,language(name),url';
const WP_PART_RE = /wattpad\.com\/(\d{6,})(?:[-?\/#]|$)/i;
function wpApi_(path) { return 'https://www.wattpad.com/api/v3/' + path; }
function wpPartApi_(u) { const m = String(u).match(WP_PART_RE); return m ? wpApi_('story_parts/' + m[1] + '?fields=id,title,url,group(' + WP_FIELDS + ')') : ''; }
function wpJson_(res) { try { return JSON.parse(res.getContentText('UTF-8')); } catch (e) { return null; } }
function wpCover_(c) { return String(c || '').replace(/-256-/, '-512-'); }   // a sharper cover
// a w.tt share link → the wattpad.com link it opens
function wpResolve_(url) {
  for (let i = 0; i < 5 && !/^https?:\/\/(www\.)?wattpad\.com\//i.test(url); i++) {
    const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: false, headers: { 'User-Agent': UA_ } });
    const h = r.getHeaders(), loc = h.Location || h.location;
    if (!loc) { const m = r.getContentText().match(/https?:\/\/(?:www\.)?wattpad\.com\/(?:story\/)?\d+[^"'\s<>]*/i); return m ? m[0] : url; }
    url = /^\//.test(loc) ? url.match(/^https?:\/\/[^\/]+/)[0] + loc : loc;
  }
  return url;
}
function wpNovelInfo_(url) {
  url = wpResolve_(url);
  const sid = (url.match(/wattpad\.com\/story\/(\d+)/i) || [])[1];
  if (!sid && !WP_PART_RE.test(url)) return { ok: false, error: 'ลิงก์นี้ยังไม่ใช่หน้าเรื่องหรือตอนบน Wattpad' };
  const res = ltFetch_([sid ? wpApi_('stories/' + sid + '?fields=' + WP_FIELDS) : wpPartApi_(url)])[0];
  const code = res ? res.getResponseCode() : 0, j = res && wpJson_(res), s = j && (sid ? j : j.group);
  if (code === 400 || code === 404) return { ok: false, error: 'ไม่พบเรื่องนี้บน Wattpad' };
  if (code !== 200 || !s || !s.title) return { ok: false, error: 'Wattpad ไม่ตอบตอนนี้ (' + (code || 'error') + ') — ลองใหม่อีกครั้งภายหลัง' };
  return { ok: true, info: { site: 'wattpad', url: String(s.url || ''), id: String(s.id), name: String(s.title).trim(),
    synopsis: String(s.description || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim(), image: wpCover_(s.cover),
    author: (s.user && s.user.name) || '', chapters: s.numParts || 0, end: !!s.completed, tags: s.tags || [],
    language: (s.language && s.language.name) || '', part: sid ? null : { title: String(j.title || '').trim(), url: String(j.url || '') } } };
}

// ---------------- run these by hand from the editor ----------------

// Once: fill in "date added" (column I) for existing novels from their cover's upload time.
// Drive covers → the file's creation date; GitHub covers → the time in the file name.
// Novels without such a cover stay blank (shown as "ไม่ทราบวันที่").
function backfillAddedDates() {
  const sh = getSheet_();
  const last = sh.getLastRow();
  if (last < 2) return;
  if (!sh.getRange(1, 9).getValue()) sh.getRange(1, 9).setValue('added_at');
  const vals = sh.getRange(2, 1, last - 1, 9).getValues();
  let filled = 0, unknown = 0, kept = 0;
  vals.forEach((r, i) => {
    if (!r[0]) return;
    if (r[8]) { kept++; return; }
    const cover = (r[5] || '').toString();
    let d = null;
    const gh = cover.match(/covers\/(\d{13})_/);
    if (gh) d = new Date(Number(gh[1]));
    if (!d) {
      const m = cover.match(/[?&]id=([\w-]{20,})/) || cover.match(/\/d\/([\w-]{20,})/);
      if (m) { try { d = DriveApp.getFileById(m[1]).getDateCreated(); } catch (e) {} }
    }
    if (d) {
      sh.getRange(i + 2, 9).setNumberFormat('@').setValue(Utilities.formatDate(d, ADDED_TZ, 'yyyy-MM-dd'));
      filled++;
    } else unknown++;
  });
  Logger.log('ใส่วันที่จากรูปปกแล้ว ' + filled + ' เรื่อง · มีวันที่อยู่แล้ว ' + kept + ' เรื่อง · ไม่ทราบวันที่ ' + unknown + ' เรื่อง');
}

// 🔒 Run once. Makes the tab "public": columns A–I of the library (title … date added),
// always up to date, WITHOUT the 📖 progress and 📝 note columns. Then publish ONLY this
// tab to the web (File › Share › Publish to web) instead of the library tab.
function makePublicTab() {
  const ss = SpreadsheetApp.getActive(), lib = getSheet_();
  const sh = ss.getSheetByName(PUBLIC_TAB) || ss.insertSheet(PUBLIC_TAB, ss.getNumSheets());
  sh.clear();
  const rows = lib.getMaxRows() + 2000;   // room for the library to grow
  if (sh.getMaxRows() < rows) sh.insertRowsAfter(sh.getMaxRows(), rows - sh.getMaxRows());
  sh.getRange('I:I').setNumberFormat('yyyy-mm-dd');   // date added, as the app reads it
  sh.getRange('A1').setFormula("=ARRAYFORMULA('" + lib.getName().replace(/'/g, "''") + "'!A:I)");
  Logger.log('สร้างแท็บ ' + PUBLIC_TAB + ' แล้ว · gid = ' + sh.getSheetId() + ' (ส่งเลขนี้ให้ Claude)');
}

// The app and the script disagree about the secret (e.g. it was changed in only one place)?
// Put the secret into SECRET at the top of this file, then run this once: it replaces the
// saved one. Afterwards you may set SECRET back to 'PASTE_YOUR_SECRET_HERE'.
function useSecretFromThisFile() {
  if (!SECRET || SECRET === 'PASTE_YOUR_SECRET_HERE') { Logger.log('ใส่รหัสลับใน SECRET ด้านบนก่อน'); return; }
  PropertiesService.getScriptProperties().setProperty('SECRET', SECRET);
  Logger.log('ใช้รหัสลับจากไฟล์นี้แล้ว (' + SECRET.length + ' ตัวอักษร)');
}

// If cover uploads to Drive ever say "not authorized": run this once and click Allow.
function authorizeDrive() {
  const folders = DriveApp.getFoldersByName(IMG_FOLDER);
  const folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(IMG_FOLDER);
  const f = folder.createFile(Utilities.newBlob('ok', 'text/plain', 'auth_test.txt'));
  f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  f.setTrashed(true);
  Logger.log('Drive authorized OK');
}

// Only if you use a GitHub token: run once to allow the script to reach GitHub (log should show 200).
function authorizeGitHub() {
  const res = UrlFetchApp.fetch('https://api.github.com/repos/' + GH_REPO, {
    headers: { Authorization: 'Bearer ' + ghToken_(), Accept: 'application/vnd.github+json', 'User-Agent': 'novel-app' },
    muteHttpExceptions: true
  });
  Logger.log('GitHub auth: ' + res.getResponseCode() + ' (200 = OK)');
}
