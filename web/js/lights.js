/**
 * ไฟสาธารณะอัจฉริยะ — ทะเบียนเสาไฟจากการสำรวจ GPS + ตารางเปิด-ปิดตามดวงอาทิตย์
 *
 * ไม่มีเสาจำลอง/ตัวจำลองเหตุการณ์อีกแล้ว:
 *   - เสาทุกต้นมาจากแอปสำรวจภาคสนาม (TKT.Survey.poles())
 *   - สถานะเริ่มต้น "unmonitored" = ยังไม่เชื่อมตัวควบคุมโคม (ไม่รู้ว่าติด/ดับ — ไม่นับเป็นปกติหรือผิดปกติ)
 *   - ตัวเลขสถานะ/ความพร้อมใช้งาน/ไฟที่ติดอยู่ คิดจากเสาที่เชื่อมตัวควบคุมแล้วเท่านั้น (ตอนนี้ = 0)
 *   - เมื่อต่อ LoRaWAN/MQTT จริง ให้เรียก TKT.Lights.applyTelemetry(id, { status, reason, rssi, lastSeen, burnH })
 *
 * light = { id, lat, lng, road, zone, watt, real, status, reason, mode, dim, lastSeen, burnH, rssi, note }
 */
TKT.Lights = (() => {
  const SCHED_KEY = "tkt.infra.light.schedule.v1";
  const listeners = [];
  let lights = [];
  let alerts = [];
  let schedule = Object.assign({ onOffsetMin: 10, offOffsetMin: 15, dimFrom: "23:00", dimTo: "04:30", dimLevel: 50 },
    (() => { try { return JSON.parse(localStorage.getItem(SCHED_KEY)) || {}; } catch (e) { return {}; } })());

  // ---------------------------------------------------------------------------
  // เวลาพระอาทิตย์ขึ้น/ตก (สูตร NOAA แบบย่อ แม่นยำ ~1 นาที)
  // ---------------------------------------------------------------------------
  // เวลาทั้งหมดคิดตามเวลาประเทศไทย (UTC+7) ไม่ขึ้นกับ timezone ของเครื่องที่เปิด
  const BKK = 7 * 3600e3;
  function sunTimes(when, lat, lng) {
    const date = new Date(when.getTime() + BKK);
    const Y = date.getUTCFullYear(), Mo = date.getUTCMonth(), D = date.getUTCDate();
    const rad = Math.PI / 180;
    const N = Math.floor((Date.UTC(Y, Mo, D) - Date.UTC(Y, 0, 0)) / 864e5);
    const g = 2 * Math.PI / 365 * (N - 1);
    const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
    const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
    const ha = Math.acos(Math.cos(90.833 * rad) / (Math.cos(lat * rad) * Math.cos(decl)) - Math.tan(lat * rad) * Math.tan(decl)) / rad;
    const utcMin = s => 720 - 4 * (lng + s * ha) - eqt;
    const mk = m => new Date(Date.UTC(Y, Mo, D) + m * 60000);
    return { sunrise: mk(utcMin(1)), sunset: mk(utcMin(-1)) };
  }

  const hm = s => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
  const minOfDay = d => Math.floor(((d.getTime() + BKK) % 864e5) / 60000);

  // สัดส่วนความสว่างตามตาราง ณ เวลา t (0 = ปิด, 1 = เต็ม)
  function scheduledLevel(t) {
    const { sunrise, sunset } = sunTimes(t, TKT.config.center[0], TKT.config.center[1]);
    const m = minOfDay(t);
    const on = minOfDay(sunset) + schedule.onOffsetMin, off = minOfDay(sunrise) - schedule.offOffsetMin;
    const lit = m >= on || m < off;
    if (!lit) return 0;
    const df = hm(schedule.dimFrom), dt = hm(schedule.dimTo);
    const dimmed = df > dt ? (m >= df || m < dt) : (m >= df && m < dt);
    return dimmed ? schedule.dimLevel / 100 : 1;
  }

  const monitored = l => l.status !== "unmonitored";

  // ระดับความสว่างที่ "คาดว่า" เป็น (0–1) — เสาที่ยังไม่เชื่อมตัวควบคุม = 0 (ไม่รู้สถานะจริง จึงไม่แสดงว่าติด)
  function levelOf(l, t = new Date()) {
    if (!monitored(l)) return 0;
    if (l.status === "fault" || l.status === "offline") return 0;
    if (l.mode === "off") return 0;
    if (l.mode === "on") return (l.dim ?? 100) / 100;
    return scheduledLevel(t);
  }

  // ---------------------------------------------------------------------------
  // ทะเบียนเสาไฟ = เสาที่สำรวจด้วย GPS
  // ---------------------------------------------------------------------------
  const telemetry = {};   // id → ข้อมูลจากตัวควบคุมจริง (ว่างจนกว่าจะต่ออุปกรณ์)

  function build() {
    const poles = TKT.Survey ? TKT.Survey.poles() : [];
    lights = poles.map((p, i) => Object.assign({
      id: p.id && /^TKT-P-/.test(p.id) ? p.id : `TKT-P-${String(i + 1).padStart(4, "0")}`,
      lat: +(+p.lat).toFixed(6), lng: +(+p.lng).toFixed(6),
      road: p.road || "ไม่ระบุถนน", zone: p.zone || "-", watt: p.watt || 60, real: true,
      status: "unmonitored", reason: "", mode: "auto", dim: 100,
      lastSeen: null, burnH: null, rssi: null, note: p.note || "", surveyedAt: p.at || null
    }, telemetry[`TKT-P-${String(i + 1).padStart(4, "0")}`] || {}));
    changed();
  }

  // สำหรับต่อ LoRaWAN/MQTT จริงภายหลัง
  function applyTelemetry(id, data) {
    telemetry[id] = Object.assign(telemetry[id] || {}, data);
    const l = lights.find(x => x.id === id);
    if (l) { Object.assign(l, data); changed(); }
  }

  function setSchedule(patch) {
    Object.assign(schedule, patch);
    try { localStorage.setItem(SCHED_KEY, JSON.stringify(schedule)); } catch (e) { /* ignore */ }
    changed();
  }

  // ---------------------------------------------------------------------------
  // สรุปผล
  // ---------------------------------------------------------------------------
  function counts() {
    const c = { ok: 0, warn: 0, fault: 0, offline: 0, unmonitored: 0, lit: 0, total: lights.length, monitored: 0 };
    const now = new Date();
    lights.forEach(l => { c[l.status] = (c[l.status] || 0) + 1; if (monitored(l)) c.monitored++; if (levelOf(l, now) > 0) c.lit++; });
    return c;
  }
  // % พร้อมใช้งานของเสาที่เชื่อมตัวควบคุมแล้ว — ไม่มีเสาที่เชื่อมเลย = null (ไม่แต่งตัวเลข)
  function availability() {
    const m = lights.filter(monitored);
    if (!m.length) return null;
    return +(m.filter(l => l.status === "ok" || l.status === "warn").length / m.length * 100).toFixed(1);
  }

  // พลังงานรายชั่วโมงของคืนนี้ — "ประมาณการ" จากวัตต์ของเสาที่ขึ้นทะเบียน × ตารางเวลา (ไม่ใช่ค่าที่วัดจริง)
  function energyProfile(day = new Date()) {
    const working = lights.filter(l => l.status !== "fault" && l.status !== "offline");
    const fullKW = working.reduce((s, l) => s + l.watt, 0) / 1000;
    const hours = [];
    for (let k = 0; k < 24; k++) {
      const h = (k + 12) % 24;                    // เริ่มกราฟที่เที่ยงวัน → เห็นทั้งคืนต่อเนื่อง
      const dayStart = Math.floor((day.getTime() + BKK) / 864e5) * 864e5 - BKK;   // เที่ยงคืนวันนี้ (เวลาไทย)
      const t = new Date(dayStart + h * 3600e3 + (h < 12 ? 864e5 : 0));
      let lvl = 0, any = 0;
      for (let m = 0; m < 60; m += 5) { const tt = new Date(t.getTime() + m * 60000); const v = scheduledLevel(tt); lvl += v; any += v > 0 ? 1 : 0; }
      hours.push({ h, actual: +(fullKW * lvl / 12).toFixed(1), full: +(fullKW * any / 12).toFixed(1) });
    }
    const actual = hours.reduce((s, x) => s + x.actual, 0), full = hours.reduce((s, x) => s + x.full, 0);
    return { hours, actual, full, saved: full - actual, savedBaht: (full - actual) * TKT.config.tariffBahtPerKWh, poles: working.length };
  }

  // ---------------------------------------------------------------------------
  // วาดบนแผนที่
  // ---------------------------------------------------------------------------
  function draw(group, filter, onPick) {
    group.clearLayers();
    const renderer = group._tktRenderer || (group._tktRenderer = L.canvas({ padding: 0.3, tolerance: 6 }));
    const now = new Date();
    const rim = document.documentElement.dataset.theme === "light" ? "#ffffff" : "#0a101c";
    lights.filter(filter).forEach(l => {
      const lvl = levelOf(l, now), st = TKT.lightStatus[l.status] || TKT.lightStatus.unmonitored;
      if (lvl > 0) L.circleMarker([l.lat, l.lng], { renderer, radius: 4 + 5 * lvl, stroke: false, fillColor: "#FFE29A", fillOpacity: 0.08 + 0.1 * lvl, interactive: false }).addTo(group);
      const m = L.circleMarker([l.lat, l.lng], {
        renderer, radius: l.status === "ok" || l.status === "unmonitored" ? 4.6 : 6, color: rim, weight: 1.6,
        fillColor: l.status === "ok" && lvl > 0 ? "#FFD25E" : st.color, fillOpacity: 1
      }).addTo(group);
      m.on("click", e => { L.DomEvent.stop(e); onPick && onPick(l, e.latlng); });
    });
  }

  function changed() { listeners.forEach(cb => cb()); }

  return {
    build, applyTelemetry, setSchedule, counts, availability, energyProfile, levelOf, sunTimes, scheduledLevel, draw,
    all: () => lights, get: id => lights.find(l => l.id === id), alerts: () => alerts,
    schedule: () => ({ ...schedule }),
    onChange: cb => listeners.push(cb)
  };
})();
