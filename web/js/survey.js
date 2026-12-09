/**
 * แอปสำรวจภาคสนาม — ต่อยอดจากแอปสำรวจแนวท่อของระบบประปา (tkt-water-smart-system/web/js/pipe-survey.js)
 *
 * โหมด "ถนน": ยืนบนแนวถนนแล้วกด "มาร์กจุดตรงนี้" → ลากเส้นต่อกันตามลำดับ; แต่ละช่วงระบุชนิดผิว + สภาพ
 *   line = { id, name, from, to, createdAt, points: [{lat,lng,acc,at,label}], segments: [{type, cond}] }
 * โหมด "เสาไฟ": ยืนที่โคนเสาแล้วกด "บันทึกเสาไฟตรงนี้"
 *   pole = { id, lat, lng, acc, at, road, watt, note }
 *
 * เก็บใน localStorage ของเครื่องที่สำรวจ (จนกว่าจะมี API ฝั่ง server) → ส่งออก GeoJSON เข้า PostGIS
 */
TKT.Survey = (() => {
  const STORE = "tkt.infra.survey.roads.v1";
  const STORE_DRAFT = "tkt.infra.survey.draft.v1";
  const STORE_POLES = "tkt.infra.survey.poles.v1";
  const GOOD_M = 10, FAIR_M = 25;
  const TYPES = ["asphalt", "concrete", "laterite"];

  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const T = id => TKT.roadTypes[id] || TKT.roadTypes.unknown;

  let lines = load(STORE, []);
  let draft = load(STORE_DRAFT, null);
  let poles = load(STORE_POLES, []);
  let mode = "road", selType = "concrete", selCond = "good";
  let map = null, savedLayer, draftLayer, meMarker, meCircle, watchId = null, fix = null, followMe = true;
  const listeners = [];

  function load(k, fb) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch (e) { return fb; } }
  function persist() {
    try {
      localStorage.setItem(STORE, JSON.stringify(lines));
      localStorage.setItem(STORE_POLES, JSON.stringify(poles));
      if (draft) localStorage.setItem(STORE_DRAFT, JSON.stringify(draft)); else localStorage.removeItem(STORE_DRAFT);
    } catch (e) { /* โหมดส่วนตัว */ }
  }
  function changed() { persist(); listeners.forEach(cb => cb()); }

  const segLen = (a, b) => TKT.Roads.dist([a.lat, a.lng], [b.lat, b.lng]);
  const lenOf = pts => { let m = 0; for (let i = 1; i < pts.length; i++) m += segLen(pts[i - 1], pts[i]); return m; };
  const fmtLen = m => (m >= 1000 ? `${(m / 1000).toFixed(2)} กม.` : `${Math.round(m)} ม.`);
  const lineName = l => l.name || `${l.from || "?"} → ${l.to || "?"}`;

  // ช่วงต่อเนื่องที่ชนิด+สภาพเดียวกัน = 1 feature
  function runs(line) {
    const out = []; let run = null;
    line.segments.forEach((s, i) => {
      if (!run || run.type !== s.type || run.cond !== s.cond) { run = { type: s.type, cond: s.cond, pts: [line.points[i]], fromIdx: i }; out.push(run); }
      run.pts.push(line.points[i + 1]); run.toIdx = i + 1;
    });
    return out;
  }

  function roadFeatures() {
    const out = [];
    lines.forEach(l => runs(l).forEach((r, k) => out.push({
      id: `${l.id}-${k}`, name: lineName(l), type: r.type, src: "survey", highway: "surveyed", owner: "local",
      condition: r.cond, coords: r.pts.map(p => [p.lat, p.lng])
    })));
    return out;
  }

  // ---------------------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------------------
  function init() {
    $("svTypes").innerHTML = TYPES.map(id => `
      <button type="button" class="chip" role="radio" data-type="${id}" aria-checked="false">
        <span class="swatch ${id}" style="--c:${T(id).color}"></span>${T(id).label}</button>`).join("");
    $("svConds").innerHTML = Object.entries(TKT.roadConditions).map(([id, c]) => `
      <button type="button" class="chip" role="radio" data-cond="${id}" aria-checked="false">${c.label}</button>`).join("");
    $("svTypes").addEventListener("click", e => { const c = e.target.closest("[data-type]"); if (c) selectType(c.dataset.type); });
    $("svConds").addEventListener("click", e => { const c = e.target.closest("[data-cond]"); if (c) selectCond(c.dataset.cond); });
    document.querySelectorAll("[data-svmode]").forEach(b => b.addEventListener("click", () => setMode(b.dataset.svmode)));

    $("svStart").addEventListener("click", startLine);
    $("svMark").addEventListener("click", markHere);
    $("svUndo").addEventListener("click", undoPoint);
    $("svCancel").addEventListener("click", cancelLine);
    $("svFinish").addEventListener("click", finishLine);
    $("svPoleMark").addEventListener("click", markPole);
    $("svExport").addEventListener("click", exportGeoJSON);
    $("svLocate").addEventListener("click", () => {
      followMe = true;
      if (fix) map.setView([fix.lat, fix.lng], Math.max(map.getZoom(), 18)); else toast("ยังไม่ได้ตำแหน่ง GPS");
    });

    $("svPoints").addEventListener("change", e => {
      if (!draft) return;
      const seg = e.target.closest("[data-seg]"), pt = e.target.closest("[data-pt]");
      if (seg) draft.segments[+seg.dataset.seg][e.target.dataset.f] = e.target.value;
      if (pt) draft.points[+pt.dataset.pt].label = e.target.value.trim();
      changed(); renderDraft();
    });
    $("svSaved").addEventListener("click", e => {
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      const { act, kind, id } = btn.dataset;
      const item = kind === "pole" ? poles.find(p => p.id === id) : lines.find(l => l.id === id);
      if (!item) return;
      if (act === "zoom") {
        followMe = false;
        if (kind === "pole") map.setView([item.lat, item.lng], 19);
        else map.fitBounds(L.latLngBounds(item.points.map(p => [p.lat, p.lng])), { padding: [24, 24], maxZoom: 19 });
      } else if (act === "del") {
        if (btn.dataset.confirm !== "1") {
          btn.dataset.confirm = "1"; btn.innerHTML = '<i class="fas fa-trash"></i> ยืนยันลบ';
          setTimeout(() => { if (btn.isConnected) { btn.dataset.confirm = ""; btn.innerHTML = '<i class="fas fa-trash"></i>'; } }, 3000);
          return;
        }
        if (kind === "pole") poles = poles.filter(p => p.id !== id); else lines = lines.filter(l => l.id !== id);
        changed(); renderSaved();
      }
    });

    selectType(draft?.nextType || selType);
    selectCond(draft?.nextCond || selCond);
    renderPanels();
  }

  function setMode(m) {
    mode = m;
    document.querySelectorAll("[data-svmode]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.svmode === m)));
    $("svRoadPane").hidden = m !== "road";
    $("svPolePane").hidden = m !== "pole";
  }

  function ensureMap() {
    if (map) return;
    map = L.map("surveyMap", { zoomControl: true }).setView(TKT.config.center, 16);
    const base = {};
    Object.values(TKT.baseMaps).forEach(b => { base[b.label] = L.layerGroup(b.layers.map(([u, o]) => L.tileLayer(u, o))); });
    base[TKT.baseMaps.hybrid.label].addTo(map);
    L.control.layers(base, null, { position: "topright" }).addTo(map);
    savedLayer = L.layerGroup().addTo(map);
    draftLayer = L.layerGroup().addTo(map);
    map.on("dragstart", () => { followMe = false; });
    map.on("click", e => {
      if (!$("svTapMode").checked) return;
      const p = { lat: e.latlng.lat, lng: e.latlng.lng, acc: null };
      if (mode === "road" && draft) addPoint(p);
      else if (mode === "pole") addPole(p);
    });
    renderSaved(); renderDraft();
  }

  function show() { ensureMap(); setTimeout(() => map.invalidateSize(), 60); startGps(); }
  function hide() { stopGps(); }

  // ---------------------------------------------------------------------------
  // GPS
  // ---------------------------------------------------------------------------
  function startGps() {
    if (watchId !== null) return;
    if (!("geolocation" in navigator)) { setGps("error", "อุปกรณ์นี้ไม่มี GPS"); return; }
    setGps("wait", "กำลังหาตำแหน่ง…");
    try { watchId = navigator.geolocation.watchPosition(onFix, onGpsError, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 }); }
    catch (e) { onGpsError({ code: 1 }); }
  }
  function stopGps() { if (watchId !== null) navigator.geolocation.clearWatch(watchId); watchId = null; }

  function onFix(pos) {
    fix = { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: Math.round(pos.coords.accuracy) };
    const ll = [fix.lat, fix.lng];
    if (!meMarker) {
      meCircle = L.circle(ll, { radius: fix.acc, color: "#4C8DFF", weight: 1, fillOpacity: 0.12, interactive: false }).addTo(map);
      meMarker = L.circleMarker(ll, { radius: 8, color: "#fff", weight: 3, fillColor: "#4C8DFF", fillOpacity: 1, interactive: false }).addTo(map);
      map.setView(ll, 18);
    } else {
      meMarker.setLatLng(ll); meCircle.setLatLng(ll).setRadius(fix.acc);
      if (followMe) map.panTo(ll, { animate: true });
    }
    setGps(fix.acc <= GOOD_M ? "good" : fix.acc <= FAIR_M ? "fair" : "poor", `GPS ±${fix.acc} ม.`);
    renderMarkButtons();
  }

  function onGpsError(err) {
    setGps("error", err.code === 1 ? "ไม่ได้รับอนุญาตใช้ GPS" : err.code === 3 ? "หาตำแหน่งไม่ทัน" : "หาตำแหน่งไม่ได้");
    if (err.code === 1) {
      stopGps();
      if (!$("svTapMode").checked) { $("svTapMode").checked = true; toast("ใช้ GPS ไม่ได้ — เปลี่ยนเป็นปักจุดด้วยการแตะบนแผนที่"); }
    }
    renderMarkButtons();
  }
  function setGps(state, text) { $("svGps").dataset.state = state; $("svGpsText").textContent = text; }

  // ---------------------------------------------------------------------------
  // เส้นถนน
  // ---------------------------------------------------------------------------
  function selectType(id) {
    selType = id;
    if (draft) { draft.nextType = id; persist(); }
    document.querySelectorAll("#svTypes [data-type]").forEach(c => c.setAttribute("aria-checked", String(c.dataset.type === id)));
  }
  function selectCond(id) {
    selCond = id;
    if (draft) { draft.nextCond = id; persist(); }
    document.querySelectorAll("#svConds [data-cond]").forEach(c => c.setAttribute("aria-checked", String(c.dataset.cond === id)));
  }

  function startLine() {
    const name = $("svName").value.trim(), from = $("svFrom").value.trim(), to = $("svTo").value.trim();
    if (!name && !(from && to)) { toast("กรอกชื่อถนน หรือ \"จาก–ถึง\" ก่อนเริ่มสำรวจ"); $("svName").focus(); return; }
    draft = { id: "RD-" + Date.now().toString(36), name, from, to, createdAt: new Date().toISOString(), points: [], segments: [], nextType: selType, nextCond: selCond };
    if (watchId === null && !fix) $("svTapMode").checked = true;
    changed(); renderPanels();
  }

  function markHere() {
    if (!draft) return;
    if (!fix) { toast("ยังไม่ได้ตำแหน่ง GPS — รอสักครู่ หรือเลือกปักจุดด้วยการแตะบนแผนที่"); return; }
    if (fix.acc > FAIR_M) toast(`GPS คลาดเคลื่อน ±${fix.acc} ม. — บันทึกแล้ว แต่ควรยืนที่โล่งแล้วมาร์กใหม่`);
    addPoint({ ...fix });
  }

  function addPoint(p) {
    const point = { lat: +p.lat.toFixed(7), lng: +p.lng.toFixed(7), acc: p.acc, at: new Date().toISOString(), label: "" };
    if (draft.points.length) draft.segments.push({ type: selType, cond: selCond });
    draft.points.push(point);
    changed(); renderDraft();
  }

  function undoPoint() {
    if (!draft || !draft.points.length) return;
    draft.points.pop();
    draft.segments.length = Math.max(0, draft.points.length - 1);
    changed(); renderDraft();
  }

  function cancelLine() {
    const btn = $("svCancel");
    if (draft.points.length && btn.dataset.confirm !== "1") {
      btn.dataset.confirm = "1"; btn.innerHTML = '<i class="fas fa-times"></i> กดอีกครั้งเพื่อทิ้ง';
      setTimeout(() => { btn.dataset.confirm = ""; btn.innerHTML = '<i class="fas fa-times"></i> ยกเลิก'; }, 3000);
      return;
    }
    btn.dataset.confirm = ""; btn.innerHTML = '<i class="fas fa-times"></i> ยกเลิก';
    draft = null; changed(); renderPanels();
  }

  function finishLine() {
    if (draft.points.length < 2) { toast("ต้องมาร์กอย่างน้อย 2 จุดจึงจะเป็นเส้นถนน"); return; }
    const { nextType, nextCond, ...line } = draft;
    lines.push(line); draft = null;
    $("svName").value = ""; $("svFrom").value = line.to || ""; $("svTo").value = "";
    changed(); renderPanels();
    toast(`บันทึก ${lineName(line)} แล้ว (${fmtLen(lenOf(line.points))})`);
  }

  // ---------------------------------------------------------------------------
  // เสาไฟ
  // ---------------------------------------------------------------------------
  function markPole() {
    if (!fix) { toast("ยังไม่ได้ตำแหน่ง GPS — รอสักครู่ หรือเลือกปักจุดด้วยการแตะบนแผนที่"); return; }
    if (fix.acc > FAIR_M) toast(`GPS คลาดเคลื่อน ±${fix.acc} ม. — บันทึกแล้ว แต่ควรตรวจตำแหน่งอีกครั้ง`);
    addPole({ ...fix });
  }
  function addPole(p) {
    poles.push({
      id: "PL-" + Date.now().toString(36), lat: +p.lat.toFixed(7), lng: +p.lng.toFixed(7), acc: p.acc, at: new Date().toISOString(),
      road: $("svPoleRoad").value.trim(), watt: +$("svPoleWatt").value, note: $("svPoleNote").value.trim()
    });
    $("svPoleNote").value = "";
    changed(); renderSaved();
    toast(`บันทึกเสาไฟต้นที่ ${poles.length} แล้ว`);
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  function drawLine(group, line, numbered) {
    line.segments.forEach((s, i) => {
      const a = line.points[i], b = line.points[i + 1], t = T(s.type);
      L.polyline([[a.lat, a.lng], [b.lat, b.lng]], { color: t.color, weight: 6, opacity: .95, dashArray: t.dash }).addTo(group)
        .bindPopup(`<b>${esc(lineName(line))}</b><br>ช่วงที่ ${i + 1}: ${t.label} · สภาพ${TKT.roadConditions[s.cond]?.label || "-"}<br>ยาว ${fmtLen(segLen(a, b))}`);
    });
    line.points.forEach((p, i) => L.circleMarker([p.lat, p.lng], { radius: numbered ? 7 : 4, color: "#fff", weight: 2, fillColor: "#0b1220", fillOpacity: 1 })
      .addTo(group).bindTooltip(numbered ? `${i + 1}${p.label ? " · " + esc(p.label) : ""}` : (p.label ? esc(p.label) : `จุด ${i + 1}`),
        { permanent: !!numbered, direction: "top", offset: [0, -6], className: "survey-tip" }));
  }

  function renderPanels() {
    $("svStartCard").hidden = !!draft;
    $("svActiveCard").hidden = !draft;
    if (draft) { selectType(draft.nextType || selType); selectCond(draft.nextCond || selCond); }
    renderDraft(); renderSaved();
  }

  function renderMarkButtons() {
    ["svMark", "svPoleMark"].forEach(id => {
      const b = $(id); if (!b) return;
      b.disabled = !fix; b.classList.toggle("is-poor", !!fix && fix.acc > FAIR_M);
    });
  }

  function renderDraft() {
    renderMarkButtons();
    if (draftLayer) draftLayer.clearLayers();
    if (!draft) return;
    $("svActiveName").textContent = lineName(draft);
    $("svActiveStat").textContent = `${draft.points.length} จุด · ${fmtLen(lenOf(draft.points))}`;
    if (map) drawLine(draftLayer, draft, true);
    const opt = (src, sel) => Object.entries(src).map(([id, v]) => `<option value="${id}"${id === sel ? " selected" : ""}>${v.label}</option>`).join("");
    const typeSrc = Object.fromEntries(TYPES.map(id => [id, T(id)]));
    $("svPoints").innerHTML = draft.points.map((p, i) => `
      <li data-pt="${i}">
        <span class="sv-num">${i + 1}</span>
        <input type="text" aria-label="ชื่อจุดที่ ${i + 1}" placeholder="ชื่อจุด เช่น แยกวัด" value="${esc(p.label)}">
        <span class="sv-acc">${p.acc == null ? "แตะแผนที่" : "±" + p.acc + " ม."}</span>
      </li>
      ${i < draft.segments.length ? `
      <li class="sv-seg" data-seg="${i}">
        <span class="swatch ${draft.segments[i].type}" style="--c:${T(draft.segments[i].type).color}"></span>
        <select data-f="type" aria-label="ชนิดผิวช่วง ${i + 1}–${i + 2}">${opt(typeSrc, draft.segments[i].type)}</select>
        <select data-f="cond" aria-label="สภาพช่วง ${i + 1}–${i + 2}">${opt(TKT.roadConditions, draft.segments[i].cond)}</select>
        <span class="sv-acc">${fmtLen(segLen(p, draft.points[i + 1]))}</span>
      </li>` : ""}`).join("") || `<li class="sv-empty">ยังไม่มีจุด — ไปยืนที่ต้นถนนแล้วกด "มาร์กจุดตรงนี้"</li>`;
  }

  function renderSaved() {
    if (savedLayer) {
      savedLayer.clearLayers();
      lines.forEach(l => drawLine(savedLayer, l, false));
      poles.forEach((p, i) => L.circleMarker([p.lat, p.lng], { radius: 7, color: "#0b1220", weight: 2, fillColor: "#FFE29A", fillOpacity: 1 })
        .addTo(savedLayer).bindTooltip(`เสา ${i + 1}${p.road ? " · " + esc(p.road) : ""}`, { direction: "top", className: "survey-tip" }));
    }
    $("svCount").textContent = `${lines.length} สาย · ${poles.length} เสา`;
    const li = lines.slice().reverse().map(l => {
      const used = [...new Set(l.segments.map(s => s.type))].map(id => `<span class="swatch ${id}" title="${T(id).label}" style="--c:${T(id).color}"></span>`).join("");
      return `<li><div class="sv-line-main"><b>${esc(lineName(l))}</b><span>${l.points.length} จุด · ${fmtLen(lenOf(l.points))} ${used}</span></div>
        <button class="icon-btn" data-act="zoom" data-kind="line" data-id="${l.id}" aria-label="ดูบนแผนที่"><i class="fas fa-search-location"></i></button>
        <button class="icon-btn" data-act="del" data-kind="line" data-id="${l.id}" aria-label="ลบ"><i class="fas fa-trash"></i></button></li>`;
    });
    const lp = poles.slice().reverse().map(p => `<li><div class="sv-line-main"><b><i class="fas fa-lightbulb" style="color:#FFE29A"></i> ${esc(p.road || "เสาไฟ")} · ${p.watt}W</b>
        <span>${p.acc == null ? "แตะแผนที่" : "±" + p.acc + " ม."} · ${new Date(p.at).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "short" })}${p.note ? " · " + esc(p.note) : ""}</span></div>
        <button class="icon-btn" data-act="zoom" data-kind="pole" data-id="${p.id}" aria-label="ดูบนแผนที่"><i class="fas fa-search-location"></i></button>
        <button class="icon-btn" data-act="del" data-kind="pole" data-id="${p.id}" aria-label="ลบ"><i class="fas fa-trash"></i></button></li>`);
    $("svSaved").innerHTML = li.concat(lp).join("") || `<li class="sv-empty">ยังไม่มีข้อมูลที่บันทึก</li>`;
  }

  function toast(msg) { (TKT.toast || alert)(msg); }

  // ---------------------------------------------------------------------------
  // GeoJSON (LineString ต่อช่วงชนิดเดียวกัน + Point ต่อเสาไฟ) → นำเข้า PostGIS
  // ---------------------------------------------------------------------------
  function toGeoJSON() {
    const features = [];
    lines.forEach(l => runs(l).forEach(r => features.push({
      type: "Feature",
      properties: {
        kind: "road", survey_id: l.id, name: l.name, route_from: l.from, route_to: l.to,
        from_point: l.points[r.fromIdx].label || `จุด ${r.fromIdx + 1}`, to_point: l.points[r.toIdx].label || `จุด ${r.toIdx + 1}`,
        surface: r.type, surface_th: T(r.type).label, condition: r.cond, length_m: Math.round(lenOf(r.pts)),
        surveyed_at: l.createdAt, source: "gps_survey"
      },
      geometry: { type: "LineString", coordinates: r.pts.map(p => [p.lng, p.lat]) }
    })));
    poles.forEach(p => features.push({
      type: "Feature",
      properties: { kind: "streetlight_pole", pole_id: p.id, road: p.road, watt: p.watt, note: p.note, gps_accuracy_m: p.acc, surveyed_at: p.at, source: "gps_survey" },
      geometry: { type: "Point", coordinates: [p.lng, p.lat] }
    }));
    return { type: "FeatureCollection", features };
  }

  function exportGeoJSON() {
    if (!lines.length && !poles.length) { toast("ยังไม่มีข้อมูลที่บันทึก"); return; }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(toGeoJSON(), null, 2)], { type: "application/geo+json" }));
    a.download = `tkt-infra-survey-${new Date().toISOString().slice(0, 10)}.geojson`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  return {
    init, show, hide, toGeoJSON, roadFeatures,
    poles: () => poles,
    onChange: cb => listeners.push(cb)
  };
})();
