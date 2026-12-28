/*
 * صندوق إرسال صفحة الطالب: يحفظ حساب الطالب وكل مسح في الهاتف (IndexedDB)، ثم يرسل المسح إلى الخادم ويجلب رد جهاز الأستاذ.
 * يُستخدم في الصفحة وفي عامل الخدمة (لإرسال التسجيلات المحفوظة في الخلفية عند عودة الاتصال).
 *
 * The account on this phone (meta 'account'); the server has the last word about it:
 *   {state: 'open', exam, name, since}        signed in: the server opened the account for this phone (meta 'phone')
 *   {state: 'saved', exam, code}              typed without a connection: the server has not seen it yet
 *   {state: 'wait', why, until, exam?, code?} nobody can sign in before `until` (this phone's clock). With a code the page
 *                                             signs in by itself then. why: PHONE_WAIT, ACCOUNT_WAIT or ACCOUNT_OPEN
 *   {state: 'out', why?, exam?, name?}        nobody is signed in. why: what the sign-in screen tells the student
 * The states of a saved scan: queued (not sent), sending, sent (the teacher's page has not answered yet), held (this teacher
 * needs another personal code), and the answer: done, pending (the teacher decides later) or failed. ex: the exam number of
 * the account it was scanned with; without it the scan belongs to the student who signs in next.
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
    OLD_TEACHER: 'صفحة الأستاذ مفتوحة بإصدار قديم لا يعرف الرموز الشخصية. اطلب منه أن يضغط «تحديث الآن» في صفحته، ثم امسح الرمز مرة أخرى.',
    NOT_LISTED: 'رقمك الامتحاني غير موجود في قائمة {teacher}. راجع الأستاذ ليضيفك إلى شعبتك.',
    OTHER_ACCOUNT: 'مُسح هذا الرمز من حساب طالب آخر على هذا الهاتف، فلم يُرسل.',
  };
  var dbPromise = null;

  function err(code, data) {
    var e = new Error(code);
    e.code = code;
    e.data = data || {};
    return e;
  }

  /** "د. علي (رياضيات)" */
  function teacherName(d) {
    return d && d.teacher ? d.teacher + (d.subject ? ' (' + d.subject + ')' : '') : 'الأستاذ';
  }

  function errorText(e) {
    return (SUBMIT_ERRORS[e.code] || 'تعذّر إرسال التسجيل').replace('{teacher}', teacherName(e.data));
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

  /** The exam number or the personal code as typed, cleaned: Latin digits, no spaces or invisible marks. */
  function clean(s) {
    return latinDigits(s).replace(/[\s\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').slice(0, 40);
  }

  /** The form exam numbers are compared in (the same rule as examKey in js/core/arabic.js). */
  function examKey(s) {
    return clean(s).replace(/[-_/\\.]/g, '').toLowerCase();
  }

  function looksLikeHadir(text) {
    return /\/s\/#|[A-Za-z0-9]{8}\.[A-Za-z0-9]{6,16}\.\d/.test(String(text || ''));
  }

  /** Where to send scans, from the site's config.js (saved so the service worker can use it too). */
  function configFrom(c, pageUrl) {
    c = c || {};
    if (c.local || c.server) return { local: !!c.local, api: new URL('../api/rpc/', pageUrl).href };
    if (c.supabaseUrl && c.supabaseKey) return { local: false, url: String(c.supabaseUrl).trim().replace(/\/+$/, '').replace(/\/rest\/v1$/i, ''), key: String(c.supabaseKey) };
    return null;
  }

  function rpc(cfg, fn, params, timeout) {
    if (!cfg) return Promise.reject(err('SERVER'));
    var url;
    var headers = { 'Content-Type': 'application/json' };
    if (cfg.api) {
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

  // ---------------------------------------------------------------- the account

  function opened(r) {
    if (!r.ok || !r.exam) throw err('SERVER');
    return { state: 'open', exam: String(r.exam), name: String(r.name || ''), since: r.since };
  }

  /**
   * Sign in on this phone with an exam number and a personal code. `who.teacher` (the code in the teacher's QR) asks that
   * teacher only: a student has a code from each one. Resolves the account to save. Rejects with a connection problem
   * (RETRY), or with the reason of the refusal: see refused().
   */
  function signIn(cfg, phone, who) {
    var params = { p_exam: clean(who.exam), p_code: clean(who.code), p_dev: phone };
    if (who.teacher) params.p_teacher = who.teacher;
    return rpc(cfg, 'student_login', params, 12000).then(opened, function (e) {
      if (e.code !== 'PHONE_OTHER') throw e;
      // another student is signed in here: a scan that waited for this sign-in must not go out with that account
      return allItems().then(function (list) {
        return Promise.all(list.filter(function (i) { return i.status === 'queued' && !i.ex; }).map(function (i) { return delItem(i.id); }));
      }).then(function () { throw e; });
    });
  }

  /** The account to save when the server refused `who`: wait for some minutes, or type again. */
  function refused(e, who) {
    if (e.data.wait > 0) return { state: 'wait', why: e.code, until: Date.now() + e.data.wait * 1000, exam: who.exam, code: who.code };
    return { state: 'out', why: e.code, exam: who.exam, name: e.data.name };
  }

  /** Milliseconds left of the waiting. Much more than 15 minutes: the phone's clock was changed, so ask the server again. */
  function waitLeft(acc) {
    var ms = acc.until - Date.now();
    return ms > 0 && ms < 17 * 60000 ? ms : 0;
  }

  /** The saved account after the server told who is signed in on this phone (hadir_student_state). */
  function fromState(r, acc) {
    if (r.ok) return opened(r);
    if (r.wait > 0) return Object.assign({ state: 'wait', why: 'PHONE_WAIT', until: Date.now() + r.wait * 1000 }, acc && acc.code ? { exam: acc.exam, code: acc.code } : {});
    if (acc && acc.state === 'open') return { state: 'out', why: 'CLOSED', exam: acc.exam };
    if (acc && acc.state === 'wait' && !acc.code) return { state: 'out' }; // the waiting is over
    return acc;
  }

  /**
   * Ask the server about the account on this phone. An account that was typed without a connection, or whose waiting is
   * over, is signed in now. Resolves the saved account; rejects when there is no answer (RETRY).
   */
  function refreshAccount(cfg, phone) {
    return getMeta('account').then(function (acc) {
      var state = function () {
        return rpc(cfg, 'student_state', { p_dev: phone }, 10000).then(function (r) { return fromState(r, acc); });
      };
      var typed = acc && acc.code && !(acc.state === 'wait' && waitLeft(acc));
      return (typed ? signIn(cfg, phone, acc).catch(function (e) {
        if (RETRY[e.code]) throw e;
        return e.code === 'PHONE_OTHER' ? state() : refused(e, acc); // another student is signed in here: show that account
      }) : state()).then(function (next) {
        return changeMeta('account', function (now) {
          return next && JSON.stringify(now) === JSON.stringify(acc) ? next : undefined; // changed meanwhile, in another tab
        });
      });
    });
  }

  /** Close the account on this phone. Nobody can sign in on it for a while, and nobody can open the account elsewhere. */
  function signOut(cfg, phone) {
    return rpc(cfg, 'student_logout', { p_dev: phone }, 12000).then(function (r) {
      var acc = fromState(r, null) || { state: 'out' };
      return setMeta('account', acc).then(function () { return acc; });
    });
  }

  /**
   * What the registers of the student's teachers say: {ok, items: [{subject, teacher, section, held, present, late, excused, pending,
   * absent, last, settings, dept, planned}]}. ok is false when nobody is signed in on this phone.
   */
  function fetchReport(cfg, phone) { return rpc(cfg, 'student_report', { p_dev: phone }, 15000); }

  // ---------------------------------------------------------------- scans

  /** Send a scan. `queued` = not sent at the moment of scanning (checked against the time the code was shown). */
  function submitScan(cfg, it, phone, queued) {
    var now = Date.now();
    var body = { v: 3, step: it.step, tok: it.tok, queued: !!queued, scannedAt: it.scannedAt, sentAt: now };
    return rpc(cfg, 'submit', { p_code: it.acct, p_sid: it.sid, p_kind: 'scan', p_body: body, p_device: phone }).then(function (r) {
      it.scanId = r.id;
      it.receipt = r.receipt;
      it.sentAt = now;
      it.queuedSend = !!queued;
      it.v = body.v;
      it.status = 'sent';
      delete it.need;
      return it;
    });
  }

  /** This teacher's list has another personal code for the student: keep the scan until it is typed. */
  function needCode(it, e) {
    it.status = 'held';
    it.need = { name: e.data.teacher || '', subject: e.data.subject || '' };
  }

  /** The teacher's answer, or null while it has not decided yet. */
  function fetchResult(cfg, it) {
    return rpc(cfg, 'result', { p_id: it.scanId, p_receipt: it.receipt }, 10000).then(function (r) {
      if (!r.done) return null;
      // the server wrote the account into the scan, so only a teacher's page from before the personal codes misses it
      if (it.v && r.result && r.result.code === 'LOGIN_REQUIRED') return Object.assign(r.result, { code: 'OLD_TEACHER', message: SUBMIT_ERRORS.OLD_TEACHER });
      return r.result;
    });
  }

  function outcome(res) {
    if (!res || typeof res !== 'object') return 'retry';
    if (res.ok) return res.result === 'pending' ? 'pending' : 'done';
    return 'failed';
  }

  /** Record the teacher's answer on the item. */
  function applyResult(it, res) {
    // sent by the page from before the personal codes: the scan goes out again after the sign-in
    var o = !it.v && res && res.code === 'LOGIN_REQUIRED' ? 'retry' : outcome(res);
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

  function withLock(fn) {
    var locks = root.navigator && root.navigator.locks;
    if (locks && locks.request) return locks.request('hadir-outbox', fn);
    return fn();
  }

  /** Send every saved scan and collect the answers that arrived. */
  function flush() {
    return withLock(function () {
      return Promise.all([getMeta('cfg'), getMeta('phone'), getMeta('account'), allItems()]).then(function (v) {
        var cfg = v[0];
        var phone = v[1];
        var account = v[2];
        var items = v[3];
        // later: the account can be opened, and the saved scans sent, only when a waiting is over
        var out = { changed: [], account: false, offline: false, later: false, queued: 0, sending: 0, results: [] };
        if (!cfg || !phone) return out;
        // a scan stays 'sending' only while the page sends it; long after, the page was closed meanwhile
        var stale = Date.now() - 90000;
        var queued = items.filter(function (i) { return i.status === 'queued' || (i.status === 'sending' && (i.scannedAt || 0) < stale); }).reverse();
        out.sending = items.filter(function (i) { return i.status === 'sending' && (i.scannedAt || 0) >= stale; }).length;
        var sent = items.filter(function (i) { return i.status === 'sent'; });

        function askAccount() {
          return refreshAccount(cfg, phone).then(function (a) { account = a; out.account = true; }, function () { out.offline = true; });
        }

        function change(it) {
          out.changed.push(it.id);
          return putItem(it);
        }

        function sendNext(k) {
          if (out.offline || k >= queued.length || !account || account.state !== 'open') return Promise.resolve();
          var it = queued[k];
          var next = function () { return sendNext(k + 1); };
          var fail = function (e) {
            it.status = 'failed';
            it.code = e.code;
            it.message = errorText(e);
            return change(it).then(next);
          };
          var me = examKey(account.exam);
          if (it.ex && it.ex !== me) return fail(err('OTHER_ACCOUNT'));
          it.ex = me;
          return submitScan(cfg, it, phone, true).then(function () {
            sent.push(it);
            return change(it).then(next);
          }, function (e) {
            if (RETRY[e.code]) { out.offline = true; return null; }
            if (e.code === 'LOGIN_REQUIRED') return askAccount(); // closed: the scan waits for the next sign-in
            if (e.code !== 'NEED_CODE') return fail(e);
            needCode(it, e);
            return change(it).then(next);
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

        // the account was typed without a connection, or its waiting is over: sign in first
        return (queued.length && account && account.code ? askAccount() : Promise.resolve())
          .then(function () { return sendNext(0); })
          .then(function () { return checkNext(0); })
          .then(allItems)
          .then(function (list) {
            out.queued = list.filter(function (i) { return i.status === 'queued'; }).length;
            out.waiting = list.filter(function (i) { return i.status === 'sent'; }).length;
            out.later = out.queued > 0 && !!account && account.state === 'wait' && !!account.code;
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
    signIn: signIn,
    refused: refused,
    refreshAccount: refreshAccount,
    signOut: signOut,
    fetchReport: fetchReport,
    waitLeft: waitLeft,
    submitScan: submitScan,
    needCode: needCode,
    teacherName: teacherName,
    clean: clean,
    examKey: examKey,
    fetchResult: fetchResult,
    applyResult: applyResult,
    outcome: outcome,
    flush: flush,
    withLock: withLock,
  };
})(self);
