/*
 * حاضر — صفحة الطالب.
 * يسجّل الطالب دخوله مرة واحدة بالرقم الامتحاني ورقم الهاتف (كما في قائمة العمادة لدى الأستاذ)، ثم يمسح الرمز
 * المتغير على شاشة الأستاذ (من داخل الصفحة أو بكاميرا الهاتف)، فيُرسل المسح إلى الخادم ويقرر جهاز الأستاذ قبوله.
 * إذا لم يتوفر اتصال يُحفظ المسح في الهاتف ويُرسل تلقائياً لاحقاً.
 * بعد أول حضور مقبول يبقى الحساب على هذا الهاتف: لا تسجيل خروج ولا حساب آخر حتى يسمح الأستاذ بهاتف جديد.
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
  // {exam, phone, name, verified, phoneListed, at, checkedAt, problem, owner, lockedAt, seenAt}: the student signed in on
  // this phone. lockedAt: attendance was registered from it, so the account stays (0: the server said the phone is not
  // linked; undefined: not known yet); seenAt: the last accepted attendance; owner: the student a refused phone belongs to
  var login = null;
  var verifying = null;
  var view = 'boot';
  var scanner = null;
  var busy = false;
  var flushing = null;
  var flushTimer = null;
  var sheet = { open: false, busy: false, actions: [], kind: '' };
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

  /** o: {kind, tone, icon, title, text, tips, details, actions: [{label, cls, icon, close, onClick}], busy} */
  function openSheet(o) {
    hideToast();
    sheet = { open: true, busy: !!o.busy, actions: o.actions || [], kind: o.kind || '' };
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
    sheet = { open: false, busy: false, actions: [], kind: '' };
    var el = $('sheet');
    el.classList.remove('open');
    el.hidden = true;
  }

  // ------------------------------------------------------------------ help & profile

  function openHelp() {
    var tips = LOCAL
      ? [
        'اتصل بشبكة الواي فاي الخاصة بالقاعة، أو بنقطة الاتصال التي يحددها الأستاذ. لا تحتاج إلى إنترنت.',
        'سجّل دخولك مرة واحدة بالرقم الامتحاني ورقم الهاتف كما هما في سجلات عمادة الكلية.',
        'افتح تطبيق الكاميرا في هاتفك ووجّهه نحو رمز الحضور على الشاشة، ثم اضغط الرابط الذي يظهر.',
        'الرمز يتغير كل ثانيتين، لذلك صورة الرمز لا تنفع. امسح الرمز الظاهر أمامك مباشرة.',
        'بعد أول تسجيل حضور يرتبط حسابك بهاتفك هذا، فلا يمكن تسجيل الخروج منه أو استخدامه لحساب طالب آخر.',
      ]
      : [
        'سجّل دخولك مرة واحدة بالرقم الامتحاني ورقم الهاتف كما هما في سجلات عمادة الكلية.',
        'أضف هذه الصفحة إلى الشاشة الرئيسية لهاتفك لتفتحها بسرعة وتعمل حتى بدون إنترنت.',
        'عندما يعرض الأستاذ رمز الحضور اضغط «امسح رمز الحضور» ووجّه الكاميرا نحو الشاشة، أو امسح الرمز بتطبيق الكاميرا في هاتفك.',
        'الرمز يتغير كل ثانيتين، لذلك صورة الرمز لا تنفع. امسح الرمز الظاهر أمامك مباشرة.',
        'بعد أول تسجيل حضور يرتبط حسابك بهاتفك هذا، فلا يمكن تسجيل الخروج منه أو استخدامه لحساب طالب آخر.',
        'إذا لم يتوفر إنترنت يُحفظ المسح في هاتفك ويُرسل تلقائياً عند عودة الاتصال. يفضّل أن يكون ذلك قبل نهاية المحاضرة.',
      ];
    openSheet({ tone: 'info', icon: 'book', title: 'طريقة تسجيل الحضور', tips: tips, actions: [{ label: 'فهمت', cls: 'primary', close: true }] });
  }

  function openProfile() {
    if (!login) return showLogin();
    profileSheet();
    var state = function () { return [login.name, login.phone, login.verified, !!login.lockedAt].join('|'); };
    var before = state();
    // the teacher may have allowed a new phone meanwhile
    verifyLogin(10000).then(function () { if (login && sheet.kind === 'profile' && state() !== before) profileSheet(); });
  }

  function profileSheet() {
    var locked = !!login.lockedAt;
    var waiting = !locked && login.verified && waitingScan();
    var actions = [{ label: 'طريقة الاستخدام', icon: 'help', onClick: openHelp }];
    if (!locked && !waiting) {
      actions.unshift({ label: 'تعديل بيانات الدخول', icon: 'pencil', onClick: function () { showLogin(login); } });
      actions.push({ label: 'تسجيل الخروج', icon: 'x', cls: 'ghost danger', onClick: confirmLogout });
    }
    actions.push({ label: 'إغلاق', cls: 'primary', close: true });
    openSheet({
      kind: 'profile',
      tone: 'info',
      icon: locked ? 'lock' : 'user',
      title: login.name || 'الطالب',
      text: login.verified ? '' : 'لم يتم التحقق من بياناتك بعد. سيتم ذلك تلقائياً عند الاتصال.',
      details: [
        ['الرقم الامتحاني', login.exam],
        ['رقم الهاتف', login.phone],
        ['رمز هذا الهاتف', dev.slice(1, 7).toUpperCase()],
        ['مرتبط بهذا الهاتف منذ', locked ? fmtDay.format(login.lockedAt) : ''],
      ],
      tips: [
        locked
          ? 'سجّلت حضورك من هذا الهاتف، فارتبط حسابك به: لا يمكن تسجيل الخروج منه أو الدخول بحساب آخر. إذا غيّرت هاتفك فاطلب من أستاذك السماح بهاتف جديد.'
          : waiting
            ? 'لديك تسجيل حضور لم يصل رده بعد، لذلك لا يمكن تسجيل الخروج الآن.'
            : 'بعد أول تسجيل حضور يرتبط حسابك بهذا الهاتف، ولا يمكن بعدها تسجيل الخروج منه أو الدخول بحساب آخر.',
        'لا تمسح بيانات هذا الموقع من المتصفح، ففيها رمز هاتفك وتسجيلاتك المحفوظة.',
      ],
      actions: actions,
    });
  }

  function confirmLogout() {
    openSheet({
      tone: 'info',
      icon: 'user',
      title: 'تسجيل الخروج',
      text: 'ستحتاج إلى إدخال الرقم الامتحاني ورقم الهاتف مرة أخرى. يبقى سجل حضورك في هذا الهاتف.',
      actions: [
        { label: 'تسجيل الخروج', cls: 'primary', onClick: logout },
        { label: 'رجوع', close: true },
      ],
    });
  }

  function logout() {
    // attendance may have been registered meanwhile, in another tab or in the background
    O.changeMeta('login', function (l) { return l && l.lockedAt ? undefined : null; }).catch(function () { return null; }).then(function (l) {
      useLogin(l);
      if (login) return openProfile();
      return showLogin();
    });
  }

  // ------------------------------------------------------------------ the account on this phone

  /** The sign-in saved on this phone, with a second copy: a phone short of space may drop the database, not this. */
  function useLogin(l) {
    login = l && l.exam ? l : null;
    try { localStorage.setItem('hadir.phone', JSON.stringify({ dev: dev, login: login })); } catch (e) { /* private mode */ }
  }

  function phoneCopy() {
    try { return JSON.parse(localStorage.getItem('hadir.phone')) || {}; } catch (e) { return {}; }
  }

  /** Another tab or the service worker may have changed it. */
  function readLogin() {
    return O.getMeta('login').then(function (l) {
      if (l === undefined) return;
      useLogin(l);
      if (!login && view === 'home') showLogin();
    }).catch(function () {});
  }

  /** Change the saved sign-in, unless another one was saved meanwhile. */
  function updateLogin(mine, change) {
    return O.changeMeta('login', function (l) {
      return l && l.exam === mine.exam && l.phone === mine.phone ? Object.assign({}, l, change(l)) : undefined;
    }).then(function (l) {
      if (l !== undefined) useLogin(l); // undefined: this phone could not save it
      if (view !== 'home') return;
      if (login) renderHome();
      else showLogin(); // signed out in another tab
    });
  }

  function isRecent(at, ms) { return Math.abs(Date.now() - (at || 0)) < ms; } // abs: the phone's clock may have been corrected

  /** login.lockedAt after the server's answer to a sign-in (r); `old`: the same student's saved sign-in. */
  function lockFrom(r, old) {
    if (r.bound === true) return (old && old.lockedAt) || Date.now();
    if (r.bound === false) {
      var seenAt = (old && old.seenAt) || 0;
      // a teacher allowed a new phone after the last attendance from this one (r.now: the server's clock)
      if (r.releasedAt && r.now - r.releasedAt < Date.now() - seenAt) return 0;
      // the teacher's page sends the link a few seconds after accepting the scan
      if (!isRecent(seenAt, 120000)) return 0;
    }
    return old ? old.lockedAt : undefined;
  }

  /** A scan of this student is on its way, so it may link the phone at any moment. */
  function waitingScan() {
    return items.some(function (i) {
      return (i.status === 'queued' || i.status === 'sending' || i.status === 'sent') && i.ex && O.examKey(i.ex) === O.examKey(login.exam);
    });
  }

  // ------------------------------------------------------------------ sign-in

  var LOGIN_ERRORS = {
    NO_EXAM: 'الرقم الامتحاني غير موجود في قوائم الأساتذة. تأكد من الرقم، وإذا كان صحيحاً فراجع أستاذ المادة ليضيفك إلى قائمة شعبتك.',
    BAD_PHONE: 'رقم الهاتف لا يطابق المسجّل مع هذا الرقم الامتحاني. اكتب رقم الهاتف الذي سجّلته في عمادة الكلية.',
    BAD_INPUT: 'اكتب الرقم الامتحاني.',
    RATE: 'محاولات كثيرة. انتظر بضع دقائق ثم حاول مرة أخرى.',
  };

  /** Why this sign-in was refused, or '' for a connection problem. */
  function loginError(code, owner) {
    if (code === 'DEVICE_LOCKED' || code === 'ACCOUNT_BOUND') return O.errorText({ code: code, data: { name: owner } });
    return LOGIN_ERRORS[code] || '';
  }

  function heldItems() { return items.filter(function (i) { return i.status === 'held'; }); }

  /** The sign-in screen; `prefill` keeps what the student typed before (to correct a mistake). */
  function showLogin(prefill) {
    var kept = !!(login && login.lockedAt);
    if (kept) prefill = login; // only the phone number can be corrected
    closeSheet();
    stopScanner();
    $('login-exam').value = (prefill && prefill.exam) || '';
    $('login-exam').readOnly = kept;
    $('login-phone').value = (prefill && prefill.phone) || '';
    $('login-error').textContent = prefill && prefill.problem ? loginError(prefill.problem, prefill.owner) : '';
    $('login-held').hidden = !heldItems().length;
    $('login-cancel').hidden = !login;
    setLoginBusy(false);
    show('login');
  }

  function setLoginBusy(on) {
    var b = $('login-btn');
    b.disabled = on;
    b.innerHTML = on ? '<span class="spinner"></span> جارٍ التحقق…' : 'دخول';
  }

  function submitLogin(e) {
    if (e) e.preventDefault();
    if ($('login-btn').disabled) return;
    var exam = O.cleanExam($('login-exam').value);
    var phone = O.cleanExam($('login-phone').value);
    var errEl = $('login-error');
    if (!exam) { errEl.textContent = 'اكتب رقمك الامتحاني.'; return $('login-exam').focus(); }
    if (!O.phoneKey(phone)) { errEl.textContent = 'اكتب رقم هاتفك كاملاً، مثل 07701234567.'; return $('login-phone').focus(); }
    errEl.textContent = '';
    setLoginBusy(true);
    O.studentLogin(CFG, exam, phone, dev).then(function (r) {
      setLoginBusy(false);
      return signedIn({ exam: r.exam || exam, phone: phone, name: r.name || '', verified: true, phoneListed: r.phoneListed !== false, at: Date.now(), checkedAt: Date.now() }, r);
    }, function (e2) {
      setLoginBusy(false);
      var text = loginError(e2.code, e2.data && e2.data.name);
      if (!text && login && login.lockedAt) text = 'لا يوجد اتصال الآن. حاول مرة أخرى عند عودة الاتصال.';
      if (text) {
        errEl.textContent = text;
        buzz('bad');
        return null;
      }
      // no connection (or a server not updated yet): keep the numbers; they are checked when the connection returns,
      // and every scan is checked by the teacher's device anyway
      return signedIn({ exam: exam, phone: phone, name: '', verified: false, at: Date.now() }, {});
    }).catch(function (e3) {
      console.error(e3);
      errEl.textContent = 'حدث خطأ غير متوقع، حاول مرة أخرى.';
    });
  }

  /** `r`: the server's answer, or {} without a connection. */
  function signedIn(who, r) {
    return O.changeMeta('login', function (old) {
      var same = old && old.exam && O.examKey(old.exam) === O.examKey(who.exam) ? old : null;
      if (old && old.lockedAt && !same) return undefined; // attendance was registered meanwhile, in another tab
      return Object.assign(who, { lockedAt: lockFrom(r, same), seenAt: same ? same.seenAt : undefined });
    }).catch(function () { return who; }).then(function (l) {
      useLogin(l);
      buzz('ok');
      show('home');
      if (l !== who) return openProfile();
      var held = heldItems();
      if (held.length) return sendHeld(held);
      if (!login.verified) toast(LOCAL ? 'تم حفظ بياناتك. سيتم التحقق منها عند الاتصال بشبكة القاعة' : 'تم حفظ بياناتك. سيتم التحقق منها عند الاتصال بالإنترنت', 'info');
      else toast('أهلاً ' + (login.name || '') + '، يمكنك الآن تسجيل حضورك', 'ok');
      return null;
    });
  }

  /** Scans made before signing in (a code opened from the camera app): send them now as saved scans. */
  function sendHeld(held) {
    held.forEach(function (it) {
      it.ex = O.cleanExam(login.exam);
      it.ph = O.phoneKey(login.phone);
      it.status = 'queued';
    });
    var last = held[0];
    return Promise.all(held.map(saveItem)).then(function () {
      busy = true;
      openSheet({ busy: true, title: 'جارٍ تسجيل حضورك…', text: 'يتم إرسال المسح المحفوظ' });
      return O.flush();
    }).then(readLogin).then(O.allItems).then(function (list) {
      items = list;
      var it = items.find(function (i) { return i.id === last.id; }) || last;
      if (it.status === 'queued') {
        renderHome();
        scheduleFlush();
        return showQueued(it, true);
      }
      if (it.status !== 'sent') { renderHome(); return showResult(it, it.status === 'failed' ? { ok: false, code: it.code, message: it.message } : { ok: true, result: it.result, message: it.message, student: { name: it.studentName } }); }
      openSheet({ busy: true, title: 'جارٍ تسجيل حضورك…', text: 'بانتظار تأكيد جهاز الأستاذ' });
      return waitAnswer(it, 20000).then(function (w) {
        if (w.timeout) { renderHome(); scheduleFlush(); return showWaiting(it); }
        return finish(it, w.res, { online: false });
      });
    }).catch(function (e) {
      console.error(e);
      closeSheet();
    }).then(function () {
      busy = false;
      renderHome();
    });
  }

  /**
   * Ask the server about the sign-in: numbers saved without a connection are checked at every chance, and an accepted
   * sign-in every 10 minutes (or `every`, in ms): is the account still linked to this phone? A problem is shown on the
   * home screen.
   */
  function verifyLogin(every) {
    if (verifying) return verifying;
    if (!login || !CFG) return Promise.resolve();
    var pause = login.problem ? 40000 : login.verified ? 600000 : 0; // the server allows a few tries on one exam number
    if (isRecent(login.checkedAt, Math.min(pause, every || pause))) return Promise.resolve();
    var mine = login;
    verifying = O.studentLogin(CFG, mine.exam, mine.phone, dev).then(function (r) {
      return updateLogin(mine, function (l) {
        return { exam: r.exam || l.exam, name: r.name || l.name || '', verified: true, phoneListed: r.phoneListed !== false, checkedAt: Date.now(), problem: null, lockedAt: lockFrom(r, l) };
      });
    }, function (e) {
      if (['NO_EXAM', 'BAD_PHONE', 'DEVICE_LOCKED', 'ACCOUNT_BOUND'].indexOf(e.code) < 0) return null;
      return updateLogin(mine, function (l) {
        // with another phone number in the lists the account is still the one linked to this phone; otherwise it is not
        return { problem: e.code, owner: e.data.name, checkedAt: Date.now(), lockedAt: e.code === 'BAD_PHONE' ? l.lockedAt : 0 };
      });
    }).catch(function () {}).then(function () { verifying = null; });
    return verifying;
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
    // on an iPhone the icon opens a separate copy of the page: too late once the account is linked to this one
    var showIt = !LOCAL && !isStandalone() && !dismissed && (installPrompt || (isIOS() && !(login && login.lockedAt)));
    $('install-card').hidden = !showIt;
    if (!showIt) return;
    $('install-text').textContent = installPrompt
      ? 'تفتحها بلمسة واحدة وتعمل حتى بدون إنترنت.'
      : 'اضغط زر المشاركة في المتصفح ثم «إضافة إلى الشاشة الرئيسية»، ثم افتح «حاضر» من الأيقونة وسجّل حضورك منها دائماً. افعل ذلك قبل أول تسجيل حضور، لأن حسابك يرتبط بالمكان الذي سجّلت منه.';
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
    held: { cls: 'queued', label: 'بانتظار تسجيل الدخول', icon: 'user' },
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
      || (it.status === 'queued' || it.status === 'held' ? 'لم يُرسل بعد' : it.status === 'sent' ? 'وصل وينتظر رد جهاز الأستاذ' : '');
    return '<li><button class="h-item" data-id="' + esc(it.id) + '">'
      + '<span class="h-ic ' + st.cls + '">' + icon(st.icon) + '</span>'
      + '<span class="h-main"><b>' + esc(title) + '</b><small>' + esc(sub) + '</small><small class="muted">' + esc(when(it.scannedAt)) + '</small></span>'
      + '<span class="badge ' + st.cls + '">' + esc(st.label) + '</span>'
      + '</button></li>';
  }

  function renderHome() {
    $('btn-profile').hidden = !login;
    if (login) {
      $('me-name').textContent = login.name || 'الرقم الامتحاني ' + login.exam;
      $('me-sub').textContent = login.name ? 'الرقم الامتحاني ' + login.exam : 'لم يتم التحقق من بياناتك بعد';
      if (login.name) $('me-initials').textContent = initials(login.name);
      else $('me-initials').innerHTML = icon('user');
      $('me-state').innerHTML = icon(login.lockedAt ? 'lock' : 'info');
    }
    $('check-card').hidden = !(login && login.problem);
    if (login && login.problem) {
      $('check-title').textContent = login.problem === 'ACCOUNT_BOUND' ? 'حسابك مرتبط بهاتف آخر' : login.problem === 'DEVICE_LOCKED' ? 'هذا الهاتف مرتبط بطالب آخر' : 'تحقّق من بيانات دخولك';
      $('check-text').textContent = login.problem === 'BAD_PHONE'
        ? 'رقم الهاتف ' + login.phone + ' لا يطابق المسجّل مع رقمك الامتحاني ' + login.exam + ' لدى الأساتذة.'
        : login.problem === 'NO_EXAM'
          ? 'الرقم الامتحاني ' + login.exam + ' غير موجود في قوائم الأساتذة. تأكد من الرقم، أو راجع أستاذ المادة ليضيفك.'
          : loginError(login.problem, login.owner);
      $('btn-check').textContent = login.lockedAt ? 'تعديل رقم الهاتف' : 'تعديل بيانات الدخول';
    }
    $('scan-tip').textContent = LOCAL
      ? 'افتح تطبيق الكاميرا في هاتفك ووجّهه نحو الرمز الظاهر على شاشة الأستاذ وأنت متصل بشبكة القاعة'
      : 'وجّه الكاميرا نحو الرمز الظاهر على شاشة الأستاذ. يعمل حتى بدون إنترنت';
    var queued = items.filter(function (i) { return i.status === 'queued'; });

    $('queue-card').hidden = !queued.length;
    $('queue-title').textContent = count(queued.length, ['تسجيل واحد محفوظ بدون اتصال', 'تسجيلان محفوظان بدون اتصال', 'تسجيلات محفوظة بدون اتصال', 'تسجيلاً محفوظاً بدون اتصال']);
    $('queue-text').textContent = LOCAL
      ? 'سيُرسل تلقائياً عند الاتصال بشبكة القاعة. أبقِ الصفحة مفتوحة قبل نهاية المحاضرة.'
      : 'سيُرسل تلقائياً عند عودة الإنترنت، حتى لو أغلقت الصفحة في أغلب الهواتف. يفضّل أن يكون ذلك قبل نهاية المحاضرة.';
    var syncBtn = $('btn-sync');
    syncBtn.disabled = !!flushing;
    syncBtn.innerHTML = flushing ? '<span class="spinner"></span> جارٍ الإرسال…' : icon('send') + ' إرسال الآن';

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
    if (it.status === 'held') return showLogin();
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

  /** @returns {Promise<{ok:true}|{offline:true}|{error:object}>} */
  function sendScan(it, queued) {
    return O.submitScan(CFG, it, { dev: dev }, queued).then(function () {
      return saveItem(it).then(function () { return { ok: true }; });
    }, function (e) {
      if (O.RETRY[e.code]) return { offline: true, code: e.code };
      return { error: { ok: false, code: e.code, message: O.errorText(e) } };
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

  /** `linked`: this attendance linked the account to the phone. */
  function showResult(it, res, linked) {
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
      openSheet({
        tone: t[0],
        icon: t[1],
        title: t[2],
        text: t[3],
        details: details(it, res),
        tips: linked ? ['ارتبط حسابك بهذا الهاتف من الآن: سجّل حضورك منه دائماً، ولا يمكن تسجيل الخروج منه.'] : [],
        actions: [{ label: 'تم', cls: 'primary', close: true }],
      });
      return;
    }
    buzz('bad');
    var code = res && res.code;
    var rescan = ['EXPIRED', 'INVALID', 'PAUSED', 'UNKNOWN_SESSION', 'NOT_FOUND', 'BAD_REQUEST', 'INTERNAL'].indexOf(code) >= 0;
    // an account linked to this phone can only correct its phone number
    var kept = !!(login && login.lockedAt);
    var relogin = code === 'WRONG_PHONE' || (!kept && (code === 'NOT_LISTED' || code === 'LOGIN_REQUIRED'));
    var actions = rescan
      ? [{ label: 'إعادة المسح', cls: 'primary', icon: 'scan', onClick: function () { closeSheet(); openScanner(); } }, { label: 'إغلاق', close: true }]
      : relogin
        ? [{ label: kept ? 'تعديل رقم الهاتف' : 'تعديل بيانات الدخول', cls: 'primary', icon: 'pencil', onClick: function () { showLogin(login); } }, { label: 'إغلاق', close: true }]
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
    var o = O.applyResult(it, res);
    // scanning again in the same lecture: the history keeps how the first scan was recorded
    if (o === 'done' && res.result === 'already' && opts.before && opts.before.status === 'done' && opts.before.result) it.result = opts.before.result;
    var p = Promise.resolve();
    // the teacher's list has this student: the name shown at the top (numbers saved without a connection)
    if ((o === 'done' || o === 'pending') && login && !login.name && res.student && res.student.name) {
      p = updateLogin(login, function () { return { name: res.student.name, problem: null }; }).catch(function () {});
    }
    var linked = false;
    if (o === 'done' || o === 'pending') {
      p = p.then(function () { return O.keepLogin(it, res); }).then(function (l) {
        linked = !!(l && l.lockedAt && login && !login.lockedAt);
        if (l) useLogin(l);
      }).catch(function () {});
    }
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
      showResult(it, res, linked);
      if (o === 'done' || o === 'pending') setTimeout(flushNow, 800); // connected: send anything left
      else if (res.code === 'DEVICE_LOCKED' || res.code === 'ACCOUNT_BOUND') verifyLogin(1);
      return null;
    });
  }

  /** A code opened before signing in: keep it (with the time it was scanned) and send it after the sign-in. */
  function holdScan(qr) {
    var it = items.find(function (i) { return i.acct === qr.acct && i.sid === qr.sid && i.status === 'held'; });
    if (!it) {
      it = { id: O.randomId(12), attempts: 0, acct: qr.acct, sid: qr.sid };
      items.unshift(it);
    }
    Object.assign(it, { step: qr.step, tok: qr.tok, scannedAt: Date.now(), status: 'held' });
    return saveItem(it).then(function () {
      if (view !== 'login') return showLogin();
      $('login-held').hidden = false; // keep what the student is typing
      return null;
    });
  }

  function checkIn(qr) {
    if (busy) return Promise.resolve();
    if (!login) return holdScan(qr);
    busy = true;
    buzz('tap');
    show('home');
    openSheet({ busy: true, title: 'جارٍ تسجيل حضورك…', text: 'يتم إرسال المسح' });
    var fresh = { acct: qr.acct, sid: qr.sid, step: qr.step, tok: qr.tok, scannedAt: Date.now(), ex: O.cleanExam(login.exam), ph: O.phoneKey(login.phone) };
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
      return (r.changed.length ? readLogin() : Promise.resolve()).then(O.allItems).then(function (list) {
        // keep the objects the screen may be holding for items that did not change
        var mine = {};
        items.forEach(function (i) { mine[i.id] = i; });
        items = list.map(function (i) { return r.changed.indexOf(i.id) >= 0 || !mine[i.id] ? i : mine[i.id]; });
        (r.results || []).forEach(function (x) {
          var it = items.find(function (i) { return i.id === x.id; });
          if (!it) return;
          if (x.outcome === 'done') toast('تم تسجيل حضورك' + (it.subject ? ': ' + it.subject : ''), 'ok');
          if (x.outcome === 'pending') toast('وصل تسجيلك المحفوظ إلى الأستاذ وهو بانتظار موافقته', 'info');
          if (x.outcome === 'failed') toast(it.message || 'لم يُقبل التسجيل', 'bad');
        });
        if (r.changed.length || r.results.length) verifyLogin();
        return r;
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
    readLogin().then(O.allItems).then(function (list) {
      if (busy || flushing) return;
      items = list;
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
    $('btn-check').addEventListener('click', function () { showLogin(login); });
    $('login-form').addEventListener('submit', submitLogin);
    $('login-cancel').addEventListener('click', function () { show('home'); });
    $('login-help').addEventListener('click', openHelp);
    $('history').addEventListener('click', function (e) {
      var b = e.target.closest('.h-item');
      if (b) openItem(b.dataset.id);
    });
    $('scan-close').addEventListener('click', closeScanner);
    $('scan-error-close').addEventListener('click', closeScanner);
    $('zoom-range').addEventListener('input', function (e) { if (scanner) scanner.setZoom(Number(e.target.value)); });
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
    window.addEventListener('online', function () { flushNow(); verifyLogin(); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') { flushNow(); verifyLogin(); }
      else if (view === 'scan') closeScanner(); // give the camera back while in the background
    });
    window.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (sheet.open && !sheet.busy) return closeSheet();
      if (view === 'scan') return closeScanner();
      if (view === 'login' && login) show('home');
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
    Promise.all([O.getMeta('dev'), O.getMeta('login'), O.allItems(), O.getMeta('profile')]).then(function (v) {
      dev = v[0] || '';
      items = v[2] || [];
      var saved = v[1];
      var waits = [O.setMeta('cfg', CFG)];
      if (!dev) {
        var copy = phoneCopy(); // the browser dropped the database: this is still the same phone
        dev = copy.dev || O.randomId(24);
        waits.push(O.setMeta('dev', dev));
        if (copy.dev && copy.login) {
          saved = copy.login;
          waits.push(O.setMeta('login', saved));
        }
      }
      if (saved && saved.exam && saved.lockedAt === undefined) {
        // attendance registered before the account was kept on the phone (the history has the newest first)
        var first = items.filter(function (i) { return i.status === 'done' && i.ex && O.examKey(i.ex) === O.examKey(saved.exam); }).pop();
        if (first) {
          saved = Object.assign({}, saved, { lockedAt: first.scannedAt || Date.now() });
          waits.push(O.setMeta('login', saved));
        }
      }
      useLogin(saved);
      if (v[3]) waits.push(O.setMeta('profile', null), O.setMeta('hints', null)); // the name chosen before the sign-in existed
      items.forEach(function (i) {
        if (i.status !== 'select') return;
        i.status = 'failed';
        i.message = 'تغيّرت طريقة التسجيل: سجّل دخولك بالرقم الامتحاني ورقم الهاتف ثم امسح رمز الحضور مرة أخرى.';
        waits.push(saveItem(i));
      });
      return Promise.all(waits);
    }).then(function () {
      document.body.classList.remove('booting');
      if (login) show('home');
      else showLogin();
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
      registerWorker();
      // scans interrupted by closing the page are sent again
      items.forEach(function (i) {
        if (i.status !== 'sending') return;
        i.status = 'queued';
        saveItem(i);
      });
      if (qr) checkIn(qr).then(function () { if (login) { flushNow(); scheduleFlush(); } });
      else if (login && items.some(function (i) { return i.status === 'queued' || i.status === 'sent'; })) {
        flushNow();
        scheduleFlush();
      }
      verifyLogin();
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
    get login() { return login; },
    flushNow: flushNow,
    checkIn: function (text) { var qr = O.parseCode(text); return qr ? checkIn(qr) : null; },
  };
})();
