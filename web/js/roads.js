/**
 * ทะเบียนถนน — รวมเส้นถนนจาก OpenStreetMap / แอปสำรวจ / ข้อมูลสาธิต, จัดประเภทผิว และวาดบนแผนที่
 *
 * road = { id, name, type, src, highway, owner, condition, coords: [[lat,lng],...], lengthM }
 *   src: survey | staff | osm | estimate | demo
 *   owner: local (เทศบาลดูแล) | doh (กรมทางหลวง/ทางหลวงชนบท — อยู่นอกความรับผิดชอบ)
 */
TKT.Roads = (() => {
  const OSM_CACHE = "tkt.infra.osm.v1";
  const OVERRIDES = "tkt.infra.road.overrides.v1";
  const OVERPASS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter"
  ];

  let base = [];            // ถนนจาก OSM หรือสาธิต
  let mode = "none";        // osm | demo
  let fetchedAt = null;
  let overrides = load(OVERRIDES, {});
  const listeners = [];

  function load(k, fb) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch (e) { return fb; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage เต็ม/โหมดส่วนตัว */ } }

  const dist = (a, b) => {
    const R = 6371000, toR = Math.PI / 180;
    const dLa = (b[0] - a[0]) * toR, dLo = (b[1] - a[1]) * toR;
    const h = Math.sin(dLa / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLo / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  const lineLen = c => { let m = 0; for (let i = 1; i < c.length; i++) m += dist(c[i - 1], c[i]); return m; };

  // ---------------------------------------------------------------------------
  // OpenStreetMap → ประเภทผิวถนน
  // ---------------------------------------------------------------------------
  const SURFACE = {
    asphalt: "asphalt", chipseal: "asphalt", paved: "asphalt", "asphalt;concrete": "asphalt",
    concrete: "concrete", "concrete:plates": "concrete", "concrete:lanes": "concrete", paving_stones: "concrete", sett: "concrete",
    unpaved: "laterite", gravel: "laterite", fine_gravel: "laterite", compacted: "laterite", dirt: "laterite",
    ground: "laterite", earth: "laterite", sand: "laterite", laterite: "laterite", mud: "laterite", pebblestone: "laterite"
  };
  // ไม่มีแท็ก surface → ประมาณการจากลำดับชั้นถนน (ถนนในหมู่บ้านไทยส่วนใหญ่เป็น คสล., ทางไร่นาเป็นลูกรัง)
  const GUESS = {
    trunk: "asphalt", primary: "asphalt", secondary: "asphalt", tertiary: "asphalt",
    unclassified: "concrete", residential: "concrete", living_street: "concrete", service: "concrete",
    track: "laterite", road: "unknown"
  };
  const DOH = new Set(["trunk", "primary", "secondary"]);
  const HW_LABEL = {
    trunk: "ทางหลวงสายหลัก", primary: "ทางหลวงแผ่นดิน", secondary: "ทางหลวงสายรอง", tertiary: "ถนนสายหลักท้องถิ่น",
    unclassified: "ถนนเชื่อมหมู่บ้าน", residential: "ถนนในชุมชน/ซอย", living_street: "ซอยในชุมชน", service: "ทางเข้าออก",
    track: "ทางเกษตร", road: "ถนน (ไม่ระบุ)"
  };

  function fromOverpass(json) {
    return (json.elements || []).filter(e => e.type === "way" && e.geometry && e.geometry.length > 1).map(w => {
      const t = w.tags || {};
      const surf = SURFACE[t.surface];
      const coords = w.geometry.map(g => [+g.lat.toFixed(6), +g.lon.toFixed(6)]);
      return {
        id: "osm-" + w.id,
        name: t["name:th"] || t.name || (t.ref ? `ทางหลวง ${t.ref}` : ""),
        ref: t.ref || "",
        type: surf || GUESS[t.highway] || "unknown",
        src: surf ? "osm" : "estimate",
        highway: t.highway,
        owner: DOH.has(t.highway) ? "doh" : "local",
        lanes: t.lanes ? +t.lanes : null,
        widthM: t.width ? parseFloat(t.width) : null,
        condition: null,
        coords,
        lengthM: lineLen(coords)
      };
    });
  }

  async function importOSM() {
    const [s, w, n, e] = TKT.config.bbox;
    const q = `[out:json][timeout:60];
      way["highway"~"^(trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|track|road)$"]
         ["service"!~"driveway|parking_aisle|drive-through"]["access"!~"private|no"](${s},${w},${n},${e});
      out tags geom;`;
    let lastErr;
    for (const url of OVERPASS) {
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 45000);
        const res = await fetch(url, { method: "POST", body: "data=" + encodeURIComponent(q), signal: ctl.signal,
          headers: { "Content-Type": "application/x-www-form-urlencoded" } });
        clearTimeout(timer);
        if (!res.ok) throw new Error("HTTP " + res.status);
        const roads = fromOverpass(await res.json());
        if (!roads.length) throw new Error("ไม่พบถนนในกรอบพื้นที่");
        fetchedAt = new Date().toISOString();
        save(OSM_CACHE, { fetchedAt, bbox: TKT.config.bbox, roads });
        base = roads; mode = "osm";
        changed();
        return roads.length;
      } catch (err) { lastErr = err; }
    }
    throw lastErr;
  }

  // ---------------------------------------------------------------------------
  // ข้อมูลสาธิต (ใช้เมื่อโหลด OSM ไม่ได้ เช่น เปิดแบบออฟไลน์) — ไม่ใช่เส้นถนนจริง
  // ---------------------------------------------------------------------------
  function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

  function demoRoads() {
    const r = rng(2569), [cLat, cLng] = TKT.config.center;
    const mLat = 1 / 111320, mLng = 1 / (111320 * Math.cos(cLat * Math.PI / 180));
    const P = (x, y) => [+(cLat + y * mLat).toFixed(6), +(cLng + x * mLng).toFixed(6)];
    const wobble = (pts, amp) => pts.map(([x, y], i) => (i === 0 || i === pts.length - 1) ? [x, y] : [x + (r() - .5) * amp, y + (r() - .5) * amp]);
    const out = [];
    const add = (name, type, highway, ptsXY, cond) => {
      const coords = wobble(ptsXY, 40).map(([x, y]) => P(x, y));
      out.push({ id: "demo-" + out.length, name, type, src: "demo", highway, owner: DOH.has(highway) ? "doh" : "local",
        condition: cond || null, coords, lengthM: lineLen(coords) });
    };
    // ทางหลวงผ่านเมือง + ถนนสายหลักเทศบาล
    add("ทางหลวงแผ่นดิน (สาธิต)", "asphalt", "primary", [[-3600, -900], [-1800, -400], [0, 0], [1600, 500], [3400, 1300]]);
    add("ถนนเทศบาล 1 (สาธิต)", "asphalt", "tertiary", [[-300, -2600], [-150, -1200], [0, 0], [120, 1400], [200, 2700]]);
    add("ถนนเทศบาล 3 (สาธิต)", "asphalt", "tertiary", [[-2200, 900], [-1000, 800], [200, 900], [1500, 1000]], "fair");
    // กริดถนนในชุมชน (คอนกรีต)
    for (let i = -5; i <= 5; i++) {
      if (i === 0) continue;
      const x = i * 230;
      add(`ซอยเทศบาล ${i + 6} (สาธิต)`, r() < .85 ? "concrete" : "asphalt", "residential", [[x, -900 - r() * 400], [x + 30, 0], [x - 20, 950 + r() * 400]], r() < .12 ? "poor" : null);
    }
    for (let j = -3; j <= 3; j++) {
      if (j === 0) continue;
      const y = j * 300;
      add(`ถนนชุมชนหมู่ ${j + 4} (สาธิต)`, "concrete", "residential", [[-1300 - r() * 300, y], [0, y + 20], [1300 + r() * 300, y - 30]]);
    }
    // ถนนลูกรัง/เกษตรรอบนอก
    const spokes = [[-3200, -2400], [-3400, 1800], [2800, -2600], [3300, 2600], [600, -3300], [-1200, 3100], [3600, -400], [-3700, 300]];
    spokes.forEach(([x, y], k) => add(`ทางเกษตรสาย ${k + 1} (สาธิต)`, k % 3 === 2 ? "concrete" : "laterite", "track",
      [[x * .38, y * .38], [x * .7, y * .65], [x, y]], k % 4 === 1 ? "poor" : null));
    add("ถนนเลียบอ่างเก็บน้ำ (สาธิต)", "laterite", "track", [[1600, -900], [2300, -1500], [3000, -1400], [3500, -900]], "fair");
    return out;
  }

  // ---------------------------------------------------------------------------
  // รวมข้อมูล
  // ---------------------------------------------------------------------------
  function init() {
    const cache = load(OSM_CACHE, null);
    if (cache && cache.roads && cache.roads.length && String(cache.bbox) === String(TKT.config.bbox)) {
      base = cache.roads; fetchedAt = cache.fetchedAt; mode = "osm";
    } else {
      base = demoRoads(); mode = "demo";
    }
  }

  function surveyRoads() {
    return (TKT.Survey ? TKT.Survey.roadFeatures() : []).map(f => ({ ...f, coords: f.coords, lengthM: lineLen(f.coords) }));
  }

  function all() {
    const list = base.map(r => {
      const o = overrides[r.id];
      return o ? { ...r, ...o, src: o.type && o.type !== r.type ? "staff" : (o.confirmed ? "staff" : r.src) } : r;
    });
    return list.concat(surveyRoads());
  }

  function setOverride(id, patch) {
    overrides[id] = { ...(overrides[id] || {}), ...patch, confirmed: true, at: new Date().toISOString() };
    save(OVERRIDES, overrides);
    changed();
  }

  function stats(filterFn = r => r.owner === "local") {
    const list = all().filter(filterFn);
    const km = { asphalt: 0, concrete: 0, laterite: 0, unknown: 0 };
    let verified = 0, total = 0, poor = 0;
    list.forEach(r => {
      const k = r.lengthM / 1000;
      km[r.type] = (km[r.type] || 0) + k; total += k;
      if (["survey", "staff", "osm"].includes(r.src)) verified += k;
      if (r.condition === "poor") poor += k;
    });
    return { km, total, verified, poor, count: list.length };
  }

  function changed() { listeners.forEach(cb => cb()); }

  // ---------------------------------------------------------------------------
  // วาดบนแผนที่ (canvas renderer: เส้น OSM อาจมีหลายพันเส้น)
  // ---------------------------------------------------------------------------
  const SRC_LABEL = { survey: "สำรวจ GPS แล้ว", staff: "เจ้าหน้าที่ยืนยัน", osm: "จาก OpenStreetMap", estimate: "ประมาณการ — รอสำรวจ", demo: "ข้อมูลสาธิต" };

  function draw(group, filter, onPick) {
    group.clearLayers();
    const renderer = group._tktRenderer || (group._tktRenderer = L.canvas({ padding: 0.3, tolerance: 6 }));
    all().filter(filter).sort((a, b) => weightOf(a) - weightOf(b)).forEach(r => {
      const t = TKT.roadTypes[r.type] || TKT.roadTypes.unknown;
      const w = weightOf(r);
      L.polyline(r.coords, { renderer, color: t.color, weight: w + 6, opacity: 0.16, interactive: false, lineCap: "round" }).addTo(group);
      const line = L.polyline(r.coords, { renderer, color: t.color, weight: w, opacity: r.src === "estimate" ? 0.75 : 0.95, dashArray: t.dash, lineCap: "round" }).addTo(group);
      line.on("click", e => { L.DomEvent.stop(e); onPick && onPick(r, e.latlng); });
    });
  }
  function weightOf(r) {
    return ({ trunk: 5, primary: 5, secondary: 4.5, tertiary: 4 }[r.highway]) || (r.highway === "track" ? 2.5 : 3);
  }

  return {
    init, all, stats, draw, importOSM, setOverride,
    mode: () => mode, fetchedAt: () => fetchedAt,
    lineLen, dist, HW_LABEL, SRC_LABEL,
    onChange: cb => listeners.push(cb),
    _fromOverpass: fromOverpass
  };
})();
