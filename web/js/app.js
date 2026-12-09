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
  const woLatLng = w => w.lat != null ? [w.lat, w.lng] : [C.center[0] + w.dLat, C.center[1] + w.dLng];

  TKT.toast = msg => {
    const t = document.createElement("div"); t.className = "toast"; t.textContent = msg;
    $("toasts").appendChild(t); setTimeout(() => t.remove(), 4200);
  };

  const state = {
    view: "overview",
    types: new Set(Object.keys(TKT.roadTypes)),
    localOnly: true,
    lightSt: new Set(Object.keys(TKT.lightStatus)),
    showRoads: true, showLights: true, showWO: true,
    ltFilter: "bad"
  };

  // ===========================================================================
  // แผนที่หลัก (ใช้ร่วมระหว่าง "ศูนย์ควบคุม" และ "แผนที่ GIS" โดยย้าย element ไปวางในช่องของหน้านั้น)
  // ===========================================================================
  let map, layers = {}, badgeEl;
  function initMap() {
    const el = document.createElement("div"); el.id = "map"; $("slotOverview").appendChild(el);
    map = L.map(el, { zoomControl: false, preferCanvas: true }).setView(C.center, C.zoom);
    L.control.zoom({ position: "bottomleft" }).addTo(map);
    const base = {};
    Object.values(TKT.baseMaps).forEach(b => { base[b.label] = L.layerGroup(b.layers.map(([u, o]) => L.tileLayer(u, o))); });
    base[TKT.baseMaps.dark.label].addTo(map);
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
    TKT.workOrders.filter(w => w.status !== "done").forEach(w => {
      L.marker(woLatLng(w), { icon: L.divIcon({ className: "", html: `<div class="wo-pin"><i class="fas ${TKT.woCats[w.cat].icon}"></i></div>`, iconSize: [28, 28], iconAnchor: [14, 28] }) })
        .addTo(layers.wo).bindPopup(`<div class="pop"><h3><i class="fas ${TKT.woCats[w.cat].icon}" style="color:#9C8CFF"></i>${esc(w.title)}</h3>
          <dl><dt>เลขที่</dt><dd>${w.id}</dd><dt>สถานะ</dt><dd>${TKT.woStatus[w.status].label}</dd><dt>แหล่งที่มา</dt><dd>${TKT.woSources[w.source].label}</dd>
          <dt>พื้นที่</dt><dd>${esc(w.zone)}</dd><dt>ผู้รับผิดชอบ</dt><dd>${esc(w.team)}</dd><dt>แจ้งเมื่อ</dt><dd>${ago(w.at)}</dd></dl></div>`);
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
    const s = TKT.lightStatus[l.status], lvl = TKT.Lights.levelOf(l);
    return `<div class="pop" data-light="${l.id}">
      <h3><i class="fas fa-lightbulb" style="color:${lvl > 0 ? "#FFE29A" : "#8B95A7"}"></i>${l.id} ${l.real ? '<span class="tag">สำรวจ GPS</span>' : '<span class="tag">จำลอง</span>'}</h3>
      <dl>
        <dt>สถานะ</dt><dd><span class="st" style="--c:${s.color}"><i class="fas ${s.icon}"></i>${s.label}</span>${l.reason ? ` · ${esc(l.reason)}` : ""}</dd>
        <dt>ขณะนี้</dt><dd>${lvl > 0 ? `ติด ${Math.round(lvl * 100)}%` : "ดับ/ปิด"} · โหมด ${({ auto: "อัตโนมัติ", on: "สั่งเปิด", off: "สั่งปิด" })[l.mode]}</dd>
        <dt>ถนน</dt><dd>${esc(l.road)} (${l.zone})</dd>
        <dt>โคม</dt><dd>LED ${l.watt}W · ใช้งาน ${fmt(l.burnH)} ชม.</dd>
        <dt>สัญญาณ</dt><dd>LoRaWAN ${l.rssi} dBm · ${ago(l.lastSeen)}</dd>
        <dt>พิกัด</dt><dd>${l.lat.toFixed(5)}, ${l.lng.toFixed(5)}</dd>
      </dl>
      <div class="row">
        <button class="btn sm" data-lact="on" data-id="${l.id}"><i class="fas fa-power-off"></i> เปิด</button>
        <button class="btn sm" data-lact="dim" data-id="${l.id}"><i class="fas fa-circle-half-stroke"></i> 50%</button>
        <button class="btn sm" data-lact="off" data-id="${l.id}"><i class="fas fa-moon"></i> ปิด</button>
        <button class="btn sm" data-lact="auto" data-id="${l.id}"><i class="fas fa-wand-magic-sparkles"></i> อัตโนมัติ</button>
        <button class="btn sm primary" data-lact="wo" data-id="${l.id}"><i class="fas fa-screwdriver-wrench"></i> สร้างใบงาน</button>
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
      const id = la.dataset.id, act = la.dataset.lact;
      if (act === "wo") {
        const l = TKT.Lights.get(id);
        TKT.workOrders.unshift({ id: "WO-" + Date.now().toString(36).toUpperCase(), title: `ตรวจสอบโคม ${id} (${l.reason || "แจ้งจากศูนย์ควบคุม"})`, cat: "light", source: "staff", status: "new", priority: "med", zone: l.zone, lat: l.lat, lng: l.lng, at: new Date().toISOString(), team: "-" });
        TKT.toast(`สร้างใบงานสำหรับ ${id} แล้ว`); renderWork(); drawWO();
      } else {
        TKT.Lights.command([id], act === "dim" ? "on" : act, act === "dim" ? 50 : act === "on" ? 100 : null);
        TKT.toast(`ส่งคำสั่งไปยัง ${id} แล้ว (จำลอง)`);
      }
      if (lightPopup && map.hasLayer(lightPopup)) lightPopup.setContent(lightHtml(TKT.Lights.get(id)));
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
    work: "งานซ่อม & คำร้องประชาชน", projects: "โครงการก่อสร้าง", survey: "สำรวจภาคสนามด้วย GPS", systems: "พิมพ์เขียวระบบของกองช่าง" };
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
    $("kAvail").textContent = av.toFixed(1) + "%";
    $("kLit").textContent = fmt(c.lit);
    const now = new Date(), s = TKT.Lights.sunTimes(now, C.center[0], C.center[1]), sc = TKT.Lights.schedule();
    const onAt = new Date(s.sunset.getTime() + sc.onOffsetMin * 60000);
    $("kLitNote").textContent = c.lit ? `หรี่ ${sc.dimLevel}% ช่วง ${sc.dimFrom}–${sc.dimTo} น.` : `เปิดอัตโนมัติ ${hhmm(onAt)} น. (ตก ${hhmm(s.sunset)})`;
    TKT.Charts.ring($("ringSvg"), av, "พร้อมใช้งาน");
    $("statusList").innerHTML = Object.entries(TKT.lightStatus).map(([k, s]) => `<li><i class="fas ${s.icon}" style="color:${s.color}"></i>${s.label}<b>${fmt(c[k])}</b></li>`).join("");
    const bad = c.fault + c.offline;
    $("navFault").textContent = bad || ""; $("navFault").toggleAttribute("data-zero", !bad);
  }

  function renderSpark() {
    TKT.Charts.spark($("spark7"), TKT.Lights.history7().map(d => ({ x: d.date.toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", weekday: "narrow" }), v: d.pct, label: d.date.toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", weekday: "long", day: "numeric", month: "short" }) })));
  }

  function alertItem(a) {
    const s = TKT.lightStatus[a.level] || { color: a.level === "cmd" ? "#2BD9FE" : "#3DDC84", icon: a.level === "cmd" ? "fa-paper-plane" : "fa-circle-check" };
    return `<li style="--c:${s.color}" ${a.lightId ? `data-focus-light="${a.lightId}"` : ""}><i class="fas ${s.icon}"></i>
      <div><div class="a-t">${esc(a.text)}</div><div class="a-r">${esc(a.reason || "")}</div></div><time>${hhmm(new Date(a.at))}</time></li>`;
  }
  function renderAlerts() {
    const a = TKT.Lights.alerts();
    $("alertsOv").innerHTML = a.slice(0, 8).map(alertItem).join("") || `<li>ไม่มีเหตุการณ์</li>`;
    if (state.view === "lights") $("alertsLt").innerHTML = a.map(alertItem).join("");
  }

  function renderEnergy(id) {
    const el = $(id); if (!el || el.offsetParent === null) return;
    const p = TKT.Lights.energyProfile();
    TKT.Charts.area(el, p.hours.map(h => ({ x: String(h.h).padStart(2, "0"), label: `${String(h.h).padStart(2, "0")}:00–${String((h.h + 1) % 24).padStart(2, "0")}:00`, actual: h.actual, full: h.full })),
      [{ key: "full", label: "ถ้าเปิดเต็ม 100% ทั้งคืน", color: "#8B95A7", dash: "4 4" }, { key: "actual", label: "ตามตาราง (หรี่ไฟช่วงดึก)", color: "#2BD9FE", fill: true }], { unit: "kWh", every: 3 });
    $("kSaved").textContent = fmt(p.saved, 0);
    $("kSavedNote").textContent = `≈ ฿${fmt(p.savedBaht)} / คืน · ฿${fmt(p.savedBaht * 365 / 1000, 0)}K / ปี`;
    if (id === "energyLt") $("energySum").innerHTML = `<div><b>${fmt(p.actual, 0)}</b><span>kWh ต่อคืน (ตามตาราง)</span></div><div><b>${fmt(p.saved, 0)}</b><span>kWh ประหยัดได้ / คืน</span></div><div><b>฿${fmt(p.savedBaht * 30)}</b><span>ประหยัดต่อเดือน (${C.tariffBahtPerKWh} บ./หน่วย)</span></div>`;
  }

  function renderWOmini() {
    const by = s => TKT.workOrders.filter(w => w.status === s).length;
    $("woMini").innerHTML = `<div class="wo-stat">${Object.entries(TKT.woStatus).map(([k, v]) => `<div><b>${by(k)}</b><span>${v.label}</span></div>`).join("")}</div>` +
      TKT.workOrders.filter(w => w.status !== "done").slice(0, 3).map(w => `<div class="wo-item"><i class="fas ${TKT.woCats[w.cat].icon}"></i><div>${esc(w.title)}<small>${w.zone} · ${TKT.woStatus[w.status].label} · ${ago(w.at)}</small></div></div>`).join("");
    const open = TKT.workOrders.filter(w => w.status !== "done");
    $("kWO").textContent = open.length;
    $("kWONote").textContent = `ด่วน ${open.filter(w => w.priority === "high").length} · จาก LINE ${open.filter(w => w.source === "line").length} · อัตโนมัติ ${open.filter(w => w.source === "sensor").length}`;
    $("navWork").textContent = open.length || ""; $("navWork").toggleAttribute("data-zero", !open.length);
  }

  function renderPJmini() {
    $("pjMini").innerHTML = TKT.projects.filter(p => p.status !== "planned").map(p => `<div class="pj-row"><div class="pj-top"><span>${esc(p.name)}</span><b>${p.progress}%</b></div>
      <div class="pbar ${p.status === "late" ? "late" : ""}"><span style="width:${p.progress}%"></span></div>
      <small class="muted">กำหนดเสร็จ ${new Date(p.due).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "2-digit" })}${p.status === "late" ? " · ล่าช้ากว่าแผน" : ""}</small></div>`).join("");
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
    $("srcInfo").innerHTML = mode === "osm"
      ? `<b>OpenStreetMap</b> ดึงเมื่อ ${new Date(TKT.Roads.fetchedAt()).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" })}<br>ถนนทั้งหมด ${fmt(TKT.Roads.all().length)} เส้น · สำรวจ GPS ${fmt(TKT.Survey.roadFeatures().length)} ช่วง`
      : `<b style="color:#FFD27A">ข้อมูลสาธิต</b> — เส้นถนนยังไม่ใช่ของจริง กดปุ่มด้านล่างเพื่อดึงเส้นถนนจริงของท่าคันโท`;
    const dm = $("dataMode");
    dm.className = "data-mode " + mode;
    dm.innerHTML = mode === "osm" ? '<i class="fas fa-database"></i> ถนนจาก OpenStreetMap · ไฟจำลอง' : '<i class="fas fa-flask"></i> โหมดสาธิต';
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
  async function importOSM(silent) {
    const b = $("btnOSM"); b.disabled = true; b.innerHTML = '<i class="fas fa-spinner fa-spin"></i> กำลังดึงข้อมูล…';
    try {
      const n = await TKT.Roads.importOSM();
      TKT.Lights.build();
      TKT.toast(`ดึงเส้นถนนจาก OpenStreetMap ${fmt(n)} เส้นแล้ว — วางตำแหน่งไฟจำลองใหม่ตามถนนจริง`);
    } catch (e) {
      if (!silent) TKT.toast("ดึงข้อมูล OpenStreetMap ไม่สำเร็จ (" + e.message + ") — ใช้ข้อมูลสาธิตต่อ");
    } finally {
      b.disabled = false; b.innerHTML = '<i class="fas fa-cloud-arrow-down"></i> ดึงเส้นถนนจริงจาก OpenStreetMap';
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
    for (let i = 1; i <= 8; i++) $("cmdZone").insertAdjacentHTML("beforeend", `<option value="หมู่ ${i}">หมู่ ${i}</option>`);
    document.querySelectorAll("[data-cmd]").forEach(b => b.addEventListener("click", () => {
      const z = $("cmdZone").value, cmd = b.dataset.cmd;
      const ids = TKT.Lights.all().filter(l => z === "all" || l.zone === z).map(l => l.id);
      TKT.Lights.command(ids, cmd === "dim" ? "on" : cmd, cmd === "dim" ? 50 : cmd === "on" ? 100 : null);
      TKT.toast(`ส่งคำสั่งไปยัง ${fmt(ids.length)} ดวง (${z === "all" ? "ทุกหมู่บ้าน" : z}) แล้ว`);
    }));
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
    const f = state.ltFilter;
    const rows = TKT.Lights.all().filter(l => f === "bad" ? l.status !== "ok" : l.status === f)
      .sort((a, b) => ["fault", "offline", "warn", "ok"].indexOf(a.status) - ["fault", "offline", "warn", "ok"].indexOf(b.status));
    $("ltTable").querySelector("tbody").innerHTML = rows.slice(0, 300).map(l => {
      const s = TKT.lightStatus[l.status];
      return `<tr><td class="mono">${l.id}</td><td><span class="st" style="--c:${s.color}"><i class="fas ${s.icon}"></i>${s.label}</span></td><td>${esc(l.reason)}</td>
        <td>${esc(l.road)}</td><td>${l.zone}</td><td class="num">${l.watt}</td><td class="num">${l.rssi} dBm</td><td>${ago(l.lastSeen)}</td>
        <td><button class="icon-btn" data-focus-light="${l.id}" aria-label="ดูบนแผนที่"><i class="fas fa-location-crosshairs"></i></button></td></tr>`;
    }).join("") || `<tr><td colspan="9" class="muted">ไม่มีรายการ</td></tr>`;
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
  function renderWork() {
    const order = Object.keys(TKT.woStatus);
    $("kanban").innerHTML = order.map((st, i) => {
      const items = TKT.workOrders.filter(w => w.status === st);
      return `<div class="kb-col"><h3>${TKT.woStatus[st].label}<em>${items.length}</em></h3>` + items.map(w => `
        <div class="kb-card"><div class="kb-top"><span>${w.id}</span><span>${ago(w.at)}</span></div>
          <b><i class="fas ${TKT.woCats[w.cat].icon}" style="color:var(--accent)"></i> ${esc(w.title)}</b>
          <div class="kb-meta"><span class="pr-${w.priority}">${({ high: "ด่วน", med: "ปกติ", low: "ไม่เร่งด่วน" })[w.priority]}</span>
            <span><i class="${TKT.woSources[w.source].icon}"></i> ${TKT.woSources[w.source].label}</span><span>${esc(w.zone)}</span><span>${esc(w.team)}</span></div>
          <div class="kb-actions">${i > 0 ? `<button data-wo="${w.id}" data-mv="-1"><i class="fas fa-arrow-left"></i></button>` : ""}
            <button data-wo-map="${w.id}"><i class="fas fa-location-dot"></i> แผนที่</button>
            ${i < order.length - 1 ? `<button data-wo="${w.id}" data-mv="1">${TKT.woStatus[order[i + 1]].label} <i class="fas fa-arrow-right"></i></button>` : ""}</div>
        </div>`).join("") + `</div>`;
    }).join("");
    renderWOmini();
  }
  $("kanban").addEventListener("click", e => {
    const b = e.target.closest("[data-wo]"), m = e.target.closest("[data-wo-map]");
    if (b) {
      const w = TKT.workOrders.find(x => x.id === b.dataset.wo), order = Object.keys(TKT.woStatus);
      w.status = order[order.indexOf(w.status) + +b.dataset.mv];
      renderWork(); drawWO();
    }
    if (m) { const w = TKT.workOrders.find(x => x.id === m.dataset.woMap); go("map"); map.setView(woLatLng(w), 18); }
  });

  // ===========================================================================
  // โครงการ
  // ===========================================================================
  function renderProjects() {
    const ST = { ontrack: "ตามแผน", late: "ล่าช้า", planned: "เตรียมจัดซื้อจัดจ้าง" };
    $("pjGrid").innerHTML = TKT.projects.map(p => {
      const t = TKT.roadTypes[p.type];
      return `<article class="card pj-card"><div class="card-head"><span class="muted small">${p.id}</span><span class="pj-state ${p.status}">${ST[p.status]}</span></div>
        <h3>${t ? `<span class="sw ${p.type}" style="--c:${t.color}"></span>` : '<i class="fas fa-lightbulb" style="color:#FFE29A"></i> '}${esc(p.name)}</h3>
        <div class="pj-sub">${esc(p.contractor)}</div>
        <div class="pj-figs"><div><b>฿${fmt(p.budget / 1e6, 2)}M</b><span>งบประมาณ</span></div><div><b>${p.budget ? Math.round(p.spent / p.budget * 100) : 0}%</b><span>เบิกจ่าย</span></div>
          <div><b>${new Date(p.due).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "2-digit" })}</b><span>กำหนดเสร็จ</span></div></div>
        <div class="pj-top" style="display:flex;justify-content:space-between;font-size:12.5px"><span>ความก้าวหน้างาน</span><b style="font-family:var(--display)">${p.progress}%</b></div>
        <div class="pbar ${p.status === "late" ? "late" : ""}"><span style="width:${p.progress}%"></span></div></article>`;
    }).join("");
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

  // ===========================================================================
  // เริ่มระบบ
  // ===========================================================================
  function renderAll() {
    renderRoadKPI(); renderLightKPI(); renderSpark(); renderAlerts(); renderWOmini(); renderPJmini();
    renderEnergy("energyOv"); renderFilters(); updateBadge();
    if (state.view === "lights") renderLightsView();
    if (state.view === "roads") renderRoadsView();
  }

  TKT.Roads.init();
  TKT.Survey.init();
  initMap();
  initLightsView();
  initRoadsView();
  renderWork(); renderProjects(); renderSystems();

  let lastBad = -1;
  TKT.Lights.onChange(() => {
    renderLightKPI(); renderAlerts(); updateBadge();
    const c = TKT.Lights.counts(), bad = c.warn + c.fault + c.offline;
    if (bad !== lastBad) { lastBad = bad; drawLights(); renderWOmini(); drawWO(); renderFilters(); if (state.view === "lights") renderLightTable(); if (state.view === "work") renderWork(); }
  });
  TKT.Roads.onChange(() => { drawRoads(); renderAll(); });
  let poleCount = TKT.Survey.poles().length;
  TKT.Survey.onChange(() => {
    drawRoads(); renderRoadKPI();
    if (TKT.Survey.poles().length !== poleCount) { poleCount = TKT.Survey.poles().length; TKT.Lights.build(); drawLights(); }
  });

  TKT.Lights.build();
  drawRoads(); drawLights(); drawWO(); renderAll();
  TKT.Lights.startSim();
  tick(); setInterval(tick, 15000); weather();
  setInterval(() => { renderEnergy(state.view === "lights" ? "energyLt" : "energyOv"); drawLights(); }, 5 * 60000);
  window.addEventListener("resize", () => { renderEnergy(state.view === "lights" ? "energyLt" : "energyOv"); renderSpark(); });

  const start = location.hash.slice(1);
  if (TITLES[start]) go(start);
  if (TKT.Roads.mode() === "demo") importOSM(true);   // ครั้งแรก: ลองดึงถนนจริงอัตโนมัติ (ไม่สำเร็จ = ใช้ข้อมูลสาธิต)
})();
