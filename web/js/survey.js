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

  // วาดบนแผนที่ + สแนป
  const PREF = "tkt.infra.sv.prefs.v1";
  const prefs = Object.assign({ tap: true, snap: true }, load(PREF, {}));
  const savePrefs = () => { try { localStorage.setItem(PREF, JSON.stringify(prefs)); } catch (e) { /* ignore */ } };
  let snapLayer, hiLayer, snapMarker, previewLine, snapSegs = [], snapRoadCount = 0, pickingRoad = false, genTarget = null;
  const SNAP_PX = 14, PICK_PX = 30, FOLLOW_PX = 40;
  let hintOverride = false;

  function load(k, fb) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch (e) { return fb; } }
  function persist() {
    try {
      localStorage.setItem(STORE, JSON.stringify(lines));
      localStorage.setItem(STORE_POLES, JSON.stringify(poles));
      if (draft) localStorage.setItem(STORE_DRAFT, JSON.stringify(draft)); else localStorage.removeItem(STORE_DRAFT);
    } catch (e) { /* โหมดส่วนตัว */ }
  }
  function changed() { persist(); listeners.forEach(cb => cb()); }

  // จุดแต่ละจุดอาจมี via = จุดหักของถนนที่เส้นวิ่งผ่านจากจุดก่อนหน้า (วาดตามแนวถนน) — ทุกการคำนวณความยาว/วาด/ส่งออกต้องรวม via
  const segCoords = (pts, i) => [[pts[i].lat, pts[i].lng], ...(pts[i + 1].via || []), [pts[i + 1].lat, pts[i + 1].lng]];
  const pathLen = c => { let m = 0; for (let i = 1; i < c.length; i++) m += TKT.Roads.dist(c[i - 1], c[i]); return m; };
  const segLen = (pts, i) => pathLen(segCoords(pts, i));
  const lenOf = pts => { let m = 0; for (let i = 0; i + 1 < pts.length; i++) m += segLen(pts, i); return m; };
  const pathCoords = (pts, from = 0, to = pts.length - 1) => { const out = [[pts[from].lat, pts[from].lng]]; for (let k = from + 1; k <= to; k++) { (pts[k].via || []).forEach(v => out.push(v)); out.push([pts[k].lat, pts[k].lng]); } return out; };
  const fmtLen = m => (m >= 1000 ? `${(m / 1000).toFixed(2)} กม.` : `${Math.round(m)} ม.`);
  const lineName = l => l.name || (l.from || l.to ? `${l.from || "?"} → ${l.to || "?"}` : "ถนนไม่ระบุชื่อ");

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
      condition: r.cond, coords: pathCoords(l.points, r.fromIdx, r.toIdx)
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
    $("svActiveNameIn").addEventListener("input", () => { if (draft) { draft.name = $("svActiveNameIn").value.trim(); persist(); } });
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

    // วาดบนแผนที่ / สแนป / พิกัดไฟ
    $("svTapMode").checked = !!prefs.tap; $("svSnap").checked = !!prefs.snap;
    $("svTapMode").addEventListener("change", () => { prefs.tap = $("svTapMode").checked; savePrefs(); renderSaved(); mapCursor(); updateHint(); });
    $("svSnap").addEventListener("change", () => { prefs.snap = $("svSnap").checked; savePrefs(); rebuildSnap(); hideSnap(); });
    $("svLoadRoads").addEventListener("click", loadRoads);
    $("svImportRoads").addEventListener("click", () => $("svImportFile").click());
    $("svImportFile").addEventListener("change", async ev => {
      const f = ev.target.files && ev.target.files[0]; ev.target.value = "";
      if (!f) return;
      try { const n = TKT.Roads.importText(await f.text()); toast("นำเข้าเส้นถนน " + n + " เส้นจากไฟล์แล้ว"); }
      catch (e) { toast("นำเข้าไม่สำเร็จ: " + (e && e.message ? e.message : e)); }
    });
    TKT.Roads.onChange(() => rebuildSnap());
    $("svPoleAddLL").addEventListener("click", addPoleFromText);
    $("svPoleLL").addEventListener("keydown", e => { if (e.key === "Enter") addPoleFromText(); });
    $("svGenLine").addEventListener("change", () => {
      const l = lines.find(x => x.id === $("svGenLine").value);
      setGenTarget(l ? { name: lineName(l), coords: pathCoords(l.points) } : null);
    });
    $("svGenPick").addEventListener("click", () => {
      pickingRoad = !pickingRoad;
      $("svGenPick").classList.toggle("primary", pickingRoad);
      $("svGenPick").innerHTML = pickingRoad ? '<i class="fas fa-hand-pointer"></i> คลิกที่ถนนบนแผนที่…' : '<i class="fas fa-hand-pointer"></i> เลือกถนนจากแผนที่';
      if (pickingRoad && !snapRoadCount && !lines.length) toast("ยังไม่มีเส้นถนนในแผนที่ — กด “โหลดเส้นถนนจาก OSM” ก่อน");
      mapCursor();
    });
    $("svGenBtn").addEventListener("click", generatePoles);
    $("svGenUndo").addEventListener("click", undoGenerated);

    selectType(draft?.nextType || selType);
    selectCond(draft?.nextCond || selCond);
    renderPanels();
  }

  function setMode(m) {
    mode = m;
    document.querySelectorAll("[data-svmode]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.svmode === m)));
    $("svRoadPane").hidden = m !== "road";
    $("svPolePane").hidden = m !== "pole";
    mapCursor(); hideSnap(); updateHint();
  }

  function updateHint() {
    const el = $("svHint"); if (!el) return;
    let t = "";
    if (!$("svTapMode").checked) t = "โหมดคลิกแผนที่ปิดอยู่ — ติ๊ก “วาด/ปักด้วยการคลิกบนแผนที่” ด้านบน";
    else if (mode === "pole") t = "คลิกบนแผนที่เพื่อวางเสาไฟ · คลิกหมุดเพื่อดู/แก้รายละเอียด · ลากหมุดเพื่อย้าย";
    else if (!draft) t = "กด “เริ่มวาดเส้นถนน” ที่แผงด้านขวา แล้วคลิกบนแผนที่เพื่อวางจุด";
    else if ($("svSnap").checked && TKT.Router.size().edges) t = draft.points.length ? `กำลังวาด · ${draft.points.length} จุด — เส้นวิ่งตามแนวถนนไปหาเคอร์เซอร์ คลิกเพื่อยืนยันจุด${draft.points.length >= 2 ? " · กด “จบเส้น” เมื่อเสร็จ" : ""}` : "คลิกจุดเริ่มต้นบนถนน — จากนั้นเส้นจะวิ่งตามแนวถนนไปหาเคอร์เซอร์";
    else t = `กำลังวาด · ${draft.points.length} จุด — คลิกบนแผนที่เพื่อต่อเส้น${draft.points.length >= 2 ? " แล้วกด “จบเส้น”" : ""}`;
    el.textContent = t; el.hidden = !t;
  }

  // ---------------------------------------------------------------------------
  // สแนปกับเส้นถนน — เทียบระยะเป็นพิกเซลบนหน้าจอ (ซูมต่างกัน ระยะสแนปเท่ากัน)
  // ---------------------------------------------------------------------------
  function rebuildSnap() {
    const roads = TKT.Roads.all();
    snapSegs = [];
    snapRoadCount = 0;
    roads.forEach(r => {
      if (r.src !== "survey") snapRoadCount++;
      const c = r.coords;
      for (let i = 1; i < c.length; i++) snapSegs.push({ a: c[i - 1], b: c[i], road: r });
    });
    TKT.Router.build(roads.map(r => r.coords));
    if (snapLayer) {
      snapLayer.clearLayers();
      if ($("svSnap").checked) {
        const renderer = L.canvas({ padding: 0.3 });
        roads.filter(r => r.src !== "survey").forEach(r => L.polyline(r.coords, { renderer, color: "#34E5FF", weight: 2, opacity: .55, dashArray: "2 5", interactive: false }).addTo(snapLayer));
      }
    }
    const info = $("svSnapInfo");
    if (info) info.textContent = !$("svSnap").checked ? "สแนปปิดอยู่ — คลิกวางจุดตามตำแหน่งที่คลิกจริง (เหมาะกับถนนเส้นใหม่)"
      : snapSegs.length ? `สแนปได้กับ ${snapRoadCount} เส้นถนนอ้างอิง (เส้นประสีฟ้า) และเส้นที่วาดไว้แล้ว`
      : "ยังไม่มีเส้นถนนให้สแนป — กด “โหลดเส้นถนนจาก OSM” หรือปิดสแนปเพื่อวาดถนนเส้นใหม่";
  }

  // จุดบนเส้นถนนที่ใกล้เคาร์เซอร์สุดภายใน px พิกเซล; คืน {lat,lng,road,vertex} หรือ null
  function snapAt(latlng, px = SNAP_PX, withDraft = true) {
    if (!map) return null;
    const segs = snapSegs.slice();
    if (withDraft && draft && draft.points.length) {                      // จุด/เส้นที่กำลังวาดอยู่ก็สแนปได้ (ต่อปลายเส้น)
      const dp = pathCoords(draft.points);
      if (dp.length === 1) segs.push({ a: dp[0], b: dp[0], road: { name: lineName(draft), coords: dp } });
      for (let i = 1; i < dp.length; i++) segs.push({ a: dp[i - 1], b: dp[i], road: { name: lineName(draft), coords: dp } });
    }
    const z = map.getZoom();
    const mpp = 156543.03 * Math.cos(latlng.lat * Math.PI / 180) / Math.pow(2, z);
    const dm = px * mpp * 1.6, dLat = dm / 111320, dLng = dm / (111320 * Math.cos(latlng.lat * Math.PI / 180));
    const pr = ll => map.project(L.latLng(ll), z);   // พิกเซลทศนิยม (latLngToLayerPoint ปัดเป็นจำนวนเต็ม ทำให้พิกัดเพี้ยน ~2 ม.)
    const P = pr(latlng);
    let best = null, bestD = px + 0.001;
    for (const s of segs) {
      if ((s.a[0] < latlng.lat - dLat && s.b[0] < latlng.lat - dLat) || (s.a[0] > latlng.lat + dLat && s.b[0] > latlng.lat + dLat)) continue;
      if ((s.a[1] < latlng.lng - dLng && s.b[1] < latlng.lng - dLng) || (s.a[1] > latlng.lng + dLng && s.b[1] > latlng.lng + dLng)) continue;
      const A = pr(s.a), B = pr(s.b);
      const vx = B.x - A.x, vy = B.y - A.y, len2 = vx * vx + vy * vy;
      let t = len2 ? ((P.x - A.x) * vx + (P.y - A.y) * vy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const X = A.x + t * vx, Y = A.y + t * vy, d = Math.hypot(P.x - X, P.y - Y);
      if (d < bestD) { bestD = d; best = { x: X, y: Y, road: s.road, vertex: false }; }
    }
    if (!best) return null;
    // ใกล้จุดหักของเส้น (ปลายเส้น/ทางแยก) ภายใน 9px → ดูดไปที่จุดหักนั้น
    let vBest = null, vD = 9;
    for (const s of segs) {
      for (const q of [s.a, s.b]) {
        if (Math.abs(q[0] - latlng.lat) > dLat || Math.abs(q[1] - latlng.lng) > dLng) continue;
        const Q = pr(q), d = Math.hypot(P.x - Q.x, P.y - Q.y);
        if (d < vD) { vD = d; vBest = { x: Q.x, y: Q.y, road: s.road, vertex: true }; }
      }
    }
    const r = vBest || best, ll = map.unproject(L.point(r.x, r.y), z);
    return { lat: ll.lat, lng: ll.lng, road: r.road, vertex: r.vertex };
  }

  const useSnap = ev => $("svSnap").checked !== !!(ev && ev.originalEvent && ev.originalEvent.altKey);
  function snapped(ev, px) { const s = useSnap(ev) ? snapAt(ev.latlng, px) : null; return s || ev.latlng; }

  function hideSnap() { if (snapMarker) snapMarker.remove(); if (previewLine) previewLine.setLatLngs([]); if (hintOverride) { hintOverride = false; updateHint(); } }
  function drawingActive() { return pickingRoad || ($("svTapMode").checked && ((mode === "road" && !!draft) || mode === "pole")); }
  function mapCursor() { const m = $("surveyMap"); if (m) m.classList.toggle("sv-draw", drawingActive()); }

  // วาดตามแนวถนน: ต้องมีเส้นถนนโหลดไว้ + เปิดสแนป (กด Alt สลับชั่วคราว) + กำลังวาดเส้นถนนอยู่
  const followOn = ev => mode === "road" && !!draft && useSnap(ev) && TKT.Router.size().edges > 0;
  // เส้นทางจากจุดสุดท้ายถึง s ตามถนน: "start" = ยังไม่มีจุดก่อนหน้า · {free:true} = จุดก่อนหน้าไม่อยู่บนถนน (ลากตรง) · null = ไม่มีทางถนนเชื่อม
  function routeTo(s) {
    const last = draft.points[draft.points.length - 1];
    if (!last) return "start";
    if (!TKT.Router.onNet(last, 4)) return { coords: [[last.lat, last.lng], [s.lat, s.lng]], free: true };
    return TKT.Router.route(last, s, 12);
  }
  function setHint(t) { const el = $("svHint"); if (el) { el.textContent = t; el.hidden = !t; hintOverride = true; } }
  function moveFollow(ev) {
    const s = snapAt(ev.latlng, FOLLOW_PX, false);
    if (!s) { snapMarker.remove(); previewLine.setLatLngs([]); setHint("วาดได้เฉพาะบนแนวถนน — ขยับเคอร์เซอร์เข้าใกล้เส้นถนน (หรือปิดสแนปเพื่อสร้างถนนเส้นใหม่)"); return; }
    snapMarker.setLatLng([s.lat, s.lng]).setStyle({ radius: s.vertex ? 11 : 8 }).addTo(map);
    const r = routeTo(s);
    if (r === "start") { previewLine.setLatLngs([]); if (hintOverride) { hintOverride = false; updateHint(); } return; }
    if (!r) { previewLine.setStyle({ color: "#FF4D5E", weight: 4, dashArray: "4 6", opacity: .95 }).setLatLngs([[draft.points[draft.points.length - 1].lat, draft.points[draft.points.length - 1].lng], [s.lat, s.lng]]); setHint("ไม่มีเส้นทางถนนเชื่อมถึงจุดนี้"); return; }
    previewLine.setStyle({ color: T(selType).color, weight: 7, dashArray: r.free ? "5 7" : null, opacity: .9 }).setLatLngs(r.coords);
    if (hintOverride) { hintOverride = false; updateHint(); }
  }

  function onMove(ev) {
    if (!drawingActive()) { hideSnap(); return; }
    if (!pickingRoad && followOn(ev)) { moveFollow(ev); return; }
    const s = useSnap(ev) ? snapAt(ev.latlng, pickingRoad ? PICK_PX : SNAP_PX) : null;
    const at = s || ev.latlng;
    if (s) snapMarker.setLatLng([s.lat, s.lng]).setStyle({ radius: s.vertex ? 11 : 8 }).addTo(map); else snapMarker.remove();
    if (mode === "road" && draft && draft.points.length && !pickingRoad) {
      const last = draft.points[draft.points.length - 1];
      previewLine.setLatLngs([[last.lat, last.lng], [at.lat, at.lng]]);
    } else previewLine.setLatLngs([]);
  }

  async function loadRoads() {
    const b = $("svLoadRoads"), html = b.innerHTML;
    b.disabled = true; b.innerHTML = '<i class="fas fa-spinner fa-spin"></i> กำลังโหลด…';
    try { const n = await TKT.Roads.importOSM(); toast(`โหลดเส้นถนน ${n} เส้นจาก OpenStreetMap แล้ว`); }
    catch (e) { toast("โหลดเส้นถนนไม่สำเร็จ: " + (e && e.message ? e.message : e)); }
    finally { b.disabled = false; b.innerHTML = html; }
  }

  // ---------------------------------------------------------------------------
  // พิกัดไฟส่องสว่าง: พิมพ์/วางพิกัด + สร้างเรียงตามแนวถนน
  // ---------------------------------------------------------------------------
  function parseLL(s) {
    const m = String(s || "").match(/(-?\d{1,3}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)/);
    if (!m) return null;
    let a = +m[1], b = +m[2];
    if (Math.abs(a) > 90) [a, b] = [b, a];       // ลองจิจูดมาก่อน → สลับ
    return Math.abs(a) <= 90 && Math.abs(b) <= 180 ? { lat: a, lng: b } : null;
  }
  function addPoleFromText() {
    const p = parseLL($("svPoleLL").value);
    if (!p) { toast("อ่านพิกัดไม่ได้ — ใส่แบบ 16.937636, 103.238805 หรือวางลิงก์ Google Maps"); return; }
    if (TKT.Roads.dist([p.lat, p.lng], TKT.config.center) > 25000 && !confirm("พิกัดนี้อยู่ห่างตัวเมืองท่าคันโทเกิน 25 กม. — ยืนยันว่าถูกต้อง?")) return;
    addPole({ lat: p.lat, lng: p.lng, acc: null });
    $("svPoleLL").value = "";
    if (map) map.setView([p.lat, p.lng], Math.max(map.getZoom(), 18));
  }

  function setGenTarget(t) {
    genTarget = t;
    $("svGenTarget").textContent = t ? `เลือกแล้ว: ${t.name || "ถนนไม่ระบุชื่อ"} · ยาว ${fmtLen(TKT.Roads.lineLen(t.coords))}` : "ยังไม่ได้เลือกถนน";
    if (hiLayer) { hiLayer.clearLayers(); if (t) L.polyline(t.coords, { color: "#FF3DCB", weight: 7, opacity: .8, interactive: false }).addTo(hiLayer); }
  }

  // เดินตามเส้น วางจุดทุก spacing เมตร (เยื้องซ้าย/ขวาตามทิศเส้น)
  function alongLine(coords, spacing, side, off) {
    const lat0 = coords[0][0], kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540;
    const xy = coords.map(c => [(c[1] - coords[0][1]) * kx, (c[0] - lat0) * ky]);
    const out = []; let carry = 0, n = 0;
    for (let i = 1; i < xy.length; i++) {
      const [x1, y1] = xy[i - 1], [x2, y2] = xy[i], L2 = Math.hypot(x2 - x1, y2 - y1);
      if (!L2) continue;
      const ux = (x2 - x1) / L2, uy = (y2 - y1) / L2;
      let d = carry;
      while (d <= L2 + 1e-6) {
        const sgn = side === "left" ? 1 : side === "right" ? -1 : side === "alt" ? (n % 2 ? -1 : 1) : 0;
        const x = x1 + ux * d + (-uy) * off * sgn, y = y1 + uy * d + ux * off * sgn;
        out.push({ lat: lat0 + y / ky, lng: coords[0][1] + x / kx }); n++;
        d += spacing;
      }
      carry = d - L2;
    }
    return out;
  }

  function generatePoles() {
    if (!genTarget || genTarget.coords.length < 2) { toast("เลือกถนนก่อน (จากรายการเส้นที่วาดไว้ หรือกด “เลือกถนนจากแผนที่”)"); return; }
    const spacing = Math.max(5, Math.min(200, +$("svGenSpace").value || 30)), off = Math.max(0, Math.min(30, +$("svGenOff").value || 0));
    const pts = alongLine(genTarget.coords, spacing, $("svGenSide").value, off);
    if (!pts.length) { toast("สร้างไม่ได้ — เส้นสั้นเกินไป"); return; }
    if (pts.length > 500) { toast(`จะได้ ${pts.length} ต้น (เกิน 500) — เพิ่มระยะห่างหรือเลือกถนนที่สั้นลง`); return; }
    const batch = "B" + Date.now().toString(36), at = new Date().toISOString();
    pts.forEach((p, i) => poles.push({
      id: "PL-" + Date.now().toString(36) + "-" + i, lat: +p.lat.toFixed(7), lng: +p.lng.toFixed(7), acc: null, at, batch,
      road: genTarget.name || $("svPoleRoad").value.trim(), watt: +$("svPoleWatt").value, note: `สร้างอัตโนมัติ ทุก ${spacing} ม.`
    }));
    changed(); renderSaved();
    toast(`สร้างเสาไฟ ${pts.length} ต้น ตามแนว ${genTarget.name || "ถนน"} แล้ว`);
  }

  function undoGenerated() {
    const last = poles.slice().reverse().find(p => p.batch);
    if (!last) { toast("ไม่มีชุดที่สร้างอัตโนมัติให้ลบ"); return; }
    const n = poles.filter(p => p.batch === last.batch).length;
    poles = poles.filter(p => p.batch !== last.batch);
    changed(); renderSaved();
    toast(`ลบเสาไฟชุดล่าสุด ${n} ต้นแล้ว`);
  }

  function ensureMap() {
    if (map) return;
    map = L.map("surveyMap", { zoomControl: true }).setView(TKT.config.center, 16);
    const base = {};
    Object.values(TKT.baseMaps).forEach(b => { base[b.label] = L.layerGroup(b.layers.map(([u, o]) => L.tileLayer(u, o))); });
    base[TKT.baseMaps.hybrid.label].addTo(map);
    L.control.layers(base, null, { position: "topright" }).addTo(map);
    snapLayer = L.layerGroup().addTo(map);
    savedLayer = L.layerGroup().addTo(map);
    hiLayer = L.layerGroup().addTo(map);
    draftLayer = L.layerGroup().addTo(map);
    snapMarker = L.circleMarker([0, 0], { radius: 8, color: "#FF3DCB", weight: 3, fillColor: "#fff", fillOpacity: .5, interactive: false });
    previewLine = L.polyline([], { color: "#fff", weight: 3, dashArray: "5 7", opacity: .9, interactive: false }).addTo(map);
    map.on("dragstart", () => { followMe = false; });
    map.on("mousemove", onMove);
    map.on("mouseout", hideSnap);
    map.on("click", e => {
      if (pickingRoad) {
        const s = snapAt(e.latlng, PICK_PX);
        if (!s) { toast("ไม่พบเส้นถนนใกล้จุดที่คลิก — ลองคลิกให้ใกล้เส้นขึ้น หรือโหลดเส้นถนนจาก OSM"); return; }
        pickingRoad = false; $("svGenPick").classList.remove("primary"); $("svGenPick").innerHTML = '<i class="fas fa-hand-pointer"></i> เลือกถนนจากแผนที่';
        $("svGenLine").value = ""; setGenTarget({ name: s.road.name, coords: s.road.coords }); mapCursor(); hideSnap();
        return;
      }
      if (!$("svTapMode").checked) return;
      if (!pickingRoad && followOn(e)) {
        const s = snapAt(e.latlng, FOLLOW_PX, false);
        if (!s) { toast("วาดได้เฉพาะบนแนวถนน — คลิกให้ใกล้เส้นถนน หรือปิด “สแนป” เพื่อสร้างถนนเส้นใหม่"); return; }
        const r = routeTo(s);
        if (!r) { toast("ไม่มีเส้นทางถนนเชื่อมจากจุดก่อนหน้าถึงจุดนี้ (ถนนอาจไม่ต่อกันในข้อมูล OSM)"); return; }
        addPoint({ lat: s.lat, lng: s.lng, acc: null, via: r === "start" || r.free ? [] : r.coords.slice(1, -1).map(c => [+c[0].toFixed(7), +c[1].toFixed(7)]) });
        return;
      }
      const ll = snapped(e);
      const p = { lat: ll.lat, lng: ll.lng, acc: null };
      if (mode === "road" && draft) addPoint(p);
      else if (mode === "pole") addPole(p);
      else if (mode === "road") toast("กรอกชื่อถนน (หรือ จาก–ถึง) แล้วกด “เริ่มสำรวจ” ก่อนจึงจะวาดเส้นได้");
    });
    rebuildSnap(); mapCursor();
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
    draft = { id: "RD-" + Date.now().toString(36), name, from, to, createdAt: new Date().toISOString(), points: [], segments: [], nextType: selType, nextCond: selCond };
    if (watchId === null && !fix) $("svTapMode").checked = true;
    changed(); renderPanels(); updateHint();
    $("svActiveNameIn").value = name;
    toast("เริ่มวาดแล้ว — คลิกบนแผนที่เพื่อวางจุดแรก");
  }

  function markHere() {
    if (!draft) return;
    if (!fix) { toast("ยังไม่ได้ตำแหน่ง GPS — รอสักครู่ หรือเลือกปักจุดด้วยการแตะบนแผนที่"); return; }
    if (fix.acc > FAIR_M) toast(`GPS คลาดเคลื่อน ±${fix.acc} ม. — บันทึกแล้ว แต่ควรยืนที่โล่งแล้วมาร์กใหม่`);
    addPoint({ ...fix });
  }

  function addPoint(p) {
    const point = { lat: +p.lat.toFixed(7), lng: +p.lng.toFixed(7), acc: p.acc, at: new Date().toISOString(), label: "" };
    if (p.via && p.via.length && draft.points.length) point.via = p.via;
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
    if (!draft) return;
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
      L.polyline(segCoords(line.points, i), { color: t.color, weight: 6, opacity: .95, dashArray: t.dash }).addTo(group)
        .bindPopup(`<b>${esc(lineName(line))}</b><br>ช่วงที่ ${i + 1}: ${t.label} · สภาพ${TKT.roadConditions[s.cond]?.label || "-"}<br>ยาว ${fmtLen(segLen(line.points, i))}`);
    });
    line.points.forEach((p, i) => L.circleMarker([p.lat, p.lng], { radius: numbered ? 7 : 4, color: "#fff", weight: 2, fillColor: "#0b1220", fillOpacity: 1 })
      .addTo(group).bindTooltip(numbered ? `${i + 1}${p.label ? " · " + esc(p.label) : ""}` : (p.label ? esc(p.label) : `จุด ${i + 1}`),
        { permanent: !!numbered, direction: "top", offset: [0, -6], className: "survey-tip" }));
  }

  function renderPanels() {
    $("svStartCard").hidden = !!draft;
    $("svActiveCard").hidden = !draft;
    if (draft) { selectType(draft.nextType || selType); selectCond(draft.nextCond || selCond); }
    renderDraft(); renderSaved(); mapCursor(); updateHint();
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
    if (document.activeElement !== $("svActiveNameIn")) $("svActiveNameIn").value = draft.name || "";
    $("svActiveStat").textContent = `${draft.points.length} จุด · ${fmtLen(lenOf(draft.points))}`;
    if (map) drawLine(draftLayer, draft, true);
    updateHint();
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
        <span class="sv-acc">${fmtLen(segLen(draft.points, i))}</span>
      </li>` : ""}`).join("") || `<li class="sv-empty">ยังไม่มีจุด — ไปยืนที่ต้นถนนแล้วกด "มาร์กจุดตรงนี้"</li>`;
  }

  // mini popup รายละเอียดเสาไฟ (คลิกหมุดบนแผนที่) — แก้ถนน/วัตต์/หมายเหตุ, ซูม, ลบ
  function poleHtml(p, i) {
    const src = p.batch ? "สร้างอัตโนมัติตามแนวถนน" : p.acc == null ? "วางบนแผนที่ / ใส่พิกัด" : `GPS ±${p.acc} ม.`;
    const w = [36, 40, 60, 100, 150].map(v => `<option value="${v}"${+p.watt === v ? " selected" : ""}>${v === 36 ? "ฟลูออเรสเซนต์ 36W" : "LED " + v + "W"}</option>`).join("");
    return `<div class="pop pole-pop">
      <h3><i class="fas fa-lightbulb" style="color:#FFD25E"></i> เสาไฟต้นที่ ${i + 1} <span class="tag">ยังไม่เชื่อมตัวควบคุม</span></h3>
      <dl><dt>พิกัด</dt><dd>${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}</dd>
      <dt>ที่มา</dt><dd>${src}</dd>
      <dt>บันทึก</dt><dd>${new Date(p.at).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" })}${p.movedAt ? " · ย้ายแล้ว" : ""}</dd></dl>
      <input class="inp" data-pf="road" placeholder="ถนน / ซอย" value="${esc(p.road)}">
      <select class="inp" data-pf="watt">${w}</select>
      <input class="inp" data-pf="note" placeholder="หมายเหตุ เช่น โคมเอียง" value="${esc(p.note)}">
      <div class="row"><button class="btn sm primary" data-pa="save"><i class="fas fa-check"></i> บันทึก</button>
      <button class="btn sm" data-pa="zoom"><i class="fas fa-search-plus"></i></button>
      <button class="btn sm" data-pa="del"><i class="fas fa-trash"></i> ลบ</button></div></div>`;
  }
  function bindPolePopup(el, p, marker) {
    if (!el) return;
    L.DomEvent.disableClickPropagation(el);
    el.querySelector('[data-pa="save"]').addEventListener("click", () => {
      p.road = el.querySelector('[data-pf="road"]').value.trim(); p.watt = +el.querySelector('[data-pf="watt"]').value; p.note = el.querySelector('[data-pf="note"]').value.trim();
      changed(); renderSaved(); toast("บันทึกข้อมูลเสาไฟแล้ว");
    });
    el.querySelector('[data-pa="zoom"]').addEventListener("click", () => { followMe = false; map.setView([p.lat, p.lng], 19); });
    const del = el.querySelector('[data-pa="del"]');
    del.addEventListener("click", () => {
      if (del.dataset.c !== "1") { del.dataset.c = "1"; del.innerHTML = '<i class="fas fa-trash"></i> กดอีกครั้งเพื่อลบ'; return; }
      poles = poles.filter(x => x.id !== p.id); marker.closePopup(); changed(); renderSaved(); toast("ลบเสาไฟแล้ว");
    });
  }

  function renderSaved() {
    if (savedLayer) {
      savedLayer.clearLayers();
      lines.forEach(l => drawLine(savedLayer, l, false));
      const edit = $("svTapMode").checked;
      poles.forEach((p, i) => {
        const m = L.marker([p.lat, p.lng], { draggable: edit, icon: L.divIcon({ className: "", html: `<div class="pole-dot${edit ? " edit" : ""}"></div>`, iconSize: [16, 16], iconAnchor: [8, 8] }) })
          .addTo(savedLayer).bindTooltip(`เสา ${i + 1}${p.road ? " · " + esc(p.road) : ""}`, { direction: "top", className: "survey-tip", offset: [0, -8] })
          .bindPopup(poleHtml(p, i), { minWidth: 250, maxWidth: 300, offset: [0, -6] });
        m.on("popupopen", ev => bindPolePopup(ev.popup.getElement(), p, m));
        m.on("dragend", e => {
          let ll = m.getLatLng();
          const sn = $("svSnap").checked && !(e.originalEvent && e.originalEvent.altKey) ? snapAt(ll) : null;
          if (sn) ll = L.latLng(sn.lat, sn.lng);
          p.lat = +ll.lat.toFixed(7); p.lng = +ll.lng.toFixed(7); p.acc = null; p.movedAt = new Date().toISOString();
          changed(); renderSaved();
        });
      });
      rebuildSnap();
    }
    const gl = $("svGenLine");
    if (gl) { const cur = gl.value; gl.innerHTML = '<option value="">— เลือกเส้นที่วาดไว้ —</option>' + lines.map(l => `<option value="${l.id}">${esc(lineName(l))}</option>`).join(""); gl.value = lines.some(l => l.id === cur) ? cur : ""; }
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
      geometry: { type: "LineString", coordinates: pathCoords(l.points, r.fromIdx, r.toIdx).map(c => [c[1], c[0]]) }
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
    init, show, hide, toGeoJSON, roadFeatures, setMode, _map: () => map,
    poles: () => poles,
    onChange: cb => listeners.push(cb)
  };
})();
