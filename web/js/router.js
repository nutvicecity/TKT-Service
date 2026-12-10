/**
 * TKT.Router — หาเส้นทางตามแนวถนนจากเครือข่ายเส้นถนนที่โหลดไว้ (OSM + เส้นที่วาดไว้แล้ว)
 *
 * ใช้ตอนวาดถนนแบบ "ตามแนวถนน": คลิกจุดแรกบนถนน แล้วเส้นจะวิ่งไปตามถนนจากจุดนั้นถึงเคอร์เซอร์
 * (เส้นทางสั้นสุดบนเครือข่ายถนน) ไม่ลากตรงทะลุที่ว่าง
 *
 *   build(listOfPolylines)   polyline = [[lat,lng],...]  → สร้างกราฟ (จุดหักที่พิกัดตรงกันถือเป็นจุดเชื่อมต่อ/ทางแยก)
 *   route(a, b, tolM)        a,b = {lat,lng} ที่อยู่บนถนน (ห่างเส้น ≤ tolM เมตร) → { coords:[[lat,lng],...], lengthM } | null
 *   onNet(p, tolM)           จุดนี้อยู่บนเครือข่ายถนนไหม
 *
 * ทำงานบนระนาบเมตรท้องถิ่น (equirectangular) — พอแม่นสำหรับพื้นที่เทศบาล
 */
TKT.Router = (() => {
  let lat0 = 16.94, lng0 = 103.24, kx = 106500, ky = 110540;
  let nodes = [];          // {lat,lng,x,y}
  let adj = [];            // adj[i] = [{to, w}]
  let edges = [];          // {a,b,len}  (a,b = ดัชนี node)
  let edgeGrid = null;

  const key = (la, lo) => la.toFixed(6) + "," + lo.toFixed(6);

  function build(lines) {
    nodes = []; adj = []; edges = [];
    const first = lines.find(l => l && l.length);
    if (first) { lat0 = first[0][0]; lng0 = first[0][1]; kx = 111320 * Math.cos(lat0 * Math.PI / 180); }
    const index = new Map();
    const node = (la, lo) => {
      const k = key(la, lo);
      let i = index.get(k);
      if (i === undefined) { i = nodes.length; index.set(k, i); nodes.push({ lat: la, lng: lo, x: (lo - lng0) * kx, y: (la - lat0) * ky }); adj.push([]); }
      return i;
    };
    for (const line of lines) {
      for (let i = 1; i < line.length; i++) {
        const a = node(line[i - 1][0], line[i - 1][1]), b = node(line[i][0], line[i][1]);
        if (a === b) continue;
        const len = Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y);
        const e = edges.length; edges.push({ a, b, len });
        adj[a].push({ to: b, w: len, e }); adj[b].push({ to: a, w: len, e });
      }
    }
    // ตารางกริด 100 ม. เร่งการหาเส้นที่ใกล้จุดหนึ่ง
    edgeGrid = new Map();
    const G = 100;
    edges.forEach((e, i) => {
      const A = nodes[e.a], B = nodes[e.b];
      const x0 = Math.floor(Math.min(A.x, B.x) / G), x1 = Math.floor(Math.max(A.x, B.x) / G);
      const y0 = Math.floor(Math.min(A.y, B.y) / G), y1 = Math.floor(Math.max(A.y, B.y) / G);
      for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
        const k = gx + "," + gy; let c = edgeGrid.get(k); if (!c) edgeGrid.set(k, c = []); c.push(i);
      }
    });
    return { nodes: nodes.length, edges: edges.length };
  }

  // จุดบนเส้นที่ใกล้สุด (เมตร) — คืน { e, t, x, y, d } หรือ null ถ้าไกลกว่า tolM
  function project(p, tolM) {
    if (!edges.length) return null;
    const px = (p.lng - lng0) * kx, py = (p.lat - lat0) * ky, G = 100, r = Math.ceil(tolM / G);
    const gx = Math.floor(px / G), gy = Math.floor(py / G);
    let best = null, seen = new Set();
    for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
      const c = edgeGrid.get((gx + dx) + "," + (gy + dy)); if (!c) continue;
      for (const ei of c) {
        if (seen.has(ei)) continue; seen.add(ei);
        const e = edges[ei], A = nodes[e.a], B = nodes[e.b];
        const vx = B.x - A.x, vy = B.y - A.y, l2 = vx * vx + vy * vy;
        let t = l2 ? ((px - A.x) * vx + (py - A.y) * vy) / l2 : 0; t = Math.max(0, Math.min(1, t));
        const x = A.x + t * vx, y = A.y + t * vy, d = Math.hypot(px - x, py - y);
        if (d <= tolM && (!best || d < best.d)) best = { e: ei, t, x, y, d };
      }
    }
    return best;
  }
  const toLL = (x, y) => [lat0 + y / ky, lng0 + x / kx];
  const onNet = (p, tolM = 3) => !!project(p, tolM);

  function route(a, b, tolM = 12) {
    const pa = project(a, tolM), pb = project(b, tolM);
    if (!pa || !pb) return null;
    const A = toLL(pa.x, pa.y), B = toLL(pb.x, pb.y);
    // อยู่เส้นเดียวกัน → ตรงตามเส้นนั้น
    if (pa.e === pb.e) return { coords: [A, B], lengthM: Math.abs(pa.t - pb.t) * edges[pa.e].len };
    const N = nodes.length, S = N, T = N + 1;
    const extra = new Map();   // เส้นเชื่อมชั่วคราวของจุดเริ่ม/จุดจบ (ตัดเส้นที่มันอยู่ให้เป็นสองท่อน)
    const addX = (u, v, w) => { let l = extra.get(u); if (!l) extra.set(u, l = []); l.push({ to: v, w }); };
    const attach = (p, id) => {
      const e = edges[p.e], d1 = p.t * e.len, d2 = (1 - p.t) * e.len;
      addX(id, e.a, d1); addX(e.a, id, d1); addX(id, e.b, d2); addX(e.b, id, d2);
    };
    attach(pa, S); attach(pb, T);
    const pos = id => id === S ? { x: pa.x, y: pa.y } : id === T ? { x: pb.x, y: pb.y } : nodes[id];
    const h = id => { const q = pos(id); return Math.hypot(q.x - pb.x, q.y - pb.y); };
    const dist = new Map([[S, 0]]), prev = new Map(), done = new Set();
    const heap = [[h(S), S]];
    const push = it => { heap.push(it); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { let l = 2 * i + 1, r = l + 1, m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
    let found = false;
    while (heap.length) {
      const [, u] = pop();
      if (done.has(u)) continue; done.add(u);
      if (u === T) { found = true; break; }
      const du = dist.get(u);
      const nb = (u < N ? adj[u] : []).concat(extra.get(u) || []);
      for (const { to, w } of nb) {
        const nd = du + w;
        if (nd < (dist.has(to) ? dist.get(to) : Infinity)) { dist.set(to, nd); prev.set(to, u); push([nd + h(to), to]); }
      }
    }
    if (!found) return null;
    const ids = []; for (let u = T; u !== undefined; u = prev.get(u)) ids.push(u);
    ids.reverse();
    const coords = ids.map(id => id === S ? A : id === T ? B : [nodes[id].lat, nodes[id].lng]);
    return { coords, lengthM: dist.get(T) };
  }

  return { build, route, onNet, project: (p, tol = 12) => { const r = project(p, tol); return r ? { ...r, lat: toLL(r.x, r.y)[0], lng: toLL(r.x, r.y)[1] } : null; }, size: () => ({ nodes: nodes.length, edges: edges.length }) };
})();
