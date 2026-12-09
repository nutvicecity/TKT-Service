/**
 * ไฟสาธารณะอัจฉริยะ — ทะเบียนเสาไฟ + ตัวจำลองตัวควบคุมโคม (จนกว่าจะต่ออุปกรณ์จริงผ่าน LoRaWAN/MQTT)
 *
 * light = { id, lat, lng, road, zone, watt, real, status, reason, mode, dim, lastSeen, burnH }
 *   real: true = ตำแหน่งเสาจากการสำรวจ GPS, false = จำลองวางตามแนวถนน
 *   mode: auto (ตามตารางเวลา) | on | off (สั่งด้วยมือ)
 */
TKT.Lights = (() => {
  const SCHED_KEY = "tkt.infra.light.schedule.v1";
  const listeners = [];
  let lights = [];
  let alerts = [];
  let history7 = [];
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

  function levelOf(l, t = new Date()) {
    if (l.status === "fault" || l.status === "offline") return 0;
    if (l.mode === "off") return 0;
    if (l.mode === "on") return (l.dim ?? 100) / 100;
    return scheduledLevel(t);
  }

  // ---------------------------------------------------------------------------
  // สร้างทะเบียนเสาไฟ (จำลองตามแนวถนนในรัศมีชุมชน + เสาจริงจากการสำรวจ)
  // ---------------------------------------------------------------------------
  function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

  function zoneOf(lat, lng) {
    const [cLat, cLng] = TKT.config.center;
    const a = Math.atan2(lat - cLat, lng - cLng);
    return "หมู่ " + (1 + ((Math.floor(((a + Math.PI) / (2 * Math.PI)) * 8) + 3) % 8));
  }

  const WARN = ["แรงดันไฟต่ำกว่าเกณฑ์", "กระแสรั่วลงดิน", "อุณหภูมิโคมสูง", "ชั่วโมงใช้งานใกล้ครบอายุ LED"];
  const FAULT = ["หลอดไม่ติด (กระแส = 0)", "ไดรเวอร์ LED เสีย", "เบรกเกอร์ตัด"];

  function build() {
    const r = rng(41), c = TKT.config.center, R = TKT.config.lightRadiusM, step = TKT.config.lightSpacingM;
    const sim = [];
    const roads = TKT.Roads.all().filter(rd => rd.src !== "survey" && rd.highway !== "track" && rd.highway !== "service")
      .sort((a, b) => TKT.Roads.dist(c, a.coords[0]) - TKT.Roads.dist(c, b.coords[0]));
    for (const rd of roads) {
      let carry = r() * step;
      for (let i = 1; i < rd.coords.length; i++) {
        const a = rd.coords[i - 1], b = rd.coords[i], d = TKT.Roads.dist(a, b);
        for (let s = carry; s < d; s += step) {
          const f = s / d, p = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
          if (TKT.Roads.dist(c, p) <= R) sim.push({ p, rd });
        }
        carry = ((carry - d) % step + step) % step;
      }
      if (sim.length >= TKT.config.maxSimLights) break;
    }
    const real = TKT.Survey ? TKT.Survey.poles() : [];
    lights = real.map((p, i) => mkLight(`TKT-P-${String(i + 1).padStart(4, "0")}`, p.lat, p.lng, p.road || "ไม่ระบุถนน", p.watt || 60, true, r))
      .concat(sim.slice(0, TKT.config.maxSimLights).map((s, i) =>
        mkLight(`TKT-L-${String(i + 1).padStart(4, "0")}`, s.p[0], s.p[1], s.rd.name || TKT.Roads.HW_LABEL[s.rd.highway] || "ถนนไม่มีชื่อ", s.rd.highway === "primary" || s.rd.highway === "tertiary" ? 100 : (r() < .7 ? 60 : 40), false, r)));
    // ประวัติความพร้อมใช้งาน 7 วัน (จำลอง)
    const r2 = rng(7);
    history7 = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(); d.setDate(d.getDate() - (6 - i));
      return { date: d, pct: i === 6 ? availability() : +(97.6 + r2() * 1.6).toFixed(1) };
    });
    alerts = lights.filter(l => l.status !== "ok").slice(0, 6).map((l, i) => mkAlert(l, new Date(Date.now() - (i + 1) * 37 * 60000)));
    changed();
  }

  function mkLight(id, lat, lng, road, watt, real, r) {
    const x = r();
    const status = x < 0.004 ? "offline" : x < 0.011 ? "fault" : x < 0.022 ? "warn" : "ok";
    return {
      id, lat: +lat.toFixed(6), lng: +lng.toFixed(6), road, zone: zoneOf(lat, lng), watt, real, status,
      reason: status === "warn" ? WARN[Math.floor(r() * WARN.length)] : status === "fault" ? FAULT[Math.floor(r() * FAULT.length)] : status === "offline" ? "ไม่ได้รับสัญญาณเกิน 3 รอบ" : "",
      mode: "auto", dim: 100,
      lastSeen: new Date(Date.now() - (status === "offline" ? 3 * 3600e3 : r() * 900e3)),
      burnH: Math.round(2000 + r() * 30000),
      rssi: -Math.round(85 + r() * 30)
    };
  }

  function mkAlert(l, at = new Date()) {
    const s = TKT.lightStatus[l.status];
    return { at, level: l.status, lightId: l.id, text: `${s.label}: ${l.id} · ${l.road} (${l.zone})`, reason: l.reason };
  }

  // ---------------------------------------------------------------------------
  // ตัวจำลองเหตุการณ์ (แทนข้อความ uplink จากตัวควบคุมโคม)
  // ---------------------------------------------------------------------------
  let simTimer = null;
  function startSim() {
    if (simTimer) return;
    const r = rng(Date.now() % 100000);
    simTimer = setInterval(() => {
      if (!lights.length) return;
      const now = new Date();
      lights.forEach(l => { if (l.status !== "offline" && r() < 0.15) l.lastSeen = now; });
      const x = r();
      if (x < 0.22) {
        const l = lights[Math.floor(r() * lights.length)];
        if (l.status === "ok") {
          const y = r();
          l.status = y < 0.55 ? "warn" : y < 0.9 ? "fault" : "offline";
          l.reason = l.status === "warn" ? WARN[Math.floor(r() * WARN.length)] : l.status === "fault" ? FAULT[Math.floor(r() * FAULT.length)] : "ไม่ได้รับสัญญาณเกิน 3 รอบ";
          push(mkAlert(l, now));
          if (l.status === "fault") autoWorkOrder(l);
        }
      } else if (x < 0.34) {
        const bad = lights.filter(l => l.status !== "ok");
        if (bad.length) {
          const l = bad[Math.floor(r() * bad.length)];
          l.status = "ok"; l.reason = ""; l.lastSeen = now;
          push({ at: now, level: "ok", lightId: l.id, text: `กลับมาปกติ: ${l.id} · ${l.road}`, reason: "ได้รับสัญญาณ/ค่ากระแสปกติ" });
        }
      }
      history7[6].pct = availability();
      changed();
    }, 4000);
  }

  function push(a) { alerts.unshift(a); alerts = alerts.slice(0, 40); }

  function autoWorkOrder(l) {
    TKT.workOrders.unshift({
      id: "WO-AUTO-" + l.id.slice(-4) + "-" + String(Date.now()).slice(-4),
      title: `โคมดับอัตโนมัติ ${l.id} (${l.reason})`, cat: "light", source: "sensor", status: "new", priority: "med",
      zone: l.zone, lat: l.lat, lng: l.lng, at: new Date().toISOString(), team: "-"
    });
  }

  // ---------------------------------------------------------------------------
  // คำสั่ง (จำลอง downlink)
  // ---------------------------------------------------------------------------
  function command(ids, mode, dim) {
    const set = new Set(ids);
    lights.forEach(l => { if (set.has(l.id)) { l.mode = mode; if (dim != null) l.dim = dim; } });
    push({ at: new Date(), level: "cmd", lightId: ids.length === 1 ? ids[0] : null,
      text: `ส่งคำสั่ง ${({ auto: "กลับโหมดอัตโนมัติ", on: "เปิด", off: "ปิด" })[mode]}${dim != null && mode === "on" ? ` (${dim}%)` : ""} → ${ids.length === 1 ? ids[0] : ids.length.toLocaleString() + " ดวง"}`, reason: "downlink ผ่าน LoRaWAN (จำลอง)" });
    changed();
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
    const c = { ok: 0, warn: 0, fault: 0, offline: 0, lit: 0, total: lights.length, real: 0 };
    const now = new Date();
    lights.forEach(l => { c[l.status]++; if (levelOf(l, now) > 0) c.lit++; if (l.real) c.real++; });
    return c;
  }
  function availability() {
    if (!lights.length) return 0;
    const good = lights.filter(l => l.status === "ok" || l.status === "warn").length;
    return +(good / lights.length * 100).toFixed(1);
  }

  // พลังงานรายชั่วโมงของคืนนี้: ตามตาราง (หรี่ไฟ) เทียบกับเปิดเต็ม 100% ทั้งคืน
  function energyProfile(day = new Date()) {
    const working = lights.filter(l => l.status === "ok" || l.status === "warn");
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
    return { hours, actual, full, saved: full - actual, savedBaht: (full - actual) * TKT.config.tariffBahtPerKWh };
  }

  // ---------------------------------------------------------------------------
  // วาดบนแผนที่
  // ---------------------------------------------------------------------------
  function draw(group, filter, onPick) {
    group.clearLayers();
    const renderer = group._tktRenderer || (group._tktRenderer = L.canvas({ padding: 0.3, tolerance: 4 }));
    const now = new Date();
    lights.filter(filter).forEach(l => {
      const lvl = levelOf(l, now), st = TKT.lightStatus[l.status];
      if (lvl > 0) L.circleMarker([l.lat, l.lng], { renderer, radius: 4 + 5 * lvl, stroke: false, fillColor: "#FFE29A", fillOpacity: 0.08 + 0.1 * lvl, interactive: false }).addTo(group);
      const m = L.circleMarker([l.lat, l.lng], {
        renderer, radius: l.status === "ok" ? 3.6 : 5.5, color: l.status === "ok" ? "rgba(10,16,28,.9)" : "#0a101c", weight: 1.5,
        fillColor: l.status === "ok" && lvl > 0 ? "#FFE9A8" : st.color, fillOpacity: 1
      }).addTo(group);
      m.on("click", e => { L.DomEvent.stop(e); onPick && onPick(l, e.latlng); });
    });
  }

  function changed() { listeners.forEach(cb => cb()); }

  return {
    build, startSim, command, setSchedule, counts, availability, energyProfile, levelOf, sunTimes, scheduledLevel, draw,
    all: () => lights, get: id => lights.find(l => l.id === id), alerts: () => alerts, history7: () => history7,
    schedule: () => ({ ...schedule }),
    onChange: cb => listeners.push(cb)
  };
})();
