/**
 * ทะเบียนถนน — รวมเส้นถนนจากแอปสำรวจ GPS / OpenStreetMap (ทางเลือก, ประมาณการ), จัดประเภทผิว และวาดบนแผนที่
 *
 * road = { id, name, type, src, highway, owner, condition, coords: [[lat,lng],...], lengthM }
 *   src: survey | staff | osm | estimate
 *   owner: local (เทศบาลดูแล) | doh (กรมทางหลวง/ทางหลวงชนบท — อยู่นอกความรับผิดชอบ)
 */
TKT.Roads = (() => {
  const OSM_CACHE = "tkt.infra.osm.v1";
  const OVERRIDES = "tkt.infra.road.overrides.v1";
  const OVERPASS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.nchc.org.tw/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter"
  ];

  let base = [];            // ถนนที่ดึงจาก OSM (ว่างจนกว่าจะกดดึง)
  let mode = "none";        // none | osm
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
    const errs = [];
    for (const url of OVERPASS) {
      const host = url.replace(/^https?:\/\//, "").split("/")[0];
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 45000);
        const res = await fetch(url, { method: "POST", body: "data=" + encodeURIComponent(q), signal: ctl.signal,
          headers: { "Content-Type": "application/x-www-form-urlencoded" } });
        clearTimeout(timer);
        if (!res.ok) throw new Error("HTTP " + res.status);
        const text = await res.text();
        let json;
        try { json = JSON.parse(text); } catch (x) { throw new Error("เซิร์ฟเวอร์ตอบผิดรูปแบบ (ไม่พร้อมใช้งาน)"); }
        if (json && json.error) throw new Error(/banned/i.test(json.error) ? "ถูกบล็อกการใช้งาน" : String(json.error).slice(0, 60));
        const roads = fromOverpass(json);
        if (!roads.length) throw new Error("ไม่พบถนนในกรอบพื้นที่");
        fetchedAt = new Date().toISOString();
        save(OSM_CACHE, { fetchedAt, bbox: TKT.config.bbox, roads });
        base = roads; mode = "osm";
        changed();
        return roads.length;
      } catch (err) { errs.push(host + ": " + (err && err.name === "AbortError" ? "หมดเวลา" : err && err.message ? err.message : err)); }
    }
    throw new Error("เซิร์ฟเวอร์ OSM ฟรีใช้ไม่ได้ในขณะนี้ — ลอง “นำเข้าไฟล์ถนน” แทน (" + errs.join(" | ") + ")");
  }

  // นำเข้าจากไฟล์: Overpass JSON (ดาวน์โหลดจาก overpass-turbo.eu → Export → raw OSM data) หรือ GeoJSON เส้น (LineString/MultiLineString)
  function importText(text) {
    let json;
    try { json = JSON.parse(text); } catch (e) { throw new Error("ไฟล์ไม่ใช่ JSON/GeoJSON"); }
    let roads;
    if (json && Array.isArray(json.elements)) roads = fromOverpass(json);
    else if (json && (json.type === "FeatureCollection" || json.type === "Feature")) {
      const feats = json.type === "Feature" ? [json] : json.features || [];
      roads = [];
      feats.forEach((f, i) => {
        const g = f.geometry || {}, p = f.properties || {};
        const lines = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
        lines.forEach((ln, j) => {
          const coords = ln.map(c => [+(+c[1]).toFixed(6), +(+c[0]).toFixed(6)]).filter(c => isFinite(c[0]) && isFinite(c[1]));
          if (coords.length < 2) return;
          const t = p.highway;
          roads.push({ id: "imp-" + (p["@id"] || p.id || i) + "-" + j, name: p["name:th"] || p.name || "", ref: p.ref || "",
            type: SURFACE[p.surface] || GUESS[t] || "unknown", src: SURFACE[p.surface] ? "osm" : "estimate", highway: t || "road",
            owner: DOH.has(t) ? "doh" : "local", lanes: null, widthM: null, condition: null, coords, lengthM: lineLen(coords) });
        });
      });
    } else throw new Error("ไม่รู้จักรูปแบบไฟล์");
    if (!roads.length) throw new Error("ไม่พบเส้นถนนในไฟล์");
    fetchedAt = new Date().toISOString();
    save(OSM_CACHE, { fetchedAt, bbox: TKT.config.bbox, roads });
    base = roads; mode = "osm";
    changed();
    return roads.length;
  }

  // ---------------------------------------------------------------------------
  // รวมข้อมูล
  // ---------------------------------------------------------------------------
  function init() {
    const cache = load(OSM_CACHE, null);
    if (cache && cache.roads && cache.roads.length && String(cache.bbox) === String(TKT.config.bbox)) {
      base = cache.roads; fetchedAt = cache.fetchedAt; mode = "osm";
    }
  }

  // ล้างเส้นถนนที่ดึงจาก OSM (เหลือเฉพาะที่สำรวจเอง/แก้เอง)
  function clearOSM() {
    base = []; mode = "none"; fetchedAt = null;
    try { localStorage.removeItem(OSM_CACHE); } catch (e) { /* ignore */ }
    changed();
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
  const SRC_LABEL = { survey: "สำรวจ GPS แล้ว", staff: "เจ้าหน้าที่ยืนยัน", osm: "จาก OpenStreetMap", estimate: "ประมาณการ — รอสำรวจ" };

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
    init, all, stats, draw, importOSM, importText, clearOSM, setOverride,
    mode: () => mode, fetchedAt: () => fetchedAt,
    lineLen, dist, HW_LABEL, SRC_LABEL,
    onChange: cb => listeners.push(cb),
    _fromOverpass: fromOverpass
  };
})();
