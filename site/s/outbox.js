/*
 * صندوق إرسال صفحة الطالب: يحفظ كل مسح في الهاتف (IndexedDB) ثم يرسله إلى الخادم ويجلب رد جهاز الأستاذ.
 * يُستخدم في الصفحة وفي عامل الخدمة (لإرسال التسجيلات المحفوظة في الخلفية عند عودة الاتصال).
 */
(function (root) {
  'use strict';
  var DB_NAME = 'hadir-student';
  var CODE_RE = /^([A-Za-z0-9]{8})\.([A-Za-z0-9]{6,16})\.(\d{1,9})\.([A-Za-z0-9_-]{10})$/;
  // problems that say nothing about the scan itself: keep it and try again later
  var RETRY = { OFFLINE: 1, SERVER: 1, RATE: 1, FULL: 1, NO_SCHEMA: 1 };
  var SUBMIT_ERRORS = {
    UNKNOWN: 'هذا الرمز لا يخص أي أستاذ مسجّل في هذا الموقع',
    BAD_REQUEST: 'رمز غير صالح. امسح الرمز الظاهر على شاشة الأستاذ',
    NOT_FOUND: 'لم يعد هذا التسجيل موجوداً على الخادم. امسح رمز الحضور مرة أخرى',
    OLD: 'مضى وقت طويل على هذا التسجيل دون رد من جهاز الأستاذ',
  };
  var dbPromise = null;

  function err(code) {
    var e = new Error(code);
    e.code = code;
    return e;
  }

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      var r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = function () {
        var db = r.result;
        if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'k' });
      };
      r.onsuccess = function () {
        var db = r.result;
        db.onversionchange = function () { db.close(); dbPromise = null; };
        resolve(db);
      };
      r.onerror = function () { dbPromise = null; reject(r.error); };
    });
    return dbPromise;
  }

  function run(store, mode, fn) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, mode);
        var req = fn(tx.objectStore(store));
        tx.oncomplete = function () { resolve(req && typeof req === 'object' && 'readyState' in req ? req.result : undefined); };
        tx.onerror = function () { reject(tx.error); };
        tx.onabort = function () { reject(tx.error); };
      });
    });
  }

  function allItems() {
    return run('items', 'readonly', function (os) { return os.getAll(); }).then(function (list) {
      return (list || []).sort(function (a, b) { return (b.scannedAt || 0) - (a.scannedAt || 0); });
    });
  }
  function putItem(it) { return run('items', 'readwrite', function (os) { os.put(JSON.parse(JSON.stringify(it))); }); }
  function delItem(id) { return run('items', 'readwrite', function (os) { os.delete(id); }); }
  function getMeta(k) { return run('meta', 'readonly', function (os) { return os.get(k); }).then(function (r) { return r ? r.v : undefined; }); }
  function setMeta(k, v) { return run('meta', 'readwrite', function (os) { os.put({ k: k, v: v }); }); }

  /** Keep at most 80 finished items; unsent ones are never dropped. */
  function trim(items) {
    var done = 0;
    var drop = [];
    items.forEach(function (it) {
      if (it.status === 'queued' || it.status === 'select' || it.status === 'sent' || it.status === 'sending') return;
      done++;
      if (done > 80) drop.push(it.id);
    });
    return Promise.all(drop.map(delItem)).then(function () { return drop; });
  }

  function randomId(n) {
    var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    var bytes = new Uint8Array(n || 16);
    root.crypto.getRandomValues(bytes);
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += chars[bytes[i] % chars.length];
    return s;
  }

  /** The attendance code inside a scanned text: the part after the last '#' of the link. */
  function parseCode(text) {
    var s = String(text || '').trim();
    var i = s.lastIndexOf('#');
    if (i >= 0) s = s.slice(i + 1);
    try { s = decodeURIComponent(s); } catch (e) { /* keep as is */ }
    var m = CODE_RE.exec(s.trim());
    return m ? { acct: m[1], sid: m[2], step: Number(m[3]), tok: m[4] } : null;
  }

  function looksLikeHadir(text) {
    return /\/s\/#|[A-Za-z0-9]{8}\.[A-Za-z0-9]{6,16}\.\d/.test(String(text || ''));
  }

  /** Where to send scans, from the site's config.js (saved so the service worker can use it too). */
  function configFrom(c, pageUrl) {
    c = c || {};
    if (c.local) return { local: true, api: new URL('../api/rpc/', pageUrl).href };
    if (c.supabaseUrl && c.supabaseKey) return { local: false, url: String(c.supabaseUrl).trim().replace(/\/+$/, '').replace(/\/rest\/v1$/i, ''), key: String(c.supabaseKey) };
    return null;
  }

  function rpc(cfg, fn, params, timeout) {
    if (!cfg) return Promise.reject(err('SERVER'));
    var url;
    var headers = { 'Content-Type': 'application/json' };
    if (cfg.local) {
      url = cfg.api + fn;
    } else {
      url = cfg.url + '/rest/v1/rpc/hadir_' + fn;
      headers.apikey = cfg.key;
      if (/^eyJ/.test(cfg.key)) headers.Authorization = 'Bearer ' + cfg.key;
    }
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, timeout || 15000);
    return fetch(url, { method: 'POST', headers: headers, body: JSON.stringify(params), signal: ctrl ? ctrl.signal : undefined, cache: 'no-store', credentials: 'omit' })
      .then(function (res) {
        return res.text().then(function (t) {
          var body = null;
          try { body = JSON.parse(t); } catch (e) { body = null; }
          if (body && typeof body === 'object' && typeof body.error === 'string') throw err(body.error);
          if (!res.ok || !body || typeof body !== 'object') throw err(res.status === 404 ? 'NO_SCHEMA' : 'SERVER');
          return body;
        });
      }, function () { throw err('OFFLINE'); })
      .then(function (v) { clearTimeout(timer); return v; }, function (e) { clearTimeout(timer); throw e; });
  }

  /** Send a scan. `queued` = not sent at the moment of scanning (checked against the time the code was shown). */
  function submitScan(cfg, it, ctx, queued) {
    var now = Date.now();
    var body = { step: it.step, tok: it.tok, dev: ctx.dev, queued: !!queued, scannedAt: it.scannedAt, sentAt: now };
    if (ctx.name) body.name = String(ctx.name).slice(0, 120);
    if (ctx.hint) body.hint = ctx.hint;
    return rpc(cfg, 'submit', { p_code: it.acct, p_sid: it.sid, p_kind: 'scan', p_body: body, p_device: ctx.dev }).then(function (r) {
      it.scanId = r.id;
      it.receipt = r.receipt;
      it.sentAt = now;
      it.queuedSend = !!queued;
      it.status = 'sent';
      return it;
    });
  }

  /** Send the name the student chose from the section list. */
  function submitClaim(cfg, it, studentId, dev) {
    return rpc(cfg, 'submit', { p_code: it.acct, p_sid: it.sid, p_kind: 'claim', p_body: { ticket: it.ticket, studentId: studentId, dev: dev }, p_device: dev }).then(function (r) {
      it.scanId = r.id;
      it.receipt = r.receipt;
      it.sentAt = Date.now();
      it.status = 'sent';
      return it;
    });
  }

  /** The teacher's answer, or null while it has not decided yet. */
  function fetchResult(cfg, it) {
    return rpc(cfg, 'result', { p_id: it.scanId, p_receipt: it.receipt }, 10000).then(function (r) {
      return r.done ? r.result : null;
    });
  }

  function outcome(res) {
    if (!res || typeof res !== 'object') return 'retry';
    if (res.ok) return res.result === 'pending' ? 'pending' : 'done';
    if (res.code === 'SELECT') return 'select';
    return 'failed';
  }

  /** Record the teacher's answer on the item; remember who this phone belongs to. */
  function applyResult(it, res, profile, hints) {
    var o = outcome(res);
    it.attempts = (it.attempts || 0) + 1;
    it.lastTryAt = Date.now();
    if (res && res.subject) {
      it.subject = res.subject;
      it.teacher = res.teacher;
      it.section = res.section;
    }
    if (o === 'done' || o === 'pending') {
      it.status = o;
      it.result = res.result;
      it.message = res.message;
      it.studentName = res.student && res.student.name;
      it.code = null;
      delete it.ticket;
      delete it.roster;
      delete it.suggestions;
      if (res.student && res.student.id) {
        if (hints) hints[it.acct] = res.student.id;
        if (profile) profile.name = res.student.name;
      }
    } else if (o === 'select') {
      it.status = 'select';
      it.ticket = res.ticket;
      it.ticketAt = Date.now();
      it.roster = res.roster || [];
      it.suggestions = res.suggestions || [];
      it.message = res.message;
      it.selectQueued = !!it.queuedSend;
    } else if (o === 'failed') {
      it.status = 'failed';
      it.code = res.code;
      it.message = res.message || 'تعذّر التسجيل';
    } else {
      it.status = 'queued';
    }
    return o;
  }

  function withLock(fn) {
    var locks = root.navigator && root.navigator.locks;
    if (locks && locks.request) return locks.request('hadir-outbox', fn);
    return fn();
  }

  /** Send every saved scan and collect the answers that arrived. */
  function flush() {
    return withLock(function () {
      return Promise.all([getMeta('cfg'), getMeta('dev'), getMeta('profile'), getMeta('hints'), allItems()]).then(function (v) {
        var cfg = v[0];
        var dev = v[1];
        var profile = v[2] || {};
        var hints = v[3] || {};
        var items = v[4];
        var out = { changed: [], offline: false, queued: 0, sending: 0, results: [] };
        if (!cfg || !dev) return out;
        var metaChanged = false;
        // a scan stays 'sending' only while the page sends it; long after, the page was closed meanwhile
        var stale = Date.now() - 90000;
        var queued = items.filter(function (i) { return i.status === 'queued' || (i.status === 'sending' && (i.scannedAt || 0) < stale); }).reverse();
        out.sending = items.filter(function (i) { return i.status === 'sending' && (i.scannedAt || 0) >= stale; }).length;
        var sent = items.filter(function (i) { return i.status === 'sent'; });

        function sendNext(k) {
          if (k >= queued.length) return Promise.resolve();
          var it = queued[k];
          return submitScan(cfg, it, { dev: dev, name: profile.name, hint: hints[it.acct] }, true).then(function () {
            out.changed.push(it.id);
            sent.push(it);
            return putItem(it).then(function () { return sendNext(k + 1); });
          }, function (e) {
            if (RETRY[e.code]) { out.offline = true; return null; }
            it.status = 'failed';
            it.code = e.code;
            it.message = SUBMIT_ERRORS[e.code] || 'تعذّر إرسال التسجيل';
            out.changed.push(it.id);
            return putItem(it).then(function () { return sendNext(k + 1); });
          });
        }

        function checkNext(k) {
          if (out.offline || k >= sent.length) return Promise.resolve();
          var it = sent[k];
          if (Date.now() - (it.sentAt || it.scannedAt || 0) > 30 * 86400000) {
            it.status = 'failed';
            it.message = SUBMIT_ERRORS.OLD;
            out.changed.push(it.id);
            return putItem(it).then(function () { return checkNext(k + 1); });
          }
          return fetchResult(cfg, it).then(function (res) {
            if (!res) return checkNext(k + 1);
            var o = applyResult(it, res, profile, hints);
            if (o === 'done' || o === 'pending') metaChanged = true;
            out.changed.push(it.id);
            out.results.push({ id: it.id, outcome: o });
            return putItem(it).then(function () { return checkNext(k + 1); });
          }, function (e) {
            if (e.code === 'NOT_FOUND') {
              it.status = 'failed';
              it.code = 'NOT_FOUND';
              it.message = SUBMIT_ERRORS.NOT_FOUND;
              out.changed.push(it.id);
              return putItem(it).then(function () { return checkNext(k + 1); });
            }
            out.offline = !!RETRY[e.code];
            return null;
          });
        }

        return sendNext(0)
          .then(function () { return checkNext(0); })
          .then(function () { return metaChanged ? Promise.all([setMeta('hints', hints), setMeta('profile', profile)]) : null; })
          .then(allItems)
          .then(function (list) {
            out.queued = list.filter(function (i) { return i.status === 'queued'; }).length;
            out.waiting = list.filter(function (i) { return i.status === 'sent'; }).length;
            return trim(list);
          })
          .then(function () { return out; });
      });
    });
  }

  root.HadirOutbox = {
    RETRY: RETRY,
    SUBMIT_ERRORS: SUBMIT_ERRORS,
    openDb: openDb,
    allItems: allItems,
    putItem: putItem,
    delItem: delItem,
    getMeta: getMeta,
    setMeta: setMeta,
    randomId: randomId,
    parseCode: parseCode,
    looksLikeHadir: looksLikeHadir,
    configFrom: configFrom,
    rpc: rpc,
    submitScan: submitScan,
    submitClaim: submitClaim,
    fetchResult: fetchResult,
    applyResult: applyResult,
    outcome: outcome,
    flush: flush,
    withLock: withLock,
  };
})(self);
