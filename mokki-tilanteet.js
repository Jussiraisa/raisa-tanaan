/* Mökki – valotilanteet (tilannekortit). Käytössä: mokki-ohjaus.html (Valot-osio) ja mokki-pohjakuva.html (Valot huoneittain -kortti).
   Kortti → POST /scene {name}; aktiivista korttia painettaessa uudelleen → POST /scene {name, off:true} (sammuttaa vain tilanteen omat valot). Kortti vaihtaa tilaa heti (optimistinen), palvelin vahvistaa. Jos palvelimella ei vielä ole tilannetta (vanha julkaisu), sama taulukko ajetaan laite kerrallaan POST /shelly/set.
   Sähköauton latausreleitä (841fe8817aac) ei koskaan ohjata. Aktiivinen tilanne päätellään laitteiden nykytilasta. */
(function () {
  "use strict";
  var WORKER = "https://mokki-proxy.jussi-raisa.workers.dev";
  var EV = "841fe8817aac";
  var IMG = "mokki-tilanteet/";

  // Laitteet: nimi → id, kanava, tyyppi. uncal = kalibroimaton himmennin (oletus varmuuskopiosta; live-tila päivittää).
  var DEV = {
    "Eteinen":       { id: "fce8c0cc4010", ch: 0, kind: "light", uncal: true },
    "Ruokapöytä":    { id: "fce8c0cc4010", ch: 1, kind: "light" },
    "WC peili":      { id: "2cbcbba77ee0", ch: 0, kind: "light", uncal: true },
    "2) sauna":      { id: "2cbcbba77ee0", ch: 1, kind: "light" },
    "Keittiö":       { id: "08f9e0e4be14", ch: 0, kind: "light" },
    "2)pukuhuone":   { id: "08f9e0e4be14", ch: 1, kind: "light" },
    "Makuusoppi":    { id: "08f9e0e4b558", ch: 0, kind: "light", uncal: true },
    "Varastosoppi":  { id: "08f9e0e4b558", ch: 1, kind: "light", uncal: true },
    "Parvi valot":   { id: "08f9e0e4c028", ch: 0, kind: "light", uncal: true },
    "Parvi oikea":   { id: "08f9e0e4c028", ch: 1, kind: "light", uncal: true },
    "Seinävalot":    { id: "2cbcbb9f3f6c", ch: 0, kind: "light" },
    "Olohuone valo": { id: "2cbcbb9f3f6c", ch: 1, kind: "light" },
    "Ulkovalot":     { id: "34987a496fc8", ch: 0, kind: "light", out: true },
    "Pihavalot":     { id: "841fe898cd14", ch: 2, kind: "switch", out: true },
    "Iltavalot":     { id: "441793a9c664", ch: 0, kind: "switch" },
    "Rappuset":      { id: "98cdac1fb2dd", ch: 0, kind: "switch", out: true, gen1: true },
    "Ranta":         { id: "98cdac1fac17", ch: 0, kind: "switch", out: true, gen1: true }
  };
  var ORDER = Object.keys(DEV);
  var INDOOR = ["Keittiö", "Ruokapöytä", "Olohuone valo", "Seinävalot", "Iltavalot", "Eteinen", "WC peili", "2) sauna", "2)pukuhuone", "Makuusoppi", "Varastosoppi", "Parvi valot", "Parvi oikea"];

  // Sama taulukko kuin workerin scenes.js (valotilanteet). Arvo: 1..100 = himmennin %, true = päälle,
  // {b|on, dark:true} = vain pimeällä (muuten jätetään ennalleen). keep = ei kosketa. Muut = pois.
  var SIT = [
    { key: "Kirkas", scene: "Kirkas", name: "Kirkas", desc: "Kaikki käyttövalot täysille", img: "kirkas",
      want: { "Keittiö": 100, "Ruokapöytä": 100, "Olohuone valo": 100, "Seinävalot": 100, "Eteinen": true, "WC peili": true, "Makuusoppi": true, "Parvi valot": true, "Parvi oikea": true, "2)pukuhuone": 100, "2) sauna": 100 } },
    { key: "Iltatunnelma", scene: "Iltatunnelma", name: "Iltatunnelma", desc: "Matala, lämmin ja kerroksellinen valo", img: "iltatunnelma",
      want: { "Iltavalot": true, "Ruokapöytä": 35, "Seinävalot": 15, "Olohuone valo": 10, "Keittiö": 12, "Eteinen": 20, "WC peili": 25, "Ulkovalot": { b: 30, dark: true }, "Rappuset": { on: true, dark: true } } },
    { key: "Sauna", scene: "Sauna", name: "Sauna", desc: "Sauna ja pukuhuone pehmeästi, polku rantaan", img: "sauna",
      want: { "2) sauna": 40, "2)pukuhuone": 30, "WC peili": 25, "Eteinen": 20, "Ulkovalot": { b: 30, dark: true }, "Rappuset": { on: true, dark: true }, "Ranta": { on: true, dark: true } },
      keep: ["Keittiö", "Ruokapöytä", "Olohuone valo", "Seinävalot", "Iltavalot", "Makuusoppi", "Varastosoppi", "Parvi valot", "Parvi oikea"] },
    { key: "Yö", scene: "Yö", name: "Yö", desc: "Kaikki pois, myös ulkovalot. WC:n yövalo 10 %", img: "yo",
      want: { "WC peili": 10 } },
    { key: "Ulkona", scene: "Ulkona", name: "Ulkona", desc: "Terassi, piha, rappuset ja ranta", img: "ulkona",
      want: { "Ulkovalot": { b: 70, dark: true }, "Pihavalot": { on: true, dark: true }, "Rappuset": { on: true, dark: true }, "Ranta": { on: true, dark: true } }, keep: INDOOR },
    { key: "Pois", scene: "Valot pois", name: "Kaikki pois", desc: "Sammuttaa kaikki valot", img: "pois", want: {}, allOff: true }
  ];

  // ---- aurinko (sama NOAA-likiarvo kuin workerissa), Kuopio 62.8924 N 27.6782 E; pimeää = auringonlasku −30 min … nousu +30 min
  function sunTimes(date) {
    var rad = Math.PI / 180, lat = 62.8924, lon = 27.6782;
    var d0 = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    var n = (d0 - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86400000 + 1;
    var g = (2 * Math.PI / 365) * (n - 1 + 0.5);
    var eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
    var decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
    var cosH = (Math.cos(90.833 * rad) - Math.sin(lat * rad) * Math.sin(decl)) / (Math.cos(lat * rad) * Math.cos(decl));
    if (cosH > 1) return { polar: "night" }; if (cosH < -1) return { polar: "day" };
    var ha = Math.acos(cosH) / rad;
    return { sunrise: d0 + (720 - 4 * (lon + ha) - eqt) * 60000, sunset: d0 + (720 - 4 * (lon - ha) - eqt) * 60000 };
  }
  function isDark(now) {
    now = now || new Date();
    var p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki", year: "numeric", month: "2-digit", day: "2-digit" }).format(now).split("-").map(Number);
    var s = sunTimes(new Date(Date.UTC(p[0], p[1] - 1, p[2], 12)));
    if (s.polar) return s.polar === "night";
    var t = now.getTime(), m = 30 * 60000;
    return t < s.sunrise + m || t >= s.sunset - m;
  }
  function hkiHour() { return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Helsinki", hour: "2-digit", hourCycle: "h23" }).format(new Date())) % 24; }

  // ---- istunto ja kutsut
  function sess() {
    var raw = null;
    try { raw = localStorage.getItem("mokkiSession") || sessionStorage.getItem("mokkiSession"); } catch (e) {}
    try { var o = JSON.parse(raw); if (!o || !o.token || !(Number(o.exp) > Date.now() + 5000)) return null; return o; } catch (e) { return null; }
  }
  function api(path, body) {
    var s = sess();
    if (!s) return Promise.reject(Object.assign(new Error("kirjautuminen vaaditaan"), { status: 401 }));
    var opts = { method: body ? "POST" : "GET", mode: "cors", cache: "no-store", headers: { "Authorization": "Bearer " + s.token } };
    if (body) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body); }
    return fetch(WORKER + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok || (j && j.error)) { var e = new Error((j && j.error) || ("HTTP " + r.status)); e.status = r.status; throw e; }
        return j;
      });
    });
  }
  var _last = 0;
  function pace() { var w = Math.max(0, 1100 - (Date.now() - _last)); return new Promise(function (r) { setTimeout(function () { _last = Date.now(); r(); }, w); }); }

  // ---- tila
  var STATE = null; // { devs: {name: {on, b, uncal, known}}, mode }
  var MODE = null;
  function parse(payload) {
    var root = payload && payload.data ? payload.data : payload;
    var map = (root && root.devices_status) || {};
    var devs = {};
    ORDER.forEach(function (n) {
      var d = DEV[n], st = map[d.id], c = null;
      if (st) {
        c = st[(d.kind === "switch" ? "switch:" : "light:") + d.ch] || st[(d.kind === "switch" ? "light:" : "switch:") + d.ch];
        if (!c && Array.isArray(st.relays) && st.relays[d.ch]) c = { output: st.relays[d.ch].ison };
      }
      if (!c) { devs[n] = { known: false, on: null, b: null, uncal: !!d.uncal }; return; }
      devs[n] = { known: true, on: !!c.output, b: c.brightness != null ? Math.round(Number(c.brightness)) : null,
        uncal: Array.isArray(c.flags) ? c.flags.indexOf("uncalibrated") >= 0 : !!d.uncal };
    });
    return { devs: devs };
  }
  function demoState() { // pohjakuvan esittelytila: ei komentoja, tila keksitty
    var devs = {}; ORDER.forEach(function (n) { devs[n] = { known: true, on: false, b: DEV[n].kind === "light" ? 30 : null, uncal: !!DEV[n].uncal }; });
    devs["Seinävalot"].on = true; devs["Seinävalot"].b = 15; devs["Ruokapöytä"].on = true; devs["Ruokapöytä"].b = 35;
    devs["Keittiö"].on = true; devs["Keittiö"].b = 12; devs["Olohuone valo"].on = true; devs["Olohuone valo"].b = 10; devs["Iltavalot"].on = true;
    return { devs: devs };
  }
  function isDemo() { return /mokki-pohjakuva/.test(location.pathname) && !sess() && /Esittely/.test((document.getElementById("modeNote") || {}).textContent || ""); }

  // ---- tavoitetila tilanteelle (fallback ja tunnistus)
  function target(s, st, dark) {
    var t = {}, notes = [];
    ORDER.forEach(function (n) {
      if (s.keep && s.keep.indexOf(n) >= 0) return;
      var d = DEV[n], cur = st.devs[n], w = s.want[n];
      var on = false, b = null, skip = false;
      if (w === true) on = true;
      else if (typeof w === "number") { on = true; b = w; }
      else if (w && typeof w === "object") { on = w.on !== false; b = w.b != null ? w.b : null; if (w.dark && !dark) skip = true; }
      if (skip) return; // valoisaa: ulkovalo jätetään ennalleen
      if (on && d.kind === "light" && b != null && cur && cur.uncal) { on = false; b = null; notes.push(n + " ei ole kalibroitu → himmeää tasoa ei voi asettaa, jätetään pois"); }
      if (d.kind !== "light") b = null;
      t[n] = { on: on, b: b };
    });
    // Kotona-tilassa klo 22–07 WC peili jää yövaloksi 10 %:iin, jos se sammutettaisiin (kuten "Sammuta kaikki valot")
    var h = hkiHour();
    if (t["WC peili"] && !t["WC peili"].on && MODE === "home" && (h >= 22 || h < 7)) {
      if (st.devs["WC peili"] && !st.devs["WC peili"].uncal) { t["WC peili"] = { on: true, b: 10 }; notes.push("WC peili jää yövaloksi 10 %"); }
    }
    return { t: t, notes: notes };
  }
  function matches(cur, tg) {
    if (!cur || !cur.known) return null; // tuntematon (esim. Ranta/Rappuset ennen palvelinpäivitystä)
    if (!!cur.on !== !!tg.on) return false;
    if (tg.on && tg.b != null && cur.b != null && !cur.uncal && Math.abs(cur.b - tg.b) > 8) return false;
    return true;
  }
  function detect(st) {
    if (!st) return null;
    var dark = isDark(), best = null;
    var anyOn = ORDER.some(function (n) { return st.devs[n] && st.devs[n].known && st.devs[n].on; });
    SIT.forEach(function (s) {
      var tg = target(s, st, dark).t, ok = 0, bad = 0, unk = 0;
      Object.keys(tg).forEach(function (n) { var m = matches(st.devs[n], tg[n]); if (m === null) unk++; else if (m) ok++; else bad++; });
      if (s.allOff && anyOn) {
        // "Kaikki pois" voi jättää WC:n yövalon: hyväksy WC päällä ≤ 15 %
        var wc = st.devs["WC peili"];
        if (bad === 1 && tg["WC peili"] && !tg["WC peili"].on && wc && wc.on && wc.b != null && wc.b <= 15) { bad = 0; ok++; }
      }
      if (s.key === "Yö") {
        var wc2 = st.devs["WC peili"];
        if (!anyOn) bad = 99; // kaikki pimeänä = "Kaikki pois", ei "Yö"
        if (bad === 1 && tg["WC peili"] && wc2 && wc2.uncal) { /* WC pois, koska ei kalibroitu */ }
      }
      var total = ok + bad;
      var score = total ? ok / total : 0;
      var cand = { key: s.key, score: score, bad: bad, ok: ok };
      if (!best || cand.bad < best.bad || (cand.bad === best.bad && cand.score > best.score)) best = cand;
    });
    if (!best) return null;
    if (best.bad === 0) return { key: best.key, exact: true };
    if (best.bad <= 2 && best.score >= 0.85) return { key: best.key, exact: false };
    return null;
  }

  // ---- UI
  var roots = [];
  var busy = null, pendingKey = null, lastRun = null, workerScenes = null;
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  function build(root) {
    root.classList.add("vt-root");
    root.innerHTML = "";
    var head = el("div", "vt-head", '<div class="vt-title">Valotilanteet</div><div class="vt-active" aria-live="polite">—</div>');
    root.appendChild(head);
    var grid = el("div", "vt-grid");
    grid.setAttribute("role", "group"); grid.setAttribute("aria-label", "Valotilanteet");
    SIT.forEach(function (s) {
      var b = el("button", "vt-card");
      b.type = "button"; b.setAttribute("data-vt", s.key); b.setAttribute("aria-pressed", "false");
      b.innerHTML = '<span class="vt-img"><img src="' + IMG + s.img + '.webp" alt="" loading="lazy" decoding="async" width="600" height="375"></span>' +
        '<span class="vt-shade"></span>' +
        '<span class="vt-txt"><span class="vt-name">' + esc(s.name) + '</span><span class="vt-desc">' + esc(s.desc) + '</span></span>' +
        '<span class="vt-badge" aria-hidden="true">✓</span><span class="vt-offhint" aria-hidden="true">Päällä · sammuta</span><span class="vt-prog" aria-hidden="true"><i></i></span>';
      b.addEventListener("click", function () { run(s); });
      grid.appendChild(b);
    });
    root.appendChild(grid);
    var status = el("div", "vt-status", "Valitse tilanne. Aktiivisen tilanteen sammutat napauttamalla sitä uudelleen.");
    status.setAttribute("aria-live", "polite");
    root.appendChild(status);
    roots.push({ root: root, status: status, active: head.querySelector(".vt-active") });
    paint();
  }
  function setStatus(txt, kind) { roots.forEach(function (r) { r.status.textContent = txt; r.status.className = "vt-status" + (kind ? " " + kind : ""); }); }
  function paint() {
    var det = detect(STATE);
    roots.forEach(function (r) {
      Array.prototype.forEach.call(r.root.querySelectorAll(".vt-card"), function (c) {
        var k = c.getAttribute("data-vt");
        var act = !!det && det.key === k;
        c.classList.toggle("active", act && det.exact);
        c.classList.toggle("near", act && !det.exact);
        c.classList.toggle("pending", pendingKey === k);
        c.classList.toggle("fail", !!(lastRun && lastRun.key === k && lastRun.fail));
        c.setAttribute("aria-pressed", act ? "true" : "false");
        c.disabled = !!busy && pendingKey !== k;
      });
      var s = det && SIT.filter(function (x) { return x.key === det.key; })[0];
      r.active.textContent = pendingKey ? "Asetetaan…" : s ? (det.exact ? "Nyt: " : "Lähes: ") + s.name : (STATE ? "Oma asetus" : "—");
      r.active.className = "vt-active" + (s ? " on" : "");
    });
  }

  function refresh() {
    if (isDemo()) { STATE = demoState(); paint(); return Promise.resolve(); }
    if (!sess()) { paint(); return Promise.resolve(); }
    return api("/shelly/status").then(function (p) { STATE = parse(p); paint(); }).catch(function () {});
  }
  function loadMode() { if (!sess()) return Promise.resolve(); return api("/presence").then(function (r) { MODE = r && r.mode; }).catch(function () {}); }
  function loadScenes() { if (!sess()) return Promise.resolve(); return api("/scene").then(function (r) { workerScenes = (r && r.scenes) || null; }).catch(function () { workerScenes = null; }); }

  function runFallback(s) {
    var dark = isDark();
    var tg = target(s, STATE || { devs: {} }, dark);
    var jobs = [], lastId = null;
    return loadMode().then(function () {
      tg = target(s, STATE || { devs: {} }, dark);
      ORDER.forEach(function (n) {
        var d = DEV[n]; if (d.id === EV) return;
        var t = tg.t[n]; if (!t) return;
        var cur = STATE && STATE.devs[n];
        if (t.on && d.out && !dark) return;
        if (cur && cur.known && !!cur.on === !!t.on && (!t.on || t.b == null || cur.b == null || cur.uncal || Math.abs(cur.b - t.b) <= 2)) return;
        if (cur && !cur.known && d.gen1) { /* tila tuntematon → lähetetään silti */ }
        var body = { id: d.id, channel: d.ch, on: !!t.on };
        if (t.on && t.b != null && d.kind === "light") body.brightness = t.b;
        jobs.push({ n: n, d: d, body: body });
      });
      var fails = [], notYet = [], done = 0, q = Promise.resolve();
      jobs.forEach(function (j) {
        q = q.then(pace).then(function () {
          if (lastId === j.d.id) return new Promise(function (r) { setTimeout(r, 1500); });
        }).then(function () { lastId = j.d.id; return api("/shelly/set", j.body); })
          .then(function () { done++; })
          .catch(function (e) {
            var m = String((e && e.message) || "");
            if (j.d.gen1 && (e.status === 400 || e.status === 403 || /allow|bad device/i.test(m))) notYet.push(j.n);
            else fails.push(j.n);
          });
      });
      return q.then(function () { return { sent: done, failed: fails.length, bad: fails, notYet: notYet, notes: tg.notes, fallback: true }; });
    });
  }

  function snapshot() { return STATE ? JSON.parse(JSON.stringify(STATE)) : null; }
  // optimistinen tila: kortti vaihtuu heti; palvelin vahvistaa (epäonnistuessa palautetaan oikea tila luvusta)
  function applyOptimistic(s, turnOff, dark) {
    if (!STATE) return;
    var tg = target(s, STATE, dark).t;
    Object.keys(tg).forEach(function (n) {
      var d = STATE.devs[n]; if (!d || !d.known) return;
      if (turnOff) { if (tg[n].on) d.on = false; return; }
      d.on = !!tg[n].on;
      if (tg[n].on && tg[n].b != null && !d.uncal) d.b = tg[n].b;
    });
  }

  function run(s) {
    if (busy) return;
    if (isDemo()) { setStatus(s.name + ": esittelytila – komentoja ei lähetetä."); return; }
    if (!sess()) { setStatus("Kirjaudu ensin, niin voit valita tilanteen.", "err"); return; }
    var det0 = detect(STATE);
    var turnOff = !!(det0 && det0.exact && det0.key === s.key && !s.allOff);
    busy = s.key; pendingKey = s.key; lastRun = null;
    var prev = snapshot(), dark = isDark();
    applyOptimistic(s, turnOff, dark);
    paint();
    var t0 = Date.now();
    setStatus(s.name + (turnOff ? ": sammutetaan…" : ": ohjataan valoja…"));
    var tick = setInterval(function () {
      setStatus(s.name + (turnOff ? ": sammutetaan… " : ": ohjataan valoja… ") + Math.round((Date.now() - t0) / 1000) + " s");
      roots.forEach(function (r) { var p = r.root.querySelector('.vt-card[data-vt="' + s.key + '"] .vt-prog i'); if (p) p.style.width = Math.min(92, (Date.now() - t0) / 60) + "%"; });
    }, 400);
    var body = { name: s.scene }; if (turnOff) body.off = true;
    api("/scene", body).then(function (r) {
      if (turnOff && r.off !== true) { var e0 = new Error("palvelin ei tue sammutusta"); e0.status = 501; throw e0; }
      var bad = (r.results || []).filter(function (x) { return x.ok === false; }).map(function (x) { return x.name; });
      return { sent: r.sent || 0, skipped: r.skipped || 0, failed: r.failed || bad.length, bad: bad, notes: r.notes || [], ms: r.ms };
    }).catch(function (e) {
      if (!turnOff && /bad scene/i.test(String(e.message || ""))) return runFallback(s);
      throw e;
    }).then(function (r) {
      var secs = Math.round((Date.now() - t0) / 100) / 10;
      var msg = s.name + (turnOff ? " sammutettu" : "") + ": " + (r.failed ? "⚠ " + r.failed + " ei onnistunut (" + r.bad.join(", ") + ")" : "✓ valmis") +
        " · " + r.sent + " muutettu" + (r.skipped != null ? ", " + r.skipped + " jo valmiina" : "") + " · " + secs + " s";
      if (r.notYet && r.notYet.length) msg += " · " + r.notYet.join(" ja ") + " ei vielä käytössä palvelimella";
      if (r.notes && r.notes.length) msg += " · " + r.notes.join(" · ");
      lastRun = { key: s.key, fail: !!r.failed };
      setStatus(msg, r.failed ? "err" : "ok");
      // palvelin on jo lukenut tilan takaisin: onnistuessa pidetään optimistinen tila ja luetaan oikea tila hetken päästä; virheessä heti
      if (r.failed || r.fallback) return refresh();
      setTimeout(function () { if (!busy) refresh(); }, 3000);
    }).catch(function (e) {
      var m = String((e && e.message) || e);
      lastRun = { key: s.key, fail: true };
      if (prev) STATE = prev;
      setStatus(s.name + ": " + (m === "429" || /429/.test(m) ? "Shelly-pilven rajoitus, odota hetki" : m), "err");
      return refresh();
    }).then(function () {
      clearInterval(tick);
      busy = null; pendingKey = null; paint();
      roots.forEach(function (r) { Array.prototype.forEach.call(r.root.querySelectorAll(".vt-prog i"), function (i) { i.style.width = ""; }); });
    });
  }

  function init() {
    var nodes = document.querySelectorAll("[data-valotilanteet]");
    if (!nodes.length) return;
    Array.prototype.forEach.call(nodes, build);
    loadMode(); loadScenes(); refresh();
    setInterval(function () { if (!document.hidden && !busy) refresh(); }, 15000);
    document.addEventListener("visibilitychange", function () { if (!document.hidden && !busy) refresh(); });
    // pohjakuvan esittelytila käynnistyy napista → päivitä tila sen jälkeen
    var db = document.getElementById("demoBtn"); if (db) db.addEventListener("click", function () { setTimeout(refresh, 300); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
  window.MokkiTilanteet = { refresh: refresh, detect: function () { return detect(STATE); }, situations: SIT, _setState: function (p, mode) { STATE = parse(p); if (mode !== undefined) MODE = mode; paint(); }, _parse: parse, isDark: isDark };
})();
