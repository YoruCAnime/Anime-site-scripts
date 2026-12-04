// ==UserScript==
// @name         MAL DMs
// @namespace    yoruc.mal.dms
// @author       YoruC
// @version      1.3.0
// @updateURL    https://raw.githubusercontent.com/YoruCAnime/mal/main/myanimelist/mal-dms.user.js
// @downloadURL  https://raw.githubusercontent.com/YoruCAnime/mal/main/myanimelist/mal-dms.user.js
// @description  Your MyAnimeList private messages as chats: one conversation per friend, a chat button bottom right, a red number for new ones, live chat between two plugins, stickers (Waguri, Doro, Spice and Wolf, SNAFU, Yui), GIF search, pictures, spoilers, links, YouTube, live preview. AniList codes (img( ), youtube( ), ~! !~) are turned into MAL's own.
// @match        https://myanimelist.net/*
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM_notification
// @connect      tenor.com
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';
  if (window.top !== window.self) return;            // never inside our own hidden send frame
  if (document.getElementById('mdm-fab')) return;
  const VERSION = '1.3.0';                           // the same as @version above
  const RAW = 'https://raw.githubusercontent.com/YoruCAnime/mal/main/myanimelist/mal-dms.user.js';

  // ---- settings ---------------------------------------------------------------
  const SHOW_LAST = 15;        // newest messages shown when a chat opens
  const OLDER_STEP = 20;       // how many more each "Show older" shows
  const COOLDOWN = 31000;      // MAL lets you send one message every 30 s
  const POLL_OPEN = 20000;     // inbox check while the panel is open
  const POLL_BG = 20000;       // inbox check while it is closed (one MAL tab checks, also in the background)
  const GAP = 350;             // pause between two requests to MAL
  const FIRST_PAGES = 5;       // inbox / sent pages read on the first start (20 messages each)
  const KEEP_BODIES = 400;     // full messages remembered for instant opening
  const BASE = '/mymessages.php';

  // ---- small helpers ----------------------------------------------------------
  // 1.3.0: a full storage no longer loses things quietly: the plugin's own caches (whole messages, live copies) make
  // room first; the chat list settings also go into a backup copy (IndexedDB) that start-up restores after a wipe
  const BACKUP_RE = /^(extra|hidden|hiddenAt|pins|subjects|opts|told|avatars|sounds|recentStk|recentEmoji|lsave|lkeysend|lseen|lheard|lk:.*|lkid:.*|liveoff:.*|la:.*)$/;
  const store = {
    get(k, d) { try { const v = localStorage.getItem('mdm:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) {
      const s = JSON.stringify(v);
      for (let n = 0; n < 3; n++) {
        try { localStorage.setItem('mdm:' + k, s); if (BACKUP_RE.test(k)) backupSoon(); return true; }
        catch (e) { if (!makeRoom(n)) break; }
      }
      return false;
    },
    del(k) { try { localStorage.removeItem('mdm:' + k); if (BACKUP_RE.test(k)) backupSoon(); } catch (e) {} },
  };
  function makeRoom(step) {                          // 0: half the remembered whole messages, 1: all of them + live caches
    try {
      if (step === 0) {
        const b = JSON.parse(localStorage.getItem('mdm:bodies') || '{}'), ids = Object.keys(b).map(Number).sort((x, y) => y - x);
        if (!ids.length) return true;
        ids.slice(Math.floor(ids.length / 2)).forEach(i => delete b[i]);
        localStorage.setItem('mdm:bodies', JSON.stringify(b));
        return true;
      }
      localStorage.removeItem('mdm:bodies');
      for (let i = localStorage.length - 1; i >= 0; i--) { const key = localStorage.key(i); if (/^mdm:(lm:|draftsOld)/.test(key)) localStorage.removeItem(key); }
      return step < 2;
    } catch (e) { return false; }
  }
  function backupDb(mode, job) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('mdm-backup', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('kv', { keyPath: 'id' });
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const d = open.result, tx = d.transaction('kv', mode), q = job(tx.objectStore('kv'));
        tx.oncomplete = () => { d.close(); resolve(q.result); };
        tx.onerror = tx.onabort = () => { d.close(); reject(tx.error); };
      };
    });
  }
  let backupReady = false, backupTimer = 0;
  function backupSoon() {
    if (!backupReady) return;                        // not before start-up has looked at the old copy
    clearTimeout(backupTimer);
    backupTimer = setTimeout(() => {
      const data = {};
      try { for (let i = 0; i < localStorage.length; i++) { const key = localStorage.key(i); if (key.startsWith('mdm:') && BACKUP_RE.test(key.slice(4))) data[key.slice(4)] = localStorage.getItem(key); } } catch (e) { return; }
      backupDb('readwrite', st => st.put({ id: 'keys', at: Date.now(), me, data })).catch(() => {});
    }, 1500);
  }
  // after a wipe (no saved messages at all): put back what the copy holds, only for the same MAL account
  async function restoreBackup() {
    try {
      if (store.get('db', null)) return false;
      const rec = await backupDb('readonly', st => st.get('keys'));
      if (!rec || !rec.data || !me || rec.me !== me) return false;
      let n = 0;
      for (const [k, v] of Object.entries(rec.data)) if (BACKUP_RE.test(k) && localStorage.getItem('mdm:' + k) == null) { try { localStorage.setItem('mdm:' + k, v); n++; } catch (e) {} }
      return n > 0;
    } catch (e) { return false; }
  }
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const lower = s => String(s || '').toLowerCase();
  const baseSubj = s => String(s || '').replace(/^(\s*re:\s*)+/i, '').trim();

  // one request to MAL at a time, with a small pause in between
  let chain = Promise.resolve();
  function malGet(url) {
    const run = async () => {
      let r, n = 0;
      for (;;) {
        try { r = await fetch(url, { credentials: 'same-origin' }); break; }
        catch (e) { if (++n > 2) throw new Error('MAL did not answer. Trying again by itself.'); await sleep(1500 * n); }
      }
      if (!r.ok) throw new Error('MAL answered ' + r.status);
      const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
      await sleep(GAP);
      return doc;
    };
    const p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  }

  // ---- reading MAL's pages ----------------------------------------------------
  const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  function parseDate(txt, now) {
    txt = String(txt || '').trim(); now = now || Date.now();
    let m = /(\d+)\s+(second|minute|hour|day)s?\s+ago/i.exec(txt);
    if (m) return { t: now - m[1] * { second: 1e3, minute: 6e4, hour: 36e5, day: 864e5 }[m[2].toLowerCase()], exact: /second|minute/i.test(m[2]) };
    const clock = (h, mi, ap) => { h = +h % 12; if (/pm/i.test(ap)) h += 12; return [h, +mi]; };
    m = /^(today|yesterday),?\s+(\d+):(\d+)\s*(am|pm)/i.exec(txt);
    if (m) { const d = new Date(now); if (/yes/i.test(m[1])) d.setDate(d.getDate() - 1); const [h, mi] = clock(m[2], m[3], m[4]); d.setHours(h, mi, 0, 0); return { t: +d, exact: true }; }
    m = /^([a-z]{3})[a-z]*\s+(\d+),\s*(?:(\d{4}),?\s+)?(\d+):(\d+)\s*(am|pm)/i.exec(txt);
    if (m && lower(m[1]) in MONTHS) {
      const [h, mi] = clock(m[4], m[5], m[6]);
      const d = new Date(m[3] ? +m[3] : new Date(now).getFullYear(), MONTHS[lower(m[1])], +m[2], h, mi);
      if (!m[3] && +d > now + 864e5) d.setFullYear(d.getFullYear() - 1);
      return { t: +d, exact: true };
    }
    const t = Date.parse(txt);
    return { t: isNaN(t) ? 0 : t, exact: !isNaN(t) };
  }

  function parseList(doc, mine) {
    const now = Date.now();
    return [...doc.querySelectorAll('.message[id^="message_"]')].map(r => {
      const a = r.querySelector('.mym_user a'), sl = r.querySelector('.subject-link');
      const span = sl && sl.querySelector('.text');
      const prev = span ? span.textContent.trim() : '';
      let subj = sl ? sl.textContent : '';
      if (span) { const i = subj.lastIndexOf(span.textContent); if (i >= 0) subj = subj.slice(0, i); }
      const rep = r.querySelector('.mym_actions a[href*="replyid"]');
      const d = parseDate((r.querySelector('.mym_date') || {}).textContent, now);
      return {
        id: +r.id.slice(8), rid: sl ? +((/[?&]id=(\d+)/.exec(sl.getAttribute('href') || '') || [])[1] || 0) : 0, who: a ? a.textContent.trim() : '', mine,
        subj: subj.replace(/\s*-\s*$/, '').trim(), prev, t: d.t, exact: d.exact,
        unread: !mine && !/(^|\s)read(\s|$)/.test(r.className),
        reply: rep ? rep.getAttribute('href') : '',
      };
    }).filter(m => m.id && m.who);
  }
  const loggedOut = doc => !doc.querySelector('.private-message-content, #dialog, .message[id^="message_"]') && !!doc.querySelector('a[href*="login.php"], form[action*="login"]');

  function parseBody(doc) {
    const td = doc.querySelector('td.dialog-text');
    if (!td) return null;
    const c = td.cloneNode(true);
    const dateTxt = (c.querySelector('.lightLink') || {}).textContent;
    c.querySelectorAll('.message-response-buttons, script, form').forEach(n => n.remove());
    const h2 = c.querySelector('h2'); if (h2) h2.remove();
    [...c.children].slice(0, 2).forEach(n => { if (n.tagName === 'DIV' && /lightLink|fw-b/.test(n.className)) n.remove(); });
    c.querySelectorAll('img').forEach(i => { const ds = i.getAttribute('data-src'); if (ds) i.setAttribute('src', ds); i.removeAttribute('width'); i.removeAttribute('height'); i.loading = 'lazy'; });
    c.querySelectorAll('a[href]').forEach(a => { a.target = '_blank'; a.rel = 'noopener'; });
    return { html: c.innerHTML.replace(/^(\s|<br\s*\/?>)+|(\s|<br\s*\/?>)+$/gi, ''), date: parseDate(dateTxt) };
  }

  // ---- what we remember -------------------------------------------------------
  let db = store.get('db', null);
  if (!db || db.v !== 2) db = { v: 2, msgs: {}, deep: { inbox: 0, sent: 0, inboxDone: false, sentDone: false }, first: false };
  let bodies = store.get('bodies', {});
  const me = ((document.querySelector('.header-profile-link') || {}).textContent || '').trim();
  const ui = { open: false, friend: null, shown: SHOW_LAST, view: 'list', err: '', busy: false, sending: false, gif: false, emoji: false };
  let pending = store.get('pending', {});          // friend(lower) -> text waiting for the 30 s gap
  let drafts = store.get('drafts', {});
  let opts = Object.assign({ preview: true, enterSends: true, pasteLinks: true, sound: true, volume: 0.15, notify: true,
    soundPick: 'new', size: 0, bg: 'default', bgDim: 0.35, bgFill: false, bgEdge: '' }, store.get('opts', {}));
  let hidden = store.get('hidden', {});             // friend(lower) -> newest message when the chat was removed from the list
  let pins = store.get('pins', {});                 // friend(lower) -> when it was pinned (pinned chats stay at the top)
  let avatars = store.get('avatars', {});
  let subjects = store.get('subjects', {});         // friend(lower) -> your own subject line (optional)

  function saveDb() { store.set('db', db); }
  function saveBodies() {
    const ids = Object.keys(bodies).map(Number).sort((a, b) => b - a);
    if (ids.length > KEEP_BODIES) ids.slice(KEEP_BODIES).forEach(i => delete bodies[i]);
    if (!store.set('bodies', bodies)) { ids.slice(Math.floor(ids.length / 2)).forEach(i => delete bodies[i]); store.set('bodies', bodies); }
  }
  function merge(rows) {
    let fresh = 0;
    for (const r of rows) {
      const o = db.msgs[r.id];
      if (!o) { db.msgs[r.id] = r; fresh++; continue; }
      o.unread = r.unread; if (r.reply) o.reply = r.reply; if (r.rid) o.rid = r.rid;
      if (r.exact && !o.exact) { o.t = r.t; o.exact = true; }
    }
    return fresh;
  }
  const allMsgs = () => Object.values(db.msgs);
  const msgsOf = f => allMsgs().filter(m => lower(m.who) === lower(f)).sort((a, b) => a.id - b.id);
  function friends() {
    const by = {};
    for (const m of allMsgs()) {
      const k = lower(m.who), f = by[k] || (by[k] = { name: m.who, last: { id: 0, t: 0, prev: '', subj: '' }, unread: 0 });
      if (isKeyMsg(m) || isCopyMsg(m)) continue;     // live chat's own messages: not shown as the last message / unread
      if (m.id > f.last.id) f.last = m;
      if (m.unread) f.unread++;
    }
    for (const k of store.get('extra', [])) if (!by[lower(k)]) by[lower(k)] = { name: k, last: { id: 0, t: 0, prev: '' }, unread: 0 };
    for (const k of Object.keys(by)) {                // live messages count as the newest too
      const f = by[k], lv = liveAll(f.name), top = lv[lv.length - 1];
      f.lunread = liveUnread(f.name); f.unread += f.lunread;
      f.at = Math.max(f.last.t || 0, top ? top.tms : 0);
      if (top && top.tms > (f.last.t || 0)) f.live = top;
    }
    return Object.values(by).filter(f => !(lower(f.name) in hidden) || f.last.id > hidden[lower(f.name)] || (f.live && f.live.tms > (store.get('hiddenAt', {})[lower(f.name)] || 0)))
      .sort((a, b) => (pins[lower(b.name)] ? 1 : 0) - (pins[lower(a.name)] ? 1 : 0) || ((a.live || b.live) ? b.at - a.at : 0) || b.last.id - a.last.id);   // MAL's times are rough: its own order by number
  }
  const unreadTotal = () => allMsgs().filter(m => m.unread && !(hidden[lower(m.who)] >= m.id) && !isKeyMsg(m) && !isCopyMsg(m)).length
    + Object.keys(liveKeysAll()).reduce((n, k) => n + liveUnread(k), 0);

  // ---- syncing with MAL -------------------------------------------------------
  const pageUrl = (sent, show) => BASE + '?go=' + (sent ? 'sent' : '') + (show ? '&show=' + show : '');
  async function readPage(sent, show) {
    const doc = await malGet(pageUrl(sent, show));
    if (loggedOut(doc)) throw new Error('Log in to MyAnimeList first.');
    const rows = parseList(doc, sent);
    const fresh = merge(rows);
    saveDb();                                       // at once: another check may reload the saved copy meanwhile
    return { rows, fresh };
  }
  async function deeper(pages) {                    // older pages of both folders
    for (const sent of [false, true]) {
      const k = sent ? 'sent' : 'inbox';
      for (let i = 0; i < pages && !db.deep[k + 'Done']; i++) {
        const { rows } = await readPage(sent, db.deep[k]);
        db.deep[k] += 20;
        if (rows.length < 20) db.deep[k + 'Done'] = true;
      }
    }
    saveDb();
  }
  let pollN = 0, working = 0, fails = 0;
  async function sync(force, withSent) {
    if (!force && Date.now() - store.get('pollAt', 0) < (ui.open ? POLL_OPEN : POLL_BG) - 3000) { if (!working) reload(); return; }
    store.set('pollAt', Date.now());
    working++;
    try {
      if (!db.first) {
        ui.busy = true; render();
        await deeper(FIRST_PAGES);
        db.first = true;
      } else {
        await readPage(false, 0);
        announce();
        if (withSent || pollN++ % 5 === 0) await readPage(true, 0);
      }
      if (store.get('told', null) == null) announce();
      await liveSync();
      ui.err = ''; fails = 0;
      saveDb();
    } catch (e) { if (force || ++fails >= 3) ui.err = e.message || String(e); }
    working--;
    ui.busy = false;
    render();
  }
  async function liveSync() {
    for (const f of friends()) liveFindKey(f.name);
    for (const k of Object.keys(liveKeysAll())) {
      try { if (await liveFetch(k)) liveAnnounce(k); liveCleanup(k).catch(() => {}); } catch (e) { /* tried again next round */ }
    }
  }
  function announce() {                             // sound, notification, flash: once per new message, whichever tab finds it
    const told = store.get('told', null), inb = allMsgs().filter(m => !m.mine);
    const top = inb.reduce((a, m) => Math.max(a, m.id), 0);
    if (told == null) { store.set('told', top); return; }
    const news = inb.filter(m => m.unread && m.id > told).sort((a, b) => a.id - b.id);
    if (top > told) store.set('told', top);
    if (!news.length) return;
    flash(); ring(news[news.length - 1].id); notify(news);
  }
  function reload() {                               // another tab did the work
    const d = store.get('db', null); if (d && d.v === 2) db = d;
    bodies = store.get('bodies', bodies); pending = store.get('pending', {}); hidden = store.get('hidden', {});
  }
  window.addEventListener('storage', e => {
    if (e.key === 'mdm:db' || e.key === 'mdm:pending') { reload(); render(); }
    if (e.key === 'mdm:ring' && e.newValue) ringHere();
  });

  const wanted = new Set();
  async function loadBody(m) {
    if (bodies[m.id] != null || wanted.has(m.id) || !m.rid) return;   // the read page has its own number (rid), not the row's
    wanted.add(m.id);
    try {
      const b = parseBody(await malGet(BASE + '?go=read&id=' + m.rid + (m.mine ? '&f=1' : '')));
      if (b) {
        bodies[m.id] = b.html;
        const o = db.msgs[m.id];
        if (o) { if (o.unread) { o.unread = false; } if (b.date.exact && !o.exact) { o.t = b.date.t; o.exact = true; } }
        saveBodies(); saveDb();
        const node = panel.querySelector('.mdm-msg[data-id="' + m.id + '"] .mdm-body');
        if (node) { const stick = nearBottom(); node.innerHTML = b.html; node.classList.remove('mdm-wait'); if (stick) toBottom(); }
        badge();
        if (isKeyMsg(m)) liveFindKey(m.who);
        if ((isKeyMsg(m) || isCopyMsg(m)) && ui.open && ui.view === 'chat' && ui.friend && lower(ui.friend) === lower(m.who)) renderChat();
      }
    } catch (e) { /* shown as its short preview; tried again next time the chat opens */ }
    wanted.delete(m.id);
  }

  async function avatar(name) {
    const k = lower(name);
    if (avatars[k] != null) return;
    avatars[k] = '';
    try {
      const doc = await malGet('/profile/' + encodeURIComponent(name));
      const i = doc.querySelector('.user-image img');
      avatars[k] = (i && (i.getAttribute('data-src') || i.getAttribute('src'))) || '';
      store.set('avatars', avatars);
      panel.querySelectorAll('.mdm-av[data-n="' + CSS.escape(k) + '"]').forEach(a => { if (avatars[k]) a.style.backgroundImage = 'url("' + avatars[k] + '")'; });
    } catch (e) { delete avatars[k]; }
  }

  // ---- AniList codes -> MAL codes, and a local preview ---------------------------
  const ytId = u => { const m = /(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([\w-]{11})/.exec(u) || /^([\w-]{11})$/.exec(u.trim()); return m ? m[1] : ''; };
  const IMG_RE = /\.(gif|png|jpe?g|webp|avif)(\?[^\s]*)?$/i;
  function toBB(t) {
    return String(t)
      .replace(/~!([\s\S]*?)!~/g, '[spoiler]$1[/spoiler]')
      .replace(/~~~([\s\S]*?)~~~/g, '[center]$1[/center]')
      .replace(/\bimg\d*%?\(\s*([^)\s]+)\s*\)/gi, '[img]$1[/img]')
      .replace(/\byoutube\(\s*([^)\s]+)\s*\)/gi, (m, u) => ytId(u) ? '[yt]' + ytId(u) + '[/yt]' : u)
      .replace(/\[yt\]\s*(https?:[^\[\s]+)\s*\[\/yt\]/gi, (m, u) => ytId(u) ? '[yt]' + ytId(u) + '[/yt]' : u)
      .replace(/\bwebm\(\s*([^)\s]+)\s*\)/gi, '[url=$1]video[/url]')
      .replace(/\[([^\]\[\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '[url=$2]$1[/url]')
      .replace(/\*\*([^*\n]+)\*\*/g, '[b]$1[/b]')
      .replace(/~~([^~\n]+)~~/g, '[s]$1[/s]')
      .trim();
  }
  const okUrl = u => /^https?:\/\//i.test(u) ? u : '';
  function bb2html(src) {
    let h = esc(toBB(src));
    const pair = (tag, a, b) => { h = h.replace(new RegExp('\\[' + tag + '\\]([\\s\\S]*?)\\[\\/' + tag + '\\]', 'gi'), a + '$1' + b); };
    h = h.replace(/\[code\]([\s\S]*?)\[\/code\]/gi, (m, c) => '<pre>' + c.replace(/\[/g, '&#91;') + '</pre>');
    h = h.replace(/\[img[^\]]*\]\s*([^\[\s]+)\s*\[\/img\]/gi, (m, u) => okUrl(u) ? '<img src="' + u + '" loading="lazy">' : m);
    h = h.replace(/\[yt\]([\w-]{11})\[\/yt\]/gi, '<a class="mdm-yt" target="_blank" rel="noopener" href="https://www.youtube.com/watch?v=$1"><img src="https://i.ytimg.com/vi/$1/mqdefault.jpg"><span>&#9654;</span></a>');
    h = h.replace(/\[url=([^\]\s]+)\]([\s\S]*?)\[\/url\]/gi, (m, u, t) => okUrl(u) ? '<a target="_blank" rel="noopener" href="' + u + '">' + t + '</a>' : t);
    h = h.replace(/\[url\]([^\[\s]+)\[\/url\]/gi, (m, u) => okUrl(u) ? '<a target="_blank" rel="noopener" href="' + u + '">' + u + '</a>' : u);
    pair('b', '<b>', '</b>'); pair('i', '<i>', '</i>'); pair('u', '<u>', '</u>'); pair('s', '<s>', '</s>');
    pair('center', '<div style="text-align:center">', '</div>'); pair('right', '<div style="text-align:right">', '</div>');
    h = h.replace(/\[spoiler(?:=[^\]]*)?\]([\s\S]*?)\[\/spoiler\]/gi, '<details class="mdm-sp"><summary>Spoiler</summary>$1</details>');
    h = h.replace(/\[quote(?:=([^\]]*))?\]([\s\S]*?)\[\/quote\]/gi, (m, n, t) => '<blockquote>' + (n ? '<b>' + n + ' said:</b><br>' : '') + t.trim() + '</blockquote>');
    h = h.replace(/\[color=([#\w]+)\]([\s\S]*?)\[\/color\]/gi, '<span style="color:$1">$2</span>').replace(/\[size=\d+\]([\s\S]*?)\[\/size\]/gi, '$1');
    return h.replace(/(^|[\s>])(https?:\/\/[^\s<]+)/g, (m, p, u) => p + '<a target="_blank" rel="noopener" href="' + u + '">' + u + '</a>').replace(/\n/g, '<br>');
  }

  // ---- sending: through MAL's own send form (in a hidden frame), one message per 30 s ----
  const myQueue = new Set();                        // chats whose waiting message was typed in THIS tab
  const TAB = Math.random().toString(36).slice(2);
  const lastSend = () => store.get('lastSend', 0);
  const waitLeft = () => Math.max(0, lastSend() + COOLDOWN - Date.now());
  function sendUrl(friend) {
    const inc = msgsOf(friend).filter(m => !m.mine && m.reply && !isKeyMsg(m) && !isCopyMsg(m)).pop();
    if (inc) return new URL(inc.reply.trim(), location.origin + BASE).href;
    return location.origin + BASE + '?go=send&toname=' + encodeURIComponent(friend);
  }
  function subjectFor(friend) {
    const own = (subjects[lower(friend)] || '').trim();
    if (own) return { text: own, force: true };
    const last = msgsOf(friend).filter(m => !isKeyMsg(m) && !isCopyMsg(m)).pop();
    return { text: last && baseSubj(last.subj) ? 're: ' + baseSubj(last.subj) : 'Hello', force: false };
  }
  function sendThroughMal(friend, text, ownSubj) {
    return new Promise((resolve, reject) => {
      const fr = el('iframe'); fr.setAttribute('aria-hidden', 'true'); fr.tabIndex = -1;
      fr.style.cssText = 'position:fixed;left:-3000px;top:0;width:900px;height:700px;border:0;visibility:hidden;';
      let step = 0, done = false;
      const end = (err, val) => { if (done) return; done = true; clearTimeout(timer); setTimeout(() => fr.remove(), 200); err ? reject(err) : resolve(val); };
      const timer = setTimeout(() => end(null, 'unsure'), 45000);
      fr.addEventListener('load', async () => {
        let doc; try { doc = fr.contentDocument; } catch (e) { return end(new Error('MAL\'s send page could not be opened.')); }
        if (!doc) return;
        if (step === 0) {
          step = 1;
          const form = doc.forms.subMessage || doc.querySelector('form[name="subMessage"]');
          if (!form) { const bad = doc.querySelector('.badresult'); return end(new Error(bad ? bad.textContent.trim() : (loggedOut(doc) ? 'Log in to MyAnimeList first.' : 'MAL did not show its send form.'))); }
          await sleep(900);                           // MAL's editor and its checks start up
          const subj = form.querySelector('input[name="subject"]'), want = ownSubj ? { text: ownSubj, force: true } : subjectFor(friend);
          if (subj && (want.force || !subj.value.trim() || isLiveSubj(subj.value))) subj.value = want.text;
          form.querySelectorAll('textarea').forEach(t => { t.value = text; t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new Event('change', { bubbles: true })); });
          const btn = [...form.querySelectorAll('input[type="submit"]')].find(b => /send/i.test(b.value));
          if (!btn) return end(new Error('MAL\'s Send button was not found.'));
          btn.click();                                // MAL's own button: its own checks run as on the site
        } else {
          const bad = doc.querySelector('.badresult');
          if (bad) return end(new Error(bad.textContent.trim().slice(0, 200)));
          end(null, doc.querySelector('.goodresult') || /successfully|has been sent/i.test(doc.body ? doc.body.textContent : '') ? 'ok' : 'unsure');
        }
      });
      fr.src = sendUrl(friend);
      document.body.appendChild(fr);
    });
  }
  async function deliver(friend) {
    const k = lower(friend), text = pending[k];
    if (!text || ui.sending) return;
    ui.sending = true;
    // several MAL tabs open: only one of them sends
    const lock = store.get('sendLock', null);
    if (lock && lock.tab !== TAB && Date.now() - lock.at < 60000) { ui.sending = false; return; }
    store.set('sendLock', { tab: TAB, at: Date.now() });
    await sleep(250);
    if ((store.get('sendLock', {}) || {}).tab !== TAB || !store.get('pending', {})[k]) { ui.sending = false; return; }
    render();
    const before = Math.max(0, ...msgsOf(friend).filter(m => m.mine).map(m => m.id));
    let res = 'unsure', err = null;
    try { res = await sendThroughMal(friend, toBB(text)); } catch (e) { err = e; }
    let arrived = false;
    try { await readPage(true, 0); arrived = msgsOf(friend).some(m => m.mine && m.id > before); } catch (e) {}
    if (arrived || (res === 'ok' && !err)) {
      store.set('lastSend', Date.now());
      delete pending[k]; store.set('pending', pending); saveDb();
      const ex = store.get('extra', []).filter(n => lower(n) !== k); store.set('extra', ex);
      ui.err = '';
    } else {
      const box = panel.querySelector('.mdm-text');
      delete pending[k]; store.set('pending', pending);
      if (ui.friend && lower(ui.friend) === k && box) { box.value = box.value.trim() ? text + '\n\n' + box.value : text; drafts[k] = box.value; }
      else drafts[k] = drafts[k] ? text + '\n\n' + drafts[k] : text;
      store.set('drafts', drafts);
      ui.err = (err ? err.message : 'MAL did not confirm the message.') + ' Your text is back in the box.';
      if (err && /30 seconds|one PM/i.test(err.message)) store.set('lastSend', Date.now());
    }
    ui.sending = false; store.set('sendLock', null);
    render(); toBottom();
  }
  function queue(friend, text) {
    const k = lower(friend);
    myQueue.add(k);
    pending[k] = pending[k] ? pending[k] + '\n\n' + text : text;   // a second message during the wait joins the first
    store.set('pending', pending);
    render(); toBottom();
    tick();
  }
  function tick() {
    const left = waitLeft();
    panel.querySelectorAll('.mdm-count').forEach(n => { n.textContent = left ? Math.ceil(left / 1000) + ' s' : ''; });
    const live = ui.friend && liveOn(ui.friend);      // live chat: no waiting for you (MAL's copy waits by itself)
    const sb = panel.querySelector('.mdm-send'); if (sb) sb.textContent = live ? 'Send' : ui.sending ? 'Sending…' : left ? 'Send (' + Math.ceil(left / 1000) + ')' : 'Send';
    if (!left && !ui.sending) {
      if (Object.keys(store.get('lkeysend', {})).length) { liveKeySendNext(); return; }
      const k = Object.keys(pending).find(x => myQueue.has(x) || document.visibilityState === 'visible');
      if (k) { const f = friends().find(x => lower(x.name) === k); deliver(f ? f.name : k); }
      else liveSaveNext();                            // live messages are saved into MAL too, one batch per 30 s
    }
  }
  setInterval(tick, 1000);

  // ---- GIF search (Tenor's own search page carries its results) ----------------------
  function webGet(url) {
    return new Promise((res, rej) => {
      if (typeof GM_xmlhttpRequest !== 'function') return fetch(url).then(r => r.text()).then(res, rej);
      GM_xmlhttpRequest({ method: 'GET', url, timeout: 20000, onload: r => r.status >= 200 && r.status < 300 ? res(r.responseText) : rej(new Error('HTTP ' + r.status)), onerror: () => rej(new Error('no answer')), ontimeout: () => rej(new Error('too slow')) });
    });
  }
  function parseTenor(html) {
    const out = [], seen = new Set();
    const un = s => { try { return JSON.parse('"' + s + '"'); } catch (e) { return s; } };
    for (const p of html.split('{"id":"').slice(1)) {
      const id = /^(\d+)"/.exec(p); if (!id || seen.has(id[1])) continue;
      const cut = p.slice(0, 6000);
      const g = /"gif":\{[^{}]*?"url":"([^"]+)"/.exec(cut); if (!g) continue;
      const t = /"tinygif":\{[^{}]*?"url":"([^"]+)"/.exec(cut) || /"nanogif":\{[^{}]*?"url":"([^"]+)"/.exec(cut) || g;
      const url = un(g[1]), thumb = un(t[1]);
      if (!/^https:\/\//.test(url)) continue;
      seen.add(id[1]); out.push({ url, thumb });
    }
    return out;
  }
  let gifTimer = 0;
  function gifSearch(q) {
    clearTimeout(gifTimer);
    const grid = panel.querySelector('.mdm-gifgrid'); if (!grid) return;
    q = q.trim(); if (!q) { grid.innerHTML = '<div class="mdm-note">Type what you are looking for.</div>'; return; }
    gifTimer = setTimeout(async () => {
      grid.innerHTML = '<div class="mdm-note">Searching…</div>';
      try {
        const slug = encodeURIComponent(q.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, ''));
        const items = parseTenor(await webGet('https://tenor.com/search/' + slug + '-gifs'));
        grid.innerHTML = items.length ? '' : '<div class="mdm-note">Nothing found.</div>';
        for (const it of items.slice(0, 40)) { const i = el('img'); i.src = it.thumb; i.loading = 'lazy'; i.dataset.url = it.url; i.title = 'Add this GIF'; grid.appendChild(i); }
      } catch (e) { grid.innerHTML = '<div class="mdm-note">The GIF search did not answer (' + esc(e.message) + ').</div>'; }
    }, 450);
  }

  // ---- the quiet nya for a new message (the AniList DMs sound) -----------------------
  const NYA = 'data:audio/mpeg;base64,SUQzBAAAAAABAFRYWFgAAAASAAADbWFqb3JfYnJhbmQAZGFzaABUWFhYAAAAEQAAA21pbm9yX3ZlcnNpb24AMABUWFhYAAAAHAAAA2NvbXBhdGlibGVfYnJhbmRzAGlzbzZtcDQxAFRTU0UAAAAPAAADTGF2ZjYyLjEyLjEwMQAAAAAAAAAAAAAA//vgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAASW5mbwAAAA8AAAAqAACvgQALCxERFxcXHR0jIykpKS8vNTU1OztBQUdHR01NU1NZWVlfX2VlZWtrcXF3d3d9fYKCiIiIjo6UlJSamqCgpqamrKyysrK4uL6+xMTEysrQ0NbW1tzc4uLi6Oju7vT09Pr6//8AAAAATGF2YzYyLjI4AAAAAAAAAAAAAAAAJALAAAAAAAAAr4GA26yIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//vgZAAP8AAAaQAAAAgAAA0gAAABACQCAASAACAEgEAAkAAEEIiTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVAABmcqXGJDhgwIaNNHeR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';
  // ---- copied from AniList DMs by _dev/sync_from_anilist.py: sounds ----
  const NYA_OLD = 'data:audio/mpeg;base64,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EAKZufHHBZhoOg+Fh0IATJD0MZkd0QDASAEIBr5aCkQwoAChqZKEmKh5sukCrQ0UjCouCpEwsvB2Qe8KiLrrWHBK1y9nTK5RhYrsmERkQHLU2UgX9fNSYoRINlDhMt99HWp6OBoxPfzu+h8OB0qxjILe/1eT//6gY4a8WQhRkOCw8eDv/jRqjA50qgAwSnBgEQnpuhKWbWHXsIBkyAoMSJGIjIsIif/7cMQNg5LZGzRN5PFKQyTkwaYfSERCRop8YeMgJhBAQYgEmBBhkoodU2nvQf2oPdOuYDfhDRd0EAqcLqaWzVeTzVIozV+WGuMwUs0SnoDgYCm0HHgwNOxeyaKhzqMGyeW45Tw0X6y/I5R0UiMpVhwbXqV+xdSbf66J1HTTi8aoVEpDi4PQlGyvb11NRx460/XpBiA8Kk/AtR1AABlQUOlKgvuCiIXBGNFnCgkQs5boUDmCYgRSa5CZOsZeaFixmwAVBg7oIQgoFfy+7KIBdprzK2Co3MOLvJppAsMYFD6JiaIoBMoLDiAjADQKUWGyruMxIbeGscfyh7OVhOVBKOesutuTU35R5//R72yoPRaYNupMuKjjzQckTkX1HkWy5vlKBBmBjShwtBmTalwJIFUuFBRkBZjSZcX/+3LEC4ORoPcgLW0PQmER44GXmlkQDw48Z56QLk2xwcKNzBRkwAwAAudCZGWBgGVzPg8xolGiRLwv9D6t0QmmYtZzaUXeqpVIIVMGEpDKrrCiIDUoHgtVJWNTzH2dQEBoOijqHrbNEA2Hmh8KmtND9t4n//i/+b9I7a9FsYHy/K9+OKAww9mlLU+VfEsiMpHGwiVMMCAJhrtA40RgCQQWFMgVTQxThJICGpBPyMEnRqcg8HJ7FoiXJ1QxYuT9LjEV1E87iwpzdCOoAnohJ4yoaqW5DmaCjLWChOU2zjaaRk8UNuKGihouYaKGhX/5xUVKKml8bPNLNLLNLNJLNLNNLNLPNLNLLNLNJLNLNNLNLPret71vUm9b1ret71vW963rW9bqAmqiE4RmBMKSI6QMHyUVCEaD4wRl0v/7cMQLA8z8gshEhNQIAAA0gAAABE0k0k1F14Tx+bXiRE4SBCgMQegtGpcotnYsossoMWK0VVVVUgapKu3aaaoixW3/VVTDVJV2+mmqZKVoq+qqmVESrp/tNUyUrRV/1UyoiVdP/9VMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=';
  const NYA_CAT = 'data:audio/mpeg;base64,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';
  // ---- end of copied sounds ----
  // 1.3.0: pick the sound: built in (the AniList DMs ones), shared (sound files at the top of a public repo, the
  // same list as AniList DMs), or your own (kept in this browser's IndexedDB)
  const SOUND_MAX_MB = 2, SOUND_MAX_S = 10, SOUND_MAX_N = 20;
  const ownSounds = () => store.get('sounds', []);
  function soundFiles(mode, job) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('mdm-sounds', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('files', { keyPath: 'id' });
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const d = open.result, tx = d.transaction('files', mode), q = job(tx.objectStore('files'));
        tx.oncomplete = () => { d.close(); resolve(q.result); };
        tx.onerror = tx.onabort = () => { d.close(); reject(tx.error); };
      };
    });
  }
  const DROPBOX = 'j35draaken-ui/Yoru_dropbox';
  const DROP_SKIP = new Set(['3012e107acee2e535c374f16de8f8a2ca50b3bb3', '1211bc43ebbb36df550459212e38e53edcc67c02']);
  const dropSounds = () => (store.get('drop', {}).list || []);
  const dropUrl = name => 'https://raw.githubusercontent.com/' + DROPBOX + '/HEAD/' + encodeURIComponent(name);
  const dropTitle = name => name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim() || name;
  async function checkDropbox() {
    const d = store.get('drop', {});
    if (d.at && Date.now() - d.at < 3600e3) return;
    store.set('drop', Object.assign(d, { at: Date.now() }));
    try {
      const r = await fetch('https://api.github.com/repos/' + DROPBOX + '/contents', { cache: 'no-store', credentials: 'omit' });
      if (!r.ok) return;
      const files = await r.json();
      store.set('drop', { at: d.at, list: files.filter(f => f && f.type === 'file' && /\.(mp3|m4a|aac|ogg|opus|wav|flac)$/i.test(f.name) && f.size <= SOUND_MAX_MB * 1048576 && !DROP_SKIP.has(f.sha)).slice(0, 50).map(f => f.name) });
      if (ui.open && ui.view === 'list' && ui.menu) render();
    } catch (e) {}
  }
  function pickNow() {
    const p = String(opts.soundPick || 'new');
    if (p === 'old' || p === 'cat') return p;
    if (p.startsWith('u:') && ownSounds().some(x => x.id === p.slice(2))) return p;
    if (p.startsWith('d:') && dropSounds().includes(p.slice(2))) return p;
    return 'new';
  }
  const nyaAudio = {};
  let nyaStop = 0;
  async function soundAudio(pick) {
    if (nyaAudio[pick]) return nyaAudio[pick];
    let src = pick === 'old' && NYA_OLD ? NYA_OLD : pick === 'cat' && NYA_CAT ? NYA_CAT : NYA;
    if (pick.startsWith('d:')) src = dropUrl(pick.slice(2));
    if (pick.startsWith('u:')) {
      const f = await soundFiles('readonly', st => st.get(pick.slice(2)));
      if (f && f.blob) src = URL.createObjectURL(f.blob); else pick = 'new';
      if (nyaAudio[pick]) return nyaAudio[pick];
    }
    return (nyaAudio[pick] = new Audio(src));
  }
  // resolves true when the sound plays (false: this tab may not play sound yet)
  async function nya(test) {
    if (!opts.sound && !test) return true;
    try {
      const pick = pickNow(), a = await soundAudio(pick);
      for (const k in nyaAudio) if (nyaAudio[k] !== a) nyaAudio[k].pause();
      a.volume = Math.max(0, Math.min(1, +opts.volume || 0));
      a.currentTime = 0;
      clearTimeout(nyaStop); nyaStop = setTimeout(() => a.pause(), SOUND_MAX_S * 1000);
      try { await a.play(); return true; }
      catch (e) {
        if (!a.error || pick === 'new') return false;
        delete nyaAudio[pick];                         // could not load it: the default this time
        const d = await soundAudio('new'); d.volume = a.volume; d.currentTime = 0;
        try { await d.play(); return true; } catch (e2) { return false; }
      }
    } catch (e) { return false; }
  }
  function soundLength(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), a = new Audio(), done = (fn, v) => { clearTimeout(t); URL.revokeObjectURL(url); fn(v); };
      const t = setTimeout(() => done(reject), 8000);
      a.preload = 'metadata'; a.onloadedmetadata = () => done(resolve, a.duration); a.onerror = () => done(reject); a.src = url;
    });
  }
  let soundNote = null;
  async function addOwnSound(file) {
    const say = (text, bad) => { soundNote = { text, bad }; if (ui.open && ui.view === 'list') render(); };
    if (ownSounds().length >= SOUND_MAX_N) return say('You have ' + SOUND_MAX_N + ' sounds: remove one first.', true);
    if (file.size > SOUND_MAX_MB * 1048576) return say('That file is too big (' + SOUND_MAX_MB + ' MB at most).', true);
    let secs;
    try { secs = await soundLength(file); } catch (e) { return say('This browser cannot play that file. Try an MP3.', true); }
    if (secs > SOUND_MAX_S) return say('That sound is ' + Math.round(secs) + ' s long (' + SOUND_MAX_S + ' s at most).', true);
    const id = Date.now().toString(36), name = String(file.name || 'My sound').replace(/\.[^.]+$/, '').trim().slice(0, 40) || 'My sound';
    try { await soundFiles('readwrite', st => st.put({ id, blob: file.slice(0, file.size, file.type) })); }
    catch (e) { return say('This browser would not save it (a private window?).', true); }
    store.set('sounds', ownSounds().concat({ id, name }));
    opts.soundPick = 'u:' + id; store.set('opts', opts);
    nya(true);
    say('Added "' + name + '". It stays in this browser.');
  }
  async function removeOwnSound(id) {
    try { await soundFiles('readwrite', st => st.delete(id)); } catch (e) {}
    store.set('sounds', ownSounds().filter(x => x.id !== id));
    const a = nyaAudio['u:' + id];
    if (a) { if (a.src.startsWith('blob:')) URL.revokeObjectURL(a.src); delete nyaAudio['u:' + id]; }
    if (opts.soundPick === 'u:' + id) { opts.soundPick = 'new'; store.set('opts', opts); }
    soundNote = null; render();
  }
  let fileIn = null;
  function chooseFile(accept, then) {                  // one hidden file input for good (the panel redraws while it is open)
    if (!fileIn) { fileIn = el('input'); fileIn.type = 'file'; fileIn.style.display = 'none'; document.body.appendChild(fileIn); }
    fileIn.accept = accept;
    fileIn.onchange = () => { const f = fileIn.files[0]; fileIn.value = ''; if (f) then(f); };
    fileIn.click();
  }
  function ring(id) {                               // this tab found the message
    if (!opts.sound) return;
    nya().then(ok => { if (!ok) store.set('ring', { id, n: 0, done: 0 }); });
  }
  function ringHere() {                             // another tab could not play it (never clicked): one of the others does
    setTimeout(() => {
      const r = store.get('ring', null);
      if (!r || r.done || r.n > 5 || !opts.sound) return;
      r.done = 1; store.set('ring', r);
      nya().then(ok => { if (!ok) { r.done = 0; r.n++; store.set('ring', r); } });
    }, 50 + Math.random() * 600);
  }
  function openChatWith(who) {
    ui.open = true; store.set('open', true); ui.friend = who; ui.view = 'chat'; ui.shown = SHOW_LAST; ui.err = ''; store.set('at', who); render();
  }
  function notify(news) {                           // a Windows notification when MAL is not the page in front
    if (!opts.notify || typeof GM_notification !== 'function') return;
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    const m = news[news.length - 1], who = m.who;
    try {
      GM_notification({ title: news.length > 1 ? news.length + ' new MAL messages' : who + ' wrote on MAL', text: (news.length > 1 ? who + ': ' : '') + (m.prev || m.subj || 'New message'),
        image: avatars[lower(who)] || undefined, silent: true, timeout: 20000, onclick: () => { try { window.focus(); } catch (e) {} openChatWith(who); } });
    } catch (e) {}
  }

  // ---- live chat (1.3.0) ------------------------------------------------------------
  // Both of you have the plugin: a chat can go live. Messages travel through Firebase at once (scrambled with a key
  // that only exists in one private MAL message between you two, hidden in the chat), and each one is ALSO saved into
  // MAL by the 30 s queue (one MAL message per 30 s, several live messages together), so MAL keeps the whole
  // conversation. The plugin hides those MAL copies again when it already shows the live messages they hold.
  // Same service and the same scrambling as AniList DMs' live chat (a room of its own per key).
  const FB = { key: 'AIzaSyAY7BQxQuq3PiglS475Qj3Oqwv1NOHzCLU', db: 'https://yoru-dms-default-rtdb.europe-west1.firebasedatabase.app' };
  const LIVE_RE = /dmslive:([A-Za-z0-9_-]{43})/;
  const SAVE_RE = /dmsk:\s*([A-Za-z0-9_,-]+)/;
  const KEY_SUBJ = 'MAL DMs live chat key', COPY_SUBJ = 'MAL DMs live chat';
  const LP = 'live2', LIVE_MAX = 20000, LIVE_KEEP = 24 * 3600e3, SAVE_CHUNK = 3000;
  function isLiveSubj(s) { const b = lower(baseSubj(s)); return b === lower(KEY_SUBJ) || b === lower(COPY_SUBJ); }
  function isKeyMsg(m) { return !!m && lower(baseSubj(m.subj)) === lower(KEY_SUBJ); }
  function isCopyMsg(m) { return !!m && lower(baseSubj(m.subj)) === lower(COPY_SUBJ); }
  const liveKeyRaw = f => store.get('lk:' + lower(f), '');
  const liveOn = f => !!liveKeyRaw(f) && !store.get('liveoff:' + lower(f), false);
  function liveKeysAll() {
    const o = {};
    try { for (let i = 0; i < localStorage.length; i++) { const key = localStorage.key(i); if (key.startsWith('mdm:lk:')) o[key.slice(7)] = 1; } } catch (e) {}
    return o;
  }
  function b64e(u8) { let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function b64d(str) { const s = str.replace(/-/g, '+').replace(/_/g, '/'); const b = atob(s + '='.repeat((4 - s.length % 4) % 4)); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  // an anonymous Firebase sign-in for this browser (no account; kept and refreshed here)
  let fbBusy = null;
  async function fbToken() {
    const a = store.get('fb', null);
    if (a && a.tok && a.exp - Date.now() > 120e3) return a;
    if (fbBusy) return fbBusy;
    fbBusy = (async () => {
      let r, j;
      if (a && a.ref) {
        r = await fetch('https://securetoken.googleapis.com/v1/token?key=' + FB.key, { method: 'POST', credentials: 'omit',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(a.ref) });
        if (r.ok) { j = await r.json(); const n = { uid: j.user_id, tok: j.id_token, ref: j.refresh_token, exp: Date.now() + (+j.expires_in || 3600) * 1000 }; store.set('fb', n); return n; }
      }
      r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=' + FB.key, { method: 'POST', credentials: 'omit',
        headers: { 'Content-Type': 'application/json' }, body: '{"returnSecureToken":true}' });
      if (!r.ok) throw new Error('live chat sign-in failed (' + r.status + ')');
      j = await r.json();
      const n = { uid: j.localId, tok: j.idToken, ref: j.refreshToken, exp: Date.now() + (+j.expiresIn || 3600) * 1000 };
      store.set('fb', n);
      return n;
    })();
    try { return await fbBusy; } finally { fbBusy = null; }
  }
  async function fbReq(path, method, body) {
    const a = await fbToken();
    return fetch(FB.db + path + '.json?auth=' + encodeURIComponent(a.tok), { method: method || 'GET', credentials: 'omit', cache: 'no-store',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined });
  }
  const liveKeys = {};
  async function liveKeyOf(f) {
    const raw = liveKeyRaw(f), k = lower(f);
    if (!raw) return null;
    if (liveKeys[k] && liveKeys[k].raw === raw) return liveKeys[k];
    const key = await crypto.subtle.importKey('raw', b64d(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('dms-room:' + raw)));
    return (liveKeys[k] = { raw, key, room: Array.from(h.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('') });
  }
  async function liveSeal(k, obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k.key, new TextEncoder().encode(JSON.stringify(obj))));
    return { c: b64e(c), v: b64e(iv) };
  }
  const liveOpened = new Map();
  async function liveOpen(k, key, rec) {
    const hit = liveOpened.get(key);
    if (hit && hit.c === rec.c) return hit.o;
    try {
      const o = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(rec.v) }, k.key, b64d(rec.c))));
      liveOpened.set(key, { c: rec.c, o });
      return o;
    } catch (e) { return null; }
  }
  async function liveDecode(k, data) {
    const out = [];
    for (const [key, rec] of Object.entries(data || {})) {
      if (!rec || typeof rec.c !== 'string' || typeof rec.v !== 'string') continue;
      const o = await liveOpen(k, key, rec);
      if (o && typeof o.x === 'string') out.push({ id: key, tms: +rec.t || Date.now(), u: String(o.u || '?'), x: o.x, w: String(rec.w || '') });
    }
    return out;
  }
  // every live message this browser has seen, per friend (kept after Firebase lets it go; MAL has the copy)
  const liveAll = f => store.get('la:' + lower(f), []);
  function liveMerge(f, list) {
    const cur = liveAll(f), by = new Map(cur.map(m => [m.id, m]));
    let fresh = 0;
    for (const m of list) if (!by.has(m.id)) { by.set(m.id, m); fresh++; }
    if (fresh) store.set('la:' + lower(f), [...by.values()].sort((a, b) => a.tms - b.tms).slice(-500));
    return fresh;
  }
  const liveSeenAt = f => store.get('lseen', {})[lower(f)] || 0;
  function liveSeenNow(f) {
    const lv = liveAll(f), top = lv.length ? lv[lv.length - 1].tms : 0, ls = store.get('lseen', {});
    if (top > (ls[lower(f)] || 0)) { ls[lower(f)] = top; store.set('lseen', ls); }
  }
  function liveUnread(f) { const s = liveSeenAt(f); return liveAll(f).filter(m => lower(m.u) !== lower(me) && m.tms > s).length; }
  // sound, notification, flash: once per new live message, whichever MAL tab finds it
  function liveAnnounce(f) {
    const theirs = liveAll(f).filter(m => lower(m.u) !== lower(me)), top = theirs.reduce((x, m) => Math.max(x, m.tms), 0);
    if (!top) return;
    const heard = store.get('lheard', {}), prev = heard[lower(f)];
    if (prev !== undefined && top <= prev) return;
    heard[lower(f)] = top; store.set('lheard', heard);
    if (prev === undefined) return;                 // the first look at this chat: nothing rings for old messages
    const news = theirs.filter(m => m.tms > prev && m.tms > liveSeenAt(f));
    if (!news.length || (ui.open && ui.friend && lower(ui.friend) === lower(f) && document.visibilityState === 'visible' && nearBottom())) return;
    const last = news[news.length - 1];
    flash(); ring('L' + last.id);
    notify([{ who: (friends().find(x => lower(x.name) === lower(f)) || { name: f }).name, prev: snipText(last.x) }]);
  }
  const snipText = x => String(x).replace(/\[img[^\]]*\][^\[]*(\[\/img\]|$)|\bimg\d*%?\([^)]*\)/gi, '\u{1F5BC}\uFE0F ').replace(/\[\/?[a-z]+(=[^\]]*)?\]/gi, '').replace(/\s+/g, ' ').trim().slice(0, 90);
  async function liveFetch(f) {
    const k = await liveKeyOf(f);
    if (!k) return 0;
    const r = await fbReq('/' + LP + '/' + k.room + '/m');
    if (!r.ok) throw new Error('live chat: ' + r.status);
    return liveMerge(f, await liveDecode(k, await r.json()));
  }
  async function liveSend(f, text) {
    if (text.length > LIVE_MAX) throw new Error('too long for live chat (' + LIVE_MAX.toLocaleString() + ' characters at most)');
    const k = await liveKeyOf(f);
    if (!k) throw new Error('live chat is not on');
    const o = { u: me, x: text }, sealed = await liveSeal(k, o), a = await fbToken();
    const r = await fbReq('/' + LP + '/' + k.room + '/m', 'POST', Object.assign(sealed, { t: { '.sv': 'timestamp' }, w: a.uid }));
    if (!r.ok) throw new Error('live chat refused it (' + r.status + ')');
    const j = await r.json();
    liveOpened.set(j.name, { c: sealed.c, o });
    liveMerge(f, [{ id: j.name, tms: Date.now(), u: me, x: text, w: a.uid }]);
    liveSeenNow(f);
    const q = store.get('lsave', {}), kk = lower(f);
    (q[kk] = q[kk] || []).push({ id: j.name, x: text });   // saved into MAL by the 30 s queue
    store.set('lsave', q);
  }
  // one MAL message per 30 s holds the live messages waiting to be saved (the MAL rule still counts)
  async function liveSaveNext() {
    const q0 = store.get('lsave', {}), k = Object.keys(q0).find(x => (q0[x] || []).length);
    if (!k || ui.sending || !me) return;
    ui.sending = true;
    try {
      const lock = store.get('sendLock', null);
      if (lock && lock.tab !== TAB && Date.now() - lock.at < 60000) return;
      store.set('sendLock', { tab: TAB, at: Date.now() });
      await sleep(250);
      if ((store.get('sendLock', {}) || {}).tab !== TAB || waitLeft()) return;
      const items = (store.get('lsave', {})[k] || []).slice(), part = [];
      let len = 0;
      for (const it of items) { if (part.length && len + it.x.length > SAVE_CHUNK) break; part.push(it); len += it.x.length + 2; }
      if (!part.length) return;
      const name = (friends().find(x => lower(x.name) === k) || { name: k }).name;
      const text = part.map(it => toBB(it.x)).join('\n\n') + '\n\n' + 'dmsk:' + part.map(it => it.id).join(',');
      const before = Math.max(0, ...msgsOf(name).filter(m => m.mine).map(m => m.id));
      let res = 'unsure', err = null;
      try { res = await sendThroughMal(name, text, COPY_SUBJ); } catch (e) { err = e; }
      let arrived = false;
      try { await readPage(true, 0); arrived = msgsOf(name).some(m => m.mine && m.id > before && isCopyMsg(m)); } catch (e) {}
      store.set('lastSend', Date.now());              // tried: the next try waits 30 s too
      if (arrived || (res === 'ok' && !err)) {
        const done = new Set(part.map(it => it.id)), q = store.get('lsave', {});
        q[k] = (q[k] || []).filter(it => !done.has(it.id)); if (!q[k].length) delete q[k];
        store.set('lsave', q);
        const sv = store.get('lsaved', {}); for (const id of done) sv[id] = Date.now(); store.set('lsaved', sv);
        if (/^Saving live/.test(ui.err)) ui.err = '';
      } else ui.err = 'Saving live messages into MAL: ' + (err ? err.message.replace(/\.$/, '') : 'MAL did not confirm it') + '. Tried again in 30 s.';
    } finally {
      ui.sending = false; store.set('sendLock', null);
      if (ui.open) render();
    }
  }
  // your own live messages leave Firebase a day after MAL has its copy
  async function liveCleanup(f) {
    const k = await liveKeyOf(f), a = store.get('fb', null);
    if (!k || !a) return;
    const sv = store.get('lsaved', {}), gone = {};
    for (const m of liveAll(f)) if (m.w === a.uid && sv[m.id] && Date.now() - sv[m.id] > LIVE_KEEP) gone[m.id] = null;
    if (!Object.keys(gone).length) return;
    const r = await fbReq('/' + LP + '/' + k.room + '/m', 'PATCH', gone);
    if (r.ok) { for (const id in gone) delete sv[id]; store.set('lsaved', sv); }
  }
  // the key: the newest key message between you two wins (both plugins end up on the same one)
  function keyOfMsg(m) { const b = bodies[m.id]; const x = b != null ? LIVE_RE.exec(b.replace(/<[^>]+>/g, '')) : null; return x ? x[1] : ''; }
  function liveFindKey(f) {
    const ks = msgsOf(f).filter(isKeyMsg);
    for (const m of ks) if (bodies[m.id] == null) loadBody(m);
    const top = ks.filter(m => keyOfMsg(m)).pop();
    if (!top || top.id <= store.get('lkid:' + lower(f), 0)) return;
    const raw = keyOfMsg(top), had = liveKeyRaw(f);
    store.set('lkid:' + lower(f), top.id);
    if (raw === had) return;
    store.set('lk:' + lower(f), raw); store.del('liveoff:' + lower(f));
    const heard = store.get('lheard', {}); if (heard[lower(f)] === undefined) { heard[lower(f)] = Date.now() - 60e3; store.set('lheard', heard); }
    if (ui.friend && lower(ui.friend) === lower(f)) { liveStream(f); render(); }
  }
  function liveStart(f) {
    const raw = b64e(crypto.getRandomValues(new Uint8Array(32)));
    store.set('lk:' + lower(f), raw);
    store.set('lkid:' + lower(f), Math.max(0, ...msgsOf(f).map(m => m.id)));   // only a NEWER key message replaces it
    store.del('liveoff:' + lower(f));
    const heard = store.get('lheard', {}); heard[lower(f)] = Date.now(); store.set('lheard', heard);
    // the key travels as one private MAL message (only you two can read it); it goes out with the 30 s queue
    const kq = store.get('lkeysend', {}); kq[lower(f)] = raw; store.set('lkeysend', kq);
    ui.err = ''; ui.note = 'Live chat is on. ' + f + '\'s plugin joins as soon as MAL has delivered the key (up to a minute).';
    liveStream(f); render();
  }
  async function liveKeySendNext() {                 // the key message, before anything else waits
    const kq = store.get('lkeysend', {}), k = Object.keys(kq)[0];
    if (!k || ui.sending) return false;
    ui.sending = true;
    try {
      const lock = store.get('sendLock', null);
      if (lock && lock.tab !== TAB && Date.now() - lock.at < 60000) return true;
      store.set('sendLock', { tab: TAB, at: Date.now() });
      await sleep(250);
      if ((store.get('sendLock', {}) || {}).tab !== TAB || waitLeft()) return true;
      const name = (friends().find(x => lower(x.name) === k) || { name: k }).name, raw = kq[k];
      let res = 'unsure', err = null;
      try { res = await sendThroughMal(name, '⚡ Live chat on (MAL DMs plugin): our messages arrive at once now and are still saved here.\n\ndmslive:' + raw, KEY_SUBJ); } catch (e) { err = e; }
      store.set('lastSend', Date.now());
      try { await readPage(true, 0); } catch (e) {}
      if (!err && res !== 'unsure' || msgsOf(name).some(m => m.mine && isKeyMsg(m) && m.id > (store.get('lkid:' + k, 0)))) {
        const q = store.get('lkeysend', {}); if (q[k] === raw) delete q[k]; store.set('lkeysend', q);
      } else ui.err = 'Turning on live chat: ' + (err ? err.message.replace(/\.$/, '') : 'MAL did not confirm the key message') + '. Tried again in 30 s.';
      return true;
    } finally { ui.sending = false; store.set('sendLock', null); if (ui.open) render(); }
  }
  function liveToggle(f) {
    if (!liveKeyRaw(f)) return liveStart(f);
    if (liveOn(f)) store.set('liveoff:' + lower(f), true); else store.del('liveoff:' + lower(f));
    ui.note = liveOn(f) ? 'Live chat is on.' : 'Sending through MAL again (live messages still arrive).';
    render();
  }
  // the open chat listens to Firebase (a live stream; checked every 20 s in the background otherwise)
  const stream = { f: '', es: null, at: 0, tries: 0, wait: 0 };
  function liveStop() { if (stream.es) { stream.es.close(); stream.es = null; } }
  async function liveStream(f) {
    liveStop(); stream.f = lower(f || '');
    const k = f ? await liveKeyOf(f) : null;
    if (!k || stream.f !== lower(f)) return;
    let a;
    try { a = await fbToken(); } catch (e) { return; }
    if (stream.f !== lower(f)) return;
    liveStop();
    const es = stream.es = new EventSource(FB.db + '/' + LP + '/' + k.room + '/m.json?auth=' + encodeURIComponent(a.tok));
    stream.at = Date.now();
    let data = {};
    const changed = async () => {
      const fresh = liveMerge(f, await liveDecode(k, data));
      if (stream.es !== es) return;
      if (fresh) { liveAnnounce(f); if (ui.open && ui.friend && lower(ui.friend) === lower(f)) renderChat(); else badge(); }
    };
    const onPut = (ev, patch) => {
      stream.at = Date.now(); stream.tries = 0;
      let d; try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (!d) return;
      const parts = String(d.path || '/').split('/').filter(Boolean);
      if (!parts.length) data = patch ? Object.assign(data, d.data || {}) : Object.assign({}, d.data || {});
      else if (parts.length === 1) { if (d.data === null) delete data[parts[0]]; else data[parts[0]] = patch ? Object.assign({}, data[parts[0]], d.data) : d.data; }
      else { liveFetch(f).then(n => { if (n && ui.friend && lower(ui.friend) === lower(f)) renderChat(); }).catch(() => {}); return; }
      changed();
    };
    es.addEventListener('put', ev => onPut(ev, false));
    es.addEventListener('patch', ev => onPut(ev, true));
    es.addEventListener('keep-alive', () => { stream.at = Date.now(); });
    es.addEventListener('auth_revoked', () => liveAgain(f, es, 500));
    es.addEventListener('cancel', () => liveAgain(f, es, 5000));
    es.onerror = () => liveAgain(f, es, Math.min(30e3, 2000 * 2 ** Math.min(stream.tries, 4)));
  }
  function liveAgain(f, es, wait) {
    if (stream.es !== es) return;
    liveStop();
    stream.tries++;
    if (stream.tries >= 2) { const fa = store.get('fb', null); if (fa && fa.exp) store.set('fb', Object.assign(fa, { exp: 0 })); }
    clearTimeout(stream.wait);
    stream.wait = setTimeout(() => { stream.wait = 0; if (stream.f === lower(f) && !stream.es) liveStream(f); }, wait);
  }
  function liveWatch() {                             // the open chat's stream: gone, closed or silent 75 s = start again
    const f = ui.open && ui.view === 'chat' ? ui.friend : '';
    if (!f || !liveKeyRaw(f)) { if (stream.es) liveStop(); stream.f = ''; return; }
    if (stream.f !== lower(f) || (!stream.wait && (!stream.es || stream.es.readyState === 2 || Date.now() - stream.at > 75e3))) liveStream(f);
  }
  // a MAL copy of live messages: hidden when every message in it is already shown as a live bubble
  function copyCovered(m) {
    const b = bodies[m.id];
    if (b == null) return true;                      // not read yet: hidden until we know (it is loaded right away)
    const x = SAVE_RE.exec(b.replace(/<[^>]+>/g, ''));
    if (!x) return false;
    const have = new Set(liveAll(m.who).map(l => l.id));
    return x[1].split(',').every(id => have.has(id));
  }

  // ---- update check (1.3.0) -----------------------------------------------------------
  const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
  const hasNewVer = () => { const u = store.get('upd', null); return !!(u && u.v && newer(u.v, VERSION)); };
  async function checkUpdate(force) {
    const u = store.get('upd', null) || {};
    if (!force && u.at && Date.now() - u.at < 3600e3) return true;
    store.set('upd', Object.assign(u, { at: Date.now() }));
    try {
      const r = await fetch(RAW + '?t=' + Date.now(), { cache: 'no-store', credentials: 'omit' });
      if (!r.ok) return false;
      const m = /@version\s+(\S+)/.exec((await r.text()).slice(0, 2000));
      if (!m) return false;
      store.set('upd', { at: Date.now(), v: m[1] });
      badge(); if (ui.open) render();
      return true;
    } catch (e) { return false; }
  }

  // ---- backgrounds (1.3.0): your own picture stays in this browser (IndexedDB) ---------------------
  function bgDb(mode, job) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('mdm-bg', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('pics', { keyPath: 'id' });
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const d = open.result, tx = d.transaction('pics', mode), q = job(tx.objectStore('pics'));
        tx.oncomplete = () => { d.close(); resolve(q.result); };
        tx.onerror = tx.onabort = () => { d.close(); reject(tx.error); };
      };
    });
  }
  let bgUrl = '', bgNote = '';
  async function loadBg() {
    if (opts.bg !== 'own') return applyBg();
    try { const p = await bgDb('readonly', st => st.get('pic')); if (bgUrl) URL.revokeObjectURL(bgUrl); bgUrl = p && p.blob ? URL.createObjectURL(p.blob) : ''; } catch (e) { bgUrl = ''; }
    applyBg();
  }
  function edgeColour(img) {                         // the picture's own edge colour fills the space beside it
    try {
      const c = document.createElement('canvas'); c.width = 32; c.height = 32;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0, 32, 32);
      const d = x.getImageData(0, 0, 32, 32).data; let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < 32; i++) for (const [px, py] of [[i, 0], [i, 31], [0, i], [31, i]]) { const o = (py * 32 + px) * 4; r += d[o]; g += d[o + 1]; b += d[o + 2]; n++; }
      return 'rgb(' + Math.round(r / n) + ',' + Math.round(g / n) + ',' + Math.round(b / n) + ')';
    } catch (e) { return ''; }
  }
  async function setOwnBg(file) {
    bgNote = '';
    if (!/^image\//.test(file.type)) { bgNote = 'That is not a picture.'; return render(); }
    if (file.size > 15 * 1048576) { bgNote = 'That picture is too big (15 MB at most).'; return render(); }
    try { await bgDb('readwrite', st => st.put({ id: 'pic', blob: file.slice(0, file.size, file.type) })); }
    catch (e) { bgNote = 'This browser would not keep it (a private window?).'; return render(); }
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { opts.bgEdge = edgeColour(img); opts.bg = 'own'; store.set('opts', opts); URL.revokeObjectURL(url); loadBg(); render(); };
    img.onerror = () => { bgNote = 'This browser cannot show that picture.'; URL.revokeObjectURL(url); render(); };
    img.src = url;
  }
  function applyBg() {
    panel.classList.toggle('mdm-light', opts.bg === 'light');
    ['mdm-s1', 'mdm-s2', 'mdm-s3'].forEach((c, i) => panel.classList.toggle(c, opts.size === i + 1));
    const own = opts.bg === 'own' && bgUrl, dim = Math.max(0, Math.min(0.85, +opts.bgDim || 0));
    panel.style.setProperty('--mdm-pic', own ? 'linear-gradient(rgba(0,0,0,' + dim + '),rgba(0,0,0,' + dim + ')), url("' + bgUrl + '") center / ' + (opts.bgFill ? 'cover' : 'contain') + ' no-repeat, ' + (opts.bgEdge || '#1c1f26') : 'none');
    panel.classList.toggle('mdm-pic', !!own);
  }

  // ---- stickers + emojis (1.3.0: the AniList DMs picker) -------------------------------------
  // ---- copied from AniList DMs by _dev/sync_from_anilist.py: stickers ----
  const EMOJI = [
    ['😀', 'Smileys', '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 ☺️ 😚 😙 🥲 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🫢 🫣 🤫 🤔 🫡 🤐 🤨 😐 😑 😶 🫥 😏 😒 🙄 😬 😮‍💨 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 😵‍💫 🤯 🤠 🥳 🥸 😎 🤓 🧐 😕 🫤 😟 🙁 ☹️ 😮 😯 😲 😳 🥺 🥹 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 ☠️ 💩 🤡 👹 👺 👻 👽 👾 🤖 😺 😸 😹 😻 😼 😽 🙀 😿 😾'],
    ['👋', 'Hands and people', '👋 🤚 🖐️ ✋ 🖖 🫱 🫲 👌 🤌 🤏 ✌️ 🤞 🫰 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 🫵 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 🫶 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪 👀 👁️ 👅 👄 🫦 🧠 🫀 🙇 🙋 🙆 🙅 🤷 🤦 💁 🙎 🙍 💃 🕺 🧍 🚶 🏃 🧎 🛌 🫂 👫 💑 👪'],
    ['❤️', 'Hearts and symbols', '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 🩷 🩵 💔 ❤️‍🔥 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 💌 💋 💯 💢 💥 💫 💦 💨 🕳️ 💬 💭 🗯️ 💤 ✨ ⭐ 🌟 ⚡ 🔥 🎉 🎊 ✅ ❌ ❓ ❗ ‼️ ⁉️ 🆗 🆒 🆕 🔞 ♾️ ⚠️ 🚫 ➡️ ⬅️ ⬆️ ⬇️ 🔁 🎵 🎶 ➕ ➖ ✖️ 💲 ©️ ™️'],
    ['🐺', 'Animals and nature', '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🦇 🐺 🐗 🐴 🦄 🐝 🦋 🐌 🐞 🐢 🐍 🦎 🐙 🦑 🦀 🐠 🐟 🐬 🐳 🦈 🐊 🦒 🐘 🦔 🐾 🐉 🌵 🎄 🌲 🌳 🌴 🌱 🌿 🍀 🍁 🍂 🍃 🌾 💐 🌷 🌹 🥀 🌺 🌸 🌼 🌻 🌞 🌝 🌚 🌙 🌎 🪐 ⭐ ☀️ 🌤️ ⛅ 🌧️ ⛈️ 🌩️ ❄️ ☃️ ⛄ 🌈 ☔ 🌊'],
    ['🍎', 'Food and drink', '🍎 🍏 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🥑 🥦 🌽 🥕 🥔 🍠 🥐 🍞 🥖 🧀 🥚 🍳 🥓 🍗 🍖 🌭 🍔 🍟 🍕 🥪 🌮 🌯 🍝 🍜 🍲 🍛 🍣 🍱 🥟 🍤 🍙 🍚 🍘 🍥 🍡 🍢 🍧 🍨 🍦 🥧 🧁 🍰 🎂 🍮 🍭 🍬 🍫 🍿 🍩 🍪 🥛 🍼 ☕ 🍵 🧋 🥤 🍶 🍺 🍻 🥂 🍷 🍸 🍹 🧃'],
    ['⚽', 'Activities and travel', '⚽ 🏀 🏈 ⚾ 🎾 🏐 🏓 🏸 🥊 🥋 ⛳ 🎣 🎿 🏂 🏋️ 🤸 🏆 🥇 🥈 🥉 🏅 🎖️ 🎫 🎟️ 🎭 🎨 🎬 🎤 🎧 🎼 🎹 🥁 🎷 🎺 🎸 🎻 🎲 ♟️ 🎯 🎳 🎮 🕹️ 🧩 🚗 🚕 🚌 🚓 🚑 🏎️ 🚲 🛵 ✈️ 🚀 🛸 🚂 🚢 ⛵ 🗼 🏯 🏰 ⛩️ 🗻 🏖️ 🏝️ 🎡 🎢 🎠 🌃 🌆 🌇 🌉 🎆 🎇 🏠 🏫 🏥'],
    ['💡', 'Objects', '⌚ 📱 💻 ⌨️ 🖥️ 🖨️ 🖱️ 💾 💿 📷 📸 📹 🎥 📺 📻 🎙️ ⏰ ⌛ ⏳ 💡 🔦 🕯️ 💸 💵 💰 💳 💎 🔧 🔨 ⚙️ 🔫 💣 🔪 🗡️ ⚔️ 🛡️ 🔮 💊 💉 🩹 🧸 🎁 🎈 🎀 🪄 🎏 🏮 📦 ✉️ 📩 📝 📖 📚 📓 📒 📌 📎 ✂️ 🔒 🔓 🔑 🗝️ 🛏️ 🛋️ 🚪 🪞 🧹 🧼 🛁 🚽 👑 💍 👓 🕶️ 🎒 👗 👘 👙 👠 👟 🧢 🎩'],
  ];
  const KAOMOJI = '(◕‿◕) | (｡◕‿◕｡) | (≧◡≦) | (✿◠‿◠) | ヽ(•‿•)ノ | (*^▽^*) | (^_^) | (^_^;) | (^▽^) | ٩(◕‿◕｡)۶ | (づ｡◕‿‿◕｡)づ | (っ˘ω˘ς) | (ﾉ◕ヮ◕)ﾉ*:･ﾟ✧ | ✧*｡٩(ˊᗜˋ*)و✧*｡ | (⁄ ⁄•⁄ω⁄•⁄ ⁄) | (〃▽〃) | (*/ω＼) | (´,,•ω•,,)♡ | (♡˙︶˙♡) | (｡♥‿♥｡) | (´｡• ᵕ •｡`) ♡ | (˘³˘)♥ | (ಥ﹏ಥ) | (╥﹏╥) | (；﹏；) | (T_T) | (´；ω；`) | (・_・;) | (￣ー￣) | (¬‿¬) | (¬_¬) | (ಠ_ಠ) | (╯°□°)╯︵ ┻━┻ | ┬─┬ノ( º _ ºノ) | (ง •̀_•́)ง | ᕦ(ò_óˇ)ᕤ | (•̀ᴗ•́)و | (⌐■_■) | ¯\\_(ツ)_/¯ | (￣▽￣)ノ | (・ω・)ノ | (^・ω・^ ) | ฅ^•ﻌ•^ฅ | (=^･ω･^=) | U・ᴥ・U | ʕ•ᴥ•ʔ | (｡•́︿•̀｡) | (っ- ‸ – ς) | (－_－) zzZ | (o_O) | (⊙_⊙) | Σ(°△°|||) | (°ロ°) ! | (＞﹏＜) | (*≧ω≦*) | (っ╹ᆺ╹)っ | ( ˘▽˘)っ♨ | (*￣▽￣)b | (๑˃ᴗ˂)ﻭ | ヾ(＾∇＾) | (っ´ω`c)'.split(' | ');
  const STICKERS = [["Waguri","701KV1GFYBRB04HTKS1VMRW8QT0","waguri kaoruko kaoruhana fragrant flower blooms with dignity kaoru hana wa rin to saku",[["Greetings",[["gwaguri-hi","Hi!","greeting hi hello hey wave gif"],["gwaguri-morning","Good morning","greeting good morning gm ohayo gif"],["gwaguri-night","Good night","greeting good night gn sleep oyasumi"],["gwaguri-bye","Bye bye!","greeting bye bye-bye goodbye cya see you wave gif"]]],["Happy",[["701K95G5FNWDVYMWDAD0WBJ8KF8","Yaaay","yaaay hype yay anime kaorukowaguri waguri kaoruko happy gif"],["701KCDP04MSK0Q2N2T1QAHGS9XE","Waguri Cheer","kaorukoevernight evernight kaoruko kaoruhana happy gif"],["701K25DH37YEV3AXSCQWT9CGTAB","Waguri Sway","wagurispin kaoruko happy gif"],["701M3CERSJXGFG7M9M17CF9BATZ","Waguri Dance","kaorukodance happy gif"],["701M30BX0A59D6ZSFKR3M30PQ5M","Waguri Happy","kaorukohappy happy gif"],["701M30BS5C183KWKZVX839S3Z52","Waguri Wow","kaorukowow happy"],["701JYKJQH6AEM5X2JC3MKRW0BTM","Waguri Laugh",":d kaorukowaguri waguri happy"]]],["Everyday",[["701KA23WWTXPTNTAK50GZHPZYZP","Waguri","kaoruko everyday gif"],["701JZJ25NEZC270FNVFKZ0RC6KX","Waguri","kaoruko kaoruhana everyday"],["701M30BVWJE9AYSKKGQ21G10NPY","Waguri Mhm","kaorukomhm everyday"],["701M30BT9WWSDK85AXA98JQ39Q6","Waguri Hmpf","kaorukohmmpf everyday"],["701M30BJ4DZPMJNGP5SH29PEEHB","Cinema","kaorukocinema everyday"],["701K681T0G460VHDVA28DSZKN1D","Absolute Cinema","kaoruhanacinema everyday"],["701KFSNDRNRATK16WTDRDMK64F4","Absolute Cinema","waguricinema waguri anime everyday"],["701KV1GFYBRB04HTKS1VMRW8QT0","Waguri Nom","wagurinom yummy nom anime dignity fragrant waguri everyday"],["701K1A6PY55GB4X5EJDBGVHFSBB","Waguri Stare","waguribaba everyday"]]],["GIFs: Happy",[["tTdCu1_KQmAc","Waguri happy","face purple hair blue eyes kaoruko waguri kaoru hana rin saku fragrant flower blooms dignity kikyo private academy romance rintaro tsumugi gif"],["twiXlo7cmMW8","Waguri happy","purple hair wearing white shirt smiling kaoruko waguri kaoru hana rin saku fragrant flower blooms dignity kikyo private academy romance gif"],["t0Hw9zFA4n0Y","Waguri happy","purple hair sitting table eyes closed ilovewaguri happy smile gif"],["thzqsw3u_MoY","Waguri happy","big smile face words yatta kaoruko waguri kaoru hana rin saku fragrant flower blooms dignity kikyo private academy romance rintaro tsumugi gif"],["tqcrwNsPv1XQ","Waguri happy","drawing black hair pink flowers jolly waguri kaoruko ffbwd happy smile gif"],["tgUP3bf_s600","Waguri happy","pink shirt smiling holding plate waguri kaoruko fragrant flower blooms dignity happy sparkle smile gif"],["tJ3egpn-HOwI","Waguri happy","purple hair smiling hands chin kauroko waguri smiles kaoru hana fragrant flower smile happy gif"],["tQfE0Dvcb3nI","Waguri happy","face words hai written below fragrant flower blooms dignity kaoruko waguri happy smile gif"],["tz_Ko7sR8wwA","Waguri happy","face purple hair kaoru hana rin saku waguri kaoruko happy smile gif"],["tF1eJS4Fb-WI","Waguri happy","face purple hair blue eyes fragrant flower blooms dignity kaoruko waguri happy smile gif"],["tA3zPIwf6BfQ","Waguri happy","drawing purple hair yellow flowers around kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku chew chewing eat eating nom gif"],["tKSZTmN6Ifak","Waguri happy","drawing wearing glasses white sweater waguri happy smile gif"],["tNIUS5b3x144","Waguri happy","face eyes closed hand fragrant flower blooms dignity kaoruko waguri happy smile gif"],["t7ddM67UZbgY","Waguri happy","face purple hair kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku happy smile gif"],["tDh8D_JDg_n0","Waguri happy","face purple hair kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku happy smile gif"],["tUI2lIyfY4Nc","Waguri happy","face red spot lip fragrant flower blooms dignity kaoruko waguri happy smile gif"],["tq0gZFwFjVn4","Waguri happy","drawing purple hair smiling eyes closed waguri happy smile gif"],["tqPnvooBblG8","Waguri happy","purple hair smiling hands face kaoruko kaoru waguri laughing cute hana fragrant flower blooms dignity happy smile gif"],["tcKRjPvdD-yU","Waguri happy","face eyes closed kaoruko waguri kaoru hana rin saku fragrant flower blooms dignity laugh laughing happy gif"],["t9M8RmRPMPh4","Waguri happy","face japanese writing bottom kaoruko waguri fragrant flower blooms dignity happy kaoru hana rin saku smile gif"],["t3n3Vf_m0kPc","Waguri happy","person holding spoon food front cafe country sign kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku cute eating yummy gif"],["tkz6FpT5yuig","Waguri happy","drawing eyes closed hand chin kaoruko happy smile gif"],["t_f0NLezoBrM","Waguri happy","drawing purple hair white shirt kaoruko smiling eating kaoru hana rin saku fragrant flower blooms dignity waguri romance happy smile gif"],["tMq1r9NeL12w","Waguri happy","sitting desk reading book purple background kaoruko waguri fragrant flower blooms dignity chibbi blushing kaoru hana rin saku happy smile gif"],["tzpbAcoWG6ZY","Waguri happy","braids holding cell phone front flowers fragrant flower blooms dignity kaoruko waguri kaoru hana rin saku cute chibi surprised looking gif"],["tPtlUQW3QKpY","Waguri happy","cartoon holding cell phone words back written kaoru hana rin saku fragrant flower blooms dignity kaoruko waguri chibi smartphone message gif"]]],["GIFs: Shy and love",[["tOQMh705geeo","Waguri shy and love","long black hair blue eyes scratching forehead kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku shy finger hand fidget gif"],["teCS_N1ZYbIs","Waguri shy and love","ponytail surprised look face fragrant flower blooms dignity kaoruko waguri shy blush gif"],["tkLIH5rrrYCA","Waguri shy and love","purple hair smiling eyes closed waguri kaoruko shy blush gif"],["t1gnjMU_3P54","Waguri shy and love","purple hair blue eyes looks surprised waguri kaoruko shy blush gif"],["tC8U6CBNrYFQ","Waguri shy and love","covering face cell phone waguri shy blush gif"],["tqlBBo7PzjQw","Waguri shy and love","face tear running down cheek kaoruko waguri fragrant flower blooms dignity shy blush gif"],["t-UKT62c7-44","Waguri shy and love","purple hair making face kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku stuffed cheeks square happy red smile smiling gif"],["tzhwOmqsJv_Q","Waguri shy and love","face blue eyes waguri kaoruko fragrant flower blooms dignity smirk smile kaoru hana rin saku shy blush gif"],["tebIwdKLkPds","Waguri shy and love","purple hair blue eyes wearing bow waguri rintaro fragrant flower blooms dignity subaru beautiful shy blush gif"],["tlRDinT6xYOQ","Waguri shy and love","blue eyes smiling fragrant flower blooms dignity kaoruko waguri shy blush gif"],["t9YSFJYJbkDY","Waguri shy and love","blue eyes waguri shy blush gif"],["tikxuu-0mIgA","Waguri shy and love","purple hair smiling flowers around kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku cheeks chew chewing happy flowery red gif"],["t4Ao-e6zv7RM","Waguri shy and love","purple hair white shirt smiling eyes closed kaoru hana rin saku kaoroku waguri fragrant flower blooms dignity romance holding face gif"],["t12elimbdPps","Waguri shy and love","blue eyes white shirt fragrant flower blooms dignity kaoru hana rin saku kaoruko waguri shy blush gif"],["tgL4YvP_j5XU","Waguri shy and love","face tears coming out eyes waguri fragrant flower blooms dignity tsumugi fragnant kaoru hana rin saku shy blush gif"],["tTioErzl5-XY","Waguri shy and love","purple hair covering mouth hands fragrant flower blooms dignity kaoru hana rin saku kaoruko waguri shy blush gif"],["tMBRjWetQQ00","Waguri shy and love","purple hair blue eyes smiles hands chin kaoruko waguri fragrant flower blooms dignity shy blush gif"],["tjZE_kW9KvJ8","Waguri shy and love","face long black hair blue eyes kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku shy open opening notice noticing curtain gif"],["tj0MiMYksOS8","Waguri shy and love","face mouth open kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku cute blush blushing happy smile smiling joy overjoyed gif"],["tZRHkZS8RtJ0","Waguri shy and love","purple hair blue eyes smiling for camera waguri kaoruko fragrant flower blooms dignity kaoru hana rin saku shy blush gif"],["twrY_4QOMXrA","Waguri shy and love","person face few letters kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku cute blush blushing red cheeks embarrassed gif"],["tCChrygtDC2Y","Waguri shy and love","face watermark that says mewnblyg waguri smile fragrant flower blooms dignity shy blush gif"],["tUJ47htPcE5c","Waguri shy and love","covering face hand while looking cell phone kaoruko waguri happy texting glad fragrant flower blooms dignity cute shy blush gif"]]],["GIFs: Everyday",[["tBQVULwR8-TY","Waguri everyday","cartoon long black hair blue eyes dance chibi kaoruko gif"],["tMdz2s-fOMgg","Waguri everyday","cartoon drawing long hair blue eyes fragrant flower blooms dignity kaoruko waguri kaoru hana rin saku lonely dance gif"],["tn6vDYpQOqEk","Waguri everyday","long dark hair blue eyes smiling kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku cute headtilt head tilt tilting smile gif"],["tYp4L39_mvtw","Waguri everyday","talking cell phone chinese writing bottom right kaoruko waguri fragrant flower blooms dignity annoying kaoru hana rin saku calling gif"],["tz1MZLrMjb4A","Waguri everyday","cartoon standing front window arms air waguri fragrant flower blooms dignity kaoruko gif"],["tLPc6wWZb9HE","Waguri everyday","face chinese writing kaoruhana gif"],["tWMRHrfBlNmE","Waguri everyday","cartoon drawing plant foreground animated corner kaoruko waguri frag kaoru hana rin saku gif"],["tMbY1hO_6C_Q","Waguri everyday","cartoon pink dress cute waguri gif"],["tkFhCJPpEdHU","Waguri everyday","person eyes chinese writing behind them kaoruhana gif"],["tVzUAfOiDULk","Waguri everyday","sits bed teddy bear background kaoruko waguri kicking feet blushing fragrant flower blooms dignity gif"],["tqM20_uaWw_U","Waguri everyday","blue eyes waguri kaoruko kaoru hana rin saku fragrant flower blooms dignity stare gif"],["tU62PMsm03zs","Waguri everyday","face words commentario tik tok bottom kaoruko kaoru hana rin saku waguri gif"],["tOS45TjNFK4o","Waguri everyday","long black hair wearing white shirt pink dress kaoruko wave hello bye haoruko kaoru hana rin saku rintaro subaru gif"],["tGyuGoM1OkEM","Waguri everyday","purple hair blue eyes looks camera kaoruko waguri kaoru hana rin saku fragrant flower blooms dignity kikyo private academy romance rintaro gif"],["tXA6_dE7q6BU","Waguri everyday","purple hair kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku gif"],["tX_LnwjUutpE","Waguri everyday","long black hair smiling eyes closed blowing wind kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku cute leaves blow windy gif"],["tttJH4ujwboM","Waguri everyday","pink dress stands front man kaoruko waguri gif"],["tzNbVX4kCjuQ","Waguri everyday","cartoon standing front window waving kaoruko waguri kaoru hana rin saku happy yay funny yippee cute jump jumping wave gif"],["turChzCzOV3Q","Waguri everyday","woman long purple hair standing front tree kaoru hana rin saku fragrant flower waguri kaoruko gif"],["tsSTahtnbF6k","Waguri everyday","long black hair sitting table fork fragrant flower blooms dignity kaoruko gif"],["t1RTmQ8fzhSU","Waguri everyday","pink sweater stands sidewalk city kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku cute waving bye gif"],["twj3dqQMvQ00","Waguri everyday","braided hair holding cell phone fragrant flower blooms dignity kaoruko waguri kaoru hana rin saku kawaii cute happy thinking you about gif"],["t-xIWuPunNoc","Waguri everyday","long black hair blue eyes wearing sailor uniform kaoru hana rin saku kaoruko waguri cute gif"],["tEGjg_N9hmK0","Waguri everyday","pink sweater waving hands fragrant flower blooms dignity kaoruko waguri kaoru hana rin saku cute adorable kawaii sad surprised shocked let gif"],["tNoY0azAgalw","Waguri everyday","face blue eyes fragrant flower blooms dignity kaoruko waguri kaoru hana rin saku cute shy embarrassed blushing blush nervous awkward gif"],["t2Vs9xt_CX9M","Waguri everyday","purple hair blue eyes fragrant flower blooms dignity kaoruko waguri kaoru hana rin saku cute adorable kawaii shy embarrassed nervous gif"],["t6MP-ChDkYNk","Waguri everyday","braids blue eyes holding phone fragrant flower blooms dignity kaoruko waguri kaoru hana rin saku cute adorable kawaii looking surprised gif"],["t783te4IEHoo","Waguri everyday","long black hair blue eyes smiling for camera kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku cute smile happy leaves wind gif"],["tubFBe1pSFQo","Waguri everyday","purple hair holding phone kaoru hana rin saku waguri kaoroku blushing romance flustered flushed pensive fragrant flower blooms dignity gif"],["tDgZCjiJiOmA","Waguri everyday","face purple hair blue eyes kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku expression shy blush blushing flustered black gif"],["tMoaGff0ZE6g","Waguri everyday","drawing long purple hair white dress kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku shy black flow flowing flutter gif"],["tlHgVRGyttsk","Waguri everyday","long hair standing front fence that says red kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku cute turn turning around gif"],["t7g2q49UKY54","Waguri everyday","long black hair blue eyes looking something kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku shy gleam gleaming glisten gif"],["tCUh7njWUESc","Waguri everyday","cartoon long black hair blue eyes tiktok video kaoruko fragrant flower blooms dignity kaoru hana rin saku gif"],["thUAo6zLfuxk","Waguri everyday","looking out window striped curtain kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku curtains open opening draw drawing gif"],["tsaOAfF_zx6U","Waguri everyday","cartoon standing window arms outstretched kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku shy black hair chibi low res gif"]]],["GIFs: Food and fun",[["tCmNFPHRB7WU","Waguri food and fun","black white drawing looking cupcakes cakes devouring kaoruko waguri hungry kaoru hana cake fragrant flower blooms dignity eat happy food gif"],["tvsl6ZcUY2mA","Waguri food and fun","sitting table front door that says toilet kaoruko waguri fragrant flower blooms dignity chibbi kaoru hana rin saku food cake eat absolute gif"],["tfFUJMjk51tE","Waguri food and fun","pink sweater waving hands front window absolute cinema waguri saif food cake gif"],["tPjGbKkhZ_wU","Waguri food and fun","surprised look face words absolute cinema above waguri kaoruko fragrant flower blooms dignity food cake gif"],["tpP37nP3CIqU","Waguri food and fun","drawing words absolute cinema below waguri bloom kaoruko food cake gif"],["t24UZ7TnUowk","Waguri food and fun","poster for absolute cinema shows waving hand waguri kaoruko fragrant flower blooms dignity meme food cake gif"],["ty5GWxKoHug8","Waguri food and fun","surprised look face words absolute cinema behind waguri kaoruko kaoru fragrant flower hana rin saku that blooms dignity food cake gif"]]],["GIFs: With friends",[["tzYvQHMYg89M","Waguri with friends","couple girls standing next each other kaoruko waguri fragrant flower blooms dignity kaoru hana rin saku subaru hoshina wtf stare gape gaze gif"],["ts4vhN3nMg7w","Waguri with friends","two girls question mark above them kaoruko subaru confused fragrant flower blooms dignity waguri kaoru hana rin saku rintaro gif"],["tW6am4P0fzEY","Waguri with friends","long white hair touches head another waguri kaoruko pat subaru fragrant flower blooms dignity rintaro gif"],["tpG1H381kj_w","Waguri with friends","two girls standing next each other screen that says scene waguri kaoruko kaoru hana fragrant flower blooms subaru rintaro gif"],["tpYVy4Wj1Vns","Waguri with friends","man woman standing next each other sidewalk front building fragrant flower blooms dignity subaru rintaro gif"],["tlq15Ldd6sno","Waguri with friends","boy standing next each other looking holding book kaoruko waguri rintaro tsumugi kaoru hana rin saku fragrant flower blooms dignity subaru gif"]]]]],["Doro","701H91BXM100001ZDGA8NK0FWXZ","doro nikke",[["Greetings",[["gdoro-hi","Hi!","greeting hi hello hey wave hi! dorowave gif"],["gdoro-morning","Good morning","greeting good morning gm ohayo good morning doro spin gif"],["gdoro-night","Good night","greeting good night gn sleep oyasumi good night dorosleep gif"],["gdoro-night2","Good night","greeting good night gn sleep oyasumi good night dorosleep gif"],["gdoro-night3","Good night","greeting good night gn sleep oyasumi good night dorofamilysleep"],["gdoro-bye","Bye bye!","greeting bye bye-bye goodbye cya see you wave dorowave gif"]]],["Happy",[["701HX8Z3C58000FSH5B5BKDQF29","Doro Partying","doropartying gif"],["701HH4HNHW80000CBYC38A7EG7R","Doro Spin","dorospin gif"],["701KDX4YM5JV7K8CWEW9SFFZQM4","dorowave","gif"],["701JJX7SVAZGF7DF5GJREF9NJ1N","Pog","doropog"],["701J3PJ9RR00006H6JAMR0F89E4","Clap","doroclap gif"],["701JR0JHBX463EX7ZR38MSDGXTZ","Giga Doro","gigadoro gif"],["701KFXBY3XMT136BFZ0YK70PVAS","Clap","doroclap gif"],["701K18KZF83ZRFCC38XRGFFW8T9","Hop","dorohop gif"],["701JQ23A9S4CFFWNZNJMG6GACY2","Doro Vibe","dorovibe gif"],["701JYKNMXXH8HTQ910SWFTX3JKS","Spin","dorospin gif"],["701JYKHJDHBWKWSRYK638TYYQ4N","Chair Spin","dorochairspin gif"],["701JZ1DNQ239Z50291569WKQ76T","EZ","doroez"],["701K7YGRXF00V5T9SMDBYAXC1TQ","Birthday","dorobirthday gif"],["701KVGPCC1D73WA6C5TB7FYWGVP","JAM","dorojam gif"],["701JZ05SZPB1PEVHW20HYC35AWR","GIGAdoro","gif"],["701KMFABZSBC7R3WYCCSGKGQEDN","Flex","doroflex gif"],["701JYMDC7GS7ZV4FPBGWHS47A98","dorobreakdance","gif"],["701JY2HJNQWSK8G45MR0JJGV2EB","Music","doromusic gif"]]],["Love",[["701JKVGQY0W9557BY595P98SRZQ","Dorose",""],["701KA69K2TZB4J5AZ8EKYAWXZH9","Paws","doropaws gif"],["701KHSA2P2X304Z98DWDWP5VPBR","Heart","doroheart gif"],["701JYV6FDMH6DCVB6GDXJJF1WMS","Hug","dorohug"]]],["Everyday",[["701H91BXM100001ZDGA8NK0FWXZ","Doro",""],["701H9KPH6ER0002HW4KQ824X9HZ","doro",""],["701HNRZEXZ00000X4ZG70YHBVZ6","Doro",""],["701JM92WNTS16NK6GGB52PNRG53","doro","gif"],["701M41TJY1STQ1KW842TQ47BED9","Doro",""],["701KH3KEVV8CPVSCH2B756PYG59","Doro",""],["701KH4M1Y9K95MVXTX0VJ7S4H0V","Doro",""],["701M6SV74AF43BH7GP0980ZMNYA","Doro",""],["701M558TCX1D485PTC0JS9T1TPN","Doro",""],["701KYT4NQ6QJCQA2N3J5AE4E7F3","Doro","gif"],["701KRJWK8RC32H32PXP7Q2QE3GN","doro","gif"],["701KH57Q1KGP43RZ8J8KKHBP3EW","Doro",""],["701JXXY8FFR83F2XTTSG1C3XY3R","doro",""],["701HEJ51MGG000D9HKF0SAN27RX","dororunning","gif"],["701J0KE70XR000BMH9V93EWQ6XB","Doro Walk","dorowalk gif"],["701JD7YKTDEFGP0VSAB34WBPBQ2","DORORO",""],["701HH5K2WM8000C0D36QYRF5N9H","Padoro",""],["701HGK9TH0G00041QFYYP2BHNBQ","doroge","gif"],["701HGSR1HYR0006PT540TKNWFT2","dorodash","gif"],["701JDQJ2147NW0P1DKNQD64MXT4","Doro Alienpls","doroalienpls gif"],["701HH5JZM4G0000VN34YMH9B546","Doromas",""],["701HCNX8JPR000BF7H2V3FS04D4","dororopinne","gif"],["701JQ59A9H62BNRVN1REXVYNHA7","vivian Doro","viviandoro"],["701K16QZG7WTWVFX3SR6YHZDN1X","Staring","dorostaring gif"],["701JSD2W4CVXM7NDC6PP73DS8FA","Shuffle","doroshuffle gif"],["701K8TT3AY6HFZYQJT82JW4K42S","dorow","gif"],["701HTMTTSB8000EAQ2CEPNFPMFF","Doro Wut Da Hel","dorowutdahel"],["701K5P4VQBJTDK9KE4C3835R5ZX","Chatting","dorochatting gif"],["701JWSR3ZZEDNH26XZ5STMYZ247","Laundry","dorolaundry gif"],["701JNBVRT05943K9NVSAKYGCDN9","Doro Assemble","doroassemble gif"],["701K8TSMZSAF9Q4F8M6JCZZ5BW2","doroyalty",""],["701J9F42KCR0001NDPTMGEE6FJ6","dorobrero",""],["701K98QZGQ3HWWWS6SAGGMX5BQ7","fatdoro",""],["701JSH0380H9PWNCNHY011P5VBE","Bald","dorobald gif"],["701K55REG1AGTY341H1P1AH8MQ5","Mhm","doromhm gif"],["701HEJ4VP2R000CYP3D2B72X816","musandoro","gif"],["701KEPD018E2WRM1YFR51PQ2E6X","Pls","doropls gif"],["701KAV6E790TQRWQP1M4PSW1X59","Work","dorowork gif"],["701JWHTX0EHTCG8W20KA29E8F3H","Fat","dorofat gif"],["701KSC6S82FVQ3D86AMBGG3Y55Q","Doro Mount00","doromount00 gif"],["701K11FZG4JRH33Z3S2W50ZCMT4","Mop","doromop gif"],["701K16XEBZWJCAJDF3P6B6MWE5X","Rain","dororain gif"],["701J7KZ0N8800095HSJ1PN3ZQ6K","Dorover",""],["701JW67KME68GDJ13NY4H7QPTP0","Cindorolla",""],["701KE0YRQK7P6Y7JZ57S9N3E03B","Steer","dorosteer gif"],["701JZ06SVYTHRT2AWB0ZC2V51HF","Gaming","dorogaming gif"],["701KGZXJJWEPXQFBMM2SBZST4HJ","Cmere","dorocmere gif"],["701JR9ZXJDA7P7CS5MHV3WNHR37","Dorobecca",""],["701J2D7BEG800025HNEJSHHDA1R","Topaz Doro","topazdoro"],["701JY2HQFYSR9ESN3BFGXGAR38C","Vroom","dorovroom gif"],["701KE4XC6N036DR4EZE39EDKNX7","Pls","doropls gif"],["701KK85HRG0YJ2YBSTCHQFPH6J9","Pv P","doropvp gif"],["701JZ06RG1QHM9V4A2YHS8PKC69","hes Doro","hesdoro gif"],["701JWMVZWE5S9V9CCQT3JRHF2S0","Absolute Doroma","absolutedoroma"],["701KDX4MAKHS7AKSC14JNNFXHN6","baldoro","gif"],["701JY2J0XAB7HPH79SD3WMF0EWP","Peace","doropeace gif"],["701JEGBYH9DTW1DX69FNP9K4V00","Dorothy On Doro","dorothyondoro gif"],["701KQBP5XWWD1WDMJFGAH8TYYC8","Sit","dorosit gif"],["701KF64CX7H85BF4XRDFW2FJDC5","doromath","gif"],["701JZMANVWBW5HSWKWAA4VS686T","Mouse","doromouse"],["701K7MSH1SKSCSXQTEN2652JQ2V","lucia Doro","luciadoro"],["701J1F65Z80000FQRZQPZ7GH8YT","Ceci","doroceci"],["701KHXTMWXYWP6SBXZ8E7TQTEQB","Towel","dorotowel gif"],["701KEXSHTN772027NY2DR161R4M","Whale","dorowhale"],["701KCNVWK52SQ7QRBXTNZAQRBFQ","Tableflip","dorotableflip gif"],["701JWHVYBC1W210ZN5A4V9XQ7KP","Clean","doroclean gif"],["701JVXZT2NGPMR61WGWCJXZCSTS","Glorp PLS","doroglorppls gif"],["701JZ979TYCPVFH43NNPEYBV0DP","Doro Spider2","dorospider2 gif"],["701JWHTR8S06T712DV9R0ZBSHND","Walking","dorowalking gif"],["701KK9YJ6Y7WETRPRDY2AVMXE16","FBI","dorofbi"],["701KASA6XX3TSYJ3BK3GGBZEFB1","Doro Ye","doroye gif"],["701JQ233YY7N6NZPM6Z45S6670B","Doro Multiplication","doromultiplication gif"],["701KF647BZ6PFF4TNW05TKQP5W8","Ride","dororide gif"],["701KF642B5BZ317H007Q62WWSTA","Pray","doropray"],["701JZ06YQETZVFEXCPT68X0P1GX","Sus","dorosus"],["701JY2HPAZBFG3MKGFXP0GZAKYJ","Skate","doroskate gif"],["701K2SZE0TG3V7QS3RW16G00T9W","Doro BEAM","dorobeam gif"],["701K0D2Z02GRMXRYHGD1XAE26MB","doroshower",""],["701KF64V4WZYNYB840DKAQT6DQ0","Pounce","doropounce gif"],["701JZ0CTDTSX7W2FR6KFPGYPNGA","Walking","dorowalking gif"],["701KQZN7Q4VYJZHQRR7J1TBVJTN","Hydrate","dorohydrate gif"],["701KCD8R9ME9E85VD1W1MKCVD3M","Poke","doropoke gif"],["701KHR8R424TPSHHS9N3RR86H7K","Dorodan","gif"],["701KH0B80JY8ZAV329959ADR68J","MINE","doromine gif"],["701K0Z1B9462KXTG9VTBKD2AH9T","doroclowntime","gif"],["701KWRHRNZH4THTCTSZ4544SHFX","Clean","doroclean gif"],["701KQZNCQ7SNPKT5E1Y7GE733BP","Moves","doromoves gif"],["701KBT79HSPJTA2XBRRHSHKVX23","Trolley Problem","dorotrolleyproblem gif"],["701JXKZ40N72SSABMPMED73HBM9","very Doro","verydoro gif"],["701JS2ZQ204PKTCZQ2BZMGWBW4P","Do Rover","dorover gif"],["701KZNGGVKJ5B6FP9R79HBXYJSR","doroxdx",""],["701KX5SW80TRYMCS3E1YC41JW1C","Wash","dorowash gif"],["701KVHWJPPCWRTKQZV424YVQX4T","Dorocclesia",""],["701KPQNCW0F67GG8P44HYHVQ38T","Boat","doroboat gif"],["701KMGQGYXNVD5EWQ0SFGXTK0FR","Burn","doroburn gif"],["701KEP2FM7TBGNMZVWF3BX4NRD4","Better Doro","betterdoro gif"],["701KCBX4SRN62C2TDRMTWVCTXME","My Doro","mydoro"],["701K4CVVM9VYET07ED8CB3ZK6FP","Doronet",""],["701K16RNBD0MT06N0ZSR0WJRMVH","doroctor",""],["701KCCAME5ZTRDHTGPX35YWZR56","dorobutton","gif"],["701JZANCYQ7D8CPPWRW78E9K11K","doro7",""]]],["Food",[["701HZ1XFEDG0006QBT86J97ZBQY","dorolick","gif"],["701KENQVC0DYQ8MJAEN8WFFBVHA","Doro Lick","dorolick gif"],["701JAHTYGK80007S4CD23BYQX9M","Burger","doroburger gif"],["701J839PBBG000E0691W9XKBB9W","Lemon","dorolemon gif"],["701HGNW45C80003H2W0VZEG3V75","Doro Burger","doroburger gif"],["701KF6491WNKGJGF95STX7RY6JF","Cabbage","dorocabbage gif"],["701KE6A2Y1916YH408KSY2022VF","Cooked","dorocooked"],["701JDQHCQCRWRW7HE7PSGWCKD82","Spit","dorospit"],["701KDX4K4E93FSGFQTRRJN8ZS8S","doroeat","gif"],["701K7YFQAXFB4XKB48W750Y0X74","Fish","dorofish gif"],["701JWHTNM2CCPMNN34CZF302G5F","Sip","dorosip gif"],["701JPVSRPJ0W65DEQ43CQY9VTFK","dorocarrot","gif"],["701KF647Y5BBG4QH3MW7FNW8F3P","Grill","dorogrill gif"],["701M18GTC7A7CWTKPZH23SEE7SY","Drum","dorodrum gif"],["701JYV6X0J7FFPDYS1DT3FWB6PQ","Popcorn","doropopcorn gif"],["701KRV086WPMM9VVT6D96W7RHB0","Snack","dorosnack gif"],["701JQARKFEHFZNN621HK12X0WD6","Hotdog","dorohotdog"]]],["Sad",[["701JPK4S8DABD8KPZBGH2ZD7X0P","Bedge","dorobedge"],["701JYKK9RX2SW87KFP1HG22SN67","Despair","dorodespair gif"],["701JDQMDS8F40Z35265H39EST14","Doro Sad","dorosad"],["701K16T66NSVTKH7AGCKKBXKPNP","Agony","doroagony gif"],["701K15MXMJXN6GVZGP9P0K6QCEQ","Ghost","doroghost gif"],["701JRZWWS02KDVY5PQDR94P6AB5","dorobedge","gif"],["701JQ21BZ1BN8E56CC8TVVQS5J9","Paint","doropaint gif"],["701JZ1CMZQS9NTCCZF1P7858Y5X","Cry","dorocry"],["701M49MQMTMP59XW4RBW1NPP96Z","Cry","dorocry gif"],["701K8R1VCBKNHRRZSK5AX9QDWR6","Doro Broke","dorobroke"]]],["Angry",[["701HRNAY470000BHQXQHS94QHSK","Doro Think","dorothink gif"],["701JRYWRB6X3M3JS1G758C70ADY","Doro Whip","dorowhip gif"],["701JYPFJ0QQY29GJNMV5BN19KPD","Combat","dorocombat gif"],["701HGNW1N9R0002M8Y9HFS178CB","Doro Punch","doropunch gif"],["701JZ0CNH8BWEC6GPH52XASJNYJ","Sword","dorosword gif"],["701JXCC6PK2DJMBW2ZYDC452WVK","Whip","dorowhip gif"],["701K956EVVNJPF54S7QVWBFJZDK","Doro Stare","dorostare gif"],["701JXBDVWG7DXQS7CNQPB9FEAKB","Lurk","dorolurk"],["701JGFAJBT1DXP50B6BH6FK6728","HUH","dorohuh"],["701KHRXG77400V3NY0PEF6GYWGP","Punches","doropunches gif"],["701HG9GWXF00009TGSG6CDVKV00","Soldier","dorosoldier"],["701JWHTG0Z4DEGCCHR9HFVFQ9RJ","BONK","dorobonk gif"],["701JYKJ4TVP2SFN4XYXWRR7MVRJ","Gun","dorogun gif"],["701KGRM26EVXJ0W79RCJ3BCBA55","dorokick","gif"],["701KBQETMVP9748TV87CSZGEX3V","GUN","dorogun gif"],["701JWHW3TKDRSKAY4FJ6QJQABMM","PUNCH","doropunch gif"],["701JYPEQQWBG2Y0BPK4KE26442E","Attack","doroattack gif"],["701JSVC8C4189QATNCSDXZRQDPK","Stealth","dorostealth gif"],["701JS1ZPG249N16WH7HH446ZRSP","Doro Big Iron","dorobigiron"],["701JYMDJ8NFB9DYSB4A14C45C7Z","dorobite","gif"],["701K16Y8HS1JTM1FPBDV877RTYZ","Blade","doroblade gif"],["701KK84EWV8VDCJM69SS422N8JM","Slash","doroslash gif"],["701K5P379091JEDTP3SPCQ7AQZY","Hide","dorohide gif"],["701KX2Q8YN7B22AD2JM824E938N","Cavalry","dorocavalry gif"],["701KEGVTAVCY3K0ZY0K1W347M7K","doroconfused",""]]]]],["Spice and Wolf","701H9YDDHP800070TQ23BQSZDAT","holo spice and wolf horo wolf",[["Greetings",[["gholo-hi","Hi!","greeting hi hello hey wave hi! holo thanks gif"],["gholo-morning","Good morning","greeting good morning gm ohayo good morning holo ohio"],["gholo-night","Good night","greeting good night gn sleep oyasumi good night holo comfy"],["gholo-bye","Bye bye!","greeting bye bye-bye goodbye cya see you wave holo gif"]]],["Happy",[["701J88NHQTG0005G1FWF2H9X63B","Holo Please","ookami holoplease gif"],["701J88NCRMR000A5QBDAQ50Y8PG","Holo Thanks","ookami holothanks gif"],["701KF8C7286FS7Q8RXMWHP63BZ3","Smug","ookami holosmug gif"],["701KF8BPESCNVFS3AG36D4X4TJD","Jamming","ookami holojamming gif"],["701J88MWH3R0001NDPTMGEE2XE2","Holo Please","ookami holoplease gif"],["f224971","Holo Smug","ookami holosmug"]]],["Love",[["701J8NBSG0G000CMXA6E48EYW89","Horoohehe","ookami"],["f111306","Holo Comfy","ookami holocomfy"],["f45149","Holo Love","ookami hololove"],["f705593","Holo Wub","ookami holowub"]]],["Everyday",[["701H9YDDHP800070TQ23BQSZDAT","Holo Sway","ookami holosway gif"],["701KF8C4ZXH0SMAPVPXD3JXF5BN","merry Woofmas","ookami merrywoofmas gif"],["701KGZN2G80F4JFANNHN5E7TR72","Holo Distracted","ookami holodistracted"],["f26653","Comeon","ookami holocomeon"],["f45153","Holo Annoyed","ookami holoannoyed"],["f430138","Holo Ohio","ookami holoohio"],["f705592","Holo Come On","ookami lawrence holocomeon"],["f568870","Spiceandwolf1","ookami lawrence"]]],["Food",[["f241818","Holo Nom","ookami holonom"],["f224973","Holo Apple","ookami holoapple"],["f705568","Holohungry","ookami"]]],["Sad",[["701FMX4DD30000EXJQ7MWJVR27A","Sad","ookami holosad"],["f241817","Holo Sad","ookami holosad"],["f354955","Sad","ookami holosad"]]],["Angry",[["701FMX44PRR00071FCSB63SAG99","Think","ookami holothink"],["701GBFKK450000AF0BSVWTQ8KF5","Facepalm","ookami holofacepalm"],["701KF8B5DNEM8DZB9ZX0JTGAQ0S","Rawr","ookami holorawr gif"],["701KF8B20F4F9HDJAMWXDJ8DNVP","Nopers","ookami holonopers gif"],["701GJ61CZBR000ESWVMVCRZ1FVY","Horo HMM","ookami horohmm"],["701J88N7TE80001SY9P44WA30RA","Holo Angry","ookami holoangry gif"],["701J88MXS500006NP3M7JY4FWQ5","Holo Angry","ookami holoangry gif"],["f95323","Holo Stare","ookami holostare"],["f276186","Thinking","ookami holothinking"],["f353441","Angery","ookami holoangery"],["f633276","Horo HMM","ookami horohmm"]]],["GIFs: Hi and wave",[["ttIsWmI8xekQ","Holo hi","hi hello hey wave a girl with a fox ear is waving her hand holo wise wolf gif"],["t_PTGhnvSmuk","Holo hi","hi hello hey wave a girl with a cat ear on her head is waving holo wise wolf gif"]]],["GIFs: Happy",[["tAX45YFxVLiM","Holo happy","happy smile laugh a girl with a cat ear on her head is pointing holo wise wolf gif"],["tNVZZyfIogig","Holo happy","happy smile laugh a girl with fox ears and a fox tail is smiling holo wise wolf gif"],["taUAErNrbD24","Holo happy","happy smile laugh a girl with fox ears and red eyes smiles holo wise wolf gif"],["tCBDVNM4qcQU","Holo happy","happy smile laugh a girl with a cat ear on her head is pointing at herself holo wise wolf gif"],["tmct1kJQf4p0","Holo happy","happy smile laugh a girl with cat ears is pointing up with both hands holo wise wolf gif"],["tgI1yB-2j9Nw","Holo happy","happy smile laugh a crunchyroll ad with a girl with cat ears pointing at something holo wise wolf gif"],["tE0fv94r7AXc","Holo happy","happy smile laugh a girl with a cat ear on her head is pointing up holo wise wolf gif"],["tnndL2zIfrFo","Holo happy","happy smile laugh a girl with fox ears and red eyes is pointing at something holo wise wolf gif"],["tRGX4mF7bKNU","Holo happy","happy smile laugh a girl with cat ears is sitting down with her eyes closed and her arms outstretched holo wise wolf gif"],["tBNzEbf02KkY","Holo happy","happy smile laugh a girl with cat ears is sitting in front of a fire holding a cup holo wise wolf gif"],["ttUTFNxmoOmc","Holo happy","happy smile laugh a close up of a girl with a fox tail holo wise wolf gif"],["tz33bIJZrPz0","Holo happy","happy smile laugh a cartoon of a girl with a cat ears eating an apple holo wise wolf gif"],["tnN59_SciYa0","Holo happy","happy smile laugh a girl with cat ears and red eyes is smiling and says good morning holo wise wolf gif"],["tk2jOEIntMh0","Holo happy","happy smile laugh a girl with fox ears is standing in a field with trees in the background holo wise wolf gif"],["t_haWwdmfDis","Holo happy","happy smile laugh a girl with long brown hair and red eyes is wearing a pink shirt holo wise wolf gif"],["tSH99we_XvXs","Holo happy","happy smile laugh a girl with cat ears and red eyes is smiling holo wise wolf gif"]]],["GIFs: Smug",[["tGJ09of1ddBw","Holo smug","smug grin tease a close up of a girl s face with closed eyes holo wise wolf gif"]]],["GIFs: Shy and love",[["tVOlEJioolek","Holo shy","shy blush love lawrence a girl with fox ears is petting the head of a man holo wise wolf gif"],["tMGTjNEPGSWo","Holo shy","shy blush love lawrence a man and a woman are standing next to each other in a scene from an anime holo wise wolf gif"],["tEIQYmVqQWhk","Holo shy","shy blush love lawrence a man and a girl are standing next to each other and the girl is wearing a head scarf holo wise wolf gif"],["tP2sEgzSFbog","Holo shy","shy blush love lawrence a girl with a fox ear standing next to a man holo wise wolf gif"],["txepnS6NoaXM","Holo shy","shy blush love lawrence a man with white hair and a brown jacket stands in front of a green field holo wise wolf gif"],["tKh8ydCufC-E","Holo shy","shy blush love lawrence a man and a girl standing next to a wooden box holo wise wolf gif"],["tYnN_g63YxbU","Holo shy","shy blush love lawrence a man and a woman are walking through a forest holo wise wolf gif"],["tHZ8PoDUyJ-A","Holo shy","shy blush love lawrence a close up of a person s torso with a gold buckle on it holo wise wolf gif"],["tgD3DB5xE-Eo","Holo shy","shy blush love lawrence a girl with long hair and a fox ear is sleeping on a bed holo wise wolf gif"],["tTvcgRjQtXKg","Holo shy","shy blush love lawrence a close up of a girl with cat ears holo wise wolf gif"],["tIEp7ljLjBJs","Holo shy","shy blush love lawrence a girl with red eyes is wearing a hoodie holo wise wolf gif"],["tnqG4SyMzslI","Holo shy","shy blush love lawrence a girl with cat ears is holding a piece of bread holo wise wolf gif"],["tou9ItAAT83o","Holo shy","shy blush love lawrence a statue of a girl with cat ears sits on a white podium holo wise wolf gif"],["tcvJkRfgu8E4","Holo shy","shy blush love lawrence a girl with long brown hair is holding a mug with the letter c written on it holo wise wolf gif"],["tHqV9xc6Js4Y","Holo shy","shy blush love lawrence a man and a woman are standing next to each other in a blue sky holo wise wolf gif"],["t9pSU18b4BQU","Holo shy","shy blush love lawrence a close up of a man s face with chinese writing holo wise wolf gif"],["t9jnaY_cwcKs","Holo shy","shy blush love lawrence a girl with red eyes is eating a loaf of bread holo wise wolf gif"],["tQazdVySzyaU","Holo shy","shy blush love lawrence an aerial view of two people laying in beds holo wise wolf gif"],["teOqet-ioiZk","Holo shy","shy blush love lawrence a man with white hair and a woman with a red hood are hugging each other holo wise wolf gif"],["tddSbOjQPe8k","Holo shy","shy blush love lawrence a fox girl with red eyes is standing next to a man in a white shirt holo wise wolf gif"],["tZQ38A6xCjdU","Holo shy","shy blush love lawrence a person is touching the head of a girl with fox ears holo wise wolf gif"],["tVw4wf7gsD4c","Holo shy","shy blush love lawrence a close up of a person s hand touching a girl s face holo wise wolf gif"],["tfiLpFHqw9c0","Holo shy","shy blush love lawrence a man and a girl are looking at each other holo wise wolf gif"],["tGtzmsYS5tf0","Holo shy","shy blush love lawrence a man with gray hair and a beard looks at the camera holo wise wolf gif"],["tfSZEJSfXMUQ","Holo shy","shy blush love lawrence a girl wearing a white hat is standing next to a man in a field holo wise wolf gif"],["tzB_6WxtqAYQ","Holo shy","shy blush love lawrence a person touching a girl s forehead with their finger holo wise wolf gif"]]],["GIFs: Food and drink",[["tria0kStzXHE","Holo food","food eat apple drink wine a girl with fox ears is holding a piece of bread in her hands holo wise wolf gif"],["tXXpWuYoe31k","Holo food","food eat apple drink wine a girl with a fox tail is holding a mug in her hand holo wise wolf gif"],["tAExSkaDd-YQ","Holo food","food eat apple drink wine a close up of a girl with red eyes and cat ears eating a piece of food holo wise wolf gif"],["ty65aHPsNXn0","Holo food","food eat apple drink wine a girl with long red hair and a fox tail is holding a cup of beer holo wise wolf gif"],["tGj-xeMwarLw","Holo food","food eat apple drink wine a girl with fox ears eating a pretzel holo wise wolf gif"],["tf3BywYRPUH4","Holo food","food eat apple drink wine a girl with red eyes is wearing a hood holo wise wolf gif"],["t7Bbd40fMVIU","Holo food","food eat apple drink wine a close up of a girl with red eyes and long hair holo wise wolf gif"],["thGkOPczyQkA","Holo food","food eat apple drink wine a woman is drinking from a bottle of beer in a dark room holo wise wolf gif"],["t-4l56HA6xwU","Holo food","food eat apple drink wine a girl with fox ears is holding a piece of bread in her hands holo wise wolf gif"],["tkQZuK1Q3WPk","Holo food","food eat apple drink wine a man and a girl are standing next to each other and the girl is eating something holo wise wolf gif"],["tEExERsq3He4","Holo food","food eat apple drink wine a girl with cat ears is eating a piece of food holo wise wolf gif"]]],["GIFs: Sleepy",[["tKdgweCr0KW0","Holo sleepy","sleep sleepy tired yawn a girl with cat ears and red eyes is smiling on a bed holo wise wolf gif"],["t30PIUlwFzlY","Holo sleepy","sleep sleepy tired yawn a cartoon girl is sleeping with the word sleep above her head holo wise wolf gif"],["tCF3XoPD7TBg","Holo sleepy","sleep sleepy tired yawn a cartoon of a girl laying on a bed with her arms outstretched holo wise wolf gif"]]],["GIFs: Angry and pout",[["tqJFIZnigq9o","Holo angry","angry mad pout a girl with a cat ear and red eyes looks very angry holo wise wolf gif"],["t05AdDEKM6J4","Holo angry","angry mad pout a girl with long brown hair and red eyes looks angry holo wise wolf gif"],["tR-1pddMVzIc","Holo angry","angry mad pout a close up of a girl s red eyes with tears running down her face holo wise wolf gif"],["tFZYwvRdo4Go","Holo angry","angry mad pout a close up of a anime girl with red eyes holo wise wolf gif"],["teIqxtPAXeaQ","Holo angry","angry mad pout a girl with brown hair and red eyes is making a funny face holo wise wolf gif"]]],["GIFs: Everyday",[["tGNElJfkbhwE","Holo everyday","holo a girl with a cat s ear on her head is leaning on a railing holo wise wolf gif"],["tGy7nZ9oSOmA","Holo everyday","holo a girl with a fox s tail and ears looks at the camera holo wise wolf gif"],["tUzlOkn4THXI","Holo everyday","holo a close up of a girl with a towel on her head that says trace image on the bottom holo wise wolf gif"],["t-DdkxyrNMcc","Holo everyday","holo a close up of a girl s face with red eyes and a white headband holo wise wolf gif"],["tgUmHnNS4ywg","Holo everyday","holo a cartoon drawing of a girl with a cat ear holo wise wolf gif"],["toBr2gEDjIb4","Holo everyday","holo a girl with long hair and fox ears is standing in a forest holo wise wolf gif"],["tJ3ZFYCk-YEY","Holo everyday","holo a girl with a fox s tail is sitting on a wooden floor holo wise wolf gif"],["tDNA1lmAyIK4","Holo everyday","holo a girl with red eyes and a cat ear holo wise wolf gif"],["trVvsXNkWZJw","Holo everyday","holo a girl with fox ears is wearing a necklace holo wise wolf gif"],["tyanaAKXaCM4","Holo everyday","holo a girl with brown hair and red eyes is wearing a white hat holo wise wolf gif"],["tmwdRQfRPqfc","Holo everyday","holo a close up of a girl with fox ears on her head holo wise wolf gif"],["tfFIHQxyqq0o","Holo everyday","holo a girl with long brown hair is wearing a white hat and covering her mouth with her hand holo wise wolf gif"],["tCwSHz086cJQ","Holo everyday","holo a girl with long brown hair and red eyes is wearing a white headband holo wise wolf gif"],["t8VcYUFxkjgo","Holo everyday","holo a close up of a anime girl with red eyes holo wise wolf gif"],["tTnEvccu4uhY","Holo everyday","holo a close up of a girl with red eyes and brown hair holo wise wolf gif"],["tPtPaEHuTcmM","Holo everyday","holo a girl with fox ears holds a pretzel in her hands holo wise wolf gif"],["tqT2W04BXFtE","Holo everyday","holo a close up of a girl with red eyes and a cat ear holo wise wolf gif"],["tIWjmvK0yE60","Holo everyday","holo a close up of a girl with red eyes and long hair holo wise wolf gif"],["tdiZBM42U_yg","Holo everyday","holo a girl with red eyes and a cat ear holo wise wolf gif"],["tcnRfTxQy9-Q","Holo everyday","holo a close up of a girl with cat ears and red eyes holo wise wolf gif"],["tarZNFZoFYMo","Holo everyday","holo a girl with a cat ear and red eyes holo wise wolf gif"],["thxIjkKGpRIs","Holo everyday","holo a close up of a girl with a cat ear on her head holo wise wolf gif"],["tWwjXfBiEXkM","Holo everyday","holo a poster for spice and wolf monday with a girl and wolf holo wise wolf gif"],["tCOEl2QW5z3I","Holo everyday","holo a girl with long brown hair and red eyes wearing a white hat holo wise wolf gif"],["tv928ARhooIk","Holo everyday","holo a close up of a girl with red eyes holo wise wolf gif"],["tZpRSWLzd6ZY","Holo everyday","holo a girl with a fox ear and red eyes holo wise wolf gif"],["t6l4nuV2W3mM","Holo everyday","holo a girl with cat ears is standing in a field with a necklace around her neck holo wise wolf gif"],["twJy5L-pbwmM","Holo everyday","holo a cat girl with red eyes is laying on a table with the words time to wake up chat written on the bottom holo wise wolf gif"],["tVufbRpby8L4","Holo everyday","holo a close up of a girl s face with her eyes closed and her mouth open holo wise wolf gif"],["tMA6QT-RBg_o","Holo everyday","holo a close up of a anime girl with red eyes and fox ears holo wise wolf gif"],["t1HEHuh16A8U","Holo everyday","holo a girl with fox ears is standing in front of mountains holo wise wolf gif"],["tb11KJueOnYw","Holo everyday","holo a close up of a girl s face with red eyes holo wise wolf gif"],["tJ9NZb4LAZT8","Holo everyday","holo a close up of a girl wearing a white bandana on her head holo wise wolf gif"],["tGtKoPeEy7x8","Holo everyday","holo a close up of a girl with cat ears holo wise wolf gif"],["toBb1SXFTxlQ","Holo everyday","holo a person with a hood on covering their face holo wise wolf gif"],["t-FM0ARdnMrk","Holo everyday","holo a girl with a cat ear on her head holo wise wolf gif"],["tVq3L9saRmC8","Holo everyday","holo a close up of a girl with long red hair and fox ears laying down holo wise wolf gif"],["tiUWB9WvX06Y","Holo everyday","holo a girl with fox ears is being pulled by a horse s tail holo wise wolf gif"],["t4k74OFxFTRE","Holo everyday","holo holo spice and wolf tail gif holo wise wolf gif"],["tZ0TWewbtVr0","Holo everyday","holo a girl with a fox s tail is laying on a couch holo wise wolf gif"],["tVNkcsFynXkY","Holo everyday","holo a girl with cat ears is sitting next to a fire holo wise wolf gif"],["tjOM-Ue56ojU","Holo everyday","holo a girl with long brown hair and red eyes is wearing a white hood holo wise wolf gif"],["tZUCKRbs1FSE","Holo everyday","holo a cartoon of a girl with cat ears and the words waiting for my wifey below her holo wise wolf gif"],["ttVlk9Te0Jzw","Holo everyday","holo a girl with red eyes is peeking out from under a cloth holo wise wolf gif"],["trXoLSB-lARM","Holo everyday","holo a girl with long brown hair wearing a white hat holo wise wolf gif"],["t2P8DIWXATCA","Holo everyday","holo a girl with red eyes wearing a black hooded cape holo wise wolf gif"],["t_IiNHuiFmMA","Holo everyday","holo a close up of a girl with red eyes and a fox s tail holo wise wolf gif"],["t-qTgKVdO-S4","Holo everyday","holo a girl with red eyes is wearing a hooded cape holo wise wolf gif"],["tk0D7Goir718","Holo everyday","holo a girl with long brown hair wearing a white headband holo wise wolf gif"],["t4zoPD-8H2V8","Holo everyday","holo a person with a hood on covering their face with their hand holo wise wolf gif"],["taO4O3_eVdw8","Holo everyday","holo a girl with long brown hair wearing a white hat is holding a wooden barrel with her eyes closed holo wise wolf gif"],["tf4OCyN0XIwY","Holo everyday","holo a pixel art of a girl with long red hair holding a white dog holo wise wolf gif"],["t3oypSpTRNPc","Holo everyday","holo a girl with a cat ear and red eyes is giving a thumbs up holo wise wolf gif"],["trkkHPyUGsUY","Holo everyday","holo a close up of a girl wearing a black hood holo wise wolf gif"],["tzs2QX115NEc","Holo everyday","holo a girl with a cat ear on her head has red eyes holo wise wolf gif"],["tfJTP2Nm1Mls","Holo everyday","holo a close up of a girl with a fox ear holo wise wolf gif"],["tSq2CKW8HzLc","Holo everyday","holo a girl with long brown hair and red eyes wearing a white headband holo wise wolf gif"],["tmRtQGVgDY1c","Holo everyday","holo a close up of a girl s face with her eyes closed in a cartoon holo wise wolf gif"]]]]],["SNAFU","701GCY99B40000B9J1YFEH8W5XG","snafu oregairu",[["Greetings",[["gsnafu-hi","Yahallo!","greeting hi hello hey yahallo wave yahallo! yahallo!"],["gsnafu-hi2","Hi!","greeting hi hello hey wave hi! yahallo"],["gsnafu-morning","Good morning","greeting good morning gm ohayo good morning iroha wink"],["gsnafu-night","Good night","greeting good night gn sleep oyasumi good night sleepo"],["gsnafu-bye","Bye bye!","greeting bye bye-bye goodbye cya see you wave yui yuigahama gif"]]],["Yukino",[["701GCY99B40000B9J1YFEH8W5XG","yukino Blush","yukinoshita yukinon yukinoblush love gif"],["701H6GGT7QR000EBVZZZ8Y7DKEQ","Wait","yukinoshita yukinon rayziiwait everyday"],["701H6GH3RDR000EBVZZZ8Y7DKFW","Noticed","yukinoshita yukinon rayziinoticed everyday gif"],["701H6AH97T00006CDKVS2E9A5P4","Smug","yukinoshita yukinon rayziismug happy"],["701H6AGYVS00005EY46N0C4RX5M","Oops","yukinoshita yukinon rayziioops angry"],["701H6AGTNZR0004V1WCQKHSSDW3","Huh","yukinoshita yukinon rayziihuh angry"],["701H6AHD6RG0004V1WCQKHSSE0Z","Nom","yukinoshita yukinon rayziinom food gif"],["701H6AHC8FR0005NKPTGWCCSDTD","Despair","yukinoshita yukinon rayziidespair sad"],["701H6AGZQ400005EY46N0C4RX5Y","Sip","yukinoshita yukinon rayziisip food"],["701HH995PG80000RZ0BHRCAPQFY","Shy","yukinoshita yukinon rayziishy love"],["701H6AH0RAG0009YCVDSFDE7TPV","Sad","yukinoshita yukinon rayziisad"],["701H6AH1DT00009YCVDSFDE7TQ7","Ohno","yukinoshita yukinon rayziiohno sad"],["701H6AH3S080006CDKVS2E9A5M5","Sleepo","yukinoshita yukinon rayziisleepo sad"],["701H6AGXFTR0004V1WCQKHSSDWK","Retired","yukinoshita yukinon rayziiretired sad"],["701H6F39DJG0008N8JT3GB27R65","Shy","yukinoshita yukinon rayziishy love"],["f349984","Yahallo","yukinoshita yukinon happy"],["f204109","yukino Shita","yukinoshita yukinon everyday"],["f130721","Yukinon Flare","yukinoshita yukinonflare everyday"],["701KDPP0QN9XW4REVF1NTBSYHA6","Yukino Gun","yukinoshita yukinon yukinogun yukinostfuttv gun oregairu snafu yukino"],["701KDPNSZCP5JDTXRRY380SF9P1","Yukino Facepalm","yukinoshita yukinon yukino yukinostfuttv snafu thisguy"],["701FSJQR7F000038GDBZ91HSSH6","Yukino Side Eye","yukinoshita yukinon scoots forsen weeb yukino ayaya"]]],["Yui",[["701FMGSNV48000D6HG894PC6MX4","yui Stare","yuigahama yahallo yuistare angry"],["701G940CAQ0000DQMX26PZSQTR7","yuigahama yahallo","yuigahama-yahallo happy gif"],["701FMDA8ZY0000D6HG894PC66C5","Yahallo","yuigahama happy gif"],["701H6GHM6SG000EBVZZZ8Y7DKKG","Pog","yuigahama yahallo rayziipog happy"],["701H6G8TP08000EBVZZZ8Y7DJFS","EZ","yuigahama yahallo rayziiez happy"],["701H6GHQAD0000FMZQ9NVXJ273Y","NLT","yuigahama yahallo rayziinlt angry"],["f31426","Yahallo!","yuigahama yahallo happy"],["f34319","Ya Hallo","yuigahama yahallo happy"],["f216151","Yuigahama Yui","yahallo yuigahamayui everyday"],["f589450","Yui Think","yuigahama yahallo yuithink angry"],["701HDM6JJW80000VJY0X9CQ54CG","Yui Wave","yuigahama yahallo sup oregairu gif"],["701H6G8WSCG000EQDE1EG269WN9","Yui Not Like This","yuigahama yahallo notlikethis yuigahama rayziik"]]],["Iroha",[["701H6GHA7ER000EBVZZZ8Y7DKHE","Teehee","isshiki rayziiteehee everyday gif"],["701H6GGP8S8000FN6WP1VGHGC23","LUL","isshiki rayziilul happy"],["701H6G8VFCR000EQDE1EG269WN3","Lurk","isshiki rayziilurk angry"],["701H6G8W2XR000FMZQ9NVXJ25WB","Mad","isshiki rayziimad angry"],["f275183","Iroha Wink","isshiki irohawink love"],["f163690","Iro Hallo","isshiki irohallo happy"],["f297512","Iroha Wink","isshiki irohawink love"],["701FMAN8M5R000D6HG894PC5WJW","Iroha Tehee","isshiki irohatehee iroha anime snafu"]]],["Hachiman and Totsuka",[["701G4ZRXD7G0002P97QQ94BDSH8","Hachiman","hachiman hikigaya 8man hikki totsuka saika pepesmoke hiratsuka oregairu sensei gif"],["701JC648NSAYBV03534M8RGTBWV","Hachiman Explains","hachiman hikigaya 8man hikki totsuka saika meinaworkmeeting oregairu workmeeting synergy growthpotential elevate gif"],["701GNHWBJN80003RKHHK1MVKZXN","Hachiman Explaining How","hachiman hikigaya 8man hikki totsuka saika hachimanexplaininghow gif"],["701J4QYYVCG0000E62RNK51P5R7","Totsuka","hachiman hikigaya 8man hikki totsuka saika totsuka saika maid snafu"]]]]],["Yui","701FMGSNV48000D6HG894PC6MX4","yui yuigahama snafu oregairu",[["Greetings",[["gyui-hi","Yahallo!","greeting hi hello hey yahallo wave gif"],["gyui-morning","Good morning","greeting good morning gm ohayo gif"],["gyui-night","Good night","greeting good night gn sleep oyasumi gif"],["gyui-bye","Bye bye!","greeting bye bye-bye goodbye cya see you wave gif"]]],["Yahallo",[["tQX79YboXYGI","Yahallo","pink hair standing doorway looking out yahallo yui yuigahama teen romantic comedy wrong expected oregairu hello hi hey wave gif"],["t4rqpUiCqO6E","Yahallo","pink hair wearing school uniform holding towel yahallo yuigahama yui ore gairu hi hello hey wave gif"],["tovzO6t0aS5E","Yahallo","school uniform standing doorway words yahalla written above oregairu yahallo yuigahama yui teen romantic comedy snafu hi hello hey wave gif"],["turTF2Fo61Ms","Yahallo","pink hair black suit standing front door yui yuigahama oregairu baka idiot lll tounge out spit lol funny kawai hikkey hikky eww drake gif"],["t6u5DkMHxorQ","Yahallo","school uniform standing doorway words yahallo below oregairu yuigahama yui teen romantic comedy snafu hi hello hey wave gif"],["tXBw0Ghj6h_Y","Yahallo","pink hair wearing scarf jacket yahallo yui yuigahama oregairu teen romantic comedy wrong expected hello hi hey wave gif"],["t92zAbxLOizY","Yahallo","oregairu hello yui yuigahama cute yahallo hi hey wave gif"],["tMGhw2E3nHGA","Yahallo","pink hair standing next door yuigahama yahallo hi hello hey wave gif"],["t4hZ-ankyY_k","Yahallo","standing doorway round window yahallo hi hello hey wave gif"],["ttxZU4ZUWYYk","Yahallo","pink hair standing front door yahallo yui hi hello hey wave gif"]]],["Happy",[["tMDfxy49qMDE","Yui happy","pink hair holding stuffed panda oregairu yui yuigahama happy gif"],["t5HR3XGZ4lPY","Yui happy","pink hair red eyes wearing scarf around neck snafu yui yuigahama teen romantic comedy yahari ore seishun rabukome machigatteiru happy gif"],["tWQjFg1DDTkk","Yui happy","pink apron holds magnifying glass yuigahama yui oregairu cute smile gif"],["tQZysFXEn-wk","Yui happy","pink hair wearing apron holding magnifying glass yuigahamayui bake snafu teen romantic comedy happy gif"],["t2ejy87pJgDo","Yui happy","pink hair wearing scarf around neck yuigahama yui oregairu confused happy gif"],["tIncTvQ8EAXk","Yui happy","pink hair smiling holding something hand front sign that says yuigahama yui oregairu cute smile gif"],["tLCIzPzYP1ic","Yui happy","pink hair standing front window yuigahama yui oregairu funny lol nandemonai didnt anything hikky happy gif"],["tDFvZzxUcrIk","Yui happy","red hoodie holding small brown dog yuigahama oregairu sabel cute kawaii happy gif"],["tNfiNXyTDHGo","Yui happy","pink hair smiling classroom bun yui happy gif"],["thRq4tfahpYo","Yui happy","pink hair sits table hands chin yuigahama yui oregairu happy excited gif"],["t7Qhfc3vgmoA","Yui happy","pink hair looks sky petals falling oregairu yui yuigahama pretty smile gif"],["tSNmI18eqaDE","Yui happy","pink hair smiling front blackboard yuigahama yui oregairu happy gif"],["tDyi32m2Oc5Q","Yui happy","pink hair smiling classroom empty desks yuigahama yui oregairu excited happy gif"],["tzb9WDwe-lMY","Yui happy","pink hair red bow tie yuigahama yui oregairu funny ikr know right yeah yes was praise pride huh haha lol always shrugging romance teen gif"]]],["Shy and love",[["t94gB33j92M0","Yui shy and love","pink hair red eyes standing front sign that says black snafu yahari ore seishun rabukome machigatteiru teen romantic comedy yui yuigahama gif"],["tFds-HOQ2G1k","Yui shy and love","pink hair bow tie yuigahama yui oregairu smile shy blush gif"],["tDrkdPzGCbuQ","Yui shy and love","pink hair red eyes wearing black suit tie yui yuigahama flustered oregairu shy blush gif"],["t48PnTk20bBI","Yui shy and love","pink hair looking another brown yuigahama yui funny wot what wht nande huh confused intrigued drake reaver teen romantic comedy lost gif"],["tfFEMHgixfuc","Yui shy and love","face watermark that says tdsr yuigahama yui oregairu sad worried shy blush gif"],["tmodxsVJeiFA","Yui shy and love","face serious look yamete yui yuigahama oregairu stop shy blush gif"],["tcCr3HA27O6w","Yui shy and love","pink hair looking another black snafu yahari ore seishun rabukome machigatteiru teen romantic comedy yukino yukinoshita yui yuigahama shy gif"],["tvFU9x2H5ZDg","Yui shy and love","scarf around neck snafu yahari ore seishun rabukome machigatteiru teen romantic comedy yui yuigahama shy blush gif"],["tT3LK1BZAypg","Yui shy and love","pink haired red eyes yuigahama yui oregairu cute kawaii shy blush gif"],["tSQLHozps-Ks","Yui shy and love","pink haired character yahari ore seishun rabukome machigatteiru snafu teen romantic comedy yui yuigahama shy blush gif"],["tcRMzd2uQl40","Yui shy and love","pink hair wearing black jacket yuigahama yui oregairu hello shy blush gif"],["tlszJJA_RDm8","Yui shy and love","pink haired face yuigahama yui tags somekindaofgodoftagginggifsontenor oregairu what cute shy blush gif"]]],["Everyday",[["tLSAj-DJYZxk","Yui everyday","pink hair holding phone snafu yahari ore seishun rabukome machigatteiru teen romantic comedy yui yuigahama gif"],["twmIyPOXIHPM","Yui everyday","school uniform sitting table cup tea yuigahama yui oregairu lets get gif"],["tlijfSnfqjKk","Yui everyday","pink hair sitting desk hands chin yuigahama yui oregairu cute smile excited gif"],["tBlqw8wfHS_Y","Yui everyday","pink hair smiling eyes closed hands face yuigahama yui oregairu cute smile gif"],["tJXuQtMTbd2s","Yui everyday","pink hair wearing black suit red bow tie yuigahama yui oregairu cute smile blink gif"],["t1n6rBxMzzE4","Yui everyday","pink hair bow tie kagura watermark yuigahama yui oregairu cute huh gif"],["tVGG3xWm4Q7M","Yui everyday","pink hair wearing black jacket yuigahama yui oregairu smile gif"],["teDYP8UdUz1U","Yui everyday","pink hair wearing scarf mittens yuigahamayui snafu teen romantic comedy gif"],["taKUDm7bIcGw","Yui everyday","person hair few lines snafu teen romantic comedy oregairu yui yuigahama resolute energetic strenuous angry huffy miffed pissed strong gif"],["tG59PGUkCEhM","Yui everyday","woman white sweater holding magazine letter snafu yahari ore seishun rabukome machigatteiru teen romantic comedy yuigahama fujin gif"]]],["Sad",[["tt_EpJy_tPp0","Yui sad","scarf around neck looks camera oregairu yuigahama sad gif"],["tbc0WwJ9Rdio","Yui sad","pink hair wearing scarf around neck yui crying sad gif"]]]]]];
  const EMOJI_NAMES = "😀\tgrinning face happy smile\n😃\tsmiling face with open mouth happy smile\n😄\tsmiling face with open mouth and smiling eyes happy smile\n😁\tgrinning face with smiling eyes happy grin\n😆\tsmiling face with open mouth and tightly-closed eyes\n😅\tsmiling face with open mouth and cold sweat\n🤣\trolling on the floor laughing lol laugh rofl\n😂\tface with tears of joy lol laugh\n🙂\tslightly smiling face\n🙃\tupside-down face\n😉\twinking face\n😊\tsmiling face with smiling eyes happy smile blush\n😇\tsmiling face with halo\n🥰\tsmiling face with smiling eyes and three hearts love happy\n😍\tsmiling face with heart-shaped eyes love\n🤩\tgrinning face with star eyes\n😘\tface throwing a kiss love kiss\n😗\tkissing face\n☺️\twhite smiling face\n😚\tkissing face with closed eyes\n😙\tkissing face with smiling eyes\n🥲\tsmiling face with tear sad smile\n😋\tface savouring delicious food\n😛\tface with stuck-out tongue\n😜\tface with stuck-out tongue and winking eye\n🤪\tgrinning face with one large and one small eye\n😝\tface with stuck-out tongue and tightly-closed eyes\n🤑\tmoney-mouth face\n🤗\thugging face\n🤭\tsmiling face with smiling eyes and hand covering mouth\n🫢\tface with open eyes and hand over mouth\n🫣\tface with peeking eye\n🤫\tface with finger covering closed lips\n🤔\tthinking face think hmm\n🫡\tsaluting face\n🤐\tzipper-mouth face\n🤨\tface with one eyebrow raised\n😐\tneutral face\n😑\texpressionless face\n😶\tface without mouth\n🫥\tdotted line face\n😏\tsmirking face\n😒\tunamused face\n🙄\tface with rolling eyes\n😬\tgrimacing face\n😮‍💨\tface with open mouth dash symbol\n🤥\tlying face\n😌\trelieved face\n😔\tpensive face sad\n😪\tsleepy face\n🤤\tdrooling face\n😴\tsleeping face sleep tired\n😷\tface with medical mask\n🤒\tface with thermometer\n🤕\tface with head-bandage\n🤢\tnauseated face\n🤮\tface with open mouth vomiting\n🤧\tsneezing face\n🥵\toverheated face\n🥶\tfreezing face\n🥴\tface with uneven eyes and wavy mouth\n😵\tdizzy face\n😵‍💫\tdizzy face dizzy symbol\n🤯\tshocked face with exploding head\n🤠\tface with cowboy hat\n🥳\tface with party horn and party hat\n🥸\tdisguised face\n😎\tsmiling face with sunglasses\n🤓\tnerd face\n🧐\tface with monocle\n😕\tconfused face\n🫤\tface with diagonal mouth\n😟\tworried face\n🙁\tslightly frowning face sad\n☹️\twhite frowning face sad\n😮\tface with open mouth\n😯\thushed face\n😲\tastonished face\n😳\tflushed face\n🥺\tface with pleading eyes please puppy eyes\n🥹\tface holding back tears\n😦\tfrowning face with open mouth\n😧\tanguished face\n😨\tfearful face\n😰\tface with open mouth and cold sweat\n😥\tdisappointed but relieved face sad\n😢\tcrying face sad cry\n😭\tloudly crying face cry sad\n😱\tface screaming in fear\n😖\tconfounded face\n😣\tpersevering face\n😞\tdisappointed face sad\n😓\tface with cold sweat sad\n😩\tweary face\n😫\ttired face\n🥱\tyawning face\n😤\tface with look of triumph angry mad\n😡\tpouting face angry mad\n😠\tangry face angry mad\n🤬\tserious face with symbols covering mouth angry swear\n😈\tsmiling face with horns\n👿\timp angry\n💀\tskull dead lol\n☠️\tskull and crossbones\n💩\tpile of poo\n🤡\tclown face\n👹\tjapanese ogre\n👺\tjapanese goblin\n👻\tghost\n👽\textraterrestrial alien\n👾\talien monster\n🤖\trobot face\n😺\tsmiling cat face with open mouth\n😸\tgrinning cat face with smiling eyes\n😹\tcat face with tears of joy\n😻\tsmiling cat face with heart-shaped eyes\n😼\tcat face with wry smile\n😽\tkissing cat face with closed eyes\n🙀\tweary cat face\n😿\tcrying cat face sad cry\n😾\tpouting cat face\n👋\twaving hand sign hi hello bye wave\n🤚\traised back of hand\n🖐️\traised hand with fingers splayed\n✋\traised hand\n🖖\traised hand with part between middle and ring fingers\n🫱\trightwards hand\n🫲\tleftwards hand\n👌\tok hand sign\n🤌\tpinched fingers\n🤏\tpinching hand\n✌️\tvictory hand\n🤞\thand with index and middle fingers crossed\n🫰\thand with index finger and thumb crossed\n🤟\ti love you hand sign\n🤘\tsign of the horns\n🤙\tcall me hand\n👈\twhite left pointing backhand index\n👉\twhite right pointing backhand index\n👆\twhite up pointing backhand index\n👇\twhite down pointing backhand index\n☝️\twhite up pointing index\n🫵\tindex pointing at the viewer\n👍\tthumbs up sign like yes ok\n👎\tthumbs down sign\n✊\traised fist\n👊\tfisted hand sign\n🤛\tleft-facing fist\n🤜\tright-facing fist\n👏\tclapping hands sign\n🙌\tperson raising both hands in celebration\n🫶\theart hands\n👐\topen hands sign\n🤲\tpalms up together\n🤝\thandshake\n🙏\tperson with folded hands please thanks pray\n✍️\twriting hand\n💅\tnail polish\n🤳\tselfie\n💪\tflexed biceps\n👀\teyes\n👁️\teye\n👅\ttongue\n👄\tmouth\n🫦\tbiting lip\n🧠\tbrain\n🫀\tanatomical heart\n🙇\tperson bowing deeply\n🙋\thappy person raising one hand\n🙆\tface with ok gesture\n🙅\tface with no good gesture\n🤷\tshrug\n🤦\tface palm\n💁\tinformation desk person\n🙎\tperson with pouting face\n🙍\tperson frowning\n💃\tdancer\n🕺\tman dancing\n🧍\tstanding person\n🚶\tpedestrian\n🏃\trunner\n🧎\tkneeling person\n🛌\tsleeping accommodation\n🫂\tpeople hugging\n👫\tman and woman holding hands\n💑\tcouple with heart\n👪\tfamily\n❤️\theavy black heart love heart\n🧡\torange heart\n💛\tyellow heart\n💚\tgreen heart\n💙\tblue heart\n💜\tpurple heart\n🖤\tblack heart\n🤍\twhite heart\n🤎\tbrown heart\n💔\tbroken heart\n❤️‍🔥\theavy black heart fire\n❣️\theavy heart exclamation mark ornament\n💕\ttwo hearts\n💞\trevolving hearts\n💓\tbeating heart\n💗\tgrowing heart\n💖\tsparkling heart\n💘\theart with arrow\n💝\theart with ribbon\n💟\theart decoration\n💌\tlove letter\n💋\tkiss mark\n💯\thundred points symbol\n💢\tanger symbol\n💥\tcollision symbol\n💫\tdizzy symbol\n💦\tsplashing sweat symbol\n💨\tdash symbol\n🕳️\thole\n💬\tspeech balloon\n💭\tthought balloon\n🗯️\tright anger bubble\n💤\tsleeping symbol sleep night\n✨\tsparkles sparkles shiny\n⭐\twhite medium star\n🌟\tglowing star\n⚡\thigh voltage sign\n🔥\tfire fire hot lit\n🎉\tparty popper\n🎊\tconfetti ball\n✅\twhite heavy check mark\n❌\tcross mark\n❓\tblack question mark ornament\n❗\theavy exclamation mark symbol\n‼️\tdouble exclamation mark\n⁉️\texclamation question mark\n🆗\tsquared ok\n🆒\tsquared cool\n🆕\tsquared new\n🔞\tno one under eighteen symbol\n♾️\tpermanent paper sign\n⚠️\twarning sign\n🚫\tno entry sign\n➡️\tblack rightwards arrow\n⬅️\tleftwards black arrow\n⬆️\tupwards black arrow\n⬇️\tdownwards black arrow\n🔁\tclockwise rightwards and leftwards open circle arrows\n🎵\tmusical note\n🎶\tmultiple musical notes\n➕\theavy plus sign\n➖\theavy minus sign\n✖️\theavy multiplication x\n💲\theavy dollar sign\n©️\tcopyright sign\n™️\ttrade mark sign\n🐶\tdog face\n🐱\tcat face\n🐭\tmouse face\n🐹\thamster face\n🐰\trabbit face\n🦊\tfox face\n🐻\tbear face\n🐼\tpanda face\n🐨\tkoala\n🐯\ttiger face\n🦁\tlion face\n🐮\tcow face\n🐷\tpig face\n🐸\tfrog face\n🐵\tmonkey face\n🙈\tsee-no-evil monkey\n🙉\thear-no-evil monkey\n🙊\tspeak-no-evil monkey\n🐔\tchicken\n🐧\tpenguin\n🐦\tbird\n🐤\tbaby chick\n🦆\tduck\n🦅\teagle\n🦉\towl\n🦇\tbat\n🐺\twolf face\n🐗\tboar\n🐴\thorse face\n🦄\tunicorn face\n🐝\thoneybee\n🦋\tbutterfly\n🐌\tsnail\n🐞\tlady beetle\n🐢\tturtle\n🐍\tsnake\n🦎\tlizard\n🐙\toctopus\n🦑\tsquid\n🦀\tcrab\n🐠\ttropical fish\n🐟\tfish\n🐬\tdolphin\n🐳\tspouting whale\n🦈\tshark\n🐊\tcrocodile\n🦒\tgiraffe face\n🐘\telephant\n🦔\thedgehog\n🐾\tpaw prints\n🐉\tdragon\n🌵\tcactus\n🎄\tchristmas tree\n🌲\tevergreen tree\n🌳\tdeciduous tree\n🌴\tpalm tree\n🌱\tseedling\n🌿\therb\n🍀\tfour leaf clover\n🍁\tmaple leaf\n🍂\tfallen leaf\n🍃\tleaf fluttering in wind\n🌾\tear of rice\n💐\tbouquet\n🌷\ttulip\n🌹\trose\n🥀\twilted flower\n🌺\thibiscus\n🌸\tcherry blossom\n🌼\tblossom\n🌻\tsunflower\n🌞\tsun with face morning good morning sun\n🌝\tfull moon with face\n🌚\tnew moon with face\n🌙\tcrescent moon night good night\n🌎\tearth globe americas\n🪐\tringed planet\n☀️\tblack sun with rays morning sun\n🌤️\twhite sun with small cloud\n⛅\tsun behind cloud\n🌧️\tcloud with rain\n⛈️\tthunder cloud and rain\n🌩️\tcloud with lightning\n❄️\tsnowflake\n☃️\tsnowman\n⛄\tsnowman without snow\n🌈\trainbow\n☔\tumbrella with rain drops\n🌊\twater wave\n🍎\tred apple\n🍏\tgreen apple\n🍊\ttangerine\n🍋\tlemon\n🍌\tbanana\n🍉\twatermelon\n🍇\tgrapes\n🍓\tstrawberry\n🫐\tblueberries\n🍒\tcherries\n🍑\tpeach\n🥭\tmango\n🍍\tpineapple\n🥥\tcoconut\n🥝\tkiwifruit\n🍅\ttomato\n🥑\tavocado\n🥦\tbroccoli\n🌽\tear of maize\n🥕\tcarrot\n🥔\tpotato\n🍠\troasted sweet potato\n🥐\tcroissant\n🍞\tbread\n🥖\tbaguette bread\n🧀\tcheese wedge\n🥚\tegg\n🍳\tcooking\n🥓\tbacon\n🍗\tpoultry leg\n🍖\tmeat on bone\n🌭\thot dog\n🍔\thamburger food\n🍟\tfrench fries\n🍕\tslice of pizza food\n🥪\tsandwich\n🌮\ttaco\n🌯\tburrito\n🍝\tspaghetti\n🍜\tsteaming bowl food ramen\n🍲\tpot of food\n🍛\tcurry and rice\n🍣\tsushi\n🍱\tbento box\n🥟\tdumpling\n🍤\tfried shrimp\n🍙\trice ball\n🍚\tcooked rice\n🍘\trice cracker\n🍥\tfish cake with swirl design\n🍡\tdango\n🍢\toden\n🍧\tshaved ice\n🍨\tice cream\n🍦\tsoft ice cream\n🥧\tpie\n🧁\tcupcake\n🍰\tshortcake\n🎂\tbirthday cake\n🍮\tcustard\n🍭\tlollipop\n🍬\tcandy\n🍫\tchocolate bar\n🍿\tpopcorn\n🍩\tdoughnut\n🍪\tcookie\n🥛\tglass of milk\n🍼\tbaby bottle\n☕\thot beverage\n🍵\tteacup without handle\n🧋\tbubble tea\n🥤\tcup with straw\n🍶\tsake bottle and cup\n🍺\tbeer mug\n🍻\tclinking beer mugs\n🥂\tclinking glasses\n🍷\twine glass\n🍸\tcocktail glass\n🍹\ttropical drink\n🧃\tbeverage box\n⚽\tsoccer ball\n🏀\tbasketball and hoop\n🏈\tamerican football\n⚾\tbaseball\n🎾\ttennis racquet and ball\n🏐\tvolleyball\n🏓\ttable tennis paddle and ball\n🏸\tbadminton racquet and shuttlecock\n🥊\tboxing glove\n🥋\tmartial arts uniform\n⛳\tflag in hole\n🎣\tfishing pole and fish\n🎿\tski and ski boot\n🏂\tsnowboarder\n🏋️\tweight lifter\n🤸\tperson doing cartwheel\n🏆\ttrophy\n🥇\tfirst place medal\n🥈\tsecond place medal\n🥉\tthird place medal\n🏅\tsports medal\n🎖️\tmilitary medal\n🎫\tticket\n🎟️\tadmission tickets\n🎭\tperforming arts\n🎨\tartist palette\n🎬\tclapper board\n🎤\tmicrophone\n🎧\theadphone\n🎼\tmusical score\n🎹\tmusical keyboard\n🥁\tdrum with drumsticks\n🎷\tsaxophone\n🎺\ttrumpet\n🎸\tguitar\n🎻\tviolin\n🎲\tgame die\n♟️\tblack chess pawn\n🎯\tdirect hit\n🎳\tbowling\n🎮\tvideo game\n🕹️\tjoystick\n🧩\tjigsaw puzzle piece\n🚗\tautomobile\n🚕\ttaxi\n🚌\tbus\n🚓\tpolice car\n🚑\tambulance\n🏎️\tracing car\n🚲\tbicycle\n🛵\tmotor scooter\n✈️\tairplane\n🚀\trocket\n🛸\tflying saucer\n🚂\tsteam locomotive\n🚢\tship\n⛵\tsailboat\n🗼\ttokyo tower\n🏯\tjapanese castle\n🏰\teuropean castle\n⛩️\tshinto shrine\n🗻\tmount fuji\n🏖️\tbeach with umbrella\n🏝️\tdesert island\n🎡\tferris wheel\n🎢\troller coaster\n🎠\tcarousel horse\n🌃\tnight with stars\n🌆\tcityscape at dusk\n🌇\tsunset over buildings\n🌉\tbridge at night\n🎆\tfireworks\n🎇\tfirework sparkler\n🏠\thouse building\n🏫\tschool\n🏥\thospital\n⌚\twatch\n📱\tmobile phone\n💻\tpersonal computer\n⌨️\tkeyboard\n🖥️\tdesktop computer\n🖨️\tprinter\n🖱️\tthree button mouse\n💾\tfloppy disk\n💿\toptical disc\n📷\tcamera\n📸\tcamera with flash\n📹\tvideo camera\n🎥\tmovie camera\n📺\ttelevision\n📻\tradio\n🎙️\tstudio microphone\n⏰\talarm clock\n⌛\thourglass\n⏳\thourglass with flowing sand\n💡\telectric light bulb\n🔦\telectric torch\n🕯️\tcandle\n💸\tmoney with wings\n💵\tbanknote with dollar sign\n💰\tmoney bag\n💳\tcredit card\n💎\tgem stone\n🔧\twrench\n🔨\thammer\n⚙️\tgear\n🔫\tpistol\n💣\tbomb\n🔪\thocho\n🗡️\tdagger knife\n⚔️\tcrossed swords\n🛡️\tshield\n🔮\tcrystal ball\n💊\tpill\n💉\tsyringe\n🩹\tadhesive bandage\n🧸\tteddy bear\n🎁\twrapped present\n🎈\tballoon\n🎀\tribbon\n🪄\tmagic wand\n🎏\tcarp streamer\n🏮\tizakaya lantern\n📦\tpackage\n✉️\tenvelope\n📩\tenvelope with downwards arrow above\n📝\tmemo\n📖\topen book\n📚\tbooks\n📓\tnotebook\n📒\tledger\n📌\tpushpin\n📎\tpaperclip\n✂️\tblack scissors\n🔒\tlock\n🔓\topen lock\n🔑\tkey\n🗝️\told key\n🛏️\tbed\n🛋️\tcouch and lamp\n🚪\tdoor\n🪞\tmirror\n🧹\tbroom\n🧼\tbar of soap\n🛁\tbathtub\n🚽\ttoilet\n👑\tcrown\n💍\tring\n👓\teyeglasses\n🕶️\tdark sunglasses\n🎒\tschool satchel\n👗\tdress\n👘\tkimono\n👙\tbikini\n👠\thigh-heeled shoe\n👟\tathletic shoe\n🧢\tbilled cap\n🎩\ttop hat".split('\n').reduce((o, l) => { const [k, v] = l.split('\t'); o[k] = v; return o; }, {});
  const STK_OWN = 'https://cdn.jsdelivr.net/gh/YoruCAnime/Anilist@667a531363e4e3089d57a5a4bc49b78edc58c036/dms/stickers/'; // our own captioned greetings (a fixed commit: they show before a version reaches main)
  const stkUrl = (c, big) => c[0] === 'g' ? STK_OWN + c.slice(1) + '.webp' : c[0] === 't' ? 'https://media.tenor.com/' + c.slice(1) + (big ? 'AAAAM/s.gif' : 'AAAA1/s.webp') : c[0] === '7' ? 'https://cdn.7tv.app/emote/' + c.slice(1) + (big ? '/4x.webp' : '/2x.webp')
    : c[0] === 'a' ? 'https://cdn.frankerfacez.com/emote/' + c.slice(1) + (big ? '/animated/4.webp' : '/animated/2.webp')
      : 'https://cdn.frankerfacez.com/emote/' + c.slice(1) + (big ? '/4' : '/2');
  // ---- end of copied stickers ----
  const STK_ALL = [];
  for (const [tab, , tags, secs] of STICKERS) for (const [sec, rows] of secs) for (const [c, name, extra] of rows)
    STK_ALL.push({ c, name, tab, sec, gif: /(^| )gif( |$)/.test(extra), find: (name + ' ' + extra + ' ' + tags + ' ' + sec + ' ' + tab).toLowerCase() });
  const STK_BY = new Map(STK_ALL.map(x => [x.c, x]));
  const STK_IMG = /\[img[^\]]*\][^\[\s]+\[\/img\][ \t]*$/i;
  let picker = null;
  function buildPicker() {
    const node = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
    const search = node('input', 'mdm-esearch'); search.type = 'search'; search.placeholder = 'Search stickers and emojis (waguri, holo, doro, good night, hug, gif…)';
    const tabs = node('div', 'mdm-etabs'), grid = node('div', 'mdm-egrid'), body = node('div', 'mdm-ebody');
    const box = node('div', 'mdm-emoji'); body.append(tabs, grid); box.append(search, body);
    const sets = [['🕘', 'Recently used', null], ['GIF', 'Moving stickers (GIF)', 'gif'], ...STICKERS.map(([tab, icon]) => [icon, tab, 'stk']),
      ...EMOJI.map(([icon, name, list]) => [icon, name, list.split(' ')]), ['^_^', 'Kaomoji', KAOMOJI]];
    const recentStk = () => store.get('recentStk', []).filter(c => STK_BY.has(c));
    let cur = sets.findIndex(s => s[1] === store.get('etab', null));
    if (cur < 0) cur = store.get('recentEmoji', []).length || recentStk().length ? 0 : 2;
    const keep = b => b.addEventListener('mousedown', ev => ev.preventDefault());   // the text box keeps its cursor
    const tbox = () => panel.querySelector('.mdm-text');
    const emojiBtn = (e, kao) => {
      const b = node('button', 'mdm-e', e); b.type = 'button'; b.title = EMOJI_NAMES[e] || e; keep(b);
      b.addEventListener('click', () => {
        const t = tbox(); if (!t) return;
        const before = t.value.slice(0, t.selectionStart);
        insert(t, (kao && before && !/\s$/.test(before) ? ' ' : '') + e, '', false);
        store.set('recentEmoji', [e, ...store.get('recentEmoji', []).filter(x => x !== e)].slice(0, 40));
      });
      return b;
    };
    const stkBtn = x => {
      const b = node('button', 'mdm-stk'); b.type = 'button'; b.title = x.name + ' · ' + x.tab;
      const i = node('img'); i.src = stkUrl(x.c, false); i.alt = x.name; i.loading = 'lazy'; i.decoding = 'async'; i.referrerPolicy = 'no-referrer';
      b.append(i); keep(b);
      b.addEventListener('click', () => {
        const t = tbox(); if (!t) return;
        const before = t.value.slice(0, t.selectionStart);
        // stickers picked one after another stay on one line (side by side); a new line starts after other text
        const row = STK_IMG.test(before);
        insert(t, (row ? (/[ \t]$/.test(before) ? '' : ' ') : before && !/\n$/.test(before) ? '\n' : '') + '[img]' + stkUrl(x.c, true) + '[/img] ', '', false);
        store.set('recentStk', [x.c, ...recentStk().filter(c => c !== x.c)].slice(0, 24));
      });
      return b;
    };
    const head = txt => node('div', 'mdm-ehead', txt);
    const none = txt => node('div', 'mdm-enone', txt);
    const show = k => {
      cur = k; store.set('etab', sets[k][1]);
      tabs.querySelectorAll('.mdm-etab').forEach((b, i) => b.classList.toggle('mdm-on', i === k && !search.value.trim()));
      grid.textContent = ''; grid.scrollTop = 0;
      const set = sets[k];
      grid.classList.toggle('mdm-kao', set[1] === 'Kaomoji');
      grid.classList.toggle('mdm-sgrid', set[2] === 'stk' || set[2] === 'gif');
      if (set[2] === 'gif') { for (const [tab] of STICKERS) { const rows = STK_ALL.filter(x => x.gif && x.tab === tab); if (rows.length) grid.append(head(tab), ...rows.map(stkBtn)); } return; }
      if (set[2] === 'stk') { for (const [tab, , , secs] of STICKERS) if (tab === set[1]) for (const [sec, rows] of secs) { grid.append(head(sec)); for (const [c] of rows) grid.append(stkBtn(STK_BY.get(c))); } return; }
      if (!set[2]) {
        const rs = recentStk(), re = store.get('recentEmoji', []);
        if (!rs.length && !re.length) { grid.append(none('Emojis and stickers you use show up here.')); return; }
        if (rs.length) {
          grid.classList.add('mdm-sgrid');
          grid.append(head('Stickers'), ...rs.map(c => stkBtn(STK_BY.get(c))));
          if (re.length) grid.append(head('Emojis'));
          for (const e of re) { const b = emojiBtn(e); b.style.height = '40px'; grid.append(b); }
        } else for (const e of re) grid.append(emojiBtn(e));
        return;
      }
      for (const e of set[2]) grid.append(emojiBtn(e, set[1] === 'Kaomoji'));
    };
    const find = q => {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      tabs.querySelectorAll('.mdm-etab').forEach(b => b.classList.remove('mdm-on'));
      grid.textContent = ''; grid.scrollTop = 0; grid.classList.remove('mdm-kao'); grid.classList.add('mdm-sgrid');
      const stk = STK_ALL.filter(x => words.every(w => x.find.includes(w))).slice(0, 150);
      const seen = new Set(), emo = [];
      for (const [, , list] of EMOJI) for (const e of list.split(' ')) { if (seen.has(e)) continue; seen.add(e); const n = EMOJI_NAMES[e]; if (n && words.every(w => n.includes(w))) emo.push(e); }
      if (!stk.length && !emo.length) { grid.append(none('Nothing found for "' + q + '".')); return; }
      if (stk.length) grid.append(head('Stickers (' + stk.length + ')'), ...stk.map(stkBtn));
      if (emo.length) { grid.append(head('Emojis')); for (const e of emo.slice(0, 120)) { const b = emojiBtn(e); b.style.height = '40px'; grid.append(b); } }
    };
    search.addEventListener('input', () => { const q = search.value.trim(); if (q) find(q); else show(cur); });
    search.addEventListener('keydown', e => { if (e.key === 'Escape') { if (search.value) { search.value = ''; show(cur); } else { ui.emoji = false; render(); } e.stopPropagation(); } else if (e.key !== 'Enter') e.stopPropagation(); });
    sets.forEach(([icon, name, list], k) => {
      const b = node('button', 'mdm-etab' + (list === 'stk' ? ' mdm-stab' : list === 'gif' || name === 'Kaomoji' ? ' mdm-txt' : '')); b.type = 'button';
      b.title = list === 'stk' ? name + ' stickers' : name;
      if (list === 'stk') { const i = node('img'); i.src = stkUrl(icon, false); i.alt = name; i.referrerPolicy = 'no-referrer'; b.append(i); } else b.textContent = icon;
      keep(b);
      b.addEventListener('click', () => { search.value = ''; show(k); });
      if (k === 2 || k === 2 + STICKERS.length) tabs.append(node('div', 'mdm-esep'));
      tabs.append(b);
    });
    show(cur);
    return box;
  }
  function fitPicker() {                             // never taller than the room above the typing area in the chat
    if (!picker || !picker.isConnected) return;
    const host = picker.parentElement, top = host.getBoundingClientRect().top, lim = Math.max(0, panel.getBoundingClientRect().top + 44);
    picker.style.height = Math.round(Math.max(150, Math.min(340, top - lim - 6))) + 'px';
  }

  // ---- search in a chat (1.3.0) ---------------------------------------------------------
  function findMark() {
    const msgs = panel.querySelector('.mdm-msgs'); if (!msgs || !ui.find) return;
    msgs.querySelectorAll('mark.mdm-hit').forEach(m => m.replaceWith(document.createTextNode(m.textContent)));
    msgs.normalize();
    const q = (ui.find.q || '').trim().toLowerCase(), cnt = panel.querySelector('.mdm-findn');
    if (!q) { if (cnt) cnt.textContent = ''; return; }
    const walk = document.createTreeWalker(msgs, NodeFilter.SHOW_TEXT, { acceptNode: n => n.parentElement.closest('.mdm-body') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
    const nodes = []; while (walk.nextNode()) nodes.push(walk.currentNode);
    for (const n of nodes) {
      const t = n.nodeValue, low = t.toLowerCase(); let i = low.indexOf(q), from = 0; if (i < 0) continue;
      const frag = document.createDocumentFragment();
      while (i >= 0) { frag.append(t.slice(from, i)); const m = document.createElement('mark'); m.className = 'mdm-hit'; m.textContent = t.slice(i, i + q.length); frag.append(m); from = i + q.length; i = low.indexOf(q, from); }
      frag.append(t.slice(from)); n.replaceWith(frag);
    }
    const hits = [...msgs.querySelectorAll('mark.mdm-hit')], n = hits.length;
    if (ui.find.i >= n) ui.find.i = Math.max(0, n - 1);
    if (cnt) cnt.textContent = n ? (ui.find.i + 1) + ' / ' + n : 'none';
    if (n) { const h = hits[n - 1 - ui.find.i]; h.classList.add('mdm-cur'); if (ui.find.jump) { h.scrollIntoView({ block: 'center' }); ui.find.jump = false; } }
  }
  function findStep(older) {
    const n = panel.querySelectorAll('mark.mdm-hit').length; if (!n) return;
    ui.find.i = (ui.find.i + (older ? 1 : n - 1)) % n; ui.find.jump = true; findMark();
  }

  // ---- the panel --------------------------------------------------------------
  const css = `
  #mdm-fab { position: fixed; right: 18px; bottom: 18px; z-index: 99990; width: 46px; height: 46px; border-radius: 50%; border: 0; cursor: pointer; background: #2e51a2; color: #fff; box-shadow: 0 3px 12px rgba(0,0,0,.4); display: flex; align-items: center; justify-content: center; opacity: .85; transition: opacity .15s, transform .15s; }
  #mdm-fab:hover { opacity: 1; transform: scale(1.06); }
  #mdm-fab svg { width: 22px; height: 22px; fill: currentColor; }
  #mdm-fab b, .mdm-n { background: #e5484d; color: #fff; border-radius: 10px; font: 700 11px/16px Verdana, Arial, sans-serif; min-width: 16px; padding: 0 4px; text-align: center; box-sizing: border-box; }
  #mdm-fab b { position: absolute; right: -3px; top: -3px; }
  #mdm-fab b:empty { display: none; }
  #mdm-fab.mdm-flash { animation: mdmflash .5s 4; }
  @keyframes mdmflash { 50% { transform: scale(1.18); background: #e5484d; } }
  #mdm { position: fixed; right: 18px; bottom: 74px; z-index: 99991; width: 390px; height: min(600px, calc(100vh - 96px)); display: none; flex-direction: column; background: #1c1f26; color: #e6e8ee; border-radius: 12px; box-shadow: 0 10px 40px rgba(0,0,0,.55); font: 13px/1.45 Verdana, Arial, sans-serif; overflow: hidden; text-align: left; }
  #mdm.mdm-open { display: flex; }
  #mdm.mdm-big { width: min(720px, calc(100vw - 36px)); height: calc(100vh - 96px); }
  #mdm * { box-sizing: border-box; }
  #mdm a { color: #8fb0ff; text-decoration: none; } #mdm a:hover { text-decoration: underline; }
  .mdm-head { flex: none; display: flex; align-items: center; gap: 6px; padding: 9px 10px; background: #2e51a2; color: #fff; }
  .mdm-head .mdm-title { flex: 1; font-weight: 700; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #mdm .mdm-head a { color: #fff; }
  .mdm-hb { border: 0; background: none; color: #fff; cursor: pointer; font-size: 15px; padding: 2px 7px; border-radius: 6px; opacity: .85; line-height: 1.2; }
  .mdm-hb:hover { background: rgba(255,255,255,.18); opacity: 1; }
  .mdm-err { flex: none; padding: 6px 12px; background: #5a2328; color: #ffd7d9; font-size: 12px; }
  .mdm-list, .mdm-msgs { flex: 1; overflow-y: auto; min-height: 0; scrollbar-width: thin; }
  .mdm-row { display: flex; gap: 10px; align-items: center; padding: 9px 12px; cursor: pointer; border-bottom: 1px solid rgba(255,255,255,.05); }
  .mdm-row:hover { background: rgba(255,255,255,.06); }
  .mdm-av { flex: none; width: 38px; height: 38px; border-radius: 50%; background: #39404d center / cover no-repeat; display: flex; align-items: center; justify-content: center; font-weight: 700; color: #aab; }
  .mdm-rmid { flex: 1; min-width: 0; }
  .mdm-rname { font-weight: 700; display: flex; justify-content: space-between; gap: 8px; }
  .mdm-rname small { font-weight: 400; opacity: .55; flex: none; font-size: 11px; }
  .mdm-rprev { opacity: .65; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 12px; }
  .mdm-row.mdm-new .mdm-rprev { opacity: 1; font-weight: 700; }
  .mdm-row { position: relative; }
  .mdm-x { display: none; position: absolute; right: 6px; top: 4px; border: 0; background: #1c1f26; color: #e6e8ee; cursor: pointer; font-size: 11px; padding: 2px 6px; border-radius: 6px; opacity: .75; }
  .mdm-row:hover .mdm-x { display: block; } .mdm-x:hover { opacity: 1; background: #5a2328; }
  .mdm-head { cursor: move; user-select: none; touch-action: none; }
  #mdm.mdm-ew, #mdm.mdm-ew * { cursor: ew-resize !important; } #mdm.mdm-ns, #mdm.mdm-ns * { cursor: ns-resize !important; }
  #mdm.mdm-nwse, #mdm.mdm-nwse * { cursor: nwse-resize !important; } #mdm.mdm-nesw, #mdm.mdm-nesw * { cursor: nesw-resize !important; }
  #mdm.mdm-drag, #mdm.mdm-drag * { user-select: none !important; }
  .mdm-vol { width: 120px; }
  .mdm-note { padding: 14px; opacity: .6; text-align: center; font-size: 12px; }
  .mdm-add { flex: none; display: flex; gap: 6px; padding: 8px 10px; background: rgba(255,255,255,.04); }
  #mdm input[type=text], #mdm textarea { background: #12141a; color: #e6e8ee; border: 1px solid #343a47; border-radius: 8px; padding: 6px 9px; font: inherit; outline: none; width: 100%; }
  #mdm input[type=text]:focus, #mdm textarea:focus { border-color: #5b7fd6; }
  .mdm-btn { flex: none; border: 0; border-radius: 8px; background: #2e51a2; color: #fff; padding: 6px 12px; cursor: pointer; font: inherit; font-weight: 700; }
  .mdm-btn:hover { background: #3a62c0; } .mdm-btn.mdm-soft { background: #343a47; font-weight: 400; }
  .mdm-msgs { padding: 10px 10px 4px; display: flex; flex-direction: column; gap: 5px; }
  .mdm-day { align-self: center; font-size: 11px; opacity: .55; margin: 6px 0 2px; }
  .mdm-older { align-self: center; }
  .mdm-msg { max-width: 84%; display: flex; flex-direction: column; align-self: flex-start; position: relative; }
  .mdm-msg.mdm-me { align-self: flex-end; align-items: flex-end; }
  .mdm-subj { font-size: 10.5px; opacity: .5; margin: 2px 6px 1px; }
  .mdm-body { background: #2a2f3a; border-radius: 14px 14px 14px 4px; padding: 7px 11px; overflow-wrap: anywhere; word-break: break-word; }
  .mdm-me .mdm-body { background: #2e51a2; border-radius: 14px 14px 4px 14px; }
  #mdm .mdm-me .mdm-body a { color: #d6e2ff; text-decoration: underline; }
  .mdm-body.mdm-wait { opacity: .7; } .mdm-body.mdm-pend { opacity: .6; border: 1px dashed rgba(255,255,255,.4); }
  .mdm-body img, .mdm-prev img { max-width: 100%; max-height: 300px; border-radius: 8px; cursor: zoom-in; vertical-align: middle; height: auto; }
  .mdm-body iframe { max-width: 100%; border: 0; border-radius: 8px; aspect-ratio: 16 / 9; height: auto; width: 100%; }
  .mdm-body blockquote, .mdm-prev blockquote, .mdm-body .quotetext { margin: 4px 0; padding: 4px 9px; border-left: 3px solid rgba(255,255,255,.35); background: rgba(0,0,0,.18); border-radius: 4px; font-size: 12px; }
  .mdm-body pre, .mdm-body .codetext { white-space: pre-wrap; background: rgba(0,0,0,.3); padding: 5px 8px; border-radius: 6px; }
  .mdm-body .spoiler_content { background: rgba(0,0,0,.2); border-radius: 6px; padding: 2px 6px; }
  .mdm-body input[type=button] { background: #12141a; color: #e6e8ee; border: 1px solid #555d6e; border-radius: 6px; padding: 2px 9px; cursor: pointer; font: inherit; font-size: 12px; }
  .mdm-sp summary { cursor: pointer; opacity: .8; font-size: 12px; }
  .mdm-yt { position: relative; display: inline-block; } .mdm-yt span { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); background: rgba(0,0,0,.65); color: #fff; border-radius: 10px; padding: 5px 14px; font-size: 18px; }
  .mdm-meta { font-size: 10px; opacity: .45; margin: 1px 6px 0; display: flex; gap: 8px; }
  .mdm-meta span { cursor: pointer; display: none; } .mdm-msg:hover .mdm-meta span { display: inline; } .mdm-meta span:hover { text-decoration: underline; }
  .mdm-compose { flex: none; padding: 6px 9px 9px; border-top: 1px solid rgba(255,255,255,.07); position: relative; }
  .mdm-tools { display: flex; flex-wrap: wrap; gap: 2px; margin-bottom: 5px; }
  .mdm-tools button { border: 0; background: none; color: #c9cede; cursor: pointer; padding: 3px 7px; border-radius: 6px; font: 12px Verdana, Arial, sans-serif; }
  html[data-gp-picker] .mdm-tools > [data-a="gif"] { display: none; }
  .mdm-tools > .gp-dm b { font-weight: 800; }
  .mdm-tools button:hover, .mdm-tools button.mdm-on { background: rgba(255,255,255,.12); color: #fff; }
  .mdm-line { display: flex; gap: 6px; align-items: flex-end; }
  .mdm-text { resize: none; min-height: 36px; max-height: 150px; }
  .mdm-prev { max-height: 130px; overflow-y: auto; margin-bottom: 6px; padding: 6px 10px; border-radius: 10px; background: rgba(46,81,162,.35); font-size: 12.5px; overflow-wrap: anywhere; }
  .mdm-prev:empty { display: none; }
  .mdm-pop { position: absolute; left: 8px; right: 8px; bottom: 100%; background: #23272f; border: 1px solid #3a4150; border-radius: 10px; padding: 8px; box-shadow: 0 -6px 24px rgba(0,0,0,.45); max-height: 300px; display: flex; flex-direction: column; gap: 6px; }
  .mdm-gifgrid { overflow-y: auto; columns: 3; column-gap: 5px; min-height: 60px; }
  .mdm-gifgrid img { width: 100%; border-radius: 6px; margin-bottom: 5px; cursor: pointer; display: block; } .mdm-gifgrid img:hover { outline: 2px solid #8fb0ff; }
  .mdm-gifgrid .mdm-note { column-span: all; }
  .mdm-emo { display: flex; flex-wrap: wrap; gap: 2px; overflow-y: auto; } .mdm-emo span { cursor: pointer; padding: 3px 5px; border-radius: 6px; font-size: 16px; } .mdm-emo span:hover { background: rgba(255,255,255,.14); }
  .mdm-menu { flex: none; padding: 8px 12px; background: rgba(255,255,255,.04); display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
  .mdm-menu label { display: flex; gap: 6px; align-items: center; cursor: pointer; }
  #mdm-lb { position: fixed; inset: 0; z-index: 99999; background: rgba(0,0,0,.85); display: flex; align-items: center; justify-content: center; cursor: zoom-out; }
  #mdm-lb img { max-width: 94vw; max-height: 92vh; border-radius: 6px; }
  #mdm-lb b { position: fixed; top: 14px; right: 20px; color: #fff; font: 700 26px/1 Verdana, sans-serif; cursor: pointer; opacity: .8; }
  /* 1.3.0 */
  #mdm.mdm-s1 { font-size: 14.5px; } #mdm.mdm-s2 { font-size: 16px; } #mdm.mdm-s3 { font-size: 18px; }
  #mdm.mdm-s1 .mdm-rprev, #mdm.mdm-s1 .mdm-prev { font-size: 13.5px; } #mdm.mdm-s2 .mdm-rprev, #mdm.mdm-s2 .mdm-prev { font-size: 15px; } #mdm.mdm-s3 .mdm-rprev, #mdm.mdm-s3 .mdm-prev { font-size: 17px; }
  #mdm.mdm-pic .mdm-msgs, #mdm.mdm-pic .mdm-list { background: var(--mdm-pic); }
  #mdm.mdm-light { background: #f4f6fb; color: #1c1f26; }
  #mdm.mdm-light .mdm-b { background: #e8edf4; } #mdm.mdm-light .mdm-me .mdm-b { background: #cfe9fb; } #mdm.mdm-light .mdm-body { color: #2b3542; }
  #mdm.mdm-light a { color: #1f8fd6; } #mdm.mdm-light .mdm-head { background: #e4e9f1; color: #4a5566; } #mdm.mdm-light .mdm-head a, #mdm.mdm-light .mdm-head .mdm-title, #mdm.mdm-light .mdm-rname > span { color: #2b3542; }
  #mdm.mdm-light .mdm-compose, #mdm.mdm-light .mdm-menu { background: #e4e9f1; } #mdm.mdm-light .mdm-tools button, #mdm.mdm-light .mdm-prev { background: #fff; }
  #mdm.mdm-light .mdm-pin { background: #fff; color: #2b3542; }
  #mdm.mdm-light input[type=text], #mdm.mdm-light textarea, #mdm.mdm-light select { background: #fff; color: #1c1f26; border-color: #c5ccda; }
  #mdm.mdm-light .mdm-tools button { color: #3b4252; } #mdm.mdm-light .mdm-tools button:hover, #mdm.mdm-light .mdm-tools button.mdm-on { color: #1f8fd6; }
  #mdm.mdm-light .mdm-row { border-bottom-color: rgba(0,0,0,.06); } #mdm.mdm-light .mdm-row:hover { background: rgba(0,0,0,.04); }
  #mdm.mdm-light .mdm-emoji, #mdm.mdm-light .mdm-pop { background: #fff; border-color: #c5ccda; } #mdm.mdm-light .mdm-x { background: #f4f6fb; color: #1c1f26; }
  #mdm.mdm-light .mdm-btn.mdm-soft { background: #d5dbe7; color: #1c1f26; } #mdm.mdm-light .mdm-add { background: none; }
  #mdm select { background: #12141a; color: #e6e8ee; border: 1px solid #343a47; border-radius: 6px; padding: 2px 4px; font: inherit; font-size: 12px; max-width: 100%; }
  .mdm-menu .mdm-mrow { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .mdm-menu .mdm-bad { color: #ff9b9f; } .mdm-menu .mdm-good { color: #8fe0a8; }
  .mdm-okbar { flex: none; padding: 6px 12px; background: #1f4a33; color: #d4f5e0; font-size: 12px; cursor: pointer; }
  .mdm-upd { color: #7dff9b !important; font-weight: 700; }
  #mdm-fab i { position: absolute; left: -2px; top: -2px; width: 12px; height: 12px; border-radius: 50%; background: #3ccf6e; border: 2px solid #fff; }
  .mdm-pin { position: absolute; right: 30px; top: 4px; display: none; border: 0; background: #1c1f26; color: #e6e8ee; cursor: pointer; font-size: 11px; padding: 2px 6px; border-radius: 6px; opacity: .75; }
  .mdm-row:hover .mdm-pin { display: block; } .mdm-pin:hover { opacity: 1; background: #343a47; }
  .mdm-pinned { font-size: 10px; opacity: .6; margin-right: 4px; }
  .mdm-hb.mdm-live.mdm-on { background: rgba(255,214,0,.25); color: #ffe066; opacity: 1; }
  .mdm-livemsg .mdm-body { box-shadow: inset 0 0 0 1px rgba(255,214,0,.35); }
  .mdm-sys { align-self: center; font-size: 11px; opacity: .55; margin: 2px 0; }
  .mdm-hint { font-size: 10.5px; opacity: .55; margin-top: 3px; }
  .mdm-find { flex: none; display: flex; gap: 4px; align-items: center; padding: 5px 8px; background: rgba(255,255,255,.05); }
  .mdm-find input { flex: 1; } .mdm-findn { font-size: 11px; opacity: .7; min-width: 44px; text-align: center; }
  .mdm-find button { border: 0; background: none; color: inherit; cursor: pointer; padding: 2px 6px; border-radius: 6px; font-size: 12px; } .mdm-find button:hover { background: rgba(255,255,255,.12); }
  mark.mdm-hit { background: #ffe066; color: #000; border-radius: 3px; padding: 0 1px; } mark.mdm-hit.mdm-cur { background: #ff9f1a; outline: 2px solid #ff9f1a; }
  .mdm-jump { position: absolute; right: 14px; top: -46px; width: 36px; height: 36px; border-radius: 50%; border: 0; cursor: pointer; background: #2e51a2; color: #fff; font-size: 18px; box-shadow: 0 3px 12px rgba(0,0,0,.4); display: none; z-index: 2; }
  .mdm-jump.mdm-show { display: block; }
  .mdm-popin { animation: mdmpop .35s cubic-bezier(.2,1.4,.4,1); }
  @keyframes mdmpop { from { transform: scale(.85) translateY(8px); opacity: 0; } to { transform: none; opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { .mdm-popin { animation: none; } }
  .mdm-body img[src*="cdn.7tv.app"], .mdm-body img[src*="frankerfacez.com"], .mdm-body img[src*="/dms/stickers/"], .mdm-body img[src*="media.tenor.com"][src$="/s.gif"],
  .mdm-prev img[src*="cdn.7tv.app"], .mdm-prev img[src*="frankerfacez.com"], .mdm-prev img[src*="/dms/stickers/"], .mdm-prev img[src*="media.tenor.com"][src$="/s.gif"] { max-width: 96px; max-height: 96px; }
  .mdm-emoji { position: absolute; left: 8px; right: 8px; bottom: 100%; height: 340px; display: flex; flex-direction: column; background: #23272f; border: 1px solid #3a4150; border-radius: 10px; box-shadow: 0 -6px 24px rgba(0,0,0,.45); overflow: hidden; z-index: 3; }
  #mdm .mdm-esearch { flex: none; margin: 6px 6px 0; width: auto; background: #12141a; color: inherit; border: 1px solid #343a47; border-radius: 7px; padding: 5px 9px; font: inherit; font-size: 12.5px; outline: none; }
  #mdm.mdm-light .mdm-esearch { background: #fff; border-color: #c5ccda; }
  .mdm-ebody { flex: 1; min-height: 0; display: flex; margin-top: 5px; border-top: 1px solid rgba(255,255,255,.08); }
  .mdm-etabs { flex: none; width: 78px; display: grid; grid-template-columns: 1fr 1fr; align-content: start; gap: 2px; padding: 4px; overflow-y: auto; scrollbar-width: none; border-right: 1px solid rgba(255,255,255,.08); background: rgba(255,255,255,.03); }
  .mdm-etabs::-webkit-scrollbar { display: none; }
  .mdm-etab { border: 0; background: none; cursor: pointer; font-size: 17px; height: 32px; padding: 0; border-radius: 7px; color: inherit; display: flex; align-items: center; justify-content: center; min-width: 0; font-family: "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif; }
  .mdm-etab:hover { background: rgba(255,255,255,.1); } .mdm-etab.mdm-on { background: rgba(91,127,214,.4); }
  .mdm-etab.mdm-txt { font-size: 11px; font-weight: 700; font-family: Verdana, Arial, sans-serif; }
  .mdm-etab img { width: 30px; height: 30px; object-fit: contain; display: block; pointer-events: none; }
  .mdm-esep { grid-column: 1 / -1; height: 1px; margin: 2px 0; background: rgba(255,255,255,.14); }
  .mdm-egrid { flex: 1; min-width: 0; overflow-y: auto; padding: 4px; display: grid; grid-template-columns: repeat(auto-fill, minmax(34px, 1fr)); gap: 1px; align-content: start; scrollbar-width: thin; }
  .mdm-egrid.mdm-kao { grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); }
  .mdm-egrid.mdm-sgrid { grid-template-columns: repeat(auto-fill, minmax(62px, 1fr)); gap: 3px; }
  .mdm-e { border: 0; background: none; cursor: pointer; font-size: 21px; height: 34px; border-radius: 6px; padding: 0; color: inherit; font-family: "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif; }
  .mdm-kao .mdm-e { font-size: 13px; font-family: Verdana, Arial, sans-serif; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mdm-e:hover, .mdm-stk:hover { background: rgba(255,255,255,.12); }
  .mdm-ehead { grid-column: 1 / -1; font-size: 11px; font-weight: 700; opacity: .65; padding: 6px 3px 2px; text-transform: uppercase; letter-spacing: .04em; }
  .mdm-stk { border: 0; background: none; cursor: pointer; height: 62px; border-radius: 8px; padding: 3px; display: flex; align-items: center; justify-content: center; }
  .mdm-stk img { max-width: 100%; max-height: 100%; object-fit: contain; pointer-events: none; }
  .mdm-enone { grid-column: 1 / -1; padding: 14px; opacity: .6; text-align: center; font-size: 12px; }
  /* 1.3.0: the AniList DMs look */
  #mdm-fab { background: #151f2e; color: #3db4f2; opacity: 1; box-shadow: 0 4px 14px rgba(0,0,0,.35); }
  #mdm { background: #151f2e; color: #9fadbd; font: 14px/1.45 Overpass, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; box-shadow: 0 10px 40px rgba(0,0,0,.45), 0 0 0 1px rgba(159,173,189,.08); }
  #mdm a { color: #3db4f2; }
  .mdm-head { background: #0b1622; color: #9fadbd; padding: 9px 10px 9px 14px; }
  .mdm-head .mdm-title { font-size: 15px; color: #c8d2dc; }
  #mdm .mdm-head a { color: #c8d2dc; } #mdm .mdm-head a:hover { color: #3db4f2; text-decoration: none; }
  .mdm-hb { color: inherit; width: 28px; height: 28px; padding: 0; font-size: 16px; line-height: 28px; text-align: center; opacity: .75; }
  .mdm-hb:hover, .mdm-hb.mdm-on { background: rgba(159,173,189,.1); color: #3db4f2; opacity: 1; }
  .mdm-hb.mdm-live { opacity: .55; } .mdm-hb.mdm-live.mdm-on { background: none; color: #f5c542; opacity: 1; }
  .mdm-row { padding: 10px 14px; gap: 11px; border-bottom: 0; }
  .mdm-row:hover { background: rgba(159,173,189,.06); }
  .mdm-row .mdm-av { width: 42px; height: 42px; }
  .mdm-av { background-color: rgba(159,173,189,.12); color: #9fadbd; }
  .mdm-rname > span { color: #c8d2dc; font-size: 14px; } .mdm-rname small { font-size: 12px; opacity: .6; }
  .mdm-rprev { font-size: 13px; opacity: .75; margin-top: 2px; }
  .mdm-row.mdm-new .mdm-rprev { color: #c8d2dc; font-weight: 600; }
  .mdm-row:hover .mdm-rname small { visibility: hidden; }
  .mdm-pin, .mdm-x { background: #0b1622; color: #9fadbd; }
  .mdm-add { background: none; padding: 8px 12px; }
  #mdm input[type=text], #mdm textarea, #mdm input[type=search] { background: #151f2e; color: #c8d2dc; border: 1px solid rgba(159,173,189,.18); }
  #mdm input[type=text]:focus, #mdm textarea:focus { border-color: rgba(61,180,242,.7); }
  .mdm-btn { background: #3db4f2; color: #fff; border-radius: 6px; } .mdm-btn:hover { background: #59c2f7; }
  .mdm-btn.mdm-soft { background: rgba(159,173,189,.14); color: #c8d2dc; }
  .mdm-msgs { padding: 10px 12px 6px; gap: 2px; }
  .mdm-day { font-size: 11.5px; opacity: .6; margin: 10px 0 6px; font-weight: 600; letter-spacing: .02em; }
  .mdm-msg { margin-top: 6px; max-width: 82%; }
  .mdm-b { min-width: 60px; padding: 7px 11px 6px; border-radius: 14px 14px 14px 4px; background: rgba(159,173,189,.09); overflow-wrap: anywhere; word-break: break-word; }
  .mdm-me .mdm-b { background: rgba(61,180,242,.2); border-radius: 14px 14px 4px 14px; }
  .mdm-b.mdm-pend { opacity: .65; border: 1px dashed rgba(159,173,189,.35); }
  .mdm-body, .mdm-me .mdm-body { background: none; padding: 0; border-radius: 0; color: #c8d2dc; font-size: 14.5px; line-height: 1.5; }
  .mdm-body.mdm-pend { border: 0; }
  #mdm .mdm-me .mdm-body a { color: #8fd4f8; }
  .mdm-mh { display: flex; gap: 8px; align-items: baseline; font-size: 12px; margin-bottom: 2px; }
  .mdm-mh b { color: #3db4f2; font-weight: 700; } .mdm-mh span { opacity: .55; margin-left: auto; white-space: nowrap; }
  .mdm-mh .mdm-lt { font-style: normal; color: #f5c542; margin-right: 3px; }
  .mdm-livemsg .mdm-b { box-shadow: inset 0 0 0 1px rgba(245,197,66,.3); }
  .mdm-livemsg .mdm-body { box-shadow: none; }
  .mdm-meta { font-size: 11px; min-height: 0; }
  .mdm-compose { background: #0b1622; border-top: 0; padding: 6px 10px 9px; }
  .mdm-tools { gap: 3px; }
  .mdm-tools button { min-width: 28px; height: 26px; padding: 0 6px; font: 600 12.5px/24px Overpass, -apple-system, 'Segoe UI', Arial, sans-serif; border-radius: 5px; border: 1px solid rgba(159,173,189,.14); background: #151f2e; color: #c8d2dc; }
  .mdm-tools button:hover, .mdm-tools button.mdm-on { color: #3db4f2; border-color: rgba(61,180,242,.5); background: #151f2e; }
  .mdm-text { min-height: 42px; padding: 9px 11px; border-radius: 10px !important; font-size: 14.5px; line-height: 1.45; }
  .mdm-send { border-radius: 6px; }
  .mdm-compose .mdm-hint { margin-top: 5px; font-size: 12px; opacity: .55; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mdm-prev { background: #151f2e; border: 1px dashed rgba(159,173,189,.25); color: #c8d2dc; font-size: 14px; }
  .mdm-menu { background: #0b1622; }
  #mdm select { background: #151f2e; color: #c8d2dc; border-color: rgba(159,173,189,.25); }
  .mdm-emoji, .mdm-pop { background: #151f2e; border-color: rgba(159,173,189,.15); }
  .mdm-err { background: rgba(232,93,117,.18); color: #f5a3b0; }
  .mdm-okbar { background: rgba(61,180,242,.15); color: #c8d2dc; }
  .mdm-jump { background: #151f2e; color: #3db4f2; box-shadow: 0 3px 12px rgba(0,0,0,.45); }
  @media (max-width: 520px) { #mdm, #mdm.mdm-big { right: 0; bottom: 0; width: 100vw; height: 100vh; height: 100dvh; border-radius: 0; } }
  `;
  document.head.appendChild(el('style', '', css));
  const fab = el('button'); fab.id = 'mdm-fab'; fab.title = 'MAL DMs';
  fab.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/></svg><b></b>';
  const panel = el('div'); panel.id = 'mdm';
  document.body.append(fab, panel);

  const nearBottom = () => { const b = panel.querySelector('.mdm-msgs'); return !b || b.scrollHeight - b.scrollTop - b.clientHeight < 80; };
  const toBottom = () => { const b = panel.querySelector('.mdm-msgs'); if (b) b.scrollTop = b.scrollHeight; };
  const title0 = document.title;
  function badge() {
    const n = unreadTotal(); fab.querySelector('b').textContent = n ? (n > 99 ? '99+' : n) : '';
    const dot = fab.querySelector('i'), up = hasNewVer();
    if (up && !dot) fab.appendChild(el('i')).title = 'A newer MAL DMs is out';
    else if (!up && dot) dot.remove();
    const t = (n ? '(' + n + ') ' : '') + title0; if (document.title !== t) document.title = t;
  }
  function flash() { fab.classList.remove('mdm-flash'); void fab.offsetWidth; fab.classList.add('mdm-flash'); }
  const pad = n => (n < 10 ? '0' : '') + n;
  const clock = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  function dayName(t) {
    const d = new Date(t), n = new Date(), y = new Date(Date.now() - 864e5);
    if (d.toDateString() === n.toDateString()) return 'Today';
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() === n.getFullYear() ? undefined : 'numeric' });
  }
  const shortWhen = t => !t ? '' : dayName(t) === 'Today' ? clock(t) : dayName(t);
  function avHtml(name, small) {
    const k = lower(name), u = avatars[k];
    if (u == null) avatar(name);
    const st = (small ? 'width:26px;height:26px;font-size:11px;' : '') + (u ? 'background-image:url(&quot;' + esc(u) + '&quot;)' : '');
    return '<div class="mdm-av" data-n="' + esc(k) + '" style="' + st + '">' + (u ? '' : esc(name.slice(0, 1).toUpperCase())) + '</div>';
  }

  const noteBar = () => ui.note ? '<div class="mdm-okbar" data-a="note" title="Click to close">' + esc(ui.note) + ' &nbsp;&#10005;</div>' : '';
  function soundOptions() {
    const p = pickNow(), o = (v, t) => '<option value="' + esc(v) + '"' + (p === v ? ' selected' : '') + '>' + esc(t) + '</option>';
    let s = '<optgroup label="Built in">' + o('new', 'Nya (Cute Anime Girl Noise)') + (NYA_OLD ? o('old', 'Nya (old)') : '') + (NYA_CAT ? o('cat', 'Anime cat girl') : '') + '</optgroup>';
    const d = dropSounds(); if (d.length) s += '<optgroup label="Shared">' + d.map(n => o('d:' + n, dropTitle(n))).join('') + '</optgroup>';
    const u = ownSounds(); if (u.length) s += '<optgroup label="Yours">' + u.map(x => o('u:' + x.id, x.name)).join('') + '</optgroup>';
    return s;
  }
  function menuHtml() {
    const sel = (cls, list, cur) => '<select class="' + cls + '">' + list.map(([v, t]) => '<option value="' + v + '"' + (String(cur) === String(v) ? ' selected' : '') + '>' + t + '</option>').join('') + '</select>';
    const chk = (o, t) => '<label><input type="checkbox" data-o="' + o + '"' + (opts[o] ? ' checked' : '') + '> ' + t + '</label>';
    const u = store.get('upd', null) || {};
    return '<div class="mdm-menu">'
      + chk('enterSends', 'Enter sends (Shift+Enter = new line)') + chk('pasteLinks', 'Pasted picture / YouTube links become pictures / players')
      + chk('preview', 'Live preview while typing') + chk('sound', 'Sound for a new message') + chk('notify', 'Windows notification when MAL is not in front')
      + '<div class="mdm-mrow">Sound <select class="mdm-sndsel" title="The sound for new messages">' + soundOptions() + '</select>'
      + '<button class="mdm-btn mdm-soft" data-a="nya">Play</button>'
      + '<button class="mdm-btn mdm-soft" data-a="addsnd" title="An MP3 / M4A / OGG / WAV of up to ' + SOUND_MAX_S + ' s and ' + SOUND_MAX_MB + ' MB; it stays in this browser">Add your own…</button>'
      + (pickNow().startsWith('u:') ? '<button class="mdm-btn mdm-soft" data-a="rmsnd">Remove it</button>' : '') + '</div>'
      + (soundNote ? '<div class="' + (soundNote.bad ? 'mdm-bad' : 'mdm-good') + '">' + esc(soundNote.text) + '</div>' : '')
      + '<label>Volume <input type="range" class="mdm-vol" min="0" max="100" value="' + Math.round(opts.volume * 100) + '"></label>'
      + '<div class="mdm-mrow">Text size ' + sel('mdm-sizesel', [[0, 'Normal'], [1, 'Bigger'], [2, 'Big'], [3, 'Biggest']], opts.size | 0) + '</div>'
      + '<div class="mdm-mrow">Background ' + sel('mdm-bgsel', [['default', 'Dark'], ['light', 'Light'], ['own', 'Your own picture']], opts.bg)
      + (opts.bg === 'own' ? '<button class="mdm-btn mdm-soft" data-a="bgpick">Choose…</button><button class="mdm-btn mdm-soft" data-a="bgrm">Remove</button>' : '') + '</div>'
      + (opts.bg === 'own' ? '<div class="mdm-mrow">Darken <input type="range" class="mdm-bgdim" min="0" max="85" value="' + Math.round((+opts.bgDim || 0) * 100) + '"> ' + chk('bgFill', 'Fill the chat (crops it)') + '</div>' : '')
      + (bgNote ? '<div class="mdm-bad">' + esc(bgNote) + '</div>' : '')
      + '<div class="mdm-mrow">MAL DMs ' + VERSION + ' <button class="mdm-btn mdm-soft" data-a="upd">Check for updates</button>'
      + (hasNewVer() ? ' <a class="mdm-upd" href="' + RAW + '" target="_blank">Update to ' + esc(u.v) + '</a>' : ui.updMsg ? ' <span class="' + (/newest|Checking/.test(ui.updMsg) ? 'mdm-good' : 'mdm-bad') + '">' + esc(ui.updMsg) + '</span>' : '') + '</div>'
      + (box ? '<a href="#" data-a="corner">Put the chat back in the corner</a>' : '')
      + '<a href="' + BASE + '">Open MAL\'s own message page</a></div>';
  }
  function render() {
    badge(); applyBg(); liveWatch();
    panel.classList.toggle('mdm-open', ui.open);
    if (!ui.open) return;
    if (ui.view === 'chat' && ui.friend) return renderChat();
    shown.f = '';
    const fs = friends();
    let h = '<div class="mdm-head"><span class="mdm-title">MAL DMs</span>'
      + (hasNewVer() ? '<a class="mdm-hb mdm-upd" href="' + RAW + '" target="_blank" title="MAL DMs ' + esc((store.get('upd', null) || {}).v) + ' is out: click to update">&#11014;</a>' : '')
      + '<button class="mdm-hb" data-a="refresh" title="Check for new messages">&#8635;</button><button class="mdm-hb" data-a="menu" title="Options">&#8943;</button><button class="mdm-hb" data-a="close" title="Close">&#10005;</button></div>';
    if (ui.err) h += '<div class="mdm-err">' + esc(ui.err) + '</div>';
    h += noteBar();
    if (ui.menu) h += menuHtml();
    h += '<div class="mdm-add"><input type="text" class="mdm-newname" placeholder="Message someone new: their MAL name"><button class="mdm-btn" data-a="new">Chat</button></div>';
    h += '<div class="mdm-list">';
    if (!fs.length) h += '<div class="mdm-note">' + (ui.busy ? 'Reading your messages…' : 'No messages yet.') + '</div>';
    for (const f of fs) {
      const l = f.last, k = lower(f.name), pk = pending[k], pin = !!pins[k], lv = f.live;
      const prev = pk ? '<i>Waiting to send…</i>'
        : lv ? '&#9889; ' + (lower(lv.u) === lower(me) ? 'You: ' : '') + esc(snipText(lv.x))
        : (l.mine ? 'You: ' : '') + esc(snipText(l.prev || '') || (l.id ? baseSubj(l.subj) : 'New chat'));
      h += '<div class="mdm-row' + (f.unread ? ' mdm-new' : '') + '" data-f="' + esc(f.name) + '">' + avHtml(f.name) + '<div class="mdm-rmid"><div class="mdm-rname"><span>' + (pin ? '<span class="mdm-pinned" title="Pinned">&#128204;</span>' : '') + esc(f.name) + '</span><small>' + esc(shortWhen(f.at)) + '</small></div>'
        + '<div class="mdm-rprev">' + prev + '</div></div>' + (f.unread ? '<span class="mdm-n">' + f.unread + '</span>' : '')
        + '<button class="mdm-pin" data-a="pin" title="' + (pin ? 'Unpin' : 'Pin this chat to the top') + '">' + (pin ? 'Unpin' : 'Pin') + '</button>'
        + '<button class="mdm-x" data-a="hide" title="Take this chat off the list (nothing is deleted on MAL; it comes back with a new message)">&#10005;</button></div>';
    }
    if (ui.busy && fs.length) h += '<div class="mdm-note">Reading older messages…</div>';
    h += '</div>';
    panel.innerHTML = h;
  }

  // MAL messages (by number) and live messages (by time) in one list
  function chatItems(f) {
    const mal = msgsOf(f).filter(m => !isCopyMsg(m) || !copyCovered(m)), lv = liveAll(f), out = [];
    let i = 0, j = 0, lastT = 0;
    while (i < mal.length || j < lv.length) {
      const m = mal[i], l = lv[j], mt = m ? (m.t || lastT) : Infinity;
      if (m && (!l || mt <= l.tms)) { out.push({ m, t: mt, id: String(m.id) }); lastT = mt; i++; }
      else { out.push({ l, t: l.tms, id: 'L' + l.id }); j++; }
    }
    return out;
  }
  const shown = { f: '', ids: new Set() };
  function updateJump() {
    const j = panel.querySelector('.mdm-jump'); if (!j) return;
    const nb = nearBottom(); j.classList.toggle('mdm-show', !nb);
    if (nb && ui.friend && document.visibilityState === 'visible' && liveUnread(ui.friend)) { liveSeenNow(ui.friend); badge(); }
  }
  function renderChat() {
    const f = ui.friend, k = lower(f), items = chatItems(f), finding = !!(ui.find && (ui.find.q || '').trim());
    const list = finding ? items : items.slice(-ui.shown);
    const keep = panel.querySelector('.mdm-text'), had = keep && panel.dataset.f === k, val = had ? keep.value : (drafts[k] || ''), sel = had ? [keep.selectionStart, keep.selectionEnd] : null, focus = had && document.activeElement === keep;
    const fq = panel.querySelector('.mdm-findq'), fFocus = !!fq && document.activeElement === fq, fSel = fq ? [fq.selectionStart, fq.selectionEnd] : null;
    const pf = picker && picker.contains(document.activeElement) ? document.activeElement : null;
    const msgsBox = panel.querySelector('.mdm-msgs'), stick = !had || nearBottom(), oldTop = msgsBox ? msgsBox.scrollTop : 0;
    const lon = liveOn(f), lkey = !!liveKeyRaw(f), saving = new Set((store.get('lsave', {})[k] || []).map(x => x.id));
    let h = '<div class="mdm-head"><button class="mdm-hb" data-a="back" title="All chats">&#8249;</button>' + avHtml(f, true) + '<span class="mdm-title"><a href="/profile/' + encodeURIComponent(f) + '" target="_blank">' + esc(f) + '</a></span>'
      + '<button class="mdm-hb mdm-live' + (lon ? ' mdm-on' : '') + '" data-a="live" title="' + (lon ? 'Live chat is on: click to send through MAL only' : lkey ? 'Live chat is paused: click to turn it on again' : 'Live chat: messages arrive at once (both of you need MAL DMs 1.3.0)') + '">&#9889;</button>'
      + '<button class="mdm-hb' + (ui.find ? ' mdm-on' : '') + '" data-a="find" title="Search this chat (Ctrl+F)">&#128269;</button>'
      + '<button class="mdm-hb" data-a="cmenu" title="Options">&#8943;</button><button class="mdm-hb" data-a="big" title="Bigger / smaller">&#10530;</button><button class="mdm-hb" data-a="close" title="Close">&#10005;</button></div>';
    if (ui.err) h += '<div class="mdm-err">' + esc(ui.err) + '</div>';
    h += noteBar();
    if (ui.find) h += '<div class="mdm-find"><input type="text" class="mdm-findq" placeholder="Search this chat"><span class="mdm-findn"></span><button data-a="fold" title="Older (Enter)">&#9650;</button><button data-a="fnew" title="Newer (Shift+Enter)">&#9660;</button><button data-a="fclose" title="Close (Esc)">&#10005;</button></div>';
    if (ui.cmenu) h += '<div class="mdm-menu"><div>Subject line of your messages (MAL needs one). Empty = "re: " + the last subject.</div><input type="text" class="mdm-subjin" maxlength="100" placeholder="' + esc(subjectFor(f).text) + '" value="' + esc(subjects[k] || '') + '"><a href="' + esc(sendUrl(f)) + '" target="_blank">Write on MAL\'s own page instead</a></div>';
    h += '<div class="mdm-msgs">';
    const more = items.length > list.length, deep = !(db.deep.inboxDone && db.deep.sentDone);
    if (more) h += '<button class="mdm-btn mdm-soft mdm-older" data-a="older">Show older (' + (items.length - list.length) + ')</button>';
    else if (deep) h += '<button class="mdm-btn mdm-soft mdm-older" data-a="deeper">' + (ui.busy ? 'Looking…' : 'Look for older messages on MAL') + '</button>';
    let day = '', subj = null, prevWho = '';
    const pop = shown.f === k, now = new Set(), tail = list.length - 3;
    list.forEach((it, n) => {
      now.add(it.id);
      const pc = pop && n >= tail && !shown.ids.has(it.id) ? ' mdm-popin' : '';
      const dn = it.t ? dayName(it.t) : '';
      if (dn && dn !== day) { day = dn; prevWho = ''; h += '<div class="mdm-day">' + esc(dn) + '</div>'; }
      const head = (who, mine, tm) => { const cont = prevWho === lower(who); prevWho = lower(who); return '<div class="mdm-mh">' + (mine || cont ? '' : '<b>' + esc(who) + '</b>') + '<span>' + tm + '</span></div>'; };
      const tail2 = '<div class="mdm-meta"><span data-a="quote">Reply</span><span data-a="copy">Copy</span></div></div>';
      if (it.l) {
        const l = it.l, mine = lower(l.u) === lower(me);
        h += '<div class="mdm-msg mdm-livemsg' + (mine ? ' mdm-me' : '') + pc + '" data-id="' + esc(it.id) + '"><div class="mdm-b">'
          + head(mine ? me : f, mine, '<i class="mdm-lt" title="Live message' + (mine ? (saving.has(l.id) ? ': goes into MAL with the next 30 s save' : ': saved in MAL') : '') + '">&#9889;</i>' + clock(l.tms) + (mine && saving.has(l.id) ? ' · saving to MAL…' : ''))
          + '<div class="mdm-body">' + bb2html(l.x) + '</div></div>' + tail2;
        return;
      }
      const m = it.m;
      if (isKeyMsg(m)) { h += '<div class="mdm-sys" data-id="' + m.id + '">&#9889; Live chat turned on by ' + esc(m.mine ? 'you' : m.who) + (m.t ? ' · ' + esc(dayName(m.t)) + ' ' + clock(m.t) : '') + '</div>'; return; }
      const copy = isCopyMsg(m), bs = copy ? subj : baseSubj(m.subj);
      let body = bodies[m.id]; if (body != null && copy) body = body.replace(/(<br\s*\/?>\s*)*dmsk:\s*[\w,-]+/i, '');
      h += '<div class="mdm-msg' + (m.mine ? ' mdm-me' : '') + pc + '" data-id="' + m.id + '">' + (subj !== null && bs && bs !== subj ? '<div class="mdm-subj">' + esc(bs) + '</div>' : '')
        + '<div class="mdm-b">' + head(m.mine ? me : m.who, m.mine, m.t ? (m.exact ? '' : '~') + clock(m.t) : '')
        + '<div class="mdm-body' + (body == null ? ' mdm-wait' : '') + '">' + (body != null ? body : esc(m.prev) + ' …') + '</div></div>' + tail2;
      subj = bs;
    });
    shown.f = k; shown.ids = now;
    if (pending[k]) h += '<div class="mdm-msg mdm-me"><div class="mdm-b mdm-pend"><div class="mdm-mh"><span>' + (ui.sending ? 'Sending…' : 'Sends in <b class="mdm-count"></b>') + '</span></div><div class="mdm-body">' + bb2html(pending[k]) + '</div></div>' + (ui.sending ? '' : '<div class="mdm-meta" style="opacity:.8"><span data-a="unqueue" style="display:inline">Take back</span></div>') + '</div>';
    if (!list.length && !pending[k]) h += '<div class="mdm-note">Say hello to ' + esc(f) + '.</div>';
    h += '</div><div class="mdm-compose"><button class="mdm-jump" data-a="jump" title="Newest messages">&#8595;</button>';
    if (ui.gif) h += '<div class="mdm-pop"><input type="text" class="mdm-gifq" placeholder="Search GIFs (Tenor)"><div class="mdm-gifgrid"><div class="mdm-note">Type what you are looking for.</div></div></div>';
    h += '<div class="mdm-prev"></div><div class="mdm-tools">'
      + [['b', '<b>B</b>', 'Bold (Ctrl+B)'], ['i', '<i>I</i>', 'Italic (Ctrl+I)'], ['s', '<s>S</s>', 'Strike'], ['spoiler', 'Spoiler', 'Spoiler'], ['url', 'Link', 'Link'], ['img', 'Img', 'Picture link'], ['yt', 'YT', 'YouTube link'], ['center', 'Centre', 'Centred'], ['quote', 'Quote', 'Quote']]
        .map(t => '<button data-t="' + t[0] + '" title="' + t[2] + '">' + t[1] + '</button>').join('')
      + '<button data-a="gif" class="' + (ui.gif ? 'mdm-on' : '') + '" title="Search any GIF (Tenor)"><b>GIF</b></button><button data-a="emoji" class="' + (ui.emoji ? 'mdm-on' : '') + '" title="Stickers and emojis">&#128578;</button><button data-a="eye" class="' + (opts.preview ? 'mdm-on' : '') + '" title="Live preview on / off">&#128065;</button></div>'
      + '<div class="mdm-line"><textarea class="mdm-text" rows="1" placeholder="Message ' + esc(f) + '"></textarea><button class="mdm-btn mdm-send" data-a="send">Send</button></div>'
      + '<div class="mdm-hint">' + (lon ? '&#9889; Live: arrives at once · saved into MAL every 30 s' : lkey ? 'Live chat paused: your messages go through MAL (one per 30 s)'
        : (opts.enterSends ? 'Enter sends · Shift+Enter new line' : 'Ctrl+Enter sends') + ' · MAL: one message per 30 s') + '</div>'
      + '</div>';
    panel.innerHTML = h; panel.dataset.f = k;
    const tbox = panel.querySelector('.mdm-text'); tbox.value = val; grow(tbox); preview();
    if (sel) tbox.setSelectionRange(sel[0], sel[1]);
    if (ui.emoji) { if (!picker) picker = buildPicker(); panel.querySelector('.mdm-compose').appendChild(picker); fitPicker(); }
    let fFocusNow = false;
    if (ui.find) {
      const q = panel.querySelector('.mdm-findq'); q.value = ui.find.q || '';
      if (fFocus || ui.find.focus) { q.focus({ preventScroll: true }); if (fSel) q.setSelectionRange(fSel[0], fSel[1]); ui.find.focus = false; fFocusNow = true; }
    }
    if (pf && pf.isConnected) pf.focus({ preventScroll: true });
    else if (!fFocusNow && (focus || !had)) tbox.focus({ preventScroll: true });
    const nb = panel.querySelector('.mdm-msgs'); if (stick && !finding) nb.scrollTop = nb.scrollHeight; else nb.scrollTop = oldTop;
    if (ui.find) findMark();
    panel.querySelectorAll('.mdm-body img').forEach(i => i.addEventListener('load', () => { if (stick && nearBottom()) toBottom(); }, { once: true }));
    list.slice().reverse().forEach(it => { if (it.m) loadBody(it.m); });
    msgsOf(f).filter(m => (isCopyMsg(m) || isKeyMsg(m)) && bodies[m.id] == null).slice(-12).forEach(loadBody);   // hidden until read
    updateJump();
    tick();
    if (ui.gif) { const q = panel.querySelector('.mdm-gifq'); q.value = ui.gifq || ''; q.focus(); if (ui.gifq) gifSearch(ui.gifq); }
  }

  // ---- typing -------------------------------------------------------------------
  function grow(box) { box.style.height = 'auto'; box.style.height = Math.min(150, box.scrollHeight + 2) + 'px'; }
  function preview() {
    const p = panel.querySelector('.mdm-prev'), box = panel.querySelector('.mdm-text'); if (!p || !box) return;
    const v = box.value;
    p.innerHTML = opts.preview && v.trim() && /[\[\(~*]|https?:/.test(v) ? bb2html(v) : '';
  }
  function insert(box, before, after, keepSel) {
    const s = box.selectionStart, e = box.selectionEnd, v = box.value, mid = v.slice(s, e);
    box.value = v.slice(0, s) + before + mid + (after || '') + v.slice(e);
    const pos = keepSel === false ? s + before.length + mid.length + (after || '').length : s + before.length;
    box.focus(); box.setSelectionRange(pos, keepSel === false ? pos : pos + mid.length);
    onType(box);
  }
  function ownLine(box, code) { const v = box.value.slice(0, box.selectionStart); insert(box, (v && !/\n$/.test(v) ? '\n' : '') + code + '\n', '', false); }
  function onType(box) { grow(box); preview(); if (ui.friend) { drafts[lower(ui.friend)] = box.value; store.set('drafts', drafts); } }
  function tool(t, box) {
    const selTxt = box.value.slice(box.selectionStart, box.selectionEnd).trim();
    if (t === 'url') return /^https?:\/\//.test(selTxt) ? insert(box, '[url=', ']link[/url]') : insert(box, '[url=]', '[/url]');
    if (t === 'yt' && selTxt && ytId(selTxt)) { const s = box.selectionStart; box.setRangeText('[yt]' + ytId(selTxt) + '[/yt]', s, box.selectionEnd, 'end'); return onType(box); }
    insert(box, '[' + t + ']', '[/' + t + ']');
  }
  function linkCode(u) {
    if (ytId(u) && /youtu/.test(u)) return '[yt]' + ytId(u) + '[/yt]';
    if (IMG_RE.test(u) || /media\d*\.tenor\.com|i\.imgur\.com|i\.ibb\.co/.test(u)) return '[img]' + u + '[/img]';
    return '';
  }
  function doSend() {
    const tb = panel.querySelector('.mdm-text'); if (!tb || !ui.friend) return;
    const text = tb.value.trim(); if (!text) return;
    tb.value = ''; drafts[lower(ui.friend)] = ''; store.set('drafts', drafts);
    ui.gif = ui.emoji = false; ui.err = '';
    const f = ui.friend;
    if (liveOn(f)) {                                  // live chat: at once (and into MAL by the 30 s save)
      render();
      liveSend(f, text).then(() => { if (ui.open && ui.friend && lower(ui.friend) === lower(f)) { renderChat(); toBottom(); } })
        .catch(e => { ui.err = 'Live chat: ' + (e.message || e) + '. Sent through MAL instead.'; queue(f, text); });
      return;
    }
    queue(f, text);
  }

  // ---- clicks and keys ------------------------------------------------------------
  fab.addEventListener('click', () => { ui.open = !ui.open; store.set('open', ui.open); render(); if (ui.open) sync(false); });
  function lightbox(src) {
    const lb = el('div'); lb.id = 'mdm-lb'; lb.innerHTML = '<img src="' + esc(src) + '"><b title="Close (Esc)">&#10005;</b>';
    lb.onclick = () => lb.remove(); document.body.appendChild(lb);
  }
  panel.addEventListener('click', e => {
    const t = e.target;
    const img = t.closest('.mdm-body img, .mdm-prev img');
    if (img && !t.closest('a')) { lightbox(img.src); return; }
    const gi = t.closest('.mdm-gifgrid img');
    if (gi) { ui.gif = false; const tb = panel.querySelector('.mdm-text'); ownLine(tb, '[img]' + gi.dataset.url + '[/img]'); renderChat(); return; }
    const tb0 = t.closest('[data-t]');
    if (tb0) return tool(tb0.dataset.t, panel.querySelector('.mdm-text'));
    const hideB = t.closest('[data-a="hide"]');
    if (hideB) {
      const r = hideB.closest('.mdm-row'), k = lower(r.dataset.f), f = friends().find(x => lower(x.name) === k);
      hidden[k] = f ? f.last.id : 0; store.set('hidden', hidden);
      const ha = store.get('hiddenAt', {}); ha[k] = Date.now(); store.set('hiddenAt', ha);
      store.set('extra', store.get('extra', []).filter(n => lower(n) !== k)); return render();
    }
    const pinB = t.closest('[data-a="pin"]');
    if (pinB) { const k = lower(pinB.closest('.mdm-row').dataset.f); if (pins[k]) delete pins[k]; else pins[k] = Date.now(); store.set('pins', pins); return render(); }
    const row = t.closest('.mdm-row');
    if (row) { ui.friend = row.dataset.f; ui.view = 'chat'; ui.shown = SHOW_LAST; ui.err = ''; ui.cmenu = false; ui.find = null; store.set('at', ui.friend); return render(); }
    const a = t.closest('[data-a]'); if (!a) return;
    const act = a.dataset.a, tbox = panel.querySelector('.mdm-text');
    if (act === 'close') { ui.open = false; store.set('open', false); }
    else if (act === 'back') { ui.view = 'list'; ui.friend = null; ui.gif = ui.emoji = false; ui.err = ''; ui.find = null; store.set('at', ''); }
    else if (act === 'refresh') { sync(true, true); return; }
    else if (act === 'menu') { ui.menu = !ui.menu; if (ui.menu) { checkDropbox(); soundNote = null; } }
    else if (act === 'cmenu') ui.cmenu = !ui.cmenu;
    else if (act === 'note') { ui.note = ''; ui.liveAsk = ''; }
    else if (act === 'big') { if (box) { box = null; store.set('box', null); } else panel.classList.toggle('mdm-big'); place(); fitPicker(); return; }
    else if (act === 'corner') { e.preventDefault(); box = null; store.set('box', null); panel.classList.remove('mdm-big'); place(); }
    else if (act === 'nya') { nya(true); return; }
    else if (act === 'addsnd') { chooseFile('audio/*', addOwnSound); return; }
    else if (act === 'rmsnd') { removeOwnSound(pickNow().slice(2)); return; }
    else if (act === 'bgpick') { chooseFile('image/*', setOwnBg); return; }
    else if (act === 'bgrm') { bgDb('readwrite', st => st.delete('pic')).catch(() => {}); if (bgUrl) URL.revokeObjectURL(bgUrl); bgUrl = ''; bgNote = ''; opts.bg = 'default'; opts.bgEdge = ''; store.set('opts', opts); }
    else if (act === 'upd') { ui.updMsg = 'Checking…'; render(); checkUpdate(true).then(ok => { ui.updMsg = !ok ? 'GitHub could not be reached. Try again later.' : hasNewVer() ? '' : 'You have the newest.'; render(); }); return; }
    else if (act === 'live') {
      const f = ui.friend;
      if (!liveKeyRaw(f) && ui.liveAsk !== lower(f)) {
        ui.liveAsk = lower(f);
        ui.note = 'Live chat: your messages reach ' + f + ' at once and are still saved into MAL every 30 s. ' + f + ' needs MAL DMs 1.3.0 too. Turning it on sends ' + f + ' one private MAL message with the chat\'s key. Click ⚡ again to turn it on.';
      } else { ui.liveAsk = ''; ui.note = ''; liveToggle(f); return; }
    }
    else if (act === 'find') { ui.find = ui.find ? null : { q: '', i: 0, jump: false, focus: true }; }
    else if (act === 'fold' || act === 'fnew') { findStep(act === 'fold'); return; }
    else if (act === 'fclose') { ui.find = null; }
    else if (act === 'jump') { toBottom(); updateJump(); [150, 600].forEach(ms => setTimeout(() => { toBottom(); updateJump(); }, ms)); return; }   // late pictures
    else if (act === 'older') { const b = panel.querySelector('.mdm-msgs'), h0 = b.scrollHeight; ui.shown += OLDER_STEP; renderChat(); const nb = panel.querySelector('.mdm-msgs'); nb.scrollTop = nb.scrollHeight - h0; return; }
    else if (act === 'deeper') { if (ui.busy) return; ui.busy = true; render(); deeper(3).catch(x => { ui.err = x.message; }).then(() => { ui.busy = false; ui.shown += OLDER_STEP; render(); }); return; }
    else if (act === 'new') { const n = (panel.querySelector('.mdm-newname').value || '').trim().replace(/^@/, ''); if (!/^[\w-]{2,16}$/.test(n)) { ui.err = 'That does not look like a MAL name.'; return render(); } const ex = store.get('extra', []); if (!ex.some(x => lower(x) === lower(n))) { ex.push(n); store.set('extra', ex); } delete hidden[lower(n)]; store.set('hidden', hidden); ui.friend = (friends().find(x => lower(x.name) === lower(n)) || { name: n }).name; ui.view = 'chat'; ui.shown = SHOW_LAST; ui.err = ''; store.set('at', ui.friend); }
    else if (act === 'send') return doSend();
    else if (act === 'gif') { ui.gif = !ui.gif; ui.emoji = false; }
    else if (act === 'emoji') { ui.emoji = !ui.emoji; ui.gif = false; }
    else if (act === 'eye') { opts.preview = !opts.preview; store.set('opts', opts); }
    else if (act === 'unqueue') { const k = lower(ui.friend); if (ui.sending) return; const txt = pending[k]; delete pending[k]; store.set('pending', pending); render(); const b2 = panel.querySelector('.mdm-text'); if (b2 && txt) { b2.value = b2.value ? txt + '\n\n' + b2.value : txt; onType(b2); } return; }
    else if (act === 'quote' || act === 'copy') {
      const mEl = a.closest('.mdm-msg'), id = mEl.dataset.id;
      let who;
      if (id[0] === 'L') { const l = liveAll(ui.friend).find(x => 'L' + x.id === id); if (!l) return; who = l.u; }
      else { const m = db.msgs[id]; if (!m) return; who = m.mine ? (me || 'me') : m.who; }
      const txt = (window.getSelection().toString().trim() || mEl.querySelector('.mdm-body').innerText.trim()).slice(0, 600);
      if (act === 'copy') { navigator.clipboard && navigator.clipboard.writeText(txt); return; }
      ownLine(tbox, '[quote=' + who + ']' + txt + '[/quote]'); return;
    }
    render();
  });
  panel.addEventListener('change', e => {
    const t = e.target, o = t.dataset && t.dataset.o;
    if (o) { opts[o] = t.checked; store.set('opts', opts); if (o === 'bgFill') applyBg(); }
    if (t.classList.contains('mdm-subjin') && ui.friend) { subjects[lower(ui.friend)] = t.value.trim(); store.set('subjects', subjects); }
    if (t.classList.contains('mdm-sndsel')) { opts.soundPick = t.value; store.set('opts', opts); soundNote = null; nya(true); render(); }
    if (t.classList.contains('mdm-sizesel')) { opts.size = +t.value || 0; store.set('opts', opts); applyBg(); }
    if (t.classList.contains('mdm-bgsel')) {
      opts.bg = t.value; store.set('opts', opts); bgNote = '';
      if (opts.bg === 'own') loadBg().then(() => { if (!bgUrl) chooseFile('image/*', setOwnBg); render(); }); else { applyBg(); render(); }
    }
  });
  panel.addEventListener('input', e => {
    const t = e.target;
    if (t.classList.contains('mdm-text')) onType(t);
    if (t.classList.contains('mdm-gifq')) { ui.gifq = t.value; gifSearch(t.value); }
    if (t.classList.contains('mdm-vol')) { opts.volume = +t.value / 100; store.set('opts', opts); }
    if (t.classList.contains('mdm-bgdim')) { opts.bgDim = +t.value / 100; store.set('opts', opts); applyBg(); }
    if (t.classList.contains('mdm-findq') && ui.find) {
      const was = !!(ui.find.q || '').trim();
      ui.find.q = t.value; ui.find.i = 0; ui.find.jump = true;
      if (was !== !!t.value.trim()) renderChat(); else findMark();   // a search shows the whole chat
    }
  });
  panel.addEventListener('keydown', e => {
    const t = e.target;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && lower(e.key) === 'f' && ui.view === 'chat' && ui.friend) {
      e.preventDefault(); e.stopPropagation();
      if (!ui.find) ui.find = { q: '', i: 0, jump: false };
      ui.find.focus = true; renderChat(); return;
    }
    if (t.classList.contains('mdm-findq')) {
      if (e.key === 'Enter') { e.preventDefault(); findStep(!e.shiftKey); }
      else if (e.key === 'Escape') { ui.find = null; renderChat(); }
      e.stopPropagation(); return;
    }
    if (t.classList.contains('mdm-newname') && e.key === 'Enter') { panel.querySelector('[data-a="new"]').click(); return; }
    if (e.key === 'Escape') { if (ui.gif || ui.emoji) { ui.gif = ui.emoji = false; render(); } else if (ui.find) { ui.find = null; render(); } e.stopPropagation(); return; }
    if (!t.classList.contains('mdm-text')) return;
    if (e.key === 'Enter' && (e.ctrlKey || (opts.enterSends && !e.shiftKey))) { e.preventDefault(); doSend(); }
    else if ((e.ctrlKey || e.metaKey) && !e.altKey && /^[bi]$/i.test(e.key)) { e.preventDefault(); tool(e.key.toLowerCase(), t); }
    e.stopPropagation();                              // MAL's own page shortcuts stay quiet while you type
  });
  panel.addEventListener('paste', e => {
    const t = e.target; if (!t.classList.contains('mdm-text') || !opts.pasteLinks) return;
    const txt = (e.clipboardData.getData('text') || '').trim();
    if (!/^https?:\/\/\S+$/.test(txt)) return;
    const code = linkCode(txt); if (!code) return;
    e.preventDefault(); ownLine(t, code);
  });
  panel.addEventListener('scroll', e => { if (e.target.classList && e.target.classList.contains('mdm-msgs')) updateJump(); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { const lb = document.getElementById('mdm-lb'); if (lb) { lb.remove(); e.stopPropagation(); } } }, true);
  window.addEventListener('resize', () => fitPicker());

  // ---- move (drag the top bar) and resize (drag any edge or corner) ------------------
  let box = store.get('box', null);                  // { l, t, w, h } once moved or resized
  const EDGE = 7, MINW = 300, MINH = 320;
  const wide = () => window.innerWidth > 520;
  function place() {
    const st = panel.style;
    if (!box || !wide()) { st.left = st.top = st.width = st.height = st.right = st.bottom = ''; return; }
    box.w = Math.max(MINW, Math.min(box.w, window.innerWidth)); box.h = Math.max(MINH, Math.min(box.h, window.innerHeight));
    box.l = Math.max(0, Math.min(box.l, window.innerWidth - box.w)); box.t = Math.max(0, Math.min(box.t, window.innerHeight - box.h));
    st.left = box.l + 'px'; st.top = box.t + 'px'; st.width = box.w + 'px'; st.height = box.h + 'px'; st.right = 'auto'; st.bottom = 'auto';
  }
  function edgeAt(e) {
    const r = panel.getBoundingClientRect();
    const dl = e.clientX - r.left, dr = r.right - e.clientX, dt = e.clientY - r.top, db2 = r.bottom - e.clientY, C = 18;   // corners are easier to catch
    const nx = dl < EDGE || dr < EDGE, ny = dt < EDGE || db2 < EDGE;
    return { l: dl < EDGE || (ny && dl < C), r: dr < EDGE || (ny && dr < C), t: dt < EDGE || (nx && dt < C), b: db2 < EDGE || (nx && db2 < C) };
  }
  const CUR = ['mdm-ew', 'mdm-ns', 'mdm-nwse', 'mdm-nesw'];
  function cursorFor(g) {
    const c = (g.l && g.t) || (g.r && g.b) ? 'mdm-nwse' : (g.r && g.t) || (g.l && g.b) ? 'mdm-nesw' : g.l || g.r ? 'mdm-ew' : g.t || g.b ? 'mdm-ns' : '';
    CUR.forEach(x => panel.classList.toggle(x, x === c));
  }
  let grab = null;
  panel.addEventListener('pointermove', e => { if (!grab && wide()) cursorFor(edgeAt(e)); });
  panel.addEventListener('pointerleave', () => { if (!grab) cursorFor({}); });
  panel.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !wide()) return;
    const g = edgeAt(e), onEdge = g.l || g.r || g.t || g.b;
    const onBar = !onEdge && e.target.closest('.mdm-head') && !e.target.closest('button, a, input');
    if (!onEdge && !onBar) return;
    const r = panel.getBoundingClientRect();
    grab = { g, move: onBar, x: e.clientX, y: e.clientY, l: r.left, t: r.top, w: r.width, h: r.height, moved: false };
    e.preventDefault(); if (onEdge) e.stopPropagation();
  }, true);
  window.addEventListener('pointermove', e => {
    if (!grab) return;
    const dx = e.clientX - grab.x, dy = e.clientY - grab.y;
    if (!grab.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
    grab.moved = true; panel.classList.add('mdm-drag'); panel.classList.remove('mdm-big');
    let { l, t, w, h } = grab; const g = grab.g;
    if (grab.move) { l += dx; t += dy; }
    else {
      if (g.r) w = Math.max(MINW, w + dx);
      if (g.b) h = Math.max(MINH, h + dy);
      if (g.l) { const nw = Math.max(MINW, w - dx); l += w - nw; w = nw; }
      if (g.t) { const nh = Math.max(MINH, h - dy); t += h - nh; h = nh; }
    }
    box = { l, t, w, h }; place();
  });
  window.addEventListener('pointerup', () => {
    if (!grab) return;
    if (grab.moved) store.set('box', box);
    grab = null; panel.classList.remove('mdm-drag'); cursorFor({});
  });
  window.addEventListener('resize', place);
  place();

  // ---- start --------------------------------------------------------------------
  ui.open = !!store.get('open', false);
  const at = store.get('at', ''); if (at) { ui.friend = at; ui.view = 'chat'; }
  const head = document.querySelector('.header-message-button');
  render();
  restoreBackup().then(got => {
    if (got) {                                       // the list came back from the backup copy
      opts = Object.assign(opts, store.get('opts', {})); hidden = store.get('hidden', {}); pins = store.get('pins', {});
      subjects = store.get('subjects', {}); avatars = store.get('avatars', {});
    }
    backupReady = true; backupSoon();
    loadBg(); render();
    if (!me && !head) return;                         // not logged in: the button stays, nothing is asked
    sync(!db.first);
    checkUpdate(false);
    const due = () => Date.now() - store.get('pollAt', 0) >= (ui.open ? POLL_OPEN : POLL_BG) - 3000;
    const beat = () => { liveWatch(); checkUpdate(false); if (navigator.onLine !== false && due()) sync(false); };
    setInterval(beat, 5000);
    try {
      const w = new Worker(URL.createObjectURL(new Blob(['setInterval(function () { postMessage(0); }, 5000);'], { type: 'text/javascript' })));
      w.onmessage = beat; w.onerror = e => { try { e.preventDefault(); } catch (x) {} };
    } catch (e) {}
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { reload(); render(); beat(); } });
    window.addEventListener('online', beat);
    window.addEventListener('focus', beat);
  });
})();
