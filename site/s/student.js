/*
 * حاضر — صفحة الطالب.
 * يمسح الطالب الرمز المتغير على شاشة الأستاذ (من داخل الصفحة أو بكاميرا الهاتف)، فيُرسل المسح إلى الخادم
 * ويقرر جهاز الأستاذ قبوله. إذا لم يتوفر اتصال يُحفظ المسح في الهاتف ويُرسل تلقائياً لاحقاً.
 */
(function () {
  'use strict';
  var O = self.HadirOutbox;
  var icon = self.icon;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  };
  var CFG = O.configFrom(self.HADIR_CONFIG, location.href);
  var LOCAL = !!(CFG && CFG.local);
  // the camera works inside the page only on https (or localhost); otherwise the phone's camera app opens the link
  var CAN_SCAN = !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  var LOCALE = 'ar-IQ-u-nu-latn';
  var fmtTime = new Intl.DateTimeFormat(LOCALE, { hour: 'numeric', minute: '2-digit' });
  var fmtDay = new Intl.DateTimeFormat(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' });

  var items = [];
  var dev = '';
  var profile = {};
  var hints = {};
  var view = 'boot';
  var scanner = null;
  var busy = false;
  var flushing = null;
  var flushTimer = null;
  var pick = null;
  var sheet = { open: false, busy: false, actions: [] };
  var installPrompt = null;

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  // ------------------------------------------------------------------ helpers

  function when(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    var same = function (a, b) { return a.toDateString() === b.toDateString(); };
    var day = same(d, new Date()) ? 'اليوم' : same(d, new Date(Date.now() - 86400000)) ? 'أمس' : fmtDay.format(d);
    return day + ' · ' + fmtTime.format(d);
  }

  /** Arabic counted noun: 1 تسجيل واحد, 2 تسجيلان, 3-10 تسجيلات, 11+ تسجيلاً */
  function count(n, forms) {
    if (n === 1) return forms[0];
    if (n === 2) return forms[1];
    if (n >= 3 && n <= 10) return n + ' ' + forms[2];
    return n + ' ' + forms[3];
  }

  function initials(name) {
    var parts = String(name || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
    return parts.slice(0, 2).map(function (p) { return p[0]; }).join(' ');
  }

  function buzz(kind) {
    if (!navigator.vibrate) return;
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return; // not allowed before the first tap
    try { navigator.vibrate(kind === 'ok' ? 60 : kind === 'bad' ? [80, 60, 80] : kind === 'warn' ? [40, 40, 40] : 15); } catch (e) { /* not allowed */ }
  }

  var toastTimer = null;
  function toast(text, tone) {
    tone = tone || 'ok';
    var el = $('toast');
    el.className = 'toast show ' + tone;
    el.innerHTML = icon(tone === 'ok' ? 'circleCheck' : tone === 'bad' ? 'circleX' : 'info') + '<span>' + esc(text) + '</span>';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast'; }, 4200);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    $('toast').className = 'toast';
  }

  function show(name) {
    if (name !== view) hideToast();
    view = name;
    var views = document.querySelectorAll('.view');
    for (var i = 0; i < views.length; i++) views[i].hidden = views[i].id !== 'view-' + name;
    if (name === 'home') renderHome();
    window.scrollTo(0, 0);
  }

  // ------------------------------------------------------------------ bottom sheet

  /** o: {tone, icon, title, text, tips, details, actions: [{label, cls, icon, close, onClick}], busy} */
  function openSheet(o) {
    hideToast();
    sheet = { open: true, busy: !!o.busy, actions: o.actions || [] };
    var h = '';
    if (o.busy) h += '<div class="sheet-spin"><span class="spinner big"></span></div>';
    else if (o.icon) h += '<div class="sheet-icon ' + esc(o.tone || 'info') + '">' + icon(o.icon) + '</div>';
    h += '<h2>' + esc(o.title) + '</h2>';
    if (o.text) h += '<p class="sheet-text">' + esc(o.text) + '</p>';
    if (o.details && o.details.length) {
      h += '<dl class="details">';
      o.details.forEach(function (d) { if (d[1]) h += '<div><dt>' + esc(d[0]) + '</dt><dd>' + esc(d[1]) + '</dd></div>'; });
      h += '</dl>';
    }
    if (o.tips && o.tips.length) {
      h += '<ul class="tips">' + o.tips.map(function (t) { return '<li>' + icon('info') + '<span>' + esc(t) + '</span></li>'; }).join('') + '</ul>';
    }
    if (sheet.actions.length) {
      h += '<div class="sheet-actions">';
      sheet.actions.forEach(function (a, i) {
        h += '<button class="btn ' + esc(a.cls || 'ghost') + '" data-act="' + i + '">' + (a.icon ? icon(a.icon) : '') + esc(a.label) + '</button>';
      });
      h += '</div>';
    }
    $('sheet-body').innerHTML = h;
    var el = $('sheet');
    el.hidden = false;
    requestAnimationFrame(function () { el.classList.add('open'); });
  }

  function closeSheet() {
    sheet = { open: false, busy: false, actions: [] };
    var el = $('sheet');
    el.classList.remove('open');
    el.hidden = true;
  }

  // ------------------------------------------------------------------ help & profile

  function openHelp() {
    var tips = LOCAL
      ? [
        'اتصل بشبكة الواي فاي الخاصة بالقاعة، أو بنقطة الاتصال التي يحددها الأستاذ. لا تحتاج إلى إنترنت.',
        'افتح تطبيق الكاميرا في هاتفك ووجّهه نحو رمز الحضور على الشاشة، ثم اضغط الرابط الذي يظهر.',
        'الرمز يتغير كل ثانيتين، لذلك صورة الرمز لا تنفع. امسح الرمز الظاهر أمامك مباشرة.',
        'في أول مرة اختر اسمك من قائمة الشعبة، فيرتبط هاتفك باسمك لدى الأستاذ.',
      ]
      : [
        'أضف هذه الصفحة إلى الشاشة الرئيسية لهاتفك لتفتحها بسرعة وتعمل حتى بدون إنترنت.',
        'عندما يعرض الأستاذ رمز الحضور اضغط «امسح رمز الحضور» ووجّه الكاميرا نحو الشاشة، أو امسح الرمز بتطبيق الكاميرا في هاتفك.',
        'الرمز يتغير كل ثانيتين، لذلك صورة الرمز لا تنفع. امسح الرمز الظاهر أمامك مباشرة.',
        'في أول مرة لدى كل أستاذ اختر اسمك من قائمة الشعبة، فيرتبط هاتفك باسمك.',
        'إذا لم يتوفر إنترنت يُحفظ المسح في هاتفك ويُرسل تلقائياً عند عودة الاتصال. يفضّل أن يكون ذلك قبل نهاية المحاضرة.',
      ];
    openSheet({ tone: 'info', icon: 'book', title: 'طريقة تسجيل الحضور', tips: tips, actions: [{ label: 'فهمت', cls: 'primary', close: true }] });
  }

  function openProfile() {
    openSheet({
      tone: 'info',
      icon: 'user',
      title: profile.name || 'الطالب',
      details: [['رمز هذا الهاتف', dev.slice(1, 7).toUpperCase()]],
      tips: [
        'عند أول تسجيل لدى أي أستاذ يرتبط اسمك بهذا الهاتف. إذا غيّرت هاتفك أو مسحت بيانات المتصفح، اطلب من الأستاذ إلغاء ربط الهاتف القديم.',
        'لا تمسح بيانات هذا الموقع من المتصفح، ففيها رمز هاتفك وتسجيلاتك المحفوظة.',
      ],
      actions: [
        { label: 'طريقة الاستخدام', icon: 'help', onClick: openHelp },
        { label: 'إغلاق', cls: 'primary', close: true },
      ],
    });
  }

  // ------------------------------------------------------------------ install (add to home screen)

  function isStandalone() {
    return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  }
  function isIOS() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function renderInstall() {
    var dismissed = false;
    try { dismissed = !!localStorage.getItem('hadir.noInstall'); } catch (e) { dismissed = false; }
    var showIt = !LOCAL && !isStandalone() && !dismissed && (installPrompt || isIOS());
    $('install-card').hidden = !showIt;
    if (!showIt) return;
    $('install-text').textContent = installPrompt
      ? 'تفتحها بلمسة واحدة وتعمل حتى بدون إنترنت.'
      : 'لتفتحها بسرعة وتعمل بدون إنترنت: اضغط زر المشاركة في المتصفح ثم «إضافة إلى الشاشة الرئيسية». يفضّل ذلك قبل أول تسجيل.';
    $('btn-install').hidden = !installPrompt;
  }

  // ------------------------------------------------------------------ home

  var STATUS = {
    present: { cls: 'ok', label: 'حاضر', icon: 'circleCheck' },
    late: { cls: 'late', label: 'متأخر', icon: 'clock' },
    already: { cls: 'ok', label: 'مسجّل', icon: 'circleCheck' },
    excused: { cls: 'ok', label: 'مجاز', icon: 'circleCheck' },
    pending: { cls: 'pending', label: 'بانتظار الأستاذ', icon: 'hourglass' },
    sent: { cls: 'pending', label: 'بانتظار الرد', icon: 'hourglass' },
    sending: { cls: 'queued', label: 'جارٍ الإرسال', icon: 'send' },
    queued: { cls: 'queued', label: 'بانتظار الإرسال', icon: 'wifiOff' },
    select: { cls: 'queued', label: 'اختر اسمك', icon: 'user' },
    failed: { cls: 'bad', label: 'لم يُقبل', icon: 'circleX' },
  };

  function statusOf(it) {
    if (it.status === 'done') return STATUS[it.result] || STATUS.present;
    return STATUS[it.status] || STATUS.failed;
  }

  function historyRow(it) {
    var st = statusOf(it);
    var title = it.subject || 'محاضرة';
    var sub = [it.teacher, it.section].filter(Boolean).join(' · ')
      || (it.status === 'queued' ? 'لم يُرسل بعد' : it.status === 'sent' ? 'وصل وينتظر رد جهاز الأستاذ' : '');
    return '<li><button class="h-item" data-id="' + esc(it.id) + '">'
      + '<span class="h-ic ' + st.cls + '">' + icon(st.icon) + '</span>'
      + '<span class="h-main"><b>' + esc(title) + '</b><small>' + esc(sub) + '</small><small class="muted">' + esc(when(it.scannedAt)) + '</small></span>'
      + '<span class="badge ' + st.cls + '">' + esc(st.label) + '</span>'
      + '</button></li>';
  }

  function renderHome() {
    $('btn-profile').hidden = !profile.name;
    if (profile.name) {
      $('me-name').textContent = profile.name;
      $('me-initials').textContent = initials(profile.name);
    }
    $('scan-tip').textContent = LOCAL
      ? 'افتح تطبيق الكاميرا في هاتفك ووجّهه نحو الرمز الظاهر على شاشة الأستاذ وأنت متصل بشبكة القاعة'
      : 'وجّه الكاميرا نحو الرمز الظاهر على شاشة الأستاذ. يعمل حتى بدون إنترنت';
    var queued = items.filter(function (i) { return i.status === 'queued'; });
    var select = items.filter(function (i) { return i.status === 'select'; });

    $('queue-card').hidden = !queued.length;
    $('queue-title').textContent = count(queued.length, ['تسجيل واحد محفوظ بدون اتصال', 'تسجيلان محفوظان بدون اتصال', 'تسجيلات محفوظة بدون اتصال', 'تسجيلاً محفوظاً بدون اتصال']);
    $('queue-text').textContent = LOCAL
      ? 'سيُرسل تلقائياً عند الاتصال بشبكة القاعة. أبقِ الصفحة مفتوحة قبل نهاية المحاضرة.'
      : 'سيُرسل تلقائياً عند عودة الإنترنت، حتى لو أغلقت الصفحة في أغلب الهواتف. يفضّل أن يكون ذلك قبل نهاية المحاضرة.';
    var syncBtn = $('btn-sync');
    syncBtn.disabled = !!flushing;
    syncBtn.innerHTML = flushing ? '<span class="spinner"></span> جارٍ الإرسال…' : icon('send') + ' إرسال الآن';

    $('select-card').hidden = !select.length;
    if (select.length) {
      var it = select[0];
      $('select-text').textContent = 'لم يتعرف جهاز الأستاذ على اسمك' + (it.subject ? ' في محاضرة ' + it.subject : '') + '. اختر اسمك من القائمة لإكمال التسجيل.';
      $('btn-select').dataset.id = it.id;
    }
    renderInstall();
    $('history-count').textContent = items.length ? String(items.length) : '';
    $('history').innerHTML = items.length
      ? items.map(historyRow).join('')
      : '<li class="empty">' + icon('history') + '<b>لا توجد تسجيلات بعد</b><span>بعد أول مسح لرمز الحضور ستظهر محاضراتك هنا</span></li>';
  }

  function details(it, res) {
    return [
      ['الطالب', (res && res.student && res.student.name) || it.studentName],
      ['المادة', it.subject],
      ['الأستاذ', it.teacher],
      ['الشعبة', it.section],
      ['وقت المسح', when(it.scannedAt)],
    ];
  }

  function openItem(id) {
    var it = items.find(function (i) { return i.id === id; });
    if (!it) return;
    if (it.status === 'select') return openPick(it);
    if (it.status === 'queued') return showQueued(it, false);
    if (it.status === 'sent' || it.status === 'sending') return showWaiting(it);
    var st = statusOf(it);
    var titles = { present: 'تم تسجيل حضورك', late: 'تم تسجيل حضورك متأخراً', already: 'حضورك مسجّل', excused: 'تم تسجيلك', pending: 'بانتظار موافقة الأستاذ', failed: 'لم يتم قبول التسجيل' };
    var key = it.status === 'done' ? it.result : it.status;
    openSheet({
      tone: st.cls,
      icon: st.icon,
      title: titles[key] || st.label,
      text: it.message,
      details: details(it),
      actions: [
        { label: 'إغلاق', cls: 'primary', close: true },
        { label: 'حذف من السجل', icon: 'trash', cls: 'ghost danger', onClick: function () { removeItem(it); } },
      ],
    });
  }

  function removeItem(it) {
    items = items.filter(function (i) { return i !== it; });
    O.delItem(it.id).catch(function () {});
    closeSheet();
    renderHome();
  }

  // ------------------------------------------------------------------ sending

  function saveItem(it) { return O.putItem(it).catch(function () { /* storage full or blocked */ }); }
  function saveMeta() { return Promise.all([O.setMeta('profile', profile), O.setMeta('hints', hints)]).catch(function () {}); }

  /** @returns {Promise<{ok:true}|{offline:true}|{error:object}>} */
  function sendScan(it, queued) {
    return O.submitScan(CFG, it, { dev: dev, name: profile.name, hint: hints[it.acct] }, queued).then(function () {
      return saveItem(it).then(function () { return { ok: true }; });
    }, function (e) {
      if (O.RETRY[e.code]) return { offline: true, code: e.code };
      return { error: { ok: false, code: e.code, message: O.SUBMIT_ERRORS[e.code] || 'تعذّر إرسال التسجيل' } };
    });
  }

  /** Wait for the teacher's page to decide (it checks every second during a lecture). */
  function waitAnswer(it, ms) {
    var end = Date.now() + ms;
    var tries = 0;
    function next() {
      if (Date.now() > end) return Promise.resolve({ timeout: true });
      return sleep(tries++ < 6 ? 500 : 1000).then(function () {
        return O.fetchResult(CFG, it).then(function (res) {
          return res ? { res: res } : next();
        }, function (e) {
          if (e.code === 'NOT_FOUND') return { res: { ok: false, code: 'NOT_FOUND', message: O.SUBMIT_ERRORS.NOT_FOUND } };
          return next();
        });
      });
    }
    return next();
  }

  function requestBackgroundSend() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    navigator.serviceWorker.ready.then(function (reg) {
      if (reg.sync && reg.sync.register) return reg.sync.register('hadir-outbox');
      return null;
    }).catch(function () {});
  }

  function showResult(it, res) {
    if (res && res.ok) {
      var T = {
        present: ['ok', 'circleCheck', 'تم تسجيل حضورك', 'وصل تسجيلك إلى الأستاذ.'],
        late: ['late', 'clock', 'تم تسجيل حضورك متأخراً', 'سُجّلت متأخراً حسب وقت التأخير الذي حدده الأستاذ.'],
        already: ['ok', 'circleCheck', 'حضورك مسجّل مسبقاً', 'لا حاجة لمسح الرمز مرة أخرى في هذه المحاضرة.'],
        pending: ['pending', 'hourglass', 'بانتظار موافقة الأستاذ', res.message],
        excused: ['ok', 'circleCheck', 'تم تسجيلك', ''],
      };
      var t = T[res.result] || T.present;
      buzz(res.result === 'pending' ? 'warn' : 'ok');
      openSheet({ tone: t[0], icon: t[1], title: t[2], text: t[3], details: details(it, res), actions: [{ label: 'تم', cls: 'primary', close: true }] });
      return;
    }
    buzz('bad');
    var rescan = ['EXPIRED', 'INVALID', 'PAUSED', 'TICKET_EXPIRED', 'TOO_MANY_TRIES', 'UNKNOWN_SESSION', 'NOT_FOUND', 'BAD_REQUEST', 'INTERNAL'].indexOf(res && res.code) >= 0;
    var actions = rescan
      ? [{ label: 'إعادة المسح', cls: 'primary', icon: 'scan', onClick: function () { closeSheet(); openScanner(); } }, { label: 'إغلاق', close: true }]
      : [{ label: 'حسناً', cls: 'primary', close: true }];
    openSheet({ tone: 'bad', icon: 'circleX', title: 'لم يتم تسجيل الحضور', text: (res && res.message) || 'تعذّر التسجيل', details: details(it, res), actions: actions });
  }

  function showQueued(it, fresh) {
    if (fresh) buzz('warn');
    openSheet({
      tone: 'queued',
      icon: 'wifiOff',
      title: fresh ? 'تم حفظ المسح بدون اتصال' : 'تسجيل بانتظار الإرسال',
      text: LOCAL
        ? 'لم يتمكن الهاتف من الوصول إلى جهاز الأستاذ. سيُرسل تسجيلك تلقائياً عندما يتصل الهاتف بشبكة القاعة.'
        : 'لا يوجد اتصال بالإنترنت الآن. حُفظ تسجيلك في هاتفك وسيُرسل تلقائياً عند عودة الاتصال، ويتحقق الأستاذ من أن وقت المسح يطابق وقت ظهور الرمز.',
      details: [['وقت المسح', when(it.scannedAt)]],
      tips: LOCAL
        ? ['تأكد أنك متصل بشبكة الواي فاي الخاصة بالقاعة أو بنقطة اتصال الأستاذ، حتى لو لم يكن فيها إنترنت.', 'أبقِ الصفحة مفتوحة قبل نهاية المحاضرة ليُقبل تسجيلك مباشرة.']
        : ['شغّل بيانات الهاتف أو اتصل بأي شبكة فيها إنترنت قبل نهاية المحاضرة ليُقبل تسجيلك مباشرة.', 'لا تمسح بيانات هذا الموقع من المتصفح قبل إرسال التسجيل.'],
      actions: [
        { label: 'إعادة المحاولة الآن', cls: 'primary', icon: 'refresh', onClick: retryNow },
        { label: 'حسناً', close: true },
      ],
    });
  }

  function showWaiting(it) {
    openSheet({
      tone: 'pending',
      icon: 'hourglass',
      title: 'وصل تسجيلك',
      text: 'تم إرسال تسجيلك وهو بانتظار رد جهاز الأستاذ. سيظهر الرد هنا تلقائياً.',
      details: details(it),
      tips: ['إذا كانت صفحة الأستاذ مغلقة أو بدون إنترنت الآن فسيصل الرد عندما يفتحها.'],
      actions: [{ label: 'حسناً', cls: 'primary', close: true }],
    });
  }

  function retryNow() {
    openSheet({ busy: true, title: 'جارٍ الإرسال…' });
    flushNow().then(function (r) {
      closeSheet();
      if (r && r.offline) toast(LOCAL ? 'لم يتم الوصول إلى جهاز الأستاذ. تأكد من الاتصال بشبكة القاعة' : 'لا يوجد اتصال بالإنترنت بعد', 'bad');
      else if (r && !r.queued) toast('تم إرسال التسجيلات المحفوظة', 'ok');
    });
  }

  /** Common end of a send: save, update the screen, show what happened. */
  function finish(it, res, opts) {
    var o = O.applyResult(it, res, profile, hints);
    // scanning again in the same lecture: the history keeps how the first scan was recorded
    if (o === 'done' && res.result === 'already' && opts.before && opts.before.status === 'done' && opts.before.result) it.result = opts.before.result;
    var p = o === 'done' || o === 'pending' ? saveMeta() : Promise.resolve();
    if (opts.online && o === 'failed') {
      // a problem with this scan (old code, paused, ...): keep the list as it was
      var idx = items.indexOf(it);
      if (opts.before) {
        if (idx >= 0) items[idx] = opts.before;
        p = p.then(function () { return saveItem(opts.before); });
      } else {
        items = items.filter(function (i) { return i !== it; });
        p = p.then(function () { return O.delItem(it.id).catch(function () {}); });
      }
    } else {
      p = p.then(function () { return saveItem(it); });
    }
    return p.then(function () {
      renderHome();
      if (o === 'select') return openPick(it);
      showResult(it, res);
      if (o === 'done' || o === 'pending') setTimeout(flushNow, 800); // connected: send anything left
      return null;
    });
  }

  function checkIn(qr) {
    if (busy) return Promise.resolve();
    busy = true;
    buzz('tap');
    show('home');
    openSheet({ busy: true, title: 'جارٍ تسجيل حضورك…', text: 'يتم إرسال المسح' });
    var fresh = { acct: qr.acct, sid: qr.sid, step: qr.step, tok: qr.tok, scannedAt: Date.now() };
    var it = items.find(function (i) { return i.acct === qr.acct && i.sid === qr.sid && i.status !== 'failed'; });
    var before = it ? clone(it) : null;
    if (it) {
      Object.assign(it, fresh, { status: 'sending' });
    } else {
      it = Object.assign({ id: O.randomId(12), attempts: 0, status: 'sending' }, fresh);
      items.unshift(it);
    }
    requestBackgroundSend();
    return saveItem(it) // if the page is closed now, the scan is still sent later
      .then(function () { return navigator.onLine === false ? { offline: true } : sendScan(it, false); })
      .then(function (r) {
        if (r.offline) {
          if (before && before.status === 'sent') {
            // the earlier scan of this lecture already reached the server: keep waiting for it
            Object.assign(it, before);
            return saveItem(it).then(function () {
              renderHome();
              scheduleFlush();
              showWaiting(it);
            });
          }
          if (before && (before.status === 'done' || before.status === 'pending')) {
            Object.assign(it, before);
            return saveItem(it).then(function () {
              renderHome();
              openSheet({ tone: 'queued', icon: 'wifiOff', title: 'لا يوجد اتصال الآن', text: 'حضورك في هذه المحاضرة مسجّل مسبقاً، ولا حاجة لمسح الرمز مرة أخرى.', actions: [{ label: 'حسناً', cls: 'primary', close: true }] });
            });
          }
          it.status = 'queued';
          return saveItem(it).then(function () {
            renderHome();
            showQueued(it, true);
            requestBackgroundSend();
            scheduleFlush();
          });
        }
        if (r.error) return finish(it, r.error, { online: true, before: before });
        openSheet({ busy: true, title: 'جارٍ تسجيل حضورك…', text: 'بانتظار تأكيد جهاز الأستاذ' });
        return waitAnswer(it, 20000).then(function (w) {
          if (w.timeout) {
            renderHome();
            scheduleFlush();
            return showWaiting(it);
          }
          return finish(it, w.res, { online: true, before: before });
        });
      })
      .catch(function (e) {
        console.error(e);
        closeSheet();
        toast('حدث خطأ غير متوقع، حاول مرة أخرى', 'bad');
      })
      .then(function () {
        busy = false;
        if (items.some(function (i) { return i.status === 'queued' || i.status === 'sent'; })) scheduleFlush();
      });
  }

  /** Send saved scans and collect answers (also done by the service worker when the connection returns). */
  function flushNow() {
    if (flushing) return flushing;
    if (!CFG || !dev || busy) return Promise.resolve(null);
    flushing = O.flush().then(function (r) {
      return O.allItems().then(function (list) {
        // keep the objects the screen may be holding for items that did not change
        var mine = {};
        items.forEach(function (i) { mine[i.id] = i; });
        items = list.map(function (i) { return r.changed.indexOf(i.id) >= 0 || !mine[i.id] ? i : mine[i.id]; });
        return Promise.all([O.getMeta('profile'), O.getMeta('hints')]).then(function (m) {
          profile = m[0] || profile;
          hints = m[1] || hints;
          (r.results || []).forEach(function (x) {
            var it = items.find(function (i) { return i.id === x.id; });
            if (!it) return;
            if (x.outcome === 'done') toast('تم تسجيل حضورك' + (it.subject ? ': ' + it.subject : ''), 'ok');
            if (x.outcome === 'pending') toast('وصل تسجيلك المحفوظ إلى الأستاذ وهو بانتظار موافقته', 'info');
            if (x.outcome === 'select') toast('اختر اسمك لإكمال التسجيل', 'info');
            if (x.outcome === 'failed') toast(it.message || 'لم يُقبل التسجيل', 'bad');
          });
          return r;
        });
      });
    }).catch(function (e) {
      console.error('flush', e);
      return null;
    }).then(function (r) {
      flushing = null;
      if (view === 'home') renderHome(); // the lists only; an open sheet stays
      return r;
    });
    if (view === 'home') renderHome();
    return flushing;
  }

  /** The service worker sent saved scans in the background: show what changed. */
  function reload(results) {
    if (busy || flushing) return;
    Promise.all([O.allItems(), O.getMeta('profile'), O.getMeta('hints')]).then(function (v) {
      if (busy || flushing) return;
      items = v[0];
      profile = v[1] || profile;
      hints = v[2] || hints;
      if (results.some(function (x) { return x.outcome === 'done'; })) toast('تم إرسال تسجيلك المحفوظ وقبوله', 'ok');
      if (view === 'home') renderHome();
    }).catch(function () {});
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setInterval(function () {
      var pendingWork = items.some(function (i) { return i.status === 'queued' || i.status === 'sent'; });
      if (!pendingWork) {
        clearInterval(flushTimer);
        flushTimer = null;
        return;
      }
      if (document.visibilityState === 'visible' && !busy) flushNow();
    }, 8000);
  }

  // ------------------------------------------------------------------ choosing a name

  var DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E8\u06EA-\u06ED\u0640]/g;
  function normalizeArabic(s) {
    return String(s || '').normalize('NFKC').replace(DIACRITICS, '')
      .replace(/[أإآٱ]/g, 'ا').replace(/[ىی]/g, 'ي').replace(/ئ/g, 'ي').replace(/ؤ/g, 'و').replace(/ة/g, 'ه')
      .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  }
  function searchRoster(roster, query) {
    var q = normalizeArabic(query);
    if (!q) return roster.slice();
    var words = q.split(' ');
    return roster.map(function (r) {
      var n = normalizeArabic(r.name);
      if (!words.every(function (w) { return n.indexOf(w) >= 0; })) return null;
      return { r: r, score: n.indexOf(q) === 0 ? 0 : 1 };
    }).filter(Boolean).sort(function (a, b) { return a.score - b.score; }).map(function (x) { return x.r; });
  }

  function openPick(it) {
    pick = { item: it, query: '' };
    $('pick-q').value = '';
    $('pick-sub').textContent = [it.subject, it.section].filter(Boolean).join(' — ');
    renderPick();
    closeSheet();
    show('pick');
  }

  function pickRow(r) {
    return '<li><button class="pick-row" data-sid="' + esc(r.id) + '"' + (r.taken ? ' disabled' : '') + '>'
      + '<span class="p-av">' + esc(initials(r.name)) + '</span><span class="p-name">' + esc(r.name) + '</span>'
      + (r.taken ? '<small>مرتبط بهاتف آخر</small>' : icon('chevronLeft')) + '</button></li>';
  }

  function renderPick() {
    var it = pick.item;
    var query = pick.query;
    var roster = it.roster || [];
    var sugg = query ? [] : (it.suggestions || []).map(function (id) { return roster.find(function (r) { return r.id === id; }); }).filter(function (r) { return r && !r.taken; });
    var list = searchRoster(roster, query);
    $('pick-suggest').innerHTML = sugg.length ? '<h4>هل أنت أحد هؤلاء؟</h4><ul class="pick-list">' + sugg.map(pickRow).join('') + '</ul>' : '';
    $('pick-all-title').hidden = !!query || !sugg.length;
    $('pick-list').innerHTML = list.length ? list.map(pickRow).join('') : '<li class="empty"><b>لا يوجد اسم مطابق</b><span>جرّب كتابة الاسم الأول فقط</span></li>';
  }

  function confirmPick(studentId) {
    var r = (pick.item.roster || []).find(function (x) { return x.id === studentId; });
    if (!r || r.taken) return;
    buzz('tap');
    openSheet({
      tone: 'info',
      icon: 'user',
      title: 'تأكيد الاسم',
      text: 'هل أنت «' + r.name + '»؟',
      tips: ['سيرتبط هذا الهاتف باسمك لدى الأستاذ، ولن يمكن تسجيل طالب آخر منه.', 'اختيار اسم طالب آخر يُعدّ تلاعباً ويظهر للأستاذ.'],
      actions: [
        { label: 'نعم، هذا اسمي', cls: 'primary', icon: 'check', onClick: function () { claim(pick.item, r, false); } },
        { label: 'رجوع', close: true },
      ],
    });
  }

  function claim(it, student, retried) {
    busy = true;
    openSheet({ busy: true, title: 'جارٍ تسجيل حضورك…' });
    var life = (it.selectQueued ? 23 * 60 : 2.5) * 60000;
    var ticketOk = it.ticket && Date.now() - (it.ticketAt || 0) < life;
    var attempt = ticketOk
      ? O.submitClaim(CFG, it, student.id, dev).then(function () {
        return saveItem(it).then(function () { return waitAnswer(it, 20000); });
      }, function (e) {
        return O.RETRY[e.code] ? { offline: true } : { res: { ok: false, code: e.code, message: O.SUBMIT_ERRORS[e.code] || 'تعذّر إرسال التسجيل' } };
      })
      : Promise.resolve({ expired: true });

    return attempt.then(function (w) {
      if (w.timeout) {
        show('home');
        scheduleFlush();
        return showWaiting(it);
      }
      if (w.res && w.res.code !== 'TICKET_EXPIRED') {
        show('home');
        return finish(it, w.res, { online: false });
      }
      if (retried) return offlinePick(it);
      // the ticket is gone (too slow, or the scan was saved offline): ask again with the saved scan
      return sendScan(it, true).then(function (r) {
        if (r.offline) return offlinePick(it);
        if (r.error) { show('home'); return finish(it, r.error, { online: false }); }
        return waitAnswer(it, 20000).then(function (w2) {
          if (w2.timeout) { show('home'); scheduleFlush(); return showWaiting(it); }
          if (w2.res.code === 'SELECT') {
            O.applyResult(it, w2.res, profile, hints);
            return saveItem(it).then(function () {
              if ((it.roster || []).some(function (x) { return x.id === student.id && !x.taken; })) return claim(it, student, true);
              return openPick(it);
            });
          }
          show('home');
          return finish(it, w2.res, { online: false });
        });
      });
    }).catch(function (e) {
      console.error(e);
      show('home');
      toast('حدث خطأ غير متوقع، حاول مرة أخرى', 'bad');
    }).then(function () { busy = false; });
  }

  function offlinePick(it) {
    it.status = 'select';
    return saveItem(it).then(function () {
      show('home');
      openSheet({
        tone: 'queued',
        icon: 'wifiOff',
        title: 'تعذّر الاتصال',
        text: 'بقي المسح محفوظاً على هاتفك. عند عودة الاتصال اختر اسمك مرة أخرى من بطاقة «اختر اسمك» في الصفحة الرئيسية.',
        actions: [{ label: 'حسناً', cls: 'primary', close: true }],
      });
    });
  }

  function notInList() {
    openSheet({
      tone: 'info',
      icon: 'alert',
      title: 'اسمي غير موجود',
      text: 'إذا لم تجد اسمك في قائمة هذه الشعبة فراجع الأستاذ لإضافته، ثم امسح رمز الحضور مرة أخرى.',
      tips: ['تأكد أنك تمسح رمز شعبتك الصحيحة (صباحي أو مسائي).'],
      actions: [{ label: 'حسناً', cls: 'primary', close: true }],
    });
  }

  // ------------------------------------------------------------------ camera

  var lastHint = 0;
  function onCode(text) {
    var qr = O.parseCode(text);
    if (!qr) {
      if (Date.now() - lastHint > 2500) {
        lastHint = Date.now();
        $('scan-msg').textContent = O.looksLikeHadir(text) ? 'الرمز غير واضح، قرّب الكاميرا من الشاشة' : 'هذا ليس رمز حضور من «حاضر»';
        $('scan-msg').classList.add('warn');
        buzz('warn');
      }
      return false;
    }
    stopScanner();
    var other = otherSite(text);
    if (other) {
      // a code shown by a teacher's local server (hall network) or another copy of the site: open it there
      show('home');
      var hall = /^http:/i.test(other);
      openSheet({ busy: true, title: hall ? 'جارٍ فتح صفحة القاعة…' : 'جارٍ فتح صفحة الحضور…', text: hall ? 'يجب أن يكون هاتفك متصلاً بشبكة القاعة' : '' });
      location.href = other;
      return true;
    }
    checkIn(qr);
    return true;
  }

  /** The link in a scanned code when it is a teacher's hall server (http + IP address), to be opened there. */
  function otherSite(text) {
    var u;
    try { u = new URL(String(text).trim()); } catch (e) { return null; }
    if (u.protocol !== 'http:' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname) || !/\/s\/(index\.html)?$/.test(u.pathname)) return null;
    if (u.origin === location.origin) return null;
    return u.href;
  }

  function cameraHelp() {
    openSheet({
      tone: 'info',
      icon: 'camera',
      title: 'امسح الرمز بكاميرا هاتفك',
      text: 'افتح تطبيق الكاميرا في هاتفك ووجّهه نحو رمز الحضور على شاشة الأستاذ، ثم اضغط الرابط الذي يظهر فوق الرمز. ستُفتح هذه الصفحة وتسجّل حضورك تلقائياً.',
      tips: LOCAL ? ['يجب أن يكون هاتفك متصلاً بشبكة القاعة.'] : ['إذا لم تظهر الكاميرا داخل الصفحة فاستخدم متصفح Chrome أو Safari.'],
      actions: [{ label: 'فهمت', cls: 'primary', close: true }],
    });
  }

  function openScanner() {
    if (!CAN_SCAN) return cameraHelp();
    buzz('tap');
    show('scan');
    $('scan-msg').textContent = 'وجّه الكاميرا نحو الرمز الظاهر على شاشة الأستاذ';
    $('scan-msg').classList.remove('warn');
    $('scan-error').hidden = true;
    $('zoom').hidden = true;
    var s = new self.Scanner($('video'), onCode);
    scanner = s;
    return s.start().then(function () {
      if (scanner !== s) { s.stop(); return; } // closed while the camera was starting
      var z = s.zoomRange();
      if (z) {
        var range = $('zoom-range');
        range.min = z.min;
        range.max = z.max;
        range.step = z.step;
        range.value = z.value;
        $('zoom').hidden = false;
      }
    }, function (e) {
      if (scanner !== s) return;
      scanner = null;
      $('scan-error-text').textContent = e.message;
      $('scan-error').hidden = false;
    });
  }

  function stopScanner() {
    if (scanner) scanner.stop();
    scanner = null;
  }

  function closeScanner() {
    stopScanner();
    show('home');
  }

  // ------------------------------------------------------------------ code in the link (scanned with the phone's camera app)

  function takeHashCode() {
    var h = location.hash ? location.hash.slice(1) : '';
    if (!h) return null;
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* old browser */ }
    var qr = O.parseCode('#' + h);
    if (!qr) toast('الرابط لا يحتوي رمز حضور صالحاً', 'bad');
    return qr;
  }

  // ------------------------------------------------------------------ wiring

  function bind() {
    var els = document.querySelectorAll('[data-icon]');
    for (var i = 0; i < els.length; i++) els[i].innerHTML = icon(els[i].dataset.icon);
    $('btn-scan').addEventListener('click', openScanner);
    $('btn-profile').addEventListener('click', openProfile);
    $('btn-help').addEventListener('click', openHelp);
    $('btn-sync').addEventListener('click', retryNow);
    $('btn-select').addEventListener('click', function (e) { openItem(e.currentTarget.dataset.id); });
    $('history').addEventListener('click', function (e) {
      var b = e.target.closest('.h-item');
      if (b) openItem(b.dataset.id);
    });
    $('scan-close').addEventListener('click', closeScanner);
    $('scan-error-close').addEventListener('click', closeScanner);
    $('zoom-range').addEventListener('input', function (e) { if (scanner) scanner.setZoom(Number(e.target.value)); });
    $('pick-back').addEventListener('click', function () { show('home'); });
    $('pick-q').addEventListener('input', function (e) { pick.query = e.target.value; renderPick(); });
    $('view-pick').addEventListener('click', function (e) {
      var b = e.target.closest('.pick-row');
      if (b && !b.disabled) confirmPick(b.dataset.sid);
    });
    $('pick-missing').addEventListener('click', notInList);
    $('sheet').addEventListener('click', function (e) {
      if (e.target.id === 'sheet' && !sheet.busy) return closeSheet();
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var a = sheet.actions[Number(b.dataset.act)];
      if (!a) return;
      if (a.close) closeSheet();
      if (a.onClick) a.onClick();
    });
    $('install-close').addEventListener('click', function () {
      try { localStorage.setItem('hadir.noInstall', '1'); } catch (e) { /* private mode */ }
      renderInstall();
    });
    $('btn-install').addEventListener('click', function () {
      if (!installPrompt) return;
      var p = installPrompt;
      installPrompt = null;
      p.prompt();
      (p.userChoice || Promise.resolve()).then(renderInstall, renderInstall);
    });
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      installPrompt = e;
      renderInstall();
    });
    window.addEventListener('appinstalled', function () { installPrompt = null; renderInstall(); });
    window.addEventListener('hashchange', function () {
      var qr = takeHashCode();
      if (qr) checkIn(qr);
    });
    window.addEventListener('online', function () { flushNow(); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') flushNow();
      else if (view === 'scan') closeScanner(); // give the camera back while in the background
    });
    window.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (sheet.open && !sheet.busy) return closeSheet();
      if (view === 'scan') return closeScanner();
      if (view === 'pick') show('home');
    });
    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.addEventListener('message', function (e) {
        if (e.data && e.data.type === 'outbox') reload(e.data.results || []);
      });
    }
  }

  function registerWorker() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(function () {});
  }

  function fatal(text) {
    document.body.classList.remove('booting');
    show('home');
    $('setup-error').hidden = false;
    $('setup-error').textContent = text;
    $('btn-scan').disabled = true;
  }

  function boot() {
    bind();
    if (!CFG) return fatal('الموقع غير مهيأ بعد: لم يُربط بقاعدة البيانات. أبلغ الأستاذ.');
    if (!window.indexedDB) return fatal('هذا المتصفح لا يسمح بحفظ البيانات. افتح الصفحة في Chrome أو Safari وأوقف وضع التصفح الخاص.');
    var qr = takeHashCode();
    Promise.all([O.getMeta('dev'), O.getMeta('profile'), O.getMeta('hints'), O.allItems()]).then(function (v) {
      dev = v[0] || '';
      profile = v[1] || {};
      hints = v[2] || {};
      items = v[3] || [];
      var waits = [O.setMeta('cfg', CFG)];
      if (!dev) {
        dev = O.randomId(24);
        waits.push(O.setMeta('dev', dev));
      }
      return Promise.all(waits);
    }).then(function () {
      document.body.classList.remove('booting');
      show('home');
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
      registerWorker();
      // scans interrupted by closing the page are sent again
      items.forEach(function (i) {
        if (i.status !== 'sending') return;
        i.status = 'queued';
        saveItem(i);
      });
      if (qr) checkIn(qr).then(function () { flushNow(); scheduleFlush(); });
      else if (items.some(function (i) { return i.status === 'queued' || i.status === 'sent'; })) {
        flushNow();
        scheduleFlush();
      }
    }).catch(function (e) {
      console.error(e);
      fatal('تعذّر فتح التخزين في هذا المتصفح. أوقف وضع التصفح الخاص أو جرّب متصفحاً آخر.');
    });
  }

  boot();

  // for automated tests
  window.__hadir = {
    get items() { return items; },
    get dev() { return dev; },
    flushNow: flushNow,
    checkIn: function (text) { var qr = O.parseCode(text); return qr ? checkIn(qr) : null; },
  };
})();
