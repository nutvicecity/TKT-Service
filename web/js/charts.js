/**
 * กราฟ SVG น้ำหนักเบา (ไม่พึ่งไลบรารี) — เส้น 2px, กริดจาง, มี tooltip/crosshair เมื่อชี้
 */
TKT.Charts = (() => {
  const NS = "http://www.w3.org/2000/svg";
  const tip = () => document.getElementById("tip");

  function showTip(html, x, y) {
    const t = tip(); t.innerHTML = html; t.hidden = false;
    const r = t.getBoundingClientRect();
    t.style.left = Math.min(window.innerWidth - r.width - 8, x + 14) + "px";
    t.style.top = Math.max(8, y - r.height - 10) + "px";
  }
  function hideTip() { tip().hidden = true; }

  // พื้นที่ + เส้น หลายชุด แกนเดียว: series = [{key,label,color,dash,fill}], rows = [{x, key:val}]
  function area(el, rows, series, opts = {}) {
    const W = el.clientWidth || 420, H = (el.clientHeight || 180) - 22;   // 22px = แถว legend
    const p = { l: 36, r: 10, t: 12, b: 22 };
    const max = Math.max(1, ...rows.flatMap(r => series.map(s => r[s.key]))) * 1.12;
    const x = i => p.l + i * (W - p.l - p.r) / (rows.length - 1);
    const y = v => H - p.b - v / max * (H - p.t - p.b);
    const ticks = 4;
    let g = "";
    for (let k = 0; k <= ticks; k++) {
      const v = max / ticks * k;
      g += `<line x1="${p.l}" x2="${W - p.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${p.l - 6}" y="${y(v) + 3}" class="ax" text-anchor="end">${v >= 10 ? Math.round(v) : v.toFixed(1)}</text>`;
    }
    rows.forEach((r, i) => { if (i % (opts.every || 3) === 0) g += `<text x="${x(i)}" y="${H - 6}" class="ax" text-anchor="middle">${r.x}</text>`; });
    const defs = series.map((s, n) => `<linearGradient id="${el.id}g${n}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity=".38"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient>`).join("");
    const paths = series.map((s, n) => {
      const d = rows.map((r, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(r[s.key]).toFixed(1)}`).join("");
      return (s.fill ? `<path d="${d}L${x(rows.length - 1)},${y(0)}L${x(0)},${y(0)}Z" fill="url(#${el.id}g${n})"/>` : "") +
        `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" ${s.dash ? `stroke-dasharray="${s.dash}"` : ""}/>`;
    }).join("");
    const legend = series.map(s => `<span><i style="background:${s.color}${s.dash ? ";background:repeating-linear-gradient(90deg," + s.color + " 0 4px,transparent 4px 7px)" : ""}"></i>${s.label}</span>`).join("");
    el.innerHTML = `<div class="legend">${legend}</div><svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="none">
      <defs>${defs}</defs>${g}${paths}<line class="xhair" x1="0" x2="0" y1="${p.t}" y2="${H - p.b}" visibility="hidden"/>
      ${series.map((s, n) => `<circle class="xdot" data-n="${n}" r="4" fill="${s.color}" stroke="#0b1220" stroke-width="2" visibility="hidden"/>`).join("")}
      <rect x="${p.l}" y="0" width="${W - p.l - p.r}" height="${H}" fill="transparent" class="hit"/></svg>`;
    const svg = el.querySelector("svg"), xh = svg.querySelector(".xhair"), dots = svg.querySelectorAll(".xdot");
    svg.querySelector(".hit").addEventListener("mousemove", e => {
      const b = svg.getBoundingClientRect();
      const px = (e.clientX - b.left) * W / b.width;
      const i = Math.max(0, Math.min(rows.length - 1, Math.round((px - p.l) / ((W - p.l - p.r) / (rows.length - 1)))));
      xh.setAttribute("x1", x(i)); xh.setAttribute("x2", x(i)); xh.setAttribute("visibility", "visible");
      dots.forEach((d, n) => { d.setAttribute("cx", x(i)); d.setAttribute("cy", y(rows[i][series[n].key])); d.setAttribute("visibility", "visible"); });
      showTip(`<b>${rows[i].label || rows[i].x}</b>` + series.map(s => `<div><i style="background:${s.color}"></i>${s.label}: <b>${rows[i][s.key].toLocaleString()}</b> ${opts.unit || ""}</div>`).join(""), e.clientX, e.clientY);
    });
    svg.querySelector(".hit").addEventListener("mouseleave", () => { xh.setAttribute("visibility", "hidden"); dots.forEach(d => d.setAttribute("visibility", "hidden")); hideTip(); });
  }

  // วงแหวนเปอร์เซ็นต์
  function ring(svg, pct, label) {
    const r = 50, c = 2 * Math.PI * r, f = pct == null ? 0 : Math.max(0, Math.min(1, pct / 100));
    svg.innerHTML = `
      <defs><linearGradient id="ringG" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#3DDC84"/><stop offset="1" stop-color="#2BD9FE"/></linearGradient></defs>
      <circle cx="60" cy="60" r="${r}" fill="none" class="ring-track" stroke-width="9"/>
      <circle cx="60" cy="60" r="${r}" fill="none" stroke="url(#ringG)" stroke-width="9" stroke-linecap="round"
        stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 60 60)" class="ring-arc"/>
      <text x="60" y="60" text-anchor="middle" class="ring-val">${pct == null ? "—" : pct.toFixed(1) + "%"}</text>
      <text x="60" y="78" text-anchor="middle" class="ring-lbl">${label}</text>`;
  }

  // สปาร์กไลน์ 7 วันพร้อมจุดและ tooltip
  function spark(el, pts) {
    const W = el.clientWidth || 300, H = 70, p = { l: 6, r: 6, t: 12, b: 18 };
    const min = Math.min(...pts.map(d => d.v)) - 0.5, max = Math.max(...pts.map(d => d.v)) + 0.3;
    const x = i => p.l + i * (W - p.l - p.r) / (pts.length - 1), y = v => p.t + (1 - (v - min) / (max - min)) * (H - p.t - p.b);
    const d = pts.map((q, i) => `${i ? "L" : "M"}${x(i)},${y(q.v)}`).join("");
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}">
      <path d="${d}L${x(pts.length - 1)},${H - p.b}L${x(0)},${H - p.b}Z" fill="rgba(43,217,254,.10)"/>
      <path d="${d}" fill="none" stroke="#2BD9FE" stroke-width="2"/>
      ${pts.map((q, i) => `<circle cx="${x(i)}" cy="${y(q.v)}" r="${i === pts.length - 1 ? 5 : 3.5}" fill="${i === pts.length - 1 ? "#2BD9FE" : "#0b1220"}" stroke="#2BD9FE" stroke-width="2"/>
        <circle cx="${x(i)}" cy="${y(q.v)}" r="12" fill="transparent" data-i="${i}" class="hitdot"/>
        <text x="${x(i)}" y="${H - 4}" class="ax" text-anchor="middle">${q.x}</text>`).join("")}
    </svg>`;
    el.querySelectorAll(".hitdot").forEach(c => {
      c.addEventListener("mousemove", e => { const q = pts[+c.dataset.i]; showTip(`<b>${q.label}</b><div>พร้อมใช้งาน <b>${q.v}%</b></div>`, e.clientX, e.clientY); });
      c.addEventListener("mouseleave", hideTip);
    });
  }

  return { area, ring, spark, showTip, hideTip };
})();
