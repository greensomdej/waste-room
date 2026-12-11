# ระบบข้อมูลบริหารจัดการขยะ — หน้าเว็บบน GitHub Pages

หน้าเว็บทั้งหมดอยู่ใน repository นี้ ส่วนโค้ดหลังบ้านและข้อมูลยังอยู่ที่ Google Apps Script + Google Sheets เดิม
(หน้าเว็บเรียกข้อมูลผ่านลิงก์ `/exec` ที่ตั้งไว้ใน `config.js`) บัญชีผู้ใช้ รหัสผ่าน บทบาท และข้อมูลทุกอย่างใช้ของเดิม

| ไฟล์ | หน้าที่ |
|---|---|
| `index.html` | หน้าแรก: ภาพรวมล่าสุด + การ์ดเข้าสู่ระบบ + ลิงก์ด่วน |
| `app.html` | ตัวระบบ (ลิงก์เดิมใช้ได้: `app.html?go=entry-area`, `?go=execreport`, `?view=poster&mode=type` ฯลฯ) |
| `gate.html`, `register.html`, `manual.html` | การ์ดเข้าสู่ระบบ, ลงทะเบียนรับรายงาน, คู่มือ |
| `config.js` | **ลิงก์ /exec ของ Apps Script (แก้ไฟล์นี้ไฟล์เดียว)** |
| `gas-bridge.js` | ตัวเชื่อมหน้าเว็บกับ Apps Script + แคชรายงาน + คิวบันทึกตอนเน็ตหลุด |
| `sw.js`, `manifest.webmanifest`, `icons/` | ติดตั้งเป็นแอป + เปิดเร็ว |

> ไฟล์ในโฟลเดอร์นี้สร้างอัตโนมัติด้วย `build-github.ps1` จากไฟล์หน้าเว็บของ Apps Script — ถ้าแก้หน้าเว็บ ให้แก้ไฟล์ต้นฉบับ (`Index.html`, `Script.html` …) แล้ว build ใหม่
