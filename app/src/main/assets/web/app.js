/* Flowlix TV — interface logic.
   Talks to IPTV servers through the app's native /proxy, plays through the native player. */
(function () {
  "use strict";

  // ------------------------------------------------------------------ helpers
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.prototype.slice.call((el || document).querySelectorAll(s));
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const N = window.Native || null;
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { } }
  };
  const proxied = u => "/proxy?u=" + encodeURIComponent(u);
  const STAR = '<svg viewBox="0 0 24 24"><path d="M12 3.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8-5.3-2.8-5.3 2.8 1-5.8L3.5 9.7l5.9-.9z"/></svg>';
  const initials = name => {
    const w = String(name || "").replace(/[|\[\]():\-_.]/g, " ").trim().split(/\s+/).filter(Boolean);
    let x = w[0] || "?";
    if (/[\u0600-\u06FF]/.test(x)) { if (/^ال/.test(x) && x.length > 3) x = x.slice(2); return esc(x.slice(0, 1)); }
    return esc(x.slice(0, 3).toUpperCase());
  };

  async function getText(url) {
    const r = await fetch(proxied(url), { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.text();
  }
  async function getJSON(url) {
    const t = await getText(url);
    try { return JSON.parse(t); } catch (e) { throw new Error("bad-json"); }
  }

  // -------------------------------------------------------------------- state
  const S = {
    acct: store.get("fx.acct", null),
    view: "live",
    live: null, movies: null, series: null,     // {cats:[{id,name}], items:[...]}
    cat: { live: "*", movies: "*", series: "*" },
    detail: null,                              // open series
    season: null,
    lastFocus: {},                             // zone -> element
    rendered: 0, current: []                   // lazy list
  };
  const liveExt = () => store.get("fx.liveExt", "ts");
  const acctId = () => S.acct ? (S.acct.type === "xtream" ? S.acct.server + "|" + S.acct.user : S.acct.url) : "";
  const favKey = () => "fx.favs." + acctId();
  const recentKey = () => "fx.recent." + acctId();
  const progKey = () => "fx.prog." + acctId();

  // ------------------------------------------------------------------- UI bits
  let toastT;
  function toast(msg, ms) {
    const t = $("#toast"); t.textContent = msg; t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, ms || 2600);
  }
  function loading(on, text) {
    $("#loader").hidden = !on;
    if (text) $("#loader-text").textContent = text;
  }
  function tick() {
    const d = new Date();
    $("#clock").textContent = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }
  setInterval(tick, 15000);

  // ------------------------------------------------------------ spatial focus
  function visible(el) {
    if (!el || el.hidden) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    return !el.closest("[hidden]");
  }
  function zoneOf(el) { const z = el && el.closest("[data-zone]"); return z ? z.dataset.zone : ""; }
  function focusEl(el) {
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
    const z = zoneOf(el); if (z) S.lastFocus[z] = el;
    lazyMore(el);
  }
  function move(dir) {
    const cur = document.activeElement;
    const all = $$(".f").filter(visible);
    if (!cur || !cur.classList.contains("f") || !visible(cur)) { focusEl(all[0]); return; }
    const a = cur.getBoundingClientRect();
    const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    let best = null, bestScore = Infinity;
    for (const el of all) {
      if (el === cur) continue;
      const b = el.getBoundingClientRect();
      const bx = b.left + b.width / 2, by = b.top + b.height / 2;
      let main, cross;
      if (dir === "up") { if (b.bottom > a.top + 2) continue; main = a.top - b.bottom; cross = Math.abs(bx - ax); }
      else if (dir === "down") { if (b.top < a.bottom - 2) continue; main = b.top - a.bottom; cross = Math.abs(bx - ax); }
      else if (dir === "left") { if (b.right > a.left + 2) continue; main = a.left - b.right; cross = Math.abs(by - ay); }
      else { if (b.left < a.right - 2) continue; main = b.left - a.right; cross = Math.abs(by - ay); }
      // stay in the same row/column when possible
      const overlap = (dir === "up" || dir === "down")
        ? Math.min(a.right, b.right) - Math.max(a.left, b.left)
        : Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      const score = Math.max(main, 0) + cross * (overlap > 0 ? 0.3 : 2.5);
      if (score < bestScore) { bestScore = score; best = el; }
    }
    if (!best) return;
    // Jumping into another zone: go back to where you were there.
    const zFrom = zoneOf(cur), zTo = zoneOf(best);
    if (zTo && zTo !== zFrom) {
      const remembered = S.lastFocus[zTo];
      if (remembered && document.body.contains(remembered) && visible(remembered)) best = remembered;
      else {
        const on = $(".on.f", best.closest("[data-zone]"));
        if (on && visible(on)) best = on;
      }
    }
    focusEl(best);
  }
  function focusZone(zone) {
    const z = $('[data-zone="' + zone + '"]');
    if (!z) return false;
    let el = S.lastFocus[zone];
    if (!el || !z.contains(el) || !visible(el)) el = $(".on.f", z) || $$(".f", z).filter(visible)[0];
    if (!el) return false;
    focusEl(el); return true;
  }

  // keys
  let pressT = null, pressEl = null, longDone = false;
  document.addEventListener("keydown", e => {
    const k = e.key, code = e.keyCode;
    const a = document.activeElement;
    const typing = a && a.tagName === "INPUT";
    const dirs = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
    const dmap = { 38: "up", 40: "down", 37: "left", 39: "right" };
    const dir = dirs[k] || dmap[code];
    if (dir) {
      if (typing && (dir === "left" || dir === "right")) return;
      e.preventDefault(); move(dir); return;
    }
    if ((k === "Enter" || code === 13 || code === 23) && !typing) {
      e.preventDefault();
      if (e.repeat || pressT) return;
      pressEl = a; longDone = false;
      pressT = setTimeout(() => { pressT = null; longDone = true; if (pressEl) onLong(pressEl); }, 650);
      return;
    }
    if (!N && (k === "Escape" || (k === "Backspace" && !typing))) { e.preventDefault(); FX.back(); }
  });
  document.addEventListener("keyup", e => {
    if (!(e.key === "Enter" || e.keyCode === 13 || e.keyCode === 23)) return;
    const a = document.activeElement;
    if (a && a.tagName === "INPUT") return;
    if (pressT) { clearTimeout(pressT); pressT = null; }
    if (!longDone && pressEl && pressEl === a) activate(pressEl);
    pressEl = null; longDone = false;
  });
  document.addEventListener("click", e => {
    const el = e.target.closest(".f");
    if (!el || el.tagName === "INPUT") return;
    focusEl(el); activate(el);
  });

  // ----------------------------------------------------------------- actions
  function activate(el) {
    const act = el.dataset.act;
    if (act === "mode") return setMode(el.dataset.mode);
    if (act === "login") return doLogin();
    if (act === "view") return setView(el.dataset.view, true);
    if (act === "cat") return setCat(el.dataset.cat);
    if (act === "item") return openItem(el);
    if (act === "season") return setSeason(el.dataset.season);
    if (act === "ep") return playEpisode(+el.dataset.i);
    if (act === "fav-series") return toggleFav(S.detail.item, el);
    if (act === "ext") { store.set("fx.liveExt", el.dataset.v); renderSettings(); return focusEl($('[data-act="ext"][data-v="' + el.dataset.v + '"]')); }
    if (act === "ua") { const v = el.dataset.v; store.set("fx.ua", v); if (N) N.setPref("ua", v); renderSettings(); return focusEl($('[data-act="ua"][data-v="' + CSS.escape(v) + '"]')); }
    if (act === "reload") { S.live = S.movies = S.series = null; setView(S.view === "settings" ? "live" : S.view, true); return; }
    if (act === "logout") return logout();
    if (act === "clear-recent") { store.del(recentKey()); store.del(progKey()); renderFavs(); toast("اتمسح السجل"); return; }
  }
  function onLong(el) {
    if (el.dataset.act === "item") {
      const it = itemFromEl(el);
      if (it) toggleFav(it, el);
    } else activate(el);
  }

  // ------------------------------------------------------------------- login
  let mode = "xtream";
  function setMode(m) {
    mode = m;
    $$(".seg-btn").forEach(b => b.classList.toggle("on", b.dataset.mode === m));
    $("#f-xtream").hidden = m !== "xtream";
    $("#f-m3u").hidden = m !== "m3u";
    $("#login-err").hidden = true;
  }
  function normServer(s) {
    s = String(s || "").trim().replace(/\s+/g, "");
    if (!s) return "";
    if (!/^https?:\/\//i.test(s)) s = "http://" + s;
    s = s.replace(/\/(player_api\.php|get\.php|panel_api\.php|xmltv\.php).*$/i, "");
    return s.replace(/\/+$/, "");
  }
  function showLoginErr(msg) { const e = $("#login-err"); e.textContent = msg; e.hidden = false; }

  async function xtreamLogin(server, user, pass) {
    const j = await getJSON(server + "/player_api.php?username=" + encodeURIComponent(user) + "&password=" + encodeURIComponent(pass));
    if (!j || !j.user_info || String(j.user_info.auth) !== "1") throw new Error("auth");
    if (j.user_info.status && j.user_info.status !== "Active") throw new Error("status:" + j.user_info.status);
    return { type: "xtream", server, user, pass, info: { exp: j.user_info.exp_date, max: j.user_info.max_connections, status: j.user_info.status } };
  }

  // Some providers only answer known players, so login tries several player identities
  // and keeps the first one the server accepts.
  const UAS = [
    "", // app default (VLC)
    "IPTVSmartersPro",
    "TiviMate/4.7.0 (Android 11)",
    "okhttp/4.12.0",
    "Lavf/58.76.100",
    "Mozilla/5.0 (Linux; Android 11; Smart TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
  ];
  const retryable = e => /^HTTP (400|401|403|404|405|406|444|451|5\d\d)$|^bad-json$|^not-m3u$/.test(String(e && e.message || e));
  async function tryEach(fn) {
    const list = N && N.setPref ? UAS : [store.get("fx.ua", "")];
    let last;
    for (let i = 0; i < list.length; i++) {
      if (N && N.setPref) N.setPref("ua", list[i]);
      if (list.length > 1) $("#loader-text").textContent = "بنجرّب طريقة اتصال " + (i + 1) + " من " + list.length + "…";
      try { const r = await fn(); store.set("fx.ua", list[i]); return r; }
      catch (e) { last = e; if (String(e && e.message) === "auth" || !retryable(e)) throw e; }
    }
    if (N && N.setPref) N.setPref("ua", store.get("fx.ua", ""));
    throw last;
  }
  async function m3uLogin(url) {
    const txt = await getText(url);
    if (!/#EXTM3U|#EXTINF/i.test(txt)) throw new Error("not-m3u");
    applyM3U(txt);
    return { type: "m3u", url };
  }

  async function doLogin() {
    $("#login-err").hidden = true;
    try {
      if (mode === "xtream") {
        const server = normServer($("#in-server").value), user = $("#in-user").value.trim(), pass = $("#in-pass").value.trim();
        if (!server || !user || !pass) return showLoginErr("اكتب السيرفر واسم المستخدم وكلمة السر.");
        loading(true, "بنتأكد من الاشتراك…");
        try {
          S.acct = await tryEach(() => xtreamLogin(server, user, pass));
        } catch (e) {
          if (String(e && e.message) === "auth") throw e;
          // Xtream API closed on this server: fall back to its M3U playlist.
          const m3u = server + "/get.php?username=" + encodeURIComponent(user) + "&password=" + encodeURIComponent(pass) + "&type=m3u_plus&output=ts";
          S.acct = await tryEach(() => m3uLogin(m3u));
        }
      } else {
        let url = $("#in-m3u").value.trim().replace(/\s+/g, "");
        if (!url) return showLoginErr("الصق رابط الـ M3U.");
        if (!/^https?:\/\//i.test(url)) url = "http://" + url;
        loading(true, "بنحمّل القائمة…");
        let acct = null;
        const m = url.match(/^(https?:\/\/[^/]+)\/get\.php\?(.*)$/i);
        if (m) {
          const q = new URLSearchParams(m[2]);
          if (q.get("username") && q.get("password")) {
            try { acct = await tryEach(() => xtreamLogin(m[1], q.get("username"), q.get("password"))); } catch (e) { acct = null; }
          }
        }
        if (!acct) acct = await tryEach(() => m3uLogin(url));
        S.acct = acct;
      }
      store.set("fx.acct", S.acct);
      loading(false);
      startApp();
    } catch (e) {
      loading(false);
      const m = String(e && e.message || e);
      if (m === "auth") showLoginErr("اسم المستخدم أو كلمة السر غلط، أو الاشتراك مش شغال.");
      else if (m.indexOf("status:") === 0) showLoginErr("حالة الاشتراك: " + m.slice(7) + ". كلّم مزوّد الخدمة.");
      else if (m === "not-m3u") showLoginErr("الرابط ده مش قائمة M3U. اتأكد منه من مزوّد الخدمة.");
      else if (m === "bad-json") showLoginErr("السيرفر رد برد غريب. اتأكد من عنوان السيرفر والبورت.");
      else if (/^HTTP 40[134]$/.test(m)) showLoginErr("السيرفر رافض الاتصال من التطبيق ده (" + m + "). غالباً المزوّد قافل الاشتراك على تطبيق معيّن أو جهاز معيّن. اسأله: الاشتراك بيشتغل على أنهي تطبيق؟");
      else showLoginErr("مش قادر أوصل للسيرفر. اتأكد من العنوان والنت. (" + m + ")");
    }
  }

  function logout() {
    store.del("fx.acct");
    S.acct = null; S.live = S.movies = S.series = null; S.detail = null;
    showLogin();
  }

  // -------------------------------------------------------------------- data
  function xurl(action, extra) {
    const a = S.acct;
    return a.server + "/player_api.php?username=" + encodeURIComponent(a.user) + "&password=" + encodeURIComponent(a.pass) + "&action=" + action + (extra || "");
  }
  function streamUrl(it) {
    if (it.url) return it.url;
    const a = S.acct, base = a.server, u = encodeURIComponent(a.user), p = encodeURIComponent(a.pass);
    if (it.kind === "live") return base + "/live/" + u + "/" + p + "/" + it.id + "." + liveExt();
    if (it.kind === "movie") return base + "/movie/" + u + "/" + p + "/" + it.id + "." + (it.ext || "mp4");
    if (it.kind === "episode") return base + "/series/" + u + "/" + p + "/" + it.id + "." + (it.ext || "mp4");
    return "";
  }
  const KIND = { live: "live", movies: "movie", series: "series" };
  const ACT = { live: ["get_live_categories", "get_live_streams"], movies: ["get_vod_categories", "get_vod_streams"], series: ["get_series_categories", "get_series"] };

  async function ensure(section) {
    if (S[section]) return S[section];
    if (S.acct.type === "m3u") {
      loading(true, "بنحمّل القائمة…");
      try { applyM3U(await getText(S.acct.url)); } finally { loading(false); }
      return S[section];
    }
    loading(true, section === "live" ? "بنحمّل القنوات…" : section === "movies" ? "بنحمّل الأفلام…" : "بنحمّل المسلسلات…");
    try {
      const [cats, list] = await Promise.all([getJSON(xurl(ACT[section][0])), getJSON(xurl(ACT[section][1]))]);
      const kind = KIND[section];
      const items = (Array.isArray(list) ? list : []).map((s, i) => ({
        kind,
        id: kind === "series" ? s.series_id : s.stream_id,
        name: s.name || s.title || "",
        logo: s.stream_icon || s.cover || "",
        cat: String(s.category_id == null ? "" : s.category_id),
        num: s.num || i + 1,
        ext: s.container_extension,
        rating: s.rating,
        year: s.year || s.releaseDate || ""
      }));
      S[section] = { cats: (Array.isArray(cats) ? cats : []).map(c => ({ id: String(c.category_id), name: c.category_name })), items };
    } finally { loading(false); }
    return S[section];
  }

  function parseM3U(txt) {
    const out = [];
    const lines = txt.split(/\r?\n/);
    let cur = null, grp = "";
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (line.indexOf("#EXTINF") === 0) {
        const attrs = {};
        line.replace(/([\w-]+)="([^"]*)"/g, (m, k, v) => { attrs[k.toLowerCase()] = v; return m; });
        const rest = line.replace(/([\w-]+)="[^"]*"/g, "");
        const name = rest.slice(rest.indexOf(",") + 1).trim() || attrs["tvg-name"] || "";
        cur = { name, logo: attrs["tvg-logo"] || "", group: attrs["group-title"] || "" };
      } else if (line.indexOf("#EXTGRP:") === 0) {
        grp = line.slice(8).trim();
      } else if (line[0] !== "#") {
        if (!cur) cur = { name: line.split("/").pop(), logo: "", group: "" };
        cur.url = line;
        if (!cur.group) cur.group = grp || "أخرى";
        out.push(cur); cur = null; grp = "";
      }
    }
    return out;
  }
  function applyM3U(txt) {
    const all = parseM3U(txt);
    const buckets = { live: [], movies: [], series: [] };
    all.forEach(x => {
      const u = x.url.toLowerCase();
      let sec = "live";
      if (u.indexOf("/series/") > -1) sec = "series";
      else if (u.indexOf("/movie/") > -1 || /\.(mp4|mkv|avi|mov)(\?|$)/.test(u)) sec = "movies";
      buckets[sec].push(x);
    });
    ["live", "movies", "series"].forEach(sec => {
      const groups = [];
      const seen = {};
      const items = buckets[sec].map((x, i) => {
        if (!seen[x.group]) { seen[x.group] = 1; groups.push({ id: x.group, name: x.group }); }
        // M3U series come as single episodes, so they play directly.
        return { kind: sec === "live" ? "live" : sec === "movies" ? "movie" : "episode", id: x.url, url: x.url, name: x.name, logo: x.logo, cat: x.group, num: i + 1 };
      });
      S[sec] = { cats: groups, items };
    });
  }

  // ------------------------------------------------------------ favs, recent
  const keyOf = it => it.kind + ":" + it.id;
  const snap = it => ({ kind: it.kind, id: it.id, url: it.url, name: it.name, logo: it.logo, ext: it.ext, cat: it.cat });
  const favs = () => store.get(favKey(), []);
  const isFav = it => favs().some(f => keyOf(f) === keyOf(it));
  function toggleFav(it, el) {
    let f = favs();
    const k = keyOf(it);
    const had = f.some(x => keyOf(x) === k);
    f = had ? f.filter(x => keyOf(x) !== k) : [snap(it)].concat(f);
    store.set(favKey(), f);
    toast(had ? "اتشال من المفضلة" : "اتضاف للمفضلة ★");
    if (S.view === "favs" && !S.detail) { renderFavs(); return; }
    if (el && el.dataset.act === "item") {
      const art = $(".art", el), star = $(".star", el);
      if (art) { const ex = $(".fav", art); if (had && ex) ex.remove(); if (!had && !ex) art.insertAdjacentHTML("beforeend", '<span class="fav">' + STAR + "</span>"); }
      else if (had && star) star.remove();
      else if (!had && !star) el.insertAdjacentHTML("beforeend", '<svg class="star" viewBox="0 0 24 24" style="fill:currentColor;stroke:none"><path d="M12 3.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8-5.3-2.8-5.3 2.8 1-5.8L3.5 9.7l5.9-.9z"/></svg>');
    }
    if (el && el.dataset.act === "fav-series") el.querySelector("span").textContent = had ? "أضف للمفضلة" : "في المفضلة ★";
  }
  function pushRecent(it) {
    let r = store.get(recentKey(), []).filter(x => keyOf(x) !== keyOf(it));
    r.unshift(snap(it)); store.set(recentKey(), r.slice(0, 24));
  }

  // ------------------------------------------------------------------- play
  function play(list, index, live, resume) {
    const it = list[index];
    if (!it) return;
    pushRecent(it.kind === "episode" && S.detail ? Object.assign(snap(S.detail.item), {}) : it);
    const items = list.map(x => ({ name: x.name, url: streamUrl(x), key: keyOf(x) }));
    if (it.kind !== "live") {
      const p = store.get(progKey(), {});
      p[keyOf(it)] = Object.assign(p[keyOf(it)] || {}, { item: snap(it), at: Date.now() });
      store.set(progKey(), p);
    }
    if (N && N.play) N.play(JSON.stringify({ items, index, live: !!live, resume: resume || 0 }));
    else toast("▶ " + it.name + " — " + items[index].url, 4000);
  }
  // after returning from the player, remember where a movie stopped
  function readPosition() {
    if (!N || !N.lastPosition) return;
    const v = String(N.lastPosition() || ""), i = v.lastIndexOf("|");
    if (i < 1) return;
    const key = v.slice(0, i), pos = +v.slice(i + 1) || 0;
    const p = store.get(progKey(), {});
    if (p[key]) { p[key].pos = pos; p[key].at = Date.now(); store.set(progKey(), p); }
  }

  function itemFromEl(el) {
    const src = el.dataset.src, i = +el.dataset.i;
    if (src === "cur") return S.current[i];
    if (src === "favs") return favs()[i];
    if (src === "recent") return store.get(recentKey(), [])[i];
    if (src === "prog") return progList()[i].item;
    if (src === "search") return S.results[i];
    return null;
  }

  function openItem(el) {
    const it = itemFromEl(el);
    if (!it) return;
    if (it.kind === "series") return openSeries(it);
    if (it.kind === "live") {
      const src = el.dataset.src;
      const list = src === "cur" ? S.current : src === "favs" ? favs().filter(x => x.kind === "live") : [it];
      const idx = Math.max(0, list.findIndex(x => keyOf(x) === keyOf(it)));
      return play(list, idx, true);
    }
    const p = store.get(progKey(), {})[keyOf(it)];
    play([it], 0, false, p && p.pos ? p.pos : 0);
    if (p && p.pos > 0) toast("بنكمّل من " + fmtTime(p.pos));
  }
  const fmtTime = ms => { const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s % 60).padStart(2, "0"); };

  // ----------------------------------------------------------------- render
  const TITLES = { live: "بث مباشر", movies: "أفلام", series: "مسلسلات", favs: "المفضلة", search: "بحث", settings: "الإعدادات" };

  async function setView(v, focusContent) {
    S.view = v; S.detail = null;
    $$(".nav-btn").forEach(b => b.classList.toggle("on", b.dataset.view === v));
    $("#title").textContent = TITLES[v]; $("#count").textContent = "";
    $("#content").innerHTML = "";
    try {
      if (v === "live" || v === "movies" || v === "series") {
        await ensure(v);
        if (S.view !== v) return;
        renderSection(v);
        if (focusContent) focusZone("cats");
      } else if (v === "favs") { renderFavs(); if (focusContent) focusZone("items") || focusZone("nav"); }
      else if (v === "search") { renderSearch(); }
      else if (v === "settings") { renderSettings(); if (focusContent) focusZone("settings"); }
    } catch (e) {
      $("#content").innerHTML = '<div class="empty"><b>مقدرتش أحمّل البيانات</b><span>اتأكد من النت ومن الاشتراك، وبعدين ادخل تاني على القسم ده.</span></div>';
    }
  }

  function renderSection(v) {
    const d = S[v];
    const counts = {};
    d.items.forEach(x => { counts[x.cat] = (counts[x.cat] || 0) + 1; });
    const cats = [{ id: "*", name: "الكل" }].concat(d.cats.filter(c => counts[c.id]));
    if (cats.every(c => c.id !== S.cat[v])) S.cat[v] = "*";
    const catHtml = cats.map(c =>
      '<div class="f cat' + (c.id === S.cat[v] ? " on" : "") + '" data-act="cat" data-cat="' + esc(c.id) + '" tabindex="0"><span>' + esc(c.name) + '</span><span class="n">' + (c.id === "*" ? d.items.length : counts[c.id]) + "</span></div>").join("");
    const body = v === "live" ? '<div class="list" id="items" data-zone="items"></div>' : '<div class="grid-wrap" data-zone="items"><div class="grid" id="items"></div></div>';
    $("#content").innerHTML = '<div class="cats" data-zone="cats">' + catHtml + "</div>" + body;
    S.lastFocus.items = null;
    fillItems(v);
  }

  function setCat(id) {
    const v = S.view;
    S.cat[v] = id;
    $$(".cat").forEach(c => c.classList.toggle("on", c.dataset.cat === id));
    S.lastFocus.items = null;
    fillItems(v);
    const first = $("#items .f"); if (first) focusEl(first);
  }

  function fillItems(v) {
    const d = S[v], c = S.cat[v];
    S.current = c === "*" ? d.items : d.items.filter(x => x.cat === c);
    S.rendered = 0;
    $("#items").innerHTML = S.current.length ? "" : '<div class="empty"><b>مفيش حاجة هنا</b></div>';
    $("#count").textContent = S.current.length ? S.current.length + (v === "live" ? " قناة" : v === "movies" ? " فيلم" : " مسلسل") : "";
    renderMore();
  }

  function renderMore() {
    const box = $("#items");
    if (!box) return;
    const end = Math.min(S.current.length, S.rendered + 60);
    let html = "";
    const favSet = {}; favs().forEach(f => { favSet[keyOf(f)] = 1; });
    for (let i = S.rendered; i < end; i++) html += itemHtml(S.current[i], "cur", i, favSet);
    box.insertAdjacentHTML("beforeend", html);
    S.rendered = end;
    hookImages(box);
  }
  function lazyMore(el) {
    if (!el || el.dataset.src !== "cur") return;
    if (+el.dataset.i >= S.rendered - 18 && S.rendered < S.current.length) renderMore();
  }

  function itemHtml(it, src, i, favSet) {
    const fav = favSet ? favSet[keyOf(it)] : isFav(it);
    const attrs = 'class="f ' + (it.kind === "live" && src === "cur" ? "ch" : "poster" + (it.kind === "live" ? " tile" : "")) + '" data-act="item" data-src="' + src + '" data-i="' + i + '" tabindex="0"';
    if (it.kind === "live" && src === "cur") {
      return "<div " + attrs + '><span class="num">' + (i + 1) + '</span><span class="logo">' + img(it.logo, it.name) + '</span><span class="nm">' + esc(it.name) + "</span>" +
        (fav ? '<svg class="star" viewBox="0 0 24 24" style="fill:currentColor;stroke:none"><path d="M12 3.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8-5.3-2.8-5.3 2.8 1-5.8L3.5 9.7l5.9-.9z"/></svg>' : "") + "</div>";
    }
    let badge = "";
    if (it.rating && +it.rating > 0) badge = '<span class="badge">★ ' + (+it.rating).toFixed(1) + "</span>";
    let bar = "";
    if (src === "prog") {
      const p = progList()[i];
      if (p && p.pos) bar = '<span class="bar"><i style="width:' + Math.min(95, Math.max(4, p.pct || 30)) + '%"></i></span>';
    }
    return "<div " + attrs + '><div class="art">' + img(it.logo, it.name) + badge + (fav ? '<span class="fav">' + STAR + "</span>" : "") + bar + '</div><div class="t">' + esc(it.name) + "</div></div>";
  }
  function img(src, name) {
    const ini = '<span class="ini">' + initials(name) + "</span>";
    if (!src) return ini;
    return ini + '<img loading="lazy" referrerpolicy="no-referrer" src="' + esc(src) + '" alt="">';
  }
  function hookImages(box) {
    $$("img:not([data-h])", box).forEach(im => {
      im.dataset.h = 1;
      im.addEventListener("error", () => im.remove(), { once: true });
      im.addEventListener("load", () => { const s = im.previousElementSibling; if (s && s.classList.contains("ini")) s.style.visibility = "hidden"; }, { once: true });
    });
  }

  // ---- series detail
  async function openSeries(it) {
    if (S.acct.type !== "xtream") return;
    loading(true, "بنحمّل الحلقات…");
    let j;
    try { j = await getJSON(xurl("get_series_info", "&series_id=" + encodeURIComponent(it.id))); }
    catch (e) { loading(false); toast("مقدرتش أحمّل المسلسل ده"); return; }
    loading(false);
    const eps = j && j.episodes ? j.episodes : {};
    const seasons = Object.keys(eps).sort((a, b) => +a - +b);
    if (!seasons.length) { toast("المسلسل ده ملوش حلقات متاحة"); return; }
    const info = j.info || {};
    S.detail = {
      item: it, info,
      seasons: seasons.map(s => ({
        n: s, eps: (eps[s] || []).map(e => ({
          kind: "episode", id: e.id, ext: e.container_extension,
          name: (e.title || ("حلقة " + e.episode_num)), num: e.episode_num,
          dur: e.info && (e.info.duration || "")
        }))
      }))
    };
    S.season = seasons[0];
    renderDetail();
    focusEl($('[data-act="ep"]') || $('[data-act="season"]'));
  }
  function renderDetail() {
    const d = S.detail, info = d.info, it = d.item;
    const cover = info.cover || it.logo;
    const meta = [info.releaseDate || info.year || it.year, info.genre, info.rating ? "★ " + info.rating : ""].filter(Boolean).map(x => '<span dir="auto">' + esc(x) + "</span>").join("");
    const seasonsHtml = d.seasons.map(s => '<div class="f chip' + (s.n === S.season ? " on" : "") + '" data-act="season" data-season="' + esc(s.n) + '" tabindex="0">الموسم ' + esc(s.n) + "</div>").join("");
    $("#title").textContent = "مسلسلات"; $("#count").textContent = "";
    $("#content").innerHTML =
      '<div class="detail"><div class="cover">' + (cover ? '<img src="' + esc(cover) + '" alt="">' : "") + "</div>" +
      '<div class="info"><h3>' + esc(it.name) + '</h3><div class="meta">' + meta + "</div>" +
      (info.plot ? '<p class="plot">' + esc(info.plot) + "</p>" : "") +
      '<div class="seasons" data-zone="seasons">' + seasonsHtml +
      '<div class="f chip" data-act="fav-series" tabindex="0"><span>' + (isFav(it) ? "في المفضلة ★" : "أضف للمفضلة") + "</span></div></div>" +
      '<div class="eps" data-zone="eps" id="eps"></div></div></div>';
    $$(".cover img").forEach(im => im.addEventListener("error", () => im.remove(), { once: true }));
    renderEpisodes();
  }
  function setSeason(n) {
    S.season = n;
    $$('[data-act="season"]').forEach(c => c.classList.toggle("on", c.dataset.season === n));
    renderEpisodes();
  }
  function curSeason() { return S.detail.seasons.find(s => s.n === S.season) || S.detail.seasons[0]; }
  function renderEpisodes() {
    const s = curSeason(), prog = store.get(progKey(), {});
    $("#eps").innerHTML = s.eps.map((e, i) => {
      const watched = prog[keyOf(e)] ? ' <span class="ok">●</span>' : "";
      return '<div class="f ep" data-act="ep" data-i="' + i + '" tabindex="0"><span class="en">' + esc(e.num || i + 1) + '</span><span class="et">' + esc(e.name) + watched + '</span><span class="ed">' + esc(e.dur || "") + "</span></div>";
    }).join("");
    S.lastFocus.eps = null;
  }
  function playEpisode(i) {
    const s = curSeason(), e = s.eps[i];
    const p = store.get(progKey(), {})[keyOf(e)];
    play(s.eps, i, false, p && p.pos ? p.pos : 0);
  }

  // ---- favourites + recent
  function progList() {
    const p = store.get(progKey(), {});
    return Object.keys(p).map(k => p[k]).filter(x => x && x.item && x.pos > 0 && x.item.kind === "movie").sort((a, b) => b.at - a.at).slice(0, 18);
  }
  function renderFavs() {
    const f = favs(), r = store.get(recentKey(), []), pl = progList();
    let html = "";
    const sec = (title, list, src) => list.length ? '<div class="sec"><h3>' + title + '</h3><div class="grid">' + list.map((it, i) => itemHtml(it, src, i)).join("") + "</div></div>" : "";
    html += sec("كمّل مشاهدة", pl.map(x => x.item), "prog");
    html += sec("المفضلة", f, "favs");
    html += sec("شاهدت مؤخراً", r, "recent");
    if (!html) html = '<div class="empty"><b>لسه مفيش مفضلة</b><span>دوس مطوّل على OK فوق أي قناة أو فيلم عشان تضيفه هنا.</span></div>';
    $("#content").innerHTML = '<div class="scroll" data-zone="items">' + html + "</div>";
    $("#count").textContent = f.length ? f.length + " في المفضلة" : "";
    hookImages($("#content"));
  }

  // ---- search
  S.results = [];
  function renderSearch() {
    $("#content").innerHTML = '<div class="scroll"><div class="search-bar" data-zone="search"><input class="f" id="q" placeholder="اسم قناة أو فيلم أو مسلسل…" autocomplete="off"></div><div id="res" data-zone="items"></div></div>';
    const q = $("#q");
    let t;
    q.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => doSearch(q.value), 350); });
    focusEl(q);
    if (S.lastQuery) { q.value = S.lastQuery; doSearch(S.lastQuery); }
  }
  async function doSearch(qs) {
    qs = String(qs || "").trim(); S.lastQuery = qs;
    const res = $("#res");
    if (!res) return;
    if (qs.length < 2) { res.innerHTML = '<p class="hint">اكتب حرفين على الأقل.</p>'; return; }
    try { await ensure("live"); await ensure("movies"); await ensure("series"); } catch (e) { }
    const norm = s => String(s || "").toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي");
    const n = norm(qs);
    const hit = sec => (S[sec] ? S[sec].items : []).filter(x => norm(x.name).indexOf(n) > -1).slice(0, 40);
    const groups = [["قنوات", hit("live")], ["أفلام", hit("movies")], ["مسلسلات", hit("series")]];
    S.results = [];
    let html = "";
    groups.forEach(g => {
      if (!g[1].length) return;
      html += '<div class="sec"><h3>' + g[0] + ' <span class="muted small">' + g[1].length + '</span></h3><div class="grid">' +
        g[1].map(it => { S.results.push(it); return itemHtml(it, "search", S.results.length - 1); }).join("") + "</div></div>";
    });
    if (!$("#res")) return;
    res.innerHTML = html || '<div class="empty"><b>مفيش نتايج</b><span>جرّب كلمة تانية أو جزء من الاسم.</span></div>';
    hookImages(res);
  }

  // ---- settings
  function renderSettings() {
    const a = S.acct, info = a.info || {};
    const exp = info.exp ? new Date(+info.exp * 1000) : null;
    const ext = liveExt(), ua = store.get("fx.ua", "");
    const UAOPTS = [["", "افتراضي (VLC)"], ["IPTVSmartersPro", "Smarters"], ["TiviMate/4.7.0 (Android 11)", "TiviMate"], ["okhttp/4.12.0", "okhttp"]];
    const opt = (act, v, label, on) => '<div class="f chip' + (on ? " on" : "") + '" data-act="' + act + '" data-v="' + esc(v) + '" tabindex="0">' + label + "</div>";
    $("#content").innerHTML = '<div class="scroll" data-zone="settings"><div class="rows">' +
      '<div class="row"><span class="k">نوع الاشتراك</span><span class="v">' + (a.type === "xtream" ? "Xtream Codes" : "M3U") + "</span></div>" +
      '<div class="row"><span class="k">السيرفر</span><span class="v">' + esc(a.type === "xtream" ? a.server : a.url.replace(/(password=)[^&]+/i, "$1••••")) + "</span></div>" +
      (a.type === "xtream" ? '<div class="row"><span class="k">المستخدم</span><span class="v">' + esc(a.user) + "</span></div>" : "") +
      (exp ? '<div class="row"><span class="k">ينتهي الاشتراك</span><span class="v">' + exp.toLocaleDateString("ar-EG", { year: "numeric", month: "long", day: "numeric" }) + "</span></div>" : "") +
      (info.max ? '<div class="row"><span class="k">عدد الأجهزة المسموح</span><span class="v">' + esc(info.max) + "</span></div>" : "") +
      (a.type === "xtream" ? '<div class="row"><span class="k">صيغة البث المباشر<br><span class="hint">لو قناة بتقطع أو مش بتشتغل، جرّب التانية</span></span><span class="opts">' + opt("ext", "ts", "TS", ext === "ts") + opt("ext", "m3u8", "HLS", ext === "m3u8") + "</span></div>" : "") +
      '<div class="row"><span class="k">هوية المشغّل<br><span class="hint">بعض السيرفرات بتقبل مشغّلات معيّنة بس</span></span><span class="opts">' + UAOPTS.map(u => opt("ua", u[0], u[1], ua === u[0])).join("") + "</span></div>" +
      '<div class="row"><span class="k">تحديث القوائم من السيرفر</span><div class="f btn" data-act="reload" tabindex="0">تحديث</div></div>' +
      '<div class="row"><span class="k">مسح سجل المشاهدة</span><div class="f btn" data-act="clear-recent" tabindex="0">مسح</div></div>' +
      '<div class="row"><span class="k">تسجيل الخروج من الاشتراك</span><div class="f btn" data-act="logout" tabindex="0">خروج</div></div>' +
      '<p class="hint" style="direction:ltr;text-align:right">Flowlix TV ' + (N && N.version ? N.version() : "1.0") + " · Flowlix Studio</p>" +
      "</div></div>";
  }

  // ------------------------------------------------------------------ boot
  function showLogin() {
    $("#app").hidden = true; $("#login").hidden = false;
    setMode(mode);
    focusEl($("#in-server"));
  }
  function startApp() {
    $("#login").hidden = true; $("#app").hidden = false;
    tick();
    const info = S.acct.info || {};
    if (info.exp) {
      const days = Math.ceil((+info.exp * 1000 - Date.now()) / 864e5);
      $("#exp").textContent = days >= 0 ? "باقي " + days + " يوم في الاشتراك" : "الاشتراك منتهي";
    } else $("#exp").textContent = "";
    setView("live", true);
  }

  let lastBack = 0;
  window.FX = {
    back() {
      if (!$("#loader").hidden) return true;
      if (!$("#login").hidden) return false;
      const z = zoneOf(document.activeElement);
      if (S.detail) { const it = S.detail.item; S.detail = null; setView(S.view, false).then(() => focusZone("items") || focusZone("cats")); return true; }
      if (z === "items" || z === "eps" || z === "seasons" || z === "search" || z === "settings") {
        if ($('[data-zone="cats"]')) { focusZone("cats"); return true; }
        focusZone("nav"); return true;
      }
      if (z === "cats") { focusZone("nav"); return true; }
      if (S.view !== "live") { setView("live", false).then(() => focusZone("nav")); return true; }
      if (Date.now() - lastBack < 2200) return false;
      lastBack = Date.now(); toast("اضغط رجوع مرة تانية للخروج"); return true;
    },
    onResume() {
      readPosition();
      if (S.view === "favs" && !S.detail && !$("#app").hidden) {
        const z = zoneOf(document.activeElement); renderFavs(); if (z === "items") focusZone("items");
      }
      if (S.detail) { const a = document.activeElement, i = a && a.dataset.i; renderEpisodes(); const el = $('[data-act="ep"][data-i="' + i + '"]'); if (el) focusEl(el); }
    }
  };

  if (N && N.setPref) N.setPref("ua", store.get("fx.ua", ""));
  if (S.acct) startApp(); else showLogin();
})();
