(function () {
  'use strict';
  var L = window.Logic, CFG = window.MATCH_LOGGER_CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  /* Links in our emails come back here with the outcome in the address. Read before the sign-in library sees it: a dead link would otherwise also sign this browser out. */
  var linkMsg = '', resetting = /[#&]access_token=/.test(location.hash) && /[#&]type=recovery/.test(location.hash);
  (function () {
    var q = new URLSearchParams(location.hash.slice(1)), bad = q.get('error_code') || q.get('error');
    if (!bad && !q.get('message')) return;
    linkMsg = !bad ? 'Confirmed. Now open the link in your other inbox too.' : bad === 'otp_expired' ? 'That link has expired or was already used. Try signing in, or press Forgot password.' : 'That link did not work. Try again.';
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
  })();
  var sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey);

  /* No preset descriptions: each account builds its own list as it logs. */
  var TAG_GROUPS = [];

  var DEFAULT_SETTINGS = {
    hotkeys: false, customTags: [], removedTags: [],
    keys: [['g', 'goal'], ['q', 'good chance'], ['w', 'good cross'], ['e', 'good press'], ['r', 'good block'],
      ['t', 'big mistake'], ['a', 'counter-press'], ['s', 'counter-attack'], ['d', 'corner'], ['f', 'free kick']]
      .map(function (k) { return { key: k[0], tag: k[1] }; })
  };

  /* ================= helpers ================= */
  function h(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'value') e.value = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return e;
  }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16);
    });
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  /* Every Undo in the app is this: the same box, 10 seconds, with a line running round it as the countdown.
     Give an anchor element to show it centred at the bottom of that panel instead of the bottom middle. */
  function toast(msg, actionLabel, action, anchor) {
    var t = $('toast'); t.textContent = ''; t.className = 'toast' + (actionLabel ? ' undo' : '');
    t.style.left = t.style.bottom = t.style.width = t.style.maxWidth = '';
    if (anchor) { var r = anchor.getBoundingClientRect(); t.style.left = (r.left + r.width / 2) + 'px'; t.style.bottom = '18px'; t.style.maxWidth = (r.width - 24) + 'px'; }
    else if (setOpen() && $('modalScrim').hidden) { var w = $('settings').offsetWidth; t.style.left = (window.innerWidth - w / 2) + 'px'; t.style.width = 'max-content'; t.style.maxWidth = (w - 32) + 'px'; if (sStack.length && sStack[sStack.length - 1].o.cls === 'gpage') t.style.bottom = '104px'; }  /* clear of Delete group; in the middle of the Settings panel */
    if (msg) t.appendChild(h('span', { text: msg }));
    if (actionLabel) {
      t.appendChild(h('button', { text: actionLabel, onclick: function () { t.hidden = true; action(); } }));
      var ns = 'http://www.w3.org/2000/svg', sv = document.createElementNS(ns, 'svg'), rc = document.createElementNS(ns, 'rect');
      sv.setAttribute('class', 'ring'); rc.setAttribute('rx', '8'); rc.setAttribute('pathLength', '100'); sv.appendChild(rc); t.appendChild(sv);
    }
    toast.dels = toast.grp = null; toast.line = false; toast.act = !!actionLabel;
    /* a message ends with the Settings page or window it was shown on */
    toast.page = !anchor && setOpen() && $('modalScrim').hidden ? sStack[sStack.length - 1] : null;
    toast.box = !$('modalScrim').hidden ? $('modal') : null;
    t.hidden = false; clearTimeout(toast.t);
    toast.t = setTimeout(function () { t.hidden = true; }, actionLabel ? 10000 : 3500);
  }
  function fmtDate(iso) {
    try { return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); } catch (e) { return ''; }
  }

  /* ================= state + local cache ================= */
  var S = { uid: null, email: '', profile: null, matches: [], matchId: null, events: [] };
  var APP_VERSION = 379;  /* whole-number build counter: bump by 1 on every push. Shown as build / 10 (59 = 5.9, 60 = 6.0, 100 = 10.0). */
  var ui = { teams: [], tones: [], flash: null, loading: {}, redo: {} };  /* selected filters: team indexes and 'pos'/'neg'; empty = all */
  var comp = { stamp: null, whoRef: null };

  function ck() { return 'ml:' + S.uid; }
  function readCache() {
    try { return JSON.parse(localStorage.getItem(ck())) || {}; } catch (e) { return {}; }
  }
  var cacheT;
  function writeCache() {
    clearTimeout(cacheT);
    cacheT = setTimeout(function () {
      try {
        var c = readCache(); c.events = c.events || {};
        c.profile = S.profile; c.matches = S.matches; c.matchId = S.matchId;
        if (S.matchId) c.events[S.matchId] = S.events;
        /* the server holds every log; the laptop only keeps the open match and anything from the last 24 hours, so a dropped connection mid-session loses nothing */
        var cutoff = Date.now() - 864e5, byId = {};
        S.matches.forEach(function (x) { byId[x.id] = x; });
        Object.keys(c.events).forEach(function (id) { var x = byId[id]; if (id !== S.matchId && (!x || Date.parse(x.created_at) < cutoff)) delete c.events[id]; });
        localStorage.setItem(ck(), JSON.stringify(c));
      } catch (e) { /* storage full or blocked */ }
    }, 120);
  }
  /* Rugby is hidden until its release: only the admin account sees it. To release it, return true here. */
  function rugbyOn() { return !!(readUsageCache() || {}).admin; }
  function noRugby(list) { return rugbyOn() ? list : list.filter(function (x) { return x.sport !== 'rugby'; }); }
  function settings() {
    var s = (S.profile && S.profile.settings) || {};
    return {
      theme: s.theme === 'light' || s.theme === 'dark' || s.theme === 'auto' ? s.theme : '',
      sport: s.sport === 'rugby' && rugbyOn() ? 'rugby' : 'football',  /* for new matches, and which groups and past matches are shown; each match and group keeps its own */
      hk: (s.hk && typeof s.hk === 'object') ? s.hk : {}, hkR: (s.hkR && typeof s.hkR === 'object') ? s.hkR : {},  /* R: the same for rugby */
      hotkeys: !!s.hotkeys,
      hkl: Array.isArray(s.hkl) ? s.hkl : null, hklR: Array.isArray(s.hklR) ? s.hklR : null,  /* the AP's hotkeys in order; null = the standard four */
      useHk: s.useHk !== false,
      keys: Array.isArray(s.keys) ? s.keys : clone(DEFAULT_SETTINGS.keys),
      customTags: Array.isArray(s.customTags) ? s.customTags : [],
      removedTags: Array.isArray(s.removedTags) ? s.removedTags : [],
      gnotes: typeof s.gnotes === 'string' ? s.gnotes : '',  /* general notes from the home screen */
      share: typeof s.share === 'string' ? s.share : '',  /* group last picked in New match */
      def: s.def && typeof s.def === 'object' ? s.def : {},  /* match defaults: {comp, et, pens, share, notes}; share is 'none', group ids, or empty for "as last time" */
      defR: s.defR && typeof s.defR === 'object' ? s.defR : {},
      tabs: Array.isArray(s.tabs) ? s.tabs : [],  /* order of the Past matches tabs */
      tut: !!s.tut  /* has seen the tutorial */
    };
  }
  /* The sport of a match, or without one the sport chosen in Settings. */
  function sportOf(m) { return m ? (m.sport || (m.score && m.score.r ? 'rugby' : 'football')) : settings().sport; }
  function isRugby(m) { return sportOf(m) === 'rugby'; }
  function ownKey(k, sport) { return sport === 'rugby' ? k + 'R' : k; }  /* hotkey names and match defaults are kept per sport */
  function own(k, sport) { return settings()[ownKey(k, sport || sportOf(match()))]; }
  function setOwn(k, v, sport) { var o = {}; o[ownKey(k, sport || sportOf(match()))] = v; setSettings(o); }
  /* Light until someone picks otherwise; Auto follows the device. */
  var darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  function themeChoice() { var t = S.profile && S.profile.settings && S.profile.settings.theme; return t === 'dark' || t === 'auto' ? t : 'light'; }
  function themeOf(c) { return c === 'auto' ? (darkQuery.matches ? 'dark' : 'light') : c; }
  function effTheme() { return themeOf(themeChoice()); }
  function applyTheme(choice) {
    var t = themeOf(choice);
    var tc = document.querySelector('meta[name=theme-color]'); if (tc) tc.content = t === 'light' ? '#f6f6f5' : '#191919';
    if (t === 'light') document.documentElement.setAttribute('data-theme', 'light'); else document.documentElement.removeAttribute('data-theme');
  }
  /* Phones: the timecode on the sign-in page opens this full-screen clock, for logging on paper. Always sideways: iOS lets no website turn the screen, so an upright page is turned instead (CSS). */
  /* A small surprise on the sign-in pages: the timecode runs while the mouse is over it and winds back to zero after. */
  function playTc(el) {
    var t = 0, on = false, from = 0, at = 0, raf = 0;
    function step() {
      var now = performance.now(), s = (now - at) / 1000; raf = 0;
      if (!el.offsetParent) { on = false; t = 0; }
      else if (on) t = from + s;
      else { var len = calm() ? 0 : Math.min(2, 0.4 + from * 0.5), p = len ? Math.min(1, s / len) : 1; t = from * Math.pow(1 - p, 3); if (p === 1 || t < 0.04) t = 0; }
      el.textContent = L.fmtTC(t);
      if (on || t) raf = requestAnimationFrame(step);
    }
    function go(o) { on = o; from = t; at = performance.now(); if (!raf) raf = requestAnimationFrame(step); }
    el.addEventListener('mouseenter', function () { go(true); }); el.addEventListener('mouseleave', function () { go(false); });
  }
  function openBigTc() {
    if (document.documentElement.classList.contains('bigon')) return;
    var meta = document.querySelector('meta[name=theme-color]'), was = meta && meta.content, root = document.documentElement, dark = root.getAttribute('data-theme') !== 'light', raf, lock = null, open = true;
    try { var kept = localStorage.getItem('ml:bigtc'); if (kept) dark = kept === 'dark'; } catch (e) {}
    if (document.activeElement) document.activeElement.blur();
    var clock = h('div', { class: 'bigt' }), mode = h('button', { type: 'button' }), box = h('div', { class: 'bigtc', role: 'dialog', 'aria-label': 'Timecode' }, h('div', { class: 'bigr' }, h('div', { class: 'bigb' }, mode, h('button', { type: 'button', 'aria-label': 'Exit', title: 'Exit', text: '\u00d7', class: 'bigx', onclick: close })), clock));
    var SUN = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>', MOON = '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>';
    function paint() {
      box.classList.toggle('dark', dark); root.style.background = document.body.style.background = dark ? '#000' : '#f6f6f5'; if (meta) meta.content = dark ? '#000000' : '#f6f6f5';
      mode.setAttribute('aria-label', dark ? 'Light mode' : 'Dark mode');
      mode.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (dark ? SUN : MOON) + '</svg>';
    }
    mode.addEventListener('click', function () { dark = !dark; try { localStorage.setItem('ml:bigtc', dark ? 'dark' : 'light'); } catch (e) {}
      /* iOS reads the colour for the strip with the clock and battery only when a full-screen layer appears. So this one is taken off for a moment, with the new colour already behind it, and put back. */
      box.remove(); paint(); requestAnimationFrame(function () { requestAnimationFrame(function () { if (open) document.body.appendChild(box); }); });
    });
    /* keeps the phone awake; the lock ends whenever the page is left, so it is asked for again on return */
    async function awake() {
      if (!open || document.hidden || !navigator.wakeLock) return;
      try { var l = await navigator.wakeLock.request('screen'); if (open) lock = l; else l.release(); } catch (e) { /* e.g. low power mode */ }
    }
    function run() { clock.textContent = L.fmtTC(L.todTC(Date.now(), tcOff / 60)); raf = requestAnimationFrame(run); }
    function close() {
      if (!open) return; open = false; document.removeEventListener('visibilitychange', awake); if (lock) lock.release().catch(function () {});
      root.classList.remove('bigon'); fadeOut(box, 200, function () { cancelAnimationFrame(raf); box.remove(); }); root.style.background = document.body.style.background = ''; if (meta) meta.content = was;
    }
    document.addEventListener('visibilitychange', awake); root.classList.add('bigon'); paint(); document.body.appendChild(box); run(); awake();
    /* only the digits and buttons: the background has to be there at once, iOS takes the colour behind the clock and battery from it */
    if (clock.animate && !calm()) { clock.animate([{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: 350, easing: GLIDE }); fadeIn(box.querySelector('.bigb'), 350); }
  }
  function chooseTheme(t) { try { localStorage.setItem('ml:theme', t); } catch (e) {} applyTheme(t); }
  function syncTheme() {
    var t = S.profile && S.profile.settings && S.profile.settings.theme;
    if (t === 'light' || t === 'dark' || t === 'auto') chooseTheme(t);
    else { try { localStorage.removeItem('ml:theme'); } catch (e) {} applyTheme('light'); }
  }
  /* on Auto, change with the device there and then */
  if (darkQuery.addEventListener) darkQuery.addEventListener('change', function () { if (themeChoice() === 'auto') applyTheme('auto'); });
  function setSettings(patch) {
    var s = Object.assign(settings(), patch);
    S.profile.settings = s;
    queue('profiles', 'up', S.profile.id, { id: S.profile.id, display_name: S.profile.display_name, settings: s, updated_at: new Date().toISOString() });
    writeCache();
  }
  function match() { return S.matches.filter(function (m) { return m.id === S.matchId; })[0] || null; }
  function teams(past) {
    var m = past || match();
    if (!m) return [{ name: 'Home', players: [] }, { name: 'Away', players: [] }];
    var lu = Array.isArray(m.lineups) ? m.lineups : [];
    return [0, 1].map(function (i) { return { name: i ? m.away : m.home, formation: (lu[i] && lu[i].formation) || '', players: (lu[i] && lu[i].players) || [], subs: (lu[i] && lu[i].subs) || [] }; });
  }
  function saveMatch(m) {
    m.updated_at = new Date().toISOString();
    queue('matches', 'up', m.id, { id: m.id, user_id: S.uid, home: m.home, away: m.away, competition: m.competition || '', sport: sportOf(m), has_et: !!m.has_et, has_pens: !!m.has_pens, tc_offset_min: m.tc_offset_min || 0, ended_at: m.ended_at || null, score: m.score || { h: 0, a: 0 }, lineups: m.lineups, periods: m.periods, notes: m.notes || '', group_ids: m.group_ids || [], share_notes: !!m.share_notes, created_at: m.created_at, updated_at: m.updated_at });
    writeCache();
  }

  /* ================= outbox: saves survive a dropped connection ================= */
  var outbox = [], flushing = false, retryT, blockedAt = 0;
  function obKey() { return 'ml:' + S.uid + ':outbox'; }
  function loadOutbox() { try { outbox = JSON.parse(localStorage.getItem(obKey())) || []; } catch (e) { outbox = []; } }
  function saveOutbox() { try { localStorage.setItem(obKey(), JSON.stringify(outbox)); } catch (e) { /* ignore */ } }
  function queue(table, op, id, row) {
    outbox = outbox.filter(function (o) { return !(o.t === table && o.id === id); });
    outbox.push({ t: table, op: op, id: id, row: row || null });
    saveOutbox(); setSync(); flush();
  }
  var syncT = null;
  function setSync(offline) {
    var d = $('sync');
    /* a normal save takes a fraction of a second; only show the amber dot if it is still waiting after 2s */
    clearTimeout(syncT);
    if (!offline && outbox.length && !d.classList.contains('pending')) {
      d.className = 'sync';
      syncT = setTimeout(function () { if (outbox.length && !d.classList.contains('offline')) d.className = 'sync pending'; }, 2000);
    } else d.className = 'sync' + (offline ? ' offline' : outbox.length ? ' pending' : '');
    d.title = offline ? 'Offline: saved on this laptop, will upload when back online' : outbox.length ? 'Saving' : 'Saved';
  }
  function retryable(res) {
    if (!res) return true;
    var s = res.status;
    if (!s || s >= 500 || s === 401 || s === 408 || s === 429) return true;
    return /fetch|network|timeout/i.test((res.error && res.error.message) || '');
  }
  /* One device logs a live match at a time. It reports in every 30s; after 2 quiet minutes another device may resume the match.
     A match is only saved while this device is known to still have it: a check in the last 90s, or a fresh one now. Log rows always upload. */
  var DEV = (function () { var d; try { d = localStorage.getItem('ml:device'); } catch (e) {} if (!d) { d = uuid(); try { localStorage.setItem('ml:device', d); } catch (e) {} } return d; })();
  var lease = { id: null, at: 0 };
  async function pingMatch(id) {
    var t = Date.now(), r = await sb.rpc('match_ping', { mid: id, dev: DEV });
    if (!r.error && r.data && r.data.s === 'ok') lease = { id: id, at: t };
    return r;
  }
  function lostMatch(o, d) { return !!d && (d.s === 'taken' || d.s === 'ended' && d.other && o.op === 'up' && (!o.row.ended_at || Date.parse(o.row.updated_at) < Date.parse(d.u))); }
  async function flush() {
    if (flushing || !S.uid) return;
    flushing = true; clearTimeout(retryT);
    try {
      while (outbox.length) {
        var o = outbox[0], res;
        try {
          if (o.t === 'matches' && !(lease.id === o.id && Date.now() - lease.at < 90000)) {
            var own = await pingMatch(o.id);
            if (own.error && retryable(own)) { setSync(true); retryT = setTimeout(flush, 4000); return; }
            if (lostMatch(o, own.data)) { takenOver(o.id); continue; }
          }
          if (o.op === 'del') res = await sb.from(o.t).delete().eq('id', o.id);
          else res = await sb.from(o.t).upsert(o.row);
        } catch (err) { res = { error: err, status: 0 }; }
        if (res.error && /active_elsewhere|no_sessions/.test(res.error.message || '')) {
          /* nothing is thrown away: the logs wait on this laptop until the other match is ended or a pack is bought */
          setSync(true); retryT = setTimeout(flush, 15000);
          if (!overlayOpen() && Date.now() - blockedAt > 60000) { blockedAt = Date.now(); if (/no_sessions/.test(res.error.message)) { fetchUsage(); noSessions(); } else openGuard(flush); }
          return;
        }
        if (res.error) {
          if (retryable(res)) { setSync(true); retryT = setTimeout(flush, 4000); return; }
          console.warn('Not saved:', res.error.message); toast('One change could not be saved. Check your last entries.');
        }
        /* only what was just sent comes off the list: a newer version added meanwhile stays and goes next */
        var at = outbox.indexOf(o); if (at >= 0) outbox.splice(at, 1); saveOutbox();
      }
      setSync();
    } finally { flushing = false; }
  }
  window.addEventListener('online', flush);

  /* ================= auth ================= */
  /* Set in the page head: tablets log in full, phones only look at past matches, share and manage groups. */
  var TOUCH = document.documentElement.classList.contains('touch'), PHONE = document.documentElement.classList.contains('phone');
  var keyFit = function () {};
  /* Ready to type at once with a real keyboard. On a touch screen that would bring the keyboard up unasked, so the field waits for a tap. */
  function ready(el, all) { if (TOUCH || !el) return; el.focus({ preventScroll: true }); if (all) el.select(); }
  if (TOUCH) (function () {
    var root = document.documentElement, v = window.visualViewport, full = {}, nudged = 0;
    /* iPhone home-screen app: after its browser sheet or the keyboard closes, iOS can keep reporting the shorter screen. The tallest height seen at this width is the real one. */
    var home = PHONE && (navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches);
    function nudge() {
      if (Date.now() - nudged < 1000) return; nudged = Date.now();
      var meta = document.querySelector('meta[name=viewport]'), was = meta.content; meta.content = was + ', viewport-fit=auto'; setTimeout(function () { meta.content = was; }, 60);  /* same meaning, makes iOS measure again */
    }
    function real(x) {
      var a = document.activeElement, w = window.innerWidth; if (!home || a && /INPUT|TEXTAREA/.test(a.tagName)) return x;
      if (x >= (full[w] || 0)) return full[w] = x;
      nudge(); return full[w];
    }
    var wide = window.innerWidth;
    function field() { var a = document.activeElement; return a && /INPUT|TEXTAREA/.test(a.tagName) && !/checkbox|radio|range|date|button/.test(a.type) ? a : null; }
    function boxOf(a) { return a && (a.closest('.scrim>*') || a.closest('#auth>*')); }
    function fit() {
      root.classList.toggle('narrow', window.innerWidth < 960);
      if (!v || v.scale > 1.05) return;
      var a = field(), inBox = boxOf(a), turned = wide !== window.innerWidth; wide = window.innerWidth;
      /* never while typing in a pop-up: undoing iOS's own scroll halfway through its slide drops the whole page for a moment */
      if (window.scrollY && !inBox) window.scrollTo(0, 0);
      if (inBox && turned) { a.blur(); inBox = null; }
      if (!inBox) root.style.setProperty('--vvh', Math.round(real(v.height)) + 'px');  /* what the on-screen keyboard leaves free, for the log screen */
      lift();
    }
    /* A keyboard never changes the size of a pop-up. The pop-up moves up just far enough to show the field, together with the keyboard, and back down after it. */
    var up = 0, moved = [], pad = null, guess = 0;
    function kbHeight() { var n = 0; try { n = Number(localStorage.getItem('ml:kb:' + wide)); } catch (e) {} return n || Math.round(window.innerHeight * .5); }
    function shown(b) { return parseFloat((getComputedStyle(b).translate || '').split(' ')[1]) || 0; }
    function put(boxes, y) {
      boxes = boxes.concat(moved.filter(function (b) { return boxes.indexOf(b) < 0; }));
      var from = boxes.map(function (b) { var t = shown(b); if (b._up) b._up.cancel(); b.style.translate = y ? '0 ' + -y + 'px' : ''; return t; });
      moved = y ? boxes : []; up = y;
      if (!calm()) (function () { boxes.forEach(function (b, i) { if (b.animate && b.isConnected && Math.abs(from[i] + y) > 1) b._up = b.animate([{ translate: '0 ' + from[i] + 'px' }, { translate: '0 ' + -y + 'px' }], { duration: 280, easing: 'cubic-bezier(.2,.7,.3,1)' }); }); })();
    }
    function unpad() { if (!pad) return; pad.el.style.paddingBottom = pad.was; pad.box.style.height = pad.h; pad.held.forEach(function (x) { x[0].style.minHeight = x[1]; }); pad = null; }
    function boxes(box) { return [box]; }
    function lift() {
      var a = field(), box = boxOf(a); if (!v || v.scale > 1.05) return;
      if (!box) { if (up) put([], 0); unpad(); return; }
      if (tapping || Date.now() < trust) return;
      if (window.scrollY || v.offsetTop > 1) {  /* iOS has moved the page to the field itself, from where the pop-up was at the tap */
        if (upTap != null && up !== upTap) { unpad(); put(boxes(box), upTap); } upTap = null; return;
      }
      var full = parseFloat(root.style.getPropertyValue('--vvh')) || window.innerHeight, open = full - v.height > 150;
      if (open) { guess = 0; try { localStorage.setItem('ml:kb:' + wide, Math.round(full - v.height)); } catch (e) {} }
      var end = v.offsetTop + (!open && Date.now() < guess ? full - kbHeight() : v.height);
      /* where things are without the slide that may still be running */
      var now = moved.indexOf(box) >= 0 ? up : 0, late = shown(box) + now, r = a.getBoundingClientRect(), sc = a.parentNode;
      var need = Math.ceil(r.bottom - late + now + 16 - end), max = box.getBoundingClientRect().top - late + now - 8;
      while (sc && sc !== box.parentNode && !/auto|scroll/.test(getComputedStyle(sc).overflowY)) sc = sc.parentNode;
      if (sc === box.parentNode) sc = null;
      var y = Math.max(0, sc ? Math.min(need, Math.max(0, max)) : need > max ? Math.max(max, need - 12) : need), rest = need - y;
      if (y !== now) put(boxes(box), y);
      if (sc && rest > 0) {  /* the title stays on screen: the rest of the way the contents scroll */
        if (!pad || pad.el !== sc) { unpad(); pad = { el: sc, was: sc.style.paddingBottom, box: box, h: box.style.height, held: [] }; box.style.height = box.offsetHeight + 'px'; for (var q = a; q !== sc; q = q.parentNode) pad.held.push([q, q.style.minHeight, q.offsetHeight]); pad.held.forEach(function (x) { x[0].style.minHeight = x[2] + 'px'; }); }
        var to = sc.scrollTop + rest, more = function (n) { sc.style.paddingBottom = parseFloat(getComputedStyle(sc).paddingBottom) + n + 'px'; };
        for (var k = 0; k < 3 && sc.scrollHeight - sc.clientHeight < to; k++) more(to - sc.scrollHeight + sc.clientHeight);
        sc.scrollTop = to;
      }
    }
    keyFit = lift;
    /* iOS scrolls the whole page to centre a field that gets the keyboard, needed or not. A field that is far above the screen while it is
       being selected gives it nothing to scroll to, so a tap selects the field that way and it is back before anything is drawn. */
    var tapping = false, trust = 0, from = null, upTap = null;
    document.addEventListener('touchstart', function (e) { var t = e.touches.length === 1 && e.touches[0]; from = t ? [t.clientX, t.clientY, Date.now()] : null; }, { passive: true });
    document.addEventListener('touchend', function (e) {
      var el = e.target, t = e.changedTouches[0], f = from; from = null;
      if (!f || !e.cancelable || Math.abs(t.clientX - f[0]) > 8 || Math.abs(t.clientY - f[1]) > 8 || Date.now() - f[2] > 450) return;
      if (!/^(INPUT|TEXTAREA)$/.test(el.tagName) || /checkbox|radio|range|date|button|file/.test(el.type) || el.disabled || el.readOnly || el === document.activeElement) return;
      if (!boxOf(el) && el.value) return;  /* on the log screen a tap in a text also places the cursor */
      e.preventDefault(); tapping = true; upTap = up; var was = el.style.transform; el.style.transform = 'translateY(-2000px)';
      el.focus({ preventScroll: true }); try { el.setSelectionRange(el.value.length, el.value.length); } catch (x) {}
      requestAnimationFrame(function () { el.style.transform = was; tapping = false; trust = 0; guess = PHONE ? Date.now() + 700 : 0; lift(); if (guess) setTimeout(lift, 750); });
    }, { passive: false });
    /* selected in another way, such as the arrows above the keyboard: iOS goes first */
    document.addEventListener('focusin', function () { if (tapping || !field()) return; upTap = null; trust = Date.now() + 500; setTimeout(lift, 520); });
    document.addEventListener('focusout', function () { setTimeout(lift, 60); setTimeout(fit, 600); });
    /* the return key puts the keyboard away where it has nothing else to do */
    document.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.defaultPrevented && e.target.tagName === 'INPUT' && !e.target.form && e.target.closest('.scrim')) e.target.blur(); });
    fit(); window.addEventListener('resize', fit);
    var later = function () { if (!document.hidden) [0, 350, 1000].forEach(function (t) { setTimeout(fit, t); }); };
    /* no pinch or double-tap zoom: iOS does not always follow the viewport tag */
    ['gesturestart', 'gesturechange'].forEach(function (n) { document.addEventListener(n, function (e) { e.preventDefault(); }, { passive: false }); });
    document.addEventListener('touchmove', function (e) { if (e.touches.length > 1 && e.cancelable) e.preventDefault(); }, { passive: false });
    document.addEventListener('visibilitychange', later); window.addEventListener('pageshow', later); window.addEventListener('focus', later); if (v) { v.addEventListener('resize', fit); v.addEventListener('scroll', fit); }
    $('nFoot').textContent = 'Close notes'; $('nFoot').addEventListener('click', function () { closeNotes(); });
  })();
  var authMode = 'in';
  /* Off until launch: switches sign-up from access codes to email confirmation and promo codes. */
  var PAID = !!window.PAID_SIGNUP, PROMO = !!window.PROMO_CODES;  /* the promo code box is off for now */
  /* The link in an invite email opens sign-up with the address filled in; an open invite stands in for the access code. */
  function mailFromUrl() {
    var m = /^#join=([^&]{3,400})$/.exec(location.hash); if (!m) return '';
    try { history.replaceState(null, '', location.pathname + location.search); m = decodeURIComponent(m[1]); } catch (e) { return ''; }
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(m) ? m : '';
  }
  var joinMail = mailFromUrl();
  /* A group link is remembered through sign-up, which may finish in another tab, for up to 7 days. */
  function linkFromUrl() {
    var m = /^#group=([0-9a-f]{32})$/.exec(location.hash); if (!m) return false;
    try { history.replaceState(null, '', location.pathname + location.search); localStorage.setItem('ml:join', JSON.stringify({ t: m[1], at: Date.now() })); } catch (e) {}
    return true;
  }
  function linkToken() { try { var j = JSON.parse(localStorage.getItem('ml:join')); return j && Date.now() - j.at < 7 * 864e5 ? j.t : ''; } catch (e) { return ''; } }
  function dropLink() { try { localStorage.removeItem('ml:join'); } catch (e) {} }
  /* A friend's link: kept for 30 days and sent along with sign-up. The server decides whether it counts. */
  function refFromUrl() {
    var m = /^#ref=([0-9a-f]{12})$/.exec(location.hash); if (!m) return false;
    try { history.replaceState(null, '', location.pathname + location.search); localStorage.setItem('ml:ref', JSON.stringify({ t: m[1], at: Date.now() })); } catch (e) {}
    return true;
  }
  function refToken() { try { var j = JSON.parse(localStorage.getItem('ml:ref')); return j && Date.now() - j.at < 30 * 864e5 ? j.t : ''; } catch (e) { return ''; } }
  function dropRef() { try { localStorage.removeItem('ml:ref'); } catch (e) {} }
  var refOpened = refFromUrl(); if (refOpened) authMode = 'up';
  if (linkFromUrl()) authMode = 'up';
  if (joinMail) { authMode = 'up'; $('aEmail').value = joinMail; }
  /* dir 0: the same form with more or fewer boxes, so what stays glides to its place and what is new fades in. dir 1 or -1: another page, forward or back. */
  function authMove(dir, change) {
    var box = function () { return $('authForm').hidden ? $('inbox') : $('authForm'); }, seen = function (b) { return Array.prototype.filter.call(b.children, function (c) { return !c.hidden && c.offsetParent; }); };
    var a = box(), was = new Map(), logo = a.querySelector('.brand').getBoundingClientRect().top; seen(a).forEach(function (c) { was.set(c, c.getBoundingClientRect().top); });
    change(); var b = box(); if (!b.animate || calm()) return;
    seen(b).forEach(function (c) {
      var isLogo = c.classList.contains('brand'), from = isLogo ? logo : a === b ? was.get(c) : null, o = { duration: dir ? 350 : 300, easing: GLIDE }, dy = from == null ? 0 : from - c.getBoundingClientRect().top;
      if (dir && !isLogo) slideIn(c, dir * 24);
      else if (from == null) c.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
      else if (Math.abs(dy) > .5) c.animate([{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }], o);
    });
  }
  function renderAuth() {
    var up = authMode === 'up', ask = authMode === 'forgot', set = authMode === 'reset';
    $('emailRow').hidden = set; $('passRow').hidden = ask; $('aForgot').hidden = authMode !== 'in'; $('passLabel').textContent = set ? 'New password' : 'Password';
    $('authForm').hidden = false; $('inbox').hidden = true;
    $('codeRow').hidden = !up || (PAID ? !PROMO : !!(joinMail || linkToken())); $('nameRow').hidden = !up; $('authTerms').hidden = !(up && PAID); $('authRef').hidden = !(up && refToken());
    if (PAID) $('codeLabel').textContent = 'Promo code (optional)';
    $('authGo').textContent = up ? 'Create account' : ask ? 'Send link' : set ? 'Save password' : 'Sign in';
    $('aPass').autocomplete = up || set ? 'new-password' : 'current-password';
    var sw = $('authSwitch'); sw.textContent = '';
    if (set) return;
    if (ask) { sw.appendChild(h('button', { type: 'button', text: 'Back to sign in', onclick: function () { authMove(-1, function () { authMode = 'in'; $('authErr').textContent = ''; renderAuth(); }); } })); return; }
    sw.appendChild(document.createTextNode(up ? 'Have an account? ' : 'New user? '));
    sw.appendChild(h('button', { type: 'button', text: up ? 'Sign in' : 'Create an account', onclick: function () { authMove(0, function () { authMode = up ? 'in' : 'up'; $('authErr').textContent = ''; renderAuth(); }); } }));
  }
  function mailBack() { return location.origin + location.pathname; }
  function sendReset(email) { return sb.auth.resetPasswordForEmail(email, { redirectTo: mailBack() }); }
  /* After sign-up: the account works once the link in the email is clicked. The same page follows a forgotten password. */
  function showInbox(email, reset) {
    $('inboxFor').textContent = reset ? 'to choose a new password.' : 'to finish creating your account.';
    authMove(1, function () { $('authForm').hidden = true; $('inbox').hidden = false; $('inboxTo').textContent = email; $('inboxMsg').textContent = ''; });
    $('inboxBack').onclick = function () { authMove(-1, function () { authMode = 'in'; renderAuth(); }); $('aPass').value = ''; };
    var b = $('inboxAgain'); b.disabled = false;
    b.onclick = async function () {
      b.disabled = true;
      var r = reset ? await sendReset(email) : await sb.auth.resend({ type: 'signup', email: email, options: { emailRedirectTo: mailBack() } });
      $('inboxMsg').textContent = r.error ? 'Could not send. Try again in a minute.' : 'Sent again';
      setTimeout(function () { b.disabled = false; }, 60000);
    };
  }
  var PASS_SHORT = 'Use at least 6 characters for the password.';
  function mailOk(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e); }
  /* The server's own wording is written for developers. */
  function authWhy(e) {
    var m = (e && e.message) || '', c = (e && e.code) || '';
    return /rate_limit/.test(c) || /rate limit|only request this/i.test(m) ? 'Too many tries. Wait a minute and try again.' : c === 'same_password' || /different from the old/i.test(m) ? 'That is already your password.'
      : c === 'email_exists' || /already.*registered/i.test(m) ? 'Another account uses that email.' : c === 'weak_password' ? PASS_SHORT : /fetch|network|timeout/i.test(m) ? 'Check your connection and try again.' : /email/i.test(c + m) && /invalid|valid/i.test(c + m) ? 'Invalid email' : 'That did not work. Try again.';
  }
  async function submitAuth(e) {
    e.preventDefault();
    var email = $('aEmail').value.trim(), pass = $('aPass').value, err = $('authErr'), go = $('authGo');
    err.textContent = '';
    if (authMode === 'forgot') {
      if (!mailOk(email)) { err.textContent = 'Enter your email.'; return; }
      go.disabled = true;
      try { var f = await sendReset(email); if (f.error) err.textContent = authWhy(f.error); else showInbox(email, true); } catch (x) { err.textContent = authWhy(x); } finally { go.disabled = false; }
      return;
    }
    if (authMode === 'reset') {
      if (pass.length < 6) { err.textContent = PASS_SHORT; return; }
      go.disabled = true;
      try {
        var n = await sb.auth.updateUser({ password: pass }); if (n.error) { err.textContent = authWhy(n.error); return; }
        resetting = false; authMode = 'in'; $('aPass').value = ''; var now = await sb.auth.getSession(); onSession(now.data.session); toast('Password changed');
      } catch (x) { err.textContent = authWhy(x); } finally { go.disabled = false; }
      return;
    }
    if (!email || !pass) { err.textContent = 'Enter your email and password.'; return; }
    go.disabled = true;
    try {
      if (authMode === 'up') {
        var first = $('aFirst').value.trim(), last = $('aLast').value.trim();
        if (!first || !last) { err.textContent = 'Enter your first and last name.'; return; }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { err.textContent = 'Invalid email'; return; }
        var code = PAID && !PROMO ? '' : $('aCode').value.trim().toUpperCase();
        if (!code && !PAID && !joinMail && !linkToken()) { err.textContent = 'Enter your access code.'; return; }
        if (pass.length < 6) { err.textContent = PASS_SHORT; return; }
        var r = await sb.auth.signUp({ email: email, password: pass, options: { data: { access_code: PAID ? undefined : code, promo_code: PAID ? code : undefined, join_token: linkToken() || undefined, ref_code: refToken() || undefined, display_name: first + ' ' + last }, emailRedirectTo: location.origin + location.pathname } });
        if (r.error && (joinMail || linkToken()) && !PAID && /database error|access_code/i.test(r.error.message)) { var viaLink = !joinMail; joinMail = ''; dropLink(); renderAuth(); err.textContent = viaLink ? 'That link no longer works. Enter an access code.' : 'No open invite for this email. Enter an access code.'; $('aCode').focus(); return; }
        if (r.error) { err.textContent = /database error|access_code/i.test(r.error.message) ? (PAID ? (code ? 'Invalid promo code' : 'Could not create the account. Try again.') : 'Invalid access code') : /email/i.test(r.error.message) && /valid|format/i.test(r.error.message) ? 'Invalid email' : authWhy(r.error); return; }
        if (!r.data.session) {
          if (r.data.user && r.data.user.identities && !r.data.user.identities.length) { err.textContent = 'An account with this email already exists.'; return; }
          refOpened = false;
          var now = await sb.auth.signInWithPassword({ email: email, password: pass });  /* straight in while accounts need no confirmation; refused otherwise */
          if (now.error) showInbox(email); return;
        }
      } else {
        var r2 = await sb.auth.signInWithPassword({ email: email, password: pass });
        if (r2.error && /not confirmed/i.test(r2.error.message)) { showInbox(email); return; }
        if (r2.error) { err.style.color = ''; err.textContent = r2.error.message === 'Invalid login credentials' ? 'Wrong email or password.' : authWhy(r2.error); }
      }
    } catch (x) { err.textContent = authWhy(x); } finally { go.disabled = false; }
  }

  /* Signs out this browser only. If the server refuses (the login was already ended elsewhere) or is out of reach, the saved login is cleared here anyway. */
  async function signOut() {
    var r; try { r = await sb.auth.signOut({ scope: 'local' }); } catch (e) { r = { error: e }; }
    if (!r || !r.error) return;
    try { Object.keys(localStorage).forEach(function (k) { if (/^sb-.+-auth-token/.test(k)) localStorage.removeItem(k); }); } catch (e) {}
    if (navigator.onLine) location.reload(); else onSession(null);  /* offline the page could not load again */
  }
  /* Signing out by hand: what is still waiting is uploaded first, then the matches and notes leave this browser. go: runs just before the sign-in page shows. */
  async function leave(btn, go) {
    if (btn) { btn.disabled = true; btn.textContent = 'Signing out\u2026'; }
    if (notesOpen()) closeNotes();
    flush();
    for (var i = 0; i < 60 && outbox.length && (flushing || i < 2); i++) await new Promise(function (r) { setTimeout(r, 100); });
    if (btn) { btn.disabled = false; btn.textContent = btn.dataset.t || 'Sign out'; }
    if (!outbox.length) return forget(true, go);
    var n = outbox.length;
    openPage(n === 1 ? '1 change hasn\u2019t been saved yet' : n + ' changes haven\u2019t been saved yet', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'Connect to the internet to save ' + (n === 1 ? 'it' : 'them') + ' before you sign out.' })),
      [h('button', { class: 'btn', text: 'Sign out anyway', onclick: function () { forget(!outbox.length, go); } }), $('settingsScrim').hidden ? h('button', { class: 'btn primary', text: 'Stay signed in', onclick: closeModal }) : null]);
  }
  /* saved: everything is on the server, so this browser's copy goes. Otherwise it stays here and uploads at the next sign-in. */
  async function forget(saved, go) {
    var id = S.uid, live = S.matchId;
    if (!saved) { writeCache(); await new Promise(function (r) { setTimeout(r, 200); }); }
    clearTimeout(cacheT); clearTimeout(notesT); clearTimeout(retryT);
    if (saved && SCAN) scanDb(function (s) { return s.clear(); });
    if (saved) try {
      ['ml:groups:' + id, usageKey(), obKey(), ck()].forEach(function (k) { localStorage.removeItem(k); });
      if (live) localStorage.setItem(ck(), JSON.stringify({ matchId: live }));  /* only which match was open, so signing in again goes back to it */
    } catch (e) {}
    S.uid = null; S.matches = []; S.events = []; S.matchId = null; outbox = []; groups = []; grpLogs = {}; evMem = {}; evLoading = {}; idle = [];
    closeAll(); $('settingsScrim').hidden = true; $('aPass').value = ''; $('aEmail').value = ''; authMode = 'in';
    if (go) go();
    await signOut();
  }
  async function onSession(session) {
    if (session && resetting) { authMode = 'reset'; $('app').hidden = true; $('auth').hidden = false; renderAuth(); ready($('aPass')); return; }
    if (session && S.uid === session.user.id) S.email = session.user.email || S.email;
    if (linkMsg) { var said = linkMsg; linkMsg = ''; if (session || /^Confirmed/.test(said)) toast(session ? said.split('. Try')[0] : said); else setTimeout(function () { $('authErr').textContent = said; }, 0); }
    if (!session) {
      var left = !$('app').hidden; S.uid = null; document.title = 'Timecode'; $('app').hidden = true; $('auth').hidden = false; renderAuth(); if (left) { closeAll(); $('settingsScrim').hidden = true; fadeIn($('auth'), 250); } ready($(authMode === 'up' ? 'aFirst' : 'aEmail'));
      return;
    }
    if (S.uid === session.user.id) return;
    S.uid = session.user.id; S.email = session.user.email || ''; homeTab = 'mine'; grpQ = ''; grpLogs = {}; groups = readGroups(); sentTo = {}; grpBack = null;
    if (!$('auth').hidden) fadeIn($('app'), 250); $('auth').hidden = true; $('app').hidden = false;
    loadOutbox();
    var c = readCache();
    S.profile = c.profile || { id: S.uid, display_name: '', settings: {} };
    syncTheme();
    S.matches = c.matches || [];
    /* Only a match that is still being logged can be the open one. A finished match goes back to the start screen (review it from Settings > Past matches). */
    S.matchId = liveMatchId(c.matchId) || (PHONE || 'matchId' in c ? null : ((S.matches.filter(function (m) { return !m.ended_at; })[0] || {}).id || null));
    S.events = (c.events && c.events[S.matchId]) || [];
    renderAll(); $('who').focus();
    fetchUsage(); paidReturn();
    flush();
    await pull(); if (S.uid !== session.user.id) return;
    if (!match() && !PHONE && c.matchId && !c.matches && liveMatchId(c.matchId)) switchMatch(c.matchId);
    if (match()) beat(); else fetchIdle();
    S.metaLink = !settings().tut && session.user.user_metadata && session.user.user_metadata.join_token || '';
    try { if (S.metaLink && localStorage.getItem('ml:joined') === S.metaLink) S.metaLink = ''; } catch (e) {}
    await fetchGroups(); await checkLink(); await fetchShared();
    if (S.uid === session.user.id && !settings().tut && !match() && !PHONE) { if ($('modalScrim').hidden) openTutorial(true); else tutAfter = true; }  /* an invite comes first */
  }

  /* ================= account: email, password, delete ================= */
  function openAccount() {
    sPage('account', 'Account', function () { return [
      sSect('Details', sRow('user', 'Name', (S.profile && S.profile.display_name) || '', changeName), sRow('mail', 'Email', S.email)),
      sSect('Security', sRow('lock', 'Change password', '', changePass)),
      sSect('Your data', sBusy('down', 'Download my data', 'Preparing\u2026', myData)),
      sSect('', sRow('trash', 'Delete account', '', dropAccount, 'red'))]; }, { sig: function () { return (S.profile && S.profile.display_name) || ''; } });
  }
  /* The name others see in groups and on shared logs. */
  function changeName() {
    var now = ((S.profile && S.profile.display_name) || '').trim(), cutAt = now.lastIndexOf(' ');
    var first = h('input', { id: 'nmFirst', autocomplete: 'given-name', maxlength: '40', spellcheck: 'false', value: cutAt < 0 ? now : now.slice(0, cutAt) }), last = h('input', { id: 'nmLast', autocomplete: 'family-name', maxlength: '40', spellcheck: 'false', value: cutAt < 0 ? '' : now.slice(cutAt + 1) });
    var err = h('div', { class: 'err', role: 'alert' });
    sPage('name', 'Name', function () { return [h('form', { class: 'mb accf', id: 'nameForm', novalidate: true, onsubmit: function (e) {
      e.preventDefault(); var a = first.value.replace(/\s+/g, ' ').trim(), b = last.value.replace(/\s+/g, ' ').trim(); if (!a || !b) { err.textContent = 'Enter your first and last name.'; return; }
      S.profile.display_name = a + ' ' + b; setSettings({}); document.title = tabTitle(); renderAll(); openAccount(); toast('Name saved'); setTimeout(fetchGroups, 1500);
    } }, h('div', null, h('div', { class: 'label' }, h('label', { for: 'nmFirst', text: 'First name' })), first), h('div', null, h('div', { class: 'label' }, h('label', { for: 'nmLast', text: 'Last name' })), last), err),
      h('div', { class: 'sfoot' }, h('button', { class: 'btn primary', type: 'submit', form: 'nameForm', text: 'Save' }))]; });
    ready(first);
  }
  /* Everything stored for this account in one zip: the logs as a table, the notes as text, and all of it once more as JSON. */
  async function allRows(table) {
    var out = [];
    for (;;) { var r = await sb.from(table).select('*').eq('user_id', S.uid).order('created_at').order('id').range(out.length, out.length + 999); if (r.error) throw r.error; out = out.concat(r.data); if (r.data.length < 1000) return out; }
  }
  async function myData() {
    try {
      flush(); for (var i = 0; i < 40 && outbox.length; i++) await new Promise(function (r) { setTimeout(r, 100); });
      if (outbox.length) return 'Connect to the internet and try again';
      var got = await Promise.all([allRows('matches'), allRows('events'), sb.rpc('my_groups'), sb.rpc('my_shares')]), ms = got[0], ev = got[1], by = {};
      if (got[2].error || got[3].error) throw 0;
      ev.forEach(function (e) { (by[e.match_id] = by[e.match_id] || []).push(e); });
      var rows = [['Date', 'Competition', 'Home', 'Score', 'Away'].concat(CSV_HEAD)], notes = [], nl = '\r\n';
      ms.forEach(function (m) {
        var sc = L.scoreText(m.score), ns = parseNotes(m.notes);
        csvRows(m, by[m.id] || []).forEach(function (r) { rows.push([m.created_at.slice(0, 10), m.competition, m.home, sc, m.away].concat(r)); });
        if (ns.length) notes.push(m.home + ' ' + sc + ' ' + m.away + ', ' + longDate(m.created_at) + nl + ns.map(noteLine).join(nl));
      });
      var gen = parseNotes(settings().gnotes); if (gen.length) notes.unshift('General notes' + nl + gen.map(noteLine).join(nl));
      var all = { exported_at: new Date().toISOString(), account: { email: S.email, name: S.profile.display_name, settings: settings() }, matches: ms, log_entries: ev, groups: (got[2].data || []).map(function (g) { return { name: g.name, sport: sportOf(g), owner: !!g.owner, admin: !!g.admin }; }), shared_with: got[3].data || {} };
      saveFile(zipOf([['Logs.csv', csvText(rows)], ['Notes.txt', '\ufeff' + (notes.join(nl + nl) || 'No notes')], ['Everything.json', JSON.stringify(all, null, 2)]]), 'Timecode data ' + longDate(new Date().toISOString()) + '.zip');
      return null;
    } catch (e) { return 'Could not get your data. Check your connection.'; }
  }
  function noteLine(n) { return [n.tc == null ? '' : tcShort(n.tc), n.min || '', n.t].filter(Boolean).join('  '); }
  /* A plain zip without compression. */
  function zipOf(files) {
    var enc = new TextEncoder(), tab = [], parts = [], dir = [], at = 0, dirLen = 0, t = new Date(), day = (t.getFullYear() - 1980) << 9 | (t.getMonth() + 1) << 5 | t.getDate(), clock = t.getHours() << 11 | t.getMinutes() << 5 | t.getSeconds() >> 1;
    for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ c >>> 1 : c >>> 1; tab[n] = c >>> 0; }
    function head(sig, f, extra) {
      var b = new DataView(new ArrayBuffer(extra ? 46 : 30)), o = extra ? 6 : 4; b.setUint32(0, sig, true); if (extra) b.setUint16(4, 20, true);
      [20, 2048, 0, clock, day].forEach(function (v, i) { b.setUint16(o + i * 2, v, true); }); [f.crc, f.data.length, f.data.length].forEach(function (v, i) { b.setUint32(o + 10 + i * 4, v, true); }); b.setUint16(o + 22, f.name.length, true);
      if (extra) b.setUint32(42, f.at, true); return b.buffer;
    }
    files.forEach(function (x) {
      var f = { name: enc.encode(x[0]), data: enc.encode(x[1]), at: at }, crc = 0xFFFFFFFF; for (var i = 0; i < f.data.length; i++) crc = tab[(crc ^ f.data[i]) & 255] ^ crc >>> 8; f.crc = (crc ^ 0xFFFFFFFF) >>> 0;
      parts.push(head(0x04034b50, f), f.name, f.data); at += 30 + f.name.length + f.data.length; dir.push(head(0x02014b50, f, true), f.name); dirLen += 46 + f.name.length;
    });
    var end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, dirLen, true); end.setUint32(16, at, true);
    return new Blob(parts.concat(dir, end.buffer), { type: 'application/zip' });
  }
  /* Every change asks for the current password first. fields: [id, label, type, autocomplete]; run gets the values and returns an error text or nothing. */
  function accountForm(title, note, fields, word, danger, run, back) {
    var fid = 'accForm' + (back && back.depth || ''), err = h('div', { class: 'err', role: 'alert' }), inps = fields.map(function (f) { return h('input', { type: f[2], id: f[0], autocomplete: f[3], spellcheck: 'false' }); });
    var go = h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), type: 'submit', form: fid, text: word });
    var body = h('form', { class: 'mb accf', id: fid, novalidate: true, onsubmit: async function (e) {
      e.preventDefault(); if (go.disabled) return; err.textContent = '';
      var v = inps.map(function (i) { return i.type === 'email' ? i.value.trim().toLowerCase() : i.value; }), at = inps[0];
      go.disabled = true;
      try { err.textContent = await run(v) || ''; } catch (x) { err.textContent = authWhy(x); }
      go.disabled = false; if (err.textContent && at.isConnected) ready(at);
    } } );
    [].concat(note || []).forEach(function (t) { body.appendChild(h('p', { text: t })); });
    fields.forEach(function (f, i) { body.appendChild(h('div', null, h('div', { class: 'label' }, h('label', { for: f[0], text: f[1] })), inps[i])); });
    body.appendChild(err);
    openPage(title, body, [go], back || openAccount, null, fid === 'accForm' ? title : fid); ready(inps[0]);
  }
  async function wrongPass(p) {
    if (!p) return 'Enter your password.';
    var r = await sb.auth.signInWithPassword({ email: S.email, password: p });
    return !r.error ? '' : /invalid login|invalid_credentials/i.test(r.error.message + r.error.code) ? 'Wrong password.' : authWhy(r.error);
  }
  function changePass() {
    accountForm('Change password', '', [['acPass', 'Current password', 'password', 'current-password'], ['acNew', 'New password', 'password', 'new-password'], ['acNew2', 'Confirm new password', 'password', 'new-password']], 'Save', false, async function (v) {
      if (v[0] && v[1].length < 6) return PASS_SHORT;
      if (v[0] && v[1] !== v[2]) return 'The new passwords don\u2019t match.';
      var w = await wrongPass(v[0]); if (w) return w;
      var r = await sb.auth.updateUser({ password: v[1] }); if (r.error) return authWhy(r.error);
      openAccount(); toast('Password changed');
    });
  }
  function dropAccount() {
    var c0 = credits();
    if (c0 && c0.own && !c0.cancelling) {
      openPage('Cancel your plan first', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'Your ' + planOf(c0.plan).name + ' plan would go on renewing. Cancel it, then delete your account.' })), [h('button', { class: 'btn primary', text: 'Manage plan', onclick: function () { openManage(); } })], openAccount); return;
    }
    var own = groups.filter(function (g) { return g.owner && g.members.length > 1; }).map(function (g) { return g.name; }), cr = credits();
    var note = 'All your matches, logs and notes will be deleted, also for anyone you shared them with. ' +
      (own.length ? (own.length > 2 ? 'The ' + own.length + ' groups you own' : own.join(' and ')) + ' will be deleted for everyone. ' : '') +
      (cr && cr.own ? 'The rest of your ' + planOf(cr.plan).name + ' plan will be lost. ' : '') + 'This cannot be undone.';
    accountForm('Delete account', [note, 'Enter your password and we will email a 6\u2011digit code to ' + S.email + '. You need that code on the next page to delete your account.'], [['acPass', 'Password', 'password', 'current-password']], 'Send code', true, async function (v) {
      return await sendCode(v[0]) || dropCode(v[0]);
    }, openAccount);
  }
  /* The server checks the password and emails the code. Returns an error text or nothing. */
  async function sendCode(pass) {
    if (!pass) return 'Enter your password.';
    var r = await sb.functions.invoke('delete-code', { body: { password: pass } }), e = r.error ? 'failed' : r.data && r.data.error;
    return !e ? '' : e === 'wrong_password' ? 'Wrong password.' : e === 'wait' ? 'Wait a minute before asking for another code.' : e === 'limit' ? 'Too many codes today. Try again tomorrow.' : 'The code could not be sent. Try again.';
  }
  function dropCode(pass) {
    accountForm('Delete account', 'Enter the 6\u2011digit code we sent to ' + S.email + '. It works for 15 minutes.', [['acCode', 'Code', 'text', 'one-time-code']], 'Delete account', true, async function (v) {
      var code = v[0].replace(/\D/g, ''); if (code.length !== 6) return 'Enter the 6-digit code.';
      var r = await sb.rpc('delete_account_with_code', { code: code }); if (r.error) return authWhy(r.error);
      if (r.data === 'plan') return 'Cancel your plan first, in Settings.';
      if (r.data === 'wrong') return 'Wrong code.';
      if (r.data !== 'ok') return 'That code no longer works. Press Resend code.';
      var id = S.uid; clearTimeout(retryT); clearTimeout(cacheT); clearTimeout(notesT); outbox = []; S.uid = null; S.matches = []; S.events = []; S.matchId = null;
      try { Object.keys(localStorage).forEach(function (k) { if (k.indexOf('ml:') === 0 && k.indexOf(id) >= 0) localStorage.removeItem(k); }); } catch (e) {}
      if (SCAN) scanDb(function (s) { return s.clear(); });
      closeModal(); $('settingsScrim').hidden = true; await signOut(); toast('Account deleted');
    }, Object.assign(dropAccount, { depth: 3 }));
    var inp = $('acCode'); inp.inputMode = 'numeric'; inp.maxLength = 6; inp.classList.add('acode');
    inp.addEventListener('input', function () { inp.value = inp.value.replace(/\D/g, ''); });
    var again = h('button', { class: 'btn stay', type: 'button', text: 'Resend code', onclick: async function () { again.disabled = true; var e = await sendCode(pass); again.disabled = false; toast(e || 'New code sent'); } });
    win().querySelector('.sfoot').appendChild(again);
  }

  function pendingIds(table) {
    var up = {}, del = {};
    outbox.forEach(function (o) { if (o.t === table) (o.op === 'del' ? del : up)[o.id] = o; });
    return { up: up, del: del };
  }
  async function pull() {
    try {
      var p = await sb.from('profiles').select('*').eq('id', S.uid).maybeSingle();
      if (!p.error && p.data && !pendingIds('profiles').up[S.uid]) S.profile = p.data; syncTheme();
      var m = await sb.from('matches').select('*').order('created_at', { ascending: false });
      if (!m.error) {
        var pm = pendingIds('matches'), local = {};
        S.matches.forEach(function (x) { local[x.id] = x; });
        var list = m.data.filter(function (x) { return !pm.del[x.id]; }).map(function (x) { return pm.up[x.id] ? local[x.id] || x : x; });
        S.matches.forEach(function (x) { if (pm.up[x.id] && !list.some(function (y) { return y.id === x.id; })) list.unshift(x); });
        S.matches = list.sort(function (a, b) { return b.created_at.localeCompare(a.created_at); });
        if (S.matchId && !liveMatchId(S.matchId)) S.matchId = null;
      }
      await pullEvents();
      writeCache(); renderAll(); tick();
    } catch (e) { setSync(true); }
  }
  async function pullEvents() {
    if (!S.matchId) { S.events = []; return; }
    var id = S.matchId;
    var r = await sb.from('events').select('*').eq('match_id', id).order('created_at');
    if (r.error || id !== S.matchId) return;
    var pe = pendingIds('events'), local = {};
    S.events.forEach(function (x) { local[x.id] = x; });
    var list = r.data.filter(function (x) { return !pe.del[x.id]; }).map(function (x) { return pe.up[x.id] ? local[x.id] || x : x; });
    S.events.forEach(function (x) { if (pe.up[x.id] && !list.some(function (y) { return y.id === x.id; })) list.push(x); });
    S.events = list.sort(function (a, b) { return a.created_at.localeCompare(b.created_at); });
  }

  /* ================= matches ================= */
  function usageKey() { return 'ml:usage:' + S.uid; }
  function readUsageCache() { try { return JSON.parse(localStorage.getItem(usageKey())); } catch (e) { return null; } }
  function withSessions(a, n) { n = n || readUsageCache() || {}; return Object.assign(a, { used: n.used, limit: n.limit, bonus: n.bonus, scans_used: n.scans_used, scans_limit: n.scans_limit, resets: n.resets }); }
  var usageBad = false;  /* could not be loaded: the Usage page says so */
  async function fetchUsage() {
    var a = await loadUsage(), bad = sessLeft(a || readUsageCache()) == null; if (bad !== usageBad) { usageBad = bad; sRedraw(); } return a;
  }
  async function loadUsage() {
    try {
      var both = await Promise.all([sb.functions.invoke('admin-stats', { body: {} }), sb.rpc('my_sessions')]), r = both[0], n = both[1] && !both[1].error && both[1].data;
      if (r && r.data && r.data.ok) withSessions(r.data, n);  /* sessions: matches kicked off this month, the same for every account */
      if (r && !r.error && r.data && r.data.ok) { var was = (readUsageCache() || {}).admin; try { localStorage.setItem(usageKey(), JSON.stringify(r.data)); } catch (e) {} document.querySelectorAll('.scanb').forEach(function (b) { b.classList.toggle('locked', noScans()); }); if (was !== r.data.admin) { if (!match()) renderHome(); document.title = tabTitle(); } sRedraw(); return r.data; }
    } catch (e) { /* offline */ }
    return null;
  }
  function liveMatchId(id) { if (PHONE) return null; var m = id && S.matches.filter(function (x) { return x.id === id; })[0]; return m && !m.ended_at ? m.id : null; }
  function switchMatch(id) {
    if (S.matchId) { delete evMem[S.matchId]; delete evLoading[S.matchId]; } if (id) { delete evMem[id]; delete evLoading[id]; }
    S.matchId = id;
    var c = readCache();
    S.events = (c.events && c.events[id]) || [];
    clearComposer(); ui.teams = []; ui.tones = [];
    writeCache(); renderAll(); tick();
    pullEvents().then(function () { writeCache(); renderAll(); });
  }
  /* Competition defaults: [name, extra time, penalties]. The AP can change both per match. */
  var COMPETITIONS = [
    ['Premier League', 0, 0], ['Championship', 0, 0], ['League One', 0, 0], ['League Two', 0, 0],
    ['Scottish Premiership', 0, 0], ["Women's Super League", 0, 0],
    ['La Liga', 0, 0], ['Serie A', 0, 0], ['Bundesliga', 0, 0], ['Ligue 1', 0, 0],
    ['FA Cup', 1, 1], ['EFL Cup', 0, 1],
    ['Champions League', 0, 0], ['Europa League', 0, 0], ['Conference League', 0, 0],
    ['World Cup', 0, 0], ['Euros', 0, 0], ['Friendly', 0, 0], ['Other', 0, 0]
  ];
  /* Rugby union as shown in the UK (ITV, BBC, TNT Sports, Premier Sports, Sky Sports, S4C), 2026-27. Extra time is ticked by hand for a knockout match. */
  var RUGBY_COMPETITIONS = [
    ['Six Nations', 0, 0], ["Women's Six Nations", 0, 0], ['Under-20 Six Nations', 0, 0], ['Nations Championship', 0, 0],
    ['Gallagher PREM', 0, 0], ['PREM Rugby Cup', 0, 0], ["Premiership Women's Rugby", 0, 0], ['Champ Rugby', 0, 0],
    ['Champions Cup', 0, 0], ['Challenge Cup', 0, 0], ['United Rugby Championship', 0, 0], ['Top 14', 0, 0],
    ['Rugby World Cup', 0, 0], ["Women's Rugby World Cup", 0, 0], ['WXV', 0, 0], ['British & Irish Lions', 0, 0],
    ['The Rugby Championship', 0, 0], ['Super Rugby Pacific', 0, 0], ['Summer internationals', 0, 0], ['Autumn internationals', 0, 0],
    ['Varsity Match', 0, 0], ['BUCS Super Rugby', 0, 0], ['Barbarians', 0, 0], ['Friendly', 0, 0], ['Other', 0, 0]
  ];
  function compsOf(sport) { return sport === 'rugby' ? RUGBY_COMPETITIONS : COMPETITIONS; }
  /* ================= team colours ================= */
  /* One number per team (0 to 1) along a track: black, then every hue, then white. Stored as lineups[i].ct. */
  var HUE_MAX = 350, CT_LO = 0.1, CT_HI = 0.9, CT_L = 62, CT_S = 58;
  function ctColor(t) {
    t = Math.max(0, Math.min(1, t));
    if (t < CT_LO) return 'hsl(0,' + CT_S + '%,' + (CT_L * t / CT_LO).toFixed(1) + '%)';
    if (t > CT_HI) return 'hsl(' + HUE_MAX + ',' + CT_S + '%,' + (CT_L + (100 - CT_L) * (t - CT_HI) / (1 - CT_HI)).toFixed(1) + '%)';
    return 'hsl(' + ((t - CT_LO) / (CT_HI - CT_LO) * HUE_MAX).toFixed(1) + ',' + CT_S + '%,' + CT_L + '%)';
  }
  function ctFromHue(hue) { return CT_LO + hue / HUE_MAX * (CT_HI - CT_LO); }
  var DEF_CT = [ctFromHue(205), ctFromHue(348)];
  var CT_TRACK = (function () {
    var stops = [];
    for (var k = 0; k <= 40; k++) stops.push(ctColor(k / 40) + ' ' + (k * 2.5) + '%');
    return 'linear-gradient(to right,' + stops.join(',') + ')';
  })();
  function teamCt(m, i) { var t = m && m.lineups && m.lineups[i] && m.lineups[i].ct; return typeof t === 'number' ? t : DEF_CT[i]; }
  function applyColors() {
    var m = match(), st = document.documentElement.style;
    [0, 1].forEach(function (i) { var c = ctColor(teamCt(m, i)); st.setProperty(i ? '--away' : '--home', c); st.setProperty(i ? '--away-ink' : '--home-ink', inkFor(c)); });
  }
  /* white numbers on dark team colours, dark numbers on light ones */
  function inkFor(c) {
    var mm = /hsl\(([\d.]+),([\d.]+)%,([\d.]+)%\)/.exec(c); if (!mm) return '#0b0e11';
    var hh = +mm[1] / 360, ss = +mm[2] / 100, ll = +mm[3] / 100;
    function f(n) { var k = (n + hh * 12) % 12, a = ss * Math.min(ll, 1 - ll); return ll - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); }
    function lin(v) { return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    var lum = 0.2126 * lin(f(0)) + 0.7152 * lin(f(8)) + 0.0722 * lin(f(4));
    return lum < 0.15 ? '#ffffff' : '#0b0e11';
  }
  function colorSlider(t0, label, onInput, onChange) {
    var t = t0, tr = h('div', { class: 'tr' }), th = h('div', { class: 'knob' });
    tr.style.background = CT_TRACK;
    var box = h('div', { class: 'cslide', role: 'slider', tabindex: '0', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100' }, tr, th);
    function paint() { th.style.left = 'calc(8px + ' + t + ' * (100% - 16px))'; th.style.background = ctColor(t); box.setAttribute('aria-valuenow', String(Math.round(t * 100))); }
    function setFrom(e) {
      var r = box.getBoundingClientRect();
      t = Math.max(0, Math.min(1, (e.clientX - r.left - 8) / Math.max(1, r.width - 16)));
      paint(); if (onInput) onInput(t);
    }
    box.addEventListener('pointerdown', function (e) { e.preventDefault(); box.setPointerCapture(e.pointerId); box.focus(); box._drag = true; setFrom(e); });
    box.addEventListener('pointermove', function (e) { if (box._drag) setFrom(e); });
    box.addEventListener('pointerup', function () { if (box._drag) { box._drag = false; if (onChange) onChange(t); } });
    box.addEventListener('keydown', function (e) {
      var d = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 0.02 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -0.02 : 0;
      if (!d) return;
      e.preventDefault(); e.stopPropagation(); t = Math.max(0, Math.min(1, t + d)); paint();
      if (onInput) onInput(t); if (onChange) onChange(t);
    });
    paint(); return box;
  }

  function compNames(sport) {
    var out = compsOf(sport).map(function (c) { return c[0]; });
    S.matches.forEach(function (x) { if (x.competition && sportOf(x) === sport && out.indexOf(x.competition) < 0) out.push(x.competition); });
    return out;
  }
  /* Competition is a text box; typing the first letters of any word suggests known names (yours included). */
  function compFields(m, onChange, extra) {
    var inp = h('input', { id: 'cComp', placeholder: 'Competition', 'aria-label': 'Competition', autocomplete: 'off', spellcheck: 'false', value: m.competition || '' });
    var menuEl = h('div', { class: 'menu', hidden: true });
    var et = h('input', { type: 'checkbox', class: 'switch', id: 'cEt' }), pens = h('input', { type: 'checkbox', class: 'switch', id: 'cPens' });
    et.checked = !!m.has_et; pens.checked = !!m.has_pens;
    function read() { m.competition = inp.value.trim(); m.has_et = et.checked; m.has_pens = pens.checked; }
    function defaults(name) {
      var c = compsOf(m.sport).filter(function (x) { return x[0].toLowerCase() === name.toLowerCase(); })[0];
      if (c) { et.checked = !!c[1]; pens.checked = !!c[2]; }
    }
    function items(q) {
      q = q.trim().toLowerCase(); if (!q) return [];
      var starts = [], words = [];
      compNames(m.sport || 'football').forEach(function (n) {
        var l = n.toLowerCase();
        if (l === q) return;
        if (l.indexOf(q) === 0) starts.push(n);
        else if (l.split(/[\s\-]+/).some(function (w) { return w.indexOf(q) === 0; })) words.push(n);
      });
      return starts.concat(words).slice(0, 5).map(function (n) { return { label: n }; });
    }
    var menu = makeMenu(menuEl, function (it) {
      inp.value = it.label; menu.hide(); defaults(it.label); read(); if (onChange) onChange();
    });
    inp.addEventListener('input', function () { defaults(inp.value.trim()); read(); menu.set(items(inp.value)); });
    inp.addEventListener('change', function () { read(); if (onChange) onChange(); });
    inp.addEventListener('blur', function () { menu.hide(); });
    inp.addEventListener('keydown', function (e) {
      if (!menu.open()) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); menu.move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); menu.move(-1); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); menu.hide(); }
      else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); var it = menu.current() || menu.items[0]; menu.items[0] && menuPick(it); }
    });
    function menuPick(it) { inp.value = it.label; menu.hide(); defaults(it.label); read(); if (onChange) onChange(); }
    et.addEventListener('change', function () { read(); if (onChange) onChange(); });
    pens.addEventListener('change', function () { read(); if (onChange) onChange(); });
    return h('div', { style: 'display:grid;gap:10px' }, h('div', { class: 'cfield' }, inp, menuEl),
      h('div', { class: 'checks cbar' },
        h('label', { for: 'cEt' }, et, 'Extra time'),
        h('label', { for: 'cPens' }, pens, m.sport === 'rugby' ? 'Kicking comp' : 'Penalties')),
      extra || null);
  }
  function newMatch(d) {
    var m = { id: d.id || uuid(), user_id: S.uid, home: d.home || 'Home', away: d.away || 'Away', competition: d.competition || '', sport: d.sport || settings().sport, has_et: !!d.has_et, has_pens: !!d.has_pens,
      lineups: [0, 1].map(function (i) { var l = d.lineups && d.lineups[i]; return { players: l ? l.players : [], formation: l ? l.formation : '', ct: (d.ct || DEF_CT)[i] }; }), periods: {}, group_ids: d.group_ids || [], share_notes: !!d.share_notes, created_at: new Date().toISOString() };
    S.matches.unshift(m); saveMatch(m); switchMatch(m.id);
    return m;
  }
  /* ================= plans ================= */
  /* The server sends `credits` ({plan, left, limit, unlimited, resets, scans, scans_left, share, own, price, ends, cancelling, next_plan, refund_until}) only to accounts that plans are
     switched on for, so everything here stays hidden for everyone else. The server checks every limit again. */
  var PLANS = [  /* every plan lists all it offers, in the same order */
    { id: 'free', name: 'Free', price: 0, has: ['3 logging sessions a month', 'PDF and CSV export', 'View logs shared with you'], not: ['Share logs and create groups', 'Paper log scans'] },
    { id: 'basic', name: 'Basic', price: 19, has: ['10 logging sessions a month', 'PDF and CSV export', 'View logs shared with you'], not: ['Share logs and create groups', 'Paper log scans'] },
    { id: 'pro', name: 'Pro', price: 39, has: ['25 logging sessions a month', 'PDF and CSV export', 'View logs shared with you', 'Share logs and create groups', '10 paper log scans a month'] },
    { id: 'team', name: 'Team', price: 249, from: true, has: ['Unlimited logging sessions', 'PDF and CSV export', 'View logs shared with you', 'Share logs and create groups', 'Unlimited paper log scans', '5 people, \u00a345 for each extra', 'Pay by invoice'] }];
  function credits() { return (readUsageCache() || {}).credits || null; }
  function sessLeft(a) { a = a || readUsageCache(); return !a || a.limit == null || a.used == null || Date.parse(a.resets) < Date.now() ? null : Math.max(0, a.limit - a.used) + (a.bonus || 0); }
  /* The same for scanned paper logs: every page of one log together is one scan. */
  function scansLeft(a) { a = a || readUsageCache(); return !a || a.scans_limit == null || a.scans_used == null || Date.parse(a.resets) < Date.now() ? null : Math.max(0, a.scans_limit - a.scans_used); }
  function noSessions() {
    if (credits()) { openPlans('No sessions left this month'); return; }
    var a = readUsageCache() || {}; openModal('No sessions left this month', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'You have used your ' + (a.limit || '') + ' sessions. They reset ' + resetIn(a.resets) + '. Refer a colleague and you both get ' + REF_BONUS + ' more.' })), [h('button', { class: 'btn', text: 'Close', onclick: closeModal }), h('button', { class: 'btn primary', text: 'Earn free sessions', onclick: function () { closeModal(); openSettings(); openRefer(); } })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  function planOf(id) { return PLANS.filter(function (p) { return p.id === id; })[0] || PLANS[0]; }
  /* What a plan does not include opens the plans page instead. Returns true if it did. */
  function noScans() { var c = credits(); return !!c && !c.scans; }
  function noShare(title) { var c = credits(); if (!c || c.share) return false; openPlans(title || 'Share logs with Pro', null, 'pro'); return true; }
  function noScan() {
    var c = credits(), a = readUsageCache() || {};  /* scans have nothing to do with sessions */
    if (!c) {
      if (scansLeft() !== 0) return false;
      openModal('No scans left this month', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'You have used your ' + a.scans_limit + ' scans. They reset ' + resetIn(a.resets) + '.' })), [h('button', { class: 'btn primary', text: 'Close', onclick: closeModal })]);
      $('modal').style.width = 'min(420px,calc(100% - 32px))'; fetchUsage(); return true;
    }
    if (!c.scans) { openPlans('Scan paper logs with Pro', null, 'pro'); return true; }
    if (!c.scans_left) { toast('No scans left this month. Resets ' + resetIn(c.resets) + '.'); return true; }
    return false;
  }
  function planTick() { var e = h('span', { class: 'ptick', 'aria-hidden': 'true' }); e.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.500l4.500 4.500L19 7.500"/></svg>'; return e; }
  function openPlans(title, to, only) {  /* to: the plan to start at, only: show just this plan */
    var soon = !credits(), noFig = soon && !(readUsageCache() || {}).admin /* prices are not shown yet */, c = credits() || {}, mine = planOf(c.plan), grid = h('div', { class: 'plans' });
    PLANS.forEach(function (p) {
      if (only && p.id !== only) return;
      var on = !soon && p === mine, foot = h('span');
      if (soon) foot = p.price ? h('span', { class: 'pcur', text: 'Coming soon' }) : h('span');
      else if (on) foot = c.own && !setOpen() ? h('button', { class: 'btn', text: 'Manage plan', onclick: function () { openManage(title, function () { openPlans(title, null, only); }); } }) : h('span', { class: 'pcur', text: 'Current plan' });
      else if (p.id === 'team') foot = h('a', { class: 'btn', href: 'mailto:support@timecodelog.com?subject=' + encodeURIComponent('Timecode Team plan'), text: 'Contact us' });
      else if (mine.id === 'team') foot = h('span');
      else if (p.price) foot = c.next_plan === p.id ? h('span', { class: 'pcur', text: 'From ' + dayText(c.ends) }) : h('button', { class: 'btn' + (p.id === 'pro' ? ' primary' : ''), text: 'Choose ' + p.name, onclick: function () { confirmPlan(p, title, only); } });
      grid.appendChild(h('section', { class: 'plan' + (on ? ' on' : ''), 'aria-label': p.name },
        h('h3', { text: p.name }), p.price && noFig ? h('div', { class: 'pprice' }, h('b', { text: '-', 'aria-label': 'No price yet' })) : h('div', { class: 'pprice' }, p.from ? h('span', { text: 'from' }) : null, h('b', { text: '\u00a3' + p.price }), p.price ? h('span', { text: 'a year' }) : null),
        (function () { var ul = h('ul'); p.has.forEach(function (t) { if (noFig) t = t.replace(/, \u00a3.*/, ' or more'); ul.appendChild(h('li', null, planTick(), h('span', { text: t }))); }); (p.not || []).forEach(function (t) { ul.appendChild(h('li', { class: 'pno' }, h('span', { class: 'ptick', role: 'img', 'aria-label': 'Not included:', text: '\u00d7' }), h('span', { text: t }))); }); return ul; })(), foot));
    });
    openPage(title || 'Plans', h('div', { class: 'mb plansb' }, grid), [h('span', { class: 'pfine', text: noFig ? 'Paid plans coming soon.' : soon ? 'Planned prices, billed yearly. Timecode is free for now.' : 'Billed yearly. Limits reset every month.' })], null, 'plansm' + (only ? ' solo' : ''), 'plans');
    if (to) { var box = grid.closest('.sb') || grid.parentNode, el = grid.querySelector('[aria-label="' + planOf(to).name + '"]'); box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 16; }
  }
  function dayText(d) { return new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }); }
  async function planCall(body) {
    try { var r = await sb.functions.invoke('plans', { body: body }), out = r.data; if (r.error) { try { out = await r.error.context.json(); } catch (e) { out = null; } } return out || { error: 'failed' }; }
    catch (e) { return { error: 'offline' }; }
  }
  /* To Stripe's own pages, and nowhere else. */
  function toStripe(r) { if (!r || !/^https:\/\/(checkout|billing)\.stripe\.com\//.test(r.url || '')) return false; away = { at: Date.now(), was: planSig() }; location.href = r.url; return true; }
  /* A home-screen app shows Stripe in a sheet on top and stays open underneath, and a browser's back button brings this page back as it was. */
  var away = null;
  function planSig() { var c = credits() || {}; return [c.plan, c.own, c.price, c.next_plan, c.cancelling, c.ends].join(); }
  function backFromStripe() {
    if (!away || document.hidden || Date.now() - away.at < 1000) return; var a = away; away = null; if (a.reset) a.reset();
    [0, 4000].forEach(function (t) { setTimeout(async function () {
      if (a.done || away) return; await fetchUsage(); if (planSig() === a.was) return;
      a.done = true; renderIfSettings(); if (a.btn && a.btn.isConnected && (setOpen() || !$('modalScrim').hidden)) openManage(); toast('Your plan is up to date');
    }, t); });
  }
  document.addEventListener('visibilitychange', backFromStripe); ['pageshow', 'focus'].forEach(function (e) { window.addEventListener(e, backFromStripe); }); document.addEventListener('pointerdown', backFromStripe, true);
  /* A button that shows it is working, and goes back to normal if act() returns an error text. */
  function busyBtn(cls, text, busy, act) {
    var b = h('button', { class: 'btn ' + cls, text: text, onclick: async function () { b.disabled = true; b.textContent = busy; var bad = await act(), reset = function () { b.disabled = false; b.textContent = text; }; if (bad) { reset(); toast(bad); } else if (away && !away.btn) { away.btn = b; away.reset = reset; setTimeout(reset, 3000); } } }); return b;
  }
  function confirmPlan(p, title, only) {
    var c = credits() || {}, up = c.own && p.price * 100 > c.price, down = c.own && !up, ok = h('input', { type: 'checkbox', id: 'buyOk' });
    var go = busyBtn('primary', c.own ? 'Continue' : 'Continue to payment', 'Opening\u2026', async function () {
      var r = await planCall({ action: 'checkout', plan: p.id, consent: true }); if (toStripe(r)) return '';
      return r.error === 'offline' ? 'Connect to the internet and try again' : 'Could not open the payment page. Try again.';
    });
    go.disabled = true; ok.addEventListener('change', function () { go.disabled = !ok.checked; });
    var line = function (t) { return h('p', { text: t }); };
    openPage(p.name, h('div', { class: 'mb buyb' },
      h('div', { class: 'pprice' }, h('b', { text: '\u00a3' + p.price }), h('span', { text: 'a year' })),
      h('div', { class: 'buyval' },
        down ? line('Starts on ' + dayText(c.ends) + '. You keep ' + planOf(c.plan).name + ' until then.') : up ? line('Starts today. What is left of your ' + planOf(c.plan).name + ' plan is taken off the first payment.') : null,
        line('Renews every year at \u00a3' + p.price + ' until you cancel. We email you about 30 days and 7 days before.'),
        down ? null : line(up ? 'You can reverse this within 14 days by emailing support@timecodelog.com.' : 'Cancel within 14 days of paying for a full refund.')),
      h('label', { class: 'buyok', for: 'buyOk' }, ok, h('span', null, 'I agree to the ', h('a', { href: 'terms-plans.html', target: '_blank', rel: 'noopener', text: 'Terms of Service', onclick: function (e) { if (setOpen()) { e.preventDefault(); openDoc('terms'); } } }), ' and want my plan to start ' + (down ? 'on that date.' : 'straight away.')))),
      [go], function () { openPlans(title, only ? null : p.id, only); }, 'buym' + (only ? ' solo' : ''), 'buy');
    if (only && !setOpen()) { var mb = $('modal').querySelector('.mb'); if (mb.scrollHeight > mb.clientHeight) $('modal').classList.add('tight'); }
  }
  /* The plan page in Settings: what is left this month, the plan, and what can be done with it. */
  function sBig(n, text, resets, used) { return h('div', { class: 'sbig' }, h('div', null, h('b', { text: String(n) }), h('span', { text: text }), h('em', { text: 'Resets ' + resetIn(resets) })), h('div', { class: 'ubar' + (used >= 100 ? ' full' : '') }, h('i', { style: 'width:' + used + '%' }))); }
  function sScans(left, limit, resets) { return sBig(left, (left === 1 ? 'scan' : 'scans') + ' left this month', resets, usedPc(left, limit)); }
  function usedPc(left, limit) { return limit ? Math.max(0, Math.min(100, Math.round((limit - left) / limit * 100))) : 100; }
  function openPlan() {
    sPage('plan', 'Plan', function () {
      var c = credits(); if (!c) return [];
      var pl = planOf(c.plan), next = c.next_plan && planOf(c.next_plan), more = PLANS[PLANS.indexOf(pl) + 1];
      var done = async function (r, msg) { if (!r.ok) return r.error === 'offline' ? 'Connect to the internet and try again' : 'That did not work. Try again.'; await fetchUsage(); toast(msg); return ''; };
      return [c.unlimited ? h('div', { class: 'sbig' }, h('div', null, h('span', { class: 'uunl', text: 'Unlimited sessions' }))) : sBig(c.left, (c.left === 1 ? 'session' : 'sessions') + ' left this month', c.resets, usedPc(c.left, c.limit)), c.unlimited ? null : extraRow(readUsageCache()),
        c.unlimited ? h('div', { class: 'sbig' }, h('div', null, h('span', { class: 'uunl', text: 'Unlimited scans' }))) : c.scans ? sScans(c.scans_left, c.scans, c.resets) : null,
        sSect('Your plan', sRow('card', pl.name, c.own || !pl.price ? '\u00a3' + pl.price + (pl.price ? ' a year' : '') : ''),
          c.own ? sRow('info', c.cancelling ? 'Ends on' : next ? 'Changes to ' + next.name : 'Renews on', dayText(c.ends)) : null),
        c.own ? sSect('Manage', sBusy('receipt', 'Payment details and invoices', 'Opening\u2026', async function () { return toStripe(await planCall({ action: 'billing' })) ? '' : 'Could not open the page. Try again.'; }),
          c.cancelling ? sBusy('card', 'Keep plan', 'Saving\u2026', async function () { return done(await planCall({ action: 'resume' }), 'Your plan will renew'); }) : sRow('x', 'Cancel plan', '', function () { cancelPlan(); }, 'red'),
          c.cancelling && c.refund_until ? sRow('x', 'End now and refund', '', function () { cancelPlan(); }, 'red') : null) : null,
        more && !(pl.id === 'team') ? h('div', { class: 'sfoot' }, h('button', { class: 'btn primary', text: 'Upgrade', onclick: function () { openPlans(null, more.id); } })) : null];
    }, { sig: function () { return JSON.stringify(credits()); } });
  }
  function extraRow(a) { return !a || !a.bonus ? null : sSect('', sRow('gift', 'Free sessions', String(a.bonus))); }
  function openUsage() {
    sPage('plan', 'Usage', function () {
      var a = readUsageCache(); if (sessLeft(a) == null) return usageBad ? [h('div', { class: 'mb' }, h('p', { text: 'Check your connection and try again.' }))] : []; var left = sessLeft(a) - (a.bonus || 0);
      return [sBig(left, (left === 1 ? 'session' : 'sessions') + ' left this month', a.resets, usedPc(left, a.limit)), scansLeft(a) == null ? null : sScans(scansLeft(a), a.scans_limit, a.resets), extraRow(a)];  /* plans stay out of sight: only an account with plans switched on sees them */
    }, { sig: function () { var a = readUsageCache() || {}; return [a.limit, a.used, a.bonus, a.scans_limit, a.scans_used, a.resets, usageBad].join('/'); } });
    if (usageBad) fetchUsage();
  }
  /* ================= refer a colleague ================= */
  /* The server keeps the rules: new accounts only, one bonus per person, up to 5 friends, and only once the friend has really logged a match. */
  var REF_BONUS = 3, REF_CAP = 5, refInfo = null;
  function refUrl() { return location.origin + location.pathname.replace(/index\.html$/, '') + '#ref=' + refInfo.code; }
  /* The link is part of the text, because some apps drop the text when a link is sent along separately. */
  function refText(n, full) { return (full ? 'Try Timecode for logging matches:' : 'Try Timecode for logging matches. Sign up with my link and get ' + (n === 3 ? 'three' : n) + ' sessions for free!') + '\n' + refUrl(); }
  function openRefer() {
    var bad = false, uid = S.uid; if (refInfo && refInfo.uid !== uid) refInfo = null;
    sPage('refer', 'Earn free sessions', function () {
      var i = refInfo, share = TOUCH && navigator.share, n = (i || {}).bonus || REF_BONUS, cap = (i || {}).cap || REF_CAP;
      return [h('div', { class: 'refb' }, h('b', { text: 'Earn free sessions for each referral' }), h('p', { text: 'Send your link to a colleague. Once they have signed up and logged their first match, you both get ' + n + ' free sessions.' })),
        h('div', { class: 'sfoot' }, h('button', { class: 'btn primary', disabled: !i, text: i ? (share ? 'Share link' : 'Copy link') : bad ? 'No connection' : 'Loading\u2026', onclick: async function () {
          if (share) { try { await navigator.share({ text: refText(n, i.done >= cap) }); return; } catch (e) { if (e && e.name === 'AbortError') return; } }
          try { await navigator.clipboard.writeText(refUrl()); toast('Link copied'); } catch (e) { toast('Could not copy the link'); }
        } })),
        !i ? null : sSect('Your referrals', sRow('groups', 'Remaining referrals', String(Math.max(0, cap - i.done))), sRow('gift', 'Free sessions left', String(i.left)), i.mine === 'waiting' ? sRow('info', 'Log your first match', '+' + n) : null),
        h('p', { class: 'refp', text: 'New accounts only, up to ' + cap + ' referrals. A match counts with 10 entries and at least 20 minutes of logging. Free sessions earned through referrals never expire.' })];
    }, { sig: function () { return JSON.stringify(refInfo) + bad; } });
    groupCall('my_referral').then(function (r) { if (S.uid !== uid) return; if (r.ok && r.data && r.data.code) refInfo = Object.assign({ uid: uid }, r.data); else bad = !refInfo; sRedraw(); });
  }
  function openManage(title, back) {
    if (setOpen()) { if (credits()) openPlan(); return; }
    var c = credits() || {}; if (!c.own) { openPlans(title); return; }
    var pl = planOf(c.plan), next = c.next_plan && planOf(c.next_plan);
    var more = PLANS[PLANS.indexOf(pl) + 1];
    var done = async function (r, msg) { if (!r.ok) return r.error === 'offline' ? 'Connect to the internet and try again' : 'That did not work. Try again.'; await fetchUsage(); renderIfSettings(); openManage(title, back); toast(msg); return ''; };
    openPage('Manage plan', h('div', { class: 'mb buyb' },
      h('div', { class: 'pprice' }, h('b', { class: 'pmname', text: pl.name }), h('span', { text: '\u00a3' + pl.price + ' a year' })),
      h('div', { class: 'buyval' }, h('p', { text: c.cancelling ? 'Ends on ' + dayText(c.ends) + '. It will not renew.' : next ? 'Changes to ' + next.name + ' on ' + dayText(c.ends) + ' for \u00a3' + next.price + ' a year.' : 'Renews on ' + dayText(c.ends) + '.' })),
      h('div', { class: 'pmbtns' },
        busyBtn('', 'Payment details and invoices', 'Opening\u2026', async function () { return toStripe(await planCall({ action: 'billing' })) ? '' : 'Could not open the page. Try again.'; }),
        c.cancelling ? busyBtn('', 'Keep plan', 'Saving\u2026', async function () { return done(await planCall({ action: 'resume' }), 'Your plan will renew'); }) : h('button', { class: 'btn danger', text: 'Cancel plan', onclick: function () { cancelPlan(title, back); } }),
        c.cancelling && c.refund_until ? h('button', { class: 'btn danger', text: 'End now and refund', onclick: function () { cancelPlan(title, back); } }) : null)),
      [more ? h('button', { class: 'btn primary', text: 'Upgrade', onclick: function () { openPlans(null, more.id); } }) : null], back, 'buym');
  }
  function cancelPlan(title, back) {
    var c = credits() || {}, pl = planOf(c.plan), ends = dayText(c.ends), money = c.refund_until && Date.parse(c.refund_until) > Date.now();
    var act = function (refund) { return async function () {
      var r = await planCall({ action: 'cancel', refund: refund });
      if (!r.ok) return r.error === 'offline' ? 'Connect to the internet and try again' : r.error === 'too_late' ? 'The 14 days for a refund are over' : 'That did not work. Try again.';
      await fetchUsage(); renderIfSettings(); if (refund && !setOpen()) closeModal(); else openManage(title, back); toast(refund ? 'Plan ended. \u00a3' + (r.refunded / 100).toFixed(r.refunded % 100 ? 2 : 0) + ' is on its way back.' : 'Plan cancelled. You can use it until ' + ends + '.'); return '';
    }; };
    var keep = ' You keep all your matches.', opt = function (text, btn) { return h('div', { class: 'copt' }, h('p', { text: text }), btn); };
    openPage('Cancel ' + pl.name + '?', h('div', { class: 'mb buyb' },
      c.cancelling ? null : opt('You keep ' + pl.name + ' until ' + ends + ' and it will not renew.' + keep, busyBtn('danger', 'Cancel plan', 'Cancelling\u2026', act(false))),
      money ? opt(pl.name + ' ends today and you get your money back. You can do this until ' + dayText(c.refund_until) + '.' + keep, busyBtn('danger', 'End now and refund', 'Refunding\u2026', act(true))) : null),
      [], Object.assign(function () { openManage(title, back); }, { depth: 3 }), 'buym');
  }
  function renderIfSettings() { sRedraw(); }
  /* Back from Stripe's pages: the plan is checked straight away rather than waiting for Stripe's own message. */
  async function paidReturn() {
    var q = /[?&]paid=(cs_[A-Za-z0-9_]+)/.exec(location.search), sw = /[?&]plan=back/.test(location.search); if (!q && !sw) return;
    history.replaceState(null, '', location.pathname);
    if (sw) { [1500, 6000].forEach(function (t) { setTimeout(function () { fetchUsage().then(renderIfSettings); }, t); }); return; }
    var plan = null;
    for (var i = 0; i < 4 && !plan; i++) { if (i) await new Promise(function (r) { setTimeout(r, 2000); }); plan = (await planCall({ session: q[1] })).plan; }
    await fetchUsage(); renderIfSettings(); toast(plan ? 'You are on ' + planOf(plan).name + ' now' : 'Your plan will show once the payment is confirmed'); if (plan) flush();
  }
  /* One live match per account. A match is on another device if it is live on the server and not one this laptop is holding. */
  async function otherLive() {
    try {
      var r = await sb.from('matches').select('id,ended_at').eq('user_id', S.uid), mine = pendingIds('matches');
      if (r.error) return false;
      return r.data.some(function (x) { return !x.ended_at && x.id !== S.matchId && !mine.up[x.id] && !mine.del[x.id]; });
    } catch (e) { return false; }
  }
  function openGuard(after) {
    var go = h('button', { class: 'btn danger', text: 'End match', onclick: async function () {
      go.disabled = true;
      var ok = false; try { var r = await sb.rpc('end_live_matches'); ok = !r.error; } catch (e) { /* offline */ }
      if (!ok) { go.disabled = false; toast('Could not end it. Check your connection and try again.'); return; }
      closeModal(); blockedAt = 0; fetchUsage(); await pull(); after();
    } });
    openModal('Account active on another device', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'End that session to start logging on this device.' })),
      [h('button', { class: 'btn quiet', text: 'Cancel', onclick: closeModal }), go]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  /* While logging: notice when this match has been ended from another device. */
  async function checkEnded() {
    var id = S.matchId; if (!id || !credits() || document.hidden || flushing) return;
    try {
      var r = await sb.from('matches').select('id,closed_remote').eq('id', id).maybeSingle();
      if (r.error || !r.data || !r.data.closed_remote || S.matchId !== id) return;
      await flush(); S.matches.forEach(function (x) { if (x.id === id) x.ended_at = x.ended_at || new Date().toISOString(); });
      switchMatch(null); await pull();
      openModal('Match ended on another device', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'Your logs are in Past matches.' })), [h('button', { class: 'btn primary', text: 'OK', onclick: closeModal })]);
      $('modal').style.width = 'min(420px,calc(100% - 32px))';
    } catch (e) { /* offline */ }
  }
  /* The match was resumed on another device while this one was off or offline. */
  function takenOver(id) {
    var open = S.matchId === id; if (open) closeNotes();
    outbox = outbox.filter(function (o) { return !(o.t === 'matches' && o.id === id); }); saveOutbox();
    if (!open) return;
    $('settingsScrim').hidden = true; switchMatch(null); setTimeout(pull, 0);
    openModal('Match continued on another device', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'Everything logged here is saved in the match.' })), [h('button', { class: 'btn primary', text: 'OK', onclick: closeModal })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  async function beat() {
    var id = S.matchId; if (!id || !S.uid) return;
    try {
      var r = await pingMatch(id), d = r.data; if (r.error || !d || S.matchId !== id) return;
      if (d.s === 'taken') { takenOver(id); flush(); return; }
      /* rows the previous device could only upload later */
      if (d.s === 'ok' && d.n > S.events.length && !outbox.length && !$('log').contains(document.activeElement)) { await pullEvents(); if (S.matchId === id) { writeCache(); renderAll(); } }
    } catch (e) { /* offline */ }
  }
  var idle = [];
  async function fetchIdle() {
    if (!S.uid || match() || PHONE) return;
    var uid = S.uid, r; try { r = await sb.rpc('idle_matches'); } catch (e) { return; }
    if (r.error || !Array.isArray(r.data) || S.uid !== uid || match()) return;
    var had = idle.join(); idle = r.data;
    if (idle.some(function (id) { return !S.matches.some(function (m) { return m.id === id && !m.ended_at; }); })) await pull();
    else if (idle.join() !== had && !document.querySelector('.prow.asking')) renderHome();
  }
  /* Start screen: picks up matches added, changed or deleted on another device. Only ids and times are compared, the full list loads when something differs. */
  var syncing = false;
  function homeBusy() { return !S.uid || match() || document.hidden || overlayOpen() || outbox.length || document.querySelector('.prow.asking'); }
  async function syncHome() {
    if (syncing || homeBusy()) return; syncing = true;
    try {
      var uid = S.uid, r = await sb.from('matches').select('id,updated_at').order('created_at', { ascending: false });
      if (r.error || !Array.isArray(r.data) || S.uid !== uid || homeBusy()) return;
      var here = {}, there = {}, diff = [];
      S.matches.forEach(function (m) { here[m.id] = Date.parse(m.updated_at); });
      r.data.forEach(function (m) { there[m.id] = 1; if (here[m.id] !== Date.parse(m.updated_at)) diff.push(m.id); });
      if (!diff.length && !S.matches.some(function (m) { return !there[m.id]; })) return;
      diff.forEach(function (id) { delete evMem[id]; delete evLoading[id]; });
      await pull();
    } catch (e) { /* offline */ } finally { syncing = false; }
  }
  async function resumeMatch(id, btn) {
    btn.disabled = true; var r; try { r = await sb.rpc('match_resume', { mid: id, dev: DEV }); } catch (e) { r = { error: e }; }
    btn.disabled = false; if (match()) return;
    if (r.error || !r.data) {
      var why = (r.error && r.error.message) || ''; toast(/still_active/.test(why) ? 'Still being logged on another device' : /match_ended|no_match/.test(why) ? 'This match has ended' : 'Check your connection and try again.');
      idle = []; await pull(); fetchIdle(); return;
    }
    lease = { id: id, at: Date.now() - 1000 }; idle = idle.filter(function (x) { return x !== id; });
    S.matches = S.matches.map(function (m) { return m.id === id ? r.data : m; }); if (!S.matches.some(function (m) { return m.id === id; })) S.matches.unshift(r.data);
    switchMatch(id); $('who').focus();
  }
  /* Team names, each with its colour on a swatch inside the box; click the swatch to change it. */
  function teamBox(d, inp, i, label) {
    var sw = h('button', { type: 'button', class: 'nmsw', 'aria-label': label, title: label, tabindex: '-1' });
    sw.style.background = ctColor(d.ct[i]);
    var pop = h('div', { class: 'nmpop', hidden: true }, colorSlider(d.ct[i], label, function (t) { d.ct[i] = t; sw.style.background = ctColor(t); }, function (t) { d.ct[i] = t; }));
    sw.addEventListener('click', function (e) { e.stopPropagation(); var open = pop.hidden; document.querySelectorAll('.nmpop').forEach(function (p) { p.hidden = true; }); pop.hidden = !open; });
    return h('div', { class: 'nmteam' }, sw, inp, pop);
  }
  function openNewMatch() {
    if (toast.act) $('toast').hidden = true;  /* the Undo of the last match ends here */
    if (sessLeft() === 0) { noSessions(); fetchUsage(); return; }
    if (credits()) otherLive().then(function (o) { if (o) openGuard(openNewMatch); });
    var sp = settings().sport, df = own('def', sp), d = { id: uuid(), sport: sp, competition: df.comp || '', has_et: !!df.et, has_pens: !!df.pens, ct: DEF_CT.slice(), shots: [], read: { status: 'idle' } };
    var hm = h('input', { id: 'nmHome', placeholder: 'Home team', autocomplete: 'off' });
    var aw = h('input', { id: 'nmAway', placeholder: 'Away team', autocomplete: 'off' });
    function go() {
      if (!d.competition) { toast('Enter the competition'); return; }
      if (d.shareBad && d.shareBad()) { toast('Choose a group, or untick Share logs'); return; }
      d.home = hm.value.trim(); d.away = aw.value.trim();
      var blank = { blankHome: !d.home, blankAway: !d.away }, rd = d.read, shots = d.shots.slice();
      var m = newMatch(d); closeModal(); $('who').focus();
      /* the match opens straight away; lineups fill the side panels when the reader finishes */
      if (!shots.length) return;
      var cleanup = function () { shots.forEach(function (x) { URL.revokeObjectURL(x.url); }); };
      if (rd.status === 'done') { applyLineups(m, rd.lineups, blank); cleanup(); renderAll(); return; }
      if (rd.status === 'fail') { toast(rd.msg + '. Import lineups from the side panel.'); cleanup(); return; }
      loadLineups(m, async function () {
        while (d.read.status === 'reading') { try { await d.read.promise; } catch (e) {} }
        if (d.read.status !== 'done') throw new Error('failed');
        return { teams: d.read.lineups };
      }, blank, cleanup);
    }
    [hm, aw].forEach(function (i) { i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); go(); } }); });
    /* Screenshots dropped here are held until Create, then opened in the lineup reader. */
    var zone = h('label', { class: 'dz', for: 'nmFile' });
    var fileIn = h('input', { type: 'file', id: 'nmFile', accept: 'image/*', multiple: true, hidden: true });
    function drawZone() {
      zone.textContent = '';
      if (!d.shots.length) {
        zone.classList.remove('has');
        zone.appendChild(h('span', { class: 'dz1', text: TOUCH ? 'Add lineup screenshots' : 'Drop lineup screenshots here' }));
        zone.appendChild(h('span', { class: 'dz2', text: TOUCH ? 'Tap to choose photos' : 'Or click to upload files' }));
        return;
      }
      zone.classList.add('has');
      var strip = h('span', { class: 'dzs' });
      d.shots.forEach(function (sh, i) {
        strip.appendChild(h('span', { class: 'dzt' }, h('img', { src: sh.url, alt: 'Screenshot ' + (i + 1) }),
          h('button', { type: 'button', class: 'shotx', 'aria-label': 'Remove screenshot ' + (i + 1), text: '\u00d7', onclick: function (e) { e.preventDefault(); e.stopPropagation(); URL.revokeObjectURL(sh.url); d.shots.splice(i, 1); readShots(); drawZone(); } })));
      });
      zone.appendChild(strip);
      var r = d.read, line;
      var wait = 2000 - (Date.now() - (d.shownAt || 0));
      if ((r.status === 'reading' || r.status === 'done') && wait > 0) { line = h('span', { class: 'dz2 busy' }, h('span', { class: 'spin sm' }), 'Reading lineups\u2026'); clearTimeout(d.doneT); d.doneT = setTimeout(drawZone, wait + 20); }
      else if (r.status === 'reading' || r.status === 'done') line = h('span', { class: 'dz2 ok' }, '\u2713 Done' + (d.shots.length < MAX_SHOTS ? ' \u00b7 click or drag more in' : ''));
      else if (r.status === 'fail') line = h('span', { class: 'dz2 bad' }, r.msg + ' \u00b7 click or drag to try again');
      else line = h('span', { class: 'dz2' }, d.shots.length + ' added');
      zone.appendChild(line);
    }
    /* Reading starts as soon as screenshots are added (a short pause lets several drops count as one). */
    var readT;
    function readShots() {
      clearTimeout(readT);
      var token = d.read.token = (d.read.token || 0) + 1;
      if (d.read.resolve) d.read.resolve();
      if (!d.shots.length) { d.read = { status: 'idle', token: token }; return; }
      var shots = d.shots.slice();
      d.shownAt = Date.now();
      var resolve;
      if (d.read.resolve) d.read.resolve();
      d.read = { status: 'reading', token: token, promise: new Promise(function (r) { resolve = r; }) };
      d.read.resolve = resolve;
      readT = setTimeout(function () {
        fetchLineups(shots, d.id, sp).then(function (out) {
          if (d.read.token !== token) return;
          var lu = lineupsFromParsed(out, sp);
          d.read = lu ? { status: 'done', token: token, lineups: lu } : { status: 'fail', token: token, msg: 'No players found' };
        }).catch(function (e) {
          if (d.read.token !== token) return;
          d.read = { status: 'fail', token: token, msg: readErrorText(e) };
        }).then(function () { resolve(); drawZone(); });
      }, 350);
    }
    function addShots(files) {
      var list = Array.prototype.filter.call(files || [], function (f) { return f && /^image\//.test(f.type); });
      if (!list.length) return;
      var room = MAX_SHOTS - d.shots.length;
      if (list.length > room) toast('Up to ' + MAX_SHOTS + ' screenshots');
      list.slice(0, Math.max(0, room)).forEach(function (f) { d.shots.push({ blob: f, url: URL.createObjectURL(f) }); });
      readShots(); drawZone();
    }
    fileIn.addEventListener('change', function () { addShots(fileIn.files); fileIn.value = ''; });
    ['dragenter', 'dragover'].forEach(function (ev) { zone.addEventListener(ev, function (e) { e.preventDefault(); zone.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { zone.addEventListener(ev, function (e) { e.preventDefault(); zone.classList.remove('over'); }); });
    zone.addEventListener('drop', function (e) { e.stopPropagation(); addShots(e.dataTransfer.files); });
    drawZone();
    var comp = compFields(d, null, null);
    comp.className = 'nmcomp'; comp.removeAttribute('style');
    var links = h('span', { class: 'dzlink' },
      h('a', { href: 'https://www.bbc.co.uk/sport/' + (sp === 'rugby' ? 'rugby-union' : 'football') + '/scores-fixtures', target: '_blank', rel: 'noopener noreferrer', text: 'BBC Sport fixtures' }), sp === 'rugby' ? null : ' \u00b7 ',
      sp === 'rugby' ? null : h('a', { href: '#', text: 'Screenshot example', onclick: function (e) { e.preventDefault(); $('modalScrim').classList.add('ex'); $('exScrim').hidden = false; $('exClose').focus(); } }));
    var body = h('div', { class: 'nmx' },
      h('div', { class: 'nmrow' }, h('div', { class: 'nmlab', text: 'Teams' }),
        h('div', { class: 'nmteams' }, teamBox(d, hm, 0, 'Home team colour'), h('span', { class: 'nmv', text: 'vs' }), teamBox(d, aw, 1, 'Away team colour'))),
      h('div', { class: 'nmrow' }, h('div', { class: 'nmlab', text: 'Competition' }), comp),
      h('div', { class: 'nmrow' }, h('div', { class: 'nmlab' }, h('span', { text: 'Lineups' })), zone, fileIn));
    var share = shareRow(d, sp, df, true); if (share) body.insertBefore(share, body.lastChild);
    openModal(sp === 'rugby' ? 'New rugby match' : 'New match', body, [links, h('button', { class: 'btn quiet', text: 'Cancel', onclick: function () { $('modal').leave(); } }), h('button', { class: 'btn primary', text: 'Enter', onclick: go })]);
    guardModal('Discard this match?', body, function () { return d.shots.length > 0; });
    $('modal').style.width = 'min(600px,calc(100% - 32px))'; $('modal').style.overflow = 'visible'; $('modal').classList.add('nmmodal');
    /* the whole window takes dropped screenshots (set after openModal, which clears old handlers) */
    var win = $('modal');
    win.ondragover = function (e) { e.preventDefault(); zone.classList.add('over'); };
    win.ondragleave = function (e) { if (!win.contains(e.relatedTarget)) zone.classList.remove('over'); };
    win.ondrop = function (e) { e.preventDefault(); zone.classList.remove('over'); addShots(e.dataTransfer.files); };
    ready(hm);
  }
  /* The Share section of New match and Scan paper logs. It starts as it was left last time, or as set in Match defaults. notes: with the box for sharing match notes. */
  function shareRow(d, sp, df, notes) {
    var gs = sportGroups(sp), inSp = function (id) { return gs.some(function (g) { return g.id === id; }); };
    if (!gs.length || (credits() && !credits().share)) return null;
    /* with only one group there is nothing to choose */
    var fixed = (df.share || '').split(',').filter(inSp), last = df.share === 'none' ? [] : fixed.length ? fixed : settings().share.split(',').filter(inSp), pick = last.length ? last : gs.length === 1 ? [gs[0].id] : [];
    var gp = groupPick(pick, function (ids) { pick = ids; keep(); }, 'Choose groups', gs); gp.id = 'nmGroups';
    var on = h('input', { type: 'checkbox', class: 'switch', id: 'nmShare', checked: last.length > 0, onchange: function () { keep(); if (on.checked && !pick.length) gp.open(); } });
    var nt = h('input', { type: 'checkbox', class: 'switch', id: 'nmNotes', checked: !!notes && !!df.notes && last.length > 0, onchange: function () { keep(); } });
    var keep = function (first) {
      if (!on.checked) nt.checked = false; nt.disabled = !on.checked; gp.off(!on.checked);
      d.group_ids = on.checked ? pick.slice() : []; d.share_notes = nt.checked;
      d.shareBad = function () { if (!on.checked || pick.length) return false; gp.open(); return true; };
      if (!first && !df.share) setSettings({ share: d.group_ids.concat(settings().share.split(',').filter(function (id) { return groupById(id) && !inSp(id); })).join(',') });
    };
    keep(true);
    return h('div', { class: 'nmrow' }, h('div', { class: 'nmlab', text: 'Share' }),
      h('div', { class: 'nmcomp nmshare' + (notes ? '' : ' one') }, h('div', { class: 'checks' }, h('label', { for: 'nmShare' }, on, notes ? 'Share logs' : 'Share log'), notes ? h('label', { for: 'nmNotes' }, nt, 'Add notes') : null), gp));
  }
  /* ================= scan a paper log =================
     Photos are read one page at a time by the read-log function. Nothing is saved until Save on the check screen.
     Anything still unclear is kept in periods.scan.check {row id: {t: '20:22:3?', c: '112?', n: 1, d: 1}}; the photos stay on this device until it is all checked. */
  var SCAN = true, MAX_PAGES = 8;
  var CLOCK = { KO: ['h1', 0], HT: ['h1', 1], '2H': ['h2', 0], FT: ['h2', 1], ET: ['e1', 0], ETHT: ['e1', 1], ET2: ['e2', 0], AET: ['e2', 1], P: ['p', 0] };
  function toCheck(m) { var c = m && m.periods && m.periods.scan && m.periods.scan.check; return c ? Object.keys(c).length : 0; }
  function scanDb(fn) {
    return new Promise(function (res) {
      try {
        var o = indexedDB.open('ml-scans', 1); o.onupgradeneeded = function () { o.result.createObjectStore('s'); }; o.onerror = function () { res(null); };
        o.onsuccess = function () { var db = o.result, t = db.transaction('s', 'readwrite'), r = fn(t.objectStore('s')); t.oncomplete = function () { db.close(); res(r && r.result); }; t.onerror = t.onabort = function () { db.close(); res(null); }; };
      } catch (e) { res(null); }
    });
  }
  function scanKeep(id, v) { return scanDb(function (s) { return v ? s.put(v, id) : s.delete(id); }); }
  function scanIcon() { var e = h('span', { class: 'eyeic', 'aria-hidden': 'true' }); e.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V5.500A1.500 1.500 0 0 1 5.500 4H8M16 4h2.500A1.500 1.500 0 0 1 20 5.500V8M20 16v2.500a1.500 1.500 0 0 1-1.500 1.500H16M8 20H5.500A1.500 1.500 0 0 1 4 18.500V16M8 9.500h8M8 14.500h5"/></svg>'; return e; }
  /* An unlimited, plain file input: iOS then shows its own menu (photo library, take photo, choose file). */
  function pickPhotos(got) {
    var i = h('input', { type: 'file', accept: 'image/*', multiple: true, id: 'scanFile', hidden: true }), old = $('scanFile'); if (old) old.remove();
    i.addEventListener('change', function () { var l = photosOnly(i.files); i.remove(); if (l.length) got(l); });
    document.body.appendChild(i); i.click();
  }
  /* The box on the main page. On a laptop photos can also be dropped on it. */
  function scanBox() {
    var ic = scanIcon(); ic.className = 'ncplus';
    var b = h('button', { class: 'newcard scanb' + (noScans() ? ' locked' : ''), type: 'button', onclick: function () { startScan(); } }, ic,
      h('span', { class: 'nctext' }, h('span', { class: 'nct', text: 'Scan paper logs' }), h('span', { class: 'ncs', text: TOUCH ? 'Turn a paper log into a digital one' : 'Drop photos of a paper log here or click to upload' })));
    if (TOUCH) return b;
    b.addEventListener('dragover', function (e) { e.preventDefault(); b.classList.add('over'); });
    b.addEventListener('dragleave', function (e) { if (!b.contains(e.relatedTarget)) b.classList.remove('over'); });
    b.addEventListener('drop', function (e) { e.preventDefault(); b.classList.remove('over'); var l = photosOnly(e.dataTransfer.files); if (l.length) startScan(l); else toast('Drop photos of the log'); });
    return b;
  }
  function photosOnly(list) { return Array.prototype.filter.call(list || [], function (f) { return f && (!f.type || /^image\//.test(f.type)); }); }
  function startScan(files) {
    if (toast.act) $('toast').hidden = true;
    if (noScan()) return; if (files) openScan(files); else pickPhotos(openScan);
  }
  /* A page as a JPEG no longer than 2000 px: the size that is sent, shown and kept. */
  function pageImg(file) {
    return new Promise(function (res, rej) {
      var u = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var s = Math.min(1, 2000 / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(u);
        res({ src: c.toDataURL('image/jpeg', 0.85), w: c.width, h: c.height }); c.width = c.height = 0;
      };
      img.onerror = function () { URL.revokeObjectURL(u); rej(new Error('image')); }; img.src = u;
    });
  }
  /* The photo on the whole screen; a tap anywhere closes it. */
  function previewPage(src, name) {
    if (document.activeElement) document.activeElement.blur();
    var img = h('img', { src: src, alt: name, draggable: 'false' }), v = h('button', { type: 'button', class: 'pgview', 'aria-label': 'Close preview', onclick: function () { if (!moved) fadeOut(v, 150, function () { v.remove(); }); } }, img);
    /* two fingers zoom up to 5 times around the point between them, one finger moves the photo, a tap closes */
    var z = 1, x = 0, y = 0, sx = 0, sy = 0, last = null, moved = false;  /* x, y: where the fingers want it, sx, sy: where it is shown */
    var settle = function () { x = sx; y = sy; };
    var read = function (e) {
      var t = e.touches, n = t.length, b = v.getBoundingClientRect(); if (!n) return null; var two = n > 1, X = two ? (t[0].clientX + t[1].clientX) / 2 : t[0].clientX, Y = two ? (t[0].clientY + t[1].clientY) / 2 : t[0].clientY;
      return { n: Math.min(n, 2), x: X - b.left - b.width / 2, y: Y - b.top - b.height / 2, d: two ? Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) : 0 };
    };
    var place = function () {
      /* where the photo sits without zoom, from the middle of the screen: it never leaves the screen */
      var cx = img.offsetLeft + img.offsetWidth / 2 - v.clientWidth / 2, cy = img.offsetTop + img.offsetHeight / 2 - v.clientHeight / 2;
      var hold = function (p, c, size, room) { var free = Math.max(0, (size * z - room) / 2); return z === 1 ? 0 : Math.min(free, Math.max(-free, p + c)) - c; };
      sx = hold(x, cx, img.offsetWidth, v.clientWidth); sy = hold(y, cy, img.offsetHeight, v.clientHeight);
      img.style.transform = z === 1 ? '' : 'translate(' + sx + 'px,' + sy + 'px) scale(' + z + ')';
    };
    v.addEventListener('touchstart', function (e) { if (e.touches.length === 1) moved = false; settle(); last = read(e); }, { passive: true });
    v.addEventListener('touchmove', function (e) {
      if (e.cancelable) e.preventDefault(); var now = read(e); if (!last || !now || now.n !== last.n) { settle(); last = now; return; }
      if (now.n === 2) {
        moved = true; var to = Math.min(5, Math.max(1, z * now.d / (last.d || 1))), k = to / z, cx = img.offsetLeft + img.offsetWidth / 2 - v.clientWidth / 2, cy = img.offsetTop + img.offsetHeight / 2 - v.clientHeight / 2;
        x = now.x - cx - (last.x - cx - x) * k; y = now.y - cy - (last.y - cy - y) * k; z = to;
      } else {
        if (!moved && Math.hypot(now.x - last.x, now.y - last.y) < 6) return;
        moved = true; settle(); x += now.x - last.x; y += now.y - last.y;
      }
      last = now; place();
    }, { passive: false });
    ['touchend', 'touchcancel'].forEach(function (n) { v.addEventListener(n, function (e) { settle(); last = read(e); if (n === 'touchend' && moved && e.cancelable) e.preventDefault(); }, { passive: false }); });
    document.body.appendChild(v); fadeIn(v, 200);
  }
  function openScan(files) {
    var d = { id: uuid(), sport: settings().sport, competition: '', has_et: false, has_pens: false, ct: DEF_CT.slice(), group_ids: [] }, pages = [], busy = false;
    var hm = h('input', { id: 'nmHome', placeholder: 'Home team', autocomplete: 'off' }), aw = h('input', { id: 'nmAway', placeholder: 'Away team', autocomplete: 'off' });
    var now = new Date(), day = h('input', { type: 'date', id: 'scDate', 'aria-label': 'Date', value: now.getFullYear() + '-' + ('0' + (now.getMonth() + 1)).slice(-2) + '-' + ('0' + now.getDate()).slice(-2) });
    var strip = h('div', { class: 'pgs' }), go = h('button', { class: 'btn primary', text: 'Scan', onclick: scan });
    function drawPages() {
      strip.textContent = '';
      pages.forEach(function (p, i) {
        strip.appendChild(h('span', { class: 'pg' }, h('button', { type: 'button', class: 'pgo', 'aria-label': 'Preview page ' + (i + 1), onclick: function () { previewPage(p.src, 'Page ' + (i + 1)); } }, h('img', { src: p.src, alt: '' })), h('button', { type: 'button', class: 'shotx', 'aria-label': 'Remove page ' + (i + 1), text: '\u00d7', onclick: function () { pages.splice(i, 1); drawPages(); } })));
      });
      if (!pages.length && !TOUCH) { strip.appendChild(h('button', { type: 'button', class: 'dz', onclick: function () { pickPhotos(addPages); } }, h('span', { class: 'dz1', text: 'Drop photos of the log here' }), h('span', { class: 'dz2', text: 'Or click to upload files' }))); return; }
      if (pages.length < MAX_PAGES) strip.appendChild(h('button', { type: 'button', class: 'pg add', onclick: function () { pickPhotos(addPages); } }, (function () { var s = h('span', { 'aria-hidden': 'true' }); s.innerHTML = '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M10 3v14M3 10h14"/></svg>'; return s; })(), 'Add page'));
    }
    async function addPages(list) {
      if (list.length > MAX_PAGES - pages.length) toast('Up to ' + MAX_PAGES + ' pages');
      list = list.slice(0, MAX_PAGES - pages.length);
      for (var i = 0; i < list.length; i++) { try { pages.push(await pageImg(list[i])); } catch (e) { toast('Could not open that photo'); } drawPages(); }
    }
    async function readPage(p, i, base) {
      if (p.res) return;
      var r = await sb.functions.invoke('read-log', { body: Object.assign({ session: d.id, image: p.src.split(',')[1], page: i + 1, pages: pages.length }, base) }), out = r.data;
      if (r.error) { try { out = await r.error.context.json(); } catch (e) { out = { error: 'failed' }; } }
      if (!out || out.error) throw new Error((out && out.error) || 'failed');
      p.res = out;
    }
    async function scan() {
      if (busy) return;
      if (!pages.length) { toast('Add a photo of the log'); return; }
      if (!d.competition) { toast('Enter the competition'); return; }
      if (d.shareBad && d.shareBad()) { toast('Choose a group, or untick Share log'); return; }
      busy = true; document.activeElement.blur(); var form = $('modal'), kids = Array.prototype.slice.call(form.children, 1), n = 0;
      var lab = h('span', { text: 'Reading log\u2026' }), wait = h('div', { class: 'scwait' }, h('span', { class: 'spin' }), lab);
      kids.forEach(function (k) { k.hidden = true; }); form.appendChild(wait);
      function count() { if (pages.length > 1) lab.textContent = 'Reading log\u2026 ' + n + ' of ' + pages.length + ' pages'; } count();
      var base = { home: hm.value.trim(), away: aw.value.trim(), date: day.value, sport: d.sport }, bad = null;
      await Promise.all(pages.map(function (p, i) { return readPage(p, i, base).then(function () { n++; count(); }, function (e) { bad = e; }); }));
      if (!form.contains(wait)) return;  /* closed while it was reading */
      wait.remove(); kids.forEach(function (k) { k.hidden = false; }); busy = false; fetchUsage();
      if (bad) { toast(scanWhy(bad)); return; }
      var rows = scanRows(pages.map(function (p) { return p.res; }));
      if (!rows.length) { toast('No log entries found'); pages.forEach(function (p) { p.res = null; }); return; }
      var nm = function (k) { return (pages.filter(function (p) { return p.res[k]; })[0] || { res: {} }).res[k] || ''; };
      var at = new Date((day.value || '2000-01-01') + 'T12:00:00'); if (!day.value || isNaN(at)) at = new Date();
      var m = { id: d.id, user_id: S.uid, home: base.home || nm('home') || 'Home', away: base.away || nm('away') || 'Away', competition: d.competition, sport: d.sport, has_et: d.has_et, has_pens: d.has_pens,
        lineups: [0, 1].map(function (i) { return { players: [], formation: '', ct: d.ct[i] }; }), periods: {}, group_ids: d.group_ids, share_notes: false, created_at: at.toISOString() };
      rows.forEach(function (r) { if (!r.k) placeName(r, m); });
      openCheck(m, rows, pages.map(function (p) { return { src: p.src, w: p.w, h: p.h, x: p.res.cols || {} }; }), true);
    }
    var comp = compFields(d, null, null), cf = comp.querySelector('.cfield'), box = function (l, el) { return h('div', { class: 'nmrow' }, h('div', { class: 'nmlab', text: l }), el); };
    var body = h('div', { class: 'nmx scx' }, box('Pages', strip),
      box('Teams', h('div', { class: 'nmteams' }, teamBox(d, hm, 0, 'Home team colour'), h('span', { class: 'nmv', text: 'vs' }), teamBox(d, aw, 1, 'Away team colour'))),
      h('div', { class: 'scduo nmcomp' }, box('Competition', cf), box('Date', h('div', { class: 'cfield' }, day))), shareRow(d, d.sport, own('def', d.sport), false));
    openModal('Scan paper logs', body, [h('button', { class: 'btn quiet', text: 'Cancel', onclick: function () { $('modal').leave(); } }), go]);
    guardModal('Discard this scan?', body, function () { return pages.length > 0; });
    $('modal').style.width = 'min(600px,calc(100% - 32px))'; $('modal').style.overflow = 'visible'; $('modal').classList.add('nmmodal');
    drawPages(); addPages(files);
    /* photos can be dropped anywhere on the window */
    var win = $('modal'), over = function (o) { var z = strip.querySelector('.dz'); if (z) z.classList.toggle('over', o); };
    win.ondragover = function (e) { e.preventDefault(); over(true); };
    win.ondragleave = function (e) { if (!win.contains(e.relatedTarget)) over(false); };
    win.ondrop = function (e) { e.preventDefault(); over(false); if (!busy) addPages(photosOnly(e.dataTransfer.files)); };
  }
  function scanWhy(e) { var c = e && e.message; return c === 'too_long' ? 'Too much on one page. Take two photos of it.' : c === 'too_many' ? 'This log has been scanned too many times' : c === 'scan_limit' ? 'No scans left this month' : c === 'scan_plan' ? 'Scanning is part of Pro' : /^(no_key|bad_key|rate_limited|no_sessions|monthly_limit)$/.test(c) ? readErrorText(e) : 'Could not read the log. Try again.'; }
  /* What the reader sent, as rows: t timecode text, m minute text, n name, d description, c clip, un: the parts to check, b: [page, top, bottom] in the photo. */
  function scanRows(res) {
    var out = [], str = function (v) { return v == null ? '' : String(v).trim(); };
    res.forEach(function (pg, pi) {
      (pg.rows || []).forEach(function (a) {
        var k = str(a[0]).toUpperCase(), un = str(a[9]).toLowerCase(), top = Number(a[7]), bot = Number(a[8]);
        var r = { id: uuid(), k: CLOCK[k] ? k : '', t: str(a[1]), m: str(a[2]).replace(/['\u2019\u2032]/g, ''), n: str(a[3]), team: str(a[4]) === 'h' ? 0 : str(a[4]) === 'a' ? 1 : null, d: str(a[5]), c: str(a[6]), un: {}, b: bot > top && top >= 0 && bot <= 1000 ? [pi, top, bot] : null };
        if (!r.k && !r.t && !r.n && !r.d && !r.c) return;
        if (r.t && (un.indexOf('t') >= 0 || L.parseTC(r.t) == null)) r.un.t = 1; if (r.c && (un.indexOf('c') >= 0 || r.c.indexOf('?') >= 0)) r.un.c = 1;
        if (!r.k) { if (un.indexOf('n') >= 0 && r.n) r.un.n = 1; if (un.indexOf('d') >= 0 && r.d) r.un.d = 1; }
        out.push(r);
      });
    });
    /* our own order check: the few timecodes that break an otherwise rising list are marked, never changed */
    var ok = out.filter(function (r) { return !r.un.t && r.t; }), v = ok.map(function (r) { return L.parseTC(r.t); }), first = v[0];
    v = v.map(function (x) { return first != null && x < first - 43200 ? x + 86400 : x; });
    var len = [], prev = [], best = -1; v.forEach(function (x, i) { len[i] = 1; prev[i] = -1; for (var j = 0; j < i; j++) if (v[j] <= x && len[j] + 1 > len[i]) { len[i] = len[j] + 1; prev[i] = j; } if (best < 0 || len[i] > len[best]) best = i; });
    var keep = {}; for (var q = best; q >= 0; q = prev[q]) keep[q] = 1; ok.forEach(function (r, i) { if (!keep[i]) r.un.t = 1; });
    return out;
  }
  /* A written name to a player or team: exact, then a shirt number, then a surname only one player has. */
  function placeName(r, m) {
    var t = teams(m), w = resolveWho(r.n, t); if (w.kind !== 'other') { r.n = w.who; r.team = w.team; return; }
    var q = L.norm(r.n).replace(/^#/, '').trim(), hit = []; if (!q) return;
    t.forEach(function (x, ti) { if (r.team == null || r.team === ti) x.players.forEach(function (p) { if (/^\d+$/.test(q) ? p.number === Number(q) : L.norm(p.name).split(/[\s.]+/).indexOf(q) >= 0) hit.push([ti, p]); }); });
    if (hit.length === 1) { r.team = hit[0][0]; r.n = hit[0][1].name; }
  }
  /* Rows to the shape the app stores. Minutes come from the kick-offs when the log has them, otherwise from what was written. */
  function scanEvents(m, rows) {
    var per = null, on = false, ps = {}, base = Date.parse(m.created_at), t = teams(m), check = {}, evs = rows.map(function (r, i) {
      var tc = r.un.t ? null : L.parseTC(r.t), mk = CLOCK[r.k], ev = Object.assign({}, r.src, { id: r.id, match_id: m.id, user_id: S.uid, tc: tc, evs: r.c, created_at: (r.src && r.src.created_at) || new Date(base + i * 1000).toISOString() });
      if (Object.keys(r.un).length) { var c = check[r.id] = {}; if (r.un.t) c.t = r.t; if (r.un.c) c.c = r.c; if (r.un.n) c.n = 1; if (r.un.d) c.d = 1; }
      if (mk) {
        per = mk[0]; on = !mk[1]; if (on) ps[per] = { ko: tc }; else { ps[per] = ps[per] || { ko: null }; ps[per].ended = true; }
        var st = on && tc != null ? L.minuteInfo(per, tc, tc, sportOf(m)) : { label: '-', value: null }, names = { KO: 'Kick off', HT: 'Half time', '2H': '2nd half', FT: 'Full time', ET: 'Extra time', ETHT: 'ET half time', ET2: 'ET 2nd half', AET: 'End of extra time', P: isRugby(m) ? 'Kicking comp' : 'Penalties' };
        return Object.assign(ev, { period: per, min_label: on ? (per === 'p' ? L.BREAK.p : st.label) : L.BREAK[per], min_val: on && per !== 'p' ? st.value : null, who: '', kind: 'marker', team: null, number: null, what: names[r.k] });
      }
      var wm = r.m.match(/^(\d{1,3})(?:\s*\+\s*(\d{1,2}))?$/), mi = per && on && per !== 'p' && ps[per] && ps[per].ko != null && tc != null ? L.minuteInfo(per, tc, ps[per].ko, sportOf(m)) : null, w = resolveWho(r.n, t);
      if (!mi && per && !on && !wm) mi = { label: L.BREAK[per], value: null };
      if (!mi) mi = wm ? { label: wm[0].replace(/\s/g, '') + "'", value: Number(wm[1]) + Number(wm[2] || 0) } : { label: '-', value: null };
      if (w.kind === 'other' && r.team != null) w.team = r.team;
      var what = r.src && r.src.what === r.d ? {} : { tone: null };
      return Object.assign(ev, what, { period: per || (mi.value == null ? null : Number(wm ? wm[1] : mi.value) > (isRugby(m) ? 40 : 45) ? 'h2' : 'h1'), min_label: mi.label, min_val: mi.value, who: w.who, kind: w.kind, team: w.team, number: w.number, what: r.d });
    });
    if (Object.keys(check).length) ps.scan = { check: check };
    return { events: evs, periods: ps, score: logScore(evs, m) };
  }
  async function reopenCheck(m) {
    var ev, kept = await scanDb(function (s) { return s.get(m.id); });
    try { ev = await loadEvents(m.id); } catch (e) { toast('Could not load this log'); return; }
    var ch = m.periods.scan.check, bx = (kept && kept.b) || {}, rev = {}; Object.keys(CLOCK).forEach(function (k) { rev[CLOCK[k].join()] = k; });
    openCheck(m, ev.map(function (e) {
      var c = ch[e.id] || {}, un = {}; Object.keys(c).forEach(function (k) { un[k] = 1; });
      return { id: e.id, src: e, k: e.kind === 'marker' ? rev[[e.period, e.min_label === L.BREAK[e.period] && e.period !== 'p' ? 1 : 0].join()] || '' : '', t: c.t || (e.tc == null ? '' : tcShort(e.tc)), m: (e.min_label || '').replace(/'/g, ''), n: e.who, team: e.team, d: e.what, c: c.c || e.evs || '', un: un, b: bx[e.id] || null };
    }), (kept && kept.p) || [], false);
  }
  function openCheck(m, rows, pics, fresh) {
    var gone = [], dirty = fresh, cur = null, typing = null, list = h('div', { class: 'sum sclist' }), pill = h('button', { class: 'tochk', type: 'button', onclick: next }), save = h('button', { class: 'btn sm primary', text: 'Save', onclick: keep });
    var body = h('div', { class: 'scn' }, list);
    openModal('', body); var mod = $('modal'), x = mod.querySelector('.mh button'); mod.className = 'modal big sumodal scmodal nmmodal' + (isRugby(m) ? ' nomin' : '');
    [0, 1].forEach(function (i) { mod.style.setProperty(i ? '--away' : '--home', ctColor(teamCt(m, i))); });
    var xb = h('button', { class: 'btn quiet xbtn', 'aria-label': 'Close', text: '\u00d7', onclick: leaveCheck }); x.replaceWith(xb); mod.leave = leaveCheck; mod.unsaved = function () { return dirty || !!(typing && typing.changed()); }; xb.before(h('span', { class: 'sumtools' }, pill, save));
    var ask = h('div', { class: 'scask', hidden: true }, h('span', { text: fresh ? 'Discard this scan?' : 'Discard your changes?' }), h('span', { class: 'pqb' }, h('button', { class: 'btn sm quiet', text: 'Cancel', onclick: function () { ask.hidden = true; } }), h('button', { class: 'btn sm danger', text: 'Discard', onclick: closeModal }))); body.before(ask);
    function leaveCheck() {
      if (typing && typing.changed()) { dirty = true; settle(); }
      if (!dirty) { closeModal(); return; } if (ask.hidden) { shut(); ask.hidden = false; } else ask.hidden = true;
    }
    /* What is typed in an open box counts without pressing Done. False if it can't be used, such as a wrong timecode. */
    function settle() { return !typing || !typing.changed() || typing.done(); }
    function left() { return rows.reduce(function (n, r) { return n + Object.keys(r.un).length; }, 0); }
    function next() { var u = list.querySelector('.unk'); if (u) u.closest('button').click(); }
    function draw() {
      var o = scanEvents(m, rows), at = list.scrollTop, n = left(); list.textContent = ''; cur = typing = null; body.classList.remove('typing');
      mod.querySelector('.mh h2').textContent = m.home + ' ' + L.scoreText(o.score) + ' ' + m.away; pill.hidden = !n; pill.textContent = n + ' to check';
      rows.forEach(function (r, i) {
        var e = o.events[i], cell = function (f, cls, text, name) { return h('button', { type: 'button', class: 'scc ' + cls, 'data-f': f, 'aria-label': name + (text ? ': ' + text : '') + (r.un[f] ? ', unclear' : ''), onclick: function (ev) { edit(r, f, ev.currentTarget, name); } }, f === 'n' && (e.team === 0 || e.team === 1) ? h('span', { class: 'dot t' + e.team }) : null, h('span', { class: r.un[f] ? 'unk' : '', text: text || '\u00a0' })); };
        var tc = cell('t', 'c-tc' + (r.t ? '' : ' none'), r.t ? (r.un.t ? r.t : tcShort(e.tc)) : '--:--:--', 'Timecode');
        if (r.k) { list.appendChild(h('div', { class: 'lr marker' + (CLOCK[r.k][1] ? ' end' : ''), 'data-id': r.id }, tc, h('div', { class: 'c-min' }), h('div', { class: 'mlabel', text: e.what }))); return; }
        list.appendChild(h('div', { class: 'lr', 'data-id': r.id }, tc, h('div', { class: 'c-min', text: e.min_label === '-' ? '' : e.min_label }), cell('n', 'who', r.n, 'Name'), cell('d', 'desc', r.d, 'Description'), cell('c', 'cl', r.c, 'Clip number')));
      });
      if (!PHONE) list.prepend(h('div', { class: 'lh' }, h('span', { text: 'Timecode' }), h('span', { text: 'Min' }), h('span', { text: 'Name' }), h('span', { text: 'Description' }), h('span', { text: 'Clip' }), h('span')));
      list.scrollTop = at;
    }
    function shut() { var p = list.querySelector('.scpop'); if (p) p.remove(); if (cur) cur.classList.remove('on'); cur = typing = null; body.classList.remove('typing'); }
    function edit(r, f, el, name) {
      var was = cur === el; if (!settle()) return; shut(); if (was) return;
      if (!el.isConnected) { var at = list.querySelector('[data-id="' + r.id + '"]'); el = at && at.querySelector('[data-f="' + f + '"]'); if (!el) return; }
      ask.hidden = true; cur = el; el.classList.add('on');
      var val = f === 't' ? r.t : r[f], num = f === 't' || f === 'c', inp = h('input', { class: 'scin' + (num ? ' mono' : ''), value: val, 'aria-label': name, autocomplete: 'off', autocapitalize: f === 'n' ? 'words' : 'off', spellcheck: 'false', enterkeyhint: 'done' });
      if (num && (f === 't' || /^[\d?\s]*$/.test(val))) inp.inputMode = 'numeric';
      function done() {
        var v = inp.value.trim(), tc;
        if (f === 't' && v) { tc = L.parseTC(v); if (v.indexOf('?') < 0 && tc == null || v.replace(/\D/g, '').length < 6 && v.indexOf('?') < 0) { toast('Enter the timecode as 20:22:37'); return false; } if (tc != null) v = tcShort(tc); }
        dirty = dirty || v !== val || r.un[f]; r[f] = v;
        if ((f === 't' || f === 'c') && v.indexOf('?') >= 0) r.un[f] = 1; else delete r.un[f];
        if (f === 'n' && v !== val) { r.team = null; placeName(r, m); }
        draw(); return true;
      }
      typing = { done: done, changed: function () { return inp.value.trim() !== val; } };
      inp.addEventListener('keydown', function (e) { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); done(); } else if (e.key === 'Escape') shut(); });
      var p = pics[r.b ? r.b[0] : 0], crop = null, row = el.closest('.lr');
      var pop = h('div', { class: 'scpop' }, p ? (crop = h('div', { class: 'sccrop' }, h('div', { class: 'scim' }, h('img', { src: p.src, alt: '' })))) : null, h('div', { class: 'scline' }, inp, h('button', { class: 'btn primary', type: 'button', text: 'Done', onclick: done })),
        h('button', { class: 'scdel', type: 'button', text: 'Delete row', onclick: function () { var i = rows.indexOf(r); rows.splice(i, 1); if (r.src) gone.push(r.id); dirty = true; draw(); toastDeleted(function () { rows.splice(i, 0, r); gone = gone.filter(function (g) { return g !== r.id; }); if (mod.contains(list)) draw(); }); } }));
      row.after(pop); body.classList.add('typing');
      if (crop) {  /* that part of the photo, larger, with the line marked. It can be dragged any way, as the line's place is only the reader's estimate. */
        var im = crop.firstChild, W = crop.clientWidth * (PHONE ? 1.7 : 1.15), H = W * p.h / p.w; im.style.width = W + 'px'; im.style.height = H + 'px';
        if (r.b) {
          var top = r.b[1] / 1000 * H, lh = (r.b[2] - r.b[1]) / 1000 * H; im.appendChild(h('div', { class: 'schl', style: 'top:' + (top - 3) + 'px;height:' + (lh + 6) + 'px' }));
          crop.scrollTop = top + lh / 2 - crop.clientHeight / 2;
        }
        var cx = p.x && p.x[f], l = Array.isArray(cx) ? Number(cx[0]) / 1000 * W : NaN, wide = Array.isArray(cx) ? (Number(cx[1]) - Number(cx[0])) / 1000 * W : 0;
        if (l >= 0 && wide > 0) crop.scrollLeft = wide > crop.clientWidth - 24 ? l - 12 : l + wide / 2 - crop.clientWidth / 2;  /* that column in view */
      }
      var q = val.indexOf('?'); inp.focus({ preventScroll: true }); if (num && q >= 0) inp.setSelectionRange(q, q + 1); else inp.setSelectionRange(val.length, val.length);
      var up = function () { if (list.contains(pop)) list.scrollTop = row.offsetTop - list.offsetTop - 6; }; up(); setTimeout(up, 350);
    }
    async function keep() {
      if (!settle()) return;
      if (!rows.length) { toast('Nothing to save'); return; }
      save.disabled = true; var o = scanEvents(m, rows), n = left(), boxes = {}; rows.forEach(function (r) { if (r.b) boxes[r.id] = r.b; });
      await scanKeep(m.id, n && pics.length ? { b: boxes, p: pics.map(function (p) { return { src: p.src, w: p.w, h: p.h, x: p.x }; }), u: S.uid } : null);
      m.periods = o.periods; m.score = o.score; if (!m.ended_at) m.ended_at = new Date().toISOString();
      if (fresh) S.matches.unshift(m); else S.matches = S.matches.map(function (y) { return y.id === m.id ? m : y; });
      saveMatch(m); o.events.forEach(function (e) { queue('events', 'up', e.id, e); }); gone.forEach(function (id) { queue('events', 'del', id); });
      evMem[m.id] = o.events; evLoading[m.id] = Promise.resolve(o.events);
      if (fresh && homeTab !== 'mine' && m.group_ids.indexOf(homeTab) < 0) homeTab = 'mine';  /* so the new log is in view */
      closeModal(); renderHome(); toast(savedText(m));
      if (homeTab !== 'mine') (async function (tab) { for (var i = 0; i < 100 && outbox.some(function (o) { return o.id === m.id; }); i++) await new Promise(function (r) { setTimeout(r, 150); }); if (homeTab === tab) fetchGroupLogs(tab); })(homeTab);
      if (fresh) setTimeout(fetchUsage, 3000);
    }
    draw();
  }
  /* ================= groups ================= */
  /* A group sees the finished logs its members share with it. Other people's logs come from the group_* functions on the
     server, never from the matches table, and are read-only. */
  var groups = [], sentTo = {}, homeTab = 'mine', grpQ = '', grpLogs = {};
  function readGroups() { try { var g = JSON.parse(localStorage.getItem('ml:groups:' + S.uid)); return Array.isArray(g) ? g : []; } catch (e) { return []; } }
  /* A group belongs to one sport. Only the groups and logs of the sport chosen in Settings are shown. */
  /* Groups and sharing are not released yet: only the admin and an account with plans switched on have them. */
  function grpSoon() { var a = readUsageCache() || {}; return !a.admin && !a.credits; }
  function sportGroups(sp) { if (grpSoon()) return []; sp = sp || settings().sport; return groups.filter(function (g) { return sportOf(g) === sp; }); }
  function sportName(sp) { return sp === 'rugby' ? 'Rugby union' : 'Football'; }
  /* Go to the sport of a group or log that has just been opened, joined or made. Returns the words for the message below, if it was a change. */
  function goSport(x) { var sp = sportOf(x); if (sp === settings().sport) return ''; setSettings({ sport: sp }); return '. Switched to ' + sportName(sp).toLowerCase(); }
  function groupById(id) { return groups.filter(function (g) { return g.id === id; })[0] || null; }
  async function fetchGroups() {
    var uid = S.uid;
    try {
      var r = await sb.rpc('my_groups'); if (r.error || !Array.isArray(r.data) || S.uid !== uid) return groups;
      groups = r.data.filter(function (g) { return !grpGone.some(function (x) { return x.id === g.id; }); }); lateGone();
      try { localStorage.setItem('ml:groups:' + uid, JSON.stringify(groups)); } catch (e) {}
      if (homeTab !== 'mine' && homeTab !== '@me' && !groupById(homeTab)) homeTab = 'mine';
      if (!match()) renderHome(); sRedraw();
    } catch (e) { /* offline */ }
    return groups;
  }
  async function fetchGroupLogs(id) {
    /* your own log that is still on its way to the server is shown already */
    var wait = S.matches.filter(function (m) { return m.ended_at && (m.group_ids || []).indexOf(id) >= 0 && outbox.some(function (o) { return o.t === 'matches' && o.op === 'up' && o.id === m.id; }); }).map(function (m) { return Object.assign({}, m, { mine: true }); });
    try {
      var r = id === '@me' ? await sb.rpc('shared_with_me') : await sb.rpc('group_matches', { gid: id }); if (r.error) throw r.error;
      wait.forEach(function (m) { if (!r.data.some(function (x) { return x.id === m.id; })) r.data.push(m); }); if (wait.length) r.data.sort(function (a, b) { return (b.created_at || '').localeCompare(a.created_at || ''); });
      /* and one you have just taken out of the group stays gone while that is still being saved */
      if (id !== '@me') r.data = r.data.filter(function (x) { var y = x.mine && S.matches.filter(function (z) { return z.id === x.id; })[0]; return !y || (y.group_ids || []).indexOf(id) >= 0; });
      r.data.forEach(function (x) { x.shared = true; });
      var same = grpLogs[id] && JSON.stringify(grpLogs[id]) === JSON.stringify(r.data);
      grpLogs[id] = r.data; if (!same && homeTab === id && !match()) drawGroupLogs();
    } catch (e) { if (!grpLogs[id] && homeTab === id && !match()) drawGroupLogs(true); }
  }
  function groupNames(ids) { return (ids || []).map(groupById).filter(Boolean).map(function (g) { return g.name; }); }
  /* A box that opens a list of groups to tick. */
  function groupPick(ids, change, empty, from) {
    ids = ids.slice();
    var txt = h('span', { class: 'gpt' }), btn = h('button', { type: 'button', class: 'gpb', 'aria-haspopup': 'true', 'aria-expanded': 'false' }, txt), list = h('div', { class: 'gpl', hidden: true, role: 'group', 'aria-label': 'Groups' }), el = h('div', { class: 'gpick' }, btn, list);
    btn.insertAdjacentHTML('beforeend', '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.500 4.500 6 8l3.500-3.500"/></svg>');
    function label() { var n = groupNames(ids); txt.textContent = n.length > 2 ? n.length + ' groups' : n.join(', ') || empty; txt.classList.toggle('none', !n.length); btn.title = n.join(', '); }
    function away(e) { if (!el.contains(e.target)) show(false); }
    function esc(e) { if (e.key !== 'Escape') return; if (!el.isConnected) { show(false); return; } e.preventDefault(); e.stopPropagation(); show(false); btn.focus(); }
    function show(o) {
      list.hidden = !o; btn.setAttribute('aria-expanded', String(o));
      window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc, true);
      if (o) { window.addEventListener('pointerdown', away, true); window.addEventListener('keydown', esc, true); }
    }
    from.forEach(function (g) {
      list.appendChild(h('label', null, h('input', { type: 'checkbox', class: 'switch', checked: ids.indexOf(g.id) >= 0, onchange: function (e) { ids = ids.filter(function (x) { return x !== g.id; }); if (e.target.checked) ids.push(g.id); label(); change(ids.slice()); } }), h('span', { text: g.name })));
    });
    btn.addEventListener('click', function () { show(list.hidden); });
    el.open = function () { show(true); }; el.off = function (no) { btn.disabled = no; el.classList.toggle('off', no); if (no) show(false); };
    label(); return el;
  }
  function savedText(m) { var n = groupNames(m.group_ids); return n.length ? 'Log saved and shared with ' + (n.length > 2 ? n.length + ' groups' : n.join(' and ')) : 'Log saved to Past matches'; }
  /* People without an account get an email; the server decides who still needs one. */
  async function mailInvites(id, log) {
    try {
      var soon = new Promise(function (go) { setTimeout(go, 1500); });  /* lets "Invited …" be read first */
      var r = await sb.functions.invoke('invite-email', { body: { id: id } }), lim = r && r.data && r.data.limit; if (!lim) return; await soon;
      toast((log ? 'Shared' : 'Invite saved') + ', but ' + (lim === 'some' ? 'not every email was' : 'no email was') + ' sent: daily limit reached');
      clearTimeout(toast.t); toast.t = setTimeout(function () { $('toast').hidden = true; }, 7000);
    } catch (e) { /* the invite itself is saved */ }
  }
  function groupIcon() { var s = h('span', { class: 'gi', 'aria-hidden': 'true' }); s.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.4"/><path d="M2.8 19.2c.5-3.4 3-5.4 6.2-5.4s5.700 2 6.200 5.400"/><path d="M15.600 4.900a3.300 3.300 0 0 1 0 6.200"/><path d="M17.700 14.200c1.900.7 3.200 2.400 3.500 5"/></svg>'; return s; }
  async function groupCall(fn, args) {
    try { var r = await sb.rpc(fn, args); if (!r.error) return { ok: true, data: r.data }; return { ok: false, why: r.error.message || '' }; } catch (e) { return { ok: false, why: '' }; }
  }
  function groupModal(title, body, footer) { var b = h('div', { class: 'mb grpb' }); body.forEach(function (x) { if (x) b.appendChild(x); }); openModal(title, b, footer); $('modal').classList.add('grpm'); }
  function gsec(title, cls) { var x = h('div', { class: 'grpsec' + (cls ? ' ' + cls : '') }, h('div', { class: 'label', text: title })); for (var i = 2; i < arguments.length; i++) if (arguments[i]) x.appendChild(arguments[i]); return x; }
  function linkUrl(t) { return location.origin + location.pathname.replace(/index\.html$/, '') + '#group=' + t; }
  async function copyLink(t, said) { try { await navigator.clipboard.writeText(linkUrl(t)); toast(said || 'Link copied'); } catch (e) { toast('Press Copy link to copy it'); } }
  /* The same rows on Create new group and on a group's own page: a box with its button to the right. */
  function nameRow(name, save, locked) {  /* save(new name) returns true when it is stored */
    var inp = h('input', { class: 'gname', placeholder: 'Group name', maxlength: '40', 'aria-label': 'Group name', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'done', value: name }), on = false;
    var b = h('button', { class: 'btn', text: 'Edit', 'aria-label': 'Edit group name', onclick: function () { if (el.first) el.first(); else if (on) store(); else { set(true); inp.focus(); inp.select(); } } });
    function set(o) { on = o; inp.readOnly = !o; inp.tabIndex = o ? 0 : -1; inp.classList.toggle('set', !o); b.textContent = o ? 'Save' : 'Edit'; b.setAttribute('aria-label', (o ? 'Save' : 'Edit') + ' group name'); b.disabled = false; }
    async function store() {
      var n = inp.value.replace(/\s+/g, ' ').trim(); if (b.disabled) return; if (!n || n === name) { inp.value = name; set(false); return; }
      b.disabled = true; if (await save(n)) { name = inp.value = n; set(false); } else b.disabled = false;
    }
    inp.addEventListener('keydown', function (e) {
      if (!on) return; if (e.key === 'Enter') { e.preventDefault(); store(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); inp.value = name; set(false); inp.blur(); }
    });
    var el = h('div', { class: 'ginv' }, inp, b); el.inp = inp; el.btn = b; el.lock = function (n) { name = inp.value = n; el.first = null; b.classList.remove('primary'); set(false); }; if (name && locked) set(false); return el;
  }
  async function renameGroup(id, n) {
    var r = await groupCall('rename_group', { gid: id, gname: n }); if (!r.ok) { toast('Could not rename the group. Check your connection.'); return false; }
    toast('Group renamed'); fetchGroups(); return true;
  }
  function linkBox() { var u = h('input', { class: 'gurl', readonly: true, 'aria-label': 'Invite link', placeholder: linkUrl('\u2026').replace(/^https?:\/\//, ''), onclick: function () { u.select(); } }); return u; }
  function linkBtn(go) { return h('button', { class: 'btn primary', text: 'Copy link', title: 'Copy the invite link', onclick: function (e) { go(e.currentTarget); } }); }
  var GROUP_MAX = 50;
  function emailLine(word, done) {
    var mail = h('input', { type: 'email', placeholder: 'Email address', 'aria-label': 'Email address', autocomplete: 'off', spellcheck: 'false' });
    var ok = function () { return /^\S+@\S+\.\S+$/.test(mail.value.trim()); }, b = h('button', { class: 'btn', text: word, disabled: true, onclick: function () { done(mail.value.trim().toLowerCase(), b); } });
    mail.addEventListener('input', function () { b.disabled = !ok(); });
    mail.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); if (!b.disabled) done(mail.value.trim().toLowerCase(), b); } });
    var el = h('div', { class: 'gline' }, mail, b);
    el.take = function () { return ok() ? mail.value.trim().toLowerCase() : ''; }; el.clear = function () { mail.value = ''; b.disabled = true; mail.focus(); };
    return el;
  }
  /* In Settings: your groups; a new group and each group have their own page. */
  var grpNew = null, grpBack = null;
  function openGroups() {
    grpBack = null; if (!setOpen()) openSettings();
    sPage('groups', 'Groups', function () {
      if (grpSoon()) return [h('div', { class: 'gsoon', text: 'Coming soon' })];
      var gs = sportGroups();
      return [sSect('', sRow('plus', 'Create new group', '', function () { if (!noShare('Create groups with Pro')) openNewGroup(); })),
        sSect.apply(null, ['Your groups'].concat(gs.length ? gs.map(function (g) { return sRow('groups', g.name, g.members.length + (g.members.length === 1 ? ' member' : ' members'), function () { openGroup(g.id); }); }) : [h('div', { class: 'srow gnone', text: 'No groups yet' })]))];
    }, { sig: function () { return JSON.stringify([groups, settings().sport, grpSoon()]); } });
    fetchGroups();
  }
  /* Create, next to the name, makes the group and its invite link and then turns into Edit. Inviting opens up once the group exists. */
  function openNewGroup() {
    if (!grpNew || grpNew.id) grpNew = { name: '', id: null, link: '' };
    var d = grpNew, busy = null; d.sport = settings().sport;
    var spb = h('div', { class: 'pside gsport', role: 'group', 'aria-label': 'Sport' }), off = [];
    ['football', 'rugby'].forEach(function (k) { spb.appendChild(h('button', { type: 'button', 'data-s': k, onclick: function () { d.sport = k; drawSport();
    } }, h('span', { text: sportName(k) }))); });
    function drawSport() { spb.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-s') === d.sport)); b.disabled = !!d.id; }); }
    var nm = nameRow(d.name, async function (n) { if (!await renameGroup(d.id, n)) return false; d.name = n; return true; }), inp = nm.inp;
    nm.btn.textContent = 'Create'; nm.btn.setAttribute('aria-label', 'Create group'); nm.btn.classList.add('primary'); nm.first = make;
    var url = linkBox(), lb = linkBtn(async function () {
      if (!d.link) { lb.disabled = true; await getLink(); draw(); }
      if (!d.link) { toast('Could not make the link. Check your connection.'); return; }
      copyLink(d.link);
    });
    async function getLink() { var t = await groupCall('group_link', { gid: d.id, make: true }); if (t.ok && t.data) d.link = t.data; }
    function draw() {
      var named = !!d.name.trim(); if (!d.id) { nm.btn.disabled = !named || !!busy; inp.readOnly = !!busy; }
      drawSport(); off.forEach(function (x) { x.classList.toggle('goff', !d.id); x.inert = !d.id; });  /* inviting opens up after Create */
      url.value = d.link ? linkUrl(d.link).replace(/^https?:\/\//, '') : ''; url.disabled = !d.link; lb.disabled = !d.id;
    }
    /* true once the group exists; a second press while it is being created waits for the same one */
    function make() {
      if (d.id) return Promise.resolve(true);
      if (!d.name.trim()) { toast('Enter a group name first'); inp.focus(); return Promise.resolve(false); }
      if (!busy) { busy = create(); busy.then(function () { busy = null; }); } return busy;
    }
    async function create() {
      if (noShare()) return false;
      var name = d.name.replace(/\s+/g, ' ').trim(); inp.readOnly = true; nm.btn.disabled = true;
      var r = await groupCall('create_group', { gname: name, everyone_admin: false, mails: [], gsport: d.sport });
      if (!r.ok) { busy = null; draw(); toast(/too_many/.test(r.why) ? 'You have reached 20 groups' : 'Could not create the group. Check your connection.'); return false; }
      d.id = r.data; d.name = name; nm.lock(name); var sw = goSport(d); await getLink(); draw(); toast(name + ' created' + sw); await fetchGroups(); return true;
    }
    inp.addEventListener('input', function () { if (d.id) return; d.name = inp.value; draw(); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !d.id) { e.preventDefault(); if (TOUCH) inp.blur(); } });
    draw();
    off = [gsec('Invite users (max ' + GROUP_MAX + ')', '', h('div', { class: 'ginv' }, url, lb))]; draw();
    sPage('newgroup', 'Create new group', function () { return [rugbyOn() ? gsec('Sport', '', spb) : null, gsec('Group name', '', nm)].concat(off); });
    ready(inp);
  }
  /* After a change the page is drawn again, unless it has been left in the meantime. */
  function regroup(id) { if (setOpen() ? setHas('g:' + id) : !$('modalScrim').hidden) openGroup(id); }
  /* Deleting a group: it disappears at once, but is only deleted for everyone when its Undo has ended.
     Noted on this device too, so a tab closed in those seconds still deletes it the next time. */
  var grpGone = [];
  function goneKey() { return 'ml:gdel:' + S.uid; }
  function goneNote(id, on) {
    try { var l = JSON.parse(localStorage.getItem(goneKey()) || '[]').filter(function (x) { return x.id !== id; }); if (on) l.push({ id: id, at: Date.now() }); if (l.length) localStorage.setItem(goneKey(), JSON.stringify(l)); else localStorage.removeItem(goneKey()); } catch (e) {}
  }
  function lateGone() {
    var l = []; try { l = JSON.parse(localStorage.getItem(goneKey()) || '[]'); } catch (e) {}
    l.forEach(function (x) { if (Date.now() - x.at < 60000 || grpGone.some(function (y) { return y.id === x.id; })) return; var g = groupById(x.id); if (g && g.owner) hideGroup(g); else goneNote(x.id); });
  }
  function hideGroup(g, undo) {
    var at = Math.max(0, groups.indexOf(g)), uid = S.uid, tab = homeTab; grpGone.push(g); goneNote(g.id, true);
    groups = groups.filter(function (x) { return x.id !== g.id; }); if (homeTab === g.id) homeTab = 'mine';
    function back() { grpGone = grpGone.filter(function (x) { return x !== g; }); goneNote(g.id); if (!groupById(g.id)) groups.splice(Math.min(at, groups.length), 0, g); if (homeTab === 'mine') homeTab = tab; renderAll(); sRedraw(); }
    renderAll(); if (setHas('g:' + g.id)) openGroups();
    var over = false; if (undo) { toast('Group deleted', 'Undo', function () { over = true; back(); }); toast.grp = g; }
    (async function () {
      while (undo && !over && toast.grp === g && !$('toast').hidden) await new Promise(function (ok) { setTimeout(ok, 200); });
      if (over || S.uid !== uid) return; var r = await groupCall('delete_group', { gid: g.id }); if (S.uid !== uid) return;
      if (!r.ok) { back(); toast('Could not delete ' + g.name + '. Check your connection.'); return; }
      S.matches.forEach(function (x) { if (x.group_ids) x.group_ids = x.group_ids.filter(function (y) { return y !== g.id; }); });
      goneNote(g.id); delete grpLogs[g.id]; await fetchGroups(); grpGone = grpGone.filter(function (x) { return x !== g; }); renderAll();
    })();
  }
  async function dropGroup(g) {
    if (g.owner) { hideGroup(g, true); return true; }
    var me = g.members.filter(function (u) { return u.me; })[0];
    var r = await groupCall('remove_group_member', { gid: g.id, uid: me && me.id });
    if (!r.ok) { toast('That did not work. Check your connection.'); return false; }
    delete grpLogs[g.id]; if (homeTab === g.id) homeTab = 'mine';
    await fetchGroups(); renderAll(); if (setHas('g:' + g.id)) openGroups(); return true;
  }
  /* A row that asks before it does anything. act(button) returns true if the row is to go back to how it was. */
  function sAsk(icon, text, cls, question, word, act) {
    var row = h('div', { class: 'sask' });
    function plain() { row.textContent = ''; row.appendChild(sRow(icon, text, '', ask, cls, true)); }
    function ask() {
      row.textContent = ''; var no = h('button', { class: 'btn sm quiet', text: 'Cancel', onclick: plain }), yes = h('button', { class: 'btn sm danger', text: word, onclick: async function () { yes.disabled = true; if (await act(yes)) plain(); } });
      row.appendChild(h('div', { class: 'srow' }, h('span', { class: 'st gn', text: question }), no, yes)); no.focus({ preventScroll: true });
    }
    plain(); return row;
  }
  function dropRow(g) {
    var word = g.owner ? 'Delete' : 'Leave';
    return sAsk(g.owner ? 'trash' : 'out', word + ' group', 'red', g.owner ? 'Delete for everyone?' : 'Leave this group?', word, async function () { return !await dropGroup(g); });
  }
  function openGroup(id) {
    var g = groupById(id); if (!g) { openGroups(); return; }
    var lb = linkBtn(async function (b) {
      if (g.link) { copyLink(g.link); return; }
      b.disabled = true; var r = await groupCall('group_link', { gid: id, make: true }); b.disabled = false;
      if (!r.ok) { toast('Could not make the link. Check your connection.'); return; }
      await fetchGroups(); regroup(id); copyLink(r.data);
    });
    var url = linkBox(); if (g.link) url.value = linkUrl(g.link).replace(/^https?:\/\//, ''); else url.disabled = true;
    var ubox = h('div', { class: 'gub' + (g.link ? ' on' : '') }, url, g.link ? h('button', { class: 'hkx', type: 'button', 'aria-label': 'Turn off link', title: 'Turn off link', onclick: askLink }, sIcon('x', 'xi')) : null), inv = h('div');
    function drawInv() { inv.className = 'ginv'; inv.textContent = ''; inv.appendChild(ubox); inv.appendChild(lb); } drawInv();
    function askLink() {
      var no = h('button', { class: 'btn sm quiet', text: 'Cancel', onclick: drawInv }), yes = h('button', { class: 'btn sm danger', text: 'Turn off', onclick: async function () {
        yes.disabled = true; var r = await groupCall('group_link', { gid: id, make: false }); if (!r.ok) { toast('Could not turn it off. Check your connection.'); drawInv(); return; }
        await fetchGroups(); regroup(id); toast('Link turned off');
      } });
      inv.className = 'gask'; inv.textContent = ''; inv.appendChild(h('span', { class: 'gn', text: 'Turn off this link?' })); inv.appendChild(h('span', { class: 'pqb' }, no, yes)); no.focus({ preventScroll: true });
    }
    var mem = h('div', { class: 'glist' });
    g.members.forEach(function (u) {
      var row = h('div', { class: 'grow' });
      function plain() {
        row.textContent = ''; row.appendChild(h('span', { class: 'gn', text: u.name + (u.me ? ' (you)' : '') }));
        if (u.owner) row.appendChild(h('span', { class: 'gc', text: 'Owner' }));
        if (g.owner && !u.owner && !u.me) row.appendChild(h('button', { class: 'btn sm quiet', text: 'Remove', onclick: ask }));
      }
      function ask() {
        row.textContent = ''; row.appendChild(h('span', { class: 'gn', text: 'Remove ' + u.name + '?' }));
        row.appendChild(h('span', { class: 'pqb' }, h('button', { class: 'btn sm quiet', text: 'Cancel', onclick: plain }), h('button', { class: 'btn sm danger', text: 'Remove', onclick: async function () {
          var r = await groupCall('remove_group_member', { gid: id, uid: u.id }); if (!r.ok) { plain(); toast('Could not remove them. Check your connection.'); return; }
          await fetchGroups(); regroup(id);
        } })));
      }
      plain(); mem.appendChild(row);
    });
    var people = [g.owner ? gsec('Group name', '', nameRow(g.name, async function (n) { if (!await renameGroup(id, n)) return false; await fetchGroups(); regroup(id); return true; }, true)) : null,
      g.owner ? gsec('Invite users (max ' + GROUP_MAX + ')', '', inv) : null], list = gsec(g.members.length + (g.members.length === 1 ? ' member' : ' members'), 'fill', mem);
    if (setOpen()) { sPage('g:' + id, g.name, function () { return people.concat(list, h('div', { class: 'sbot' }, sSect('', dropRow(g)))); }, { cls: 'gpage' }); return; }
    groupModal(g.name, people.concat(list),
      [h('button', { class: 'btn backb', text: 'Back', onclick: function () { var b = grpBack; grpBack = null; if (b) b(); else openGroups(); } }), h('button', { class: 'btn primary', text: 'Done', onclick: closeModal })]);
  }
  /* One-off shares: sentTo is who you shared your own logs with; logs others shared with you sit under their own tab. */
  async function fetchShared() {
    var uid = S.uid; if (!uid) return;
    try {
      var r = await Promise.all([sb.rpc('my_shares'), sb.rpc('shared_with_me')]); if (S.uid !== uid) return;
      var was = JSON.stringify([sentTo, grpLogs['@me']]);
      if (!r[0].error && r[0].data) sentTo = r[0].data;
      if (!r[1].error && Array.isArray(r[1].data)) { r[1].data = noRugby(r[1].data); r[1].data.forEach(function (x) { x.shared = true; }); grpLogs['@me'] = r[1].data; if (homeTab === '@me' && !sharedLogs().length) homeTab = 'mine'; }
      if (!match() && JSON.stringify([sentTo, grpLogs['@me']]) !== was) renderHome();
      showShared();
    } catch (e) { /* offline */ }
  }
  function sharedLogs() { return (grpLogs['@me'] || []).filter(ofSport); }
  function ofSport(m) { return sportOf(m) === settings().sport; }
  function showShared() {
    if (!S.uid || match() || overlayOpen()) return;
    var key = 'ml:shr:' + S.uid, seen = []; try { seen = JSON.parse(localStorage.getItem(key)) || []; } catch (e) {}
    var fresh = (grpLogs['@me'] || []).filter(function (x) { return seen.indexOf(x.id) < 0 && Date.now() - new Date(x.at) < 7 * 864e5; }), x = fresh[0]; if (!x) return;
    fresh = fresh.filter(function (y) { return y.by === x.by && sportOf(y) === sportOf(x); });  /* one person at a time */
    try { localStorage.setItem(key, JSON.stringify(seen.concat(fresh.map(function (y) { return y.id; })).slice(-100))); } catch (e) {}
    var one = fresh.length === 1;
    var body = h('div', { class: 'mb shrl' }); fresh.slice(0, 5).forEach(function (y) { body.appendChild(h('div', null, h('span', { text: logName(y) }), h('span', { class: 'shrd', text: fmtDate(y.created_at) }))); });
    openModal(x.by + ' shared ' + (one ? 'a log' : fresh.length + ' logs') + ' with you', body,
      [h('button', { class: 'btn primary', text: 'View', onclick: function () { goSport(x); homeTab = '@me'; grpQ = ''; renderHome(); if (one) openSummary(x); else closeModal(); } })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  function logName(x) { return x.home + ' ' + L.scoreText(x.score) + ' ' + x.away; }
  function sharedNames(m) { return groupNames(m.group_ids).concat(sentTo[m.id] || []); }
  /* Everything about sharing one finished log. Each choice is saved as it is made. */
  function openShare(x) {
    stackModal();
    var had = (x.group_ids || []).length || (sentTo[x.id] || []).length, may = !credits() || credits().share; if (!had && noShare()) return;
    var mails = (sentTo[x.id] || []).slice(), here = function () { return $('modal').contains(chips) && !$('modalScrim').hidden; };
    function refresh() { if (!match()) renderHome(); }
    var tick = h('div', { class: 'gpills' });
    var gs = sportGroups(sportOf(x));
    gs.forEach(function (g) {
      tick.appendChild(h('label', null, h('input', { type: 'checkbox', class: 'switch', checked: (x.group_ids || []).indexOf(g.id) >= 0, onchange: function (e) {
        if (e.target.checked && noShare()) return;
        x.group_ids = (x.group_ids || []).filter(function (y) { return y !== g.id; }); if (e.target.checked) x.group_ids.push(g.id);
        saveMatch(x); delete grpLogs[g.id]; refresh();
      } }), h('span', { text: g.name })));
    });
    var inp = h('input', { placeholder: 'Group name', maxlength: '40', 'aria-label': 'Group name', autocomplete: 'off', spellcheck: 'false' }), mk = h('button', { class: 'btn', text: 'Create', disabled: true, onclick: create });
    inp.addEventListener('input', function () { mk.disabled = !inp.value.trim(); });
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); create(); } });
    async function create() {
      var name = inp.value.replace(/\s+/g, ' ').trim(); if (!name || mk.disabled) return; mk.disabled = true;
      var r = await groupCall('create_group', { gname: name, everyone_admin: false, mails: [], gsport: sportOf(x) });
      if (!r.ok) { mk.disabled = false; toast(/too_many/.test(r.why) ? 'You have reached 20 groups' : 'Could not create the group. Check your connection.'); return; }
      x.group_ids = (x.group_ids || []).concat(r.data); saveMatch(x); await groupCall('group_link', { gid: r.data, make: true }); await fetchGroups(); refresh();
      toast(name + ' created with this log in it'); if (here()) { grpBack = function () { openShare(x); }; openGroup(r.data); }
    }
    var line = emailLine('Share', async function (to, b) {
      if (noShare()) return;
      if (to === S.email.toLowerCase()) { toast('This is your own log'); return; }
      if (mails.indexOf(to) >= 0) { line.clear(); return; }
      b.disabled = true; var r = await groupCall('share_match', { mid: x.id, mail: to });
      if (!r.ok) { b.disabled = false; toast(/bad_email/.test(r.why) ? 'Check the email address' : /too_many/.test(r.why) ? 'A log can be shared with up to 20 people' : 'Could not share it. Check your connection.'); return; }
      mails.push(to); sentTo[x.id] = mails.slice(); mailInvites(x.id, true); drawChips(); chips.scrollTop = chips.scrollHeight; refresh(); if (here()) line.clear(); toast('Shared with ' + to);
    });
    var chips = h('div', { class: 'gchips' });
    function drawChips() {
      chips.textContent = ''; chips.hidden = !mails.length;
      mails.forEach(function (e) { chips.appendChild(h('span', { class: 'gchip' }, h('span', { text: e }), h('button', { 'aria-label': 'Stop sharing with ' + e, title: 'Stop sharing', text: '\u00d7', onclick: async function (ev) {
        ev.currentTarget.disabled = true; var r = await groupCall('unshare_match', { mid: x.id, mail: e }); if (!r.ok) { drawChips(); toast('Could not stop sharing. Check your connection.'); return; }
        mails = mails.filter(function (y) { return y !== e; }); sentTo[x.id] = mails.slice(); if (!mails.length) delete sentTo[x.id]; drawChips(); refresh();
      } }))); });
    }
    drawChips();
    groupModal('Share ' + logName(x), [
      gs.length ? gsec('Share to existing group', '', tick) : null,
      may ? gsec('Share to new group', '', h('div', { class: 'gline' }, inp, mk)) : null,
      may || mails.length ? gsec('Share with individual users', '', may ? line : null, chips) : null,
      hasNotes(x) ? h('label', { class: 'gadm' }, h('input', { type: 'checkbox', class: 'switch', checked: !!x.share_notes, onchange: function (e) { x.share_notes = e.target.checked; saveMatch(x); } }), 'Add notes') : null],
      [h('button', { class: 'btn backb', text: 'Back', onclick: function () { if (stacked) closeModal(); else openSummary(x); } }), h('button', { class: 'btn primary', text: 'Done', onclick: closeModal })]);
    $('modal').classList.add('shrm');
    $('modal').querySelector('.mh h2').after(h('span', { class: 'shrd', text: fmtDate(x.created_at) }));
  }
  /* Opened from a group link: ask before joining. */
  /* The link of an invite email was opened while signed in with another address. */
  function wrongMail(mail) {
    openModal('This invite is for another email', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.6;overflow-wrap:anywhere' }, 'It was sent to ', h('b', { style: 'color:var(--text);font-weight:600', text: mail }), '. You\u2019re signed in as ', h('b', { style: 'color:var(--text);font-weight:600', text: S.email }), '.')),
      [h('button', { class: 'btn', text: 'Close', onclick: closeModal }), h('button', { class: 'btn primary', 'data-t': 'Switch account', text: 'Switch account', onclick: function (e) { leave(e.currentTarget, function () { joinMail = mail; authMode = 'up'; $('aEmail').value = mail; }); } })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  async function checkLink() {
    if (S.uid && refToken()) { dropRef(); if (refOpened) toast('Referral links only work for new accounts'); } refOpened = false;
    if (joinMail && S.uid && !match() && !overlayOpen()) { var im = joinMail; joinMail = ''; if (im.toLowerCase() !== S.email.toLowerCase()) { wrongMail(im); return; } }
    var t = linkToken() || S.metaLink; if (!t || !S.uid || match() || overlayOpen()) return;
    if (!readUsageCache()) await fetchUsage(); if (grpSoon()) { dropLink(); S.metaLink = ''; toast('Groups are coming soon'); return; }
    var r = await groupCall('link_preview', { tok: t }); if (!r.ok || match() || overlayOpen()) return;
    var v = r.data; dropLink(); S.metaLink = ''; try { localStorage.setItem('ml:joined', t); } catch (e) {}
    if (!v || !noRugby([v]).length) { toast('That group link no longer works'); return; }
    if (v.member) { var sw = goSport(v); homeTab = v.id; renderHome(); toast('You are already in ' + v.name + sw); return; }
    if (v.full) { toast(v.name + ' is full'); return; }
    var go = h('button', { class: 'btn primary', text: 'Join', onclick: async function () {
      go.disabled = true; var j = await groupCall('join_by_link', { tok: t });
      if (!j.ok) { go.disabled = false; toast(/group_full/.test(j.why) ? v.name + ' is full' : /no_link/.test(j.why) ? 'That group link no longer works' : 'Could not join. Check your connection.'); return; }
      var sw = goSport(v); homeTab = v.id; await fetchGroups(); closeModal(); toast('You joined ' + v.name + sw);
    } });
    openModal('Join ' + v.name + '?', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: v.by + ' invited you to join a ' + (isRugby(v) ? 'rugby ' : '') + 'group.' })), [go]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  window.addEventListener('hashchange', function () { var jm = mailFromUrl(); if (jm) { joinMail = jm; if (S.uid) checkLink(); else { authMode = 'up'; $('aEmail').value = jm; renderAuth(); } return; } if (refFromUrl()) { refOpened = true; if (S.uid) checkLink(); else { authMode = 'up'; renderAuth(); } return; } if (!linkFromUrl()) return; if (S.uid) checkLink(); else { authMode = 'up'; renderAuth(); } });
  function groupTabs() {
    var t = h('div', { class: 'gtabs', role: 'tablist', 'aria-label': 'Past matches' }), saved = settings().tabs;
    function rank(g) { var i = saved.indexOf(g.id); return i < 0 ? 999 : i; }  /* a tab that is new goes last */
    [{ id: 'mine', name: 'All' }].concat(sportGroups(), sharedLogs().length ? [{ id: '@me', name: 'Shared with me' }] : []).map(function (g, i) { return { g: g, i: i }; }).sort(function (a, b) { return rank(a.g) - rank(b.g) || a.i - b.i; }).forEach(function (o) {
      var g = o.g;
      t.appendChild(h('button', { role: 'tab', 'data-tab': g.id, 'aria-selected': String(homeTab === g.id), text: g.name, onclick: function () { if (homeTab === g.id) return; homeTab = g.id; grpQ = ''; renderHome(); } }));
    });
    dragTabs(t);
    return t;
  }
  /* Drag a tab sideways to move it; a plain click still opens it. The order is saved with the account. */
  var tabDrag = null;
  function dragTabs(t) {
    t.addEventListener('pointerdown', function (e) {
      var b = e.target.closest('button'); if (!b || e.button || e.pointerType === 'touch' || t.children.length < 2) return;
      var x0 = e.clientX, moved = false;
      function move(ev) {
        if (!moved) { if (Math.abs(ev.clientX - x0) < 6) return; moved = true; tabDrag = {}; b.classList.add('drag'); t.classList.add('dragging'); }
        var dx = ev.clientX - x0, box = t.getBoundingClientRect(), at = b.offsetLeft + dx;
        at = Math.max(t.firstChild.offsetLeft, Math.min(at, t.lastChild.offsetLeft + t.lastChild.offsetWidth - b.offsetWidth)); dx = at - b.offsetLeft;
        var was = b.offsetLeft, p = b.previousSibling, n = b.nextSibling;
        if (p && at < p.offsetLeft + p.offsetWidth / 2) t.insertBefore(b, p);
        else if (n && at + b.offsetWidth > n.offsetLeft + n.offsetWidth / 2) t.insertBefore(n, b);
        var shift = b.offsetLeft - was; x0 += shift; b.style.transform = 'translateX(' + (dx - shift) + 'px)';
        if (ev.clientX > box.right - 20) t.scrollLeft += 8; else if (ev.clientX < box.left + 20) t.scrollLeft -= 8;
      }
      function up(ev) {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
        if (!moved) return;
        /* the click that follows a drag must not open the tab */
        window.addEventListener('click', stop, true); setTimeout(function () { window.removeEventListener('click', stop, true); }, 0);
        var again = tabDrag && tabDrag.again; tabDrag = null; b.classList.remove('drag'); t.classList.remove('dragging'); b.style.transform = '';
        var ids = Array.prototype.map.call(t.children, function (c) { return c.getAttribute('data-tab'); });
        setSettings({ tabs: ids.concat(settings().tabs.filter(function (id) { return ids.indexOf(id) < 0 && (id === '@me' || groupById(id)); })) });
        if (again) renderHome();
      }
      function stop(ev) { ev.preventDefault(); ev.stopPropagation(); }
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    });
  }
  /* Searching: every part typed has to fit. Teams, competition and who logged it by word, the result as shown (2-1 or 2:1),
     the date as 27 Dec, December, 27/12, 27.12.26 or a year. */
  function findMatches(all) {
    var tests = [], q = grpQ.toLowerCase();
    function part(re, make) { q = q.replace(re, function () { tests.push(make(arguments)); return ' '; }); }
    function year(y, d) { return !y || (y.length === 2 ? y === String(d.getFullYear()).slice(2) : String(d.getFullYear()).indexOf(y) === 0); }
    part(/(^|\s)(\d{4})-(\d{1,2})-(\d{1,2})(?=\s|$)/g, function (a) { return function (m, d) { return d.getFullYear() === +a[2] && d.getMonth() + 1 === +a[3] && d.getDate() === +a[4]; }; });
    part(/(^|\s)(\d{1,2})([\/.-])(\d{1,2})(?:\3(\d{1,4}))\3?(?=\s|$)|(^|\s)(\d{1,2})[\/.](\d{0,2})[\/.]?(?=\s|$)/g, function (a) {
      var day = a[2] || a[7], mon = a[2] ? a[4] : a[8], y = a[5];
      return function (m, d) { return d.getDate() === +day && (!mon || d.getMonth() + 1 === +mon) && year(y, d); };
    });
    part(/(^|\s)(\d{1,3})\s*[-\u2013:]\s*(\d{0,3})(?=\s|$)/g, function (a) { return function (m, d) {
      var sc = m.score || {}, hit = (Number(sc.h) || 0) === +a[2] && (a[3] === '' || (Number(sc.a) || 0) === +a[3]);
      return hit || (a[3] !== '' && d.getDate() === +a[2] && d.getMonth() + 1 === +a[3]);  /* 27-12 can be a date too */
    }; });
    L.norm(q).split(' ').filter(Boolean).forEach(function (w) {
      var n = /^(\d{1,4})(st|nd|rd|th)?$/.exec(w);
      tests.push(function (m, d, t, mon) { return t.indexOf(w) >= 0 || (n ? d.getDate() === +n[1] || (n[1].length > 2 && year(n[1], d)) : w.length > 2 && mon.indexOf(w) === 0); });
    });
    return all.filter(function (m) {
      var d = new Date(m.created_at), t = L.norm([m.home, m.away, m.competition, m.by || ''].join(' ')), mon = isNaN(d) ? '' : d.toLocaleDateString('en-GB', { month: 'long' }).toLowerCase();
      return tests.every(function (f) { return f(m, d, t, mon); });
    });
  }
  function drawGroupLogs(failed) {
    var box = $('glogs'); if (!box) return;
    var all = homeTab === '@me' && grpLogs['@me'] ? sharedLogs() : grpLogs[homeTab];
    box.textContent = '';
    if (!all) { box.appendChild(h('div', { class: 'pempty', text: failed ? 'Could not load these logs. Check your connection.' : 'Loading\u2026' })); return; }
    var list = findMatches(all);
    if (!list.length) { box.appendChild(h('div', { class: 'pempty', text: all.length ? 'No matches found' : 'No shared logs yet' })); return; }
    var card = null;
    list.forEach(function (m) {
      card = monthCard(box, m, card);
      function pre() { loadEvents(m.id, true).catch(function () {}); }
      var row = h('div', { class: 'prow' }), my = m.mine && homeTab !== '@me' ? S.matches.filter(function (y) { return y.id === m.id; })[0] : null, own = SCAN && my && toCheck(my) ? my : null, gid = homeTab; card.appendChild(row);
      function plain() {
        row.textContent = ''; row.classList.remove('asking', 'swipe');
        row.appendChild(h.apply(null, ['button', { class: 'pmain', title: 'View log', onclick: function () { if (own) reopenCheck(own); else openSummary(m); }, onpointerenter: pre, onfocus: pre }].concat(matchMain(m, m.mine ? (((S.profile && S.profile.display_name) || '').trim().split(' ')[0] + ' (you)').trim() : m.by, own ? 'To check' : ''))));
        if (homeTab === '@me') rowDel(row, 'Remove from my list', ask, plain); else if (my) rowDel(row, 'Remove from group', askGroup, plain);
      }
      /* only your own logs: it leaves this group and stays in your Past matches */
      function askGroup() {
        var gn = (groupById(gid) || {}).name || 'this group'; row.textContent = ''; row.classList.remove('swipe'); row.classList.add('asking');
        row.appendChild(h('span', { class: 'pq' }, 'Remove ' + m.home + ' v ' + m.away + ' from ' + gn + '?'));
        row.appendChild(h('span', { class: 'pqb' }, h('button', { class: 'btn sm quiet', text: 'Cancel', onclick: plain }), h('button', { class: 'btn sm danger', text: 'Remove', onclick: function () {
          my.group_ids = (my.group_ids || []).filter(function (y) { return y !== gid; }); saveMatch(my);
          grpLogs[gid] = (grpLogs[gid] || []).filter(function (y) { return y.id !== m.id; }); renderHome(); toast('Log removed from ' + gn);
        } })));
      }
      function ask() {
        row.textContent = ''; row.classList.remove('swipe'); row.classList.add('asking');
        row.appendChild(h('span', { class: 'pq', text: 'Remove ' + m.home + ' v ' + m.away + ' from your list?' }));
        row.appendChild(h('span', { class: 'pqb' }, h('button', { class: 'btn sm quiet', text: 'Cancel', onclick: plain }), h('button', { class: 'btn sm danger', text: 'Remove', onclick: async function () {
          var r = await groupCall('drop_shared', { mid: m.id }); if (!r.ok) { plain(); toast('Could not remove it. Check your connection.'); return; }
          grpLogs['@me'] = (grpLogs['@me'] || []).filter(function (y) { return y.id !== m.id; }); if (!sharedLogs().length) homeTab = 'mine'; renderHome();
        } })));
      }
      plain();
    });
  }
  /* What a row of Past matches shows: the two teams either side of the score, with date and competition below. tag: "To check", by: who logged it (groups). */
  function matchMain(m, by, tag, icons) {
    function dot(i) { return h('i', { class: 'pdot', style: 'background:' + ctColor(teamCt(m, i)) }); }
    var d = new Date(m.created_at), ok = !isNaN(d), sc = m.score || {}, g = [Number(sc.h) || 0, Number(sc.a) || 0], pk = sc.ph || sc.pa ? [sc.ph || 0, sc.pa || 0] : null, more = [by ? h('span', { class: 'pbyn', title: 'Logged by ' + m.by, text: by }) : null, tag ? h('span', { class: 'tochk', text: tag }) : m.sample ? h('span', { class: 'tochk psam', text: 'Sample' }) : null];  /* sample: one of the logs every new account starts with */
    return [h('span', { class: 'pteam ph' }, dot(0), h('span', { class: 'ptn', text: m.home })), h('b', { class: 'pscore', text: g.join('\u2013') }), h('span', { class: 'pteam pa' }, h('span', { class: 'ptn', text: m.away }), dot(1)),
      h('span', { class: 'pmore' }, h('span', { text: [ok ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '', m.competition || '', pk ? pk.join('\u2013') + (sc.r ? ' kicks' : ' pens') : ''].filter(Boolean).join(' \u00b7 ') + (by ? ' \u00b7' : '') }), more[0], more[1], icons || null)];
  }
  /* The card of the month a match belongs to, started when the month changes. */
  function monthCard(box, m, last) {
    var d = new Date(m.created_at), mon = isNaN(d) ? '' : d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    if (!last || last.mon !== mon) { if (mon) box.appendChild(h('div', { class: 'pmonth', text: mon })); last = h('div', { class: 'pcard' }); last.mon = mon; box.appendChild(last); }
    return last;
  }
  /* The button that takes a match off the list. On a touch screen it sits beside the row and is swiped into view: the row itself scrolls.
     Only one row is ever open: starting on another one closes a swiped row and takes back an open question. back: draws the row as normal. */
  var swiped = null;
  function rowDel(row, label, ask, back) {
    var b = h('button', { class: 'pdel', 'aria-label': label, title: label, onclick: function () { shutRows(row); ask(); } }); row.shut = back;
    if (!TOUCH) { b.textContent = '\u00d7'; row.appendChild(b); return; }
    b.appendChild(sIcon('trash')); row.classList.add('swipe'); row.appendChild(b); row.scrollLeft = 0;
    row.ontouchstart = function () { swiped = row; if (row.sliding) stopSlide(row); };
    row.onscroll = function () { if (row === swiped && row.scrollLeft >= 12) shutRows(row); };  /* not a row that is only sliding back */
  }
  /* Slides a row back in 0.2 s by moving its own scroll position. The system's smooth scrolling takes longer, and a slide drawn over a jump flickers on an iPhone.
     Snapping is off meanwhile, or it would pull against it. A finger on the row takes over. */
  function slideShut(r) {
    if (r.sliding) return; var x = r.scrollLeft, t0 = 0, run = r.sliding = {}; r.style.scrollSnapType = 'none';
    (function step(now) {
      if (r.sliding !== run) return; if (!t0 && now) t0 = now;
      var t = calm() ? 1 : now ? Math.min(1, (now - t0) / 200) : 0;
      if (now) r.scrollLeft = Math.round(x * Math.pow(1 - t, 2));
      if (t < 1) requestAnimationFrame(step); else stopSlide(r);
    })();
  }
  function stopSlide(r) { r.sliding = null; r.style.scrollSnapType = ''; }
  function shutRows(but) {
    document.querySelectorAll('.prow.swipe,.prow.asking').forEach(function (r) {
      if (r === but) return;
      if (r.classList.contains('asking')) { if (r.shut) r.shut(); } else if (r.scrollLeft > 0) slideShut(r);
    });
  }
  /* ================= export a finished log ================= */
  function saveFile(blob, name) {
    if (TOUCH && navigator.canShare && window.File) {
      var f = new File([blob], name, { type: blob.type.split(';')[0] });
      if (navigator.canShare({ files: [f] })) {
        navigator.share({ files: [f] }).catch(function (e) { if (e && e.name === 'NotAllowedError') toast('Your file is ready', 'Open', function () { navigator.share({ files: [f] }).catch(function () {}); }); });
        return;
      }
    }
    var a = h('a', { href: URL.createObjectURL(blob), download: name }); document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 20000);
  }
  function longDate(iso) { try { return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }); } catch (e) { return ''; } }
  function fileName(x, score, ext) { return (x.home + ' ' + score + ' ' + x.away + ' ' + longDate(x.created_at)).replace(/\u2013/g, '-').replace(/[\\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) + '.' + ext; }
  function isBreak(r) { return r.min_label === L.BREAK[r.period] && r.period !== 'p'; }
  /* Rugby has no minutes: its clock stops, so a minute worked out from kick-off would soon be wrong. */
  var CSV_HEAD = ['Timecode', 'Minute', 'Team', 'Name', 'Description', 'Clip'];
  function csvRows(x, events) {
    var rug = isRugby(x); function min(r) { return rug || isBreak(r) || r.min_label === '-' ? '' : r.min_label; }
    return events.map(function (r) {
      if (r.kind === 'marker') return [tcShort(r.tc), min(r), '', '', r.what, r.evs || ''];
      return [r.tc == null ? '' : tcShort(r.tc), rug || r.min_label === '-' ? '' : r.min_label, r.team === 0 ? x.home : r.team === 1 ? x.away : '', r.who, r.what, r.evs || ''];
    });
  }
  function csvText(rows) {
    /* spreadsheets set to a decimal comma expect semicolons between the columns */
    var sep = (1.1).toLocaleString().indexOf(',') > 0 ? ';' : ',';
    function cell(v) { v = String(v == null ? '' : v); if (/^([=@\t]|[+\-].)/.test(v)) v = "'" + v; return /[",;\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }  /* never lets a description run as a formula */
    return '\ufeff' + rows.map(function (r) { return r.map(cell).join(sep); }).join('\r\n') + '\r\n';
  }
  function exportCsv(x, events, score) { saveFile(new Blob([csvText([CSV_HEAD].concat(csvRows(x, events)).map(function (r) { return isRugby(x) ? r.filter(function (v, i) { return i !== 1; }) : r; }))], { type: 'text/csv;charset=utf-8' }), fileName(x, score, 'csv')); }
  /* The PDF maker and its fonts are only fetched the first time someone exports one. */
  var pdfKit = null;
  function loadPdfKit() {
    function font(n) { return fetch('vendor/' + n).then(function (r) { if (!r.ok) throw 0; return r.arrayBuffer(); }).then(function (b) { var u = new Uint8Array(b), t = ''; for (var i = 0; i < u.length; i += 8192) t += String.fromCharCode.apply(null, u.subarray(i, i + 8192)); return btoa(t); }); }
    if (!pdfKit) pdfKit = Promise.all([new Promise(function (ok, no) { var s = h('script', { src: 'vendor/jspdf.umd.min.js' }); s.onload = ok; s.onerror = no; document.head.appendChild(s); }), font('pdf-regular.ttf'), font('pdf-semibold.ttf')]).catch(function (e) { pdfKit = null; throw e; });
    return pdfKit;
  }
  async function exportPdf(x, events, score) { var f = await pdfOf(x, events, score); saveFile(f.blob, f.name); }
  async function pdfOf(x, events, score) {
    var kit = await loadPdfKit(), d = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' });
    ['regular', 'semibold'].forEach(function (n, i) { d.addFileToVFS(n + '.ttf', kit[i + 1]); d.addFont(n + '.ttf', 'tc', i ? 'bold' : 'normal'); });
    var M = 40, W = d.internal.pageSize.getWidth(), H = d.internal.pageSize.getHeight(), end = H - 46, y = 0;
    var rug = isRugby(x), nx = rug ? 78 : 112, cols = [M, M + 66, M + nx, M + nx + 134, W - M - 46], wide = [60, 40, 122, W - M - 46 - (M + nx + 134) - 12, 46];
    function font(bold, size, c) { d.setFont('tc', bold ? 'bold' : 'normal'); d.setFontSize(size); d.setTextColor(c || '#1a1a1a'); }
    function fit(t, w) { t = String(t || ''); if (d.getTextWidth(t) <= w) return t; while (t && d.getTextWidth(t + '\u2026') > w) t = t.slice(0, -1); return t + '\u2026'; }
    function heads() { font(false, 8, '#777777'); ['TIMECODE', 'MINUTE', 'NAME', 'DESCRIPTION', 'CLIP'].forEach(function (t, i) { if (!rug || i !== 1) d.text(t, cols[i], y); }); y += 7; d.setDrawColor('#d5d5d2'); d.setLineWidth(.6); d.line(M, y, W - M, y); }
    function room(need, table) { if (y + need <= end) return; d.addPage(); y = M + 6; if (table) heads(); }
    var hex = [0, 1].map(function (i) { return cssHex(ctColor(teamCt(x, i))); });
    d.setProperties({ title: x.home + ' ' + score + ' ' + x.away, creator: 'Timecode' });
    y = M + 14; font(true, 18); d.splitTextToSize(x.home + ' ' + score + ' ' + x.away, W - 2 * M).forEach(function (t) { d.text(t, M, y); y += 22; });
    font(false, 10, '#666666'); y -= 4; d.text(fit([x.competition, longDate(x.created_at), 'Logged by ' + (x.shared ? x.by : (S.profile && S.profile.display_name) || S.email)].filter(Boolean).join('  \u00b7  '), W - 2 * M), M, y); y += 28;
    heads();
    events.forEach(function (r) {
      if (r.kind === 'marker') {
        room(30, true); d.setFillColor(isBreak(r) ? '#ecb92e' : '#38c97b'); d.rect(M, y + 3, W - 2 * M, 20, 'F');
        font(true, 9.5, '#101510'); d.text(tcShort(r.tc), M + 6, y + 16.5); if (!rug && !isBreak(r)) d.text(String(r.min_label || ''), cols[1], y + 16.5); d.text(fit(String(r.what || '').toUpperCase(), 300), cols[2], y + 16.5); y += 26; return;
      }
      font(false, 10); var lines = d.splitTextToSize(String(r.what || ''), wide[3]), need = Math.max(1, lines.length) * 13 + 9; room(need, true);
      var b = y + 14.5; font(false, 10, '#8a6900'); d.text(r.tc == null ? '' : tcShort(r.tc), cols[0], b); font(true, 10); d.text(rug || r.min_label === '-' ? '' : String(r.min_label || ''), cols[1], b);
      if (r.team === 0 || r.team === 1) { d.setFillColor(hex[r.team]); d.setDrawColor('#bbbbbb'); d.setLineWidth(.4); d.circle(cols[2] + 3, b - 3.5, 3, 'FD'); }
      font(false, 10); d.text(fit(r.who, wide[2] - 12), cols[2] + 12, b); lines.forEach(function (t, i) { d.text(t, cols[3], b + i * 13); }); font(true, 10, '#157a47'); d.text(fit(r.evs, wide[4]), cols[4], b);
      y += need; d.setDrawColor('#e6e6e3'); d.setLineWidth(.5); d.line(M, y, W - M, y);
    });
    if (!events.length) { font(false, 10, '#666666'); d.text('Nothing was logged in this match', M, y + 18); y += 24; }
    var notes = parseNotes(x.notes);
    if (notes.length) {
      room(60); y += 28; font(true, 12); d.text('Notes', M, y); y += 6;
      notes.forEach(function (n) { font(false, 10); var lines = d.splitTextToSize(n.t, W - M - cols[2]); room(lines.length * 13 + 6); font(false, 10, '#777777'); d.text(n.tc != null ? tcShort(n.tc) : '', cols[0], y + 13); if (!rug) d.text(String(n.min || ''), cols[1], y + 13); font(false, 10); lines.forEach(function (t, i) { d.text(t, cols[2], y + 13 + i * 13); }); y += lines.length * 13 + 5; });
    }
    var n = d.getNumberOfPages(); for (var i = 1; i <= n; i++) { d.setPage(i); font(false, 8, '#8a8a8a'); d.text('Timecode', M, H - 24); d.text(i + ' / ' + n, W - M, H - 24, { align: 'right' }); }
    return { blob: d.output('blob'), name: fileName(x, score, 'pdf') };
  }
  function cssHex(c) { var k = document.createElement('canvas').getContext('2d'); k.fillStyle = c; return /^#/.test(k.fillStyle) ? k.fillStyle : '#888888'; }
  var EXPORT_ICON = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3.500M7.500 8 12 3.500 16.500 8"/><path d="M4 14.500v4A2 2 0 0 0 6 20.500h12a2 2 0 0 0 2-2v-4"/></svg>';
  /* iPhone and iPad: one tap opens the system's share sheet with the PDF. iOS only opens it straight after a tap, so warm() makes the file beforehand, and again after an edit. */
  function shareBtn(get) {
    var ready = null, making = null, timer;
    function key(g) { return JSON.stringify([g.score, g.x.home, g.x.away, g.x.competition, g.x.notes, g.events]); }
    function make() {
      var g = get(); if (!g) return Promise.resolve(null); var k = key(g); if (ready && ready.k === k) return Promise.resolve(ready); if (making && making.k === k) return making.p;
      var p = pdfOf(g.x, g.events, g.score).then(function (f) { ready = { k: k, f: f }; return ready; }); making = { k: k, p: p }; p.catch(function () {}).then(function () { if (making && making.p === p) making = null; }); return p;
    }
    var btn = h('button', { class: 'iconbtn shrb', 'aria-label': 'Share PDF', title: 'Share PDF', onclick: function () {
      var g = get(); if (!g) { toast('Still loading, try again'); return; }
      if (ready && ready.k === key(g)) { saveFile(ready.f.blob, ready.f.name); return; }
      btn.disabled = true; make().then(function (r) { saveFile(r.f.blob, r.f.name); }, function () { toast('Could not make the file. Check your connection.'); }).then(function () { btn.disabled = false; });
    } });
    btn.innerHTML = EXPORT_ICON;
    btn.warm = function () { clearTimeout(timer); timer = setTimeout(function () { if (btn.isConnected) make().catch(function () {}); }, 1000); };  /* once the sheet has come to rest */
    return btn;
  }
  /* An icon that opens a two-line list: CSV or PDF. On touch screens it is the button above. */
  function exportBtn(get) {
    if (TOUCH) return shareBtn(get);
    var list = h('div', { class: 'gpl expl', hidden: true, role: 'menu' }), btn = h('button', { class: 'iconbtn shrb', 'aria-label': 'Export', title: 'Export', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: function () { show(list.hidden); } }), el = h('span', { class: 'gpick' }, btn, list);
    btn.innerHTML = EXPORT_ICON;
    function away(e) { if (!el.contains(e.target)) show(false); }
    function esc(e) { if (e.key !== 'Escape') return; if (el.isConnected) { e.preventDefault(); e.stopPropagation(); btn.focus(); } show(false); }
    function show(o) { list.hidden = !o; btn.setAttribute('aria-expanded', String(o)); window.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', esc, true); if (o) { window.addEventListener('pointerdown', away, true); window.addEventListener('keydown', esc, true); } }
    [['CSV file', exportCsv], ['PDF file', exportPdf]].forEach(function (o) {
      list.appendChild(h('button', { role: 'menuitem', text: o[0], onclick: async function () {
        var g = get(); show(false); if (!g) { toast('Still loading, try again'); return; }
        try { await o[1](g.x, g.events, g.score); } catch (e) { toast('Could not make the file. Check your connection.'); }
      } }));
    });
    return el;
  }
  /* ================= clock ================= */
  /* Timecode is the time of day from the laptop clock, plus the match's offset. */
  function offset() { var m = match(); return ((m && m.tc_offset_min) || 0) + tcOff / 60; }
  /* Seconds between EVS and this device's clock, set in Sync timecode. Kept on the device, because every clock is off by its own amount. */
  var tcOff = (function () { try { var v = Number(localStorage.getItem('ml:tcoff')); return isFinite(v) ? v : 0; } catch (e) { return 0; } })(), tcSeen = 0;
  function setTcOff(v) { tcOff = v; tcSeen = Date.now() + 10000 /* as long as the Undo toast */; try { if (v) localStorage.setItem('ml:tcoff', String(v)); else localStorage.removeItem('ml:tcoff'); } catch (e) { /* only for this visit */ } }
  function halfDay(s) { return ((s + 43200) % 86400 + 86400) % 86400 - 43200; }
  function shiftTc(t, by) { return t == null ? t : ((t + by) % 86400 + 86400) % 86400; }
  /* Moves kick-offs with the clock, so the minutes stay right. ids: the rows whose timecodes move too; notes: also those of the match notes. */
  function moveMatch(m, by, ids, notes) {
    Object.keys(m.periods || {}).forEach(function (k) { if (m.periods[k] && m.periods[k].ko != null) m.periods[k].ko = shiftTc(m.periods[k].ko, by); });
    S.events.forEach(function (e) { if (ids[e.id]) { e.tc = shiftTc(e.tc, by); queue('events', 'up', e.id, e); } });
    if (notes && m.notes) m.notes = notesText(parseNotes(m.notes).map(function (n) { n.tc = shiftTc(n.tc, by); return n; }));
    if (comp.stamp && comp.stamp.tc != null) comp.stamp.tc = shiftTc(comp.stamp.tc, by);
    saveMatch(m); writeCache(); renderAll();
  }
  /* shown under the timecode on hover */
  function syncHint() { return h('span', { class: 'synhint', 'aria-hidden': 'true', text: 'Click to sync manually' }); }
  /* The box holds a full minute EVS is about to reach; Sync is pressed as EVS gets there. */
  function openSync() {
    if (PHONE) return; if (notesOpen()) closeNotes();
    var m = match(), rows = m ? S.events.filter(function (e) { return e.tc != null; }).length : 0, pressed = 0;
    var next = L.fmtTC(L.todTC(Date.now() + 65000, offset())).slice(0, 5);
    var inp = h('input', { id: 'syTime', value: next, inputmode: 'numeric', maxlength: '5', autocomplete: 'off', 'aria-label': 'Hours and minutes EVS is about to reach' });
    inp.addEventListener('input', function () { var d = inp.value.replace(/\D/g, '').slice(0, 4); inp.value = d.length > 2 ? d.slice(0, 2) + ':' + d.slice(2) : d; });
    var fix = rows ? h('input', { type: 'checkbox', class: 'switch', checked: true }) : null;
    var body = h('form', { class: 'mb syb', novalidate: true, onsubmit: function (e) {
      e.preventDefault(); var now = pressed && Date.now() - pressed < 2000 ? pressed : Date.now(), t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(inp.value);
      if (!t) { toast('Enter hours and minutes, like 17:12'); inp.focus(); return; }
      applySync(halfDay(t[1] * 3600 + t[2] * 60 - L.todTC(now, (m && m.tc_offset_min) || 0)), !!fix && fix.checked);
    } }, h('p', { text: 'Type a time that your EVS is about to reach. Press Sync the moment EVS shows it.' }),
      h('div', { class: 'syrow' }, h('label', { class: 'sybox' }, inp, h('i', { text: ':00:00' })),
        /* timed from the press, not the release */
        h('button', { class: 'btn primary', type: 'submit', text: 'Sync', onpointerdown: function () { pressed = Date.now(); } })),
      /* live only when synced by hand */
      h('div', { class: 'sylap' }, h('button', { type: 'button', text: 'Reset timecode:', disabled: !offset(), onclick: function () { applySync(halfDay(-((m && m.tc_offset_min) || 0) * 60), !!fix && fix.checked, true); } }), h('b', { id: 'syLap' })),
      fix ? h('label', { class: 'gadm' }, fix, h('span', { text: 'Also correct the ' + (rows === 1 ? 'row' : rows + ' rows') + ' already logged' })) : null);
    openModal('Sync timecode', body);
    $('modal').classList.add('symodal'); $('modal').style.width = 'min(356px,calc(100% - 32px))'; tickSync(); ready(inp, true);
  }
  function tickSync() { var e = $('syLap'); if (e) e.textContent = L.fmtTC(L.todTC(Date.now(), 0)).slice(0, 8); }
  function applySync(off, all, back) {
    var was = tcOff, by = halfDay(off - was), m = match(), ids = {};
    if (all) S.events.forEach(function (e) { if (e.tc != null) ids[e.id] = 1; });
    setTcOff(off); if (m) moveMatch(m, by, ids, all);
    closeModal(); tick(); if (m) $('who').focus();
    toast(back ? 'Timecode reset' : 'Timecode synced', 'Undo', function () {
      setTcOff(was); if (m && S.matchId === m.id) moveMatch(match(), -by, ids, all); tick();
    });
  }
  /* The match is live from Kick off until Full time (or the end of extra time); penalties count as live. */
  function isLive(m) {
    if (!m || m.ended_at) return false;
    var p = m.periods || {}, cur = L.currentPeriodKey(p);
    if (!cur) return false;
    if (cur === 'p') return true;
    return !((cur === 'h2' || cur === 'e2') && p[cur].ended);
  }
  function tick() {
    if (!match()) tickHome();
    if (notesOpen()) tickNotes();  /* the empty line keeps ticking until you type, in match and general notes */
    var m = match(), st = L.stampAt(m ? m.periods : {}, Date.now(), offset(), sportOf(match())), live = isLive(m);
    /* between sessions: a calm grey hours:minutes; live: the running timecode in yellow */
    /* seconds and frames also run for a moment after a sync, to compare with EVS */
    $('tcNow').textContent = live || Date.now() < tcSeen ? L.fmtTC(st.tc) : L.fmtTC(st.tc).slice(0, 5); tickSync();
    $('tcNow').className = live ? 'tc' : 'tc idle';
    /* before kick-off (also with no match open) it reads 0' so the line is never empty */
    var ht = m && !m.ended_at && st.period === 'h1' && st.minVal == null ? htSince() : '';  /* half time: how long since it was pressed */
    $('minNow').textContent = ht || (st.minVal != null ? st.minLabel : (!st.period && !isRugby(m) ? "0'" : ''));
    $('minNow').classList.toggle('ht', !!ht);
    renderStamp();
  }
  function htSince() {
    var e = S.events.filter(function (r) { return r.kind === 'marker' && r.period === 'h1' && r.min_label === L.BREAK.h1; })[0];
    if (!e) return '';
    var t = Math.max(0, Math.floor((Date.now() - Date.parse(e.created_at)) / 1000));
    return 'HT: ' + String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
  }
  function canEnd(m) {
    var p = (m && m.periods) || {}, cur = L.currentPeriodKey(p);
    return !!m && !m.ended_at && (cur === 'p' || ((cur === 'h2' || cur === 'e2') && p[cur].ended));
  }
  function renderStep() { renderHotbar(); }
  /* End session needs two presses of key 6 (or two clicks) so a stray press can't end the match. */
  function endSession() {
    var m = match();
    if (!canEnd(m)) return;
    if (!ui.endArmed) {
      ui.endArmed = true; renderHotbar();
      clearTimeout(ui.endT); ui.endT = setTimeout(function () { ui.endArmed = false; renderHotbar(); }, 4000);
      return;
    }
    ui.endArmed = false; clearTimeout(ui.endT);
    m.ended_at = new Date().toISOString(); saveMatch(m); goSport(m); flush();
    var id = m.id;
    switchMatch(null);
    toast(savedText(m), 'Undo', function () { m.ended_at = null; saveMatch(m); switchMatch(id); });
  }
  /* The red x next to Settings: ends the open match at any point, after a confirmation. */
  function confirmEnd() {
    var m = match(); if (!m || m.ended_at) return;
    /* not kicked off yet: leaving throws the match away instead of saving it to Past matches */
    if (!S.events.some(function (e) { return e.kind === 'marker'; })) {
      openModal('Exit this match?', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'All log entries will be deleted.' })),
        [h('button', { class: 'btn quiet', text: 'Cancel', onclick: closeModal }), h('button', { class: 'btn danger', text: 'Exit', onclick: function () {
          closeModal(); ui.endArmed = false; clearTimeout(ui.endT);
          var id = m.id; S.matches = S.matches.filter(function (x) { return x.id !== id; }); queue('matches', 'del', id);
          try { var c = readCache(); if (c.events) { delete c.events[id]; localStorage.setItem(ck(), JSON.stringify(c)); } } catch (e) {}
          switchMatch(null); flush().then(fetchUsage); toast('Match not saved');
        } })]);
      $('modal').style.width = 'min(420px,calc(100% - 32px))';
      return;
    }
    openModal('End this session?', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'Logs will be saved to Past matches.' })),
      [h('button', { class: 'btn quiet', text: 'Cancel', onclick: closeModal }), h('button', { class: 'btn danger', text: 'End session', onclick: function () {
        closeModal(); ui.endArmed = false; clearTimeout(ui.endT);
        m.ended_at = new Date().toISOString(); saveMatch(m); goSport(m); flush();
        var id = m.id; switchMatch(null);
        toast(savedText(m), 'Undo', function () { m.ended_at = null; saveMatch(m); switchMatch(id); });
      } })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  function addMarker(m, label, key, isEnd, st) {
    var ev = {
      id: uuid(), match_id: m.id, user_id: S.uid, tc: st.tc, period: key, min_label: isEnd ? L.BREAK[key] : st.minLabel, min_val: isEnd ? null : st.minVal,
      who: '', kind: 'marker', team: null, number: null, what: label, evs: '', created_at: new Date().toISOString()
    };
    S.events.push(ev); queue('events', 'up', ev.id, ev); ui.flash = ev.id;
    return ev.id;
  }
  function removeEvent(id) {
    if (!id) return;
    S.events = S.events.filter(function (r) { return r.id !== id; });
    queue('events', 'del', id);
  }
  function doStep() {
    var m = match(); if (!m) return;
    m.periods = m.periods || {};
    var step = L.nextStep(m.periods, { et: m.has_et, pens: m.has_pens, sport: sportOf(m) });
    if (!step) return;
    var now = Date.now(), tc = L.todTC(now, offset());
    if (step.action === 'start') {
      m.periods[step.key] = { ko: tc };
      m.periods[step.key].koId = addMarker(m, step.label, step.key, false, L.stampAt(m.periods, now, offset(), sportOf(m)));
    } else {
      m.periods[step.key].ended = true;
      m.periods[step.key].endId = addMarker(m, step.label, step.key, true, { tc: tc });
    }
    saveMatch(m); writeCache(); clearComposer(); renderAll(); $('log').scrollTop = 0;
    toast(step.label + ' at ' + tcShort(tc), 'Undo', undoLast); if (step.key === 'h1') setTimeout(fetchUsage, 3000);  /* kick-off uses a session */
  }
  function undoLast() {
    var m = match(); if (!m) return;
    var cur = L.currentPeriodKey(m.periods || {});
    if (!cur) return;
    var p = m.periods[cur];
    if (p.ended) { removeEvent(p.endId); delete p.ended; delete p.endId; }
    else { removeEvent(p.koId); delete m.periods[cur]; if (cur === 'h1') setTimeout(fetchUsage, 3000); }
    saveMatch(m); writeCache(); renderAll();
  }

  /* ================= tags ================= */
  function allTags() {
    var st = settings(), uses = L.countBy(S.events, function (r) { return r.kind === 'marker' ? null : L.norm(r.what); });
    var removed = st.removedTags.map(L.norm), out = [], seen = {};
    function add(name, group) {
      var n = L.norm(name);
      if (!n || seen[n] || removed.indexOf(n) >= 0) return;
      seen[n] = 1; out.push({ name: name, group: group, uses: uses[n] || 0 });
    }
    TAG_GROUPS.forEach(function (g) { g[1].forEach(function (n) { add(n, g[0]); }); });
    st.customTags.forEach(function (n) { add(n, ''); });
    return out;
  }

  /* ================= composer ================= */
  function makeMenu(el, onPick) {
    var m = { items: [], active: -1 };
    m.set = function (items) {
      m.items = items; m.active = -1; el.textContent = '';
      if (!items.length) { el.hidden = true; return; }
      items.forEach(function (it) {
        var row = h('div', { class: 'mi', role: 'option' },
          it.dot != null ? h('span', { class: 'dot t' + it.dot }) : null,
          h('span', { text: it.label }),
          it.fuzzy ? h('span', { class: 'fz', text: 'Tab to correct' }) : h('span', { class: 'sub', text: it.sub || '' }));
        row.addEventListener('mousedown', function (ev) { ev.preventDefault(); onPick(it); });
        el.appendChild(row);
      });
      el.hidden = false;
    };
    m.hide = function () { el.hidden = true; m.items = []; m.active = -1; };
    m.open = function () { return !el.hidden && m.items.length > 0; };
    m.move = function (d) {
      if (!m.open()) return;
      m.active = (m.active + d + m.items.length) % m.items.length;
      Array.prototype.forEach.call(el.children, function (c, i) { c.classList.toggle('on', i === m.active); });
      el.children[m.active].scrollIntoView({ block: 'nearest' });
    };
    m.current = function () { return m.active >= 0 ? m.items[m.active] : null; };
    return m;
  }
  var whoInp, whatInp, evsInp, whoMenu, whatMenu;

  /* Left of the log inputs: a grey live preview of the timecode; it turns yellow and freezes on the first keystroke. */
  function renderStamp() {
    var el = $('stamp'), m = match();
    if (!m) return;
    var st = comp.stamp || L.stampAt(m.periods || {}, Date.now(), offset(), sportOf(match()));
    el.classList.toggle('live', !comp.stamp);
    $('stTc').textContent = tcShort(st.tc);
    $('stMin').textContent = st.minLabel && st.minLabel !== '-' ? st.minLabel : '';
  }
  function ensureStamp() {
    endLineUndo();
    if (!comp.stamp) { var m = match(); comp.stamp = m ? L.stampAt(m.periods || {}, Date.now(), offset(), sportOf(match())) : null; }
    renderStamp();
  }
  function composerChanged() {
    if (!whoInp.value && !whatInp.value && !evsInp.value) comp.stamp = null; else ensureStamp();
    renderStamp();
  }
  function clearComposer() {
    if (!whoInp) return;
    whoInp.value = ''; whatInp.value = ''; evsInp.value = '';
    markDup('');
    comp.stamp = null; comp.whoRef = null; whoMenu.hide(); whatMenu.hide(); renderStamp();
  }
  /* Esc empties the line straight away; Undo puts it back with the timecode it had. */
  function escLine() {
    var v = [whoInp.value, whatInp.value, evsInp.value], st = comp.stamp, ref = comp.whoRef, id = S.matchId; clearComposer(); if (!v.join('').trim()) return;
    toast('Line cleared', 'Undo', function () {
      if (S.matchId !== id) return; whoInp.value = v[0]; whatInp.value = v[1]; evsInp.value = v[2]; comp.stamp = st; comp.whoRef = ref; renderStamp(); (v[2] ? evsInp : v[1] ? whatInp : whoInp).focus();
    }); toast.line = true;
  }
  function endLineUndo() { if (toast.line) { toast.line = false; $('toast').hidden = true; } }  /* once the next line or the notes are begun */
  function whoItems(q) {
    var t = teams();
    return L.suggestWho(q, t).map(function (s) {
      return s.type === 'team'
        ? { label: s.label, sub: 'Team', dot: s.teamIdx, ref: { type: 'team', teamIdx: s.teamIdx, name: s.label } }
        : { label: s.player.name, sub: '#' + s.player.number + (s.player.starter ? '' : ' \u00b7 bench'), dot: s.teamIdx, ref: { type: 'player', teamIdx: s.teamIdx, name: s.player.name, number: s.player.number } };
    });
  }
  function whatItems(q) {
    var tags = allTags();
    if (!q.trim()) return tags.slice().sort(function (a, b) { return b.uses - a.uses; }).slice(0, 8).map(function (t) { return { label: t.name, sub: t.group }; });
    return L.suggestWhat(q, tags).items.map(function (s) { return { label: s.tag.name, sub: s.tag.group, fuzzy: s.kind === 'fuzzy', kind: s.kind }; });
  }
  /* After the name: skip the description when a hotkey already filled it in and go to the clip box. */
  function afterWho() { if (whatInp.value.trim()) evsInp.focus(); else whatInp.focus(); }
  function pickWho(it) { whoInp.value = it.label; comp.whoRef = it.ref; whoMenu.hide(); ensureStamp(); afterWho(); }
  function pickWhat(it) { whatInp.value = it.label; whatMenu.hide(); ensureStamp(); }
  function resolveWho(text, past) {  /* past: the two teams of a finished match being edited */
    if (!text) return { who: '', kind: 'other', team: null, number: null };
    var nt = L.norm(text), t = past || teams();
    if (!past && comp.whoRef && L.norm(comp.whoRef.name) === nt) {
      var r = comp.whoRef; return { who: r.name, kind: r.type, team: r.teamIdx, number: r.number == null ? null : r.number };
    }
    for (var ti = 0; ti < t.length; ti++) {
      if (L.norm(t[ti].name) === nt) return { who: t[ti].name, kind: 'team', team: ti, number: null };
      for (var i = 0; i < t[ti].players.length; i++) {
        var p = t[ti].players[i];
        if (L.norm(p.name) === nt) return { who: p.name, kind: 'player', team: ti, number: p.number };
      }
    }
    return { who: text.trim(), kind: 'other', team: null, number: null };
  }
  function hasDup(r) { return !!ui.dup && r.kind !== 'marker' && String(r.evs || '').trim() === ui.dup; }
  function markDup(clip) {
    if ((ui.dup || '') === clip) return;
    ui.dup = clip; evsInp.classList.toggle('dup', !!clip); evsInp.setAttribute('aria-invalid', String(!!clip));
    renderLog(); var row = clip && $('log').querySelector('.evs.dup'); if (row) row.scrollIntoView({ block: 'nearest' });
  }
  function commit() {
    var m = match();
    if (!m) { openNewMatch(); return; }
    var whoText = whoInp.value.trim(), whatText = whatInp.value.trim();
    if (!whoText && !whatText) { whoInp.focus(); return; }
    var clip = evsInp.value.trim();
    if (clip && S.events.some(function (r) { return r.kind !== 'marker' && String(r.evs || '').trim() === clip; })) {
      /* a clip number already in the log: red outline here and on the row that has it, and stay in the box to fix it */
      markDup(clip);
      evsInp.focus(); evsInp.select(); return;
    }
    var what = whatText;  /* descriptions are kept exactly as typed: no suggestions, nothing learnt */
    var who = resolveWho(whoText), stp = comp.stamp || L.stampAt(m.periods || {}, Date.now(), offset(), sportOf(match()));
    var ev = {
      id: uuid(), match_id: m.id, user_id: S.uid,
      tc: stp ? stp.tc : null, period: stp ? stp.period : null, min_label: stp ? stp.minLabel : '-', min_val: stp ? stp.minVal : null,
      who: who.who, kind: who.kind, team: who.team, number: who.number,
      what: what, evs: evsInp.value.trim(), created_at: new Date().toISOString()
    };
    S.events.push(ev); ui.flash = ev.id;
    queue('events', 'up', ev.id, ev); writeCache();
    clearComposer(); renderAll(); if (document.activeElement) document.activeElement.blur(); $('log').scrollTop = 0;
  }
  function fireHotkey(tag) {
    if (!match()) return;
    ensureStamp(); whatInp.value = tag; whatMenu.hide(); whoInp.focus();
  }
  function bindComposer() {
    whoInp = $('who'); whatInp = $('what'); evsInp = $('evs');
    whoMenu = makeMenu($('whoMenu'), pickWho); whatMenu = makeMenu($('whatMenu'), pickWhat);
    whoInp.addEventListener('input', function () { comp.whoRef = null; composerChanged(); whoMenu.set(whoItems(whoInp.value)); });
    whoInp.addEventListener('blur', function () { whoMenu.hide(); });
    whoInp.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); whoMenu.move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); whoMenu.move(-1); }
      else if (e.key === 'Escape') { e.preventDefault(); escLine(); }
      else if ((e.key === 'Tab' && !e.shiftKey) || e.key === 'Enter') {
        if (whoMenu.open() && whoInp.value.trim()) { e.preventDefault(); pickWho(whoMenu.current() || whoMenu.items[0]); }
        else if (e.key === 'Enter') { e.preventDefault(); afterWho(); }
      }
    });
    function showWhat() { whatMenu.hide(); }
    whatInp.addEventListener('focus', showWhat);
    whatInp.addEventListener('input', function () { composerChanged(); showWhat(); });
    whatInp.addEventListener('blur', function () { whatMenu.hide(); });
    whatInp.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); whatMenu.move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); whatMenu.move(-1); }
      else if (e.key === 'Escape') { e.preventDefault(); escLine(); whoInp.focus(); }
      else if (e.key === 'Tab' && !e.shiftKey && whatMenu.open() && whatInp.value.trim()) {
        e.preventDefault(); pickWhat(whatMenu.current() || whatMenu.items[0]); evsInp.focus();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (!e.shiftKey && whatMenu.open() && whatInp.value.trim()) {
          var cur = whatMenu.current(), top = whatMenu.items[0];
          if (cur) pickWhat(cur);
          else if (top && top.kind === 'match') pickWhat(top);
        }
        evsInp.focus();  /* the clip box is next; Enter there logs the row */
      }
    });
    evsInp.addEventListener('input', function () { markDup(''); composerChanged(); });
    evsInp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); escLine(); whoInp.focus(); }
    });
    $('logBtn').addEventListener('click', commit);
  }

  /* ================= render ================= */
  function visible() {
    var q = L.norm($('search').value).trim(), toks = q ? q.split(/\s+/) : [], t = teams();
    var list = S.events.slice().reverse();
    if (toks.length) list = list.filter(function (r) {
      var hay = L.norm([r.who, r.what, r.evs, r.min_label, L.fmtTC(r.tc), r.number != null ? '#' + r.number : '', r.team != null && t[r.team] ? t[r.team].name : ''].join(' '));
      return hasDup(r) || toks.every(function (x) { return hay.indexOf(x) >= 0; });
    });
    /* kick off, half time etc. stay visible under every filter so the AP keeps their bearings */
    if (ui.teams.length) list = list.filter(function (r) { return r.kind === 'marker' || hasDup(r) || (r.team != null && ui.teams.indexOf(r.team) >= 0); });
    if (ui.tones.length) list = list.filter(function (r) { return r.kind === 'marker' || hasDup(r) || ui.tones.indexOf(toneOfRow(r)) >= 0; });
    return list;
  }
  function deleteEvent(r) {
    var idx = S.events.indexOf(r);
    S.events.splice(idx, 1); queue('events', 'del', r.id); writeCache(); renderAll();
    toastDeleted(function () {
      S.events.splice(Math.min(idx, S.events.length), 0, r); queue('events', 'up', r.id, r); writeCache(); renderAll();
    });
  }
  function renderLog() {
    var box = $('log'); box.textContent = '';
    if (!match()) return;
    var rows = visible();
    box.appendChild(h('div', { class: 'lh' }, h('span', { text: 'Timecode' }), h('span', { text: 'Min' }), h('span', { text: 'Name' }), h('span', { text: 'Description' }), h('span', { class: 'r', text: 'Clip' }), h('span')));
    if (!S.events.length) { box.appendChild(h('div', { class: 'blank' }, h('div', null, h('div', { class: 'blank1', text: 'Nothing logged yet' }), h('div', { class: 'blank2', text: settings().useHk && !TOUCH ? 'Press 1 to log kick off' : (TOUCH ? 'Tap' : 'Click') + ' Kick off when the match starts' })))); return; }
    if (!rows.length) { box.appendChild(h('div', { class: 'blank', text: 'No rows match' })); return; }
    rows.forEach(function (r) {
      if (r.kind === 'marker') { box.appendChild(markerRow(r)); return; }
      var whoCell = h('div', { class: 'who' });
      if (r.team === 0 || r.team === 1) whoCell.appendChild(h('span', { class: 'dot t' + r.team }));
      whoCell.appendChild(inlineEdit(r.who, 'Name', function (v) {
        var w = resolveWho(v); r.who = w.who; r.kind = w.kind; r.team = w.team; r.number = w.number;
        queue('events', 'up', r.id, r); writeCache(); renderAll();
      }));
      if (r.kind === 'team') whoCell.appendChild(h('span', { class: 'teamtag', text: 'Team' }));
      var evs = h('input', { class: 'evs' + (r.evs ? ' has' : ''), value: r.evs, placeholder: '', 'aria-label': 'EVS clip number', inputmode: 'numeric', autocomplete: 'off' });
      if (hasDup(r)) { evs.classList.add('dup'); evs.style.width = 'calc(' + r.evs.length + 'ch + 26px)'; }
      evs.addEventListener('change', function () {
        r.evs = evs.value.trim(); evs.classList.toggle('has', !!r.evs);
        queue('events', 'up', r.id, r); writeCache(); renderFilters();
      });
      evs.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === 'Escape') evs.blur(); });
      box.appendChild(h('div', { class: 'lr' + (ui.flash === r.id ? ' new' : '') },
        liveTc(r),
        h('div', { class: 'c-min', text: r.min_label }),
        whoCell,
        descCell(r),
        evs,
        h('button', { class: 'del', 'aria-label': 'Delete row', text: '\u00d7', onclick: function () { deleteEvent(r); } })));
    });
    ui.flash = null;
  }
  /* Click a logged description to edit it: Enter or clicking away saves, Esc cancels. Typed names are matched to the AP's own list and new ones are learned. */
  /* Name and description in a logged row: plain text that shows a box on hover and edits in place. Enter or click away saves, Esc undoes. */
  /* logged rows, notes and the preview show hours:minutes:seconds; only the big clocks show frames */
  function tcShort(tc) { var t = L.fmtTC(tc); return /^\d\d:\d\d:\d\d:\d\d$/.test(t) ? t.slice(0, 8) : t; }
  function goalKeys(sport) {
    sport = sport || sportOf(match());
    return sport === 'rugby' ? { t: roleWord('try', sport), c: roleWord('con', sport), p: roleWord('pg', sport) } : { goal: roleWord('goal', sport), own: roleWord('own', sport) };
  }
  /* The score of a finished log: counted from its entries, plus what was corrected by hand (o: [home, away] to add). */
  function logScore(events, x) {
    var s = scoreOf(events, x), o = x.score && x.score.o; if (!o) return s;
    s.h = Math.max(0, s.h + o[0]); s.a = Math.max(0, s.a + o[1]); s.o = o; return s;
  }
  function scoreOf(events, m) { var sp = sportOf(m); return L.scoreOf(events, goalKeys(sp), sp); }
  function inlineEdit(value, label, onSave, wrap) {
    var inp = h(wrap ? 'textarea' : 'input', { class: 'ined', 'aria-label': label, autocomplete: 'off', spellcheck: 'false', title: 'Click to edit', rows: wrap ? '1' : null });
    var orig = value || '';
    inp.value = orig;
    inp.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); inp.value = orig; inp.blur(); }
    });
    inp.addEventListener('blur', function () { var v = inp.value.replace(/\s*[\r\n]+\s*/g, ' ').trim(); if (v !== orig) { orig = v; onSave(v); } else inp.value = orig; size(); });
    if (!wrap) { var size = function () {}; return inp; }
    /* a long one runs on to the next line: a hidden copy of the text gives the box its height */
    var box = h('div', { class: 'gta' }, inp); size = function () { box.setAttribute('data-v', inp.value); };
    inp.addEventListener('input', size); size();
    return box;
  }
  /* A logged timecode: click to correct it. The minute follows; a corrected kick off also moves the minutes of its half. */
  function tcCell(r, save) {
    if (r.tc == null && r.kind === 'marker') return h('div', { class: 'c-tc none', text: tcShort(r.tc) });
    var shown = r.tc == null ? '' : tcShort(r.tc), inp = inlineEdit(shown, 'Timecode', function (v) {
      var d = v.replace(/\D/g, ''); if (d.length === 4) d += '00';
      var tc = d.length >= 5 && d.length <= 8 ? L.parseTC(d) : null;
      if (tc == null) { toast('Enter a timecode like 17:12:05'); inp.value = shown; renderAll(); return; }
      save(tc);
    });
    inp.classList.add('tcin'); inp.setAttribute('inputmode', 'numeric'); inp.setAttribute('maxlength', '11');
    return h('div', { class: 'c-tc' }, inp);
  }
  /* Sets a row's timecode and works its minute out again. Returns the rows that changed. */
  function retime(m, events, r, tc) {
    var sp = sportOf(m), ps = m.periods || {}, ends = {}, out = [r];
    var koKey = r.kind === 'marker' && r.period && ps[r.period] && r.min_label !== L.BREAK[r.period] ? r.period : null;
    if (r.period === 'p' && r.kind === 'marker') koKey = 'p';
    r.tc = tc;
    events.forEach(function (e) { if (e.kind === 'marker' && e.period && e.period !== 'p' && e.min_label === L.BREAK[e.period]) ends[e.period] = e.tc; });
    function set(e, at) { e.period = at.period; e.min_label = at.minLabel; e.min_val = at.minVal; }
    if (koKey) {  /* a kick off: that half now counts from here */
      var was = ps[koKey].ko; ps[koKey].ko = tc;
      if (was != null && koKey !== 'p') events.forEach(function (e) {
        if (e.period !== koKey || e.tc == null || e.min_label === L.BREAK[koKey]) return;
        var mi = L.minuteInfo(koKey, e.tc, tc, sp); e.min_label = mi.label; e.min_val = mi.value; if (e !== r) out.push(e);
      });
    } else if (r.kind !== 'marker') {
      var at = L.placeTc(ps, ends, tc, sp); if (at) set(r, at);
    }
    return out;
  }
  function descCell(r) {
    return h('div', { class: 'desc' }, inlineEdit(r.what, 'Description', function (v) {
      r.what = v; delete r.tone;
      queue('events', 'up', r.id, r); writeCache(); renderAll();
    }, true));
  }
  function evsInput(r) {
    var evs = h('input', { class: 'evs' + (r.evs ? ' has' : ''), value: r.evs, placeholder: '', 'aria-label': 'EVS clip number', inputmode: 'numeric', autocomplete: 'off' });
    evs.addEventListener('change', function () { r.evs = evs.value.trim(); queue('events', 'up', r.id, r); writeCache(); });
    evs.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === 'Escape') evs.blur(); });
    return evs;
  }
  function markerRow(r) {
    var isEnd = r.min_label === L.BREAK[r.period] && r.period !== 'p';
    return h('div', { class: 'lr marker' + (isEnd ? ' end' : '') + (ui.flash === r.id ? ' new' : '') },
      liveTc(r),
      h('div', { class: 'c-min', text: isEnd ? '' : r.min_label }),
      h('div', { class: 'mlabel', text: r.what }),
      evsInput(r), isLastClock(r) ? h('button', { class: 'del', 'aria-label': 'Delete ' + r.what, title: 'Delete', text: '\u00d7', onclick: function () { askClock(r); } }) : h('span'));
  }
  /* The latest kick off, half time and so on can be taken back at any time; earlier ones only after it. */
  function isLastClock(r) {
    var m = match(), k = m && !m.ended_at && L.currentPeriodKey(m.periods || {}), p = k && m.periods[k]; return !!p && r.id === (p.ended ? p.endId : p.koId);
  }
  function askClock(r) {
    openModal('Delete ' + r.what.charAt(0).toLowerCase() + r.what.slice(1) + '?', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'The clock goes back to how it was before. Your other rows stay and their minutes are corrected.' })),
      [h('button', { class: 'btn quiet', text: 'Cancel', onclick: closeModal }), h('button', { class: 'btn danger', text: 'Delete', onclick: function () {
        closeModal(); $('toast').hidden = true; if (!isLastClock(r)) return; ui.endArmed = false; clearTimeout(ui.endT); undoLast();
        var m = match(), none = L.stampAt({}, Date.now(), offset(), sportOf(m)).minLabel;
        S.events.forEach(function (e) {
          if (e.kind === 'marker' || e.tc == null || e.created_at < r.created_at) return;
          if (L.currentPeriodKey(m.periods || {})) retime(m, S.events, e, e.tc); else { e.period = null; e.min_label = none; e.min_val = null; }
          queue('events', 'up', e.id, e);
        });
        writeCache(); renderAll();
      } })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  function liveTc(r) {
    return tcCell(r, function (tc) {
      var m = match(); if (!m) return;
      retime(m, S.events, r, tc).forEach(function (e) { queue('events', 'up', e.id, e); });
      if (r.kind === 'marker') saveMatch(m);
      writeCache(); renderAll();
    });
  }
  function toneOfRow(r) { return r.tone || L.toneOf(r.what, sportOf(match())); }
  function toneBtn(r) {
    var t = toneOfRow(r);
    return h('span', { class: 'tone ' + t, role: 'img', 'aria-label': t === 'pos' ? 'Positive' : t === 'neg' ? 'Negative' : 'Neither' });
  }
  function renderFilters() {
    var box = $('filters'); box.textContent = '';
    var rows = S.events.filter(function (r) { return r.kind !== 'marker'; });
    box.hidden = true; ui.teams = []; ui.tones = [];  /* team / positive / negative filters are switched off for now */
    if (box.hidden || !rows.length) return;
    var t = teams();
    function chip(label, on, count, onclick, cls) {
      return h('button', { class: 'chip' + (cls ? ' ' + cls : ''), 'aria-pressed': String(on), onclick: onclick }, label, h('b', { text: String(count) }));
    }
    function teamChip(ti) {
      var n = rows.filter(function (r) { return r.team === ti; }).length;
      var c = chip(h('span', { class: 'dot t' + ti }), ui.teams.indexOf(ti) >= 0, n, function () { toggle(ui.teams, ti); }, 'team s' + ti);
      c.insertBefore(h('span', { class: 'cn', text: t[ti].name }), c.lastChild);
      return c;
    }
    function toneChip(key, label) {
      var n = rows.filter(function (r) { return (ui.teams.length ? ui.teams.indexOf(r.team) >= 0 : true) && toneOfRow(r) === key; }).length;
      return chip(label, ui.tones.indexOf(key) >= 0, n, function () { toggle(ui.tones, key); }, key);
    }
    /* home far left, away far right, tone in the middle */
    [teamChip(0), toneChip('pos', 'Positive'), toneChip('neg', 'Negative'), teamChip(1)].forEach(function (c) { box.appendChild(c); });
  }
  function toggle(list, v) {
    var i = list.indexOf(v);
    if (i >= 0) list.splice(i, 1); else list.push(v);
    renderLog(); renderFilters();
  }
  function shortName(n) { return String(n || '').replace(/^(\p{Lu}\.\s*)+/u, '') || n; }
  function posName(c, m) { return isRugby(m) && L.RUGBY_NAMES[c] ? L.RUGBY_NAMES[c] : c; }
  /* Clicking a player opens a small editor to fix names or numbers the reader got wrong. It never logs anything. */
  function editPlayer(ti, p) {
    var m = match(); if (!m) return;
    var oldName = p.name, oldNo = p.number;
    var nm = h('input', { value: p.name, 'aria-label': 'Player name', autocomplete: 'off', spellcheck: 'false' });
    var no = h('input', { value: p.number ? String(p.number) : '', 'aria-label': 'Shirt number', inputmode: 'numeric', autocomplete: 'off', class: 'mono' });
    no.addEventListener('input', function () { no.value = no.value.replace(/\D/g, '').slice(0, 3); });
    /* starters can be given a position the pitch knows, which moves them from the list onto the pitch */
    var posSel = null;
    if (p.starter) {
      posSel = h('select', { 'aria-label': 'Position' }, h('option', { value: '', text: 'No position' }));
      L.positionsOf(sportOf(m)).forEach(function (c) { var o = h('option', { value: c, text: posName(c, m) }); if (p.position === c) o.selected = true; posSel.appendChild(o); });
    }
    function save() {
      var name = nm.value.trim();
      if (!name) { toast('Enter a name'); return; }
      p.name = name; p.number = Number(no.value) || 0;
      if (posSel) p.position = posSel.value;
      (m.lineups[ti].subs || []).forEach(function (x) { if (x.off === oldNo) x.off = p.number; if (x.on === oldNo) x.on = p.number; });
      /* keep rows already logged for this player in step with the correction */
      S.events.forEach(function (r) {
        if (r.kind === 'player' && r.team === ti && r.number === oldNo && r.who === oldName) { r.who = p.name; r.number = p.number; queue('events', 'up', r.id, r); }
      });
      saveMatch(m); writeCache(); closeModal(); renderAll();
    }
    function remove() {
      var pl = m.lineups[ti].players, k = pl.indexOf(p); if (k < 0) return;
      pl.splice(k, 1); saveMatch(m); writeCache(); closeModal(); renderAll();
      toast(p.name + ' removed', 'Undo', function () { if (match() !== m || m.lineups[ti].players !== pl) return; pl.splice(Math.min(k, pl.length), 0, p); saveMatch(m); writeCache(); renderAll(); });
    }
    [nm, no].forEach(function (i) { i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); save(); } }); });
    openModal((ti ? m.away : m.home) + (p.position ? ' \u00b7 ' + posName(p.position, m) : p.starter ? '' : ' \u00b7 Bench'),
      h('div', { class: 'mb pedit' }, h('div', { class: 'pe-no' }, h('div', { class: 'label', text: 'Number' }), no), h('div', { class: 'pe-nm' }, h('div', { class: 'label', text: 'Name' }), nm), posSel ? h('div', { class: 'pe-pos' }, h('div', { class: 'label', text: 'Position' }), posSel) : null),
      [(m.lineups[ti].subs || []).some(function (x) { return x.off === p.number || x.on === p.number; }) ? h('button', { class: 'btn quiet', style: 'margin-right:auto', text: 'Undo substitution', onclick: function () { var rs = m.lineups[ti].subs.filter(function (x) { return x.off === p.number || x.on === p.number; }), r = rs[rs.length - 1]; closeModal(); undoSub(ti, 0, r.off, r.on); } }) : h('button', { class: 'btn quiet rmp', style: 'margin-right:auto', text: 'Remove', onclick: remove }), h('button', { class: 'btn quiet', text: 'Cancel', onclick: closeModal }), h('button', { class: 'btn primary', text: 'Save', onclick: save })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
    var pos0 = posSel && posSel.value; $('modal').keep = function () { return nm.value !== oldName || no.value !== (oldNo ? String(oldNo) : '') || !!posSel && posSel.value !== pos0; };
    setTimeout(function () { ready(nm, true); }, 0);
  }

  /* A player the screenshot missed, or a whole team typed in by hand. */
  function addPlayer(ti, bench) {
    var m = match(); if (!m) return;
    m.lineups = Array.isArray(m.lineups) ? m.lineups : [{ players: [] }, { players: [] }];
    var lu = m.lineups[ti] = m.lineups[ti] || { players: [] }; lu.players = lu.players || [];
    var starter = bench == null ? lu.players.filter(function (q) { return q.starter; }).length < L.startersOf(sportOf(m)) : !bench;
    var no = h('input', { 'aria-label': 'Shirt number', inputmode: 'numeric', autocomplete: 'off', class: 'mono' }), nm = h('input', { 'aria-label': 'Player name', autocomplete: 'off', spellcheck: 'false' });
    no.addEventListener('input', function () { no.value = no.value.replace(/\D/g, '').slice(0, 3); });
    var pos = h('select', { 'aria-label': 'Position' }, h('option', { value: '', text: 'No position' }));
    L.positionsOf(sportOf(m)).forEach(function (c) { pos.appendChild(h('option', { value: c, text: posName(c, m) })); });
    if (isRugby(m)) no.addEventListener('input', function () { var n = Number(no.value); if (!n) return; side(n <= 15); pos.value = n <= 15 ? L.posForNumber(n) : ''; });  /* the shirt number says it all */
    var on = h('button', { type: 'button', text: 'Starting', onclick: function () { side(true); } }), off = h('button', { type: 'button', text: 'Bench', onclick: function () { side(false); } });
    function side(st) { starter = st; on.setAttribute('aria-pressed', String(st)); off.setAttribute('aria-pressed', String(!st)); pos.disabled = !st; if (!st) pos.value = ''; }
    side(starter);
    function add() {
      var name = nm.value.trim(), n = Number(no.value) || 0;
      if (!n) { toast('Enter a number'); no.focus(); return; }
      if (!name) { toast('Enter a name'); nm.focus(); return; }
      var same = lu.players.filter(function (q) { return q.number === n; })[0]; if (same) { toast('Number ' + n + ' is already ' + same.name); no.focus(); no.select(); return; }
      lu.players.push({ number: n, name: name, starter: starter, position: starter ? pos.value : '' });
      saveMatch(m); writeCache(); renderAll();
      closeModal(); $('who').focus();
    }
    [nm, no].forEach(function (i) { i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); add(); } }); });
    openModal((ti ? m.away : m.home) + ' \u00b7 Add player', h('div', { class: 'mb pedit padd' },
      h('div', { class: 'pe-no' }, h('div', { class: 'label', text: 'Number' }), no), h('div', { class: 'pe-nm' }, h('div', { class: 'label', text: 'Name' }), nm),
      h('div', { class: 'pe-two' }, h('div', { class: 'pside', role: 'group', 'aria-label': 'Starting or bench' }, on, off), pos)),
      [h('button', { class: 'btn primary', text: 'Add', onclick: add })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))'; ready(no);
    $('modal').keep = function () { return !!(no.value || nm.value.trim()); };
  }

  /* ================= substitutions: drag a bench player onto a starter ================= */
  function eyeIcon() {
    var e = document.createElement('span'); e.className = 'eyeic';
    e.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
    return e;
  }
  /* a football per goal (red-tinted for an own goal), top right of the player's circle */
  var BALL_SVG = "<svg viewBox='0 0 24 24' width='100%' height='100%' aria-hidden='true'><circle cx='12' cy='12' r='12' fill='#fff'/><circle cx='12' cy='12' r='9.4' fill='currentColor'/><clipPath id='bc'><circle cx='12' cy='12' r='9.4'/></clipPath><g clip-path='url(#bc)'><circle cx='12.2' cy='12.3' r='7.9' fill='#fff'/><g fill='currentColor'><polygon points='14.47,10.47 16.98,13.27 15.10,16.52 11.42,15.74 11.03,12.00'/><polygon points='15.88,0.98 18.16,4.12 15.88,7.26 12.19,6.06 12.19,2.18'/><polygon points='24.10,12.30 21.82,15.44 18.13,14.24 18.13,10.36 21.82,9.16'/><polygon points='15.88,23.62 12.19,22.42 12.19,18.54 15.88,17.34 18.16,20.48'/><polygon points='2.57,19.29 2.57,15.42 6.26,14.22 8.54,17.35 6.26,20.49'/><polygon points='2.57,5.31 6.26,4.11 8.54,7.25 6.26,10.38 2.57,9.18'/></g></g></svg>";
  var OVAL_SVG = "<svg viewBox='0 0 24 24' width='100%' height='100%' aria-hidden='true'><circle cx='12' cy='12' r='12' fill='#fff'/><g transform='rotate(-38 12 12)' fill='none' stroke='currentColor' stroke-width='1.500' stroke-linecap='round'><ellipse cx='12' cy='12' rx='9.600' ry='5.900' fill='currentColor' stroke='none'/><path d='M7.500 12h9M10 10.300v3.400M12 10.300v3.400M14 10.300v3.400' stroke='#fff' stroke-width='1.200'/></g></svg>";
  function ballMarks(list, inline) {
    if (!list || !list.length) return null;
    var box = h('span', { class: 'balls' + (inline ? ' inl' : ''), title: list.map(function (g) { return g === 'own' ? 'Own goal' : g === 'try' ? 'Try' : 'Goal'; }).join(', ') });
    list.slice(0, 3).forEach(function (g) { var e = h('span', { class: 'ball' + (g === 'own' ? ' og' : '') }); e.innerHTML = g === 'try' ? OVAL_SVG : BALL_SVG; box.appendChild(e); });
    if (list.length > 3) box.appendChild(h('span', { class: 'bmore', text: '+' + (list.length - 3) }));
    return box;
  }
  function swapIcon() {
    var e = document.createElement('span'); e.className = 'swic';
    e.innerHTML = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 0 1-13.7 5.6M4 12a8 8 0 0 1 13.7-5.6"/><path d="M18 2.5v4.2h-4.2M6 21.5v-4.2h4.2"/></svg>';
    return e;
  }
  function findP(ti, no) { return teams()[ti].players.filter(function (q) { return q.number === no; })[0]; }
  /* The incoming player takes the other's place on the pitch; the other goes to the bench. */
  function swapSquad(lu, off, on, toPitch) {
    var pl = lu.players, i = pl.indexOf(off), j = pl.indexOf(on);
    if (i >= 0 && j >= 0) { pl[i] = on; pl[j] = off; }
  }
  function undoSub(ti, no, offNo, onNo) {
    var m = match(); if (!m) return;
    var lu = m.lineups[ti], subs = lu.subs || [], k = -1;
    subs.forEach(function (x, i) { if (x.off === offNo && x.on === onNo) k = i; });
    if (k < 0) return;
    if (subs.some(function (x, i) { return i > k && x.off === onNo; })) { toast('Undo the later substitution first'); return; }
    var rec = subs[k], off = findP(ti, offNo), on = findP(ti, onNo);
    if (rec.sw && off && on) {
      swapSquad(lu, on, off);
      off.starter = true; off.position = rec.pos || ''; on.starter = false; on.position = rec.onpos || '';
    }
    lu.subs = subs.filter(function (x, i) { return i !== k; });
    saveMatch(m); renderSides();
  }
  function doSub(ti, off, on) {
    var m = match(); if (!m) return;
    var st = L.stampAt(m.periods || {}, Date.now(), offset(), sportOf(match()));
    if (!st.period) {
      /* before kick-off it's a late lineup change, not a substitution: swap them with no minute or sub badge */
      var lu0 = m.lineups[ti], pos0 = off.position || '', onpos0 = on.position || '';
      swapSquad(lu0, off, on);
      on.starter = true; on.position = pos0; off.starter = false; off.position = '';
      saveMatch(m); renderSides();
      toast('', 'Undo', function () { swapSquad(lu0, on, off); off.starter = true; off.position = pos0; on.starter = false; on.position = onpos0; saveMatch(m); renderSides(); }, $(ti ? 'away' : 'home'));
      return true;
    }
    var lu = m.lineups[ti], rec = { off: off.number, on: on.number, min: st.minLabel, sw: 1, pos: off.position || '', onpos: on.position || '' };
    swapSquad(lu, off, on);
    on.starter = true; on.position = off.position || ''; off.starter = false; off.position = '';
    lu.subs = (lu.subs || []).concat([rec]);
    saveMatch(m); renderSides();
    toast('', 'Undo', function () { undoSub(ti, 0, off.number, on.number); }, $(ti ? 'away' : 'home'));
    return true;
  }

  /* The other way round: drag a starter off the pitch onto a bench row. */
  /* Swap two starters' places on the pitch (any two, goalkeeper included, red-carded players too). */
  function swapPlaces(ti, a, b) {
    var m = match(); if (!m || a === b) return;
    var lu = m.lineups[ti], pl = lu.players, i = pl.indexOf(a), j = pl.indexOf(b);
    if (i < 0 || j < 0) return;
    function apply() { var pa = a.position || '', pb = b.position || ''; a.position = pb; b.position = pa; var x = pl.indexOf(a), y = pl.indexOf(b); pl[x] = b; pl[y] = a; }
    apply(); saveMatch(m); renderSides();
    toast('', 'Undo', function () { apply(); saveMatch(m); renderSides(); }, $(ti ? 'away' : 'home'));
  }
  /* A starter can be dragged onto a bench row (substitution) or onto another starter (swap places).
     A red-carded player can only swap places. */
  function wirePitchDrag(el, ti, p, isRed) {
    el.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || !match()) return;
      var sx = e.clientX, sy = e.clientY, on = false, ghost, gw = 0, gh = 0, rows = [], mates = [], hot = null, panel = $(ti ? 'away' : 'home'), lastY = sy;
      function begin() {
        on = true; el._dragged = true;
        rows = isRed ? [] : Array.prototype.slice.call(panel.querySelectorAll('.pl.drag'));
        rows.forEach(function (r) { r.classList.add('elig'); });
        mates = Array.prototype.slice.call(panel.querySelectorAll('.pp, .pl.nopos')).filter(function (x) { return x !== el; });
        mates.forEach(function (x) { x.classList.add('swapok'); });
        document.body.classList.add('dragsub'); el.classList.add('lifted');
        ghost = h('div', { class: 'subghost' }, h('span', { class: 'disc', style: 'background:var(' + (ti ? '--away' : '--home') + ');color:var(' + (ti ? '--away-ink' : '--home-ink') + ')', text: String(p.number) }), h('span', { text: p.name }));
        document.body.appendChild(ghost); gw = ghost.offsetWidth; gh = ghost.offsetHeight;
      }
      function rowAt(x, y) {
        var pr = panel.getBoundingClientRect();
        if (x < pr.left || x > pr.right || y < pr.top || y > pr.bottom) return null;
        var best = null;
        rows.forEach(function (r) { var b = r.getBoundingClientRect(); if (y >= b.top - 2 && y <= b.bottom + 2) best = r; });
        if (best) return best;
        /* nearest team-mate on the pitch (within reach), or a no-position row under the pointer */
        var bd = 46;
        mates.forEach(function (el2) {
          var dc = el2.querySelector('.disc'), b = (dc || el2).getBoundingClientRect();
          var d = dc ? Math.hypot(x - (b.left + b.width / 2), y - (b.top + b.height / 2)) : (x >= b.left && x <= b.right && y >= b.top - 2 && y <= b.bottom + 2 ? 0 : 1e9);
          if (d < bd) { bd = d; best = el2; }
        });
        return best;
      }
      function move(ev) {
        if (!on) { if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return; begin(); }
        ghost.style.transform = 'translate3d(' + (ev.clientX - gw / 2) + 'px,' + (ev.clientY - gh - 6) + 'px,0) rotate(-2deg)';
        var pr = panel.getBoundingClientRect();
        if (ev.clientX >= pr.left && ev.clientX <= pr.right) { if (ev.clientY > pr.bottom - 40) panel.scrollTop += 10; else if (ev.clientY < pr.top + 40) panel.scrollTop -= 10; }
        var t = rowAt(ev.clientX, ev.clientY);
        if (t !== hot) { if (hot) hot.classList.remove('hot'); if (t) t.classList.add('hot'); hot = t; }
      }
      function finish(commit) {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); window.removeEventListener('keydown', key, true);
        setTimeout(function () { el._dragged = false; }, 60);
        if (!on) return;
        document.body.classList.remove('dragsub'); el.classList.remove('lifted');
        rows.forEach(function (r) { r.classList.remove('elig', 'hot'); });
        mates.forEach(function (x) { x.classList.remove('swapok', 'hot'); });
        var target = commit ? hot : null, g = ghost;
        g.style.transition = 'transform .18s cubic-bezier(.2,.8,.3,1), opacity .18s'; g.style.opacity = '0';
        if (target) {
          var r = target.getBoundingClientRect();
          g.style.transform = 'translate3d(' + (r.left + 20) + 'px,' + (r.top + r.height / 2 - gh / 2) + 'px,0) scale(.5)';
          if (target.classList.contains('pl') && target.classList.contains('drag') && target._p) doSub(ti, p, target._p);
          else if (target._sp) swapPlaces(ti, p, target._sp);
        } else {
          var rr = el.getBoundingClientRect();
          g.style.transform = 'translate3d(' + (rr.left + rr.width / 2 - gw / 2) + 'px,' + (rr.top) + 'px,0)';
        }
        setTimeout(function () { g.remove(); }, 220);
      }
      function up() { finish(true); }
      function cancel() { finish(false); }
      function key(ev) { if (ev.key === 'Escape' && on) { ev.preventDefault(); ev.stopPropagation(); finish(false); } }
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', cancel); window.addEventListener('keydown', key, true);
    });
  }
  function wireSubDrag(row, ti, p) {
    if (TOUCH) row.addEventListener('touchmove', function (e) { if (row._hold) e.preventDefault(); }, { passive: false });
    row.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || e.pointerType === 'mouse' && e.buttons !== 1) return;
      var finger = e.pointerType === 'touch', hold = finger ? setTimeout(function () { hold = 0; if (!match()) return; row._hold = true; begin(); move(e); }, 260) : 0;
      var sx = e.clientX, sy = e.clientY, on = false, ghost, gw = 0, gh = 0, pps = [], hot = null, m = match();
      function begin() {
        on = true; row._dragged = true;
        var t = teams()[ti];
        pps = Array.prototype.slice.call(document.querySelectorAll('#' + (ti ? 'away' : 'home') + ' .pp, #' + (ti ? 'away' : 'home') + ' .pl.nopos'));
        pps.forEach(function (el) { if (!el.classList.contains('redc')) el.classList.add('elig'); });
        document.body.classList.add('dragsub'); row.classList.add('lifted');
        ghost = h('div', { class: 'subghost' }, h('span', { class: 'disc', style: 'background:var(' + (ti ? '--away' : '--home') + ');color:var(' + (ti ? '--away-ink' : '--home-ink') + ')', text: String(p.number) }), h('span', { text: p.name }));
        document.body.appendChild(ghost); gw = ghost.offsetWidth; gh = ghost.offsetHeight;
        void t;
      }
      function nearest(x, y) {
        var best = null, bd = 46;
        pps.forEach(function (el) {
          if (!el.classList.contains('elig')) return;
          var dc = el.querySelector('.disc'), r = (dc || el).getBoundingClientRect(), d = dc ? Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2)) : (x >= r.left && x <= r.right && y >= r.top - 2 && y <= r.bottom + 2 ? 0 : 1e9);
          if (d < bd) { bd = d; best = el; }
        });
        return best;
      }
      function move(ev) {
        if (!on) { if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return; if (finger) { finish(false); return; } begin(); }
        ghost.style.transform = 'translate3d(' + (ev.clientX - gw / 2) + 'px,' + (ev.clientY - gh - 6) + 'px,0) rotate(-2deg)';
        var t = nearest(ev.clientX, ev.clientY);
        if (t !== hot) { if (hot) hot.classList.remove('hot'); if (t) t.classList.add('hot'); hot = t; }
      }
      function finish(commit) {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); window.removeEventListener('keydown', key, true);
        clearTimeout(hold); row._hold = false;
        setTimeout(function () { row._dragged = false; }, 60);
        if (!on) return;
        document.body.classList.remove('dragsub'); row.classList.remove('lifted');
        pps.forEach(function (el) { el.classList.remove('elig', 'hot'); });
        var target = commit ? hot : null, g = ghost;
        g.style.transition = 'transform .18s cubic-bezier(.2,.8,.3,1), opacity .18s';
        if (target) {
          var r = (target.querySelector('.disc') || target).getBoundingClientRect();
          g.style.transform = 'translate3d(' + (r.left + r.width / 2 - gw / 2) + 'px,' + (r.top + r.height / 2 - gh / 2) + 'px,0) scale(.35)'; g.style.opacity = '0';
          var off = teams()[ti].players.filter(function (q) { return String(q.number) === target.getAttribute('data-no') && q.starter; })[0];
          if (off) doSub(ti, off, p);
        } else {
          var rr = row.getBoundingClientRect();
          g.style.transform = 'translate3d(' + rr.left + 'px,' + rr.top + 'px,0)'; g.style.opacity = '0';
        }
        setTimeout(function () { g.remove(); }, 220);
      }
      function up() { finish(true); }
      function cancel() { finish(false); }
      function key(ev) { if (ev.key === 'Escape' && on) { ev.preventDefault(); ev.stopPropagation(); finish(false); } }
      if (!m) return;
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', cancel); window.addEventListener('keydown', key, true);
    });
  }
  /* Lineup screenshots dropped on (or chosen from) a side panel are read and fill the pitch and bench. */
  /* ti: the side the screenshot was dropped on. A side that already has players is only replaced after a yes. */
  function kickedOff(m) { return !!(m && L.currentPeriodKey(m.periods || {})); }
  function panelShots(m, files, ti) {
    var lu = (m && m.lineups && m.lineups[ti]) || {}, full = (lu.players || []).length, sb = (lu.subs || []).length;
    if (full && kickedOff(m)) return;
    if (!full || !Array.prototype.some.call(files || [], function (f) { return f && /^image\//.test(f.type); })) { readPanel(m, files, ti); return; }
    files = Array.prototype.slice.call(files);
    openModal('Replace ' + (ti ? m.away : m.home) + '\u2019s lineup?', sb ? h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: sb === 1 ? 'The substitution you made will be removed.' : 'The ' + sb + ' substitutions you made will be removed.' })) : h('span'),
      [h('button', { class: 'btn', text: 'Cancel', onclick: closeModal }), h('button', { class: 'btn primary', text: 'Replace', onclick: function () { closeModal(); if (!kickedOff(m)) readPanel(m, files, ti); } })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  function readPanel(m, files, ti) {
    var list = Array.prototype.filter.call(files || [], function (f) { return f && /^image\//.test(f.type); }).slice(0, MAX_SHOTS);
    if (!list.length || !m) return;
    var shots = list.map(function (f) { return { blob: f, url: URL.createObjectURL(f) }; });
    var blank = { blankHome: !m.home || m.home === 'Home', blankAway: !m.away || m.away === 'Away' };
    loadLineups(m, function () { return fetchLineups(shots, m.id, sportOf(m)); }, blank, function () { shots.forEach(function (x) { URL.revokeObjectURL(x.url); }); }, ti);
  }
  function wirePanelDrop(box, ti) {
    if (box._drop) return; box._drop = true;
    box.addEventListener('dragover', function (e) { var m = match(), side = m && m.lineups && m.lineups[ti]; if (!m || (side && (side.players || []).length && kickedOff(m)) || !e.dataTransfer || Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') < 0) return; e.preventDefault(); box.classList.add('dropping'); });
    box.addEventListener('dragleave', function (e) { if (!box.contains(e.relatedTarget)) box.classList.remove('dropping'); });
    box.addEventListener('drop', function (e) { if (!match()) return; e.preventDefault(); box.classList.remove('dropping'); panelShots(match(), e.dataTransfer.files, ti); });
  }
  function renderSides() {
    var t = teams(), m = match();
    var counts = L.countBy(S.events, function (r) { return r.kind === 'player' ? r.team + ':' + r.number : null; });
    /* red cards are the Red card hotkey's text logged against a player */
    var gk = goalKeys(), goals = {}, rug = !!m && isRugby(m);
    S.events.forEach(function (r) { if (r.kind !== 'player') return; var g = rug ? ((L.pointsOf(r.what, gk) || {}).k === 'try' ? 'try' : null) : L.isGoal(r.what, gk); if (g) (goals[r.team + ':' + r.number] = goals[r.team + ':' + r.number] || []).push(g); });
    var redWord = L.norm(roleWord('red')), yellowWord = L.norm(roleWord('yellow')), reds = {}, yellows = {};
    S.events.forEach(function (r) {
      if (r.kind !== 'player') return; var id = r.team + ':' + r.number, what = L.norm(r.what), min = !rug && r.min_label && r.min_label !== '-' ? r.min_label : '';
      if (!rug) { if (what === redWord && !reds[id]) reds[id] = min; return; }
      /* rugby: a second yellow is a red. After a 20 minute red card a replacement comes on, so the player can still be taken off. */
      if (what === yellowWord || /\byellow card\b|\bsin.?bin/.test(what)) { if (yellows[id] == null) yellows[id] = min; else if (reds[id] == null) reds[id] = min; }
      else if (/\bred card\b/.test(what) && reds[id] == null) reds[id] = min;
    });
    function cards(id, chip) {  /* the card on a player's circle, or with its minute on a bench row */
      var red = reds[id] != null, min = red ? reds[id] : yellows[id]; if (min == null) return null; var c = h('span', { class: 'rcard' + (red ? '' : ' yel') });
      return chip ? h('span', { class: 'schip' + (red ? ' red' : ' yel') }, c, min) : c;
    }
    ['home', 'away'].forEach(function (id, ti) {
      var box = $(id); box.textContent = ''; wirePanelDrop(box, ti);
      if (!m) { box.appendChild(h('div', { class: 'ghost' }, h('span', { class: 'dot t' + ti }), h('span', { text: ti ? 'Away lineup' : 'Home lineup' }))); return; }
      var team = t[ti];
      if (ui.loading[m.id] && (!team.players.length || ui.redo[m.id] === ti)) { box.appendChild(h('div', { class: 'ghost loading' }, h('span', { class: 'spin' }), h('span', { text: 'Formatting lineup\u2026' }), h('span', { class: 'gsub', text: 'This should only take a few seconds' }))); return; }
      /* the same file picker serves an empty side and Replace lineup */
      var fid = 'pf' + ti, pf = h('input', { type: 'file', id: fid, accept: 'image/*', multiple: true, hidden: true });
      pf.addEventListener('change', function () { panelShots(m, Array.prototype.slice.call(pf.files), ti); pf.value = ''; });
      function addB() { return h('button', { text: '+ Add player', onclick: function () { addPlayer(ti); } }); }
      if (!team.players.length) {
        box.appendChild(h('label', { class: 'ghost pdz', for: fid }, h('span', { class: 'dz1', text: TOUCH ? 'Add lineup screenshots' : 'Drop lineup screenshots here' }), h('span', { class: 'dz2', text: TOUCH ? 'Tap to choose photos' : 'Or click to upload files' })));
        box.appendChild(h('div', { class: 'pfoot' }, addB())); box.appendChild(pf); return;
      }
      var starters = team.players.filter(function (p) { return p.starter; }), bench = team.players.filter(function (p) { return !p.starter; });
      var placed = L.layout(starters, sportOf(m)), placedSet = placed.map(function (x) { return x.player; });
      var pitch = h.apply(null, ['div', { class: 'pitch s' + ti + (rug ? ' rug' : '') }].concat((rug ? ['half', 'l22 up', 'l22', 'l10 up', 'l10'] : ['half', 'circle', 'box', 'six']).map(function (c) { return h('div', { class: 'mk ' + c }); })));
      var subOff = {}, subOn = {};
      team.subs.forEach(function (x) { subOff[x.off] = x; subOn[x.on] = x; });
      function byNo(no) { return team.players.filter(function (q) { return q.number === no; })[0]; }
      /* two players with the same shirt number (a misread) get a warning until the AP fixes one */
      var seenNo = {}; team.players.forEach(function (q) { seenNo[q.number] = (seenNo[q.number] || 0) + 1; });
      function dupW(p) { return seenNo[p.number] > 1 ? h('span', { class: 'dupw', title: 'Two players share number ' + p.number + '. Click a player to fix it.', text: '!' }) : null; }
      placed.forEach(function (x) {
        var p = x.player, n = counts[ti + ':' + p.number], came = subOn[p.number], rd = reds[ti + ':' + p.number];
        var el = h('button', { class: 'pp' + (rd != null && !rug ? ' redc' : ''), 'data-no': String(p.number), title: p.name + (p.position ? ' \u00b7 ' + posName(p.position, m) : ''), style: 'left:' + x.x + '%;top:' + x.y + '%', onclick: function () { if (el._dragged) return; editPlayer(ti, p); } },
          h('span', { class: 'disc', text: String(p.number) }, ballMarks(goals[ti + ':' + p.number]), cards(ti + ':' + p.number), came ? h('span', { class: 'sbadge' }, swapIcon()) : null),
          h('span', { class: 'pn' }, dupW(p), shortName(p.name)));
        el._sp = p; wirePitchDrag(el, ti, p, rd != null && !rug);
        pitch.appendChild(el);
      });
      box.appendChild(pitch);
      function list(label, players, nopos) {
        if (!players.length) return;
        box.appendChild(h('div', { class: 'grp label', text: label }));
        players.forEach(function (p) {
          var n = counts[ti + ':' + p.number], on = subOff[p.number], rd = reds[ti + ':' + p.number], gone = on && byNo(on.on), canDrag = !nopos && (!on || rug) && rd == null;  /* rugby: players come back on after blood, HIA and front row changes */
          var row = h('button', { class: 'pl' + (on ? ' on' : '') + (canDrag ? ' drag' : '') + (nopos ? ' nopos' : '') + (rd != null && !rug ? ' redc' : ''), 'data-no': String(p.number), title: on ? 'Replaced by ' + (gone ? gone.name : '#' + on.on) + (rug ? '' : ' ' + on.min) : canDrag ? 'Drag onto a starter to substitute' : nopos && rd == null ? 'Drag onto a bench player to substitute' : null,
            onclick: function () { if (row._dragged) return; editPlayer(ti, p); } },
            h('span', { class: 'n', text: String(p.number) }), h('span', null, p.name, dupW(p), nopos ? h('span', { class: 'dupw', title: 'No position. Click to add one.', text: '!' }) : null),
            h('span', { class: 'rt' }, goals[ti + ':' + p.number] ? ballMarks(goals[ti + ':' + p.number], true) : null, on ? h('span', { class: 'schip' }, swapIcon(), rug ? '' : on.min) : null, cards(ti + ':' + p.number, true)));
          if (canDrag) { row._p = p; wireSubDrag(row, ti, p); }
          if (nopos) { row._sp = p; wirePitchDrag(row, ti, p, rd != null && !rug); }
          box.appendChild(row);
        });
      }
      list('Starting, no position', starters.filter(function (p) { return placedSet.indexOf(p) < 0; }), true);
      list('Bench', bench);
      /* once the match has kicked off the lineup stays: players can only be added */
      if (kickedOff(m)) { box.appendChild(h('div', { class: 'pfoot' }, addB())); return; }
      box.appendChild(h('div', { class: 'pfoot' }, addB(), h('button', { text: 'Replace lineup', onclick: function () { pf.click(); } }))); box.appendChild(pf);
    });
  }
  /* Number hotkeys: 1 starts the clock, the AP's own follow from 2, the number after the last one stops it.
     Plain numbers work when no box has the cursor; hold Option (Alt) while typing. */
  var EVENT_DEFAULTS = [['goal', 'goal'], ['own', 'own goal'], ['red', 'red card'], ['pen', 'pen conceded']],
    RUGBY_EVENTS = [['try', 'try'], ['con', 'conversion'], ['pg', 'penalty goal'], ['yellow', 'yellow card']], HK_MAX = 7;
  function eventDefaults(sport) { return sport === 'rugby' ? RUGBY_EVENTS : EVENT_DEFAULTS; }
  function cap1(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
  /* [{n: name, r: what it counts as}]. Renaming keeps what it counts as, so a renamed Goal still scores. */
  function hotList(sport) {
    var l = own('hkl', sport);
    if (l) return l.filter(function (x) { return x && String(x.n || '').trim(); }).slice(0, HK_MAX);
    var old = own('hk', sport) || {};  /* names changed before hotkeys could be added and removed */
    return eventDefaults(sport).map(function (d, i) { return { n: String(old[i + 2] || '').trim() || d[1], r: d[0] }; });
  }
  /* The text is the button label and what gets filled into Description. */
  function eventKeys(sport) {
    sport = sport || sportOf(match());
    return hotList(sport).map(function (x, i) { var t = String(x.n).trim(); return [String(i + 2), t.toLowerCase(), cap1(t)]; });
  }
  function stopKey() { return String(hotList(sportOf(match())).length + 2); }
  /* The word that counts as a goal, a card and so on: the hotkey's name, or the standard word once it has been removed. */
  function roleWord(role, sport) {
    sport = sport || sportOf(match());
    var x = hotList(sport).filter(function (k) { return k.r === role; })[0], d = eventDefaults(sport).filter(function (k) { return k[0] === role; })[0];
    return String(x ? x.n : d ? d[1] : '').trim().toLowerCase();
  }
  function clockKey(kind) {
    var m = match(), step = m && !m.ended_at ? L.nextStep(m.periods || {}, { et: m.has_et, pens: m.has_pens, sport: sportOf(m) }) : null;
    return step && step.action === kind ? step : null;
  }
  /* What 5 and 6 will do next, even while they can't be pressed yet, so the labels read ahead. */
  function peekLabels(m) {
    var o = { et: m.has_et, pens: m.has_pens, sport: sportOf(m) }, p = JSON.parse(JSON.stringify(m.periods || {}));
    var start = null, end = null;
    for (var i = 0; i < 4 && (!start || !end); i++) {
      var st = L.nextStep(p, o);
      if (!st) break;
      if (st.action === 'start') { if (!start) start = st.label; p[st.key] = { ko: 0 }; }
      else { if (!end) end = st.label; p[st.key].ended = true; }
    }
    return { start: start, end: end };
  }
  function renderHotbar() {
    var bar = $('hotbar'), m = match(); bar.textContent = '';
    bar.hidden = !m || !!m.ended_at;
    var sr = $('search'); sr.disabled = !m; if (!m) sr.value = '';
    $('endBtn').hidden = !m || !!m.ended_at; $('notesBtn').hidden = !m || !!m.ended_at;
    bar.classList.toggle('nokeys', !settings().useHk);
    if (bar.hidden) return;
    function key(n, label, cls, disabled) {
      return h('button', { class: 'hkb' + (cls ? ' ' + cls : ''), 'data-key': n, disabled: !!disabled, title: 'Key ' + n, onclick: function () { runHotkey(n); } },
        h('kbd', { text: n }), h('span', { text: label }));
    }
    var peek = peekLabels(m), start = clockKey('start'), end = clockKey('end');
    bar.appendChild(key('1', start ? start.label : peek.start || (canEnd(m) ? 'Match over' : L.START_LABEL[L.currentPeriodKey(m.periods || {})] || 'Match over'), 'clk' + (start ? ' go' : ''), !start));
    var last = stopKey();
    eventKeys().forEach(function (k) { bar.appendChild(key(k[0], k[2])); });
    if (!end && canEnd(m)) bar.appendChild(key(last, ui.endArmed ? 'Confirm end' : 'End session', 'clk last endsess' + (ui.endArmed ? ' armed' : '')));
    else bar.appendChild(key(last, end ? end.label : peek.end || 'Half time', 'clk last' + (end ? ' stop' : ''), !end));
    fitHotbar();
  }
  /* The largest text that fits: number beside the name for as long as there is room, then above it. */
  function fitHotbar() {
    var bar = $('hotbar'); if (bar.hidden || !bar.clientWidth) return;
    var steps = [['', 15, 10], ['many one', 15, 10], ['many one', 15, 8], ['many', 15, 10], ['many', 15, 8], ['many', 15, 6], ['many', 14, 6], ['many', 13, 6], ['many', 12, 6], ['many', 11, 6]];  /* layout, text size, space around everything in a key */
    bar.classList.add('fitting');  /* leaves room for the longer End session label, so the size stays put at full time */
    steps.some(function (x) {
      bar.classList.toggle('many', !!x[0]); bar.classList.toggle('one', x[0] === 'many one'); bar.style.setProperty('--hf', x[1] + 'px'); bar.style.setProperty('--hp', x[2] + 'px');
      return bar.lastChild.getBoundingClientRect().right <= bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight) + 1 && ![].some.call(bar.querySelectorAll('.hkb span'), function (t) { return t.scrollWidth > t.clientWidth + 1 || t.scrollHeight > t.clientHeight + 1; });
    });
    bar.classList.remove('fitting');
  }
  window.addEventListener('resize', function () { fitHotbar(); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { fitHotbar(); });
  function runHotkey(n) {
    if (!match()) return;
    var b = document.querySelector('.hkb[data-key="' + n + '"]');
    if (b) { b.classList.add('hit'); setTimeout(function () { b.classList.remove('hit'); }, 180); }
    var ev = eventKeys().filter(function (k) { return k[0] === n; })[0];
    if (ev) { fireHotkey(ev[1]); return; }
    if (n === '1' && clockKey('start')) doStep();
    if (n === stopKey()) { if (clockKey('end')) doStep(); else if (canEnd(match())) endSession(); }
  }
  /* Team name, colour dot and score sit in the top panel, directly above each lineup. */
  /* Tap a big team name to rename it in place: Enter or clicking away saves, Esc cancels. */
  function editTeamName(ti) {
    var m = match(); if (!m) return;
    var el = $(ti ? 'hAway' : 'hHome'), nm = el.querySelector('.nm');
    var inp = h('input', { class: 'nm nmedit', value: ti ? m.away : m.home, maxlength: '30', 'aria-label': ti ? 'Away team name' : 'Home team name', autocomplete: 'off', spellcheck: 'false' });
    var done = false;
    ui.editingName = true;
    function finish(save) {
      if (done) return; done = true; ui.editingName = false;
      var v = inp.value.trim();
      if (save && v && v !== (ti ? m.away : m.home)) {
        if (ti) m.away = v; else m.home = v;
        saveMatch(m); renderAll(); return;
      }
      renderHeads(match());
    }
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      e.stopPropagation();
    });
    inp.addEventListener('blur', function () { finish(true); });
    nm.replaceWith(inp); inp.focus(); inp.select();
  }
  function renderHeads(m) {
    if (ui.editingName) return;
    var t = teams(), sc = scoreOf(S.events, match());
    [['hHome', 0], ['hAway', 1]].forEach(function (x) {
      var el = $(x[0]), ti = x[1]; el.textContent = '';
      if (!m) return;
      var goals = ti ? sc.a : sc.h, pk = ti ? sc.pa : sc.ph;
      el.appendChild(h('span', { class: 'dot t' + ti }));
      el.appendChild(h('button', { class: 'nm editable', title: 'Tap to rename', 'aria-label': 'Rename ' + (ti ? 'away' : 'home') + ' team', text: t[ti].name, onclick: function () { editTeamName(ti); } }));
      el.appendChild(h('span', { class: 'sc' }, String(goals), (sc.ph || sc.pa) ? h('span', { class: 'pk', text: '(' + pk + ')' }) : null));
    });
  }
  function tabTitle() { var n = (S.profile && S.profile.display_name || '').trim(); if ((readUsageCache() || {}).admin) n = (n.split(' ')[0] || 'Admin') + ' (admin)'; return n ? 'Timecode \u00b7 ' + n : 'Timecode'; }
  function renderTop() {
    var m = match();
    document.querySelector('.composer').hidden = !m || !!m.ended_at;
    renderHeads(m);
    if (!m) { document.title = tabTitle(); return; }
    var sc = scoreOf(S.events, match()), was = m.score || {};
    /* keep the saved score in step with the log so the match list can show it */
    if (['h', 'a', 'ph', 'pa'].some(function (k) { return (was[k] || 0) !== sc[k]; })) { m.score = sc; saveMatch(m); }
    document.title = tabTitle();
  }
  function renderAll() { if (notesOpen() && notesFor !== (match() ? match().id : 'home') && !(notesFor === 'home' && !match())) { $('notes').classList.remove('show'); $('notes').hidden = true; $('app').classList.remove('noting'); $('search').placeholder = 'Search logs\u2026'; $('search').value = ''; } renderHome(); applyColors(); renderTop(); renderStep(); renderFilters(); renderLog(); renderSides(); renderHotbar(); renderStamp(); tick(); }


  /* ================= home screen (no match open) ================= */
  function renderHome() {
    var on = !match(), app = $('app'), hs = $('homeScr');
    var tg = groupById(homeTab); if ((tg && !ofSport(tg)) || (homeTab === '@me' && !sharedLogs().length)) homeTab = 'mine';
    app.classList.toggle('onhome', on); app.classList.toggle('nomin', isRugby(match())); hs.hidden = !on;
    if (!on) return;
    if (tabDrag) { tabDrag.again = true; return; }
    var keepFocus = document.activeElement && document.activeElement.id === 'homeSearch';
    var was = hs.querySelector('.plist'), top = was && hs.tab === homeTab ? was.scrollTop : 0; hs.tab = homeTab;  /* the list stays where it was scrolled to */
    hs.textContent = '';
    hs.appendChild(h('div', { class: 'hbar' },
      h('span', { class: 'hname' }, (S.profile && S.profile.display_name) || '', (readUsageCache() || {}).admin ? h('span', { class: 'hadm', text: ' \u00b7 admin' }) : null),
      h('button', { class: 'tcw', type: 'button', 'aria-label': 'Sync timecode', onclick: openSync }, h('span', { class: 'hclock', id: 'homeTc' }), syncHint()),
      h('span', { class: 'hbtns' }, h('button', { class: 'iconbtn', 'aria-label': 'Notes', title: 'Notes (Esc)', onclick: function () { if (notesOpen()) closeNotes(); else openNotes(); } }, noteIcon()), !TOUCH || !rugbyOn() ? null : h('button', { class: 'iconbtn', id: 'sportBtn', 'aria-label': 'Sport: ' + sportName(settings().sport), title: sportName(settings().sport), onclick: function () { openSport(true); } }, sIcon(settings().sport)), h('button', { class: 'iconbtn', id: 'gearBtn', 'aria-label': 'Settings', title: 'Settings', onclick: openSettings }, gearIcon()))));
    var wrap = h('div', { class: 'hwrap' });
    wrap.appendChild(h('button', { class: 'newcard', onclick: openNewMatch },
      (function () { var s = h('span', { class: 'ncplus', 'aria-hidden': 'true' }); s.innerHTML = '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M10 2v16M2 10h16"/></svg>'; return s; })(),
      h('span', { class: 'nctext' }, h('span', { class: 'nct', text: 'Start logging' }), h('span', { class: 'ncs', text: 'Enter teams, competition and lineup screenshots' }))));
    if (SCAN) wrap.appendChild(scanBox());

    var all = S.matches.filter(function (m) { return !m.ended_at || ofSport(m); }).sort(function (a, b) { return (b.created_at || '').localeCompare(a.created_at || ''); });
    var head = h('div', { class: 'phead' }, h('h1', { text: 'Past matches' })); wrap.appendChild(head);

    var tabs = sportGroups().length || sharedLogs().length ? groupTabs() : null; if (tabs) wrap.appendChild(tabs);
    var mine = homeTab === 'mine', draw = mine ? drawMine : drawGroupLogs, gq = null;
    if (!mine || all.length) {
      gq = h('input', { class: 'search', type: 'search', id: 'homeSearch', placeholder: PHONE ? 'Search\u2026' : 'Search by team, competition, ' + (mine ? '' : 'user, ') + 'date or result', 'aria-label': 'Search past matches', autocomplete: 'off', spellcheck: 'false', value: grpQ });
      gq.addEventListener('input', function () { grpQ = gq.value; draw(); box.scrollTop = 0; });
      gq.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); if (grpQ) { gq.value = grpQ = ''; draw(); } else gq.blur(); } });
      var find = h('span', { class: 'sbox' }, gq); find.insertAdjacentHTML('afterbegin', '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>'); head.appendChild(find);
    }
    var box = h('div', { class: 'plist', id: mine ? 'mlogs' : 'glogs' }); wrap.appendChild(box); hs.appendChild(wrap);
    if (tabs) { var sel = tabs.querySelector('[aria-selected=true]'); if (sel) tabs.scrollLeft = sel.offsetLeft - (tabs.clientWidth - sel.offsetWidth) / 2; }
    var bar = box.offsetWidth - box.clientWidth; if (bar) box.style.paddingRight = Math.max(0, 24 - bar) + 'px';  /* a scrollbar that takes up room sits in the margin */
    draw(); box.scrollTop = top; if (!mine) fetchGroupLogs(homeTab);
    if (keepFocus && gq) { gq.focus(); gq.setSelectionRange(gq.value.length, gq.value.length); }
    tickHome();
    function drawMine() {
    box.textContent = ''; var list = findMatches(all);
    if (!all.length) box.appendChild(h('div', { class: 'pempty' }, h('div', { text: 'No matches yet' }), h('div', { class: 'pempty2', text: PHONE ? 'Log matches on a laptop or iPad and they will appear here.' : 'Matches you log will appear here.' })));
    else if (!list.length) box.appendChild(h('div', { class: 'pempty' }, h('div', { text: 'No matches found' })));
    var card = null;
    list.forEach(function (m) {
      card = monthCard(box, m, card);
      var row = h('div', { class: 'prow' });
      function plain() {
        row.textContent = ''; row.classList.remove('asking', 'swipe');
        function pre() { loadEvents(m.id).catch(function () {}); }
        var icons = [sharedNames(m).length ? h('span', { class: 'pnote pshare', title: 'Shared with ' + sharedNames(m).join(', ') }, groupIcon()) : null, hasNotes(m) ? h('span', { class: 'pnote', title: 'Has notes' }, noteIcon()) : null].filter(Boolean);
        row.appendChild(h.apply(null, ['button', { class: 'pmain', title: 'View log', onclick: function () { if (SCAN && toCheck(m)) reopenCheck(m); else openSummary(m); }, onpointerenter: pre, onfocus: pre }].concat(matchMain(m, '', SCAN && toCheck(m) ? 'To check' : '', icons.length ? h.apply(null, ['span', { class: 'picons' }].concat(icons)) : null))));
        /* a match that is still being logged on another device can only be ended or left there */
        var off = !m.ended_at && !PHONE && idle.indexOf(m.id) >= 0; row.classList.toggle('off', off);
        if (off) row.appendChild(h('button', { class: 'btn sm primary presume', text: 'Resume', onclick: function (e) { resumeMatch(m.id, e.currentTarget); } }));
        else if (m.ended_at) rowDel(row, 'Delete match', ask, plain);
      }
      function ask() {
        row.textContent = ''; row.classList.remove('swipe'); row.classList.add('asking');
        row.appendChild(h('span', { class: 'pq' }, 'Delete this log?', h('span', { class: 'pqs', text: sharedNames(m).length ? (PHONE ? 'Also removed for shared groups & users. This cannot be undone.' : 'It will also be removed for shared groups & users. This action cannot be undone.') : 'This action cannot be undone.' })));
        row.appendChild(h('span', { class: 'pqb' }, h('button', { class: 'btn sm quiet', text: 'Cancel', onclick: plain }), h('button', { class: 'btn sm danger', text: 'Delete', onclick: function () { removeMatch(m.id); } })));
      }
      plain(); card.appendChild(row);
    });
    }
  }
  function removeMatch(id) {
    S.matches = S.matches.filter(function (x) { return x.id !== id; }); if (SCAN) scanKeep(id);
    queue('matches', 'del', id);
    try { var c = readCache(); if (c.events) { delete c.events[id]; localStorage.setItem(ck(), JSON.stringify(c)); } } catch (e) {}
    if (S.matchId === id) switchMatch(null); else { writeCache(); renderHome(); }
    toast('Match deleted');
  }
  function tickHome() { var e = $('homeTc'); if (e) e.textContent = L.fmtTC(L.stampAt({}, Date.now(), offset(), sportOf(match())).tc); }
  function gearIcon() {
    var e = document.createElement('span'); e.className = 'eyeic';
    e.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
    return e;
  }
  function noteIcon() {
    var e = document.createElement('span'); e.className = 'eyeic';
    e.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/></svg>';
    return e;
  }

  /* ================= notes: Esc opens a notepad for rogue notes, Esc again goes back to the log =================
     Each line is stamped with the timecode and minute when you start typing it, shown grey on the left like the log. */
  var notesT, nRows = [], escEmpty = true, escHadOverlay = false;
  function notesOpen() { return !$('notes').hidden; }
  function parseNotes(v) {
    if (!v) return [];
    try { var a = JSON.parse(v); if (Array.isArray(a)) return a.filter(function (r) { return r && typeof r.t === 'string'; }); } catch (e) { /* older plain text */ }
    return String(v).split('\n').filter(function (l) { return l.trim(); }).map(function (l) { return { tc: null, min: '', t: l }; });
  }
  function notesText(rows) { var k = rows.filter(function (r) { return r.t.trim(); }); return k.length ? JSON.stringify(k) : ''; }
  function hasNotes(m) { return parseNotes(m && m.notes).length > 0; }
  function liveStamp() {
    var m = match(), st = L.stampAt(m ? m.periods : {}, Date.now(), offset(), sportOf(match()));
    if (!m) return { tc: st.tc, min: '' };  /* general notes: time of day only */
    return { tc: st.tc, min: st.minVal != null ? st.minLabel : (st.period || isRugby(m) ? st.minLabel : "0'") };
  }
  var notesFor = null;  /* the match the notepad belongs to, or 'home' for general notes */
  function noteRow(r, i) {
    var tc = h('span', { class: 'ntc', text: r.tc != null ? tcShort(r.tc) : '' }), mn = h('span', { class: 'nmin', text: r.min || '' });
    var inp = h('input', { class: 'nline', value: r.t, spellcheck: 'true', autocomplete: 'off', 'data-i': String(i), placeholder: i === 0 && nRows.length === 1 ? 'Notes\u2026' : '' });
    var row = h('div', { class: 'nrow' + (r.tc == null && !r.t ? ' draft' : '') }, tc, mn, inp);
    inp.addEventListener('input', function () {
      /* the timecode is caught by the first real character; clear the line again and it goes back to running */
      if (r.tc == null && inp.value.trim()) { var st = liveStamp(); r.tc = st.tc; r.min = st.min; tc.textContent = tcShort(r.tc); mn.textContent = r.min; row.classList.remove('draft'); }
      else if (r.tc != null && !inp.value.trim()) { r.tc = null; r.min = ''; row.classList.add('draft'); tickNotes(); }
      r.t = inp.value; clearTimeout(notesT); notesT = setTimeout(saveNotes, 600);
    });
    inp.addEventListener('keydown', function (e) {
      var k = nRows.indexOf(r);
      if (e.key === 'Enter') {
        e.preventDefault(); if (!r.t.trim()) return;
        var next = nRows[k + 1];
        if (!next || next.t) { next = { tc: null, min: '', t: '' }; nRows.splice(k + 1, 0, next); drawNotes(); }
        focusNote(k + 1);
      } else if (e.key === 'Backspace' && !inp.value && nRows.length > 1) {
        e.preventDefault(); nRows.splice(k, 1); drawNotes(); focusNote(Math.max(0, k - 1)); saveNotes();
      } else if (e.key === 'ArrowUp' && k > 0) { e.preventDefault(); focusNote(k - 1); }
      else if (e.key === 'ArrowDown' && k < nRows.length - 1) { e.preventDefault(); focusNote(k + 1); }
    });
    return row;
  }
  function drawNotes() {
    var box = $('nList'); box.textContent = '';
    nRows.forEach(function (r, i) { box.appendChild(noteRow(r, i)); });
    tickNotes(); filterNotes();
  }
  function focusNote(i) { var el = $('nList').querySelectorAll('.nline')[i]; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); el.scrollIntoView({ block: 'nearest' }); } }
  function tickNotes() {
    if (!notesOpen()) return;
    var st = null;
    $('nList').querySelectorAll('.nrow.draft').forEach(function (row) { st = st || liveStamp(); row.children[0].textContent = tcShort(st.tc); row.children[1].textContent = st.min; });
  }
  /* the header search follows the view: Search logs in the log, Search notes in the notepad */
  var logQ = '';
  function swapSearch(toNotes) {
    var sr = $('search'), box = sr.parentNode;
    box.classList.remove('swap'); void box.offsetWidth; box.classList.add('swap');
    if (toNotes) { logQ = sr.value; sr.value = ''; sr.placeholder = 'Search notes\u2026'; }
    else { sr.value = logQ; sr.placeholder = 'Search logs\u2026'; renderLog(); }
  }
  function filterNotes() {
    var q = L.norm($('search').value);
    $('nList').querySelectorAll('.nrow').forEach(function (row) {
      var inp = row.querySelector('.nline');
      row.hidden = !(!q || row.classList.contains('draft') || L.norm(inp.value).indexOf(q) >= 0);
    });
  }
  function openNotes() {
    var m = match(); if ((m && m.ended_at) || notesOpen()) return;
    endLineUndo(); notesFor = m ? m.id : 'home';
    nRows = parseNotes(m ? m.notes : settings().gnotes);
    nRows.push({ tc: null, min: '', t: '' });
    var n = $('notes'); n.hidden = false; void n.offsetWidth; n.classList.add('show'); $('app').classList.add('noting'); if (m) swapSearch(true);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    drawNotes();
    setTimeout(function () { focusNote(nRows.length - 1); }, 60);
  }
  function saveNotes() {
    var v = notesText(nRows);
    if (notesFor === 'home') { if (v !== settings().gnotes) setSettings({ gnotes: v }); return; }
    var m = S.matches.filter(function (x) { return x.id === notesFor; })[0]; if (!m) return;
    if (v === (m.notes || '')) return;
    m.notes = v; saveMatch(m);
  }
  function closeNotes() {
    if (!notesOpen()) return;
    clearTimeout(notesT); saveNotes();
    var n = $('notes'); n.classList.remove('show'); $('app').classList.remove('noting'); if (notesFor !== 'home') swapSearch(false);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    setTimeout(function () { if (!n.classList.contains('show')) n.hidden = true; }, 200);
  }
  function bindNotes() {
    $('notesBtn').addEventListener('click', function () { if (notesOpen()) closeNotes(); else openNotes(); });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      /* an Esc that closes a pop-up, Settings or the example screenshots only does that */
      escHadOverlay = !$('modalScrim').hidden || !$('settingsScrim').hidden || !$('exScrim').hidden || !$('tutScrim').hidden;
      if (notesOpen() && $('modalScrim').hidden && $('settingsScrim').hidden) { e.preventDefault(); e.stopPropagation(); closeNotes(); return; }
      /* remember whether the log line was empty before Esc clears it: Esc only opens notes from an empty line */
      escEmpty = !whoInp.value && !whatInp.value && !evsInp.value;
    }, true);
  }
  /* ================= tutorial ================= */
  /* Five short pages, each with a small drawing of that part of the app. Opens by itself the first
     time someone signs in, and again any time from the ? button. */
  var RUGBY_PIC = '<div class="tuc tulu"><div class="tupitch"><i class="tuhalf"></i>' + [[1, 27, 9], [2, 50, 9], [3, 73, 9], [4, 38, 21], [5, 62, 21], [6, 17, 33], [8, 50, 34], [9, 37, 47], [10, 58, 56], [12, 36, 67], [13, 64, 71], [15, 50, 90]].map(function (x) { return '<span class="tup" style="left:' + x[1] + '%;top:' + x[2] + '%">' + x[0] + '</span>'; }).join('') + '<span class="tup" style="left:13%;top:78%">11</span><span class="tup tutgt" style="left:83%;top:28%">7<em class="tusub"></em></span><span class="tup" style="left:87%;top:81%">14</span></div>';
  /* rg: the rugby version */
  function tutPages(rg) { return [
    { t: 'Start a match', d: (PHONE ? 'On a laptop or iPad, press' : 'Press') + ' <b>Start logging</b>, enter team names and drop in the <b>lineup screenshots</b>. The starting ' + (rg ? 'XVs and replacements' : 'XIs and subs') + ' are imported in a few seconds.',
      pic: '<div class="tuc tunm"><div class="tutm"><span class="tud" style="background:#e30613"></span>' + (rg ? 'Leicester' : 'Brentford') + '</div><span class="tuv">vs</span><div class="tutm"><span class="tud" style="background:#2b2b2b;box-shadow:0 0 0 1.5px #fff inset"></span>' + (rg ? 'Saracens' : 'Newcastle') + '</div>' +
           '<div class="tudz"><span class="tushot"><i></i><i></i><i></i><i></i></span><span class="tushot"><i></i><i></i><i></i></span><span class="tudzt">Drop lineup screenshots here</span></div></div>' },
    { t: 'Monthly limits', d: 'Each account has a monthly limit of sessions and scans. ' +
        ((readUsageCache() || {}).credits ? 'View remaining sessions and upgrade your plan in <b>Settings</b>.' : 'View remaining sessions in <b>Settings</b>.'),
      pic: '<div class="tuc tusl"><div class="on"><span>Match kicked off</span><b>1 session</b></div><div class="on"><span>Paper log scanned</span><b>1 scan</b></div><div><span>Match set up, but not kicked off</span><b>Free</b></div><div><span>Lineup uploads</span><b>Free</b></div></div>' },
    { t: 'Log a moment', d: 'Start typing a <b>Name</b> and the timecode is recorded automatically. Add a <b>Description</b> and the <b>EVS Clip</b> number (optional), then press <b>Enter</b> to log entry.',
      pic: '<div class="tuc"><div class="tucomp' + (rg ? ' nm' : '') + '"><span class="tutc">20:14:07</span>' + (rg ? '' : '<span class="tumin">23\'</span>') + '<span class="tuin">' + (rg ? 'Harris' : 'Schade') + '</span><span class="tuin">' + (rg ? 'Line break' : 'Chance') + '</span><span class="tuin tuclip">112</span><span class="tulog">Log</span></div>' +
           '<div class="turow' + (rg ? ' nm' : '') + '"><span class="tutc f">20:11:52</span>' + (rg ? '' : '<span class="tumin f">21\'</span>') + '<span><span class="tud sm" style="background:#e30613"></span>' + (rg ? 'Ward' : 'Igor Thiago') + '</span><span>' + (rg ? 'Turnover won' : 'Shot saved') + '</span><span class="tuclipn">111</span></div>' +
           '<div class="turow' + (rg ? ' nm' : '') + '"><span class="tutc f">20:06:31</span>' + (rg ? '' : '<span class="tumin f">15\'</span>') + '<span><span class="tud sm" style="background:#2b2b2b;box-shadow:0 0 0 1px #fff inset"></span>Barnes</span><span>' + (rg ? 'Try' : 'Goal') + '</span><span class="tuclipn">108</span></div></div>' },
    { t: 'Hotkeys', d: 'Use number keys to record timecodes for kick-off and half-time, and other major events. ' + 'Hotkeys can be customised or disabled in Settings.',
      pic: '<div class="tuc tuhk"><span class="tukb go"><kbd>1</kbd>Kick off</span><span class="tukb hit"><kbd>2</kbd>' + (rg ? 'Try' : 'Goal') + '</span><span class="tukb"><kbd>3</kbd>' + (rg ? 'Conversion' : 'Own goal') + '</span><span class="tukb"><kbd>4</kbd>' + (rg ? 'Penalty goal' : 'Red card') + '</span><span class="tukb"><kbd>5</kbd>' + (rg ? 'Yellow card' : 'Pen conceded') + '</span><span class="tukb stop"><kbd>6</kbd>Half time</span>' + '</div>' },
    { t: 'Lineups', d: 'Drag a player onto the pitch to log a ' + (rg ? 'replacement' : 'substitution') + ', or drag two players to swap their positions. Players can also be manually edited, added and removed.',
      pic: (rg ? RUGBY_PIC : '<div class="tuc tulu"><div class="tupitch"><i class="tuhalf"></i><i class="tubox"></i>' +
           '<span class="tup" style="left:50%;top:84%">1</span><span class="tup" style="left:22%;top:64%">2</span><span class="tup" style="left:41%;top:66%">5</span><span class="tup" style="left:59%;top:66%">6</span><span class="tup" style="left:78%;top:64%">3</span>' +
           '<span class="tup" style="left:32%;top:42%">8</span><span class="tup" style="left:68%;top:42%">10</span><span class="tup tuhl" style="left:50%;top:20%">9<em class="tuball"></em></span><span class="tup" style="left:20%;top:24%">7</span><span class="tup tutgt" style="left:80%;top:24%">11<em class="tusub"></em></span></div>') +
           '<svg class="tuarrow" viewBox="0 0 100 50" fill="none"><path d="M92 9 C 66 9, 40 18, 20 34" stroke="currentColor" stroke-width="2" stroke-dasharray="4 4" stroke-linecap="round"/><path d="M21 25 L18 36 L29 37" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg><div class="tubench"><div class="tubl tudrag"><span class="tup sm">19</span>' + (rg ? 'Harris' : 'Schade') + '</div><div class="tubl"><span class="tup sm">' + (rg ? 21 : 14) + '</span>' + (rg ? 'Ellis' : 'Lewis-Potter') + '</div><div class="tubl"><span class="tup sm">23</span>' + (rg ? 'Marsh' : 'Yarmoliuk') + '</div></div></div>' },
    { t: 'Notes', d: TOUCH ? 'Tap the <b>pencil</b> to open your notes: each line records the timecode as you start typing. Tap <b>Close notes</b> to return to log screen.' : 'Press <b>Esc</b> to open your notes: each line records the timecode as you start typing. Press Esc again to close notes and return to log screen.',
      pic: '<div class="tuc tunt"><div class="tuesc"><kbd>Esc</kbd></div><div class="tunotes"><div class="tunr' + (rg ? ' nm' : '') + '"><span class="tutc f">20:09:12</span>' + (rg ? '' : '<span class="tumin f">18\'</span>') + '<span>' + (rg ? 'Blitz defence up fast, space in behind' : 'Defensive line too high, space in behind') + '</span></div><div class="tunr' + (rg ? ' nm' : '') + '"><span class="tutc f">20:15:40</span>' + (rg ? '' : '<span class="tumin f">24\'</span>') + '<span>' + (rg ? 'Winning the breakdown, three turnovers' : 'High press working, three turnovers') + '</span></div><div class="tunr' + (rg ? ' nm' : '') + '"><span class="tutc f">20:21:03</span>' + (rg ? '' : '<span class="tumin f">30\'</span>') + '<span>' + (rg ? 'Check TMO angle for the grounding' : 'Check VAR angle for the handball') + '</span></div></div></div>' },
    { t: 'Scan a paper log', d: (TOUCH ? 'Tap' : 'Press') + ' <b>Scan paper logs</b> and add photos of a handwritten log. It is turned into a digital log, and anything unclear is marked for you to check before saving.',
      pic: '<div class="tuc tuscn"><div class="tupap"><i></i><i></i><i></i><i></i><i></i><i></i></div><svg viewBox="0 0 40 20" width="40" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10h32M28 3.500l7 6.500-7 6.500"/></svg><div class="tunotes">' +
        [['20:14:07', rg ? 'Harris' : 'Schade', rg ? 'Line break' : 'Chance', '112'], ['20:17:3<em>?</em>', rg ? 'Ward' : 'Igor Thiago', rg ? 'Turnover won' : 'Shot saved', '113'], ['20:21:40', 'Barnes', rg ? 'Try' : 'Goal', '114']].map(function (x) { return '<div class="tuscr"><span class="tutc">' + x[0] + '</span><span>' + x[1] + '</span><span>' + x[2] + '</span><span class="tuclipn">' + x[3] + '</span></div>'; }).join('') + '</div></div>' },
    { t: 'Groups', d: 'Create a <b>group</b> in Settings and invite your colleagues with a link. Shared logs and notes can be viewed by everyone in the group.',
      pic: '<div class="tuc tugp"><div class="tugh"><span class="tume"></span><span class="on">' + (rg ? 'Six Nations 2027' : 'Euros 2028') + '</span></div><div class="tugs">' + (rg ? 'Six Nations' : 'Euros') + '</div><div class="tugr"><span class="tutc f">' + (rg ? '20 Mar' : '1 Jul') + '</span><span class="tug1"><span class="tud sm" style="background:#8a8a8a"></span>' + (rg ? 'Ireland' : 'Germany') + '</span><b>' + (rg ? '24\u201317' : '2\u20131') + '</b><span class="tug2">France<span class="tud sm" style="background:#3b6fd4"></span></span><span class="tugb">User 1</span></div><div class="tugr"><span class="tutc f">' + (rg ? '13 Mar' : '25 Jun') + '</span><span class="tug1"><span class="tud sm" style="background:#c8323c"></span>' + (rg ? 'Wales' : 'Spain') + '</span><b>' + (rg ? '10\u201331' : '0\u20130') + '</b><span class="tug2">England<span class="tud sm" style="background:#b9c4d6"></span></span><span class="tugb">User 2</span></div><div class="tugr"><span class="tutc f">' + (rg ? '6 Mar' : '17 Jun') + '</span><span class="tug1"><span class="tud sm" style="background:#e0a62a"></span>' + (rg ? 'Scotland' : 'Belgium') + '</span><b>' + (rg ? '19\u201322' : '1\u20132') + '</b><span class="tug2">France<span class="tud sm" style="background:#3b6fd4"></span></span><span class="tugb">User 3</span></div></div>' }
  ].filter(function (p) { return p.t !== 'Groups' || !grpSoon(); }); }
  var TUT = [];
  var tutI = 0, tutFirst = false, tutStay = false;
  function tutOpen() { return !$('tutScrim').hidden; }
  function openTutorial(first, stay) {  /* stay: over Settings, which is there again afterwards */
    if (!stay) closeSettings(); if (notesOpen()) closeNotes();
    tutI = 0; tutFirst = !!first; tutStay = !!stay; TUT = tutPages(settings().sport === 'rugby'); renderTut(); $('tutScrim').hidden = false;
    setTimeout(function () { var n = $('tutNext'); if (n) n.focus(); }, 30);
  }
  function closeTutorial() {
    if (!tutOpen()) return;
    $('tutScrim').hidden = true;
    if (!settings().tut) setSettings({ tut: true });
  }
  function renderTut() {
    var box = $('tut'), p = TUT[tutI], last = tutI === TUT.length - 1;
    box.textContent = '';
    box.appendChild(h('div', { class: 'mh tuh' }, h('h2', { text: 'How to use Timecode' }), h('button', { class: 'sx', 'aria-label': 'Close', title: 'Close', text: '\u00d7', onclick: closeTutorial })));
    var pic = h('div', { class: 'tupic' }); pic.innerHTML = p.pic; var me = pic.querySelector('.tume'); if (me) me.textContent = 'All'; box.appendChild(pic);
    var body = h('div', { class: 'tubody' });
    body.appendChild(h('div', { class: 'tustep', text: (tutI + 1) + ' of ' + TUT.length }));
    body.appendChild(h('h2', { class: 'tut', text: p.t }));
    var d = h('p', { class: 'tutd' }); d.innerHTML = p.d; body.appendChild(d);
    box.appendChild(body);
    var dots = h('div', { class: 'tudots' });
    TUT.forEach(function (_, i) { dots.appendChild(h('button', { class: 'tudot' + (i === tutI ? ' on' : ''), 'aria-label': 'Page ' + (i + 1), onclick: function () { tutI = i; renderTut(); } })); });
    box.appendChild(h('div', { class: 'tufoot' },
      h('button', { class: 'tuskip' + (last ? ' gone' : ''), text: 'Skip', onclick: closeTutorial, tabindex: last ? '-1' : null }),
      dots,
      h('div', { class: 'tunav' },
        tutI ? h('button', { class: 'btn', text: 'Back', onclick: function () { tutI--; renderTut(); $('tutNext').focus(); } }) : null,
        h('button', { class: 'btn primary', id: 'tutNext', text: last ? (tutStay ? 'Done' : 'Get started') : 'Next', onclick: function () { if (last) closeTutorial(); else { tutI++; renderTut(); $('tutNext').focus(); } } }))));
  }
  function bindTutorial() {
    $('tutScrim').addEventListener('mousedown', function (e) { if (e.target === $('tutScrim')) closeTutorial(); });
    document.addEventListener('keydown', function (e) {
      if (!tutOpen()) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeTutorial(); return; }
      if (e.key === 'ArrowRight' && tutI < TUT.length - 1) { e.preventDefault(); e.stopPropagation(); tutI++; renderTut(); $('tutNext').focus(); return; }
      if (e.key === 'ArrowLeft' && tutI > 0) { e.preventDefault(); e.stopPropagation(); tutI--; renderTut(); $('tutNext').focus(); return; }
      /* keep hotkeys and typing from reaching the log behind it */
      if (e.key !== 'Tab' && e.key !== 'Enter' && e.key !== ' ') e.stopPropagation();
    }, true);
  }
  /* ================= modal + drawer ================= */
  /* One window at a time. A pop-up that follows an open one glides from the old size to the new one. */
  function calm() { return window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches; }
  var GLIDE = 'cubic-bezier(.32,.72,0,1)';  /* quick start, long soft stop, like iPhone Settings */
  function slideIn(el, dx) { if (el.animate && !calm()) el.animate([{ opacity: 0, transform: 'translateX(' + dx + 'px)' }, { opacity: 1, transform: 'none' }], { duration: 350, easing: GLIDE }); }
  /* The contents of a window move, its lines and edges stay. */
  function slideAll(box, dx) { Array.prototype.forEach.call(box.children, function (c) { if (c.classList.contains('mh')) slideIn(c.firstChild, dx); else if (c.classList.contains('mf')) Array.prototype.forEach.call(c.children, function (b) { slideIn(b, dx); }); else slideIn(c, dx); }); }
  function fadeIn(el, ms) { if (el.animate && !calm()) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: 'ease-out' }); }
  function fadeOut(el, ms, then) { el.style.pointerEvents = 'none'; if (!el.animate || calm()) { then(); return; } el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: 'ease-out', fill: 'forwards' }); setTimeout(then, ms); }
  var pageDepth = 0;
  /* A page of its own in Settings if that is open (key: the same page again is drawn in place), otherwise a pop-up with Back. */
  function openPage(title, body, footer, back, cls, key) {
    if (setOpen()) { var f = (footer || []).filter(Boolean); sPage(key || title, title, function () { return [body, f.length ? h.apply(null, ['div', { class: 'sfoot' }].concat(f)) : null]; }, { cls: cls }); return; }
    var m = $('modal'), was = !$('modalScrim').hidden && m.classList.contains('page'), w = m.style.width, ht = m.style.height, depth = back ? (back.depth || 2) : 1;
    var mf = (back ? [h('button', { class: 'btn backb', type: 'button', text: 'Back', onclick: function () { pageDepth = 99; back(); } })] : []).concat(footer || []);
    openModal(title, body, mf, true); m.classList.add('page'); if (cls) cls.split(' ').forEach(function (c) { m.classList.add(c); });
    m.style.width = 'min(600px,calc(100% - 32px))'; if (was && ht) { m.style.width = w; m.style.height = ht; } else { m.style.height = m.offsetHeight + 'px'; var inner = m.querySelector('.mb'); if (inner) m.style.height = m.offsetHeight + Math.max(0, inner.scrollHeight - inner.clientHeight) + 1 + 'px'; }
    if (was) slideAll(m, pageDepth > depth ? -24 : 24);
    pageDepth = depth;
  }
  function openModal(title, body, footer, page) {
    var m = $('modal'), sc = $('modalScrim'), open = !sc.hidden, from = open && (!page || !m.classList.contains('page')) && [m.offsetWidth, m.offsetHeight, m.firstChild ? m.firstChild.textContent : ''];
    m.style.height = '';
    if (from) Promise.resolve().then(function () {  /* once the caller has set its size */
      if (!m.animate || calm() || sc.hidden) return; var w = m.offsetWidth, ht = m.offsetHeight, o = { duration: 250, easing: 'cubic-bezier(.2,.7,.3,1)' };
      if (Math.abs(w - from[0]) > 1 || Math.abs(ht - from[1]) > 1) m.animate([{ width: from[0] + 'px', height: from[1] + 'px', maxHeight: 'none', overflow: 'hidden' }, { width: w + 'px', height: ht + 'px', maxHeight: 'none', overflow: 'hidden' }], o);
      else if (m.firstChild.textContent === from[2]) return;
      Array.prototype.forEach.call(m.children, function (c) { c.animate([{ opacity: 0 }, { opacity: 1 }], o); });
    });
    if (sc._off) sc._off();
    m.className = 'modal'; m.textContent = ''; m.style.width = ''; m.style.overflow = ''; m.ondragover = m.ondragleave = m.ondrop = m.onclick = m.leave = m.keep = m.unsaved = null;
    m.appendChild(h('div', { class: 'mh' }, h('h2', { text: title }), h('button', { class: 'sx', 'aria-label': 'Close', title: 'Close', text: '\u00d7', onclick: closeModal })));
    m.appendChild(body);
    if (footer) { var f = h('div', { class: 'mf' }); footer.forEach(function (b) { if (b) f.appendChild(b); }); m.appendChild(f); }
    $('modalScrim').hidden = false; setTimeout(keyFit, 0);
  }
  var tutAfter = false;
  /* A pop-up over an open log: the log keeps its window and stays behind, darkened, and a second window takes over the names every pop-up works with. Closing it gives them back. */
  var stacked = null;
  function modalOutside(sc) { sc.addEventListener('mousedown', function (e) { if (e.target === sc && sc.id === 'modalScrim' && !$('modal').classList.contains('nmmodal') && !($('modal').keep && $('modal').keep())) closeModal(); }); }
  function stackModal() {
    if (stacked || !summaryOpen || $('modalScrim').hidden) return;
    var sc = $('modalScrim'), m = $('modal'); sc.removeAttribute('id'); m.removeAttribute('id'); sc.inert = true; summaryOpen = false;
    var top = h('div', { class: 'scrim', id: 'modalScrim', hidden: true }, h('div', { class: 'modal', id: 'modal', role: 'dialog' })); modalOutside(top); sc.after(top);
    stacked = { sc: sc, m: m };
  }
  function unstackModal() {
    var top = $('modalScrim'), b = stacked; stacked = null; top.removeAttribute('id'); $('modal').removeAttribute('id'); top.hidden = true; setTimeout(function () { top.remove(); }, 300);
    b.sc.id = 'modalScrim'; b.m.id = 'modal'; b.sc.inert = false; summaryOpen = true; pageDepth = 0;
  }
  /* Closing New match or Scan paper logs with Cancel, the x or Esc: straight away while nothing has been entered, otherwise it asks first.
     body: its text boxes are compared with how they were at the start. more(): whether something else was added. */
  function guardModal(question, body, more) {
    var m = $('modal'), vals = function () { return Array.prototype.map.call(body.querySelectorAll('input:not([type]),input[type=text]'), function (i) { return i.value.trim(); }).join('\n'); }, was = vals();
    m.unsaved = function () { return vals() !== was || more(); };
    m.leave = function () {
      var old = m.querySelector('.leave'); if (old) { old.remove(); return; }  /* Esc again: keep editing */
      if (vals() === was && !more()) { closeModal(); return; }
      var back = document.activeElement, keep = h('button', { class: 'btn', text: 'Keep editing', onclick: function () { box.remove(); if (back && back.isConnected) back.focus(); } });
      var box = h('div', { class: 'leave', role: 'alertdialog', 'aria-label': question }, h('div', { class: 'leavec' }, h('h3', { text: question }), h('p', { text: 'What you have entered will be lost.' }), h('div', { class: 'leaveb' }, keep, h('button', { class: 'btn danger', text: 'Discard', onclick: closeModal }))));
      m.appendChild(box); keep.focus();
    };
    var x = m.querySelector('.mh button'); x.onclick = null; x.replaceWith(h('button', { class: 'sx', 'aria-label': 'Close', title: 'Close', text: '\u00d7', onclick: m.leave }));
  }
  /* Refreshing or closing the tab: the browser asks first while a new match or a scan is not saved yet. */
  window.addEventListener('beforeunload', function (e) { var m = $('modal'); if (!$('modalScrim').hidden && m && m.unsaved && m.unsaved()) { e.preventDefault(); e.returnValue = ''; } });
  function closeAll() { for (var i = 0; i < 3 && !$('modalScrim').hidden; i++) closeModal(); }
  /* Rows deleted shortly after each other share one Undo, which brings all of them back. */
  function toastDeleted(back) {
    var l = !$('toast').hidden && toast.dels ? toast.dels : []; l.push(back);
    toast(l.length > 1 ? l.length + ' rows deleted' : 'Row deleted', 'Undo', function () { l.slice().reverse().forEach(function (f) { f(); }); }); toast.dels = l;
  }
  function closeModal() {
    if (toast.box && toast.box === $('modal')) { toast.box = null; $('toast').hidden = true; }
    setTimeout(keyFit, 0);
    if (stacked) { unstackModal(); return; }
    $('modalScrim').hidden = true; summaryOpen = false; pageDepth = 0;
    if (tutAfter) { tutAfter = false; if (S.uid && !settings().tut && !match()) openTutorial(true); } }
  /* Read-only review of a past match, shown over whatever screen the AP was on. Close with the x (or Esc) to return there. */
  var summaryOpen = false;
  /* Past-match logs are fetched once and kept in memory; hovering a row starts the fetch, so the pop-up opens filled. */
  var evMem = {}, evLoading = {};
  function loadEvents(id, shared) {
    if (evLoading[id]) return evLoading[id];
    evLoading[id] = (async function () {
      try { var r = shared ? await sb.rpc('group_events', { mid: id }) : await sb.from('events').select('*').eq('match_id', id).order('created_at'); if (r.error) throw r.error; evMem[id] = r.data; return r.data; }
      catch (e) { delete evLoading[id]; throw e; }
    })();
    return evLoading[id];
  }
  /* iPhone and iPad: a log is a sheet that comes up from the bottom. Pulling it down is the system's own scrolling: the window around it scrolls between two stops, sheet up and sheet gone.
     A page may only move things itself 30 times a second in Low Power Mode, scrolling is not held back. */
  function sheet(m) {
    var sc = m.parentNode, dim = h('div', { class: 'dim' }), H = 0; m.classList.add('sheet'); sc.classList.add('sheeted'); sc.prepend(dim);
    function rest() { H = m.offsetHeight; sc.scrollTop = H; }
    rest();
    var timer = setTimeout(function () { if (sc.hidden || !m.classList.contains('sheet')) return; sc.classList.add('live'); rest(); }, 430);  /* once it is up */
    sc.onscroll = function () {
      if (sc.hidden || !sc.classList.contains('live')) return; var p = Math.max(0, Math.min(1, sc.scrollTop / H)); dim.style.opacity = p;
      if (p < .01) { sc.classList.add('gone'); if (sc.id === 'modalScrim') closeModal(); }
    };
    var seen = window.ResizeObserver && new ResizeObserver(function () { if (!sc.hidden && m.offsetHeight !== H) rest(); }); if (seen) seen.observe(m);
    sc._off = function () { clearTimeout(timer); if (seen) seen.disconnect(); sc.onscroll = null; dim.remove(); sc.classList.remove('sheeted', 'live', 'gone'); sc.scrollTop = 0; sc._off = null; };
  }
  function openSummary(x) {
    if (toast.act && !toast.box) $('toast').hidden = true;  /* an Undo from the home screen ends here */
    if (!$('settingsScrim').hidden) closeSettings(); if (stacked) { stacked.sc.remove(); stacked = null; }
    var body = h('div', { class: 'sum' }), painted = false, shown = '';
    setTimeout(function () { if (!painted && (summaryOpen || stacked)) body.appendChild(h('div', { class: 'blank', text: 'Loading\u2026' })); }, 400);
    openModal(x.home + ' ' + L.scoreText(x.score) + ' ' + x.away, body);
    var m = $('modal'); m.className = 'modal big sumodal' + (isRugby(x) ? ' nomin' : ''); summaryOpen = true; if (TOUCH) sheet(m);
    [0, 1].forEach(function (i) { var c = ctColor(teamCt(x, i)); m.style.setProperty(i ? '--away' : '--home', c); m.style.setProperty(i ? '--away-ink' : '--home-ink', inkFor(c)); });
    var xb = m.querySelector('.mh button'); xb.textContent = '\u00d7'; xb.className = 'btn quiet xbtn'; xb.setAttribute('aria-label', 'Close');
    xb.addEventListener('click', function () { summaryOpen = false; });
    var last = null, ready = false, editing = false, tools = h('span', { class: 'sumtools' });
    if (!x.shared && x.ended_at && !PHONE) { var ed = h('button', { class: 'iconbtn shrb', 'aria-label': 'Edit', title: 'Edit', 'aria-pressed': 'false', onclick: function () { if (!ready) { toast('Still loading, try again'); return; } editing = !editing; ed.setAttribute('aria-pressed', String(editing)); ed.title = editing ? 'Done editing' : 'Edit'; drawHead(); repaint(); } }, noteIcon()); tools.appendChild(ed); }
    if (!x.shared && x.ended_at && !grpSoon()) { var sb1 = h('button', { class: 'iconbtn shrb', 'aria-label': 'Share', title: 'Share', onclick: function () { openShare(x); } }, groupIcon()); tools.appendChild(sb1); }
    var exp = exportBtn(function () { return last && { x: x, events: last, score: L.scoreText(x.shared ? x.score : logScore(last, x)) }; }); tools.appendChild(exp);
    xb.before(tools);
    function repaint() { shown = ''; paint(last); if (syncHead) syncHead(); }
    /* While editing, the line at the top turns into boxes: teams, score, competition and date. Each one saves by itself. */
    var head = null, syncHead = null;
    function put(fn) {
      var m0 = S.matches.filter(function (y) { return y.id === x.id; })[0]; fn(x); if (m0 && m0 !== x) fn(m0);
      saveMatch(m0 || x); if (!match()) renderHome(); if (exp.warm) exp.warm();
    }
    function drawHead() {
      if (head) { head.remove(); head = syncHead = null; } m.classList.toggle('edhead', editing); if (!editing) return;
      function team(k, ti) {
        var i = inlineEdit(x[k], ti ? 'Away team name' : 'Home team name', function (v) {
          if (!v) { i.value = x[k]; return; }
          var old = x[k]; put(function (y) { y[k] = v; });
          last.forEach(function (r) { if (r.kind === 'team' && r.team === ti && r.who === old) { r.who = v; putRow(r); } }); evMem[x.id] = last; repaint();
        }); i.maxLength = 30; i.classList.add('hteam'); return i;
      }
      function goals(k, ti) {
        var i = inlineEdit(String(logScore(last, x)[k]), ti ? 'Away score' : 'Home score', function (v) {
          if (/^\d{1,3}$/.test(v)) {
            var now = logScore(last, x), base = scoreOf(last, x); now[k] = Number(v); var o = [now.h - base.h, now.a - base.a]; delete now.o; if (o[0] || o[1]) now.o = o;
            put(function (y) { y.score = now; });
          }
          repaint();
        }); i.inputMode = 'numeric'; i.maxLength = 3; i.classList.add('hgoal'); return i;
      }
      var hg = goals('h', 0), ag = goals('a', 1), c = { competition: x.competition, sport: sportOf(x), has_et: x.has_et, has_pens: x.has_pens };
      var comp = compFields(c, function () { if (c.competition && c.competition !== x.competition) put(function (y) { y.competition = c.competition; }); repaint(); }, null).querySelector('.cfield'), ci = comp.querySelector('input');
      ci.id = 'hdComp'; ci.addEventListener('blur', function () { if (!ci.value.trim()) ci.value = x.competition || ''; });
      var d0 = new Date(x.created_at), two = function (n) { return ('0' + n).slice(-2); }, iso = function (d) { return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()); };
      var day = h('input', { type: 'date', class: 'hday', 'aria-label': 'Date', value: iso(d0) });
      day.addEventListener('blur', function () {
        var p = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day.value), d = new Date(x.created_at);
        if (!p || Number(p[1]) < 2000) { day.value = iso(d); return; } if (day.value === iso(d)) return;
        d.setFullYear(Number(p[1]), Number(p[2]) - 1, Number(p[3])); put(function (y) { y.created_at = d.toISOString(); }); repaint();
      });
      head = h('div', { class: 'sumhe' }, team('home', 0), hg, h('span', { class: 'hdash', text: '\u2013' }), ag, team('away', 1), comp, day);
      head.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.stopPropagation(); e.target.blur(); } else if (e.key === 'Enter' && e.target === day) day.blur(); });
      m.querySelector('.mh h2').before(head);
      syncHead = function () { var n = logScore(last, x); [[hg, n.h], [ag, n.a]].forEach(function (g) { if (document.activeElement !== g[0]) g[0].value = String(g[1]); }); };
    }
    /* Every change saves by itself, like in the live log. The score follows when an edit adds or removes a goal. */
    function change(fn) {
      var was = JSON.stringify(logScore(last, x)); fn(); evMem[x.id] = last;
      var now = logScore(last, x), m0 = S.matches.filter(function (y) { return y.id === x.id; })[0] || x;
      x.score = m0.score = now; saveMatch(m0);  /* also tells your other devices that this log changed */
      if (JSON.stringify(now) !== was && !match()) renderHome();
      /* a moment later, so the box clicked or tabbed to next keeps the cursor */
      setTimeout(function () {
        if (!$('modal').contains(body)) return;
        var at = Array.prototype.indexOf.call(body.querySelectorAll('input'), document.activeElement); repaint();
        var next = at >= 0 && body.querySelectorAll('input')[at]; if (next) next.focus();
      }, 0);
    }
    function putRow(r) { queue('events', 'up', r.id, r); }
    function pastTc(r) {
      return tcCell(r, function (tc) {
        change(function () {
          var m0 = S.matches.filter(function (y) { return y.id === x.id; })[0] || x;
          retime(x, last, r, tc).forEach(putRow); m0.periods = x.periods;
        });
      });
    }
    function editRow(r) {
      var clip = h('input', { class: 'evs' + (r.evs ? ' has' : ''), value: r.evs || '', 'aria-label': 'EVS clip number', inputmode: 'numeric', autocomplete: 'off' });
      clip.addEventListener('change', function () { change(function () { r.evs = clip.value.trim(); putRow(r); }); });
      clip.addEventListener('keydown', function (e) { if (e.key === 'Enter') clip.blur(); });
      var who = h('div', { class: 'who' });
      if (r.team === 0 || r.team === 1) who.appendChild(h('span', { class: 'dot t' + r.team }));
      who.appendChild(inlineEdit(r.who, 'Name', function (v) { change(function () { var w = resolveWho(v, teams(x)); r.who = w.who; r.kind = w.kind; r.team = w.team; r.number = w.number; putRow(r); }); }));
      if (r.kind === 'team') who.appendChild(h('span', { class: 'teamtag', text: 'Team' }));
      return h('div', { class: 'lr' }, pastTc(r), h('div', { class: 'c-min', text: r.min_label }), who,
        h('div', { class: 'desc' }, inlineEdit(r.what, 'Description', function (v) { change(function () { r.what = v; delete r.tone; putRow(r); }); }, true)), clip,
        h('button', { class: 'del', 'aria-label': 'Delete row', title: 'Delete row', text: '\u00d7', onclick: function () {
          var i = last.indexOf(r); change(function () { last.splice(i, 1); queue('events', 'del', r.id); });
          toastDeleted(function () { change(function () { last.splice(Math.min(i, last.length), 0, r); putRow(r); }); });
        } }));
    }
    function paint(events) {
      var key = JSON.stringify(events.map(function (e) { return [e.id, e.who, e.what, e.evs, e.tc, e.min_label]; }));
      if (painted && key === shown) return;
      var keep = body.scrollTop; painted = true; shown = key;
      body.textContent = '';
      requestAnimationFrame(function () { body.scrollTop = keep; });
      last = events; if (exp.warm) exp.warm(); var sc = x.shared ? (x.score || { h: 0, a: 0 }) : logScore(events, x), rows = events.filter(function (r) { return r.kind !== 'marker'; });
      var pos = rows.filter(function (r) { return toneOfRow(r) === 'pos'; }).length, neg = rows.filter(function (r) { return toneOfRow(r) === 'neg'; }).length;
      m.querySelector('.mh h2').textContent = x.home + ' ' + L.scoreText(sc) + ' ' + x.away;
      var hh = m.querySelector('.mh h2'), meta = m.querySelector('.mh .summeta');
      if (!meta) { meta = h('span', { class: 'summeta' }); hh.after(meta); }
      meta.textContent = [x.competition, fmtDate(x.created_at), x.shared ? 'Logged by ' + (x.mine ? 'you' : x.by) : ''].filter(Boolean).join(' \u00b7 ');
      /* notes go below the log, so the column headings always sit right under the top panel */
      var nts = parseNotes(x.notes), nb = null;
      if (nts.length) {
        nb = h('div', { class: 'sumnotes' }, h('div', { class: 'label', text: 'Notes' }));
        nts.forEach(function (r) { nb.appendChild(h('div', { class: 'sumnr' }, h('span', { class: 'ntc', text: r.tc != null ? tcShort(r.tc) : '' }), h('span', { class: 'nmin', text: r.min || '' }), h('span', { text: r.t }))); });
      }
      if (!events.length) { body.appendChild(h('div', { class: 'blank', text: 'Nothing was logged in this match' })); if (nb) body.appendChild(nb); return; }
      body.appendChild(h('div', { class: 'lh' }, h('span', { text: 'Timecode' }), h('span', { text: 'Min' }), h('span', { text: 'Name' }), h('span', { text: 'Description' }), h('span', { text: 'Clip' }), h('span')));
      events.forEach(function (r) {
        if (r.kind === 'marker') {
          var isEnd = r.min_label === L.BREAK[r.period] && r.period !== 'p';
          body.appendChild(h('div', { class: 'lr marker' + (isEnd ? ' end' : '') }, editing ? pastTc(r) : h('div', { class: 'c-tc', text: tcShort(r.tc) }), h('div', { class: 'c-min', text: isEnd ? '' : r.min_label }), h('div', { class: 'mlabel', text: r.what }), h('span'), h('span')));
          return;
        }
        if (editing) { body.appendChild(editRow(r)); return; }
        var who = h('div', { class: 'who' });
        if (r.team === 0 || r.team === 1) who.appendChild(h('span', { class: 'dot t' + r.team }));
        who.appendChild(h('span', { class: 'nm', text: r.who }));
        if (r.kind === 'team') who.appendChild(h('span', { class: 'teamtag', text: 'Team' }));
        body.appendChild(h('div', { class: 'lr' },
          h('div', { class: 'c-tc' + (r.tc == null ? ' none' : ''), text: tcShort(r.tc) }), h('div', { class: 'c-min', text: r.min_label }), who,
          h('div', { class: 'desc' }, r.what ? h('span', { class: 'sumdesc', text: r.what }) : null),
          h('div', { class: 'roclip', text: r.evs || '' }), h('span')));
      });
      if (nb) body.appendChild(nb);
    }
    var c = readCache(), cached = evMem[x.id] || (c.events && c.events[x.id]) || [];
    if (x.id === S.matchId) cached = S.events;
    if (cached.length || evMem[x.id]) paint(cached.slice().sort(function (a, b) { return a.created_at.localeCompare(b.created_at); }));
    loadEvents(x.id, x.shared).then(function (rows) { if (body.isConnected && (summaryOpen || stacked)) { paint(rows); ready = true; } })
      .catch(function () { if (!painted && summaryOpen) { body.textContent = ''; body.appendChild(h('div', { class: 'blank', text: 'Could not load this match. Check your connection.' })); } });
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && summaryOpen && !$('modalScrim').hidden) { summaryOpen = false; closeModal(); }
  });


  /* ================= settings ================= */
  /* Settings comes in from the right: the whole screen on iPhone and iPad, a third of it on a laptop. Every page is a layer on top of the one before.
     On a touch screen a page is swiped away with the system's own scrolling, like the log sheet: a layer scrolls between two stops, page there and page gone. */
  var sStack = [];
  function setOpen() { return !$('settingsScrim').hidden; }
  function setHas(key) { return setOpen() && sStack.some(function (l) { return l.key === key; }); }
  function win() { return setOpen() && $('modalScrim').hidden && sStack.length ? sStack[sStack.length - 1].pg : $('modal'); }
  var S_ICONS = {
    user: '<circle cx="12" cy="8" r="3.600"/><path d="M5 19.500c.6-3.700 3.400-5.500 7-5.500s6.400 1.800 7 5.500"/>', card: '<rect x="3.500" y="6" width="17" height="12.500" rx="2"/><path d="M3.500 10.500h17M7 15h3"/>',
    groups: '<circle cx="9" cy="8" r="3.200"/><path d="M3 19c.5-3.300 2.900-5 6-5s5.500 1.700 6 5M15.500 5.200a3.200 3.200 0 0 1 0 5.700M17.500 14.300c2 .7 3.200 2.300 3.500 4.700"/>', theme: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>',
    keys: '<rect x="3" y="6.500" width="18" height="11" rx="2"/><path d="M7 10.500h.01M11 10.500h.01M15 10.500h.01M8.500 14h7"/>', fb: '<path d="M4 5.500h16v11H11l-4.500 3.500v-3.500H4z"/>', mail: '<rect x="3.500" y="5.500" width="17" height="13" rx="2"/><path d="m4.500 7 7.500 6 7.500-6"/>',
    doc: '<path d="M6.500 3.500h7l4 4v13h-11zM13.500 3.500v4h4M9.500 12.500h5M9.500 16h5"/>', lock: '<rect x="5.500" y="10.500" width="13" height="9" rx="2"/><path d="M8.500 10.500V8a3.500 3.500 0 0 1 7 0v2.500"/>', trash: '<path d="M4.500 6.500h15M9.500 6.500v-2h5v2M6.500 6.500l.8 13h9.400l.8-13M10.200 10v6M13.800 10v6"/>',
    out: '<path d="M10 4.500H5.500v15H10M14.500 8l4 4-4 4M18.500 12H9.500"/>', info: '<circle cx="12" cy="12" r="8.200"/><path d="M12 11v5M12 8h.01"/>', chart: '<path d="M4.500 19.500h15M7 16v-5M12 16V6M17 16v-8"/>', plus: '<path d="M12 5.500v13M5.500 12h13"/>', down: '<path d="M12 4.500v10.500M7.500 11l4.500 4.500 4.500-4.500M4.500 19.500h15"/>', help: '<circle cx="12" cy="12" r="8.200"/><path d="M9.700 9.700a2.400 2.400 0 0 1 4.600.9c0 1.600-2.300 1.900-2.300 3.300M12 16.500h.01"/>', football: '<circle cx="12" cy="12" r="8.650" stroke-width="1.500"/><clipPath id="ID"><circle cx="12" cy="12" r="9.400"/></clipPath><g clip-path="url(#ID)" fill="currentColor" stroke="none"><polygon points="14.47,10.47 16.98,13.27 15.10,16.52 11.42,15.74 11.03,12.00"/><polygon points="15.88,0.98 18.16,4.12 15.88,7.26 12.19,6.06 12.19,2.18"/><polygon points="24.10,12.30 21.82,15.44 18.13,14.24 18.13,10.36 21.82,9.16"/><polygon points="15.88,23.62 12.19,22.42 12.19,18.54 15.88,17.34 18.16,20.48"/><polygon points="2.57,19.29 2.57,15.42 6.26,14.22 8.54,17.35 6.26,20.49"/><polygon points="2.57,5.31 6.26,4.11 8.54,7.25 6.26,10.38 2.57,9.18"/></g>', rugby: '<ellipse cx="12" cy="12" rx="9.600" ry="5.800" transform="rotate(-45 12 12)"/><path d="M8.800 15.200l6.400-6.400M9.200 12.600l2.200 2.200M10.900 10.900l2.200 2.200M12.600 9.200l2.200 2.200"/>', ball: '<rect x="3.500" y="5.500" width="17" height="13" rx="1.500"/><path d="M12 5.500v13"/><circle cx="12" cy="12" r="2.600"/>',
    gift: '<rect x="4" y="8.500" width="16" height="4" rx="1"/><path d="M5.500 12.500v7h13v-7M12 8.500v11M12 8.500C10 8.500 7.500 7.900 7.500 6S10.800 4 12 8.500C13.200 4 16.500 4 16.500 6s-2.500 2.500-4.500 2.500"/>',
    receipt: '<path d="M6 3.500h12v17l-2.400-1.600-2.400 1.600-2.400-1.600-2.400 1.600L6 20.500zM9.500 8.500h5M9.500 12.500h5"/>', x: '<path d="M7 7l10 10M17 7 7 17"/>', go: '<path d="m9 5 7 7-7 7"/>', back: '<path d="M20 12H4.500M11 5.500 4.500 12l6.500 6.500"/>' };
  var clipN = 0;  /* the football's clip needs a name of its own each time */
  function sIcon(n, cls) { var e = h('span', { class: cls || 'si', 'aria-hidden': 'true' }); e.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + (cls ? 2 : 1.7) + '" stroke-linecap="round" stroke-linejoin="round">' + S_ICONS[n].replace(/ID\b/g, 'fb' + (++clipN)) + '</svg>'; return e; }
  function sRow(icon, text, value, go, cls, bare) {  /* go: a function, or the address of a page outside the app */
    var link = typeof go === 'string', at = { class: 'srow' + (cls ? ' ' + cls : '') + (go ? ' go' : '') };
    if (link) { at.href = go; if (!/^mailto/.test(go)) { at.target = '_blank'; at.rel = 'noopener'; } } else if (go) { at.type = 'button'; at.onclick = function (e) { go(e); }; }
    return h(link ? 'a' : go ? 'button' : 'div', at, sIcon(icon), h('span', { class: 'st', text: text }), h('span', { class: 'sv', text: value || '' }), go && !bare ? sIcon('go', 'sc') : null);
  }
  /* A row that shows it is working; act() returns an error text or nothing. */
  function sBusy(icon, text, busy, act) {
    var r = sRow(icon, text, '', async function () {
      var v = r.querySelector('.sv'), reset = function () { r.disabled = false; v.textContent = ''; }; r.disabled = true; v.textContent = busy; var bad = await act();
      if (bad || bad === null) { reset(); if (bad) toast(bad); } else if (away && !away.btn) { away.btn = r; away.reset = reset; setTimeout(reset, 3000); }
    }); return r;
  }
  function sSect(label) { var b = h('div', { class: 'scard' }); for (var i = 1; i < arguments.length; i++) if (arguments[i]) b.appendChild(arguments[i]); return h('section', { class: 'ssec' }, label ? h('div', { class: 'label', text: label }) : null, b); }
  function sFill(l) {
    var pg = l.pg, sb = pg.querySelector('.sb'), top = sb ? sb.scrollTop : 0, root = sStack[0] === l || !sStack.length; l.sig = l.o.sig ? l.o.sig() : ''; pg.textContent = '';
    pg.className = 'sp' + (l.o.cls ? ' ' + l.o.cls : ''); pg.setAttribute('aria-label', l.title);
    pg.appendChild(h('div', { class: 'shd' }, root && !TOUCH ? null : h('button', { class: 'sar', 'aria-label': 'Back', title: 'Back', onclick: function () { sLeave(function () { if (sStack[0] === l) closeSettings(); else sPop(); }); } }, sIcon('back', 'sbk')), h('h2', { text: l.title }),
      TOUCH ? null : h('button', { class: 'sx', 'aria-label': 'Close settings', title: 'Close', text: '\u00d7', onclick: function () { sLeave(closeSettings); } })));
    var col = h('div', { class: 'scl' }); l.make().forEach(function (x) { if (x) col.appendChild(x); });
    sb = h('div', { class: 'sb' }, col); pg.appendChild(sb); sb.scrollTop = top;
  }
  /* The movement of iPhone's own pages, measured from a recording: a spring that is nearly there after a quarter of a second and at rest after half a second. */
  var PUSH = 'linear(0, 0.074, 0.223, 0.385, 0.53, 0.65, 0.745, 0.817, 0.87, 0.908, 0.936, 0.956, 0.969, 0.979, 0.986, 0.99, 0.994, 0.996, 0.997, 0.998, 0.999, 0.999, 1, 1, 1, 1)';
  if (!(window.CSS && CSS.supports && CSS.supports('transition-timing-function', PUSH))) PUSH = GLIDE;
  document.documentElement.style.setProperty('--push', PUSH);
  function sMove(el, from, to) { if (el.animate && !calm()) el.animate([from, to], { duration: 500, easing: PUSH }); }
  function sX(p) { return p ? 'translateX(' + p + '%)' : 'none'; }
  function sCover(l, p) { var u = sStack[sStack.indexOf(l) - 1]; l.dim.style.opacity = p; if (u) u.el.style.transform = sX(-25 * p); }  /* p: how far a page covers the one before */
  function sRest(l) { l.W = l.el.clientWidth; if (TOUCH) l.el.scrollLeft = l.W; }
  function sLive(l) {
    if (!TOUCH || !setOpen() || sStack.indexOf(l) < 0) return; l.el.classList.add('live'); sRest(l);
    l.el.onscroll = function () {
      if (!l.W || l.el.clientWidth !== l.W || sStack[sStack.length - 1] !== l || !setOpen()) return;
      var p = Math.max(0, Math.min(1, l.el.scrollLeft / l.W)); sCover(l, p); if (p > .01) return;
      if (l === sStack[0]) { $('settingsScrim').classList.add('gone'); closeSettings(); } else { var a = document.activeElement; if (a && l.el.contains(a)) a.blur(); sRemove(l); }
    };
  }
  function sRemove(l) { sCover(l, 0); l.el.onscroll = null; l.el.remove(); l.dim.remove(); sStack.splice(sStack.indexOf(l), 1); endUndo(); var t = sStack[sStack.length - 1]; if (t) { t.el.inert = false; sRedraw(); } }
  /* o.sig: what the page shows, as a text; the page is drawn again when that changes. */
  function sPage(key, title, make, o) {
    var at = -1; sStack.forEach(function (x, i) { if (x.key === key) at = i; });
    if (at >= 0) { var was = sStack[at]; was.title = title; was.make = make; was.o = o || {}; sFill(was); if (at < sStack.length - 1) sPop(at); return; }
    var u = sStack[sStack.length - 1], l = { key: key, title: title, make: make, o: o || {}, el: h('div', { class: 'lay' }), pg: h('section'), dim: u ? h('div', { class: 'sdim' }) : $('settingsDim') };
    sFill(l); l.el.appendChild(l.pg); if (u) $('settings').appendChild(l.dim); $('settings').appendChild(l.el); sStack.push(l); sCover(l, 1); sRest(l);
    if (u) { u.el.inert = true; sMove(l.pg, { transform: sX(100) }, { transform: 'none' }); sMove(l.dim, { opacity: 0 }, { opacity: 1 }); sMove(u.el, { transform: 'none' }, { transform: sX(-25) }); }
    setTimeout(function () { sLive(l); }, 500);
  }
  /* A message, and its Undo, belongs to the Settings page it was shown on: leaving that page ends it. */
  function endUndo(closed) { if (toast.page && (closed || sStack.indexOf(toast.page) < 0)) { toast.page = null; $('toast').hidden = true; } }
  /* A page can ask something before it is left (o.leave returns true and calls go later). */
  function sLeave(go) { var l = sStack[sStack.length - 1]; if (!l || !l.o.leave || !l.o.leave(go)) go(); }
  function sPop(at) {  /* back to page number at, or one page */
    if (sStack.length < 2) return; if (at == null) at = sStack.length - 2;
    var l = sStack.pop(), u; while (sStack.length > at + 1) { var m = sStack.pop(); m.el.onscroll = null; m.el.remove(); m.dim.remove(); } u = sStack[at]; endUndo();
    var a = document.activeElement; if (a && l.el.contains(a)) a.blur();
    l.el.onscroll = null; l.el.classList.remove('live'); if (TOUCH) l.el.scrollLeft = l.W; l.el.inert = true; l.el.style.pointerEvents = 'none'; l.pg.style.transform = sX(100); l.dim.style.opacity = 0; u.el.style.transform = 'none'; u.el.inert = false;
    sMove(l.pg, { transform: 'none' }, { transform: sX(100) }); sMove(l.dim, { opacity: 1 }, { opacity: 0 }); sMove(u.el, { transform: sX(-25) }, { transform: 'none' });
    setTimeout(function () { l.el.remove(); l.dim.remove(); }, calm() ? 0 : 500); sRedraw();
  }
  window.addEventListener('resize', function () { if (setOpen()) sStack.forEach(sRest); });  /* turned */
  function sDrop(key) { sStack.forEach(function (l, i) { if (l.key === key && i && i < sStack.length - 1) { l.el.onscroll = null; l.el.remove(); l.dim.remove(); sStack.splice(i, 1); } }); }
  function sRedraw() { if (setOpen()) sStack.slice().forEach(function (l) { if (l.o.sig && l.o.sig() !== l.sig) sFill(l); }); }

  function showSettings() { var sc = $('settingsScrim'); sStack = []; $('settings').textContent = ''; sc.classList.remove('gone'); sc.hidden = false; }
  function openSettings() {
    showSettings();
    sPage('root', 'Settings', settingsRoot, { sig: function () { var a = readUsageCache() || {}; return JSON.stringify([planLine(), a.admin, a.remaining_usd, groups.length, themeChoice(), effTheme(), settings().useHk, settings().sport, own('def', settings().sport).comp, S.profile && S.profile.display_name]); } });
    fetchUsage(); loadDoc('terms'); loadDoc('privacy');
  }
  function closeSettings() {
    if (!setOpen()) return; var a = document.activeElement; if (a && $('settings').contains(a)) a.blur();
    endUndo(true); $('settingsScrim').hidden = true; renderAll(); setTimeout(function () { if (!setOpen()) { sStack = []; $('settings').textContent = ''; } }, 550);
  }
  function usd(n) { return '$' + Number(n).toFixed(2); }
  function planLine() {
    var a = readUsageCache(); if (!a) return ''; if (a.admin) return a.remaining_usd == null ? '' : usd(a.remaining_usd) + ' left';
    return a.credits ? planOf(a.credits.plan).name : '';
  }
  function settingsRoot() {
    var a = readUsageCache();
    return [
      sSect('Account', sRow('user', 'Account', (S.profile && S.profile.display_name) || '', openAccount),
        !a ? null : a.admin ? sRow('chart', 'Admin', planLine(), openAdmin) : a.credits ? sRow('card', 'Plan', planLine(), openPlan) : sRow('chart', 'Usage', planLine(), openUsage),
        sRow('gift', 'Earn free sessions', '', openRefer),
        sRow('groups', 'Groups', sportGroups().length ? String(sportGroups().length) : '', openGroups)),
      sSect('App', !rugbyOn() ? null : sRow(settings().sport, 'Sport', settings().sport === 'rugby' ? 'Rugby union' : 'Football', function () { openSport(); }), sRow('theme', 'Appearance', { light: 'Light', dark: 'Dark', auto: 'Auto' }[themeChoice()], openLook), PHONE ? null : sRow('keys', 'Hotkeys', settings().useHk ? 'On' : 'Off', openKeys),
        PHONE ? null : sRow('ball', 'Match defaults', own('def', settings().sport).comp || '', openDefaults)),
      sSect('Help', sRow('help', 'How to use Timecode', '', function () { openTutorial(false, true); }), sRow('fb', 'Feedback', '', openFeedback), sRow('mail', 'Contact support', '', 'mailto:support@timecodelog.com')),
      sSect('About', sRow('doc', 'Terms of Service', '', function () { openDoc('terms'); }), sRow('lock', 'Privacy Policy', '', function () { openDoc('privacy'); })),
      sSect('', sAsk('out', 'Sign out', '', 'Sign out?', 'Sign out', async function (b) { await leave(b); return !!S.uid; })),
      h('p', { class: 'scopy', text: '\u00a9 2026 Timecode \u2022 ' + (APP_VERSION / 10).toFixed(1) })];
  }
  /* The terms and the privacy policy, taken from their own web pages so there is only one text of each. */
  var docs = {};
  function docFile(id) { return id + (credits() ? '-plans' : ''); }  /* an account with plans switched on reads the version that covers them */
  async function loadDoc(id) {
    if (docs[id]) return; docs[id] = { wait: true };
    try {
      var r = await fetch(id + '.html'); if (!r.ok) throw 0; var m = new DOMParser().parseFromString(await r.text(), 'text/html').querySelector('main');
      m.querySelectorAll('.b,h1,footer,script').forEach(function (e) { e.remove(); }); docs[id] = { main: m };
    } catch (e) { docs[id] = null; }
    sRedraw();
  }
  function openDoc(what) {
    var id = docFile(what); loadDoc(id);
    sPage('doc:' + id, what === 'terms' ? 'Terms of Service' : 'Privacy Policy', function () {
      var d = docs[id]; if (!d) return [h('div', { class: 'mb' }, h('p', { text: 'Could not load this page. Check your connection.' }))]; if (d.wait) return [];
      var box = h('div', { class: 'sdoc' }, document.importNode(d.main, true));
      box.querySelectorAll('a').forEach(function (a) { var to = /^(terms|privacy)(?:-plans)?\.html$/.exec(a.getAttribute('href')); if (to) a.addEventListener('click', function (e) { e.preventDefault(); openDoc(to[1]); }); else if (/^http/.test(a.getAttribute('href'))) { a.target = '_blank'; a.rel = 'noopener'; } });
      return [box];
    }, { sig: function () { var d = docs[id]; return !d ? 'no' : d.wait ? 'wait' : 'yes'; } });
  }
  /* quick: opened with the ball on the main page. Only this page slides in, without Settings under it, and a choice or going back closes it. */
  function openSport(quick) {
    if (quick) showSettings();
    sPage('sport', 'Sport', function () {
      return [sSect.apply(null, [''].concat([['football', 'Football'], ['rugby', 'Rugby union']].map(function (o) {
        var on = settings().sport === o[0]; return h('button', { class: 'srow go plain', type: 'button', 'aria-pressed': String(on), onclick: function () { setSettings({ sport: o[0] }); if (!match()) renderHome(); sRedraw(); if (quick) setTimeout(closeSettings, 160); } }, h('span', { class: 'st', text: o[1] }), h('span', { class: 'sv' }), on ? planTick() : null);
      })))];
    }, { sig: function () { return settings().sport; } });
  }
  function openLook() {
    sPage('look', 'Appearance', function () {
      return [sSect.apply(null, [''].concat([['light', 'Light'], ['dark', 'Dark'], ['auto', 'Auto']].map(function (o) {
        var on = themeChoice() === o[0]; return h('button', { class: 'srow go plain', type: 'button', 'aria-pressed': String(on), onclick: function () { setSettings({ theme: o[0] }); chooseTheme(o[0]); sRedraw(); } }, h('span', { class: 'st', text: o[1] }), h('span', { class: 'sv' }), on ? planTick() : null);
      })))];
    }, { sig: function () { return themeChoice() + effTheme(); } });
  }
  function openKeys() {
    var m = match(), locked = !!(m && !m.ended_at && m.periods && L.currentPeriodKey(m.periods)), sp = sportOf(m), adding = false;
    function save(list) { setOwn('hkl', list, sp); renderAll(); }
    sPage('keys', 'Hotkeys', function () {
      var list = hotList(sp).map(function (x) { return { n: x.n, r: x.r }; });
      function row(i, x) {
        var inp = h('input', { value: x ? cap1(x.n) : '', maxlength: '12', 'aria-label': 'Hotkey ' + (i + 2), autocomplete: 'off', spellcheck: 'false', disabled: locked });
        inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') inp.blur(); e.stopPropagation(); });
        if (x) inp.addEventListener('change', function () { var v = inp.value.trim(); if (!v) { inp.value = cap1(x.n); return; } x.n = v; save(list); });
        else inp.addEventListener('blur', function () {  /* the new, still unnamed one */
          if (!adding) return; adding = false; var v = inp.value.trim(); if (v) save(list.concat({ n: v, r: null }));
          setTimeout(sRedraw, 0);
        });
        var full = h('span', { class: 'hkmax', role: 'status' });
        function most() { var o = document.activeElement === inp && inp.value.length >= 12; full.textContent = o ? 'Max 12 characters' : ''; inp.classList.toggle('full', o); }
        ['input', 'focus', 'blur'].forEach(function (k) { inp.addEventListener(k, most); });
        return h('div', { class: 'hkrow' }, h('kbd', { text: String(i + 2) }), h('div', { class: 'hkf' }, inp, full,
          h('button', { class: 'hkx', type: 'button', 'aria-label': 'Remove hotkey ' + (i + 2), disabled: locked, onmousedown: function (e) { e.preventDefault(); }, onclick: function () {
            if (x) { list.splice(i, 1); save(list); } else adding = false;
            sRedraw();
          } }, sIcon('x', 'xi'))));
      }
      var rows = list.map(function (x, i) { return row(i, x); });
      if (adding) rows.push(row(list.length, null));
      var more = !locked && !adding && list.length < HK_MAX ? h('button', { class: 'btn hkadd', type: 'button', text: '+ Add hotkey', onclick: function () {
        adding = true; sRedraw(); var all = document.querySelectorAll('.hkgrid input'); if (all.length) all[all.length - 1].focus();
      } }) : null;
      var std = eventDefaults(sp).map(function (d) { return d[1]; }).join('|') === list.map(function (x) { return String(x.n).trim().toLowerCase(); }).join('|');
      var back = h('button', { class: 'btn quiet hkback', type: 'button', text: 'Reset to defaults', disabled: locked || (std && !adding), onclick: function () {
        var was = list.map(function (x) { return { n: x.n, r: x.r }; }); adding = false;
        save(eventDefaults(sp).map(function (d) { return { n: d[1], r: d[0] }; })); sRedraw();
        if (!std) toast('Hotkeys reset', 'Undo', function () { var m2 = match(); if (m2 && !m2.ended_at && kickedOff(m2)) return; save(was); sRedraw(); });
      } });
      return [sSect.apply(null, [''].concat([[true, 'On'], [false, 'Off']].map(function (o) {
        var on = !!settings().useHk === o[0]; return h('button', { class: 'srow go plain', type: 'button', 'aria-pressed': String(on), onclick: function () { setSettings({ useHk: o[0] }); renderAll(); sRedraw(); } }, h('span', { class: 'st', text: o[1] }), h('span', { class: 'sv' }), on ? planTick() : null);
      }))), h('section', { class: 'ssec' + (locked ? ' locked' : settings().useHk ? '' : ' faded') }, h('div', { class: 'label', text: locked ? 'Locked during a match' : 'Edit' }), h.apply(null, ['div', { class: 'hkgrid' }].concat(rows)), more, back)];
    }, { sig: function () { return [!!settings().useHk, adding, own('hkl', sp) ? hotList(sp).map(function (x) { return x.n; }).join('|') : '', hotList(sp).length].join(','); } });
  }
  /* What New match starts with. It can still be changed there for each match. */
  function openDefaults() {
    var sp = settings().sport, df = Object.assign({}, own('def', sp)), save = function () { setOwn('def', Object.assign({}, df), sp); };
    var f = { sport: sp, competition: df.comp || '', has_et: !!df.et, has_pens: !!df.pens }, comp = compFields(f, function () { df.comp = f.competition; df.et = f.competition ? f.has_et : false; df.pens = f.competition ? f.has_pens : false; save(); if (!f.competition) comp.querySelectorAll('.switch').forEach(function (b) { b.checked = false; }); }, null);
    comp.removeAttribute('style'); comp.className = 'nmcomp sdef';
    var c = credits(), gs = sportGroups(sp), may = gs.length && (!c || c.share);
    sPage('defaults', 'Match defaults', function () {
      var ids = (df.share || '').split(',').filter(groupById), none = df.share === 'none', nt = h('input', { type: 'checkbox', class: 'switch', checked: !!df.notes, onchange: function (e) { df.notes = e.target.checked; save(); } });
      function opt(text, on, pick) { return h('button', { class: 'srow go plain', type: 'button', 'aria-pressed': String(on), onclick: function () { pick(); save(); sRedraw(); } }, h('span', { class: 'st', text: text }), h('span', { class: 'sv' }), on ? planTick() : null); }
      return [h('section', { class: 'ssec' }, h('div', { class: 'label', text: sp === 'rugby' ? 'Rugby competition' : 'Competition' }), comp),
        may ? sSect.apply(null, ['Share logs', opt('Same as last match', !none && !ids.length, function () { df.share = ''; }), opt('Don\u2019t share', none, function () { df.share = 'none'; df.notes = false; })].concat(gs.map(function (g) {
          var on = ids.indexOf(g.id) >= 0; return opt(g.name, on, function () { df.share = (on ? ids.filter(function (x) { return x !== g.id; }) : ids.concat(g.id)).join(','); });
        }))) : null,
        may && !none ? h('label', { class: 'gadm' }, nt, 'Include notes in shared logs') : null];
    }, { sig: function () { return JSON.stringify([df.share, groups.map(function (g) { return [g.id, g.name]; })]); } });
  }
  function openFeedback() {
    var fb = h('textarea', { maxlength: '500', placeholder: 'Bugs, improvements, general feedback\u2026', 'aria-label': 'Feedback' });
    var send = h('button', { class: 'btn primary', text: 'Send', disabled: true }), cnt = h('span', { class: 'fbcount', text: '0 / 500' });
    /* saved while typing, so a swipe back or a closed tab keeps it as well */
    var dk = 'ml:fbdraft:' + S.uid; function draft(v) { try { if (v && v.trim()) localStorage.setItem(dk, v); else localStorage.removeItem(dk); } catch (e) {} }
    try { fb.value = localStorage.getItem(dk) || ''; } catch (e) {} var had = fb.value;
    function count() { send.disabled = !fb.value.trim(); cnt.textContent = fb.value.length + ' / 500'; } count();
    fb.addEventListener('input', function () { count(); draft(fb.value); });
    function leaveFb(go) {
      if (fb.disabled || !fb.value.trim() || fb.value === had) return false;
      openModal('Keep your feedback?', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'It hasn\u2019t been sent yet.' })),
        [h('button', { class: 'btn quiet', style: 'margin:0 auto 0 ' + (PHONE ? '-15px' : '-11px'), text: 'Cancel', onclick: closeModal }), h('button', { class: 'btn danger', text: 'Discard', onclick: function () { draft(''); closeModal(); go(); } }), h('button', { class: 'btn primary', text: 'Keep draft', onclick: function () { closeModal(); go(); } })]);
      $('modal').style.width = 'min(420px,calc(100% - 32px))'; return true;
    }
    fb.addEventListener('keydown', function (e) { if (e.key !== 'Escape') e.stopPropagation(); });
    send.addEventListener('click', async function () {
      var text = fb.value.trim().slice(0, 500); if (!text) return;
      send.disabled = true; fb.disabled = true; send.textContent = 'Sending\u2026';
      var ok = false, why = 'Could not send. Check your connection and try again.';
      try {
        var r = await sb.functions.invoke('send-feedback', { body: { message: text } });
        if (r.error) { try { var j = await r.error.context.json(); if (j && j.error === 'too_many') why = 'That is enough for now. Try again in an hour.'; } catch (e) { /* keep the default */ } }
        else ok = true;
      } catch (e) { /* keep the default */ }
      fb.disabled = false; send.textContent = 'Send';
      if (ok) { fb.value = had = ''; draft(''); cnt.textContent = '0 / 500'; toast('Feedback sent, thank you'); } else { send.disabled = false; toast(why); }
    });
    sPage('feedback', 'Feedback', function () { return [h('div', { class: 'sfb' }, fb, cnt), h('div', { class: 'sfoot' }, send)]; }, { leave: leaveFb }); ready(fb);
  }
  /* admin only: the API balance, and per-user lineup sessions and cost. The server decides who is an admin, so nothing leaks to other accounts. */
  function openAdmin() {
    sPage('admin', 'Admin', function () {
      var a = readUsageCache(); if (!a || !a.admin) return [];
      var full = a.topup_usd || a.balance_usd, pct = full > 0 ? Math.max(0, Math.min(100, Math.round(a.remaining_usd / full * 100))) : 0;
      var bal = h('input', { type: 'number', step: '0.01', min: '0', placeholder: 'Balance in $', 'aria-label': 'Balance in dollars' });
      bal.addEventListener('keydown', function (e) { if (e.key !== 'Escape') e.stopPropagation(); });
      var setBtn = h('button', { class: 'btn', text: 'Set balance', onclick: async function () {
        var v = parseFloat(bal.value); if (!isFinite(v) || v < 0) return; setBtn.disabled = true;
        try { var r = await sb.functions.invoke('admin-stats', { body: { action: 'set_balance', balance_usd: v } }); if (!r.error && r.data && r.data.ok) { try { localStorage.setItem(usageKey(), JSON.stringify(withSessions(r.data))); } catch (e) {} bal.value = ''; sRedraw(); toast('Balance saved'); } } catch (e) { /* offline */ }
        setBtn.disabled = false;
      } });
      return [h('div', { class: 'sbig' }, h('div', null, h('b', { text: a.imports_left == null ? '\u2013' : String(a.imports_left) }), h('span', { text: 'lineup uploads left \u00b7 ' + usd(a.avg_cost_usd) + ' each' })), h('div', { class: 'ubar' }, h('i', { style: 'width:' + pct + '%' }))),
        sessLeft(a) == null ? null : sSect('Left this month', sRow('chart', 'Sessions', sessLeft(a) + ' of ' + a.limit), scansLeft(a) == null ? null : sRow('doc', 'Scans', scansLeft(a) + ' of ' + a.scans_limit)),
        sSect('Balance', sRow('card', 'Left', usd(a.remaining_usd) + ' of ' + usd(full).replace(/\.00$/, ''))),
        h('div', { class: 'srowin' }, bal, setBtn),
        sSect('Users', sRow('groups', 'User details', '', function () { openUsers(readUsageCache() || a); }))];
    }, { sig: function () { return JSON.stringify(readUsageCache()); } });
  }
  /* The same click-or-drag box as the New match pop-up. Dropping screenshots here re-reads the lineups for this match. */
  function bbcLink() {
    return h('div', { class: 'dzlink' }, 'Lineups: ', h('a', { href: 'https://www.bbc.co.uk/sport/football/scores-fixtures', target: '_blank', rel: 'noopener noreferrer', text: 'BBC Sport today\u2019s fixtures' }));
  }
  /* admin only: per-user lineup sessions and cost, opened from Settings */
  function openUsers(a) {
    var t = h('div', { class: 'utab' }, h('div', { class: 'ur uh' }, h('span', { text: 'User' }), h('span', { text: '7 days' }), h('span', { text: 'Total' }), h('span', { text: 'Cost' })));
    (a.users || []).forEach(function (u) { t.appendChild(h('div', { class: 'ur' }, h('span', { class: 'ue', text: u.email, title: u.email }), h('span', { text: String(u.week) }), h('span', { text: String(u.reads) }), h('span', { text: usd(u.cost) }))); });
    if (!(a.users || []).length) t.appendChild(h('div', { class: 'ur' }, h('span', { text: 'No lineup sessions yet' })));
    openPage('User details', h('div', { class: 'mb usersb' }, t), null, null, 'usersm');
  }
  /* ================= lineup import ================= */
  var MAX_SHOTS = 4;
  function shrink(shot) {
    return new Promise(function (res, rej) {
      var img = new Image();
      img.onload = function () {
        var s = Math.min(1, 1800 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        res(c.toDataURL('image/jpeg', 0.88).split(',')[1]);
      };
      img.onerror = rej; img.src = shot.url;
    });
  }
  /* Sends screenshots to the reader; resolves to {teams:[...]} or throws an Error whose message is a short code. */
  async function fetchLineups(shots, session, sport) {
    var images = await Promise.all(shots.map(shrink));
    var r = await sb.functions.invoke('read-lineup', { body: { images: images, type: 'image/jpeg', session: session || '', sport: sport || 'football' } });
    var out = r.data;
    if (r.error) { try { out = await r.error.context.json(); } catch (e) { out = { error: 'failed' }; } }
    if (out && out.error) throw new Error(out.error);
    return out;
  }
  /* Days until the monthly allowance resets (1st of next month, UTC). */
  function daysToReset(iso) {
    var end = iso ? Date.parse(iso) : Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1);
    return Math.max(1, Math.ceil((end - Date.now()) / 86400000));
  }
  function resetIn(iso) { var n = daysToReset(iso); return 'in ' + n + ' day' + (n === 1 ? '' : 's'); }
  function readErrorText(e) {
    var c = e && e.message;
    return c === 'no_key' || c === 'bad_key' ? 'This is not available right now. Try again later.' : c === 'rate_limited' ? 'Busy, try again in a moment' : c === 'no_sessions' ? 'No sessions left' : c === 'monthly_limit' ? 'Too many lineup uploads this month. Limit resets ' + resetIn() + '.' : 'Could not read that screenshot';
  }
  /* Puts read lineups on a match. Only teams that actually came back with players are replaced; the other side is left alone.
     A single team goes to the side whose name matches, otherwise to its own position (first = home). */
  /* side: where a screenshot was dropped during the match. Then the other side is only filled if it is still empty. */
  function applyLineups(m, lu, nameMode, side) {
    m.lineups = Array.isArray(m.lineups) ? m.lineups : [{ players: [] }, { players: [] }];
    var old = m.lineups;
    var full = lu.filter(function (t) { return t.players.length; });
    function slotByName(name) {
      var n = L.norm(name || ''), hm = L.norm(m.home), aw = L.norm(m.away);
      if (!n) return -1;
      if (hm && (n.indexOf(hm) >= 0 || hm.indexOf(n) >= 0)) return 0;
      if (aw && (n.indexOf(aw) >= 0 || aw.indexOf(n) >= 0)) return 1;
      return -1;
    }
    lu.forEach(function (t, i) {
      if (!t.players.length) return;
      var named = slotByName(t.name), slot = full.length === 1 ? (named >= 0 ? named : side != null ? side : i) : i;
      if (side != null && slot !== side && ((old[slot] || {}).players || []).length) {
        if (full.length === 1) toast('That screenshot shows ' + (slot ? m.away : m.home) + '. Drop it on their side to replace them.');
        return;
      }
      var cur = old[slot] || { players: [] };
      m.lineups[slot] = { ct: cur.ct, formation: t.formation, players: t.players };
      var rename = nameMode === 'always' || (nameMode && (slot ? nameMode.blankAway : nameMode.blankHome));
      if (rename && t.name) { if (slot) m.away = t.name; else m.home = t.name; }
    });
    saveMatch(m);
  }
  /* Reads in the background; the lineup panels show a loading state until it lands. src: {shots} or {parsed} or {promiseOf: fn returning parsed}. */
  async function loadLineups(m, getParsed, nameMode, cleanup, side) {
    ui.loading[m.id] = true; if (side != null) ui.redo[m.id] = side;  /* that side shows the loading screen, even over an old lineup */
    if (S.matchId === m.id) renderSides();
    try {
      var lu = lineupsFromParsed(await getParsed(), sportOf(m));
      if (!lu) toast('No players found'); else applyLineups(m, lu, nameMode, side);
    } catch (e) { toast(readErrorText(e)); }
    delete ui.loading[m.id]; delete ui.redo[m.id]; if (cleanup) cleanup();
    if (S.matchId === m.id) renderAll();
  }
  /* Parsed reader output to the stored shape: [{name, formation, players:[{number,name,starter,position}]}] x2, or null if no players. */
  function lineupsFromParsed(parsed, sport) {
    if (!parsed || !parsed.teams || !parsed.teams.some(function (x) { return x.players && x.players.length; })) return null;
    return [0, 1].map(function (i) {
      var x = parsed.teams[i] || { players: [] };
      return { name: String(x.name || ''), formation: String(x.formation || ''), players: (x.players || []).filter(function (p) { return p && String(p.name || '').trim(); }).map(function (p) {
        var pos = String(p.position || '').toUpperCase(), st = p.starter !== false;
        return { number: Number(p.number) || 0, name: String(p.name).trim(), starter: st, position: !st ? '' : sport === 'rugby' ? L.posForNumber(Number(p.number)) : L.POSITIONS.indexOf(pos) >= 0 ? pos : '' };
      }) };
    });
  }
  /* ================= global wiring ================= */
  function overlayOpen() { return !$('settingsScrim').hidden || !$('modalScrim').hidden || !$('tutScrim').hidden || notesOpen(); }
  function bindGlobal() {
    if (!TOUCH) document.querySelectorAll('#auth .brand .mono').forEach(playTc);
    if (PHONE) document.querySelectorAll('#auth .brand').forEach(function (b) { b.setAttribute('role', 'button'); b.setAttribute('aria-label', 'Open full-screen timecode'); b.tabIndex = 0; b.addEventListener('click', openBigTc); });
    /* test site only: which version this is, readable without signing in */
    if (document.documentElement.classList.contains('testsite')) document.body.dataset.test = 'Test: version ' + (APP_VERSION / 10).toFixed(1);
    $('tcSync').appendChild(syncHint()); $('tcSync').addEventListener('click', openSync);
    $('authForm').addEventListener('submit', submitAuth);
    $('aForgot').addEventListener('click', function () { authMove(1, function () { authMode = 'forgot'; $('authErr').textContent = ''; renderAuth(); }); ready($('aEmail')); });
    /* press and hold the eye to see the password; letting go hides it again */
    (function () {
      var eye = $('pwEye'), p = $('aPass');
      function set(show) { p.type = show ? 'text' : 'password'; eye.setAttribute('aria-pressed', String(show)); }
      eye.addEventListener('pointerdown', function (e) { e.preventDefault(); try { eye.setPointerCapture(e.pointerId); } catch (x) {} set(true); });
      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (t) { eye.addEventListener(t, function () { set(false); }); });
      eye.addEventListener('keydown', function (e) { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); set(true); } });
      eye.addEventListener('keyup', function (e) { if (e.key === ' ' || e.key === 'Enter') set(false); });
      eye.addEventListener('blur', function () { set(false); });
      eye.addEventListener('click', function (e) { e.preventDefault(); });
    })();
    $('settingsBtn').addEventListener('click', openSettings);
    $('endBtn').addEventListener('click', confirmEnd);
    $('settingsScrim').addEventListener('mousedown', function (e) { if (!$('settings').contains(e.target)) sLeave(closeSettings); });
    /* New match and the scan windows never close with a click outside. Esc does the same as their x. */
    function sticky() { return $('modal').classList.contains('nmmodal'); }
    /* a tap or focus anywhere else closes an open team colour slider */
    ['pointerdown', 'focusin'].forEach(function (ev) { document.addEventListener(ev, function (e) { if (e.target.closest && e.target.closest('.nmpop, .nmsw')) return; document.querySelectorAll('.nmpop').forEach(function (p) { p.hidden = true; }); }, true); });
    modalOutside($('modalScrim'));
    /* example screenshots sit above the New match pop-up; Esc or click outside closes only them */
    function closeEx() { $('exScrim').hidden = true; $('modalScrim').classList.remove('ex'); }
    $('exClose').addEventListener('click', closeEx);
    $('exScrim').addEventListener('mousedown', function (e) { if (e.target === $('exScrim')) closeEx(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('exScrim').hidden) { e.preventDefault(); e.stopPropagation(); closeEx(); } }, true);
    $('search').addEventListener('input', function () { if (notesOpen()) filterNotes(); else renderLog(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (!$('modalScrim').hidden) {
          if (e.defaultPrevented) return;
          var pop = document.querySelector('.nmpop:not([hidden])'); if (pop) { pop.hidden = true; return; }
          if (!sticky()) closeModal(); else if ($('modal').leave) { e.preventDefault(); $('modal').leave(); }
          return;
        }
        if (setOpen()) { sLeave(function () { if (sStack.length > 1) sPop(); else closeSettings(); }); return; }
        var et = e.target, inText = et && (et.tagName === 'INPUT' || et.tagName === 'TEXTAREA' || et.tagName === 'SELECT');
        if (S.uid && !escHadOverlay && match() && !match().ended_at && escEmpty && (!inText || et === whoInp || et === whatInp || et === evsInp)) { e.preventDefault(); openNotes(); return; }
      }
      if (!S.uid || e.metaKey || e.ctrlKey || overlayOpen()) return;
      var t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      /* hotkey numbers work also while typing a name or description; only clip boxes and the filter take digits */
      var digit = (e.code || '').match(/^(?:Digit|Numpad)([1-9])$/);
      if (digit && match() && Number(digit[1]) > Number(stopKey())) digit = null;  /* no hotkey on this number: type it */
      /* Description takes digits once a name is in (the AP is clearly writing a log line); Name never does */
      var takesDigits = t && (t === $('search') || t === $('evs') || (t.classList && t.classList.contains('evs')) || (t === whatInp && whoInp.value.trim() !== ''));
      if (digit && match() && settings().useHk && !e.shiftKey && (e.altKey || !takesDigits)) { e.preventDefault(); if (!e.repeat) runHotkey(digit[1]); return; }  /* a held key counts once */
      if (e.altKey || typing) return;
      if (!match()) {
        if (e.key === 'Escape' && !overlayOpen() && !escHadOverlay) { e.preventDefault(); openNotes(); return; }
        return;
      }
      /* a letter with no box selected starts typing a name */
      if (e.key.length === 1 && /\p{L}/u.test(e.key)) {
        e.preventDefault(); whoInp.focus(); whoInp.value += e.key; whoInp.dispatchEvent(new Event('input')); return;
      }
      if (e.key === '/') { e.preventDefault(); if (!$('search').disabled) $('search').focus(); return; }
      if (e.key === 'Enter' && !(t && t.tagName === 'BUTTON')) { e.preventDefault(); whoInp.focus(); return; }
    });
  }

  /* ================= updates ================= */
  /* Looks at the start, on every return to the app and every 5 minutes whether the site has a newer version than this page.
     The look goes past the browser's saved copy and renews it, so the next start is the new version in any case. */
  var myBuild = (function () { var t = document.querySelector('script[src*="app.js?v="]'); return t ? t.src.split('?v=')[1] : ''; })(), newBuild = '', askedBuild = '', lookedAt = 0, begun = Date.now(), touched = false;
  ['pointerdown', 'keydown'].forEach(function (e) { window.addEventListener(e, function () { touched = true; }, true); });
  async function lookForUpdate() {
    if (!myBuild || Date.now() - lookedAt < 20000) return; lookedAt = Date.now();
    try { var r = await fetch(location.pathname + location.search, { cache: 'reload' }), v = r.ok && /app\.js\?v=(\d+)/.exec(await r.text()); if (v && Number(v[1]) > Number(myBuild)) {
      newBuild = v[1];
      /* just opened and nothing done yet: straight to the new version. Once per version, so it can never loop. */
      if (S.uid && !touched && Date.now() - begun < 6000 && !match() && !overlayOpen() && sessionStorage.getItem('ml:fresh') !== newBuild) { sessionStorage.setItem('ml:fresh', newBuild); location.reload(); return; }
      offerUpdate();
    } } catch (e) { /* offline */ }
  }
  /* Signed out there is nothing to lose, so the sign-in page refreshes itself, unless something is typed or the phone clock is open. Once per version, so it can never loop. */
  var freshAt = 0;
  async function freshSignIn() {
    if (!myBuild || S.uid || resetting || document.hidden || Date.now() - freshAt < 30000) return; freshAt = Date.now();
    try {
      var r = await fetch(location.pathname, { cache: 'no-store' }), v = r.ok && /app\.js\?v=(\d+)/.exec(await r.text());
      if (!v || Number(v[1]) <= Number(myBuild) || S.uid || $('auth').hidden || !$('inbox').hidden || document.documentElement.classList.contains('bigon') || linkToken() || joinMail || $('authErr').textContent || ['aEmail', 'aPass', 'aFirst'].some(function (i) { return $(i) && $(i).value; })) return;
      if (sessionStorage.getItem('ml:fresh') === v[1]) return; sessionStorage.setItem('ml:fresh', v[1]);
      location.reload();
    } catch (e) { /* offline */ }
  }
  /* Everything is saved first; an open match comes back exactly where it was. */
  async function refreshNow() {
    if (notesOpen()) { clearTimeout(notesT); saveNotes(); }
    writeCache(); flush();
    for (var i = 0; i < 20 && (i < 2 || outbox.length); i++) await new Promise(function (r) { setTimeout(r, 150); });
    location.reload();
  }
  function offerUpdate() {
    if (!newBuild || askedBuild === newBuild || !S.uid || overlayOpen()) return;
    if (match()) {
      /* while logging: a small bar that takes no keys, and never over a line being typed */
      if (whoInp.value || whatInp.value || evsInp.value || !$('toast').hidden) return;
      askedBuild = newBuild;
      var bar = h('div', { class: 'toast updbar', role: 'status' }, h('span', { text: 'Update available' }), h('button', { text: 'Refresh', onclick: refreshNow }), h('button', { class: 'updx', 'aria-label': 'Close', title: 'Close', text: '\u00d7', onclick: function () { bar.remove(); } }));
      document.body.appendChild(bar); return;
    }
    askedBuild = newBuild; var old = document.querySelector('.updbar'); if (old) old.remove();
    openModal('Update available', h('div', { class: 'mb' }, h('p', { style: 'margin:0;color:var(--muted);line-height:1.5', text: 'Refresh to get the latest version of Timecode.' })),
      [h('button', { class: 'btn quiet', text: 'Later', onclick: closeModal }), h('button', { class: 'btn primary', text: 'Refresh', onclick: refreshNow })]);
    $('modal').style.width = 'min(420px,calc(100% - 32px))';
  }
  /* ================= boot ================= */
  bindComposer(); bindGlobal(); bindNotes(); bindTutorial(); renderAuth();
  setInterval(tick, 100);
  setInterval(checkEnded, 20000); setInterval(beat, 30000); setInterval(fetchIdle, 30000); setInterval(syncHome, 30000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { beat(); fetchIdle(); syncHome(); } }); window.addEventListener('online', beat);
  setInterval(function () { if (!document.hidden && S.uid && !match()) checkLink().then(fetchShared); }, 45000);
  setInterval(lookForUpdate, 5 * 60000); setTimeout(lookForUpdate, 600); setInterval(offerUpdate, 3000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { lookForUpdate(); freshSignIn(); } });
  setTimeout(freshSignIn, 1500);
  document.addEventListener('visibilitychange', checkEnded);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && S.uid && !match()) fetchShared(); });
  sb.auth.getSession().then(function (r) { onSession(r.data.session); });
  sb.auth.onAuthStateChange(function (_ev, session) { setTimeout(function () { onSession(session); }, 0); });
})();
