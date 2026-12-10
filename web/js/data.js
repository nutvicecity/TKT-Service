/**
 * TKT Infra — ค่าตั้งต้นของแดชบอร์ดกองช่าง เทศบาลตำบลท่าคันโท
 *
 * ไม่มีข้อมูลตัวอย่างอีกแล้ว — เริ่มจากว่าง แล้วเติมข้อมูลจริง:
 *   ถนน    : แอปสำรวจภาคสนาม (GPS) · เจ้าหน้าที่แก้ชนิดผิวบนแผนที่ · (ทางเลือก) ดึงเส้นจาก OpenStreetMap = ประมาณการ
 *   หลอดไฟ : ตำแหน่งเสาจากการสำรวจ GPS — สถานะ "ยังไม่เชื่อมตัวควบคุม" จนกว่าจะติดตั้งตัวควบคุมโคมจริง
 *   ใบงาน/โครงการ : กรอกในหน้าของแต่ละเมนู
 * ข้อมูลทั้งหมดเก็บใน localStorage ของเครื่องที่ใช้งาน (ยังไม่มี API ฝั่ง server)
 */
window.TKT = window.TKT || {};

TKT.config = {
  org: "กองช่าง เทศบาลตำบลท่าคันโท",
  province: "อ.ท่าคันโท จ.กาฬสินธุ์",
  center: [16.937636, 103.238805],   // จุดเริ่มต้นแผนที่ (ผู้ใช้กำหนด) — เปิดมาแล้วอยู่ตรงนี้ ไม่ต้องลากกลับ
  zoom: 15,
  // กรอบพื้นที่ที่ดึงถนนจาก OpenStreetMap (S, W, N, E) — ปรับให้ครอบเขตเทศบาลจริง
  bbox: [16.905, 103.205, 16.970, 103.272],
  tariffBahtPerKWh: 4.18
};

// ประเภทผิวถนน — สีผ่านการตรวจ CVD บนพื้นมืด; ลูกรัง/ไม่ระบุ ใช้เส้นประเป็นการเข้ารหัสซ้ำ (ไม่พึ่งสีอย่างเดียว)
TKT.roadTypes = {
  asphalt:  { id: "asphalt",  label: "ลาดยาง",   color: "#4C8DFF", dash: null,  icon: "fa-road" },
  concrete: { id: "concrete", label: "คอนกรีต",  color: "#22B886", dash: null,  icon: "fa-grip-lines" },
  laterite: { id: "laterite", label: "ลูกรัง",    color: "#D9822B", dash: "7 5", icon: "fa-mound" },
  unknown:  { id: "unknown",  label: "ยังไม่ระบุ", color: "#7B8794", dash: "2 6", icon: "fa-question" }
};

TKT.roadConditions = {
  good: { label: "ดี", color: "#3DDC84" },
  fair: { label: "พอใช้", color: "#FFC233" },
  poor: { label: "ชำรุด", color: "#FF4D5E" }
};

// สถานะหลอดไฟ (สีสถานะสงวนไว้ใช้กับสถานะเท่านั้น และแสดงคู่กับไอคอน/ข้อความเสมอ)
TKT.lightStatus = {
  ok:      { label: "ปกติ",        color: "#3DDC84", icon: "fa-circle-check" },
  warn:    { label: "แจ้งเตือน",   color: "#FFC233", icon: "fa-triangle-exclamation" },
  fault:   { label: "เสีย / ดับ",  color: "#FF4D5E", icon: "fa-circle-xmark" },
  offline: { label: "ขาดการติดต่อ", color: "#8B95A7", icon: "fa-plug-circle-xmark" },
  // เสาที่ขึ้นทะเบียนจากการสำรวจ แต่ยังไม่มีตัวควบคุมโคม → ไม่รู้สถานะจริง (ไม่นับเป็นปกติ/ผิดปกติ)
  unmonitored: { label: "ยังไม่เชื่อมตัวควบคุม", color: "#9AA8BD", icon: "fa-link-slash" }
};

// แผนที่ฐาน — ใช้ Esri ทั้งหมด (ฟรี ไม่ต้องมีคีย์)
//   ห้ามใช้ tile.openstreetmap.org ตรง ๆ: ตอบ 403 "Access blocked" เมื่อไม่มี Referer (เซิร์ฟเวอร์ตั้ง Referrer-Policy: same-origin)
//   ห้ามใช้ CARTO: ต้องมี API key แล้ว
TKT.baseMaps = {
  dark: {
    label: "โหมดกลางคืน",
    layers: [
      ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 16, attribution: "Tiles © Esri — Esri, HERE, Garmin, OpenStreetMap contributors" }],
      ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 16 }]
    ]
  },
  light: {
    label: "เทาอ่อน",
    layers: [
      ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 16, attribution: "Tiles © Esri — Esri, HERE, Garmin, OpenStreetMap contributors" }],
      ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 16 }]
    ]
  },
  street: {
    label: "แผนที่ถนน",
    layers: [["https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", { maxZoom: 21, maxNativeZoom: 18, attribution: "Tiles © Esri, HERE, Garmin, © OpenStreetMap contributors" }]]
  },
  hybrid: {
    label: "ดาวเทียม + ชื่อถนน",
    layers: [
      ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, attribution: "Imagery © Esri, Maxar, Earthstar Geographics" }],
      ["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19 }],
      ["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19 }]
    ]
  },
  satellite: {
    label: "ดาวเทียม",
    layers: [["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, attribution: "Imagery © Esri, Maxar, Earthstar Geographics" }]]
  }
};
// แผนที่ฐานตั้งต้นของแต่ละธีม (ผู้ใช้เลือกเองได้จากปุ่มชั้นแผนที่ — จำค่าที่เลือกไว้)
TKT.themeBase = { ember: "dark", dark: "dark", light: "street" };

// ---------------------------------------------------------------------------
// งานซ่อม / คำร้อง
// ---------------------------------------------------------------------------
// ใบงานเก็บใน localStorage (โหลดใน app.js) — เริ่มว่าง
TKT.workOrders = [];

TKT.woCats = {
  light:  { label: "ไฟฟ้าสาธารณะ", icon: "fa-lightbulb" },
  road:   { label: "ถนน/จราจร",    icon: "fa-road" },
  drain:  { label: "ระบายน้ำ",      icon: "fa-water" },
  permit: { label: "ขออนุญาตอาคาร", icon: "fa-file-signature" }
};
TKT.woSources = {
  line: { label: "LINE OA", icon: "fa-brands fa-line" },
  staff: { label: "เจ้าหน้าที่", icon: "fa-solid fa-helmet-safety" },
  counter: { label: "เคาน์เตอร์", icon: "fa-solid fa-building-user" }
};
TKT.woStatus = {
  new:     { label: "รับเรื่อง" },
  inspect: { label: "ตรวจสอบ/ประเมิน" },
  doing:   { label: "กำลังดำเนินการ" },
  done:    { label: "เสร็จสิ้น" }
};

// ---------------------------------------------------------------------------
// โครงการก่อสร้าง — เก็บใน localStorage (โหลดใน app.js) เริ่มว่าง
// ---------------------------------------------------------------------------
TKT.projects = [];

// ---------------------------------------------------------------------------
// ระบบที่กองช่างควรมี (ใช้แสดงในหน้า "สถาปัตยกรรมระบบ" — รายละเอียดเต็มใน docs/systems-design.md)
// ---------------------------------------------------------------------------
TKT.systems = [
  { id: "gis", name: "ทะเบียนถนน & แผนที่ GIS", icon: "fa-map-location-dot", phase: 1, state: "proto",
    desc: "ทุกสายทางมีรหัส ชนิดผิว ความกว้าง สภาพ ผู้รับผิดชอบ บนแผนที่เดียว — ใช้ทำ อปท. ทะเบียนทางหลวงท้องถิ่น และของบประมาณ" },
  { id: "light", name: "ไฟสาธารณะอัจฉริยะ (Smart Lighting)", icon: "fa-lightbulb", phase: 1, state: "proto",
    desc: "รู้พิกัดทุกเสา, ตัวควบคุม NEMA/Zhaga ส่งสถานะผ่าน LoRaWAN, เปิด-ปิดตามเวลาพระอาทิตย์ตก/ขึ้น, หรี่ไฟหลังเที่ยงคืน, แจ้งเตือนเมื่อดับ" },
  { id: "survey", name: "แอปสำรวจภาคสนาม", icon: "fa-person-walking-arrow-right", phase: 1, state: "proto",
    desc: "เจ้าหน้าที่ใช้มือถือเดินมาร์กแนวถนน/ตำแหน่งเสาไฟด้วย GPS ระบุชนิดผิวทีละช่วง ส่งออก GeoJSON เข้า PostGIS" },
  { id: "wo", name: "ใบงานซ่อม & คำร้องประชาชน", icon: "fa-screwdriver-wrench", phase: 1, state: "proto",
    desc: "รวมเรื่องจาก LINE OA, เคาน์เตอร์, เจ้าหน้าที่ และแจ้งเตือนอัตโนมัติจากอุปกรณ์ เป็นใบงานเดียว ติดตามถึงปิดงาน พร้อมรูปก่อน-หลัง" },
  { id: "project", name: "ติดตามโครงการก่อสร้าง", icon: "fa-helmet-safety", phase: 2, state: "proto",
    desc: "งบประมาณ เบิกจ่าย ความก้าวหน้า งวดงาน ผู้รับจ้าง รูปถ่ายรายวันจากผู้ควบคุมงาน เชื่อมกับ e-GP" },
  { id: "pms", name: "บริหารงานบำรุงทาง (Pavement Mgmt)", icon: "fa-chart-line", phase: 2, state: "plan",
    desc: "ให้คะแนนสภาพผิวทางรายช่วง (กล้องติดรถ + AI ตรวจหลุมบ่อ) จัดลำดับซ่อมตามงบประมาณ คาดการณ์อายุผิวทาง" },
  { id: "permit", name: "ขออนุญาตก่อสร้าง/ดัดแปลงอาคาร ออนไลน์", icon: "fa-file-signature", phase: 2, state: "plan",
    desc: "ยื่น ข.1 ออนไลน์ ตรวจแบบ นับเวลาตาม พ.ร.บ.ควบคุมอาคาร แจ้งผลทาง LINE ปักหมุดอาคารบนแผนที่" },
  { id: "drain", name: "ระบบระบายน้ำ & เตือนน้ำท่วม", icon: "fa-water", phase: 2, state: "plan",
    desc: "ผังท่อ/บ่อพัก/ฝาท่อ เซ็นเซอร์ระดับน้ำจุดเสี่ยง (LoRaWAN ชุดเดียวกับระบบประปา) แจ้งเตือนเมื่อฝนหนัก" },
  { id: "asset", name: "ทะเบียนทรัพย์สิน & เครื่องจักร", icon: "fa-truck-pickup", phase: 3, state: "plan",
    desc: "รถ/เครื่องจักร/วัสดุคงคลัง (หลอดไฟ, ยางมะตอย, ปูน) ติด GPS รถ ระยะเวลาซ่อมบำรุงตามชั่วโมงใช้งาน" },
  { id: "cctv", name: "CCTV & จุดเสี่ยง", icon: "fa-video", phase: 3, state: "plan",
    desc: "ดูกล้องบนแผนที่ ผูกกับเสาไฟอัจฉริยะ (เสาเดียวมีไฟ+กล้อง+Wi-Fi) วิเคราะห์จุดมืด/จุดเกิดอุบัติเหตุ" },
  { id: "energy", name: "พลังงาน & ค่าไฟสาธารณะ", icon: "fa-bolt", phase: 3, state: "plan",
    desc: "เทียบหน่วยไฟจากตัวควบคุมกับบิล PEA ราย CA จับมิเตอร์ผิดปกติ วัดผลประหยัดจากการเปลี่ยน LED/หรี่ไฟ" },
  { id: "open", name: "ข้อมูลเปิด & แดชบอร์ดประชาชน", icon: "fa-people-group", phase: 3, state: "plan",
    desc: "แผนที่สาธารณะให้ประชาชนเห็นสถานะงานซ่อม/โครงการ เพิ่มคะแนน ITA ความโปร่งใส" }
];
