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
    // one phone per student: this phone, or this account, was used for attendance before
    DEVICE_LOCKED: 'هذا الهاتف مرتبط بحساب {name} لأنه سجّل حضوره منه، ولا يمكن استخدامه لحساب طالب آخر. إذا كان الهاتف لك فراجع الأستاذ.',
    ACCOUNT_BOUND: 'هذا الحساب مرتبط بهاتف آخر سُجّل الحضور منه. إذا كان هذا هاتفك نفسه فافتح الصفحة من المكان الذي سجّلت منه أول مرة (المتصفح نفسه أو أيقونة «حاضر»). وإذا غيّرت هاتفك أو مُسحت بياناته فاطلب من أستاذك السماح بهاتف جديد.',
  };
  var dbPromise = null;

  function err(code, data) {
    var e = new Error(code);
    e.code = code;
    e.data = data || {};
    return e;
  }

  function errorText(e) {
    return (SUBMIT_ERRORS[e.code] || 'تعذّر إرسال التسجيل').replace('{name}', (e.data && e.data.name) || 'طالب آخر');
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
  /**
   * Change a saved value in one step (another tab or the service worker may write it too). `fn` gets the saved value and
   * returns the new one, or undefined to leave it. Resolves the value that is saved now.
   */
  function changeMeta(k, fn) {
    var now;
    return run('meta', 'readwrite', function (os) {
      var req = os.get(k);
      req.onsuccess = function () {
        now = req.result ? req.result.v : undefined;
        var next = fn(now);
        if (next === undefined) return;
        now = next;
        os.put({ k: k, v: next });
      };
    }).then(function () { return now; });
  }

  /** Keep at most 80 finished items; unsent ones are never dropped. */
  function trim(items) {
    var done = 0;
    var drop = [];
    items.forEach(function (it) {
      if (it.status === 'queued' || it.status === 'held' || it.status === 'sent' || it.status === 'sending') return;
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

  function latinDigits(s) {
    return String(s == null ? '' : s)
      .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); });
  }

  /** The exam number as typed, cleaned: Latin digits, no spaces or invisible marks (the teacher compares it the same way). */
  function cleanExam(s) {
    return latinDigits(s).replace(/[\s\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').slice(0, 40);
  }

  /** The form exam numbers are compared in (the same rule as examKey in js/core/arabic.js). */
  function examKey(s) {
    return cleanExam(s).replace(/[-_/\\.]/g, '').toLowerCase();
  }

  /** The last 10 digits of a phone number: 07701234567, 7701234567 and +964 770 123 4567 are the same number. */
  function phoneKey(s) {
    var d = latinDigits(s).replace(/\D/g, '');
    return d.length >= 7 ? d.slice(-10) : '';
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
          if (body && typeof body === 'object' && typeof body.error === 'string') throw err(body.error, body);
          if (!res.ok || !body || typeof body !== 'object') throw err(res.status === 404 ? 'NO_SCHEMA' : 'SERVER');
          return body;
        });
      }, function () { throw err('OFFLINE'); })
      .then(function (v) { clearTimeout(timer); return v; }, function (e) { clearTimeout(timer); throw e; });
  }

  /**
   * Send a scan. `queued` = not sent at the moment of scanning (checked against the time the code was shown).
   * The exam number and phone are those the student was signed in with when scanning (it.ex, it.ph), or now (ctx).
   */
  function submitScan(cfg, it, ctx, queued) {
    var now = Date.now();
    var body = { step: it.step, tok: it.tok, dev: ctx.dev, queued: !!queued, scannedAt: it.scannedAt, sentAt: now };
    if (!it.ex && ctx.ex) { // saved before signing in
      it.ex = ctx.ex;
      it.ph = ctx.ph;
    }
    if (it.ex) body.ex = String(it.ex).slice(0, 40);
    if (it.ph) body.ph = String(it.ph).slice(0, 20);
    return rpc(cfg, 'submit', { p_code: it.acct, p_sid: it.sid, p_kind: 'scan', p_body: body, p_device: ctx.dev }).then(function (r) {
      it.scanId = r.id;
      it.receipt = r.receipt;
      it.sentAt = now;
      it.queuedSend = !!queued;
      it.status = 'sent';
      return it;
    });
  }

  /**
   * Sign in with the exam number and phone of the deanship list. Resolves {ok, name, exam, phoneListed, bound, releasedAt,
   * now}: bound tells whether this phone (dev) is linked to this student since an earlier attendance, releasedAt when a
   * teacher allowed the student a new phone instead of it. Rejects with code NO_EXAM, BAD_PHONE, BAD_INPUT, RATE,
   * DEVICE_LOCKED (another student's phone), ACCOUNT_BOUND (the account is linked to another phone), or a connection
   * problem (OFFLINE, SERVER, NO_SCHEMA).
   */
  function studentLogin(cfg, exam, phone, dev) {
    var ask = function (more) {
      return rpc(cfg, 'student_login', Object.assign({ p_exam: cleanExam(exam), p_phone: phoneKey(phone) }, more), 12000);
    };
    return ask({ p_dev: dev }).catch(function (e) {
      if (e.code !== 'NO_SCHEMA') throw e;
      return ask({}); // a database from before the phone lock does not know p_dev
    }).then(function (r) {
      if (!r.ok) throw err('SERVER');
      return r;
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
    return 'failed';
  }

  /** Record the teacher's answer on the item. */
  function applyResult(it, res) {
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
    } else if (o === 'failed') {
      it.status = 'failed';
      it.code = res.code;
      it.message = res.message || 'تعذّر التسجيل';
    } else {
      it.status = 'queued';
    }
    return o;
  }

  /**
   * Once attendance is accepted from this phone the account stays on it (login.lockedAt): no sign-out and no other account,
   * also after closing the page. `bound` false: the teacher does not link students to phones, or has not approved yet.
   * Resolves the saved sign-in.
   */
  function keepLogin(it, res) {
    var keep = !!res && !!res.ok && (res.bound === undefined ? outcome(res) === 'done' : res.bound === true);
    return changeMeta('login', function (login) {
      if (!keep || !login || !login.exam || !it.ex || examKey(it.ex) !== examKey(login.exam)) return undefined;
      return Object.assign({}, login, { lockedAt: login.lockedAt || Date.now(), seenAt: Date.now(), problem: null });
    });
  }

  function withLock(fn) {
    var locks = root.navigator && root.navigator.locks;
    if (locks && locks.request) return locks.request('hadir-outbox', fn);
    return fn();
  }

  /** Send every saved scan and collect the answers that arrived. */
  function flush() {
    return withLock(function () {
      return Promise.all([getMeta('cfg'), getMeta('dev'), getMeta('login'), allItems()]).then(function (v) {
        var cfg = v[0];
        var dev = v[1];
        var login = v[2];
        var items = v[3];
        var out = { changed: [], offline: false, queued: 0, sending: 0, results: [] };
        if (!cfg || !dev) return out;
        var who = login && login.exam ? { ex: cleanExam(login.exam), ph: phoneKey(login.phone) } : null;
        // a scan stays 'sending' only while the page sends it; long after, the page was closed meanwhile
        var stale = Date.now() - 90000;
        // a scan saved before signing in waits for the sign-in
        var queued = items.filter(function (i) { return (i.status === 'queued' || (i.status === 'sending' && (i.scannedAt || 0) < stale)) && (i.ex || who); }).reverse();
        out.sending = items.filter(function (i) { return i.status === 'sending' && (i.scannedAt || 0) >= stale; }).length;
        var sent = items.filter(function (i) { return i.status === 'sent'; });

        function sendNext(k) {
          if (k >= queued.length) return Promise.resolve();
          var it = queued[k];
          return submitScan(cfg, it, { dev: dev, ex: who && who.ex, ph: who && who.ph }, true).then(function () {
            out.changed.push(it.id);
            sent.push(it);
            return putItem(it).then(function () { return sendNext(k + 1); });
          }, function (e) {
            if (RETRY[e.code]) { out.offline = true; return null; }
            it.status = 'failed';
            it.code = e.code;
            it.message = errorText(e);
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
            var o = applyResult(it, res);
            out.changed.push(it.id);
            out.results.push({ id: it.id, outcome: o });
            return putItem(it).then(function () { return keepLogin(it, res); }).then(function () { return checkNext(k + 1); });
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
    errorText: errorText,
    openDb: openDb,
    allItems: allItems,
    putItem: putItem,
    delItem: delItem,
    getMeta: getMeta,
    setMeta: setMeta,
    changeMeta: changeMeta,
    randomId: randomId,
    parseCode: parseCode,
    looksLikeHadir: looksLikeHadir,
    configFrom: configFrom,
    rpc: rpc,
    submitScan: submitScan,
    studentLogin: studentLogin,
    cleanExam: cleanExam,
    examKey: examKey,
    phoneKey: phoneKey,
    keepLogin: keepLogin,
    fetchResult: fetchResult,
    applyResult: applyResult,
    outcome: outcome,
    flush: flush,
    withLock: withLock,
  };
})(self);
