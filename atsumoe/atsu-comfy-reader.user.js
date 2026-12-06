// ==UserScript==
// @name         Atsu Comfy Reader
// @namespace    https://github.com/YoruCAnime/Anime-site-scripts
// @version      2.5.0
// @description  Smooth arrow-key scrolling in atsu.moe's vertical (scroll) mode: tap Up / Down for a small smooth step, hold to glide at an even speed (stops the moment you let go), Shift = faster. Every other key is left as it is. Right-click on a page picture saves that page at once, named "Manga ch44 p07.jpg" (JPEG, quality 90) (Shift+right-click gives the browser's normal menu); in manhwa a picture cut over two or more files is saved as one image. Also a stop-gap for atsu's bug where clicking a manga lands back on the home page.
// @author       YoruCAnime
// @homepageURL  https://github.com/YoruCAnime/Anime-site-scripts
// @match        https://atsu.moe/*
// @grant        none
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/YoruCAnime/Anime-site-scripts/main/atsumoe/atsu-comfy-reader.user.js
// @downloadURL  https://raw.githubusercontent.com/YoruCAnime/Anime-site-scripts/main/atsumoe/atsu-comfy-reader.user.js
// ==/UserScript==

(function () {
  'use strict';

  // ---------- feel (change these numbers to taste) ----------
  const TAP = 0.20;         // one tap moves this much of the screen
  const GLIDE = 0.70;       // holding moves this many screens per second
  const FAST = 2.5;         // Shift makes taps and gliding this much faster
  const HOLD_DELAY = 170;   // ms a key must be held before gliding starts (a tap is shorter)
  const TAP_TAU = 0.075;    // s, how quickly a tap settles
  const RAMP_UP = 0.14;     // s, glide speeding up
  const RAMP_DOWN = 0.055;  // s, glide stopping after the key is let go

  // ---------- saving pages (right-click a page picture) ----------
  const SAVE_AS_JPG = true; // false = save in atsu's own format (avif / webp, smaller files)
  const JPG_QUALITY = 0.90; // 0.80-0.95; 0.90 looked the same as the original even zoomed in (about 2x the avif size)
  const JOIN_SPLIT = true;  // long strips (manhwa / manhua): a picture cut over two or more files is saved as one image

  const root = () => document.scrollingElement || document.documentElement;
  // vertical reader only: the pictures sit in .wrapper and the page itself scrolls
  const stripMode = () => location.pathname.startsWith('/read/') && !!document.querySelector('.wrapper img')
    && root().scrollHeight > innerHeight + 20;
  const maxTop = () => root().scrollHeight - innerHeight;

  // never take the arrows from text boxes, sliders, open dropdown lists or MAL-Sync's own boxes
  function leaveAlone(t) {
    if (!t || !t.closest) return false;
    if (t.isContentEditable || t.tagName === 'TEXTAREA') return true;
    if (t.tagName === 'INPUT') return !/^(button|submit|reset|checkbox|radio)$/i.test(t.type);
    return !!t.closest('[role="textbox"],[role="listbox"],[role="menu"],[role="option"],[role="menuitem"],#malp,#MalData,[id^="flash"],.mal-sync');
  }

  // ---------- motion ----------
  let pos = null;       // our own (fractional) scroll position
  let lastSet = -1;     // what the page reported after our last write
  let pending = 0;      // distance still to travel from taps
  let vel = 0;          // gliding speed now, px/s
  let hold = null;      // {dir, key, fast, t0} while Up / Down is held
  let raf = 0, lastT = 0;

  function run() {
    if (!raf) { lastT = performance.now(); raf = requestAnimationFrame(frame); }
  }

  function frame(t) {
    const dt = Math.min(0.05, Math.max(0, (t - lastT) / 1000));
    lastT = t;
    const el = root();
    const cur = el.scrollTop;
    // the mouse wheel, scrollbar or the site moved the page: carry on from there
    if (pos === null || Math.abs(cur - lastSet) > 2) pos = cur;

    const step = pending * (1 - Math.exp(-dt / TAP_TAU));
    pending -= step;

    let want = 0;
    if (hold && t - hold.t0 >= HOLD_DELAY) want = hold.dir * GLIDE * innerHeight * (hold.fast ? FAST : 1);
    vel += (want - vel) * (1 - Math.exp(-dt / (want ? RAMP_UP : RAMP_DOWN)));
    if (!want && Math.abs(vel) < 30) vel = 0;

    pos += step + vel * dt;
    const max = maxTop();
    if (pos <= 0) { pos = 0; if (pending < 0) pending = 0; if (vel < 0) vel = 0; }
    if (pos >= max) { pos = max; if (pending > 0) pending = 0; if (vel > 0) vel = 0; }
    window.scrollTo({ top: pos, behavior: 'instant' });
    lastSet = el.scrollTop;

    if (!hold && vel === 0 && Math.abs(pending) < 0.5) {
      pending = 0; raf = 0; pos = null;
      return;
    }
    raf = requestAnimationFrame(frame);
  }

  // ---------- keys: only Up / Down (and Shift while holding) ----------
  function onKeyDown(e) {
    if (e.key === 'Shift') { if (hold) hold.fast = true; return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (leaveAlone(e.target) || !stripMode()) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.repeat) return;                                    // holding is handled by the glide
    const dir = e.key === 'ArrowDown' ? 1 : -1;
    hold = { dir, key: e.key, fast: e.shiftKey, t0: performance.now() };
    if (Math.sign(pending) !== dir) pending = 0;            // turning round: drop the old tap
    pending += dir * innerHeight * TAP * (e.shiftKey ? FAST : 1);
    run();
  }

  function onKeyUp(e) {
    if (e.key === 'Shift') { if (hold) hold.fast = false; return; }
    if (hold && e.key === hold.key) {
      e.preventDefault(); e.stopImmediatePropagation();
      hold = null;                                           // stops gliding at once (a short ease out)
      run();
    }
  }

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', () => { hold = null; });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { hold = null; pending = 0; vel = 0; } });

  // ---------- stop-gap: manga / chapter links that land back on the home page ----------
  // (atsu bug, Nov 2026). atsu gets the click first; if the page hasn't reached the link a moment later, open it
  // properly. Once atsu works again this never kicks in.
  document.addEventListener('click', (e) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || (a.target && a.target !== '_self')) return;
    const inner = e.target.closest('button, [role="button"], select, input, label');
    if (inner && a.contains(inner)) return;                  // a button on a card (bookmark etc.), not the card itself
    const u = new URL(a.href, location.href);
    if (u.origin !== location.origin || !/^\/(manga|read)\//.test(u.pathname)) return;
    const from = location.pathname;
    setTimeout(() => {
      const now = location.pathname;
      if (now !== u.pathname && (now === from || now === '/')) location.assign(u.href);
    }, 700);
  }, true);

  // ---------- right-click on a page picture saves that page ----------
  // The browser's own "Save image as" was a lottery on atsu: IDM's browser add-on holds every download while IDM
  // decides what to do with it (and puts "Download with IDM" right next to Save image as in the menu), and about a
  // quarter of the tries ended cancelled with nothing saved. So a right-click on a page picture now saves that page
  // at once: the picture the reader already has is handed to the browser as a ready file (a blob: download, which
  // IDM's and JDownloader's add-ons leave alone), named "<manga> ch<chapter> p<page>.<type>".
  // Shift+right-click (or any other key held) still opens the browser's normal menu; touch long-presses are left alone.
  const PAGE_PIC = /\/static\/pages\//;
  const picSrc = (im) => im.currentSrc || im.src || '';
  const isPagePic = (t) => !!t && t.tagName === 'IMG' && location.pathname.startsWith('/read/') && PAGE_PIC.test(picSrc(t));
  const urlPath = (u) => { try { return new URL(u, location.href).pathname; } catch (err) { return ''; } };
  let lastPointer = 'mouse';
  window.addEventListener('pointerdown', (e) => { lastPointer = e.pointerType || 'mouse'; }, true);

  // the open chapter's page list from atsu's own API (the same call the reader makes), so page numbers are right in
  // every reading mode, even when atsu only has some pages in the page
  let chap = null;
  async function chapterInfo() {
    const m = location.pathname.match(/^\/read\/([^/]+)\/([^/?#]+)/);
    if (!m) return null;
    const key = m[1] + '/' + m[2];
    if (chap && chap.key === key) return chap;
    try {
      const r = await fetch(`/api/read/chapter?mangaId=${encodeURIComponent(m[1])}&chapterId=${encodeURIComponent(m[2])}`, { credentials: 'same-origin' });
      const c = r.ok ? (await r.json()).readChapter : null;
      if (c && Array.isArray(c.pages) && c.pages.length) {
        chap = { key, mangaId: m[1], number: c.number, paths: c.pages.map((p) => urlPath(p.image || '')),
          shape: c.pages.map((p) => (p.width > 0 ? p.height / p.width : 0)), type: null };
      }
    } catch (err) { /* fall back to the pictures in the page */ }
    return chap && chap.key === key ? chap : null;
  }

  const cleanName = (x) => String(x || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  async function pageName(im, type, last) {
    const c = await chapterInfo();
    const path = urlPath(picSrc(im));
    let n = 0, total = 0;
    if (c) { n = c.paths.indexOf(path) + 1; total = c.paths.length; }
    if (!n) {                                                // not in the list: count the page pictures on screen
      const seen = [...new Set([...document.querySelectorAll('img')].filter(isPagePic).map((i) => urlPath(picSrc(i))))];
      n = seen.indexOf(path) + 1; total = seen.length;
    }
    // the tab reads "<manga> - Chapter 44" (or "... - Chapter 1: Its Name")
    const t = document.title.match(/^(.*\S)\s+-\s+(?:Chapter|Ch\.?|Episode|Vol\.?)\s*([\d.]+)?/i);
    const title = cleanName(t ? t[1] : document.title.replace(/\s+[-|·]\s+[^-|·]*$/, '')).slice(0, 120) || 'atsu';
    const num = c && c.number != null && c.number !== '' ? c.number : (t && t[2]) || null;
    const ext = ({ 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' })[type] || (type || '').slice(6).replace(/[^a-z0-9]/gi, '')
      || (path.match(/\.([a-z0-9]{2,5})$/i) || [, 'webp'])[1];
    const pad = (k) => String(k).padStart(Math.max(2, String(total).length), '0');
    const first = last && last.first ? last.first : n, end = last && last.last ? last.last : n;   // joined pages: "p05-06"
    const page = first ? ` p${pad(first)}${end > first ? '-' + pad(end) : ''}` : '';
    return { name: `${title}${num != null ? ' ch' + num : ''}${page}.${ext}`, n: first, end };
  }

  // ---------- one picture cut over several files (long strips) ----------
  // Manhwa / manhua chapters are one long strip cut into files at fixed heights, so a picture can be split over two or
  // more files. On a right-click the picture under the mouse is followed up and down from the click until a real gap:
  // 8+ plain rows that are white-ish or black-ish (a clear sky inside a picture is not a gap), or a hard straight
  // panel edge across the whole width. It crosses into the next / previous file only where the picture runs straight
  // on (art at both sides of the cut, and the change across the cut about the same as from row to row inside). A
  // picture that runs over two or more files is cut out exactly (gap to gap) and saved as one image; a picture
  // inside one file saves that file as before. Only in long strips (atsu type Manhwa / Manhua / Webtoon, or tall page
  // slices): ordinary manga pages are never joined. Measured on real chapters: _dev_tools\sweep_joins.py, test_join.py.
  const PLAIN = 0.97, BAND = 8, MAX_H = 30000, CHUNK = 256;
  async function longStrip(c) {
    if (c.type == null) {
      try { c.type = ((await (await fetch('/api/manga/page?id=' + encodeURIComponent(c.mangaId), { credentials: 'same-origin' })).json()).mangaPage || {}).type || ''; }
      catch (err) { c.type = ''; }
    }
    const s = c.shape.filter((x) => x > 0).sort((a, b) => a - b);
    return /manhwa|manhua|webtoon/i.test(c.type) || (s.length > 0 && s[s.length >> 1] >= 1.6);
  }
  // a row's middle colour and the share of its pixels close to it (share 1 = a plain row)
  function rowPlain(d, W, y) {
    const o = y * W * 4, mid = [0, 1, 2].map((k) => { const a = []; for (let x = 0; x < W; x += 3) a.push(d[o + x * 4 + k]); a.sort((p, q) => p - q); return a[a.length >> 1]; });
    let ok = 0;
    for (let x = 0; x < W; x++) { const i = o + x * 4; if (Math.abs(d[i] - mid[0]) <= 14 && Math.abs(d[i + 1] - mid[1]) <= 14 && Math.abs(d[i + 2] - mid[2]) <= 14) ok++; }
    return { share: ok / W, mid };
  }
  const plainShare = (d, W, y) => rowPlain(d, W, y).share;
  // a gap row: plain AND white-ish or black-ish
  function gapRow(d, W, y) {
    const r = rowPlain(d, W, y);
    return r.share >= PLAIN && (r.mid.every((v) => v >= 200) || r.mid.every((v) => v <= 55));
  }
  // a hard straight edge between two rows: almost every column jumps in brightness
  function hardEdge(d1, y1, d2, y2, W) {
    let n = 0; const o1 = y1 * W * 4, o2 = y2 * W * 4;
    for (let x = 0; x < W; x++) {
      const i = x * 4, l1 = d1[o1 + i] * 0.3 + d1[o1 + i + 1] * 0.59 + d1[o1 + i + 2] * 0.11, l2 = d2[o2 + i] * 0.3 + d2[o2 + i + 1] * 0.59 + d2[o2 + i + 2] * 0.11;
      if (Math.abs(l1 - l2) > 40) n++;
    }
    return n >= 0.9 * W;
  }
  function rowChange(a, ya, b, yb, W) {
    let s = 0; const oa = ya * W * 4, ob = yb * W * 4;
    for (let i = 0; i < W * 4; i += 4) s += Math.abs(a[oa + i] - b[ob + i]) + Math.abs(a[oa + i + 1] - b[ob + i + 1]) + Math.abs(a[oa + i + 2] - b[ob + i + 2]);
    return s / (W * 3);
  }
  async function openPage(c, k, base, blob) {
    if (k < 0 || k >= c.paths.length) return null;
    if (!blob) {
      const r = await fetch(new URL(c.paths[k], base).href, { cache: 'force-cache', credentials: 'omit' });
      if (!r.ok) return null;
      blob = await r.blob();
    }
    const bmp = await createImageBitmap(blob);
    const W = bmp.width, H = bmp.height, cv = new OffscreenCanvas(W, H), g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    const chunks = new Map();
    return { k, bmp, W, H, rows: (y, n) => g.getImageData(0, y, W, n).data,
      row(y) {                                                  // {d, r}: the row's data block and its row inside it
        const b = Math.floor(y / CHUNK);
        if (!chunks.has(b)) chunks.set(b, g.getImageData(0, b * CHUNK, W, Math.min(CHUNK, H - b * CHUNK)).data);
        return { d: chunks.get(b), r: y - b * CHUNK };
      } };
  }
  // does the picture run on from page A's bottom into page B's top?
  function runsOn(A, B) {
    if (A.W !== B.W) return false;
    const n = 12, W = A.W, a = A.rows(A.H - n, n), b = B.rows(0, n);
    let plainA = true, plainB = true;
    for (let y = 0; y < BAND; y++) { if (plainShare(a, W, n - 1 - y) < PLAIN) plainA = false; if (plainShare(b, W, y) < PLAIN) plainB = false; }
    if (plainA || plainB) return false;                       // a plain band at the cut: the picture ended there
    const inside = [];
    for (let y = 0; y + 1 < n; y++) { inside.push(rowChange(a, y, a, y + 1, W)); inside.push(rowChange(b, y, b, y + 1, W)); }
    inside.sort((p, q) => p - q);
    const across = rowChange(a, n - 1, b, 0, W);
    return across <= 40 && across <= 4 * inside[inside.length >> 1] + 2;
  }
  // follow the picture from row y0 of the clicked page up (dir -1) or down (dir +1) to where it ends:
  // returns {k, y}: the file and the row the picture ends at (up: its first row; down: the row after its last)
  async function follow(c, base, me, y0, dir, pages) {
    let P = me, y = y0, run = 0, gapAt = -1, prevY = -1, prev = null, height = 0;
    const endAt = (row) => ({ k: P.k, y: dir < 0 ? row : row + 1 });   // row = the picture's last row this way
    while (height < MAX_H) {
      const cur = P.row(y);
      if (gapRow(cur.d, P.W, cur.r)) {
        if (run++ === 0) gapAt = y;
        if (run >= BAND) return endAt(gapAt - dir);             // a gap: the picture ended just before it
      } else run = 0;
      if (prev && hardEdge(prev.d, prev.r, cur.d, cur.r, P.W)) return endAt(prevY);   // a straight panel edge
      prev = cur; prevY = y; height++;
      y += dir;
      if (y < 0 || y >= P.H) {                                  // the edge of this file: does the picture run on?
        if (run > 0) return endAt(gapAt - dir);                 // ends in a gap right at the cut
        const k = P.k + dir;
        let nb = pages.get(k);
        if (nb === undefined) { nb = await openPage(c, k, base); pages.set(k, nb); }
        if (!nb || !(dir > 0 ? runsOn(P, nb) : runsOn(nb, P))) return endAt(prevY);
        P = nb; y = dir > 0 ? 0 : nb.H - 1; prev = null;
      }
    }
    return endAt(prevY);
  }
  async function joinSplit(im, blob, clickY) {
    const c = await chapterInfo();
    if (!c || !(await longStrip(c))) return null;
    const i = c.paths.indexOf(urlPath(picSrc(im)));
    if (i < 0) return null;
    const base = picSrc(im), pages = new Map();
    const me = await openPage(c, i, base, blob); pages.set(i, me);
    try {
      const y0 = Math.max(0, Math.min(me.H - 1, Math.round(clickY == null ? me.H / 2 : clickY)));
      const top = await follow(c, base, me, y0, -1, pages), bot = await follow(c, base, me, y0, 1, pages);
      if (top.k === i && bot.k === i) return null;            // the picture stays inside this file: save it as before
      const parts = [];
      let total = 0;
      for (let k = top.k; k <= bot.k; k++) {
        const P = pages.get(k);
        if (!P || P.W !== me.W) return null;
        const y1 = k === top.k ? top.y : 0, y2 = k === bot.k ? bot.y : P.H;
        if (y2 > y1) { parts.push({ P, y1, y2 }); total += y2 - y1; }
      }
      if (!total || total > MAX_H) return null;
      const cv = new OffscreenCanvas(me.W, total), g = cv.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, me.W, total);
      let y = 0;
      for (const p of parts) { g.drawImage(p.P.bmp, 0, p.y1, me.W, p.y2 - p.y1, 0, y, me.W, p.y2 - p.y1); y += p.y2 - p.y1; }
      const type = SAVE_AS_JPG ? 'image/jpeg' : 'image/png';
      const out = await cv.convertToBlob(SAVE_AS_JPG ? { type, quality: JPG_QUALITY } : { type });
      return out && out.size ? { blob: out, first: parts[0].P.k + 1, last: parts[parts.length - 1].P.k + 1 } : null;
    } finally { for (const P of pages.values()) if (P && P.bmp) P.bmp.close(); }
  }

  // avif / webp / png -> JPEG with the browser's own encoder (white behind see-through parts, as on screen)
  async function toJpeg(blob) {
    let bmp = null;
    try {
      bmp = await createImageBitmap(blob);
      const c = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(bmp.width, bmp.height)
        : Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, bmp.width, bmp.height); g.drawImage(bmp, 0, 0);
      const out = c.convertToBlob ? await c.convertToBlob({ type: 'image/jpeg', quality: JPG_QUALITY })
        : await new Promise((ok) => c.toBlob(ok, 'image/jpeg', JPG_QUALITY));
      return out && out.type === 'image/jpeg' && out.size ? out : null;
    } catch (err) { return null; } finally { if (bmp) bmp.close(); }
  }

  // every right-click saves again, also the same page (the browser names copies "... p07 (1).webp", "(2)" ...)
  let busy = null;
  async function savePic(im, clickY) {
    const src = picSrc(im);
    if (busy === src) return;                                 // only while this very save is still being made
    busy = src;
    try {
      const r = await fetch(src, { cache: 'force-cache', credentials: 'omit' });   // already in the browser's cache
      if (!r.ok) throw new Error('the picture server said ' + r.status);
      let blob = await r.blob();
      if (!/^image\//.test(blob.type)) throw new Error('not a picture');
      let joined = null;
      if (JOIN_SPLIT && typeof OffscreenCanvas === 'function') { try { joined = await joinSplit(im, blob, clickY); } catch (err) { joined = null; } }
      if (joined) blob = joined.blob;                           // one picture over several files, already JPEG
      else if (SAVE_AS_JPG && blob.type !== 'image/jpeg') blob = (await toJpeg(blob)) || blob;   // too big to convert: keep it as it is
      const { name, n, end } = await pageName(im, blob.type, joined);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name; a.style.display = 'none';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      note(end > n ? `Saved pages ${n}-${end} as one picture: ${name}` : `Saved ${n ? 'page ' + n : 'the page'}: ${name}`);
    } catch (err) {
      note(`Could not save this page (${err && err.message ? err.message : 'no answer'}). Shift+right-click gives the browser's menu.`);
    } finally { busy = null; }
  }

  // which row of the picture file was clicked (the picture may be letterboxed inside its box: object-fit contain)
  function clickRow(im, clientY) {
    const r = im.getBoundingClientRect(), nw = im.naturalWidth, nh = im.naturalHeight;
    if (!nw || !nh || !r.height) return null;
    const k = Math.min(r.width / nw, r.height / nh), top = r.top + (r.height - nh * k) / 2;
    return (clientY - top) / k;
  }

  window.addEventListener('contextmenu', (e) => {
    if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;   // the browser's own menu, as before
    if (lastPointer !== 'mouse' || !isPagePic(e.target)) return;
    e.preventDefault();
    savePic(e.target, clickRow(e.target, e.clientY));
  }, true);

  // small note at the top (in the page, never a pop-up)
  let noteEl = null, noteTimer = 0;
  function note(text) {
    if (!noteEl) {
      noteEl = document.createElement('div'); noteEl.id = 'acr-note';
      noteEl.style.cssText = 'position:fixed;left:50%;top:16px;transform:translate(-50%,-8px);z-index:2147483000;max-width:min(90vw,720px);'
        + 'padding:8px 14px;border-radius:12px;background:rgba(24,24,28,.92);color:#eee;font:13px/1.35 system-ui,sans-serif;'
        + 'box-shadow:0 4px 18px rgba(0,0,0,.35);opacity:0;pointer-events:none;transition:opacity .2s,transform .2s;'
        + 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      document.body.appendChild(noteEl);
    }
    noteEl.textContent = text;
    noteEl.style.opacity = '1'; noteEl.style.transform = 'translate(-50%,0)';
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { noteEl.style.opacity = '0'; noteEl.style.transform = 'translate(-50%,-8px)'; }, 3500);
  }
})();
