// ==UserScript==
// @name         Anikoto Room Sync
// @namespace    https://github.com/YoruCAnime/Anime-site-scripts
// @version      1.1.0
// @description  Keeps everyone in an anikoto Watch2Gether room at the same spot: whoever pauses, plays or skips, everyone's video does the same. The host and every friend install it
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

  async function start() {
    shell = document.querySelector('.w2g-room-shell[data-id]');
    if (!shell) return;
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
