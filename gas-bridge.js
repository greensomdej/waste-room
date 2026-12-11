/*!
 * gas-bridge.js — ให้หน้าเว็บเดิมของระบบจัดการขยะทำงานบน GitHub Pages ได้โดยไม่ต้องแก้โค้ดหน้าเว็บ
 *
 * แทน google.script.run ด้วยการเรียก API (doPost ใน Api.gs) ผ่าน fetch:
 *   google.script.run.withSuccessHandler(ok).withFailureHandler(fail).ชื่อฟังก์ชัน(arg1, arg2)
 * ทำงานเหมือนเดิมทุกอย่าง และเพิ่ม
 *   - แคชผลรายงาน: แสดงตัวเลขที่จำไว้ทันที แล้วอัปเดตเมื่อได้ข้อมูลใหม่ (เฉพาะรายงานที่เปิดดูได้โดยไม่ต้องเข้าสู่ระบบ)
 *   - คิวบันทึกตอนเน็ตหลุด: saveAreaCells เก็บไว้ในเครื่องก่อน แล้วส่งอัตโนมัติเมื่อกลับมาออนไลน์ (ปิดแอปแล้วเปิดใหม่ก็ส่งต่อ)
 *   - ลองใหม่อัตโนมัติเมื่อเน็ตสะดุด (เฉพาะคำสั่งอ่านข้อมูล) · แถบแสดงสถานะกำลังโหลด/ออฟไลน์
 * ถ้าหน้านี้เปิดจาก Apps Script (/exec) จะไม่ทำอะไร (ใช้ google.script.run ตัวจริง)
 */
(function () {
  'use strict';
  if (window.google && window.google.script && window.google.script.run) return;

  var CFG = window.APP_CONFIG || {};
  var API = String(CFG.apiUrl || '').trim();
  window.APP_STATIC = true;

  /* ---------- คำสั่งที่จำผลไว้แสดงทันที (อ่านอย่างเดียว ไม่มีข้อมูลส่วนตัว) ---------- */
  var CACHE_FNS = {
    getAvailableYears: 1, getDashboardData: 1, getWasteByBuilding: 1, periodBatch: 1, getOverviewWasteTypes: 1,
    getSituationMonthlyReport: 1, getAnnualReport: 1, getDailyReport: 1, getDepartmentTypeReport: 1, getDepartmentBreakdown: 1,
    getRecycleItemMonthlyReport: 1, getWasteTrendMonthly: 1, getWasteTrendYearly: 1, getYearOverYearComparison: 1,
    getTopDepartments: 1, getDepartmentMonthlyReport: 1, getFloorTypeReport: 1, getSystemWideReport: 1, getRankingReport: 1,
    getTickerData: 1, getPeriodInfo: 1, getInsights: 1, periodCall: 1
  };
  var CACHE_MAX_AGE = 7 * 24 * 3600 * 1000;
  /* ---------- คำสั่งบันทึกที่เข้าคิวได้ตอนออฟไลน์ (ส่งซ้ำได้ปลอดภัย: ตั้งค่าช่องเป็นตัวเลขเดิม ไม่ใช่บวกเพิ่ม) ---------- */
  var QUEUE_FNS = { saveAreaCells: 1 };
  var QUEUE_MAX_AGE = 12 * 3600 * 1000;
  /* ---------- คำสั่งอ่านข้อมูลที่ลองใหม่ได้เมื่อเน็ตสะดุด ---------- */
  var RETRY_RE = /^(get|preview|period|trace|ntfGet|ntfPreview|ntfAlertGet|ntfAlertPreview|ntfAlertTriggerStatus)/;

  function appUrl() { return new URL(CFG.appPage || 'app.html', location.href).href.split('#')[0].split('?')[0]; }
  /** คำสั่งที่ตอบได้ในหน้าเว็บเลย ไม่ต้องถามเซิร์ฟเวอร์ */
  var LOCAL = {
    getWebAppUrl: function () { return appUrl(); }
  };

  /* =====================================================================
   * IndexedDB เล็ก ๆ: cache (ผลรายงาน) · queue (คำสั่งบันทึกที่รอส่ง)
   * ===================================================================== */
  var DBP = null;
  function db() {
    if (DBP) return DBP;
    DBP = new Promise(function (res, rej) {
      if (!window.indexedDB) { rej(new Error('no indexedDB')); return; }
      var r = indexedDB.open('waste-app', 1);
      r.onupgradeneeded = function () { var d = r.result; d.createObjectStore('cache'); d.createObjectStore('queue', { keyPath: 'id' }); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
    DBP.catch(function () { /* ใช้งานต่อได้โดยไม่มีแคช */ });
    return DBP;
  }
  function idb(store, mode, op) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var tx = d.transaction(store, mode), out;
        var q = op(tx.objectStore(store));
        if (q) q.onsuccess = function () { out = q.result; };
        tx.oncomplete = function () { res(out); };
        tx.onerror = tx.onabort = function () { rej(tx.error); };
      });
    });
  }
  var kv = {
    get: function (store, key) { return idb(store, 'readonly', function (s) { return s.get(key); }); },
    put: function (store, val, key) { return idb(store, 'readwrite', function (s) { return key === undefined ? s.put(val) : s.put(val, key); }); },
    del: function (store, key) { return idb(store, 'readwrite', function (s) { return s.delete(key); }); },
    all: function (store) { return idb(store, 'readonly', function (s) { return s.getAll(); }); }
  };

  /* =====================================================================
   * แถบสถานะ: กำลังโหลด (เส้นบนสุด) · ออฟไลน์/รอส่ง (ป้ายมุมล่าง)
   * ===================================================================== */
  var ui = { bar: null, pill: null, busy: 0, timer: null, queued: 0 };
  function ensureUi() {
    if (ui.bar || !document.body) return !!ui.bar;
    var st = document.createElement('style');
    st.textContent =
      '#gb-bar{position:fixed;left:0;top:0;height:3px;width:100%;z-index:2147483646;pointer-events:none;opacity:0;transition:opacity .2s;' +
      'background:linear-gradient(90deg,transparent,#8B5CF6 30%,#22C55E 60%,transparent);background-size:200% 100%;animation:gbmove 1.1s linear infinite}' +
      '#gb-bar.on{opacity:1}@keyframes gbmove{from{background-position:100% 0}to{background-position:-100% 0}}' +
      '#gb-pill{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483646;max-width:92vw;padding:9px 16px;border-radius:999px;' +
      'font:500 14px/1.35 Sarabun,Tahoma,sans-serif;color:#fff;background:#334155;box-shadow:0 8px 24px rgba(15,23,42,.25);display:none;text-align:center}' +
      '#gb-pill.off{background:#B45309}#gb-pill.ok{background:#15803D}#gb-pill.err{background:#B91C1C}' +
      '@media (prefers-reduced-motion:reduce){#gb-bar{animation:none;background:#8B5CF6}}';
    document.head.appendChild(st);
    ui.bar = document.createElement('div'); ui.bar.id = 'gb-bar'; ui.bar.setAttribute('aria-hidden', 'true');
    ui.pill = document.createElement('div'); ui.pill.id = 'gb-pill'; ui.pill.setAttribute('role', 'status'); ui.pill.setAttribute('aria-live', 'polite');
    document.body.appendChild(ui.bar); document.body.appendChild(ui.pill);
    return true;
  }
  function busy(d) {
    ui.busy = Math.max(0, ui.busy + d);
    if (!ensureUi()) return;
    clearTimeout(ui.timer);
    if (ui.busy > 0) ui.timer = setTimeout(function () { ui.bar.classList.add('on'); }, 250);
    else ui.bar.classList.remove('on');
  }
  var pillTimer = null;
  function pill(text, cls, ms) {
    if (!ensureUi()) return;
    clearTimeout(pillTimer);
    if (!text) { ui.pill.style.display = 'none'; return; }
    ui.pill.textContent = text; ui.pill.className = cls || ''; ui.pill.style.display = 'block';
    if (ms) pillTimer = setTimeout(function () { ui.pill.style.display = 'none'; showNetState(); }, ms);
  }
  function showNetState() {
    if (!navigator.onLine) pill('📴 ออฟไลน์ — ' + (ui.queued ? 'มีข้อมูลรอส่ง ' + ui.queued + ' ชุด จะส่งอัตโนมัติเมื่อกลับมาออนไลน์' : 'ตัวเลขที่บันทึกจะเก็บไว้ในเครื่องแล้วส่งอัตโนมัติ'), 'off');
    else if (ui.queued) pill('⏳ กำลังส่งข้อมูลที่ค้าง ' + ui.queued + ' ชุด…', '');
    else pill('');
  }
  window.addEventListener('offline', showNetState);
  window.addEventListener('online', function () { showNetState(); wakeWaiters(); });

  /* =====================================================================
   * เรียก API
   * ===================================================================== */
  function NetError(msg) { var e = new Error(msg || 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ — ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่'); e.network = true; return e; }
  function post(body) {
    if (!API) return Promise.reject(new Error('ยังไม่ได้ตั้งค่าลิงก์ API (apiUrl ในไฟล์ config.js)'));
    if (!navigator.onLine) return Promise.reject(NetError('ไม่มีการเชื่อมต่ออินเทอร์เน็ต'));
    busy(1);
    return fetch(API, {
      method: 'POST', body: JSON.stringify(body), redirect: 'follow', credentials: 'omit', cache: 'no-store',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }
    }).then(function (r) {
      if (!r.ok) throw NetError('เซิร์ฟเวอร์ไม่ว่าง (HTTP ' + r.status + ') ลองใหม่อีกครั้ง');
      return r.text();
    }, function () { throw NetError(); })
      .then(function (t) {
        busy(-1);
        try { return JSON.parse(t); } catch (e) { throw NetError('เซิร์ฟเวอร์ตอบกลับผิดรูปแบบ (อาจกำลังปรับปรุงระบบ) ลองใหม่อีกครั้ง'); }
      }, function (e) { busy(-1); throw e; });
  }
  function tokenOf(args) { var m = /"token":"([0-9a-f]{64})"/i.exec(JSON.stringify(args || [])); return m ? m[1] : ''; }
  function unwrap(res, args) {
    if (res && res.ok) return res.result;
    var e = new Error((res && res.error) || 'เกิดข้อผิดพลาด');
    if (res && res.code === 'SESSION') {
      e.sessionExpired = true;
      var tok = tokenOf(args);   // หน้าเว็บออกจากระบบเฉพาะเมื่อโทเคนที่ใช้อยู่ถูกปฏิเสธ
      setTimeout(function () { if (typeof window.__onSessionExpired === 'function') window.__onSessionExpired(e.message, tok); }, 0);
    }
    throw e;
  }
  var waiters = [];
  function wakeWaiters() { var w = waiters; waiters = []; w.forEach(function (f) { f(); }); }
  function waitOnline(ms) {
    return new Promise(function (res) {
      var done = false, fin = function () { if (!done) { done = true; res(); } };
      waiters.push(fin);
      setTimeout(fin, navigator.onLine ? ms : 60000);
    });
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function callApi(fn, args) {
    var tries = RETRY_RE.test(fn) ? 3 : 1;
    function go(n) {
      return post({ fn: fn, args: args }).then(function (res) { return unwrap(res, args); }, function (e) {
        if (e.network && n < tries) return (navigator.onLine ? sleep(1200 * n) : waitOnline(0)).then(function () { return go(n + 1); });
        throw e;
      });
    }
    return go(1);
  }

  /* ---------- คิวบันทึก ---------- */
  function sendQueued(item) {
    var attempt = 0;
    function go() {
      attempt++;
      return post({ fn: item.fn, args: item.args }).then(function (res) {
        return kv.del('queue', item.id).catch(function () { }).then(function () { return unwrap(res, item.args); });
      }, function (e) {
        if (!e.network) throw e;
        if (Date.now() - item.t > QUEUE_MAX_AGE) { kv.del('queue', item.id).catch(function () { }); throw NetError('ส่งข้อมูลไม่สำเร็จภายใน 12 ชั่วโมง กรุณากรอกใหม่'); }
        showNetState();
        return waitOnline(Math.min(30000, 2000 * attempt)).then(go);
      });
    }
    ui.queued++; showNetState();
    return go().then(function (r) { ui.queued--; showNetState(); return r; }, function (e) { ui.queued--; showNetState(); throw e; });
  }
  function callQueued(fn, args) {
    var item = { id: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10), fn: fn, args: args, t: Date.now() };
    return kv.put('queue', item).catch(function () { }).then(function () { return sendQueued(item); });
  }
  /** เปิดหน้าใหม่: ส่งคำสั่งบันทึกที่ค้างจากครั้งก่อน (เช่น ปิดแอปตอนเน็ตหลุด) */
  function replayLeftovers() {
    kv.all('queue').then(function (items) {
      items = (items || []).sort(function (a, b) { return a.t - b.t; });
      if (!items.length) return;
      var ok = 0, fail = [];
      var chain = Promise.resolve();
      items.forEach(function (it) {
        if (Date.now() - it.t > QUEUE_MAX_AGE) { kv.del('queue', it.id).catch(function () { }); fail.push('ข้อมูลค้างเกิน 12 ชั่วโมง'); return; }
        chain = chain.then(function () { return sendQueued(it).then(function () { ok++; }, function (e) { kv.del('queue', it.id).catch(function () { }); fail.push(e.message); }); });
      });
      chain.then(function () {
        if (fail.length) pill('⚠ ส่งข้อมูลที่ค้างไม่สำเร็จ ' + fail.length + ' ชุด: ' + fail[0], 'err', 12000);
        else if (ok) pill('✔ ส่งข้อมูลที่บันทึกไว้ตอนออฟไลน์แล้ว ' + ok + ' ชุด — กด "รีเฟรช" ในหน้าบันทึกเพื่อดูค่าล่าสุด', 'ok', 9000);
      });
    }).catch(function () { });
  }

  /* ---------- แคชรายงาน ---------- */
  function cacheKey(fn, args) { return fn + '|' + JSON.stringify(args); }
  function cacheable(fn, json) { return CACHE_FNS[fn] && json.indexOf('"token"') === -1 && json.indexOf('"pin"') === -1; }

  /**
   * เรียกคำสั่ง → ส่งผลให้ deliver(ok, value) · รายงานที่จำไว้: ส่งของเดิมก่อน แล้วส่งอีกครั้งเฉพาะเมื่อข้อมูลเปลี่ยน
   */
  function dispatch(fn, args, deliver) {
    var json;
    try { json = JSON.stringify(args); args = JSON.parse(json); } catch (e) { deliver(false, new Error('ข้อมูลที่ส่งไม่ถูกต้อง')); return; }
    if (LOCAL[fn]) { Promise.resolve().then(function () { deliver(true, LOCAL[fn].apply(null, args)); }); return; }
    if (QUEUE_FNS[fn]) { callQueued(fn, args).then(function (r) { deliver(true, r); }, function (e) { deliver(false, e); }); return; }
    if (!cacheable(fn, json)) {
      callApi(fn, args).then(function (r) { deliver(true, patch(fn, r)); }, function (e) { deliver(false, e); });
      return;
    }
    var key = cacheKey(fn, args), shown = null, settled = false;
    kv.get('cache', key).then(function (hit) {
      if (settled || !hit || Date.now() - hit.t > CACHE_MAX_AGE) return;
      shown = hit.v;
      deliver(true, JSON.parse(hit.v));
    }).catch(function () { });
    callApi(fn, args).then(function (r) {
      settled = true;
      var s = JSON.stringify(r);
      kv.put('cache', { t: Date.now(), v: s }, key).catch(function () { });
      if (s !== shown) deliver(true, r);
    }, function (e) {
      settled = true;
      if (shown === null) deliver(false, e);   // มีตัวเลขที่จำไว้แสดงอยู่แล้ว: ไม่ต้องขึ้นข้อผิดพลาด
      else pill('📴 แสดงข้อมูลล่าสุดที่จำไว้ในเครื่อง (เชื่อมต่อเซิร์ฟเวอร์ไม่ได้)', 'off', 6000);
    });
  }
  /** ปรับผลลัพธ์ให้เข้ากับหน้าเว็บ GitHub */
  function patch(fn, r) {
    if (fn === 'getBootstrap' && r && typeof r === 'object' && Object.prototype.hasOwnProperty.call(r, 'getWebAppUrl')) r.getWebAppUrl = appUrl();
    return r;
  }

  /* =====================================================================
   * google.script.run แบบเดียวกับของ Apps Script
   * ===================================================================== */
  function runner(ok, fail, userObj) {
    var target = {
      withSuccessHandler: function (f) { return runner(f, fail, userObj); },
      withFailureHandler: function (f) { return runner(ok, f, userObj); },
      withUserObject: function (o) { return runner(ok, fail, o); }
    };
    return new Proxy(target, {
      get: function (t, prop) {
        if (Object.prototype.hasOwnProperty.call(t, prop)) return t[prop];
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return function () {
          var args = Array.prototype.slice.call(arguments);
          dispatch(prop, args, function (success, value) {
            try {
              if (success) { if (ok) ok(value, userObj); }
              else if (fail) fail(value, userObj);
              else console.error('[' + prop + ']', value);
            } catch (err) { setTimeout(function () { throw err; }); }
          });
        };
      }
    });
  }

  var g = window.google = window.google || {};
  g.script = g.script || {};
  g.script.run = runner(null, null, undefined);
  g.script.host = g.script.host || { close: function () { }, setHeight: function () { }, setWidth: function () { }, editor: null, origin: location.origin };
  g.script.url = g.script.url || {
    getLocation: function (cb) {
      var p = {}, ps = {};
      new URLSearchParams(location.search).forEach(function (v, k) { if (!(k in p)) p[k] = v; (ps[k] = ps[k] || []).push(v); });
      cb({ hash: location.hash.slice(1), parameter: p, parameters: ps });
    }
  };
  /** ใช้ในหน้าอื่น (เช่น หน้าแรก) เรียก API แบบ Promise */
  window.wasteApi = function (fn) {
    var args = Array.prototype.slice.call(arguments, 1);
    return new Promise(function (res, rej) { dispatch(fn, args, function (s, v) { (s ? res : rej)(v); }); });
  };

  function start() { ensureUi(); showNetState(); replayLeftovers(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
