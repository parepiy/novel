/* ห้องสมุดนิยาย — ReadAWrite suggestion collector (💡 แนะนำ tab).

   Runs inside a readawrite.com tab, started from the "💡 อัปเดตนิยายแนะนำ"
   bookmarklet (or pasted into DevTools › Console). The app wraps this file
   with a local __NV = { u: <Apps Script URL>, t: <secret> } (older ones: window.__NV).

   Lists: 4 of them, set in the app (⚙️: tags to have, words in the title, tags
   to skip) — all BL, no ดราม่า tag, 10 per list, and never a novel that's
   already in your library. ▶️ opens the app once to read those settings.

   🆕 New chapters: the app also sends your Reading novels; each one is looked
   up on ReadAWrite (by its novel id, else by its exact title) and the chapter
   counts go back to the Sheet, which notices the ones that went up.

   It calls ReadAWrite's own list API from your verified browser session (it
   never bypasses or automates the "ยืนยันตัวตน" check), builds the 3 BL
   lists, merges them with the list + marks saved in your Google Sheet
   (marked novels are dropped, unmarked ones stay — the most-viewed 10 —
   and new ones fill the empty slots up to 10), fetches synopses for the newly added novels, and saves
   the result back to the Sheet. ReadAWrite blocks connections to Google
   from its pages, so normally it hands the data to the app in a new tab
   (postMessage) and the app saves it; downloading a JSON file to upload
   in the app is the last-resort fallback.

   Written with block comments and explicit semicolons only, so it still
   runs if a browser strips newlines from the bookmarklet. */
(async function () {
  var CFG = (typeof __NV !== 'undefined' && __NV) || window.__NV || {};   /* new bookmarklets: a local __NV (not readable by other scripts on the page) */
  var LIMIT = 10;
  var TABS = ['t1', 't2', 't3', 't4'];
  var CATS = [32, 55, 54];
  var CAT_SHORT = { 32: 'Lovely Room', 55: 'Party Room', 54: 'Secret Room' };
  var DRAMA = /ดราม่า|ดรามา/;
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  /* ---- on-page progress panel ---- */
  var old = document.getElementById('nv-collect-box');
  if (old) old.remove();
  var box = document.createElement('div');
  box.id = 'nv-collect-box';
  box.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;width:340px;max-width:calc(100vw - 32px);max-height:60vh;overflow:auto;background:#16211c;color:#e6f0ea;border:1px solid #3fb98f;border-radius:14px;padding:14px 16px;font:14px/1.55 Sarabun,system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.45);text-align:left;';
  box.innerHTML = '<div style="font-weight:700;color:#6fd3ad;margin-bottom:6px;">💡 อัปเดตนิยายแนะนำ</div><div id="nv-log"></div><div id="nv-prog" style="color:#9db3aa;"></div><button id="nv-close" style="margin-top:10px;background:none;border:1px solid #38493f;color:#9db3aa;border-radius:8px;padding:4px 12px;cursor:pointer;font:inherit;">ปิด</button>';
  document.body.appendChild(box);
  box.querySelector('#nv-close').onclick = function () { box.remove(); };
  var logEl = box.querySelector('#nv-log');
  var progEl = box.querySelector('#nv-prog');
  function log(msg, color) {
    console.log('[นิยายแนะนำ] ' + msg);
    var d = document.createElement('div');
    d.textContent = msg;
    if (color) d.style.color = color;
    logEl.appendChild(d);
    box.scrollTop = box.scrollHeight;
  }
  function progress(msg) { progEl.textContent = msg ? '⏳ ' + msg : ''; }

  if (!/(^|\.)readawrite\.com$/.test(location.hostname)) {
    log('⚠️ เปิดหน้าเว็บ readawrite.com ก่อน แล้วกดบุ๊กมาร์กนี้อีกครั้ง', '#f0a94d');
    return;
  }

  /* ---- ReadAWrite API (same-origin, jQuery-style key[] arrays, empty arrays omitted) ---- */
  async function api(data, field) {
    var body = new URLSearchParams();
    Object.keys(data).forEach(function (k) {
      var v = data[k];
      if (Array.isArray(v)) v.forEach(function (x) { body.append(k + '[]', x); });
      else body.append(k, v);
    });
    var res = await fetch('/?action=ajax&ajax=1&ajax_case=CallWrapper', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
      body: body.toString()
    });
    var text = await res.text();
    var j;
    try { j = JSON.parse(text); }
    catch (e) {
      var err = new Error('ReadAWrite ไม่ได้ตอบเป็นข้อมูล — ถ้าขึ้นหน้า "ยืนยันตัวตน" ให้รีเฟรชหน้า กดยืนยันเอง แล้วกดบุ๊กมาร์กอีกครั้ง');
      err.fatal = true;
      throw err;
    }
    if (!j || !j.status || !j.status.success) throw new Error((j && j.status && j.status.message) || 'API ไม่สำเร็จ');
    return (j.data && j.data[field || 'article_list']) || [];
  }

  /* ---- text helpers ---- */
  var ta = document.createElement('textarea');
  function decode(s) { ta.innerHTML = String(s == null ? '' : s); return ta.value; }
  function clean(s) { return decode(s).replace(/[​-‍﻿]/g, '').replace(/\s+/g, ' ').trim(); }
  function cleanSyn(s) {
    var t = clean(s).replace(/&[a-z#0-9]*$/i, '').trim();
    if (t.length <= 2) return '';
    if (t.length >= 95) t = t.replace(/[.…]+$/, '') + '…';
    return t;
  }
  function normName(s) {
    return String(s || '').toLowerCase()
      .replace(/[\(\[\{（【「『<][^\)\]\}）】」』>]*[\)\]\}）】」』>]/g, '')
      .replace(/[^\p{L}\p{M}\p{N}]/gu, '');
  }

  function norm(a) {
    var lg = String(a.article_guid || '');
    var sg = String(a.article_short_guid || '');
    var path = a.article_thumbnail_path ? String(a.article_thumbnail_path) : '';
    return {
      guid: lg || sg,
      uid: sg || lg,
      name: clean(a.article_name),
      author: clean(a.author_name),
      catId: parseInt(a.category_id_v2, 10) || 0,
      ch: parseInt(a.chapter_count, 10) || 0,
      views: parseInt(a.view_count, 10) || 0,
      hearts: parseInt(a.rating_count, 10) || 0,
      end: String(a.is_end) === '1' ? 1 : 0,
      thumb: path ? path + 'large.gif?web_' + (a.thumbnail_edition || '') : '',
      allTags: (a.tag_list || []).map(function (t) { return clean(t && t.tag_name); }).filter(Boolean)
    };
  }

  function okBase(it) {
    return !!it.guid && CATS.indexOf(it.catId) >= 0 && !it.allTags.some(function (t) { return DRAMA.test(t); });
  }
  /* the list settings — same rules as the app: "a, b/c" = a, and b or c */
  var LISTS = [];
  function words(s) { return String(s || '').split(/[,，\/]/).map(function (t) { return t.trim(); }).filter(Boolean); }
  function groups(l) { return String(l.tags || '').split(/[,，]/).map(words).filter(function (g) { return g.length; }); }
  function fits(name, tags, l) {
    var has = function (w) { return tags.some(function (t) { return t.indexOf(w) >= 0; }); };
    return groups(l).every(function (g) { return g.some(has); }) && !words(l.not).some(has) &&
      (!l.title || String(name).toLowerCase().indexOf(l.title.toLowerCase()) >= 0);
  }

  /* highlight the tags the list asked for, then a few others */
  function pickTags(it, l) {
    var hl = [];
    groups(l).forEach(function (g) {
      var hit = it.allTags.find(function (t) { return g.some(function (w) { return t.indexOf(w) >= 0; }); });
      if (hit && hl.indexOf(hit) < 0) hl.push(hit);
    });
    var other = [];
    it.allTags.forEach(function (t) {
      if (hl.length + other.length >= 7 || hl.indexOf(t) >= 0 || other.indexOf(t) >= 0 || t.charAt(0) === '#' || t.length > 28) return;
      other.push(t);
    });
    return { hl: hl, tags: other };
  }

  function buildPool(raw, tab, l) {
    var map = {};
    raw.map(norm).forEach(function (it) {
      if (!okBase(it) || !fits(it.name, it.allTags, l)) return;
      var prev = map[it.guid];
      if (!prev || it.views > prev.views) map[it.guid] = it;
    });
    return Object.keys(map).map(function (k) { return map[k]; })
      .sort(function (a, b) { return b.views - a.views; })
      .map(function (it) {
        var t = pickTags(it, l);
        return {
          tab: tab, guid: it.guid, uid: it.uid, name: it.name, author: it.author,
          cat: CAT_SHORT[it.catId] || '', ch: it.ch, views: it.views, hearts: it.hearts,
          end: it.end, thumb: it.thumb, tags: t.tags, hl: t.hl, syn: '', is_new: 0
        };
      });
  }

  /* ---- fetching ---- */
  async function safeApi(label, data, field) {
    try { return await api(data, field); }
    catch (e) {
      if (e.fatal) throw e;
      log('⚠️ ' + label + ': ' + e.message, '#f0a94d');
      return null;
    }
  }

  /* search by words in the title, or by a tag name */
  async function searchPages(label, title, tag) {
    var out = [];
    for (var p = 1; p <= 12; p++) {
      progress(label + ' · ค้นหา หน้า ' + p);
      var list = await safeApi(label + ' หน้า ' + p, {
        api_call: 'Search', method_call: 'userSearchArticlesBySearchService', token: '',
        article_name: title, author_name: '', article_synopsis: '', publisher_name: '', category_name: '',
        article_species: 'ALL', article_type: 'ALL', category_id_2: '', tag_name: tag,
        is_end: '', is_yourname: '', is_fanfiction: 0,
        excluded_article_species: ['CARTOON', 'TOPIC', 'CHAT'],
        sort_by: 'view_count', sort_type: 'DESC', app_id: 'RAW', app_platform: 'WEB',
        result_per_page: 50, more_than_one_chapter: 0, is_user_verified: 0, required_verify: 1,
        exact_search: 0, page_no: p
      });
      if (!list) break;
      out = out.concat(list);
      if (list.length < 50) break;
      await sleep(250);
    }
    return out;
  }

  /* one tag word: every ReadAWrite tag whose name contains it, listed per BL
     category, plus a search by that name. Shared between lists that reuse it. */
  var tagCache = {};
  async function fetchTag(label, word) {
    if (tagCache[word]) return tagCache[word];
    progress(label + ' · ค้นหาแท็ก "' + word + '"');
    var found = await safeApi('ค้นหาแท็ก ' + word, {
      api_call: 'Search', method_call: 'userSearchTagNameAutoCompleteBySearchService',
      app_id: 'RAW', app_platform: 'WEB', tag_name: word,
      sort_by: 'article_count', sort_type: 'desc', result_per_page: 20, page_no: 1
    }, 'tag_list') || [];
    var specs = [];
    var seen = {};
    found.forEach(function (t) {
      if (clean(t && t.tag_name).indexOf(word) < 0) return;
      var id = String(t.tag_id || '');
      var g = String(t.tag_group_id || '');
      if (g && g !== '0') { if (!seen['g' + g]) { seen['g' + g] = 1; specs.push({ g: [g] }); } }
      else if (id && !seen['t' + id]) { seen['t' + id] = 1; specs.push({ t: [id] }); }
    });
    specs = specs.slice(0, 8);
    var raw = specs.length ? await fetchTagLists(label + ' แท็ก ' + word, specs) : [];
    raw = raw.concat(await searchPages(label + ' แท็ก ' + word, '', word));
    tagCache[word] = { specs: specs, raw: raw };
    return tagCache[word];
  }

  async function fetchList(label, l) {
    if (l.title) return searchPages(label + ' ชื่อเรื่อง "' + l.title + '"', l.title, '');
    var gs = groups(l);
    var raw = [];
    var first = [];
    for (var i = 0; i < gs.length; i++) {
      var specs = [];
      for (var j = 0; j < gs[i].length; j++) {
        var r = await fetchTag(label, gs[i][j]);
        raw = raw.concat(r.raw);
        if (r.specs[0]) specs.push(r.specs[0]);
      }
      first.push(specs);
    }
    /* novels having the first two tags together (they may be far down each single list) */
    if (first.length > 1) {
      var both = [];
      first[0].forEach(function (a) {
        first[1].forEach(function (b) { both.push({ g: (a.g || []).concat(b.g || []), t: (a.t || []).concat(b.t || []) }); });
      });
      raw = raw.concat(await fetchTagLists(label + ' แท็กคู่', both.slice(0, 4)));
    }
    return raw;
  }

  async function fetchTagLists(label, specs) {
    var out = [];
    for (var c = 0; c < CATS.length; c++) {
      for (var s = 0; s < specs.length; s++) {
        for (var p = 1; p <= 5; p++) {
          progress(label + ' · หมวด ' + CATS[c] + ' · ชุด ' + (s + 1) + '/' + specs.length + ' · หน้า ' + p);
          var list = await safeApi(label + ' หมวด ' + CATS[c], {
            api_call: 'Article', method_call: 'userListArticle',
            article_species: '', article_type: '', category_id: CATS[c], category_version: 2,
            is_end: '', is_yourname: '', is_fanfiction: '', page_cache: '',
            tag_group_id_list: specs[s].g || [], tag_id_list: specs[s].t || [],
            result_per_page: 50, is_user_verified: 0, required_verify: 1,
            page_no: p, sort_by: 'view_count'
          });
          if (!list) break;
          out = out.concat(list);
          if (list.length < 50) break;
          await sleep(200);
        }
      }
    }
    return out;
  }

  /* 🆕 chapter counts for your Reading novels: [{ title, aid }] → [{ title, aid, chapters, end, found, updated }] */
  function cleanQuery(t) {
    return String(t || '').replace(/[\(\[\{（【「『<][^\)\]\}）】」』>]*[\)\]\}）】」』>]/g, ' ').replace(/#\S+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  async function checkChapters(watch) {
    var out = [];
    for (var i = 0; i < (watch || []).length; i++) {
      var w = watch[i];
      progress('🆕 ตรวจตอนใหม่ ' + (i + 1) + '/' + watch.length + ': ' + w.title);
      var list = await safeApi('ค้นหา ' + w.title, {
        api_call: 'Search', method_call: 'userSearchArticlesBySearchService', token: '',
        article_name: cleanQuery(w.title), author_name: '', article_synopsis: '', publisher_name: '', category_name: '',
        article_species: 'ALL', article_type: 'ALL', category_id_2: '', tag_name: '',
        is_end: '', is_yourname: '', is_fanfiction: '',
        excluded_article_species: ['CARTOON', 'TOPIC', 'CHAT'],
        sort_by: 'view_count', sort_type: 'DESC', app_id: 'RAW', app_platform: 'WEB',
        result_per_page: 20, more_than_one_chapter: 0, is_user_verified: 0, required_verify: 1,
        exact_search: 0, page_no: 1
      }) || [];
      var want = normName(w.title);
      var aid = String(w.aid || '').toLowerCase();
      var hit = null;
      for (var k = 0; k < list.length && !hit; k++) {
        var a = list[k];
        var g = String(a.article_guid || '').toLowerCase(), sg = String(a.article_short_guid || '').toLowerCase();
        if (aid && (g === aid || sg === aid)) hit = a;
      }
      for (var k2 = 0; k2 < list.length && !hit; k2++) if (normName(clean(list[k2].article_name)) === want) hit = list[k2];
      if (hit) {
        out.push({
          title: w.title, aid: String(hit.article_guid || hit.article_short_guid || w.aid || ''),
          chapters: parseInt(hit.chapter_count, 10) || 0, end: String(hit.is_end) === '1' ? 1 : 0, found: 1,
          updated: String(hit.last_chapter_date || hit.article_update_date || hit.update_date || hit.last_update_date || hit.chapter_update_date || '')
        });
      } else out.push({ title: w.title, aid: w.aid || '', chapters: 0, end: 0, found: 0, updated: '' });
      await sleep(200);
    }
    var found = out.filter(function (x) { return x.found; }).length;
    if (out.length) log('🆕 ตรวจตอนใหม่ ' + out.length + ' เรื่อง (เจอใน ReadAWrite ' + found + ' เรื่อง)');
    return out;
  }

  async function fetchSyn(items) {
    var need = items.filter(function (x) { return !x.syn; });
    for (var i = 0; i < need.length; i += 5) {
      progress('📝 ดึงเรื่องย่อ ' + Math.min(i + 5, need.length) + '/' + need.length);
      await Promise.all(need.slice(i, i + 5).map(async function (x) {
        try {
          var r = await fetch('/a/' + encodeURIComponent(x.uid || x.guid), { credentials: 'same-origin' });
          var html = await r.text();
          var doc = new DOMParser().parseFromString(html, 'text/html');
          var m = doc.querySelector('meta[property="og:description"]') || doc.querySelector('meta[name="description"]');
          x.syn = cleanSyn(m ? m.getAttribute('content') : '');
        } catch (e) { x.syn = ''; }
      }));
      await sleep(400);
    }
  }

  /* ---- merge with saved list + marks (same rules as the app) ---- */
  function fromRow(o) {
    return {
      tab: String(o.tab || ''), guid: String(o.guid || ''), uid: String(o.uid || ''),
      name: String(o.name || ''), author: String(o.author || ''), cat: String(o.cat || ''),
      ch: parseInt(o.ch, 10) || 0, views: parseInt(o.views, 10) || 0, hearts: parseInt(o.hearts, 10) || 0,
      end: String(o.end) === '1' ? 1 : 0, thumb: String(o.thumb || ''),
      tags: Array.isArray(o.tags) ? o.tags : String(o.tags || '').split('|').filter(Boolean),
      hl: Array.isArray(o.hl) ? o.hl : String(o.hl || '').split('|').filter(Boolean),
      syn: String(o.syn || ''), is_new: String(o.is_new) === '1' ? 1 : 0
    };
  }
  function toRow(x) {
    var o = Object.assign({}, x);
    o.tags = (x.tags || []).join('|');
    o.hl = (x.hl || []).join('|');
    return o;
  }
  function markMap(marks) {
    var m = {};
    (marks || []).forEach(function (r) {
      if (!r || !r.mark) return;
      if (r.guid) m[String(r.guid)] = r.mark;
      if (r.uid) m[String(r.uid)] = r.mark;
      var n = normName(r.name);
      if (n) m['n:' + n] = r.mark;
    });
    return m;
  }
  function markOf(m, x) {
    return m[String(x.guid)] || (x.uid && m[String(x.uid)]) || m['n:' + normName(x.name)] || '';
  }
  /* your library (title + link) → is this suggestion already in it?
     Same rule as the app: the ReadAWrite novel id in the link, or (almost) the same title. */
  function libIndex(lib) {
    return (lib || []).map(function (b) { return { n: normName(b.t || b.title), u: String(b.u || b.url || '').toLowerCase() }; });
  }
  function inLib(idx, x) {
    var ids = [x.guid, x.uid].filter(function (id) { return id && String(id).length >= 5; })
      .map(function (id) { return '/a/' + String(id).toLowerCase(); });
    var n = normName(x.name);
    return idx.some(function (b) {
      if (b.u.indexOf('readawrite') >= 0 && ids.some(function (id) { return b.u.indexOf(id) >= 0; })) return true;
      if (!n || !b.n) return false;
      return b.n === n || (Math.min(b.n.length, n.length) >= 6 && (b.n.indexOf(n) >= 0 || n.indexOf(b.n) >= 0));
    });
  }
  /* an old novel stays only if it still matches the list's settings */
  function merge(current, pools, marks, lib) {
    var mk = markMap(marks);
    var li = libIndex(lib);
    var hadPrev = current.length > 0;
    var out = [];
    var added = 0;
    TABS.forEach(function (tab, n) {
      var pool = pools[tab] || [];
      var byGuid = {};
      pool.forEach(function (x) { byGuid[x.guid] = x; });
      var keep = [];
      var have = {};
      current.filter(function (x) { return x.tab === tab && !markOf(mk, x) && !inLib(li, x) && (byGuid[x.guid] || fits(x.name, x.hl.concat(x.tags), LISTS[n])); }).forEach(function (x) {
        if (have[x.guid]) return;
        var fresh = byGuid[x.guid];
        var item = fresh ? Object.assign({}, fresh, { syn: x.syn || fresh.syn || '', is_new: 0 }) : Object.assign({}, x, { is_new: 0 });
        have[x.guid] = 1;
        keep.push(item);
      });
      /* lists used to hold 20: keep only the 10 most-viewed unmarked ones */
      keep.sort(function (a, b) { return (b.views || 0) - (a.views || 0); });
      keep = keep.slice(0, LIMIT);
      for (var i = 0; i < pool.length && keep.length < LIMIT; i++) {
        var c = pool[i];
        if (have[c.guid] || markOf(mk, c) || inLib(li, c)) continue;
        have[c.guid] = 1;
        keep.push(Object.assign({}, c, { is_new: hadPrev ? 1 : 0 }));
        if (hadPrev) added++;
      }
      keep.sort(function (a, b) { return (b.views || 0) - (a.views || 0); });
      out = out.concat(keep);
    });
    return { list: out, added: added };
  }

  async function gas(payload) {
    payload.token = CFG.t;
    var res = await fetch(CFG.u, { method: 'POST', body: JSON.stringify(payload) });
    var j = await res.json();
    if (!j || !j.ok) throw new Error((j && j.error) || 'Google Sheet ตอบกลับผิดพลาด');
    return j;
  }

  function btn(label, primary) {
    var b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'font:inherit;cursor:pointer;border-radius:9px;padding:7px 14px;' +
      (primary ? 'background:#3fb98f;color:#0f1613;border:none;font-weight:700;' : 'background:none;color:#9db3aa;border:1px solid #38493f;');
    return b;
  }

  /* Fallback 1: download the pool as a file to upload in the app. */
  async function downloadPools(pools) {
    var trimmed = {};
    var first = [];
    TABS.forEach(function (k) { trimmed[k] = (pools[k] || []).slice(0, 60); first = first.concat(trimmed[k].slice(0, 15)); });
    await fetchSyn(first);
    progress('');
    var day = new Date().toISOString().slice(0, 10);
    download({ kind: 'novel-suggest-pool', generated_at: new Date().toISOString(), pools: trimmed }, 'novel-suggest_' + day + '.json');
    log('📥 ดาวน์โหลดไฟล์แล้ว → เปิดแอป › 💡 แนะนำ › 🔄 อัปเดตรายการ › อัปโหลดไฟล์', '#6fd3ad');
  }

  /* Handoff: ReadAWrite's security policy blocks connections to Google from
     its pages, so open the app in a new tab and pass the data with
     postMessage (not affected by that policy). The app loads the saved list +
     marks and sends them here; this tab merges, fetches synopses for the new
     novels (only possible on readawrite.com) and sends the final list back
     for the app to save. */
  function offerHandoff(pools) {
    var appUrl = (CFG.a || 'https://parepiy.github.io/novel/').split('#')[0];
    var appOrigin = new URL(appUrl, location.href).origin;
    log('เก็บข้อมูลเสร็จแล้ว — กด “ส่งเข้าแอป” เพื่อบันทึก', '#6fd3ad');
    var row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin:8px 0 2px;';
    var send = btn('📤 ส่งเข้าแอป', true);
    var dl = btn('📥 ดาวน์โหลดไฟล์แทน', false);
    row.appendChild(send);
    row.appendChild(dl);
    logEl.appendChild(row);
    dl.onclick = function () { dl.disabled = true; downloadPools(pools); };
    send.onclick = function () {
      var working = false;
      function onMsg(ev) {
        if (ev.origin !== appOrigin || !ev.data || typeof ev.data !== 'object') return;
        var m = ev.data;
        var reply = function (msg) { ev.source.postMessage(msg, appOrigin); };
        if (m.type === 'nv-ready') {
          reply({ type: 'nv-hello', u: CFG.u || '', t: CFG.t || '' });
        } else if (m.type === 'nv-state' && !working) {
          working = true;
          (async function () {
            try {
              var res = merge((m.list || []).map(fromRow), pools, m.marks || [], m.lib || []);
              await fetchSyn(res.list);
              var chapters = await checkChapters(m.watch || []);
              progress('💾 แอปกำลังบันทึก…');
              reply({ type: 'nv-save', list: res.list.map(toRow), added: res.added, updated_at: new Date().toISOString(), chapters: chapters });
            } catch (e) {
              working = false;
              progress('');
              log('❌ ' + e.message, '#f28b82');
              reply({ type: 'nv-abort', error: e.message });
            }
          })();
        } else if (m.type === 'nv-done') {
          window.removeEventListener('message', onMsg);
          progress('');
          log('✅ อัปเดตแล้ว! ' + (m.added ? 'เพิ่มเรื่องใหม่ ' + m.added + ' เรื่อง' : 'รายการพร้อมแล้ว') + ' — กลับไปที่แอป › 💡 แนะนำ รายการจะโหลดใหม่เอง (แท็บแอปที่เพิ่งเปิดปิดได้)', '#6fd3ad');
        } else if (m.type === 'nv-error') {
          window.removeEventListener('message', onMsg);
          progress('');
          send.disabled = false;
          log('❌ แอปบันทึกไม่ได้: ' + m.error + ' — ลองอีกครั้ง หรือกด “ดาวน์โหลดไฟล์แทน”', '#f28b82');
        }
      }
      window.addEventListener('message', onMsg);
      var w = window.open(appUrl + '#sg-bridge', 'nv_bridge');
      if (!w) {
        window.removeEventListener('message', onMsg);
        log('เปิดแท็บแอปไม่ได้ (ป๊อปอัปถูกบล็อก) — กด “ดาวน์โหลดไฟล์แทน”', '#f0a94d');
        return;
      }
      send.disabled = true;
      log('เปิดแอปในแท็บใหม่แล้ว — กำลังส่งข้อมูล อย่าปิดแท็บนี้');
    };
  }

  /* open the app once, take the list settings from it, close it again */
  function appLists() {
    var appUrl = (CFG.a || 'https://parepiy.github.io/novel/').split('#')[0];
    var appOrigin = new URL(appUrl, location.href).origin;
    return new Promise(function (resolve) {
      var w = null;
      var timer = null;
      function done(v) {
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        if (w) w.close();
        resolve(v);
      }
      function onMsg(ev) {
        if (ev.origin !== appOrigin || !ev.data || typeof ev.data !== 'object') return;
        if (ev.data.type === 'nv-ready') ev.source.postMessage({ type: 'nv-hello', want: 'lists', u: CFG.u || '', t: CFG.t || '' }, appOrigin);
        else if (ev.data.type === 'nv-lists') done(ev.data.lists);
      }
      window.addEventListener('message', onMsg);
      w = window.open(appUrl + '#sg-bridge', 'nv_bridge');
      if (!w) { done(null); return; }
      timer = setTimeout(function () { done(null); }, 40000);
    });
  }

  /* ▶️ (a tap, so the app tab may open) → the lists from the Sheet, else from the app,
     else the ones saved inside this bookmark */
  async function getLists() {
    if (CFG.u && CFG.t) {
      try { var s = await gas({ action: 'sg_state' }); if (s.lists) return s.lists; } catch (e) {}
    }
    var go = btn('▶️ เริ่มดึง', true);
    logEl.appendChild(go);
    var v = await new Promise(function (resolve) {
      go.onclick = function () { go.remove(); progress('⚙️ อ่านการตั้งค่าลิสต์จากแอป…'); resolve(appLists()); };
    });
    progress('');
    if (v) return v;
    if (CFG.l) { log('⚠️ อ่านการตั้งค่าจากแอปไม่ได้ — ใช้ค่าที่อยู่ในบุ๊กมาร์กนี้', '#f0a94d'); return CFG.l; }
    throw new Error('อ่านการตั้งค่าลิสต์ไม่ได้ — สร้างบุ๊กมาร์กใหม่จากแอป (💡 แนะนำ › 🔄 อัปเดต)');
  }

  function download(obj, name) {
    var blob = new Blob([JSON.stringify(obj)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }

  /* ---- main ---- */
  try {
    LISTS = await getLists();
    log('เริ่มเก็บข้อมูลจาก ReadAWrite… ใช้เวลาประมาณ 2–5 นาที อย่าปิดแท็บนี้');
    var pools = {};
    for (var n = 0; n < TABS.length; n++) {
      var label = '①②③④'.charAt(n) + ' ' + LISTS[n].name;
      pools[TABS[n]] = buildPool(await fetchList(label, LISTS[n]), TABS[n], LISTS[n]);
      log(label + ': พบ ' + pools[TABS[n]].length + ' เรื่อง');
    }
    if (TABS.every(function (k) { return !pools[k].length; })) throw new Error('ไม่พบข้อมูลเลย — ตรวจการตั้งค่าลิสต์ หรือ API อาจเปลี่ยน');

    var state = null;
    if (CFG.u && CFG.t) {
      progress('🔗 เชื่อมต่อ Google Sheet…');
      try { state = await gas({ action: 'sg_state' }); }
      catch (e) { console.log('[นิยายแนะนำ] direct Sheet access blocked on this page (' + e.message + ') — using the app handoff'); }
    }

    if (state) {
      var lib = [];
      try { lib = (await gas({ action: 'list' })).books || []; } catch (e) {}
      var res = merge((state.list || []).map(fromRow), pools, state.marks || [], lib);
      await fetchSyn(res.list);
      /* Reading novels from ReadAWrite (source RAW or a readawrite link) */
      var watch = lib.filter(function (b) {
        return /^(reading|กำลังอ่าน)$/i.test(String(b.status || '').trim()) &&
          (String(b.source || '').trim() === 'raw' || /readawrite/i.test(b.url || ''));
      }).map(function (b) {
        var m2 = String(b.url || '').match(/readawrite\.com\/a\/([0-9a-z]+)/i);
        return { title: String(b.title || '').trim(), aid: m2 ? m2[1] : '' };
      });
      var chapters = await checkChapters(watch);
      progress('💾 กำลังบันทึกลง Google Sheet…');
      await gas({ action: 'sg_save', list: res.list.map(toRow), updated_at: new Date().toISOString() });
      if (chapters.length) { try { await gas({ action: 'cw_save', items: chapters, app_url: CFG.a || '' }); } catch (e) { log('⚠️ บันทึกตอนใหม่ไม่ได้: ' + e.message, '#f0a94d'); } }
      progress('');
      log('✅ อัปเดตแล้ว! ' + (res.added ? 'เพิ่มเรื่องใหม่ ' + res.added + ' เรื่อง' : 'รายการพร้อมแล้ว') + ' — เปิดแอป › 💡 แนะนำ แล้วกดโหลดใหม่', '#6fd3ad');
    } else {
      progress('');
      offerHandoff(pools);
    }
  } catch (e) {
    progress('');
    log('❌ ' + e.message, '#f28b82');
  }
})();
