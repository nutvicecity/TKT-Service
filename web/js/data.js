/**
 * TKT Infra — ค่าตั้งต้นและข้อมูลตัวอย่างของแดชบอร์ดกองช่าง เทศบาลตำบลท่าคันโท
 *
 * แหล่งข้อมูลถนน (เรียงตามความน่าเชื่อถือ):
 *   1. แอปสำรวจภาคสนาม (GPS)            → ยืนยันแล้ว
 *   2. เจ้าหน้าที่แก้ประเภทถนนบนแผนที่     → ยืนยันแล้ว
 *   3. OpenStreetMap (มีแท็ก surface)      → จาก OSM
 *   4. OpenStreetMap (ไม่มี surface)       → ประมาณการจากประเภทถนน ต้องสำรวจยืนยัน
 *   5. ข้อมูลสาธิต (เมื่อโหลด OSM ไม่ได้)    → ไม่ใช่ข้อมูลจริง
 *
 * หลอดไฟ: ตำแหน่งจากการสำรวจ GPS = จริง; นอกนั้นเป็นการจำลองวางตามแนวถนนจนกว่าจะติดตั้งตัวควบคุมจริง
 */
window.TKT = window.TKT || {};

TKT.config = {
  org: "กองช่าง เทศบาลตำบลท่าคันโท",
  province: "อ.ท่าคันโท จ.กาฬสินธุ์",
  center: [16.8935, 103.2390],   // ใช้จุดเดียวกับระบบประปา — ควรเก็บพิกัดสำนักงานจริง
  zoom: 15,
  // กรอบพื้นที่ที่ดึงถนนจาก OpenStreetMap (S, W, N, E) — ปรับให้ครอบเขตเทศบาลจริง
  bbox: [16.868, 103.212, 16.918, 103.266],
  // รัศมี (ม.) จากใจกลางที่จำลองว่ามีหลอดไฟติดตั้ง
  lightRadiusM: 1700,
  lightSpacingM: 40,
  maxSimLights: 1800,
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
  offline: { label: "ขาดการติดต่อ", color: "#8B95A7", icon: "fa-plug-circle-xmark" }
};

// แผนที่ฐาน (ต่อยอดจากระบบประปา tkt-water-smart-system + เพิ่มโหมดกลางคืน)
TKT.baseMaps = {
  dark: {
    label: "โหมดกลางคืน",
    // CARTO dark_all ต้องใช้ API key แล้ว (ขึ้น "API KEY REQUIRED") → ใช้ Esri Dark Gray (ฟรี ไม่ต้องมีคีย์) · ระดับซูมจริงมีถึง 16 ซูมเกินนั้นขยายภาพ
    layers: [
      ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 16, attribution: "Tiles © Esri — Esri, HERE, Garmin, OpenStreetMap contributors" }],
      ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 16 }]
    ]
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
  },
  osm: {
    label: "แผนที่ถนน",
    layers: [["https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }]]
  }
};

// ---------------------------------------------------------------------------
// งานซ่อม / คำร้อง (ตัวอย่าง) — ทุกแหล่งรวมเป็นใบงานชุดเดียว
// ---------------------------------------------------------------------------
TKT.workOrders = [
  { id: "WO-2569-0412", title: "หลอดไฟดับ 3 ต้น หน้าโรงเรียน", cat: "light", source: "line", status: "doing", priority: "high", zone: "หมู่ 3", dLat: 0.0031, dLng: -0.0042, at: "2026-12-09T07:10:00", team: "ทีมไฟฟ้า A" },
  { id: "WO-2569-0411", title: "หลุมบ่อผิวถนนลาดยาง กว้าง ~1 ม.", cat: "road", source: "line", status: "inspect", priority: "high", zone: "หมู่ 1", dLat: -0.0021, dLng: 0.0035, at: "2026-12-09T06:45:00", team: "ทีมโยธา" },
  { id: "WO-2569-0410", title: "ท่อระบายน้ำอุดตัน น้ำท่วมขัง", cat: "drain", source: "staff", status: "new", priority: "med", zone: "หมู่ 5", dLat: 0.0052, dLng: 0.0061, at: "2026-12-08T17:20:00", team: "-" },
  { id: "WO-2569-0409", title: "ไหล่ทางลูกรังทรุดตัวหลังฝนตก", cat: "road", source: "staff", status: "doing", priority: "med", zone: "หมู่ 7", dLat: -0.0081, dLng: -0.0072, at: "2026-12-08T09:00:00", team: "ทีมโยธา" },
  { id: "WO-2569-0408", title: "ต้นไม้กิ่งบังโคมไฟ", cat: "light", source: "line", status: "new", priority: "low", zone: "หมู่ 2", dLat: 0.0012, dLng: 0.0079, at: "2026-12-08T08:15:00", team: "-" },
  { id: "WO-2569-0407", title: "ขออนุญาตก่อสร้างอาคารพาณิชย์ 2 ชั้น", cat: "permit", source: "counter", status: "inspect", priority: "med", zone: "หมู่ 1", dLat: -0.0009, dLng: -0.0015, at: "2026-12-07T10:30:00", team: "นายช่างโยธา" },
  { id: "WO-2569-0406", title: "ฝาท่อระบายน้ำแตก เสี่ยงอันตราย", cat: "drain", source: "line", status: "done", priority: "high", zone: "หมู่ 4", dLat: 0.0041, dLng: -0.0011, at: "2026-12-06T14:00:00", team: "ทีมโยธา" },
  { id: "WO-2569-0405", title: "ป้ายจราจรล้ม หน้าตลาดสด", cat: "road", source: "staff", status: "done", priority: "med", zone: "หมู่ 1", dLat: -0.0002, dLng: 0.0009, at: "2026-12-05T16:40:00", team: "ทีมโยธา" },
  { id: "WO-2569-0404", title: "เปลี่ยนโคมไฟ LED ซอย 4", cat: "light", source: "sensor", status: "done", priority: "med", zone: "หมู่ 6", dLat: 0.0068, dLng: 0.0021, at: "2026-12-05T08:00:00", team: "ทีมไฟฟ้า B" },
  { id: "WO-2569-0403", title: "ซ่อมผิวถนนคอนกรีตแตกร้าว", cat: "road", source: "staff", status: "done", priority: "low", zone: "หมู่ 8", dLat: -0.0055, dLng: 0.0049, at: "2026-12-03T09:30:00", team: "ทีมโยธา" }
];

TKT.woCats = {
  light:  { label: "ไฟฟ้าสาธารณะ", icon: "fa-lightbulb" },
  road:   { label: "ถนน/จราจร",    icon: "fa-road" },
  drain:  { label: "ระบายน้ำ",      icon: "fa-water" },
  permit: { label: "ขออนุญาตอาคาร", icon: "fa-file-signature" }
};
TKT.woSources = {
  line: { label: "LINE OA", icon: "fa-brands fa-line" },
  staff: { label: "เจ้าหน้าที่", icon: "fa-solid fa-helmet-safety" },
  sensor: { label: "ระบบอัตโนมัติ", icon: "fa-solid fa-microchip" },
  counter: { label: "เคาน์เตอร์", icon: "fa-solid fa-building-user" }
};
TKT.woStatus = {
  new:     { label: "รับเรื่อง" },
  inspect: { label: "ตรวจสอบ/ประเมิน" },
  doing:   { label: "กำลังดำเนินการ" },
  done:    { label: "เสร็จสิ้น" }
};

// ---------------------------------------------------------------------------
// โครงการก่อสร้าง (ตัวอย่าง)
// ---------------------------------------------------------------------------
TKT.projects = [
  { id: "PJ-69-01", name: "ก่อสร้างถนน คสล. สายบ้านนาตาล–หนองบัว", type: "concrete", lengthKm: 1.2, budget: 2450000, spent: 1590000, progress: 65, contractor: "หจก. ท่าคันโทการโยธา", due: "2027-01-20", status: "ontrack" },
  { id: "PJ-69-02", name: "ปรับปรุงผิวจราจรแอสฟัลต์ติก ถนนเทศบาล 3", type: "asphalt", lengthKm: 0.85, budget: 1870000, spent: 1530000, progress: 82, contractor: "บจก. อีสานแอสฟัลท์", due: "2026-12-25", status: "ontrack" },
  { id: "PJ-69-03", name: "ซ่อมแซมถนนลูกรังเพื่อการเกษตร หมู่ 7", type: "laterite", lengthKm: 2.4, budget: 480000, spent: 120000, progress: 25, contractor: "ดำเนินการเอง (กองช่าง)", due: "2026-12-31", status: "late" },
  { id: "PJ-69-04", name: "ติดตั้งโคมไฟ LED อัจฉริยะ เฟส 2 (220 ต้น)", type: "light", lengthKm: 0, budget: 3300000, spent: 0, progress: 0, contractor: "รอประกาศ e-bidding", due: "2027-05-30", status: "planned" }
];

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
