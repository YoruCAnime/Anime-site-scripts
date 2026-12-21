// ==UserScript==
// @name         Anikoto Room Sync
// @namespace    https://github.com/YoruCAnime/Anime-site-scripts
// @version      1.2.0
// @description  Keeps everyone in an anikoto Watch2Gether room at the same spot: whoever pauses, plays or skips, everyone's video does the same. Also a big GIF picker for the room chat. The host and every friend install it
// @author       YoruC
// @match        *://anikototv.to/*
// @match        *://*.anikototv.to/*
// @match        *://anikototv.bz/*
// @match        *://*.anikototv.bz/*
// @match        *://megaplay.buzz/*
// @match        *://*.megaplay.buzz/*
// @include      *://anikototv.tld/*
// @include      *://*.anikototv.tld/*
// @include      *://megaplay.tld/*
// @include      *://*.megaplay.tld/*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-start
// @updateURL    https://raw.githubusercontent.com/YoruCAnime/Anime-site-scripts/main/room-sync/anikoto-room-sync.user.js
// @downloadURL  https://raw.githubusercontent.com/YoruCAnime/Anime-site-scripts/main/room-sync/anikoto-room-sync.user.js
// ==/UserScript==

/*
 * How it works
 * ------------
 * The site's own "Sync now" goes to the time the room's clock says, not to where the host really is. Here the host's
 * browser answers with the real position of the host's video and the friends' browsers go there.
 *  - Player frame: reports the <video> to the room page, and moves / plays / pauses it when the page says so.
 *  - Room page: the host (data-is-owner=1) sends play / pause / skip and answers friends, who ask every 4 seconds.
 *    A friend's own pause / play / skip is sent to the host, whose video does it, so everyone follows (1.1.0; the host
 *    can switch that off). A touch on the site's "Sync now" is not control: that one jumps to the room clock.
 *  - In between: two free public relay servers (MQTT). Only the episode number, the video time and playing / paused
 *    go through them, encrypted (AES-GCM) with a key made from what the room's own page shows, so only people who can
 *    open the room can read or send them. No names, no chat, no account.
 *  - Host reload: the site's player address starts at the room clock (it does not stop for a pause, so after one it
 *    can be past the end). The host's own last spot goes into that address before the player loads.
 *  - GIF picker (1.2.0): the chat's GIF button opens a big one. It asks the site's own GIF search and writes the same
 *    link into the message box as the site's small picker does; nothing else is contacted.
 */
(() => {
  'use strict';

  const TAG = 'ycRoomSync1';
  const SITE = /(^|\.)anikoto(tv)?\.[a-z]{2,6}$/;
  const RELAYS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
  const now = () => performance.now();

  /* ---------------------------------------------------------------- */
  /*  Inside the player frame                                          */
  /* ---------------------------------------------------------------- */
  if (window.top !== window.self) {
    let vid = null, moved = 0, touched = -1e9, syncTouch = -1e9;
    const pick = () => {
      let best = null;
      for (const v of document.querySelectorAll('video')) if (v.duration > 60 && (!best || v.duration > best.duration)) best = v;
      return best;
    };
    const send = (ev) => {
      const v = vid;
      if (!v || !(v.duration > 60)) return;
      window.top.postMessage({ [TAG]: 'video', ev, t: v.currentTime, d: v.duration, paused: v.paused, seeking: v.seeking,
        ready: v.readyState, rate: v.playbackRate, ours: now() - moved < 700, touched: now() - touched < 2500 && now() - syncTouch > 2500 }, '*');
    };
    const look = () => {
      const v = pick();
      if (v === vid) return;
      vid = v;
      if (!v) return;
      for (const ev of ['play', 'pause', 'seeked', 'playing', 'ended']) v.addEventListener(ev, () => { if (v === vid) send(ev); });
      send('new');
    };
    const isSync = el => {
      for (let e = el, i = 0; e && e.nodeType === 1 && i < 4; e = e.parentElement, i++) {
        const words = [e.getAttribute('aria-label'), e.getAttribute('title'), typeof e.className === 'string' ? e.className : '', e.id,
          (e.textContent || '').length < 40 ? e.textContent : ''].join(' ');
        if (/sync/i.test(words)) return true;
      }
      return false;
    };
    addEventListener('pointerdown', e => { touched = now(); if (isSync(e.target)) syncTouch = now(); }, true);
    addEventListener('keydown', () => { touched = now(); }, true);
    addEventListener('message', e => {
      const m = e.data && e.data[TAG];
      if (m !== 'do' || e.source !== window.top) return;
      let host = '';
      try { host = new URL(e.origin).hostname; } catch (x) { return; }
      const v = vid, o = e.data;
      if (!SITE.test(host) || !v) return;
      moved = now();
      if (o.rate > 0.2 && o.rate < 4 && Math.abs(v.playbackRate - o.rate) > 0.001) v.playbackRate = o.rate;
      if (o.to >= 0) v.currentTime = Math.min(o.to, v.duration - 0.5);
      if (o.pause && !v.paused) v.pause();
      if (o.play && v.paused) {
        const p = v.play();
        if (p) p.catch(x => { if (x && x.name === 'NotAllowedError') window.top.postMessage({ [TAG]: 'blocked' }, '*'); });
      }
    });
    setInterval(() => { look(); send('tick'); }, 500);
    return;
  }

  if (!SITE.test(location.hostname) || !/^\/watch2gether\/\d+/.test(location.pathname)) return;

  /* ---------------------------------------------------------------- */
  /*  Relay: the few MQTT packets needed, over a WebSocket             */
  /* ---------------------------------------------------------------- */
  const enc = new TextEncoder(), dec = new TextDecoder();
  const str = s => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
  function packet(type, body) {
    const len = [];
    let n = body.length;
    do { let b = n % 128; n = n >> 7; if (n) b |= 128; len.push(b); } while (n);
    return new Uint8Array([type, ...len, ...body]);
  }
  function relay(url, topics, onMsg, onState) {
    let ws = null, up = false, wait = 2000, ping = 0;
    const open = () => {
      try { ws = new WebSocket(url, ['mqtt']); } catch (e) { return; }
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => ws.send(packet(0x10, [...str('MQTT'), 4, 2, 0, 60, ...str('rs' + Math.random().toString(36).slice(2, 14))]));
      ws.onmessage = e => {
        const b = new Uint8Array(e.data);
        let i = 0;
        while (i + 1 < b.length) {                             // more than one packet can share a frame
          const type = b[i] >> 4;
          let len = 0, mul = 1, k = i + 1;
          for (;;) { len += (b[k] & 127) * mul; mul *= 128; if (!(b[k++] & 128) || k >= b.length) break; }
          const p = b.subarray(k, k + len);
          if (type === 2 && p[1] === 0) ws.send(packet(0x82, [0, 1, ...topics.flatMap(t => [...str(t), 0])]));
          else if (type === 9) { up = true; wait = 2000; onState(); }
          else if (type === 3 && len < 2000) {
            const tl = p[0] * 256 + p[1];
            onMsg(dec.decode(p.subarray(2, 2 + tl)), p.slice(2 + tl));
          }
          i = k + len;
        }
      };
      ws.onclose = () => { up = false; onState(); setTimeout(open, wait); wait = Math.min(60000, wait * 2); };
    };
    ping = setInterval(() => { if (up && ws.readyState === 1) ws.send(packet(0xC0, [])); }, 25000);
    open();
    return {
      get up() { return up; },
      send(topic, o) { if (up && ws.readyState === 1) ws.send(packet(0x30, [...str(topic), ...o])); },
      stop() { clearInterval(ping); }
    };
  }

  /* ---------------------------------------------------------------- */
  /*  Room page                                                        */
  /* ---------------------------------------------------------------- */
  const ROOM = /^\/watch2gether\/(\d+)/.exec(location.pathname)[1];
  const ME = Math.random().toString(36).slice(2, 10);
  let shell = null, isHost = false, relays = [], topicH = '', topicF = '';
  let frame = null, my = null;                 // the player frame; its last report + when it came (at)
  let on = GM_getValue('follow', true) !== false;

  const episode = () => {
    const m = document.getElementById('w2g-meta-ep');
    return parseFloat((m && m.textContent) || (shell && shell.getAttribute('data-ep-num')) || '') || 0;
  };
  const cmd = o => { if (frame) try { frame.postMessage(Object.assign({ [TAG]: 'do' }, o), '*'); } catch (e) { /* gone */ } };
  const myTime = () => (my ? my.t + (running(my) ? (now() - my.at) / 1000 * my.rate : 0) : 0);
  const running = m => !m.paused && !m.seeking && m.ready >= 3;
  const relayUp = () => relays.some(r => r.up);
  let key = null;
  async function publish(topic, o) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(topic) }, key, enc.encode(JSON.stringify(o))));
    const all = [...iv, ...c];
    for (const r of relays) r.send(topic, all);
  }
  async function unpack(topic, b) {
    try {
      const o = JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(0, 12), additionalData: enc.encode(topic) }, key, b.slice(12))));
      return o && typeof o === 'object' ? o : null;
    } catch (e) { return null; }                               // not from this room
  }

  /* ---- host reload: start at your own spot ---- */
  const fixed = new WeakSet();
  function startAtSpot(f) {
    if (fixed.has(f) || !f.getAttribute('src')) return;
    fixed.add(f);
    const sh = document.querySelector('.w2g-room-shell');
    if (!sh || parseInt(sh.getAttribute('data-is-owner'), 10) !== 1) return;
    const m = document.getElementById('w2g-meta-ep');
    const ep = parseFloat((m && m.textContent) || sh.getAttribute('data-ep-num') || '') || 0;
    const sp = GM_getValue('spot', null);
    if (!sp || sp.room !== ROOM || sp.ep !== ep || Date.now() - sp.at > 12 * 3600000 || !(sp.t > 10) || (sp.d > 0 && sp.t > sp.d * 0.95)) return;
    let u;
    try { u = new URL(f.getAttribute('src'), location.href); } catch (e) { return; }
    if (!/^https?:$/.test(u.protocol)) return;
    const t = String(Math.floor(sp.t));
    let set = false;
    for (const k of ['time', 't', 'start', 'starttime', 'startTime', 'start_time']) {
      const v = u.searchParams.get(k);
      if (v != null && /^\d+(\.\d+)?$/.test(v)) { u.searchParams.set(k, t); set = true; }
    }
    if (!set) u.searchParams.set('time', t);
    if (u.href !== f.src) f.src = u.href;
  }
  new MutationObserver(() => { const f = document.getElementById('iframe-embed'); if (f) startAtSpot(f); })
    .observe(document, { childList: true, subtree: true });       // document: <html> may not exist yet at document-start

  /* ---- the host ---- */
  let seq = 0, friends = {}, lastSent = null, saved = null, restore = null, lastSave = 0;
  let share = GM_getValue('share', true) !== false, act = null, note = null;
  const actsSeen = {};
  function hostOnAct(o) {
    if (!share || !my || restore || typeof o.a !== 'string' || o.a.length > 12 || actsSeen[o.a]) return;
    if (!Number.isFinite(o.t) || o.t < 0 || o.t > my.d + 5 || o.ep !== episode()) return;
    for (const k in actsSeen) if (now() - actsSeen[k] > 30000) delete actsSeen[k];
    actsSeen[o.a] = now();
    const go = !!o.go, jump = Math.abs(myTime() - o.t) > 1;
    act = { id: o.a, at: now() };
    note = { text: go ? (jump ? 'Your friend skipped' : 'Your friend pressed play') : 'Your friend paused', at: now() };
    const c = {};
    if (jump || !go) c.to = o.t;
    if (go && my.paused) c.play = true;
    if (!go && !my.paused) c.pause = true;
    cmd(c);
    const id = o.a;
    setTimeout(() => { if (act && act.id === id) { act = null; hostState(id); } }, 1200);      // nothing changed: answer anyway
  }
  function hostState(re) {
    if (!my || restore || now() - my.at > 90000) return;
    const go = running(my);
    lastSent = { go, t: myTime(), at: now(), rate: my.rate };
    publish(topicH, { s: ME, n: ++seq, ep: episode(), t: +lastSent.t.toFixed(3), d: Math.round(my.d), go: go ? 1 : 0, r: my.rate, re, ctl: share ? 1 : 0 });
  }
  function hostOnVideo(m) {
    const ep = episode();
    if (m.ev === 'new') {
      saved = GM_getValue('spot', null);
      const ok = saved && saved.room === ROOM && saved.ep === ep && Date.now() - saved.at < 12 * 3600000 && saved.t > 10 && saved.t < m.d * 0.95;
      restore = ok && Math.abs(saved.t - m.t) > 5 ? { t: saved.t, until: 0, n: 0 } : null;
    }
    if (restore) {
      // the site's player jumps to the room clock when it starts; go back to the spot, and make sure it stays there
      if (m.touched) restore = null;
      else {
        if (m.ready >= 1 && Math.abs(m.t - restore.t) > 8 && !m.seeking && restore.n < 5 && now() - (restore.last || -1e9) > 900) { restore.n++; restore.last = now(); cmd({ to: restore.t }); }
        if (!m.paused && !restore.until) restore.until = now() + 5000;
        if (restore.until && now() > restore.until) restore = null;
      }
      if (restore) return;
    }
    if (m.t > 10 && Date.now() - lastSave > 3000) { lastSave = Date.now(); GM_setValue('spot', { room: ROOM, ep, t: m.t, d: Math.round(m.d), at: lastSave }); }
    // tell the friends at once when something changed, not when the video just plays on
    const was = lastSent, go = running(m);
    const should = was ? was.t + (was.go ? (now() - was.at) / 1000 * was.rate : 0) : -99;
    if (!was || was.go !== go || was.rate !== m.rate || Math.abs(should - m.t) > 0.4) {
      if (act && (m.seeking || m.ev === 'pause' && now() - act.at < 400)) return;      // a friend's skip still landing
      const re = act ? act.id : undefined;
      act = null;
      hostState(re);
    }
  }

  /* ---- a friend ---- */
  let mine = null;                              // {id, t, go, at}: an action of this friend on its way to the host
  let host = null, asked = {}, trip = 0.15, lead = 0.2, lastSeek = -1e9, seeks = [], own = false, blocked = false, gaveUp = false, checkLead = false;
  const hostTime = () => host.t + (host.go ? (now() - host.at) / 1000 * host.r : 0);
  function friendOnHost(o) {
    if (![o.t, o.d, o.n, o.r, o.ep].every(Number.isFinite) || o.t < 0 || o.r < 0.2 || o.r > 4 || typeof o.s !== 'string') return;
    if (host && host.s === o.s && o.n <= host.n) return;                         // the same one through the other relay
    if (mine) {
      if (o.re === mine.id) mine = null;                                         // the host did it
      else if (now() - mine.at < 3000) return;                                   // sent before the host had it
      else mine = null;
    }
    if (host && host.s !== o.s && now() - host.at < 9000) return;                // a second tab of the host
    if (o.re && asked[o.re]) { const rt = (now() - asked[o.re]) / 1000; delete asked[o.re]; if (rt < 5) trip = trip * 0.7 + rt / 2 * 0.3; }
    const before = host ? hostTime() : null;
    host = { s: o.s, n: o.n, ep: o.ep, t: o.t + (o.go ? Math.min(trip, 1) * o.r : 0), d: o.d, go: !!o.go, r: o.r, at: now(), ctl: o.ctl !== 0 };
    // the host skipped: go there at once, and don't take the distance for a slow player
    if (before != null && Math.abs(hostTime() - before) > 1) { checkLead = false; lastSeek = -1e9; seeks = []; }
    follow();
  }
  function ask() {
    const id = Math.random().toString(36).slice(2, 9);
    for (const k in asked) if (now() - asked[k] > 20000) delete asked[k];
    asked[id] = now();
    publish(topicF, { f: ME, q: id });
  }
  function follow(force) {
    if (isHost || !host || !my || (!on && !force)) return render();
    if (now() - host.at > 20000 || host.ep !== episode() || Math.abs(host.d - my.d) > 30) return render();
    if (force) { own = false; gaveUp = false; seeks = []; }
    if (own || gaveUp || my.seeking) return render();
    const want = hostTime(), off = myTime() - want, go = host.go && want < my.d - 1;
    const o = {};
    if (!go) {
      if (!my.paused) o.pause = true;
      if (Math.abs(off) > 0.3 && now() - lastSeek > 1500) o.to = want;
      if (my.rate !== host.r) o.rate = host.r;
    } else {
      if (my.paused && !blocked) o.play = true;
      const free = now() - lastSeek;
      // how long this player takes to start after a jump: aimed ahead by that much the next time
      if (checkLead && free > 1500 && running(my)) { checkLead = false; if (Math.abs(off) < 6) lead = Math.max(0, Math.min(5, lead - off)); }
      if (Math.abs(off) > 1.5 || force) {
        if (free > (force ? 0 : 3500)) { o.to = want + lead; o.rate = host.r; checkLead = true; }
      } else {
        // a small gap is closed by playing a touch faster / slower, so nothing jumps
        const by = Math.abs(off) > 0.5 ? 0.12 : 0.06;
        const r = off < -0.2 ? host.r * (1 + by) : off > 0.2 ? host.r * (1 - by) : Math.abs(off) < 0.08 || Math.abs(my.rate - host.r) < 0.001 ? host.r : my.rate;
        if (Math.abs(r - my.rate) > 0.001) o.rate = r;
      }
    }
    if (o.to != null) {
      lastSeek = now();
      seeks = seeks.filter(x => now() - x < 40000).concat(lastSeek);
      if (seeks.length > 8) { gaveUp = true; return render(); }                   // never fight the player for ever
    }
    if (Object.keys(o).length) {
      if (o.pause) my.paused = true;
      if (o.play) my.paused = false;
      cmd(o);
    }
    render();
  }
  function friendOnVideo(m) {
    if (m.ev === 'new') { own = false; blocked = false; gaveUp = false; seeks = []; lastSeek = -1e9; mine = null; ask(); }
    // the friend paused / played / skipped by hand: everyone does it (unless the host switched that off)
    const live = host && now() - host.at < 20000 && host.ep === episode() && on;
    if (live && host.ctl && !m.ours && m.touched && ['pause', 'play', 'seeked'].indexOf(m.ev) >= 0) {
      const go = m.ev === 'play' || (m.ev === 'seeked' && !m.paused);
      mine = { id: Math.random().toString(36).slice(2, 9), t: m.t, go, at: now() };
      host = Object.assign({}, host, { t: m.t, go, at: now() });               // stay here meanwhile
      own = false;
      publish(topicF, { f: ME, a: mine.id, t: +m.t.toFixed(3), go: go ? 1 : 0, ep: episode() });
      return render();
    }
    // the host switched control off: a friend who pauses is left alone until they press play
    if (m.ev === 'pause' && !m.ours && m.touched && host && host.go) own = true;
    if (m.ev === 'play' || m.ev === 'playing') { own = false; blocked = false; }
    follow();
  }

  /* ---- messages from the player frame ---- */
  addEventListener('message', e => {
    const m = e.data, k = m && m[TAG];
    if (!k || !e.source || e.source === window) return;
    if (k === 'blocked') { blocked = true; return render(); }
    if (k !== 'video' || ![m.t, m.d, m.rate, m.ready].every(Number.isFinite)) return;
    frame = e.source;
    my = { ev: m.ev, t: m.t, d: m.d, paused: !!m.paused, seeking: !!m.seeking, ready: m.ready, rate: m.rate, ours: !!m.ours, touched: !!m.touched, at: now() };
    if (!shell) return;
    if (isHost) { hostOnVideo(my); render(); } else friendOnVideo(my);
  });

  /* ---- the line under the player ---- */
  let el = null, shown = '';
  function ui() {
    if (el && el.host.isConnected) return true;
    const at = shell.querySelector('.player-wrap') || shell.querySelector('#player-container');
    if (!at) return false;
    const h = document.createElement('div');
    h.id = 'yc-room-sync';
    at.insertAdjacentElement('afterend', h);
    const r = h.attachShadow({ mode: 'open' });
    r.innerHTML = '<style>:host{display:block}.b{display:flex;align-items:center;gap:10px;padding:8px 12px;background:#14161d;color:#d7dae3;' +
      'font:13px/1.35 system-ui,sans-serif;border-radius:0 0 8px 8px}.d{width:9px;height:9px;border-radius:50%;background:#777;flex:none}' +
      '.g{background:#3ecf6b}.y{background:#e8b339}.r{background:#e5534b}.t{flex:1;min-width:0}button{all:unset;cursor:pointer;padding:5px 11px;' +
      'border-radius:6px;background:#2b3040;color:#fff}button:hover{background:#3a4157}button:focus-visible{outline:2px solid #7aa2ff}[hidden]{display:none}</style>' +
      '<div class="b"><span class="d"></span><span class="t"></span><button class="s" hidden>Go to host</button><button class="f" hidden></button><button class="c" hidden></button></div>';
    el = { host: h, dot: r.querySelector('.d'), text: r.querySelector('.t'), sync: r.querySelector('.s'), follow: r.querySelector('.f'), ctl: r.querySelector('.c') };
    el.ctl.onclick = () => { share = !share; GM_setValue('share', share); hostState(); render(); };
    el.sync.onclick = () => { ask(); follow(true); };
    el.follow.onclick = () => { on = !on; GM_setValue('follow', on); if (on) { ask(); follow(true); } render(); };
    shown = '';
    return true;
  }
  function status() {
    if (!relayUp()) return ['y', 'Room Sync: connecting...'];
    const f = document.querySelector('#iframe-embed');
    if (!my) {
      if (f && now() > 20000) { let h = ''; try { h = new URL(f.src).hostname; } catch (e) { /* none */ } return ['r', 'Room Sync cannot reach this player' + (h ? ' (' + h + ')' : '')]; }
      return ['y', 'Room Sync: waiting for the video'];
    }
    if (isHost) {
      const n = Object.keys(friends).length;
      if (restore) return ['y', 'Going back to where you were'];
      if (note && now() - note.at < 4000) return ['g', note.text];
      return n ? ['g', (n === 1 ? '1 friend is' : n + ' friends are') + ' with you' + (share ? ', everyone can pause / skip' : ', only you control')] : ['y', 'You are the host. Waiting for a friend who has Room Sync'];
    }
    if (!host || now() - host.at > 20000) return ['y', 'Waiting for the host (they need Room Sync too)'];
    if (host.ep !== episode()) return ['y', 'The host is on episode ' + host.ep];
    if (Math.abs(host.d - my.d) > 30) return ['r', 'The host has another version of the video'];
    if (!on) return ['', 'Not following the host'];
    if (blocked) return ['y', 'Click the video once so it can play'];
    if (own) return ['y', 'You paused. Press play to catch up with the host'];
    if (mine) return ['g', 'Sent to everyone'];
    if (gaveUp) return ['r', 'The player keeps jumping. Press Go to host to try again'];
    if (!host.go) return ['g', 'Paused for everyone'];
    const off = myTime() - hostTime();
    if (Math.abs(off) <= 0.6) return ['g', 'In sync with the host'];
    return ['y', Math.abs(off).toFixed(1) + ' s ' + (off < 0 ? 'behind' : 'ahead of') + ' the host, catching up'];
  }
  function render() {
    if (!shell || !ui()) return;
    const [c, t] = status(), key = c + t + on + share;
    if (key === shown) return;
    shown = key;
    el.dot.className = 'd ' + c;
    el.text.textContent = t;
    el.sync.hidden = isHost;
    el.follow.hidden = isHost;
    el.follow.textContent = on ? 'Stop following' : 'Follow the host';
    el.ctl.hidden = !isHost;
    el.ctl.textContent = share ? 'Only I control' : 'Let everyone control';
  }

  /* ---------------------------------------------------------------- */
  /*  The chat's GIF picker                                            */
  /* ---------------------------------------------------------------- */
  const GIF_LINK = /https:\/\/(?:media\d*|c)\.tenor\.com\/\S+?\.gif/gi;
  const QUICK = ['anime lol', 'anime hug', 'anime cry', 'anime shocked', 'anime angry', 'anime blush', 'anime kiss', 'anime happy',
    'anime sleepy', 'anime clap', 'anime eating', 'facepalm', 'popcorn', 'wow', 'no', 'yes', 'hello', 'good night'];
  let G = null, gifStrip = null;
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const msgBox = () => document.getElementById('message');
  const smallOf = u => u.replace(/^https:\/\/media\d*\.tenor\.com\/m\//, 'https://media.tenor.com/').replace(/AAAAd\//, 'AAAAM/');
  const gifList = k => { const l = GM_getValue(k, []); return Array.isArray(l) ? l.filter(x => x && /^https:\/\/[\w.]*tenor\.com\//.test(x.url)) : []; };
  const animeTitle = () => ((document.querySelector('.room-info .room .name') || {}).textContent || '').replace(/\s+/g, ' ').trim();

  async function gifSearch(q) {
    q = q.replace(/(^|\s)gifs?(?=\s|$)/gi, ' ').replace(/\s+/g, ' ').trim() || q;     // the site's search fails on the word "gif"
    const r = await fetch('/ajax/comment/gif-search?q=' + encodeURIComponent(q), { credentials: 'same-origin', headers: { 'X-Requested-With': 'XMLHttpRequest' } });
    if (!r.ok) throw new Error('The GIF search answered ' + r.status);
    const j = await r.json();
    if (!j || !j.status) throw new Error((j && j.msg) || 'The GIF search is not available');
    return (j.items || []).filter(x => x && /^https:\/\/[\w.]*tenor\.com\//.test(x.url)).map(x => ({ url: x.url, small: /^https:\/\/[\w.]*tenor\.com\//.test(x.preview) ? x.preview : smallOf(x.url) }));
  }
  // the search gives 24 per words and has no next page: "more" asks again with close words, taken from what was found
  function closeWords(q, items) {
    const have = new Set(q.toLowerCase().split(/\s+/)), count = {};
    for (const it of items) {
      for (const w of new Set(((/\/([^/]+)\.gif/.exec(it.url) || [])[1] || '').toLowerCase().split('-'))) if (/^[a-z]{3,}$/.test(w) && !have.has(w) && w !== 'gif') count[w] = (count[w] || 0) + 1;
    }
    const top = Object.keys(count).sort((a, b) => count[b] - count[a]).slice(0, 8);
    return [...new Set([...top.map(w => q + ' ' + w), q + ' reaction', q + ' anime'])];
  }

  const GIF_CSS = `:host{all:initial}*{box-sizing:border-box}
.ov{position:fixed;inset:0;z-index:2147483000;background:rgba(4,8,14,.62);display:flex;align-items:center;justify-content:center;font:14px/1.4 system-ui,sans-serif;color:#d5dfeb}
.p{width:min(1100px,95vw);height:min(860px,92vh);background:#142030;border-radius:10px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 18px 60px rgba(0,0,0,.55)}
.h{display:flex;gap:10px;padding:14px 14px 10px;align-items:center}
input[type=search]{flex:1;min-width:0;font:16px system-ui,sans-serif;color:#fff;background:#0d1622;border:1px solid #2a3f5c;border-radius:7px;padding:10px 13px;outline:none}
input[type=search]:focus{border-color:#26a3d6}input::placeholder{color:#8097b2}
button{font:inherit;color:#d5dfeb;background:#1f3048;border:0;border-radius:7px;padding:8px 13px;cursor:pointer}button:hover{background:#2a4163}
button:focus-visible,.g:focus-visible{outline:2px solid #6cc9ef;outline-offset:2px}button.on{background:#1b84b0;color:#fff}
.x{font-size:20px;line-height:1;padding:9px 13px}.r{display:flex;gap:7px;padding:0 14px 10px;flex-wrap:wrap;align-items:center}
.q{overflow-x:auto;flex-wrap:nowrap;scrollbar-width:thin}.q button{flex:none;padding:6px 11px;font-size:13px}.sp{flex:1}
label{display:flex;gap:6px;align-items:center;cursor:pointer;font-size:13px;color:#a9bbd0}
.l{flex:1;overflow-y:auto;padding:4px 14px 16px;scrollbar-width:thin}
.grid{display:grid;gap:10px;grid-template-columns:repeat(auto-fill,minmax(min(100%,var(--w)),1fr))}
.g{position:relative;aspect-ratio:4/3;background:#0b131d;border-radius:7px;overflow:hidden;cursor:pointer;border:2px solid transparent}
.g:hover{border-color:#26a3d6}.g img{width:100%;height:100%;object-fit:contain;display:block}
.g .s{position:absolute;top:6px;right:6px;padding:3px 9px 5px;font-size:17px;line-height:1;background:rgba(8,14,22,.78);opacity:0}
.g:hover .s,.g:focus-within .s,.g .s.on{opacity:1}.g .s.on{color:#ffd15c}
.m{padding:22px;text-align:center;color:#a9bbd0}.more{display:block;margin:14px auto 0}[hidden]{display:none!important}
@media (max-width:600px){.p{width:100vw;height:100dvh;border-radius:0}}`;

  function closeGifs() {
    if (!G) return;
    G.host.remove();
    G = null;
    const t = msgBox();
    if (t) t.focus({ preventScroll: true });
  }
  function addGif(it) {
    const t = msgBox();
    if (!t) return;
    GM_setValue('gifRecent', [it, ...gifList('gifRecent').filter(x => x.url !== it.url)].slice(0, 60));
    const before = (t.value || '').replace(/\s+$/, '');
    t.value = before ? before + '\n' + it.url : it.url;
    t.dispatchEvent(new Event('input', { bubbles: true }));
    const send = GM_getValue('gifSend', false) === true && !before;       // never sends words you were still typing
    closeGifs();
    if (send) { const b = document.getElementById('sendMessage'); if (b) b.click(); }
    paintStrip();
  }
  function openGifs() {
    if (G) return closeGifs();
    const host = mk('div'), r = host.attachShadow({ mode: 'open' });
    host.id = 'yc-room-gifs';
    r.append(mk('style', '', GIF_CSS));
    const ov = mk('div', 'ov'), p = mk('div', 'p'), h = mk('div', 'h'), inp = mk('input'), x = mk('button', 'x', '\u00d7');
    p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', 'GIFs');
    inp.type = 'search'; inp.placeholder = 'Search GIFs'; inp.autocomplete = 'off'; x.title = 'Close (Esc)';
    h.append(inp, x);
    const quick = mk('div', 'r q'), tabs = mk('div', 'r'), l = mk('div', 'l'), grid = mk('div', 'grid'), msg = mk('div', 'm'), more = mk('button', 'more', 'More GIFs');
    const title = animeTitle().split(' ').slice(0, 6).join(' ');
    for (const w of (title ? [title] : []).concat(QUICK)) { const b = mk('button', '', w.replace(/^anime /, '')); b.onclick = () => { inp.value = w; search(w); }; quick.append(b); }
    const tab = {};
    for (const [k, n] of [['search', 'Search'], ['recent', 'Recent'], ['fav', 'Favourites']]) { tab[k] = mk('button', '', n); tab[k].onclick = () => show(k); tabs.append(tab[k]); }
    const sizes = { S: '150px', M: '220px', L: '300px' };
    let size = sizes[GM_getValue('gifSize', 'L')] ? GM_getValue('gifSize', 'L') : 'L';
    const sizeBtn = {};
    const setSize = k => { size = k; GM_setValue('gifSize', k); grid.style.setProperty('--w', sizes[k]); for (const i in sizeBtn) sizeBtn[i].className = i === k ? 'on' : ''; };
    const lab = mk('label'), cb = mk('input');
    cb.type = 'checkbox'; cb.checked = GM_getValue('gifSend', false) === true; cb.onchange = () => GM_setValue('gifSend', cb.checked);
    lab.append(cb, 'Send right away');
    tabs.append(mk('span', 'sp'), lab);
    for (const [k, n] of [['S', 'Small'], ['M', 'Medium'], ['L', 'Large']]) { sizeBtn[k] = mk('button', '', n); sizeBtn[k].onclick = () => setSize(k); tabs.append(sizeBtn[k]); }
    l.append(grid, msg, more);
    p.append(h, quick, tabs, l);
    ov.append(p);
    r.append(ov);
    document.body.append(host);
    G = { host };
    const mine = G;
    let run = 0, seen = new Set(), found = [], next = [], q = '', timer = 0, busy = false, mode = 'search';

    function tile(it) {
      const g = mk('div', 'g'), im = mk('img'), st = mk('button', 's', '\u2605');
      g.tabIndex = 0; g.setAttribute('role', 'button');
      const name = ((/\/([^/]+)\.gif/.exec(it.url) || [])[1] || 'GIF').replace(/-/g, ' ');
      g.title = name; im.alt = name; im.loading = 'lazy'; im.src = it.small || smallOf(it.url);
      im.onerror = () => { if (im.src !== it.url) im.src = it.url; else g.remove(); };
      const paint = () => { const on2 = gifList('gifFav').some(f => f.url === it.url); st.className = on2 ? 's on' : 's'; st.title = on2 ? 'Remove from favourites' : 'Add to favourites'; };
      st.onclick = e => {
        e.stopPropagation();
        const fav = gifList('gifFav'), had = fav.some(f => f.url === it.url);
        GM_setValue('gifFav', had ? fav.filter(f => f.url !== it.url) : [it, ...fav].slice(0, 300));
        if (mode === 'fav' && had) g.remove(); else paint();
      };
      g.onclick = () => addGif(it);
      g.onkeydown = e => { if (e.key === 'Enter' && e.target === g) addGif(it); };
      paint();
      g.append(im, st);
      return g;
    }
    function show(k) {
      mode = k;
      run++;
      busy = false;
      for (const i in tab) tab[i].className = i === k ? 'on' : '';
      grid.textContent = ''; more.hidden = true; msg.hidden = false;
      if (k === 'search') {
        if (q) { for (const it of found) grid.append(tile(it)); msg.hidden = found.length > 0; msg.textContent = 'No GIFs found'; more.hidden = !found.length || !next.length; } else msg.textContent = 'Type what you are looking for, or tap one of the words above';
        return;
      }
      const list = gifList(k === 'fav' ? 'gifFav' : 'gifRecent');
      msg.hidden = list.length > 0;
      msg.textContent = k === 'fav' ? 'No favourites yet. Point at a GIF and press its star' : 'GIFs you use will show here';
      for (const it of list) grid.append(tile(it));
    }
    async function load(words, my) {
      const items = (await gifSearch(words)).filter(it => !seen.has(it.url));
      if (my !== run || G !== mine) return 0;
      for (const it of items) { seen.add(it.url); found.push(it); grid.append(tile(it)); }
      return items.length;
    }
    async function search(text) {
      clearTimeout(timer);
      q = String(text || '').trim();
      seen = new Set(); found = []; next = [];
      show('search');
      if (!q) return;
      const my = run;
      busy = true;
      msg.hidden = false; msg.textContent = 'Searching...';
      l.scrollTop = 0;
      try {
        await load(q, my);
        if (my !== run || G !== mine) return;
        next = closeWords(q, found);
        msg.hidden = found.length > 0; msg.textContent = 'No GIFs found';
        more.hidden = !found.length;
      } catch (e) { if (my === run) { msg.hidden = false; msg.textContent = e.message || 'The GIF search did not answer'; } }
      if (my === run) busy = false;
    }
    async function loadMore() {
      if (busy || mode !== 'search' || !next.length) return;
      const my = run;
      busy = true; more.disabled = true; more.textContent = 'Loading...';
      let n = 0, bad = 0;
      while (n < 8 && bad < 3 && next.length && my === run && G === mine) { try { n += await load(next.shift(), my); } catch (e) { bad++; } }
      if (my !== run) { more.disabled = false; more.textContent = 'More GIFs'; return; }
      busy = false; more.disabled = false; more.textContent = 'More GIFs'; more.hidden = !next.length;
    }
    more.onclick = loadMore;
    l.onscroll = () => { if (!more.hidden && l.scrollTop + l.clientHeight > l.scrollHeight - 500) loadMore(); };
    inp.oninput = () => { clearTimeout(timer); timer = setTimeout(() => { if (inp.value.trim() !== q) search(inp.value); }, 400); };
    x.onclick = closeGifs;
    ov.onmousedown = e => { if (e.target === ov) closeGifs(); };
    r.addEventListener('keydown', e => {
      e.stopPropagation();                                      // the page's own shortcuts stay out of the search box
      if (e.key === 'Escape') { e.preventDefault(); closeGifs(); } else if (e.key === 'Enter' && e.target === inp) search(inp.value);
    });
    setSize(size);
    show(gifList('gifRecent').length ? 'recent' : 'search');
    inp.focus();
  }

  // the GIFs in the message box, shown above it (the box itself only has their links)
  function paintStrip() {
    const t = msgBox();
    if (!t) return;
    const urls = [...new Set((t.value.match(GIF_LINK) || []))].slice(0, 6);
    if (!gifStrip || !gifStrip.host.isConnected) {
      if (!urls.length) return;
      const host = mk('div'), r = host.attachShadow({ mode: 'open' });
      host.id = 'yc-room-gifstrip';
      r.append(mk('style', '', ':host{display:block}.w{display:flex;flex-wrap:wrap;gap:8px;padding:0 0 8px}.i{position:relative}.i img{display:block;max-height:130px;max-width:200px;border-radius:6px;background:#0b131d;min-width:50px;min-height:40px}' +
        'button{position:absolute;top:4px;right:4px;border:0;border-radius:6px;background:rgba(8,14,22,.85);color:#fff;font:16px/1 system-ui,sans-serif;padding:3px 7px 5px;cursor:pointer}'));
      const w = mk('div', 'w');
      r.append(w);
      (t.closest('.compose') || t.parentElement).prepend(host);
      gifStrip = { host, w, key: '' };
    }
    const k = urls.join('\n');
    if (gifStrip.key === k) return;
    gifStrip.key = k;
    gifStrip.w.textContent = '';
    for (const u of urls) {
      const i = mk('div', 'i'), im = mk('img'), b = mk('button', '', '\u00d7');
      im.src = smallOf(u); im.alt = 'GIF in your message'; im.onerror = () => { if (im.src !== u) im.src = u; };
      b.title = 'Take this GIF out';
      b.onclick = () => { const m = msgBox(); if (!m) return; m.value = m.value.split(u).join('').replace(/\n{2,}/g, '\n').trim(); m.dispatchEvent(new Event('input', { bubbles: true })); m.focus(); paintStrip(); };
      i.append(im, b);
      gifStrip.w.append(i);
    }
    gifStrip.host.style.display = urls.length ? '' : 'none';
  }
  function gifsInChat() {
    // before the site's own handler, so its small box does not open as well
    window.addEventListener('click', e => {
      const b = e.target && e.target.closest && e.target.closest('#w2g-gif-btn');
      if (!b || !msgBox()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      openGifs();
    }, true);
    document.addEventListener('input', e => { if (e.target === msgBox()) paintStrip(); });
    // the site empties the box when the message is sent, without an event
    setInterval(() => { if (gifStrip && gifStrip.key) paintStrip(); }, 700);
  }

  async function start() {
    shell = document.querySelector('.w2g-room-shell[data-id]');
    if (!shell) return;
    gifsInChat();
    isHost = parseInt(shell.getAttribute('data-is-owner'), 10) === 1;
    // only what everyone in the room sees the same: the room number, the anime and the host's name
    const by = ((shell.querySelector('.room-info .created strong') || {}).textContent || '').trim();
    const secret = [ROOM, shell.getAttribute('data-anime-id'), by].join('|');
    const hash = t => crypto.subtle.digest('SHA-256', enc.encode('anikoto room sync|' + t + '|' + secret));
    key = await crypto.subtle.importKey('raw', await hash('key'), 'AES-GCM', false, ['encrypt', 'decrypt']);
    const id = [...new Uint8Array(await hash('topic'))].slice(0, 16).map(b => b.toString(16).padStart(2, '0')).join('');
    topicH = 'ycroomsync/1/' + id + '/h';
    topicF = 'ycroomsync/1/' + id + '/f';
    const seen = {};
    const got = async (topic, b) => {
      const o = await unpack(topic, b);
      if (!o) return;
      if (!isHost) { if (topic === topicH) friendOnHost(o); return; }
      if (topic === topicF && typeof o.a === 'string' && typeof o.f === 'string') { friends[o.f] = now(); return hostOnAct(o); }
      if (topic !== topicF || typeof o.q !== 'string' || typeof o.f !== 'string' || o.q.length > 12 || o.f.length > 12 || seen[o.q]) return;
      for (const k in seen) if (now() - seen[k] > 30000) delete seen[k];
      seen[o.q] = now();
      friends[o.f] = now();
      hostState(o.q);
    };
    relays = RELAYS.map(u => relay(u, [isHost ? topicF : topicH], got, () => { if (!isHost && relayUp()) ask(); render(); }));
    setInterval(() => {
      for (const k in friends) if (now() - friends[k] > 15000) delete friends[k];
      render();
    }, 1000);
    if (!isHost) setInterval(() => { if (on || !document.hidden) ask(); }, 4000);
    render();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
