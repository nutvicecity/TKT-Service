/**
 * TKT Infra — ตัวควบคุมหน้าแดชบอร์ด (สลับหน้า, แผนที่หลัก, การ์ดสรุป, ตาราง)
 */
(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (n, d = 0) => Number(n).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", minimumFractionDigits: d, maximumFractionDigits: d });
  const hhmm = d => d.toLocaleTimeString("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" });
  const ago = d => { const s = (Date.now() - new Date(d)) / 1000; return s < 60 ? "เมื่อสักครู่" : s < 3600 ? `${Math.floor(s / 60)} นาทีที่แล้ว` : s < 86400 ? `${Math.floor(s / 3600)} ชม.ที่แล้ว` : `${Math.floor(s / 86400)} วันที่แล้ว`; };
  const C = TKT.config;
  TKT.toast = msg => {
    const t = document.createElement("div"); t.className = "toast"; t.textContent = msg;
    $("toasts").appendChild(t); setTimeout(() => t.remove(), 4200);
  };
  const woLatLng = w => (w.lat != null && w.lng != null) ? [w.lat, w.lng] : null;

  // ---------- ที่เก็บข้อมูลในเครื่อง (ใบงาน / โครงการ) — เริ่มว่าง ----------
  const WO_KEY = "tkt.infra.wo.v1", PJ_KEY = "tkt.infra.pj.v1", BASE_KEY = "tkt.infra.basemap.v1", THEME_KEY = "tkt.infra.theme.v1";
  const readJSON = (k, fb) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? fb : v; } catch (e) { return fb; } };
  const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { TKT.toast("บันทึกในเครื่องไม่ได้ (พื้นที่เก็บข้อมูลเต็ม/โหมดส่วนตัว)"); return false; } };
  TKT.workOrders = readJSON(WO_KEY, []);
  TKT.projects = readJSON(PJ_KEY, []);
  const saveWO = () => writeJSON(WO_KEY, TKT.workOrders);
  const savePJ = () => writeJSON(PJ_KEY, TKT.projects);
  const parseLatLng = s => { const m = String(s || "").match(/(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)/); if (!m) return null; const a = +m[1], b = +m[2]; return Math.abs(a) <= 90 && Math.abs(b) <= 180 ? [a, b] : null; };


  const state = {
    view: "overview",
    types: new Set(Object.keys(TKT.roadTypes)),
    localOnly: true,
    lightSt: new Set(Object.keys(TKT.lightStatus)),
    showRoads: true, showLights: true, showWO: true,
    ltFilter: "all",
    baseKey: null
  };

  // ===========================================================================
  // ธีม สว่าง / มืด / ตามเครื่อง
  // ===========================================================================
  const themePref = () => { const p = localStorage.getItem(THEME_KEY); return p === "light" || p === "auto" || p === "dark" ? p : "ember"; };
  const themeNow = pref => pref === "auto" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : pref;
  function applyTheme(pref, fromUser) {
    const th = themeNow(pref);
    document.documentElement.dataset.theme = th;
    const mt = document.querySelector('meta[name="theme-color"]'); if (mt) mt.content = th === "light" ? "#EEF2F8" : th === "ember" ? "#0E0F10" : "#060a14";
    document.querySelectorAll("#themeSeg button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.themePref === pref)));
    if (typeof setBaseForTheme === "function") setBaseForTheme(th, fromUser);
    if (typeof drawRoads === "function" && map) { drawRoads(); drawLights(); }
  }
  document.querySelectorAll("#themeSeg button").forEach(b => b.addEventListener("click", () => {
    try { localStorage.setItem(THEME_KEY, b.dataset.themePref); } catch (e) { /* ignore */ }
    applyTheme(b.dataset.themePref, true);
  }));
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => { if (themePref() === "auto") applyTheme("auto", true); });

  // ===========================================================================
  // แผนที่หลัก (ใช้ร่วมระหว่าง "ศูนย์ควบคุม" และ "แผนที่ GIS" โดยย้าย element ไปวางในช่องของหน้านั้น)
  // ===========================================================================
  let map, layers = {}, badgeEl;
  const baseGroups = {};
  const THEME_MAPS = ["dark", "light", "street"];
  function setBaseForTheme(th, fromUser) {
    if (!map || !baseGroups.dark) return;
    const saved = localStorage.getItem(BASE_KEY);
    if (saved && baseGroups[saved] && !THEME_MAPS.includes(saved)) return;   // ผู้ใช้เลือกดาวเทียมไว้ → คงไว้
    const want = TKT.themeBase[th] || "dark";
    if (state.baseKey === want || !fromUser && state.baseKey && !THEME_MAPS.includes(state.baseKey)) return;
    if (state.baseKey && baseGroups[state.baseKey]) map.removeLayer(baseGroups[state.baseKey]);
    baseGroups[want].addTo(map); state.baseKey = want;
  }
  function initMap() {
    const el = document.createElement("div"); el.id = "map"; $("slotOverview").appendChild(el);
    map = L.map(el, { zoomControl: false, preferCanvas: true }).setView(C.center, C.zoom);
    L.control.zoom({ position: "bottomleft" }).addTo(map);
    const base = {};
    Object.entries(TKT.baseMaps).forEach(([k, b]) => { base[b.label] = baseGroups[k] = L.layerGroup(b.layers.map(([u, o]) => L.tileLayer(u, o))); });
    const saved = localStorage.getItem(BASE_KEY);
    state.baseKey = baseGroups[saved] && !THEME_MAPS.includes(saved) ? saved : TKT.themeBase[document.documentElement.dataset.theme] || "dark";
    baseGroups[state.baseKey].addTo(map);
    map.on("baselayerchange", e => {
      const k = Object.keys(TKT.baseMaps).find(x => TKT.baseMaps[x].label === e.name);
      if (!k) return;
      state.baseKey = k;
      // แผนที่ที่เป็นของธีม (มืด/เทาอ่อน/ถนน) ไม่จำ — ให้ตามธีมต่อ · ดาวเทียมจำไว้
      try { THEME_MAPS.includes(k) ? localStorage.removeItem(BASE_KEY) : localStorage.setItem(BASE_KEY, k); } catch (err) { /* ignore */ }
    });
    layers.roads = L.layerGroup().addTo(map);
    layers.lights = L.layerGroup().addTo(map);
    layers.wo = L.layerGroup().addTo(map);
    L.control.layers(base, { "ถนน": layers.roads, "หลอดไฟ": layers.lights, "จุดแจ้งซ่อม": layers.wo }, { position: "topright", collapsed: true }).addTo(map);

    const legend = L.control({ position: "topleft" });
    legend.onAdd = () => {
      const d = L.DomUtil.create("div", "map-legend");
      d.innerHTML = `<b>ประเภทถนน</b>` + Object.values(TKT.roadTypes).map(t => `<div><span class="sw ${t.id}" style="--c:${t.color}"></span>${t.label}</div>`).join("") +
        `<b>สถานะหลอดไฟ</b><div><span class="lg-dot" style="background:#FFE9A8;box-shadow:0 0 8px #FFE29A"></span>ปกติ (ติดอยู่)</div>` +
        Object.entries(TKT.lightStatus).filter(([k]) => k !== "ok").map(([, s]) => `<div><span class="lg-dot" style="background:${s.color}"></span>${s.label}</div>`).join("");
      L.DomEvent.disableClickPropagation(d);
      return d;
    };
    legend.addTo(map);
    const badge = L.control({ position: "bottomright" });
    badge.onAdd = () => (badgeEl = L.DomUtil.create("div", "map-badge"));
    badge.addTo(map);
  }

  function moveMap(slotId) {
    const el = $("map");
    if (el.parentElement.id !== slotId) $(slotId).appendChild(el);
    setTimeout(() => map.invalidateSize(), 30);
  }

  const roadFilter = r => state.types.has(r.type) && (!state.localOnly || r.owner === "local");
  function drawRoads() { if (state.showRoads) TKT.Roads.draw(layers.roads, roadFilter, openRoad); else layers.roads.clearLayers(); }
  function drawLights() { if (state.showLights) TKT.Lights.draw(layers.lights, l => state.lightSt.has(l.status), openLight); else layers.lights.clearLayers(); }
  function drawWO() {
    layers.wo.clearLayers();
    if (!state.showWO) return;
    TKT.workOrders.filter(w => w.status !== "done" && woLatLng(w)).forEach(w => {
      const cat = TKT.woCats[w.cat] || TKT.woCats.road;
      L.marker(woLatLng(w), { icon: L.divIcon({ className: "", html: `<div class="wo-pin"><i class="fas ${cat.icon}"></i></div>`, iconSize: [28, 28], iconAnchor: [14, 28] }) })
        .addTo(layers.wo).bindPopup(`<div class="pop"><h3><i class="fas ${cat.icon}" style="color:#9C8CFF"></i>${esc(w.title)}</h3>
          <dl><dt>เลขที่</dt><dd>${esc(w.id)}</dd><dt>สถานะ</dt><dd>${TKT.woStatus[w.status].label}</dd><dt>แหล่งที่มา</dt><dd>${(TKT.woSources[w.source] || TKT.woSources.staff).label}</dd>
          <dt>พื้นที่</dt><dd>${esc(w.zone || "-")}</dd><dt>ผู้รับผิดชอบ</dt><dd>${esc(w.team || "-")}</dd><dt>แจ้งเมื่อ</dt><dd>${ago(w.at)}</dd></dl></div>`);
    });
  }
  function updateBadge() {
    if (!badgeEl) return;
    const c = TKT.Lights.counts();
    badgeEl.innerHTML = `<i class="fas fa-circle-nodes"></i> ถนน <b>${fmt(TKT.Roads.all().filter(roadFilter).length)}</b> เส้น · ไฟ <b>${fmt(c.total)}</b> ดวง · ติดอยู่ <b>${fmt(c.lit)}</b>`;
  }

  // ---------- Popup ถนน ----------
  function openRoad(r, latlng) {
    const t = TKT.roadTypes[r.type] || TKT.roadTypes.unknown;
    const editable = r.src !== "survey";
    const opts = (src, sel) => Object.entries(src).map(([k, v]) => `<option value="${k}"${k === sel ? " selected" : ""}>${v.label}</option>`).join("");
    L.popup().setLatLng(latlng).setContent(`<div class="pop">
      <h3><span class="sw ${t.id}" style="--c:${t.color}"></span>${esc(r.name || "ถนนไม่มีชื่อ")}</h3>
      <dl>
        <dt>ชนิดผิว</dt><dd><b>${t.label}</b> ${r.src === "estimate" ? '<span class="tag"><i class="fas fa-circle-question"></i> ประมาณการ</span>' : ""}</dd>
        <dt>ประเภท</dt><dd>${TKT.Roads.HW_LABEL[r.highway] || (r.highway === "surveyed" ? "สำรวจภาคสนาม" : "-")}</dd>
        <dt>ผู้รับผิดชอบ</dt><dd>${r.owner === "doh" ? "กรมทางหลวง / ทางหลวงชนบท" : "เทศบาลตำบลท่าคันโท"}</dd>
        <dt>ความยาว</dt><dd>${fmt(r.lengthM)} ม.</dd>
        <dt>สภาพ</dt><dd>${r.condition ? TKT.roadConditions[r.condition].label : "ยังไม่ประเมิน"}</dd>
        <dt>แหล่งข้อมูล</dt><dd>${TKT.Roads.SRC_LABEL[r.src]}</dd>
      </dl>
      ${editable ? `<div class="row">
        <select data-rf="type" aria-label="ชนิดผิว">${opts(Object.fromEntries(Object.entries(TKT.roadTypes).filter(([k]) => k !== "unknown")), r.type)}</select>
        <select data-rf="condition" aria-label="สภาพ"><option value="">สภาพ: ไม่ระบุ</option>${opts(TKT.roadConditions, r.condition)}</select>
        <button class="btn sm primary" data-ract="save" data-id="${r.id}"><i class="fas fa-check"></i> ยืนยัน</button>
      </div>` : ""}</div>`).openOn(map);
  }

  // ---------- Popup หลอดไฟ ----------
  function lightHtml(l) {
    const s = TKT.lightStatus[l.status] || TKT.lightStatus.unmonitored, lvl = TKT.Lights.levelOf(l);
    const mon = l.status !== "unmonitored";
    return `<div class="pop" data-light="${esc(l.id)}">
      <h3><i class="fas fa-lightbulb" style="color:${lvl > 0 ? "#FFD25E" : "#8B95A7"}"></i>${esc(l.id)} <span class="tag">สำรวจ GPS</span></h3>
      <dl>
        <dt>สถานะ</dt><dd><span class="st" style="--c:${s.color}"><i class="fas ${s.icon}"></i>${s.label}</span>${l.reason ? ` · ${esc(l.reason)}` : ""}</dd>
        ${mon ? `<dt>ขณะนี้</dt><dd>${lvl > 0 ? `ติด ${Math.round(lvl * 100)}%` : "ดับ/ปิด"}</dd>` : ""}
        <dt>ถนน</dt><dd>${esc(l.road)}${l.zone && l.zone !== "-" ? ` (${esc(l.zone)})` : ""}</dd>
        <dt>โคม</dt><dd>LED ${Number(l.watt) || 0}W${l.burnH != null ? ` · ใช้งาน ${fmt(l.burnH)} ชม.` : ""}</dd>
        ${l.rssi != null ? `<dt>สัญญาณ</dt><dd>LoRaWAN ${l.rssi} dBm${l.lastSeen ? ` · ${ago(l.lastSeen)}` : ""}</dd>` : ""}
        ${l.note ? `<dt>หมายเหตุ</dt><dd>${esc(l.note)}</dd>` : ""}
        <dt>พิกัด</dt><dd>${l.lat.toFixed(5)}, ${l.lng.toFixed(5)}</dd>
      </dl>
      <div class="row">
        <button class="btn sm primary" data-lact="wo" data-id="${esc(l.id)}"><i class="fas fa-screwdriver-wrench"></i> สร้างใบงาน</button>
      </div></div>`;
  }
  let lightPopup = null;
  function openLight(l, latlng) {
    lightPopup = L.popup().setLatLng(latlng || [l.lat, l.lng]).setContent(lightHtml(l)).openOn(map);
  }
  function focusLight(id) {
    const l = TKT.Lights.get(id); if (!l) return;
    if (state.view !== "map" && state.view !== "overview") go("map");
    map.setView([l.lat, l.lng], 18); openLight(l);
  }

  document.addEventListener("click", e => {
    const la = e.target.closest("[data-lact]");
    if (la) {
      const id = la.dataset.id;
      if (la.dataset.lact === "wo") {
        const l = TKT.Lights.get(id);
        if (l) {
          addWorkOrder({ title: `ตรวจสอบเสาไฟ ${id}${l.reason ? " (" + l.reason + ")" : ""}`, cat: "light", source: "staff", priority: "med", zone: l.zone === "-" ? "" : l.zone, lat: l.lat, lng: l.lng });
          TKT.toast(`สร้างใบงานสำหรับ ${id} แล้ว`); map.closePopup();
        }
      }
      return;
    }
    const ra = e.target.closest("[data-ract]");
    if (ra) {
      const box = ra.closest(".pop");
      TKT.Roads.setOverride(ra.dataset.id, { type: box.querySelector('[data-rf="type"]').value, condition: box.querySelector('[data-rf="condition"]').value || null });
      map.closePopup(); TKT.toast("บันทึกชนิดผิว/สภาพถนนแล้ว");
      return;
    }
    const g = e.target.closest("[data-goto]");
    if (g) go(g.dataset.goto);
    const fl = e.target.closest("[data-focus-light]");
    if (fl) focusLight(fl.dataset.focusLight);
  });

  // ===========================================================================
  // สลับหน้า
  // ===========================================================================
  const TITLES = { overview: "ศูนย์ควบคุมโครงสร้างพื้นฐาน", map: "แผนที่ GIS ถนน & ไฟฟ้าสาธารณะ", lights: "ระบบไฟสาธารณะอัจฉริยะ", roads: "ทะเบียนถนน",
    work: "งานซ่อม & คำร้องประชาชน", projects: "โครงการก่อสร้าง", survey: "วาดถนน & สร้างพิกัดไฟส่องสว่าง", systems: "พิมพ์เขียวระบบของกองช่าง" };
  function go(view) {
    state.view = view;
    document.querySelectorAll(".nav-btn").forEach(b => b.classList.toggle("active", b.dataset.view === view));
    document.querySelectorAll(".view").forEach(v => { v.hidden = v.dataset.view !== view; });
    $("viewTitle").textContent = TITLES[view];
    if (view === "overview") moveMap("slotOverview");
    if (view === "map") moveMap("slotMap");
    if (view === "survey") TKT.Survey.show(); else TKT.Survey.hide();
    if (view === "lights") renderLightsView();
    if (view === "roads") renderRoadsView();
    if (view === "overview") renderEnergy("energyOv");
    history.replaceState(null, "", "#" + view);
  }
  document.querySelectorAll(".nav-btn").forEach(b => b.addEventListener("click", () => go(b.dataset.view)));

  // ===========================================================================
  // แถบบน: นาฬิกา, ดวงอาทิตย์, อากาศ
  // ===========================================================================
  function tick() {
    const now = new Date();
    $("clock").textContent = hhmm(now);
    $("dateTh").textContent = now.toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", weekday: "short", day: "numeric", month: "short", year: "numeric" });
    const s = TKT.Lights.sunTimes(now, C.center[0], C.center[1]);
    $("sunTimes").textContent = `${hhmm(s.sunrise)} / ${hhmm(s.sunset)}`;
  }
  async function weather() {
    try {
      const u = `https://api.open-meteo.com/v1/forecast?latitude=${C.center[0]}&longitude=${C.center[1]}&current=temperature_2m,weather_code,is_day&timezone=Asia%2FBangkok`;
      const j = await (await fetch(u)).json();
      const code = j.current.weather_code, day = j.current.is_day;
      const [icon, text] = code === 0 ? [day ? "fa-sun" : "fa-moon", "ท้องฟ้าแจ่มใส"] : code <= 3 ? [day ? "fa-cloud-sun" : "fa-cloud-moon", "มีเมฆบางส่วน"] :
        code <= 48 ? ["fa-smog", "หมอก"] : code <= 67 || (code >= 80 && code <= 82) ? ["fa-cloud-rain", "ฝนตก"] : code >= 95 ? ["fa-cloud-bolt", "พายุฝนฟ้าคะนอง"] : ["fa-cloud", "มีเมฆมาก"];
      $("wxIcon").className = "fas " + icon;
      $("wxTemp").textContent = Math.round(j.current.temperature_2m) + "°C";
      $("wxText").textContent = text + " · ท่าคันโท";
    } catch (e) { $("wxBox").hidden = true; }
  }

  // ===========================================================================
  // ศูนย์ควบคุม
  // ===========================================================================
  function renderRoadKPI() {
    const st = TKT.Roads.stats();
    $("kRoadKm").textContent = fmt(st.total, 1);
    const order = ["asphalt", "concrete", "laterite", "unknown"].filter(k => st.km[k] > 0.001);
    $("kRoadBar").innerHTML = order.map(k => `<span style="width:${st.km[k] / st.total * 100}%;background:${TKT.roadTypes[k].color}" title="${TKT.roadTypes[k].label}"></span>`).join("");
    $("kRoadLegend").innerHTML = order.map(k => `<span><span class="sw ${k}" style="--c:${TKT.roadTypes[k].color}"></span>${TKT.roadTypes[k].label} <b>${fmt(st.km[k], 1)}</b> กม. (${Math.round(st.km[k] / st.total * 100)}%)</span>`).join("");
    const max = Math.max(...Object.values(st.km), 0.01);
    $("roadBars").innerHTML = ["asphalt", "concrete", "laterite", "unknown"].map(k => `
      <div class="hbar-row" data-tipk="${k}"><span><span class="sw ${k}" style="--c:${TKT.roadTypes[k].color}"></span>${TKT.roadTypes[k].label}</span>
        <div class="hbar-track"><div class="hbar-fill ${k}" style="width:${st.km[k] / max * 100}%;background:${TKT.roadTypes[k].color}"></div></div>
        <b>${fmt(st.km[k], 1)} กม.</b></div>`).join("");
    const vp = st.total ? st.verified / st.total * 100 : 0;
    $("roadVerify").innerHTML = `ข้อมูลชนิดผิวที่ยืนยันแล้ว <b>${fmt(vp, 0)}%</b> · ชำรุด <b>${fmt(st.poor, 1)}</b> กม.<div class="vbar"><span style="width:${vp}%"></span></div>`;
  }

  function renderLightKPI() {
    const c = TKT.Lights.counts(), av = TKT.Lights.availability();
    $("kLights").textContent = fmt(c.total);
    $("kAvailPill").className = "pill " + (av == null ? "off" : "ok");
    $("kAvailPill").innerHTML = av == null
      ? `<i class="fas fa-link-slash"></i> ยังไม่เชื่อมตัวควบคุม ${c.total ? fmt(c.total) + " ดวง" : ""}`
      : `<i class="fas fa-circle-check"></i> พร้อมใช้ <b>${av.toFixed(1)}%</b>`;
    $("kLit").textContent = c.monitored ? fmt(c.lit) : "—";
    const now = new Date(), s = TKT.Lights.sunTimes(now, C.center[0], C.center[1]), sc = TKT.Lights.schedule();
    const onAt = new Date(s.sunset.getTime() + sc.onOffsetMin * 60000);
    $("kLitNote").textContent = !c.monitored ? "ยังไม่มีเสาที่เชื่อมตัวควบคุมโคม" : c.lit ? `หรี่ ${sc.dimLevel}% ช่วง ${sc.dimFrom}–${sc.dimTo} น.` : `เปิดอัตโนมัติ ${hhmm(onAt)} น. (ตก ${hhmm(s.sunset)})`;
    TKT.Charts.ring($("ringSvg"), av, av == null ? "ยังไม่เชื่อมระบบ" : "พร้อมใช้งาน");
    $("statusList").innerHTML = Object.entries(TKT.lightStatus).map(([k, s]) => `<li><i class="fas ${s.icon}" style="color:${s.color}"></i>${s.label}<b>${fmt(c[k] || 0)}</b></li>`).join("");
    const bad = c.fault + c.offline;
    $("navFault").textContent = bad || ""; $("navFault").toggleAttribute("data-zero", !bad);
  }

  function alertItem(a) {
    const s = TKT.lightStatus[a.level] || { color: a.level === "cmd" ? "#2BD9FE" : "#3DDC84", icon: a.level === "cmd" ? "fa-paper-plane" : "fa-circle-check" };
    return `<li style="--c:${s.color}" ${a.lightId ? `data-focus-light="${a.lightId}"` : ""}><i class="fas ${s.icon}"></i>
      <div><div class="a-t">${esc(a.text)}</div><div class="a-r">${esc(a.reason || "")}</div></div><time>${hhmm(new Date(a.at))}</time></li>`;
  }
  function renderAlerts() {
    const a = TKT.Lights.alerts();
    const none = `<li class="empty-li">ยังไม่มีเหตุการณ์ — จะแสดงเมื่อเชื่อมตัวควบคุมโคมไฟเข้าระบบ</li>`;
    $("alertsOv").innerHTML = a.slice(0, 8).map(alertItem).join("") || none;
    if (state.view === "lights") $("alertsLt").innerHTML = a.map(alertItem).join("") || none;
  }

  function renderEnergy(id) {
    const el = $(id); if (!el || el.offsetParent === null) return;
    const p = TKT.Lights.energyProfile();
    if (!p.poles) {
      el.innerHTML = `<div class="empty">ยังไม่มีเสาไฟในทะเบียน — เพิ่มได้ที่เมนู “สำรวจภาคสนาม” → ปักหมุดเสาไฟ</div>`;
      $("kSaved").textContent = "0"; $("kSavedNote").textContent = "ประมาณการจากทะเบียนเสา · ยังไม่มีเสา";
      if (id === "energyLt") $("energySum").innerHTML = "";
      return;
    }
    TKT.Charts.area(el, p.hours.map(h => ({ x: String(h.h).padStart(2, "0"), label: `${String(h.h).padStart(2, "0")}:00–${String((h.h + 1) % 24).padStart(2, "0")}:00`, actual: h.actual, full: h.full })),
      [{ key: "full", label: "ถ้าเปิดเต็ม 100% ทั้งคืน", color: "#8B95A7", dash: "4 4" }, { key: "actual", label: "ตามตาราง (หรี่ไฟช่วงดึก)", color: "#2BD9FE", fill: true }], { unit: "kWh", every: 3 });
    $("kSaved").textContent = fmt(p.saved, 0);
    $("kSavedNote").textContent = `ประมาณการ ≈ ฿${fmt(p.savedBaht)} / คืน · จากเสา ${fmt(p.poles)} ต้น`;
    if (id === "energyLt") $("energySum").innerHTML = `<div><b>${fmt(p.actual, 0)}</b><span>kWh ต่อคืน (ประมาณการตามตาราง)</span></div><div><b>${fmt(p.saved, 0)}</b><span>kWh ประหยัดได้ / คืน</span></div><div><b>฿${fmt(p.savedBaht * 30)}</b><span>ประหยัดต่อเดือน (${C.tariffBahtPerKWh} บ./หน่วย)</span></div>`;
  }

  function renderWOmini() {
    const by = s => TKT.workOrders.filter(w => w.status === s).length;
    const open = TKT.workOrders.filter(w => w.status !== "done");
    $("woMini").innerHTML = `<div class="wo-stat">${Object.entries(TKT.woStatus).map(([k, v]) => `<div><b>${by(k)}</b><span>${v.label}</span></div>`).join("")}</div>` +
      (open.length ? open.slice(0, 3).map(w => `<div class="wo-item"><i class="fas ${(TKT.woCats[w.cat] || TKT.woCats.road).icon}"></i><div>${esc(w.title)}<small>${esc(w.zone || "-")} · ${TKT.woStatus[w.status].label} · ${ago(w.at)}</small></div></div>`).join("")
        : `<div class="empty sm">ยังไม่มีใบงาน — เพิ่มที่เมนู “งานซ่อม & คำร้อง”</div>`);
    $("kWO").textContent = open.length;
    $("kWONote").textContent = open.length ? `ด่วน ${open.filter(w => w.priority === "high").length} · จาก LINE ${open.filter(w => w.source === "line").length} · เคาน์เตอร์ ${open.filter(w => w.source === "counter").length}` : "ไม่มีงานค้าง";
    $("navWork").textContent = open.length || ""; $("navWork").toggleAttribute("data-zero", !open.length);
  }

  function renderPJmini() {
    const run = TKT.projects.filter(p => p.status !== "planned" && p.status !== "done");
    $("pjMini").innerHTML = run.map(p => `<div class="pj-row"><div class="pj-top"><span>${esc(p.name)}</span><b>${Number(p.progress) || 0}%</b></div>
      <div class="pbar ${p.status === "late" ? "late" : ""}"><span style="width:${Math.max(0, Math.min(100, Number(p.progress) || 0))}%"></span></div>
      <small class="muted">${p.due ? "กำหนดเสร็จ " + new Date(p.due).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "2-digit" }) : "ไม่ระบุกำหนดเสร็จ"}${p.status === "late" ? " · ล่าช้ากว่าแผน" : ""}</small></div>`).join("")
      || `<div class="empty sm">ยังไม่มีโครงการที่กำลังดำเนินการ — เพิ่มที่เมนู “โครงการก่อสร้าง”</div>`;
  }

  // ===========================================================================
  // แผนที่ GIS: ตัวกรอง / ค้นหา / แหล่งข้อมูล
  // ===========================================================================
  function renderFilters() {
    const st = TKT.Roads.stats(r => !state.localOnly || r.owner === "local");
    $("fTypes").innerHTML = Object.values(TKT.roadTypes).map(t => `<label class="filter"><input type="checkbox" data-ft="${t.id}" ${state.types.has(t.id) ? "checked" : ""}>
      <span class="sw ${t.id}" style="--c:${t.color}"></span>${t.label}<b>${fmt(st.km[t.id] || 0, 1)} กม.</b></label>`).join("");
    const c = TKT.Lights.counts();
    $("fLights").innerHTML = Object.entries(TKT.lightStatus).map(([k, s]) => `<label class="filter"><input type="checkbox" data-fl="${k}" ${state.lightSt.has(k) ? "checked" : ""}>
      <i class="fas ${s.icon}" style="color:${s.color}"></i>${s.label}<b>${fmt(c[k])}</b></label>`).join("");
    const mode = TKT.Roads.mode();
    const nSurvey = TKT.Survey.roadFeatures().length;
    $("srcInfo").innerHTML = mode === "osm"
      ? `<b>OpenStreetMap</b> ดึงเมื่อ ${new Date(TKT.Roads.fetchedAt()).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" })}<br>ถนนทั้งหมด ${fmt(TKT.Roads.all().length)} เส้น · สำรวจ GPS ${fmt(nSurvey)} ช่วง`
      : `<b>ข้อมูลจริงเท่านั้น</b> — ตอนนี้มีถนนที่สำรวจด้วย GPS ${fmt(nSurvey)} ช่วง<br>เริ่มสำรวจที่เมนู “สำรวจภาคสนาม” (ปุ่มด้านล่างเป็นทางเลือก: ดึงเส้นจาก OSM เป็นฐานก่อน)`;
    $("btnOSMClear").hidden = mode !== "osm";
    const dm = $("dataMode");
    dm.className = "data-mode osm";
    dm.innerHTML = mode === "osm" ? '<i class="fas fa-database"></i> สำรวจ GPS + OSM (ประมาณการ)' : '<i class="fas fa-satellite-dish"></i> ข้อมูลจริง';
  }
  $("fTypes").addEventListener("change", e => { const k = e.target.dataset.ft; if (!k) return; e.target.checked ? state.types.add(k) : state.types.delete(k); drawRoads(); updateBadge(); });
  $("fLights").addEventListener("change", e => { const k = e.target.dataset.fl; if (!k) return; e.target.checked ? state.lightSt.add(k) : state.lightSt.delete(k); drawLights(); });
  $("fLocalOnly").addEventListener("change", e => { state.localOnly = e.target.checked; drawRoads(); renderFilters(); updateBadge(); });
  $("fShowRoads").addEventListener("change", e => { state.showRoads = e.target.checked; drawRoads(); });
  $("fShowLights").addEventListener("change", e => { state.showLights = e.target.checked; drawLights(); });
  $("fShowWO").addEventListener("change", e => { state.showWO = e.target.checked; drawWO(); });

  $("mapSearch").addEventListener("input", e => {
    const q = e.target.value.trim().toLowerCase();
    if (q.length < 2) { $("mapSearchRes").innerHTML = ""; return; }
    const lights = TKT.Lights.all().filter(l => l.id.toLowerCase().includes(q)).slice(0, 6).map(l => `<li data-sl="${l.id}"><i class="fas fa-lightbulb"></i> ${l.id} <small>${esc(l.road)}</small></li>`);
    const seen = new Set();
    const roads = TKT.Roads.all().filter(r => r.name && r.name.toLowerCase().includes(q) && !seen.has(r.name) && seen.add(r.name)).slice(0, 8)
      .map(r => `<li data-sr="${esc(r.name)}"><i class="fas fa-road"></i> ${esc(r.name)} <small>${TKT.roadTypes[r.type].label}</small></li>`);
    $("mapSearchRes").innerHTML = roads.concat(lights).join("") || `<li class="muted">ไม่พบ</li>`;
  });
  $("mapSearchRes").addEventListener("click", e => {
    const li = e.target.closest("li"); if (!li) return;
    if (li.dataset.sl) focusLight(li.dataset.sl);
    if (li.dataset.sr) focusRoad(li.dataset.sr);
  });
  function focusRoad(name, id) {
    const segs = TKT.Roads.all().filter(r => id ? r.id === id : r.name === name);
    if (!segs.length) return;
    if (state.view !== "map") go("map");
    const b = L.latLngBounds(segs.flatMap(r => r.coords));
    map.fitBounds(b, { padding: [40, 40], maxZoom: 18 });
    const r = segs[0];
    setTimeout(() => openRoad(r, L.latLng(r.coords[Math.floor(r.coords.length / 2)])), 350);
  }

  $("btnOSM").addEventListener("click", () => importOSM(false));
  $("btnOSMClear").addEventListener("click", () => {
    if (!confirm("ล้างเส้นถนนที่ดึงจาก OpenStreetMap ออก?\n(ถนนที่สำรวจด้วย GPS และที่เจ้าหน้าที่แก้ไว้ไม่ถูกลบ)")) return;
    TKT.Roads.clearOSM(); TKT.toast("ล้างเส้นถนนจาก OpenStreetMap แล้ว");
  });
  async function importOSM(silent) {
    const b = $("btnOSM"); b.disabled = true; b.innerHTML = '<i class="fas fa-spinner fa-spin"></i> กำลังดึงข้อมูล…';
    try {
      const n = await TKT.Roads.importOSM();
      TKT.toast(`ดึงเส้นถนนจาก OpenStreetMap ${fmt(n)} เส้นแล้ว (ชนิดผิวส่วนใหญ่เป็นประมาณการ — ควรสำรวจยืนยัน)`);
    } catch (e) {
      if (!silent) TKT.toast("ดึงข้อมูล OpenStreetMap ไม่สำเร็จ (" + e.message + ")");
    } finally {
      b.disabled = false; b.innerHTML = '<i class="fas fa-cloud-arrow-down"></i> ดึงเส้นถนนจาก OpenStreetMap (ทางเลือก)';
    }
  }

  // ===========================================================================
  // หน้าไฟอัจฉริยะ
  // ===========================================================================
  function initLightsView() {
    const sc = TKT.Lights.schedule();
    $("sOn").value = sc.onOffsetMin; $("sOff").value = sc.offOffsetMin; $("sDimFrom").value = sc.dimFrom; $("sDimTo").value = sc.dimTo; $("sDim").value = sc.dimLevel; $("sDimVal").textContent = sc.dimLevel + "%";
    const upd = () => TKT.Lights.setSchedule({ onOffsetMin: +$("sOn").value, offOffsetMin: +$("sOff").value, dimFrom: $("sDimFrom").value || "23:00", dimTo: $("sDimTo").value || "04:30", dimLevel: +$("sDim").value });
    ["sOn", "sOff", "sDimFrom", "sDimTo"].forEach(id => $(id).addEventListener("change", upd));
    $("sDim").addEventListener("input", () => { $("sDimVal").textContent = $("sDim").value + "%"; });
    $("sDim").addEventListener("change", upd);
    $("ltFilter").addEventListener("click", e => {
      const b = e.target.closest("button"); if (!b) return;
      state.ltFilter = b.dataset.f;
      $("ltFilter").querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
      renderLightTable();
    });
    $("ltTable").addEventListener("click", e => { const b = e.target.closest("[data-focus-light]"); if (b) focusLight(b.dataset.focusLight); });
  }
  function renderSchedToday() {
    const now = new Date(), s = TKT.Lights.sunTimes(now, C.center[0], C.center[1]), sc = TKT.Lights.schedule();
    const tm = new Date(now); tm.setDate(tm.getDate() + 1);
    const s2 = TKT.Lights.sunTimes(tm, C.center[0], C.center[1]);
    $("schedToday").innerHTML = `คืนนี้: เปิด <b>${hhmm(new Date(s.sunset.getTime() + sc.onOffsetMin * 60000))}</b> → หรี่ ${sc.dimLevel}% <b>${sc.dimFrom}</b> → สว่างเต็ม <b>${sc.dimTo}</b> → ปิด <b>${hhmm(new Date(s2.sunrise.getTime() - sc.offOffsetMin * 60000))}</b><br>
      <span class="muted">คำนวณเวลาพระอาทิตย์ตก/ขึ้นจากพิกัดท่าคันโทอัตโนมัติทุกวัน — ไม่ต้องตั้ง timer ใหม่ตามฤดูกาล</span>`;
  }
  function renderLightTable() {
    const f = state.ltFilter, BAD = ["fault", "offline", "warn"], ORDER = ["fault", "offline", "warn", "unmonitored", "ok"];
    const rows = TKT.Lights.all().filter(l => f === "all" ? true : f === "bad" ? BAD.includes(l.status) : l.status === f)
      .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
    $("ltTable").querySelector("tbody").innerHTML = rows.slice(0, 300).map(l => {
      const s = TKT.lightStatus[l.status] || TKT.lightStatus.unmonitored;
      return `<tr><td class="mono">${esc(l.id)}</td><td><span class="st" style="--c:${s.color}"><i class="fas ${s.icon}"></i>${s.label}</span></td><td>${esc(l.reason || (l.status === "unmonitored" ? "ยังไม่ติดตั้งตัวควบคุม" : ""))}</td>
        <td>${esc(l.road)}</td><td>${esc(l.zone || "-")}</td><td class="num">${Number(l.watt) || 0}</td><td class="num">${l.rssi != null ? l.rssi + " dBm" : "-"}</td><td>${l.lastSeen ? ago(l.lastSeen) : "-"}</td>
        <td><button class="icon-btn" data-focus-light="${esc(l.id)}" aria-label="ดูบนแผนที่"><i class="fas fa-location-crosshairs"></i></button></td></tr>`;
    }).join("") || `<tr><td colspan="9" class="muted">${TKT.Lights.all().length ? "ไม่มีรายการในตัวกรองนี้" : "ยังไม่มีเสาไฟในทะเบียน — เพิ่มได้ที่เมนู “สำรวจภาคสนาม” → ปักหมุดเสาไฟ"}</td></tr>`;
  }
  function renderLightsView() { renderSchedToday(); renderEnergy("energyLt"); renderLightTable(); renderAlerts(); }

  // ===========================================================================
  // หน้าทะเบียนถนน
  // ===========================================================================
  function initRoadsView() {
    $("rdType").insertAdjacentHTML("beforeend", Object.values(TKT.roadTypes).map(t => `<option value="${t.id}">${t.label}</option>`).join(""));
    $("rdSrc").insertAdjacentHTML("beforeend", Object.entries(TKT.Roads.SRC_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join(""));
    ["rdSearch", "rdType", "rdSrc", "rdLocal"].forEach(id => $(id).addEventListener("input", renderRoadsView));
    $("rdTable").addEventListener("click", e => { const b = e.target.closest("[data-road-id]"); if (b) focusRoad(null, b.dataset.roadId); });
  }
  function renderRoadsView() {
    const st = TKT.Roads.stats();
    $("rdCards").innerHTML = ["asphalt", "concrete", "laterite", "unknown"].map(k => {
      const t = TKT.roadTypes[k];
      return `<div class="rd-card" style="--c:${t.color}"><div class="kpi-head"><span class="sw ${k}" style="--c:${t.color}"></span>${t.label}</div>
        <div class="kpi-val"><b>${fmt(st.km[k], 2)}</b><small>กม.</small></div><div class="muted small">${st.total ? Math.round(st.km[k] / st.total * 100) : 0}% ของถนนที่เทศบาลดูแล</div></div>`;
    }).join("");
    const q = $("rdSearch").value.trim().toLowerCase(), ty = $("rdType").value, sr = $("rdSrc").value, lo = $("rdLocal").checked;
    const rows = TKT.Roads.all().filter(r => (!q || (r.name || "").toLowerCase().includes(q)) && (!ty || r.type === ty) && (!sr || r.src === sr) && (!lo || r.owner === "local"))
      .sort((a, b) => b.lengthM - a.lengthM);
    const total = rows.reduce((s, r) => s + r.lengthM, 0);
    $("rdTable").querySelector("tbody").innerHTML = rows.slice(0, 400).map(r => {
      const t = TKT.roadTypes[r.type] || TKT.roadTypes.unknown, cnd = r.condition ? TKT.roadConditions[r.condition] : null;
      return `<tr><td>${esc(r.name || "ไม่มีชื่อ")}</td><td><span class="sw ${t.id}" style="--c:${t.color}"></span>${t.label}</td>
        <td>${TKT.Roads.HW_LABEL[r.highway] || "สำรวจภาคสนาม"}</td><td>${r.owner === "doh" ? "กรมทางหลวง" : "เทศบาล"}</td><td class="num">${fmt(r.lengthM)}</td>
        <td>${cnd ? `<span class="st" style="--c:${cnd.color}"><i class="fas fa-circle" style="font-size:8px"></i>${cnd.label}</span>` : '<span class="muted">-</span>'}</td>
        <td>${TKT.Roads.SRC_LABEL[r.src]}</td>
        <td><button class="icon-btn" data-road-id="${esc(r.id)}" aria-label="ดูบนแผนที่"><i class="fas fa-location-crosshairs"></i></button></td></tr>`;
    }).join("") || `<tr><td colspan="8" class="muted">ไม่พบถนน</td></tr>`;
    $("rdFoot").textContent = `${fmt(rows.length)} ช่วงถนน · รวม ${fmt(total / 1000, 2)} กม.${rows.length > 400 ? " · แสดง 400 รายการแรก (เรียงตามความยาว)" : ""}`;
  }

  // ===========================================================================
  // งานซ่อม (Kanban)
  // ===========================================================================
  const nextWoId = () => {
    const yr = Number(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok", year: "numeric" })) + 543;
    const n = TKT.workOrders.reduce((m, w) => { const x = /^WO-\d+-(\d+)$/.exec(w.id); return x ? Math.max(m, +x[1]) : m; }, 0) + 1;
    return `WO-${yr}-${String(n).padStart(4, "0")}`;
  };
  function addWorkOrder(w) {
    const wo = Object.assign({ id: nextWoId(), cat: "road", source: "staff", status: "new", priority: "med", zone: "", team: "-", at: new Date().toISOString() }, w);
    TKT.workOrders.unshift(wo); saveWO(); renderWork(); drawWO();
    return wo;
  }
  function renderWork() {
    const order = Object.keys(TKT.woStatus);
    $("kanban").innerHTML = order.map((st, i) => {
      const items = TKT.workOrders.filter(w => w.status === st);
      return `<div class="kb-col"><h3>${TKT.woStatus[st].label}<em>${items.length}</em></h3>` + (items.map(w => {
        const cat = TKT.woCats[w.cat] || TKT.woCats.road, src = TKT.woSources[w.source] || TKT.woSources.staff;
        return `
        <div class="kb-card"><div class="kb-top"><span>${esc(w.id)}</span><span>${ago(w.at)}</span></div>
          <b><i class="fas ${cat.icon}" style="color:var(--accent)"></i> ${esc(w.title)}</b>
          <div class="kb-meta"><span class="pr-${esc(w.priority)}">${({ high: "ด่วน", med: "ปกติ", low: "ไม่เร่งด่วน" })[w.priority] || "ปกติ"}</span>
            <span><i class="${src.icon}"></i> ${src.label}</span>${w.zone ? `<span>${esc(w.zone)}</span>` : ""}<span>${esc(w.team || "-")}</span></div>
          <div class="kb-actions">${i > 0 ? `<button data-wo="${esc(w.id)}" data-mv="-1" aria-label="ย้อนสถานะ"><i class="fas fa-arrow-left"></i></button>` : ""}
            ${woLatLng(w) ? `<button data-wo-map="${esc(w.id)}"><i class="fas fa-location-dot"></i> แผนที่</button>` : ""}
            ${i < order.length - 1 ? `<button data-wo="${esc(w.id)}" data-mv="1">${TKT.woStatus[order[i + 1]].label} <i class="fas fa-arrow-right"></i></button>` : ""}
            <button data-wo-del="${esc(w.id)}" aria-label="ลบใบงาน" title="ลบใบงาน"><i class="fas fa-trash"></i></button></div>
        </div>`;
      }).join("") || `<div class="empty sm">ไม่มีงาน</div>`) + `</div>`;
    }).join("");
    renderWOmini();
  }
  $("kanban").addEventListener("click", e => {
    const b = e.target.closest("[data-wo]"), m = e.target.closest("[data-wo-map]"), d = e.target.closest("[data-wo-del]");
    if (b) {
      const w = TKT.workOrders.find(x => x.id === b.dataset.wo), order = Object.keys(TKT.woStatus);
      w.status = order[order.indexOf(w.status) + +b.dataset.mv];
      saveWO(); renderWork(); drawWO();
    }
    if (m) { const w = TKT.workOrders.find(x => x.id === m.dataset.woMap), ll = w && woLatLng(w); if (ll) { go("map"); map.setView(ll, 18); } }
    if (d) {
      const w = TKT.workOrders.find(x => x.id === d.dataset.woDel);
      if (w && confirm(`ลบใบงาน ${w.id}?\n${w.title}`)) { TKT.workOrders = TKT.workOrders.filter(x => x !== w); saveWO(); renderWork(); drawWO(); }
    }
  });
  function initWoForm() {
    $("woCat").innerHTML = Object.entries(TKT.woCats).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join("");
    $("woSource").innerHTML = Object.entries(TKT.woSources).map(([k, v]) => `<option value="${k}"${k === "staff" ? " selected" : ""}>${v.label}</option>`).join("");
    $("woForm").addEventListener("submit", e => {
      e.preventDefault();
      const title = $("woTitle").value.trim(); if (!title) { $("woTitle").focus(); return; }
      const raw = $("woLatLng").value.trim(), ll = parseLatLng(raw);
      if (raw && !ll) { TKT.toast("พิกัดไม่ถูกต้อง — ใส่เป็น “ละติจูด, ลองจิจูด” เช่น 16.9376, 103.2388 หรือเว้นว่าง"); return; }
      addWorkOrder({ title, cat: $("woCat").value, source: $("woSource").value, priority: $("woPriority").value, zone: $("woZone").value.trim(), team: $("woTeam").value.trim() || "-", lat: ll ? ll[0] : null, lng: ll ? ll[1] : null });
      $("woForm").reset(); TKT.toast("เพิ่มใบงานแล้ว");
    });
  }

  // ===========================================================================
  // โครงการ
  // ===========================================================================
  const PJ_TYPES = { asphalt: "ถนนลาดยาง", concrete: "ถนนคอนกรีต", laterite: "ถนนลูกรัง", light: "ไฟฟ้าสาธารณะ", other: "อื่น ๆ" };
  const PJ_STATE = { ontrack: "ตามแผน", late: "ล่าช้า", planned: "เตรียมจัดซื้อจัดจ้าง", done: "เสร็จสิ้น" };
  const clampPct = v => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  function renderProjects() {
    $("pjGrid").innerHTML = TKT.projects.map(p => {
      const t = TKT.roadTypes[p.type];
      const budget = Number(p.budget) || 0, spent = Number(p.spent) || 0;
      return `<article class="card pj-card"><div class="card-head"><span class="muted small">${esc(p.id)}</span><span class="pj-state ${esc(p.status)}">${PJ_STATE[p.status] || ""}</span></div>
        <h3>${t ? `<span class="sw ${p.type}" style="--c:${t.color}"></span>` : `<i class="fas ${p.type === "light" ? "fa-lightbulb" : "fa-helmet-safety"}" style="color:#FFD25E"></i> `}${esc(p.name)}</h3>
        <div class="pj-sub">${esc(p.contractor || "ไม่ระบุผู้รับจ้าง")}</div>
        <div class="pj-figs"><div><b>฿${fmt(budget / 1e6, 2)}M</b><span>งบประมาณ</span></div><div><b>${budget ? Math.round(spent / budget * 100) : 0}%</b><span>เบิกจ่าย</span></div>
          <div><b>${p.due ? new Date(p.due).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "2-digit" }) : "-"}</b><span>กำหนดเสร็จ</span></div></div>
        <div class="pj-top" style="display:flex;justify-content:space-between;font-size:12.5px"><span>ความก้าวหน้างาน</span><b style="font-family:var(--display)">${clampPct(p.progress)}%</b></div>
        <div class="pbar ${p.status === "late" ? "late" : ""}"><span style="width:${clampPct(p.progress)}%"></span></div>
        <div class="pj-edit"><label>ความก้าวหน้า <input type="number" min="0" max="100" value="${clampPct(p.progress)}" data-pj-prog="${esc(p.id)}" class="inp sm"> %</label>
          <select data-pj-state="${esc(p.id)}" class="inp sm" aria-label="สถานะ">${Object.entries(PJ_STATE).map(([k, v]) => `<option value="${k}"${k === p.status ? " selected" : ""}>${v}</option>`).join("")}</select>
          <button class="btn sm" data-pj-del="${esc(p.id)}"><i class="fas fa-trash"></i> ลบ</button></div></article>`;
    }).join("") || `<div class="card empty">ยังไม่มีโครงการ — เพิ่มจากแบบฟอร์มด้านบน</div>`;
    renderPJmini();
  }
  $("pjGrid").addEventListener("change", e => {
    const pr = e.target.closest("[data-pj-prog]"), st = e.target.closest("[data-pj-state]");
    const p = TKT.projects.find(x => x.id === (pr || st || {}).dataset?.pjProg || x.id === (st || {}).dataset?.pjState);
    if (!p) return;
    if (pr) p.progress = clampPct(pr.value);
    if (st) p.status = st.value;
    savePJ(); renderProjects();
  });
  $("pjGrid").addEventListener("click", e => {
    const d = e.target.closest("[data-pj-del]"); if (!d) return;
    const p = TKT.projects.find(x => x.id === d.dataset.pjDel);
    if (p && confirm(`ลบโครงการ “${p.name}”?`)) { TKT.projects = TKT.projects.filter(x => x !== p); savePJ(); renderProjects(); }
  });
  function initPjForm() {
    $("pjType").innerHTML = Object.entries(PJ_TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");
    $("pjForm").addEventListener("submit", e => {
      e.preventDefault();
      const name = $("pjName").value.trim(); if (!name) { $("pjName").focus(); return; }
      const budget = Math.max(0, Number($("pjBudget").value) || 0), spent = Math.max(0, Number($("pjSpent").value) || 0);
      const n = TKT.projects.reduce((m, p) => { const x = /^PJ-(\d+)$/.exec(p.id); return x ? Math.max(m, +x[1]) : m; }, 0) + 1;
      TKT.projects.unshift({ id: "PJ-" + String(n).padStart(3, "0"), name, type: $("pjType").value, budget, spent, progress: clampPct($("pjProg").value), contractor: $("pjContractor").value.trim(), due: $("pjDue").value || "", status: $("pjStatus").value });
      savePJ(); renderProjects(); $("pjForm").reset(); TKT.toast("เพิ่มโครงการแล้ว");
    });
  }

  // ===========================================================================
  // พิมพ์เขียวระบบ
  // ===========================================================================
  function renderSystems() {
    const cols = [
      ["อุปกรณ์ภาคสนาม", ["ตัวควบคุมโคม NEMA/Zhaga", "เซ็นเซอร์ระดับน้ำ", "มือถือเจ้าหน้าที่ (GPS)", "กล้อง CCTV / กล้องติดรถ"]],
      ["สื่อสาร", ["LoRaWAN AS923 Gateway", "4G / ไฟเบอร์", "LINE OA (ประชาชน)"]],
      ["แพลตฟอร์ม (ใช้ร่วมกับระบบประปา)", ["ChirpStack", "Node-RED กฎแจ้งเตือน", "MQTT"]],
      ["ข้อมูล", ["PostgreSQL + PostGIS", "TimescaleDB (ค่าเซ็นเซอร์)", "ทะเบียนถนน/เสาไฟ/ใบงาน"]],
      ["ผู้ใช้งาน", ["แดชบอร์ดนี้ (ผู้บริหาร/กองช่าง)", "แอปสำรวจ/ช่างหน้างาน", "แผนที่สาธารณะ"]]
    ];
    $("arch").innerHTML = cols.map(([h, items]) => `<div class="arch-col"><h4>${h}</h4>${items.map(x => `<div>${x}</div>`).join("")}</div>`).join("");
    const PH = { 1: ["เฟส 1 · 0–6 เดือน", "ฐานข้อมูลแผนที่ + ไฟอัจฉริยะ + ใบงาน"], 2: ["เฟส 2 · 6–18 เดือน", "บริหารงานบำรุงทาง + อนุญาตอาคาร + ระบายน้ำ"], 3: ["เฟส 3 · 18 เดือนขึ้นไป", "ทรัพย์สิน + CCTV + พลังงาน + ข้อมูลเปิด"] };
    $("sysPhases").innerHTML = [1, 2, 3].map(ph => `<div class="card phase"><h3>${PH[ph][0]}</h3><div class="ph-sub">${PH[ph][1]}</div>` +
      TKT.systems.filter(s => s.phase === ph).map(s => `<div class="sys"><i class="fas ${s.icon}"></i><div><b>${s.name}</b><span class="st-tag ${s.state}">${s.state === "proto" ? "มีในต้นแบบนี้" : "วางแผน"}</span><p>${s.desc}</p></div></div>`).join("") + `</div>`).join("");
  }

  // ชื่อผู้ใช้ที่ล็อกอินอยู่ (ถามเซิร์ฟเวอร์เดียวกัน — path แบบ relative ใช้ได้ทั้ง /infra/ และ /water/infra/) · ไม่ได้ = ซ่อนกล่องผู้ใช้
  async function whoAmI() {
    const box = $("tbUser");
    try {
      const r = await fetch("../api/auth/status", { credentials: "same-origin" });
      if (!r.ok) throw new Error(r.status);
      const j = await r.json(), u = j.user || (j.username || j.displayName ? j : null);
      if (!u) throw new Error("no user");
      $("tbUserName").textContent = u.displayName || u.username || "ผู้ใช้งาน";
      $("tbUserRole").textContent = u.roleLabel || u.role || "";
    } catch (e) { box.hidden = true; }
  }

  // ===========================================================================
  // เริ่มระบบ
  // ===========================================================================
  function renderAll() {
    renderRoadKPI(); renderLightKPI(); renderAlerts(); renderWOmini(); renderPJmini();
    renderEnergy("energyOv"); renderFilters(); updateBadge();
    if (state.view === "lights") renderLightsView();
    if (state.view === "roads") renderRoadsView();
  }

  TKT.Roads.init();
  TKT.Survey.init();
  initMap();
  initLightsView();
  initRoadsView();
  initWoForm(); initPjForm();
  renderWork(); renderProjects(); renderSystems();

  let lastBad = -1;
  TKT.Lights.onChange(() => {
    renderLightKPI(); renderAlerts(); updateBadge();
    const c = TKT.Lights.counts(), bad = c.warn + c.fault + c.offline;
    if (bad !== lastBad) { lastBad = bad; drawLights(); renderWOmini(); drawWO(); renderFilters(); if (state.view === "lights") renderLightTable(); if (state.view === "work") renderWork(); }
  });
  TKT.Roads.onChange(() => { drawRoads(); renderAll(); });
  const poleSig = () => TKT.Survey.poles().map(p => p.id + ":" + p.lat + "," + p.lng).join("|");
  let poleCount = poleSig();
  TKT.Survey.onChange(() => {
    drawRoads(); renderRoadKPI();
    if (poleSig() !== poleCount) { poleCount = poleSig(); TKT.Lights.build(); drawLights(); if (state.view === "lights") renderLightsView(); }
  });
  const addPoleBtn = document.getElementById("btnAddPole");
  if (addPoleBtn) addPoleBtn.addEventListener("click", () => { go("survey"); TKT.Survey.setMode("pole"); });

  TKT.Lights.build();
  drawRoads(); drawLights(); drawWO(); renderAll();
  tick(); setInterval(tick, 15000); weather();
  setInterval(() => { renderEnergy(state.view === "lights" ? "energyLt" : "energyOv"); drawLights(); }, 5 * 60000);
  window.addEventListener("resize", () => { renderEnergy(state.view === "lights" ? "energyLt" : "energyOv"); });

  applyTheme(themePref(), false);
  whoAmI();
  const start = location.hash.slice(1);
  if (TITLES[start]) go(start);
})();
