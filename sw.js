/* sw.js — เก็บหน้าเว็บไว้ในเครื่องให้เปิดได้ทันที (stale-while-revalidate)
 * - ไฟล์ของเว็บนี้ + ฟอนต์ + Google Charts: เปิดจากเครื่องก่อน แล้วอัปเดตเบื้องหลัง (เปิดครั้งถัดไปได้รุ่นล่าสุด)
 * - คำขอข้อมูลไปยัง Apps Script (POST) ไม่ผ่านแคชนี้ (gas-bridge.js จัดการเอง)
 * BUILD_ID ถูกแทนที่ตอน build → รุ่นใหม่ล้างแคชเก่าอัตโนมัติ
 */
var BUILD_ID = '20261212-033112';
var CACHE = 'waste-app-' + BUILD_ID;
var CORE = ['./', 'index.html', 'app.html', 'gate.html', 'register.html', 'config.js', 'gas-bridge.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
var CDN = /^https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|www\.gstatic\.com)\//;

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(CORE); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('waste-app-') === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  var same = url.origin === self.location.origin;
  if (!same && !CDN.test(req.url)) return;
  if (same && url.pathname.endsWith('/config.js')) {   // ลิงก์ API: ใช้ของใหม่เสมอเมื่อออนไลน์
    e.respondWith(fetch(req).then(function (r) { var cp = r.clone(); caches.open(CACHE).then(function (c) { c.put(req, cp); }); return r; }).catch(function () { return caches.match(req); }));
    return;
  }
  // หน้า app.html?go=... ใช้ไฟล์เดียวกัน (ไม่สนพารามิเตอร์)
  var key = same && req.mode === 'navigate' ? new Request(url.origin + url.pathname) : req;
  e.respondWith(caches.open(CACHE).then(function (c) {
    return c.match(key).then(function (hit) {
      var net = fetch(req).then(function (r) {
        if (r && (r.ok || r.type === 'opaque')) c.put(key, r.clone());
        return r;
      }).catch(function () { return hit; });
      if (hit) { e.waitUntil(net.catch(function () { })); return hit; }
      return net;
    });
  }));
});
