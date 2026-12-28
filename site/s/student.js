/*
 * حاضر — صفحة الطالب.
 * يدخل الطالب بالرقم الامتحاني والرمز الشخصي الذي يعطيه الأستاذ، ثم يمسح الرمز المتغير على شاشة الأستاذ (من داخل
 * الصفحة أو بكاميرا الهاتف)، فيُرسل المسح إلى الخادم ويقرر جهاز الأستاذ قبوله.
 * إذا لم يتوفر اتصال يُحفظ المسح في الهاتف ويُرسل تلقائياً لاحقاً.
 * الحساب مفتوح على هاتف واحد. بعد تسجيل الخروج لا يدخل أحد من هذا الهاتف، ولا يُفتح الحساب من أي هاتف، لمدة 15 دقيقة.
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
  var A = self.HadirAbsence; // the rules of absence, the same file as on the teacher's page
  var DEMO = /[?&]demo(?=[&=]|$)/.test(location.search); // an invented student: nothing is sent or saved (demo.js)
  var CAN_SCAN = !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  var LOCALE = 'ar-IQ-u-nu-latn';
  var fmtTime = new Intl.DateTimeFormat(LOCALE, { hour: 'numeric', minute: '2-digit' });
  var fmtDay = new Intl.DateTimeFormat(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' });

  var items = [];
  var phone = ''; // the secret id of this phone: the server opens the account for it
  var account = null; // who is signed in on this phone (the states are in outbox.js)
  var asking = null; // {id, name, subject}: the teacher whose personal code the sign-in screen asks for
  var checking = null;
  var checkedAt = 0;
  var waitTimer = null;
  var view = 'boot';
  var scanner = null;
  var busy = false;
  var flushing = null;
  var flushTimer = null;
  var sheet = { open: false, busy: false, actions: [], kind: '' };
  var installPrompt = null;
  var showAll = false; // the whole history, not only the last scans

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

  var focusBack = null; // what had the focus before the sheet

  /** o: {kind, tone, icon, title, text, extra (html), details, steps, tips, log: {title, html}, actions: [{label, cls, icon, close, onClick}], busy} */
  function openSheet(o) {
    hideToast();
    if (!sheet.open) focusBack = document.activeElement;
    sheet = { open: true, busy: !!o.busy, actions: o.actions || [], kind: o.kind || '' };
    var h = '';
    if (o.busy) h += '<div class="sheet-spin"><span class="spinner big"></span></div>';
    else if (o.icon) h += '<div class="sheet-icon ' + esc(o.tone || 'info') + '">' + icon(o.icon) + '</div>';
    h += '<h2 id="sheet-title">' + esc(o.title) + '</h2>';
    if (o.text) h += '<p class="sheet-text">' + esc(o.text) + '</p>';
    if (o.extra) h += o.extra;
    if (o.details && o.details.length) {
      h += '<dl class="details">';
      o.details.forEach(function (d) { if (d[1]) h += '<div><dt>' + esc(d[0]) + '</dt><dd>' + esc(d[1]) + '</dd></div>'; });
      h += '</dl>';
    }
    if (o.steps) h += '<ol class="steps">' + o.steps.map(function (t) { return '<li><span>' + esc(t) + '</span></li>'; }).join('') + '</ol>';
    if (o.tips && o.tips.length) {
      h += '<ul class="tips">' + o.tips.map(function (t) { return '<li>' + icon('info') + '<span>' + esc(t) + '</span></li>'; }).join('') + '</ul>';
    }
    if (o.log) h += '<h3 id="sheet-log">' + esc(o.log.title) + '</h3><ul class="log" aria-labelledby="sheet-log">' + o.log.html + '</ul>';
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
    behind(true);
    $('sheet-box').scrollTop = 0;
    $('sheet-box').focus({ preventScroll: true });
    requestAnimationFrame(function () { el.classList.add('open'); });
  }

  /** The page under an open sheet cannot be reached, by a keyboard or a screen reader either. */
  function behind(on) {
    var views = document.querySelectorAll('.view');
    for (var i = 0; i < views.length; i++) views[i].inert = on;
  }

  function closeSheet() {
    sheet = { open: false, busy: false, actions: [], kind: '' };
    var el = $('sheet');
    el.classList.remove('open');
    el.hidden = true;
    behind(false);
    var el2 = focusBack;
    focusBack = null;
    if (el2 && el2 !== document.body && document.contains(el2) && !el2.closest('[hidden]')) el2.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------------ help & profile

  function openHelp() {
    var login = 'ادخل مرة واحدة بالرقم الامتحاني والرمز الشخصي الذي يعطيك إياه الأستاذ. قد يكون لك رمز لدى كل أستاذ، ويُطلب عند أول مسح لديه. لا تعطِ رمزك لأحد.';
    var live = 'الرمز على الشاشة يتغير كل ثانيتين، لذلك صورة الرمز لا تنفع. امسح الرمز الظاهر أمامك مباشرة.';
    var one = 'حسابك يعمل على هاتف واحد. إذا سجّلت الخروج فلا يمكنك الدخول من أي هاتف، ولا يمكن لأحد الدخول من هذا الهاتف، لمدة 15 دقيقة.';
    var steps = LOCAL
      ? [
        'اتصل بشبكة الواي فاي الخاصة بالقاعة، أو بنقطة الاتصال التي يحددها الأستاذ. لا تحتاج إلى إنترنت.',
        login,
        'افتح تطبيق الكاميرا في هاتفك ووجّهه نحو رمز الحضور على الشاشة، ثم اضغط الرابط الذي يظهر.',
        live,
        one,
      ]
      : [
        login,
        'أضف هذه الصفحة إلى الشاشة الرئيسية لهاتفك لتفتحها بسرعة وتعمل حتى بدون إنترنت.',
        'عندما يعرض الأستاذ رمز الحضور اضغط «امسح رمز الحضور» ووجّه الكاميرا نحو الشاشة، أو امسح الرمز بتطبيق الكاميرا في هاتفك.',
        live,
        one,
        'إذا لم يتوفر إنترنت يُحفظ المسح في هاتفك ويُرسل تلقائياً عند عودة الاتصال. يفضّل أن يكون ذلك قبل نهاية المحاضرة.',
        'بطاقة «غيابي» تعرض غيابك في كل مادة من سجل الأستاذ، وما بقي لك قبل الحد المسموح به.',
      ];
    openSheet({ tone: 'info', icon: 'book', title: 'طريقة تسجيل الحضور', steps: steps, actions: [{ label: 'فهمت', cls: 'primary', close: true }] });
  }

  function openProfile() {
    if (!isIn()) return showLogin();
    profileSheet();
    return refresh(10000); // the account may have been opened on another phone meanwhile
  }

  function profileSheet() {
    var open = isOpen();
    openSheet({
      kind: 'profile',
      tone: 'info',
      icon: 'user',
      title: account.name || 'الطالب',
      text: open ? '' : 'لم يتم التحقق من بياناتك بعد. سيتم ذلك تلقائياً عند الاتصال.',
      details: [
        ['الرقم الامتحاني', account.exam],
        ['مفتوح على هذا الهاتف منذ', open && account.since ? when(account.since) : ''],
      ],
      tips: open ? [
        'حسابك مفتوح على هذا الهاتف وحده. إذا سجّلت الخروج فلا يمكن الدخول إليه من أي هاتف لمدة 15 دقيقة.',
        'لا تمسح بيانات هذا الموقع من المتصفح، ففيها دخولك وتسجيلاتك المحفوظة.',
      ] : [],
      actions: [
        { label: 'طريقة الاستخدام', icon: 'help', onClick: openHelp },
        open
          ? { label: 'تسجيل الخروج', icon: 'logout', cls: 'ghost danger', onClick: confirmSignOut }
          : { label: 'تعديل بيانات الدخول', icon: 'pencil', onClick: function () { showLogin(); } },
        { label: 'إغلاق', cls: 'primary', close: true },
      ],
    });
  }

  function confirmSignOut() {
    if (unsent().length) {
      return openSheet({
        tone: 'queued',
        icon: 'wifiOff',
        title: 'لديك تسجيل لم يُرسل بعد',
        text: 'أرسله قبل تسجيل الخروج، وإلا فلن يصل حضورك إلى الأستاذ.',
        actions: [{ label: 'إرسال الآن', cls: 'primary', icon: 'send', onClick: retryNow }, { label: 'رجوع', close: true }],
      });
    }
    return openSheet({
      tone: 'bad',
      icon: 'logout',
      title: 'تسجيل الخروج؟',
      text: 'بعد الخروج لا يمكنك الدخول من أي هاتف، ولا يمكن لأحد الدخول من هذا الهاتف، لمدة 15 دقيقة.',
      tips: ['إذا كانت لديك محاضرة الآن فسجّل حضورك فيها أولاً.', 'ستحتاج إلى رمزك الشخصي للدخول مرة أخرى.'],
      actions: [
        { label: 'رجوع', cls: 'primary', close: true },
        { label: 'تسجيل الخروج الآن', icon: 'logout', cls: 'ghost danger', onClick: signOut },
      ],
    });
  }

  function signOut() {
    openSheet({ busy: true, title: 'جارٍ تسجيل الخروج…' });
    return O.signOut(CFG, phone).then(function (a) {
      useAccount(a);
      dropReport();
      showLogin();
    }, function () {
      closeSheet();
      toast(LOCAL ? 'لم يتم تسجيل الخروج. تأكد من الاتصال بشبكة القاعة ثم حاول مرة أخرى' : 'لم يتم تسجيل الخروج. يحتاج إلى اتصال بالإنترنت', 'bad');
    });
  }

  // ------------------------------------------------------------------ the account on this phone

  function isOpen() { return !!account && account.state === 'open'; }
  /** Signed in, also when the server has not checked it yet (typed without a connection). */
  function isIn() { return !!account && (account.state === 'open' || account.state === 'saved'); }
  function myKey() { return isIn() ? O.examKey(account.exam) : ''; }
  /** Another student may have used this phone before. */
  function isMine(it) { return !it.ex || it.ex === myKey(); }
  function unsent() { return items.filter(function (i) { return i.status === 'queued' && isMine(i); }); }
  function isRecent(at, ms) { return Math.abs(Date.now() - at) < ms; } // abs: the phone's clock may have been corrected

  /** Keep the account in memory, with a second copy: a phone short of space may drop the database, not this. */
  function useAccount(a) {
    account = a || null;
    if (DEMO) return;
    try { localStorage.setItem('hadir.student', JSON.stringify({ phone: phone, account: account })); } catch (e) { /* private mode */ }
  }

  function savedCopy() {
    try { return JSON.parse(localStorage.getItem('hadir.student')) || {}; } catch (e) { return {}; }
  }

  function saveAccount(a) {
    return O.setMeta('account', a).catch(function () { /* storage full or blocked */ }).then(function () { useAccount(a); });
  }

  /** The account may have changed: the server's answer, another tab, the service worker. */
  function takeAccount(a) {
    if (a === undefined || JSON.stringify(a) === JSON.stringify(account)) return;
    var was = account;
    useAccount(a);
    if (!isIn()) dropReport();
    if (busy) return; // settle() shows it
    if (!isIn()) {
      if (view !== 'scan') showLogin();
    } else if (view === 'login' && !asking) {
      welcome();
    } else if (view === 'home') {
      renderHome();
      if (sheet.kind === 'profile') profileSheet();
      if (isOpen() && !(was && was.state === 'open') && unsent().length) flushNow();
    }
  }

  function readAccount() { return O.getMeta('account').then(takeAccount).catch(function () {}); }

  /** The home screen needs a student: without one show the sign-in screen, once nothing else is on the screen. */
  function settle() {
    if (phone && view === 'home' && !busy && !sheet.open && !isIn()) showLogin();
  }

  /** Ask the server about the account, at most once in `every` ms. Resolves false when there was no answer. */
  function refresh(every) {
    if (checking) return checking;
    if (!CFG || !phone || isRecent(checkedAt, every)) return Promise.resolve(true);
    checkedAt = Date.now();
    checking = O.refreshAccount(CFG, phone).then(function (a) {
      checking = null;
      takeAccount(a);
      return true;
    }, function () {
      checking = null;
      checkedAt = 0;
      return false;
    });
    return checking;
  }

  /** The student, or the connection, is back. */
  function wake() {
    return readAccount()
      .then(function () { return account && account.code ? refresh(5000) : null; }) // sign in before sending
      .then(flushNow)
      .then(function () { return refresh(60000); });
  }

  // ------------------------------------------------------------------ sign-in

  var LOGIN_ERRORS = {
    NO_EXAM: 'الرقم الامتحاني غير موجود في قوائم الأساتذة. تأكد من الرقم، وإذا كان صحيحاً فراجع أستاذ المادة ليضيفك إلى قائمة شعبتك.',
    BAD_CODE: 'الرمز الشخصي غير صحيح. تأكد من الرمز الذي أعطاك إياه الأستاذ، أو اطلبه منه مرة أخرى.',
    NO_CODE: 'لم يُصدر الأستاذ الرموز الشخصية بعد. اطلب منه أن يفتح صفحته ثم يعطيك رمزك.',
    BAD_INPUT: 'اكتب الرقم الامتحاني والرمز الشخصي.',
    RATE: 'محاولات كثيرة. انتظر ربع ساعة ثم حاول مرة أخرى.',
    UNKNOWN: O.SUBMIT_ERRORS.UNKNOWN,
    PHONE_OTHER: 'هذا الهاتف مفتوح بحساب {name}. يجب تسجيل الخروج منه أولاً.',
    CLOSED: 'انتهى دخولك على هذا الهاتف: فُتح حسابك على هاتف آخر، أو أعطاك الأستاذ رمزاً جديداً. ادخل برمزك الشخصي مرة أخرى.',
    NO_SCHEMA: 'الموقع بانتظار تحديث من الأستاذ (قاعدة البيانات). أبلغه بذلك ثم حاول مرة أخرى.',
  };

  function loginError(code, data) {
    return (LOGIN_ERRORS[code] || '').replace('{name}', (data && data.name) || 'طالب آخر');
  }

  /** The sign-in screen. `teacher`: only the personal code of this teacher is missing, the student stays signed in. */
  function showLogin(teacher) {
    asking = teacher && isOpen() ? teacher : null;
    closeSheet();
    stopScanner();
    var a = account || {};
    $('login-title').textContent = asking ? 'رمزك الشخصي لدى ' + (asking.name || 'الأستاذ') : 'تسجيل الدخول';
    // attendance with this teacher is in the history: this phone had the code before
    var again = asking && items.some(function (i) { return i.acct === asking.id && isMine(i) && (i.status === 'done' || i.status === 'pending'); });
    $('login-lead').textContent = again
      ? 'انتهى دخولك لدى هذا الأستاذ على هذا الهاتف: فُتح حسابك لديه على هاتف آخر، أو أعطاك رمزاً جديداً. أدخل رمزك الشخصي لديه مرة أخرى.'
      : asking
      ? 'لكل أستاذ رمز خاص بك. أدخل الرمز الذي أعطاك إياه ' + (asking.subject ? 'أستاذ مادة ' + asking.subject : 'هذا الأستاذ') + '، ويُطلب مرة واحدة فقط.'
      : a.why === 'NEW_WAY'
        ? 'تغيّرت طريقة الدخول: أصبح لكل طالب رمز شخصي يعطيه الأستاذ بدلاً من رقم الهاتف. أدخل رقمك الامتحاني ورمزك الشخصي.'
        : 'أدخل رقمك الامتحاني ورمزك الشخصي الذي أعطاك إياه الأستاذ.';
    $('login-exam').value = a.exam || '';
    $('login-exam').readOnly = !!asking;
    $('login-code').value = !asking && a.state === 'saved' ? a.code : '';
    $('login-error').textContent = a.state === 'out' ? loginError(a.why, a) : '';
    $('login-cancel').hidden = !isIn();
    setLoginBusy(false);
    renderWait();
    renderLoginNotes();
    show('login');
  }

  function renderLoginNotes() {
    var held = items.filter(function (i) { return asking ? i.status === 'held' && i.acct === asking.id : i.status === 'queued'; });
    var waiting = !!account && account.state === 'wait';
    $('login-held').hidden = !held.length;
    $('login-held-text').textContent = asking
      ? 'سيُرسل حضورك بوقت المسح بعد إدخال الرمز مباشرة.'
      : waiting
        ? 'سيُرسل بعد انتهاء الوقت والدخول، ويحتاج إلى موافقة الأستاذ. أخبره أنك حاضر.'
        : 'سجّل دخولك الآن وسيُرسل حضورك مباشرة بوقت المسح.';
    // on an iPhone the icon on the home screen and Safari are two separate phones: choose one before signing in
    $('ios-card').hidden = LOCAL || !isIOS() || isStandalone() || !!asking || waiting || flag('hadir.noIos');
    $('ios-title').textContent = held.length ? 'هل دخلت من أيقونة «حاضر» من قبل؟' : 'على iPhone: ابدأ بإضافة الأيقونة';
    $('ios-text').textContent = held.length
      ? 'افتح الأيقونة من الشاشة الرئيسية وامسح الرمز من داخلها، فدخولك محفوظ هناك وليس في المتصفح.'
      : 'اضغط زر المشاركة ثم «إضافة إلى الشاشة الرئيسية»، وافتح «حاضر» من الأيقونة وسجّل دخولك منها وامسح الرمز من داخلها دائماً. الأيقونة والمتصفح يعملان كهاتفين مختلفين.';
  }

  /** While nobody can sign in the time left takes the place of the form. */
  function renderWait() {
    var a = !asking && account && account.state === 'wait' ? account : null;
    clearInterval(waitTimer);
    $('login-form').hidden = !!a;
    $('login-wait').hidden = !a;
    if (!a) return;
    var T = {
      PHONE_WAIT: ['تم تسجيل الخروج من هذا الهاتف', 'لا يمكن لأحد الدخول من هذا الهاتف، ولا الدخول بالحساب نفسه من أي هاتف آخر، حتى ينتهي الوقت.'],
      ACCOUNT_WAIT: ['سُجّل الخروج من حسابك قبل قليل', 'أبقِ هذه الصفحة مفتوحة وسيتم الدخول تلقائياً عند انتهاء الوقت.'],
      ACCOUNT_OPEN: ['حسابك مفتوح على هاتف آخر', 'أبقِ هذه الصفحة مفتوحة وسينتقل حسابك إلى هذا الهاتف عند انتهاء الوقت. إذا لم تفتحه أنت هناك فاطلب من الأستاذ رمزاً جديداً.'],
    }[a.why] || ['انتظر قليلاً', ''];
    $('wait-title').textContent = T[0];
    $('wait-text').textContent = T[1];
    $('wait-cancel').hidden = !a.code;
    var asked = 0;
    var tick = function () {
      if (account !== a) return clearInterval(waitTimer);
      var left = Math.ceil(O.waitLeft(a) / 1000);
      $('wait-clock').textContent = String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0');
      $('wait-until').textContent = left ? 'يمكن الدخول الساعة ' + fmtTime.format(new Date(a.until)) : 'انتهى الوقت، جارٍ التحقق…';
      if (left || isRecent(asked, 8000)) return null;
      asked = Date.now();
      return refresh(0).then(function (answered) {
        if (!answered && account === a) $('wait-until').textContent = LOCAL ? 'انتهى الوقت. تأكد من الاتصال بشبكة القاعة' : 'انتهى الوقت. بانتظار الاتصال بالإنترنت';
      });
    };
    waitTimer = setInterval(tick, 1000);
    tick();
  }

  function setLoginBusy(on) {
    var b = $('login-btn');
    b.disabled = on;
    b.innerHTML = on ? '<span class="spinner"></span> جارٍ التحقق…' : asking ? 'متابعة' : 'دخول';
  }

  function submitLogin(e) {
    if (e) e.preventDefault();
    if ($('login-btn').disabled) return;
    var who = { exam: O.clean($('login-exam').value), code: O.clean($('login-code').value) };
    var errEl = $('login-error');
    if (!who.exam) { errEl.textContent = 'اكتب رقمك الامتحاني.'; return $('login-exam').focus(); }
    if (!who.code) { errEl.textContent = 'اكتب رمزك الشخصي الذي أعطاك إياه الأستاذ.'; return $('login-code').focus(); }
    errEl.textContent = '';
    setLoginBusy(true);
    var teacher = asking;
    if (teacher) who.teacher = teacher.id;
    O.signIn(CFG, phone, who).then(function (a) {
      var held = teacher ? items.filter(function (i) { return i.status === 'held' && i.acct === teacher.id && isMine(i); }) : [];
      held.forEach(function (i) { i.status = 'queued'; });
      asking = null;
      return Promise.all(held.map(saveItem)).then(function () { return saveAccount(a); }).then(welcome);
    }, function (e2) {
      setLoginBusy(false);
      var fail = function (text) {
        errEl.textContent = text;
        buzz('bad');
      };
      var offline = e2.code === 'OFFLINE' || e2.code === 'SERVER';
      if (teacher) {
        if (offline) return fail('لا يوجد اتصال الآن. حاول مرة أخرى عند عودة الاتصال.');
        if (e2.data.wait > 0) return fail('حسابك لدى هذا الأستاذ مفتوح على هاتف آخر. أدخل الرمز مرة أخرى بعد الساعة ' + fmtTime.format(new Date(Date.now() + e2.data.wait * 1000)) + '.');
      } else if (offline) {
        // keep what was typed: it is checked when the connection returns, and nothing is sent before that
        return saveAccount({ state: 'saved', exam: who.exam, code: who.code }).then(welcome);
      } else if (e2.data.wait > 0) {
        return saveAccount(O.refused(e2, who)).then(function () { showLogin(); });
      } else if (e2.code === 'PHONE_OTHER') {
        return O.allItems().then(function (list) { // see signIn() in outbox.js
          items = list;
          return refresh(0);
        }).then(function () {
          if (isIn()) toast(loginError(e2.code, e2.data), 'bad');
          else fail(loginError(e2.code, e2.data));
        });
      }
      return fail(loginError(e2.code, e2.data) || 'تعذّر الدخول، حاول مرة أخرى.');
    }).catch(function (e3) {
      console.error(e3);
      setLoginBusy(false);
      errEl.textContent = 'حدث خطأ غير متوقع، حاول مرة أخرى.';
    });
  }

  function leaveLogin() {
    asking = null;
    show('home');
  }

  /** Just signed in (by the form, or by itself when a waiting was over): send what was scanned before. */
  function welcome() {
    show('home');
    buzz('ok');
    var list = unsent();
    if (isOpen() && list.length) return sendSaved(list[0]);
    if (isOpen()) toast('أهلاً ' + account.name + '، يمكنك الآن تسجيل حضورك', 'ok');
    else toast(LOCAL ? 'تم حفظ بياناتك. سيتم التحقق منها عند الاتصال بشبكة القاعة' : 'تم حفظ بياناتك. سيتم التحقق منها عند الاتصال بالإنترنت', 'info');
    return null;
  }

  /** Send the saved scans now, and show what happened to the last one. */
  function sendSaved(last) {
    busy = true;
    openSheet({ busy: true, title: 'جارٍ تسجيل حضورك…', text: 'يتم إرسال المسح المحفوظ' });
    return O.flush().then(readAccount).then(O.allItems).then(function (list) {
      items = list;
      var it = items.find(function (i) { return i.id === last.id; }) || last;
      if (!isIn()) return closeSheet();
      if (it.status === 'queued') return showQueued(it, true);
      if (it.status === 'held') return askCode(it);
      if (it.status !== 'sent') return showResult(it, it.status === 'failed' ? { ok: false, code: it.code, message: it.message } : { ok: true, result: it.result, message: it.message, student: { name: it.studentName } });
      openSheet({ busy: true, title: 'جارٍ تسجيل حضورك…', text: 'بانتظار تأكيد جهاز الأستاذ' });
      return waitAnswer(it, 20000).then(function (w) { return w.timeout ? showWaiting(it) : finish(it, w.res, { online: false }); });
    }).catch(function (e) {
      console.error(e);
      closeSheet();
    }).then(function () {
      busy = false;
      if (view === 'home') renderHome();
      settle();
      scheduleFlush();
    });
  }

  /** This teacher's list has another personal code for the student. */
  function askCode(it) {
    var need = it.need || {};
    showLogin({ id: it.acct, name: need.name || it.teacher, subject: need.subject || it.subject });
  }

  // ------------------------------------------------------------------ install (add to home screen)

  function flag(k) { if (DEMO) return true; try { return !!localStorage.getItem(k); } catch (e) { return false; } }
  function setFlag(k) { try { localStorage.setItem(k, '1'); } catch (e) { /* private mode */ } }
  function isStandalone() {
    return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  }
  function isIOS() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function renderInstall() {
    // an iPhone is told before signing in: see renderLoginNotes()
    $('install-card').hidden = LOCAL || isStandalone() || !installPrompt || flag('hadir.noInstall');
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
    held: { cls: 'queued', label: 'يحتاج رمزك', icon: 'key' },
    failed: { cls: 'bad', label: 'لم يُقبل', icon: 'circleX' },
  };

  function statusOf(it) {
    if (it.status === 'done') return STATUS[it.result] || STATUS.present;
    return STATUS[it.status] || STATUS.failed;
  }

  function historyRow(it) {
    var st = statusOf(it);
    var title = it.subject || (it.need && it.need.subject) || 'محاضرة';
    var sub = [it.teacher || (it.need && it.need.name), it.section].filter(Boolean).join(' · ')
      || (it.status === 'queued' || it.status === 'held' ? 'لم يُرسل بعد' : it.status === 'sent' ? 'وصل وينتظر رد جهاز الأستاذ' : '');
    return '<li><button class="h-item" data-id="' + esc(it.id) + '">'
      + '<span class="h-ic ' + st.cls + '">' + icon(st.icon) + '</span>'
      + '<span class="h-main"><b>' + esc(title) + '</b><small>' + esc(sub) + '</small><small class="muted">' + esc(when(it.scannedAt)) + '</small></span>'
      + '<span class="badge ' + st.cls + '">' + esc(st.label) + '</span>'
      + '</button></li>';
  }

  function renderHome() {
    var mine = items.filter(isMine);
    $('btn-profile').hidden = !isIn();
    if (isIn()) {
      $('me-name').textContent = account.name || 'الرقم الامتحاني ' + account.exam;
      $('me-sub').textContent = account.name ? 'الرقم الامتحاني ' + account.exam : 'لم يتم التحقق من بياناتك بعد';
      $('me-state').innerHTML = icon('chevronLeft');
    }
    var held = mine.find(function (i) { return i.status === 'held'; });
    $('check-card').hidden = !(held && isOpen());
    if (held) $('check-text').textContent = 'تسجيلك لدى ' + O.teacherName({ teacher: held.need && held.need.name, subject: held.need && held.need.subject }) + ' محفوظ في هاتفك، ويُرسل بعد أن تدخل رمزك الشخصي لدى هذا الأستاذ.';
    $('scan-tip').textContent = LOCAL
      ? 'افتح تطبيق الكاميرا في هاتفك ووجّهه نحو الرمز الظاهر على شاشة الأستاذ وأنت متصل بشبكة القاعة'
      : 'وجّه الكاميرا نحو الرمز الظاهر على شاشة الأستاذ. يعمل حتى بدون إنترنت';
    var queued = unsent();
    $('queue-card').hidden = !queued.length;
    $('queue-title').textContent = count(queued.length, ['تسجيل واحد محفوظ بدون اتصال', 'تسجيلان محفوظان بدون اتصال', 'تسجيلات محفوظة بدون اتصال', 'تسجيلاً محفوظاً بدون اتصال']);
    $('queue-text').textContent = LOCAL
      ? 'سيُرسل تلقائياً عند الاتصال بشبكة القاعة. أبقِ الصفحة مفتوحة قبل نهاية المحاضرة.'
      : 'سيُرسل تلقائياً عند عودة الإنترنت، حتى لو أغلقت الصفحة في أغلب الهواتف. يفضّل أن يكون ذلك قبل نهاية المحاضرة.';
    var syncBtn = $('btn-sync');
    syncBtn.disabled = !!flushing;
    syncBtn.innerHTML = flushing ? '<span class="spinner"></span> جارٍ الإرسال…' : icon('send') + ' إرسال الآن';

    renderInstall();
    renderAbsence();
    planReport();
    var shown = showAll ? mine : mine.slice(0, 5);
    $('btn-more').hidden = shown.length === mine.length;
    $('history-count').textContent = mine.length ? String(mine.length) : '';
    $('history').innerHTML = mine.length
      ? shown.map(historyRow).join('')
      : '<li class="empty">' + icon('history') + '<b>لا توجد تسجيلات بعد</b><span>بعد أول مسح لرمز الحضور ستظهر محاضراتك هنا</span></li>';
  }

  // ------------------------------------------------------------------ my absence (from the registers of the teachers)

  var REPORT_AGE = 6 * 3600000;
  var REPORT_SOON = 15 * 60000;
  var LEVEL_ICON = { none: 'clock', ok: 'check', notice: 'bell', first: 'alert', final: 'alert', fail: 'circleX' };
  var MARK = { present: ['ok', 'حاضر'], late: ['late', 'متأخر'], excused: ['queued', 'مجاز'], pending: ['pending', 'بانتظار الأستاذ'], absent: ['bad', 'غائب'] };
  var report = null; // {exam, at, items}: the last answer, kept for a phone without a connection
  var reportTimer = null;
  var reportBusy = false;
  var reportOff = false; // the server is from before this function

  function myReport() { return report && isIn() && report.exam === myKey() ? report : null; }

  function dropReport() {
    if (!report) return;
    report = null;
    O.setMeta('report', null).catch(function () {});
  }

  /** The numbers of one subject by the rules of its teacher and department: the same calculation as on the teacher's page. */
  function judged(x) {
    var rules = A.rulesFor(x.settings, x.dept, x.planned);
    var missed = (x.absent || 0) + (x.pending || 0); // a scan the teacher has not accepted yet is not attendance
    var j = A.judge({ held: x.held, absent: missed, excused: x.excused }, rules);
    return { x: x, rules: rules, missed: missed, base: j.base, left: j.left, level: j.level, rank: A.LEVELS[j.level].rank, used: missed + (j.byExcuse ? x.excused : 0), share: j.byExcuse ? j.allPct : j.pct };
  }

  function judgedAll() {
    var r = myReport();
    return (r ? r.items : []).map(judged).sort(function (a, b) {
      return b.rank - a.rank || b.share - a.share || String(a.x.subject).localeCompare(String(b.x.subject), 'ar');
    });
  }

  /** When this phone last registered in a lecture of `x` (any subject without it) that is not in its numbers yet: it is added after the teacher ends it. */
  function uncounted(r, x) {
    return items.reduce(function (last, i) {
      if (!isMine(i) || i.status !== 'done' || !isRecent(i.scannedAt, 3 * 86400000) || (x && i.acct !== x.acct)) return last;
      var there = r.items.some(function (y) { return y.acct === i.acct && (y.last || []).some(function (l) { return l.sid === i.sid; }); });
      return there ? last : Math.max(last, i.scannedAt);
    }, 0);
  }

  function percent(v) { return '\u200e' + v + '%'; } // the mark keeps the sign after the number inside an Arabic sentence
  function lectures(n) { return count(n, ['محاضرة واحدة', 'محاضرتين', 'محاضرات', 'محاضرة']); }
  function absences(n) { return count(n, ['غياب واحد', 'غيابان', 'غيابات', 'غياباً']); }
  function placeOf(x) { return [x.teacher, x.section ? 'شعبة ' + x.section + ' - ' + (x.shift === 'evening' ? 'مسائي' : 'صباحي') : ''].filter(Boolean).join(' · '); }

  function levelTag(d) {
    return '<span class="badge b-' + d.level + '">' + icon(LEVEL_ICON[d.level]) + (d.level === 'none' ? 'لم تبدأ' : esc(A.LEVELS[d.level].label) + ' <b>' + percent(d.share) + '</b>') + '</span>';
  }

  function absenceText(d) {
    var soon = uncounted(myReport(), d.x) ? 'يُحسب تسجيلك الأخير بعد أن ينهي الأستاذ أخذ الحضور.' : '';
    if (d.level === 'none') return soon || 'لم تُسجَّل أي محاضرة بعد.';
    var had = [d.missed ? '<b>' + absences(d.missed) + '</b> بلا عذر' : '', d.x.excused ? '<b>' + absences(d.x.excused) + '</b> بعذر' : ''].filter(Boolean).join(' و');
    var text = (had ? had + ' من ' + lectures(d.base) + '. ' : 'لم تغب في ' + lectures(d.x.held) + '. ') + (soon && soon + ' ');
    if (d.level === 'fail') return text + 'تجاوزت الحد المسموح به، راجع القسم.';
    if (!d.left) return text + 'أي غياب آخر يعني الرسوب بالغياب.';
    return text + 'يبقى لك ' + absences(d.left) + ' قبل الحد.';
  }

  function absenceRow(d, i) {
    var boxes = '';
    var n = d.level === 'none' ? 0 : d.used + d.left;
    if (n && n <= 14) {
      for (var k = 0; k < n; k++) boxes += '<i' + (k < d.used ? ' class="on"' : '') + '></i>';
      boxes = '<span class="a-boxes" aria-hidden="true">' + boxes + '</span>';
    }
    return '<li><button class="a-item lv-' + d.level + '" data-abs="' + i + '"><span class="a-head"><b>' + esc(d.x.subject || 'مادة') + '</b>' + levelTag(d) + '</span>'
      + '<small>' + esc(placeOf(d.x)) + '</small>' + boxes + '<span class="a-text">' + absenceText(d) + '</span></button></li>';
  }

  function renderAbsence() {
    var r = myReport();
    $('absence-card').hidden = !isOpen() || (reportOff && !r);
    $('absence-at').textContent = r ? 'حُدّث ' + when(r.at) : '';
    $('btn-absence').disabled = reportBusy;
    $('btn-absence').classList.toggle('busy', reportBusy);
    var list = judgedAll();
    $('absence').innerHTML = list.length
      ? list.map(absenceRow).join('')
      : '<li class="empty">' + (r ? icon('check') + '<b>لا يوجد غياب مسجّل</b><span>تظهر هنا كل مادة بعد أول محاضرة فيها</span>'
        : '<span>' + (navigator.onLine === false ? 'يظهر غيابك في كل مادة عند عودة الاتصال' : 'جارٍ جلب غيابك من سجل الأساتذة…') + '</span>') + '</li>';
  }

  function openAbsence(d) {
    if (!d) return;
    var x = d.x;
    openSheet({
      kind: 'absence',
      title: x.subject || 'مادة',
      text: placeOf(x),
      extra: '<p class="level">' + levelTag(d) + '</p>',
      details: [
        ['المحاضرات حتى الآن', x.held + (d.rules.planned ? ' من ' + d.rules.planned : '')],
        ['الحضور', String((x.present || 0) + (x.late || 0)) + (x.late ? '، ' + count(x.late, ['مرة واحدة', 'مرتان', 'مرات', 'مرة', 'مرة']) + ' منها متأخراً' : '')],
        ['غياب بلا عذر', String(x.absent || 0)],
        ['بانتظار قرار الأستاذ', x.pending ? String(x.pending) : ''],
        ['غياب بعذر', x.excused ? String(x.excused) : ''],
      ],
      log: x.last && x.last.length ? {
        title: 'محاضرة بمحاضرة',
        html: x.last.map(function (l) {
          var m = MARK[l.status] || MARK.absent;
          return '<li><span>' + esc(when(l.at)) + '</span><span class="badge ' + m[0] + '">' + m[1] + '</span></li>';
        }).join(''),
      } : null,
      tips: ['النسبة من ' + lectures(d.base) + ': ' + A.rulesText(d.rules) + '.', 'هذه الأرقام من سجل الأستاذ. إذا وجدت فيها خطأ فراجعه.'],
      actions: [{ label: 'إغلاق', cls: 'primary', close: true }],
    });
  }

  /** Ask the server for the numbers. `byHand`: the student pressed the button, so say what went wrong. */
  function loadReport(byHand) {
    if (reportBusy || !CFG || !phone || !isOpen()) return Promise.resolve();
    var me = myKey();
    reportBusy = true;
    renderAbsence();
    return O.fetchReport(CFG, phone).then(function (r) {
      if (!r.ok) return refresh(0); // closed on this phone: the screen says why
      if (myKey() !== me) return null;
      report = { exam: me, at: Date.now(), items: Array.isArray(r.items) ? r.items : [] };
      return O.setMeta('report', report).catch(function () { /* storage full or blocked */ });
    }).catch(function (e) {
      if (e.code === 'NO_SCHEMA' || e.code === 'NOT_FOUND') reportOff = true;
      else if (byHand) toast(e.code === 'RATE' ? 'حدّثته مرات كثيرة. حاول بعد بضع دقائق' : LOCAL ? 'لم يتم الوصول إلى خادم القاعة. المعروض آخر نسخة محفوظة' : 'لا يوجد اتصال الآن. المعروض آخر نسخة محفوظة', 'info');
    }).then(function () {
      reportBusy = false;
      if (view === 'home') renderAbsence();
    });
  }

  /**
   * Old numbers are asked for again without a press: sooner when a lecture this phone registered in is not in them yet. A whole
   * class opens the page in the same minute, for the scan, so then each phone waits a different while.
   */
  function planReport() {
    if (reportTimer || reportOff || !isOpen()) return;
    var r = myReport();
    var missing = r ? uncounted(r) : 0;
    if (r && isRecent(r.at, missing ? REPORT_SOON : REPORT_AGE)) return;
    var calm = !r || (missing && !isRecent(missing, REPORT_SOON));
    reportTimer = setTimeout(function () {
      reportTimer = null;
      if (document.visibilityState === 'visible' && navigator.onLine !== false && !busy) loadReport(false);
    }, calm ? 700 + Math.random() * 4000 : 5000 + Math.random() * 55000);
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
    if (it.status === 'held') return askCode(it);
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

  /** @returns {Promise<{ok:true}|{offline:true}|{error:object, cause:Error}>} */
  function sendScan(it) {
    return O.submitScan(CFG, it, phone, false).then(function () {
      return saveItem(it).then(function () { return { ok: true }; });
    }, function (e) {
      if (O.RETRY[e.code]) return { offline: true };
      return { error: { ok: false, code: e.code, message: O.errorText(e) }, cause: e };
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

  /**
   * A slow network can bring a scan to the server after its code has changed. It goes once more with the time of the scan, and the
   * teacher's page compares that with the time the code was on the screen, as for a scan saved without a connection.
   */
  function sendLate(it, took, w) {
    if (w.timeout || w.res.ok || took < 4000 || ['EXPIRED', 'CLOSED'].indexOf(w.res.code) < 0) return w;
    return O.submitScan(CFG, it, phone, true).then(function () { return saveItem(it); }).then(function () { return waitAnswer(it, 20000); })
      .then(function (x) { return x.timeout || x.res.ok ? x : w; }, function () { return w; });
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
      openSheet({
        tone: t[0],
        icon: t[1],
        title: t[2],
        text: t[3],
        details: details(it, res),
        actions: [{ label: 'تم', cls: 'primary', close: true }],
      });
      return;
    }
    buzz('bad');
    var code = res && res.code;
    var rescan = ['EXPIRED', 'INVALID', 'PAUSED', 'UNKNOWN_SESSION', 'NOT_FOUND', 'BAD_REQUEST', 'INTERNAL', 'OLD_TEACHER'].indexOf(code) >= 0;
    var actions = rescan
      ? [{ label: 'إعادة المسح', cls: 'primary', icon: 'scan', onClick: function () { closeSheet(); openScanner(); } }, { label: 'إغلاق', close: true }]
      : code === 'NEED_CODE'
        ? [{ label: 'إدخال الرمز الشخصي', cls: 'primary', icon: 'key', onClick: function () { askCode(it); } }, { label: 'إغلاق', close: true }]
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
      showResult(it, res);
      if (o === 'done' || o === 'pending') setTimeout(flushNow, 800); // connected: send anything left
      return null;
    });
  }

  /** A code opened before signing in: keep it (with the time it was scanned) and send it after the sign-in. */
  function holdScan(qr) {
    var it = items.find(function (i) { return i.acct === qr.acct && i.sid === qr.sid && i.status === 'queued' && !i.ex; });
    if (!it) {
      it = { id: O.randomId(12), attempts: 0, acct: qr.acct, sid: qr.sid };
      items.unshift(it);
    }
    Object.assign(it, { step: qr.step, tok: qr.tok, scannedAt: Date.now(), status: 'queued' });
    return saveItem(it).then(function () {
      if (view !== 'login') return showLogin();
      renderLoginNotes(); // keep what the student is typing
      return null;
    });
  }

  function checkIn(qr, at) {
    if (busy) return Promise.resolve();
    if (qr.acct === DEMO_CODE) return demoScan(qr, at || Date.now());
    if (DEMO) return demoOnly();
    if (!isIn()) return holdScan(qr);
    busy = true;
    buzz('tap');
    show('home');
    openSheet({ busy: true, title: 'جارٍ تسجيل حضورك…', text: 'يتم إرسال المسح' });
    var fresh = { acct: qr.acct, sid: qr.sid, step: qr.step, tok: qr.tok, scannedAt: Date.now() };
    if (isOpen()) fresh.ex = myKey();
    var it = items.find(function (i) { return i.acct === qr.acct && i.sid === qr.sid && i.status !== 'failed' && isMine(i); });
    var before = it ? clone(it) : null;
    if (it) {
      Object.assign(it, fresh, { status: 'sending' });
    } else {
      it = Object.assign({ id: O.randomId(12), attempts: 0, status: 'sending' }, fresh);
      items.unshift(it);
    }
    // the earlier scan of this lecture already reached the server, or was already answered: the history keeps it
    var restore = function () {
      Object.assign(it, { need: undefined }, before);
      return saveItem(it).then(function () { renderHome(); });
    };
    requestBackgroundSend();
    return saveItem(it) // if the page is closed now, the scan is still sent later
      .then(function () {
        if (navigator.onLine === false) return { offline: true };
        // typed without a connection: the server opens the account first
        return (isOpen() ? Promise.resolve() : refresh(0)).then(function () {
          if (!isOpen()) return { offline: true };
          it.ex = myKey();
          return sendScan(it);
        });
      })
      .then(function (r) {
        var code = r.error && r.error.code;
        if (r.offline || code === 'LOGIN_REQUIRED') {
          // LOGIN_REQUIRED: the account was closed on this phone, so ask why
          var ask = function () { return code ? refresh(0) : null; };
          if (before && before.status === 'sent') return restore().then(ask).then(function () { showWaiting(it); });
          if (before && (before.status === 'done' || before.status === 'pending')) {
            return restore().then(ask).then(function () {
              if (!isIn()) return closeSheet();
              return openSheet({ tone: 'queued', icon: 'wifiOff', title: 'لا يوجد اتصال الآن', text: 'حضورك في هذه المحاضرة مسجّل مسبقاً، ولا حاجة لمسح الرمز مرة أخرى.', actions: [{ label: 'حسناً', cls: 'primary', close: true }] });
            });
          }
          it.status = 'queued';
          return saveItem(it).then(ask).then(function () {
            renderHome();
            if (!isIn()) return closeSheet(); // the scan waits for the next sign-in
            requestBackgroundSend();
            return showQueued(it, true);
          });
        }
        if (code === 'NEED_CODE') {
          O.needCode(it, r.cause);
          var teacher = { acct: it.acct, need: it.need };
          return (before && ['sent', 'done', 'pending'].indexOf(before.status) >= 0 ? restore() : saveItem(it)).then(function () {
            renderHome();
            askCode(teacher);
          });
        }
        if (r.error) return finish(it, r.error, { online: true, before: before });
        openSheet({ busy: true, title: 'جارٍ تسجيل حضورك…', text: 'بانتظار تأكيد جهاز الأستاذ' });
        var took = Date.now() - it.scannedAt;
        return waitAnswer(it, 20000).then(sendLate.bind(null, it, took)).then(function (w) {
          if (!w.timeout) return finish(it, w.res, { online: true, before: before });
          renderHome();
          return showWaiting(it);
        });
      })
      .catch(function (e) {
        console.error(e);
        closeSheet();
        toast('حدث خطأ غير متوقع، حاول مرة أخرى', 'bad');
      })
      .then(function () {
        busy = false;
        settle();
        scheduleFlush();
      });
  }

  // ------------------------------------------------------------------ the demonstration (?demo on the teacher's page)

  var DEMO_CODE = 'DEMOdemo';

  /** The clock of the phone against the one of the site: a phone set by hand can be an hour off. Resolves 0 without a connection. */
  function clockError() {
    return Promise.race([
      fetch('../version.js', { method: 'HEAD', cache: 'no-store' }).then(function (r) {
        var off = Date.parse(r.headers.get('date')) + 500 - Date.now();
        return Math.abs(off) > 1500 ? off : 0;
      }).catch(function () { return 0; }),
      sleep(2500).then(function () { return 0; }),
    ]);
  }

  /** Nothing is sent: the name of the lecture tells the phone when the code was on the screen (sessionId in demo-data.js). */
  function demoScan(qr, at) {
    var m = /^D([0-9A-Z])([0-9A-Z]{8})$/.exec(qr.sid);
    if (!m) return Promise.resolve(toast('الرابط لا يحتوي رمز حضور صالحاً', 'bad'));
    busy = true;
    buzz('tap');
    openSheet({ busy: true, title: 'جارٍ قراءة الرمز…' });
    var each = parseInt(m[1], 36) || 2;
    var shown = parseInt(m[2], 36) + qr.step * each * 1000;
    return clockError().then(function (off) {
      var age = Math.max(0, (at + off - shown) / 1000);
      var good = age <= each + 8 && at + off - shown > -6000; // as in a lecture: until 8 seconds after it left the screen
      busy = false;
      buzz(good ? 'ok' : 'bad');
      openSheet({
        kind: 'demo',
        tone: good ? 'ok' : 'bad',
        icon: good ? 'circleCheck' : 'circleX',
        title: good ? 'نجح المسح' : 'انتهت صلاحية الرمز',
        text: good ? 'قرأ هاتفك الرمز بعد ' + seconds(Math.max(0.1, age)) + ' من ظهوره على الشاشة.' : 'مضى على هذا الرمز ' + howLong(age) + '، وهو يتغيّر كل ' + seconds(each) + '.',
        tips: good
          ? ['هذا رمز تجربة: لم يُسجَّل حضور، ولم يُرسل شيء من هاتفك.', 'في المحاضرة الحقيقية يظهر اسمك على شاشة الأستاذ في هذه اللحظة.']
          : ['لهذا لا تنفع صورة الرمز إذا أُرسلت إلى طالب غائب.', 'هذا رمز تجربة، ولم يُرسل شيء من هاتفك.'],
        actions: [
          DEMO ? { label: 'حسناً', cls: 'primary', close: true } : { label: 'شاهد صفحة الطالب', cls: 'primary', icon: 'user', onClick: function () { location.href = location.pathname + '?demo'; } },
          DEMO ? null : { label: 'إغلاق', close: true },
        ].filter(Boolean),
      });
    });
  }

  function seconds(n) {
    n = Math.round(n * 10) / 10;
    return n === 1 ? 'ثانية واحدة' : n === 2 ? 'ثانيتين' : n > 2 && n < 11 && n % 1 === 0 ? n + ' ثوانٍ' : n + ' ثانية';
  }

  function howLong(s) {
    if (s < 90) return count(Math.round(s), ['ثانية', 'ثانيتان', 'ثوانٍ', 'ثانية']);
    if (s < 5400) return count(Math.round(s / 60), ['دقيقة', 'دقيقتان', 'دقائق', 'دقيقة']);
    return s < 129600 ? count(Math.round(s / 3600), ['ساعة', 'ساعتان', 'ساعات', 'ساعة']) : count(Math.round(s / 86400), ['يوم', 'يومان', 'أيام', 'يوماً']);
  }

  /** A code of a real lecture in the page of the invented student. */
  function demoOnly() {
    openSheet({ tone: 'info', icon: 'info', title: 'هذه صفحة التجربة', text: 'الرمز الذي مسحته لمحاضرة حقيقية. اخرج من التجربة ثم امسحه من صفحة الطالب.',
      actions: [{ label: 'الخروج من التجربة', cls: 'primary', onClick: function () { location.href = location.pathname; } }, { label: 'رجوع', close: true }] });
    return Promise.resolve();
  }

  /** Send saved scans and collect answers (also done by the service worker when the connection returns). */
  function flushNow() {
    if (flushing) return flushing;
    if (!CFG || !phone || busy) return Promise.resolve(null);
    flushing = O.flush().then(function (r) {
      return O.allItems().then(function (list) {
        // keep the objects the screen may be holding for items that did not change
        var mine = {};
        items.forEach(function (i) { mine[i.id] = i; });
        items = list.map(function (i) { return r.changed.indexOf(i.id) >= 0 || !mine[i.id] ? i : mine[i.id]; });
        (r.results || []).forEach(function (x) {
          var it = items.find(function (i) { return i.id === x.id; });
          if (!it || !isMine(it)) return;
          if (x.outcome === 'done') toast('تم تسجيل حضورك' + (it.subject ? ': ' + it.subject : ''), 'ok');
          if (x.outcome === 'pending') toast('وصل تسجيلك المحفوظ إلى الأستاذ وهو بانتظار موافقته', 'info');
          if (x.outcome === 'failed') toast(it.message || 'لم يُقبل التسجيل', 'bad');
        });
        return r.account ? readAccount().then(function () { return r; }) : r;
      });
    }).catch(function (e) {
      console.error('flush', e);
      return null;
    }).then(function (r) {
      flushing = null;
      if (view === 'home') renderHome(); // the lists only; an open sheet stays
      if (view === 'login') renderLoginNotes();
      return r;
    });
    if (view === 'home') renderHome();
    return flushing;
  }

  /** The service worker sent saved scans in the background: show what changed. */
  function reload(results) {
    if (busy || flushing) return;
    O.allItems().then(function (list) {
      if (busy || flushing) return null;
      items = list;
      return readAccount();
    }).then(function () {
      if (results.some(function (x) { return x.outcome === 'done'; })) toast('تم إرسال تسجيلك المحفوظ وقبوله', 'ok');
      if (view === 'home') renderHome();
    }).catch(function () {});
  }

  /** Unsent scans of the signed-in student, or scans without an answer yet. */
  function pendingWork() { return items.some(function (i) { return i.status === 'sent' || (i.status === 'queued' && isIn() && isMine(i)); }); }

  function scheduleFlush() {
    if (flushTimer || !pendingWork()) return;
    flushTimer = setInterval(function () {
      if (!pendingWork()) {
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
    $('scan-close').focus({ preventScroll: true });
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
    $('btn-scan').focus({ preventScroll: true });
    settle();
  }

  // ------------------------------------------------------------------ code in the link (scanned with the phone's camera app)

  function takeHashCode() {
    var h = location.hash ? location.hash.slice(1) : '';
    if (h || location.search) { // the service worker opens the page with ?v after an update
      try { history.replaceState(null, '', location.pathname + (DEMO ? '?demo' : '')); } catch (e) { /* old browser */ }
    }
    if (!h) return null;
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
    $('btn-more').addEventListener('click', function () { showAll = true; renderHome(); });
    $('btn-absence').addEventListener('click', function () { loadReport(true); });
    $('absence').addEventListener('click', function (e) {
      var b = e.target.closest('.a-item');
      if (b) openAbsence(judgedAll()[Number(b.dataset.abs)]);
    });
    $('btn-check').addEventListener('click', function () {
      var held = items.find(function (i) { return i.status === 'held' && isMine(i); });
      if (held) askCode(held);
    });
    $('login-form').addEventListener('submit', submitLogin);
    $('login-cancel').addEventListener('click', leaveLogin);
    $('login-letters').addEventListener('click', function () {
      $('login-letters').hidden = true;
      $('login-exam').inputMode = 'text';
      $('login-code').inputMode = 'text';
      $($('login-exam').value ? 'login-code' : 'login-exam').focus();
    });
    $('wait-cancel').addEventListener('click', function () { saveAccount({ state: 'out' }).then(function () { showLogin(); }); });
    $('ios-close').addEventListener('click', function () { setFlag('hadir.noIos'); renderLoginNotes(); });
    $('login-help').addEventListener('click', openHelp);
    $('history').addEventListener('click', function (e) {
      var b = e.target.closest('.h-item');
      if (b) openItem(b.dataset.id);
    });
    $('scan-close').addEventListener('click', closeScanner);
    $('scan-error-close').addEventListener('click', closeScanner);
    $('zoom-range').addEventListener('input', function (e) { if (scanner) scanner.setZoom(Number(e.target.value)); });
    $('sheet').addEventListener('click', function (e) {
      if (e.target.id === 'sheet' && !sheet.busy) { closeSheet(); return settle(); }
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var a = sheet.actions[Number(b.dataset.act)];
      if (!a) return;
      if (a.close) closeSheet();
      if (a.onClick) a.onClick();
      settle();
    });
    $('install-close').addEventListener('click', function () {
      setFlag('hadir.noInstall');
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
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') wake();
      else if (view === 'scan') closeScanner(); // give the camera back while in the background
    });
    window.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (sheet.open && !sheet.busy) { closeSheet(); return settle(); }
      if (view === 'scan') return closeScanner();
      if (view === 'login' && isIn()) leaveLogin();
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

  /** The functions of the demonstration take the place of those that talk to the server, then the page starts as usual. */
  function loadDemo() {
    var s = document.createElement('script');
    s.type = 'module';
    s.src = 'demo.js';
    s.onerror = function () { fatal('تعذّر فتح وضع التجربة. تحقق من الاتصال ثم أعد فتح الصفحة.'); };
    document.head.appendChild(s);
    $('demo-bar').hidden = false;
  }

  function boot() {
    bind();
    if (DEMO) return loadDemo();
    return begin();
  }

  function begin(sample) {
    if (!CFG) return fatal('الموقع غير مهيأ بعد: لم يُربط بقاعدة البيانات. أبلغ الأستاذ.');
    if (!window.indexedDB) return fatal('هذا المتصفح لا يسمح بحفظ البيانات. افتح الصفحة في Chrome أو Safari وأوقف وضع التصفح الخاص.');
    var qr = takeHashCode();
    var opened = window.performance && performance.timeOrigin || Date.now(); // the code in the link was scanned before the page opened
    Promise.all([O.getMeta('phone'), O.getMeta('account'), O.allItems(), O.getMeta('login'), O.getMeta('report')]).then(function (v) {
      phone = v[0] || '';
      items = v[2] || [];
      var saved = v[1];
      var old = v[3]; // the sign-in of the version before the personal codes
      report = v[4] || null;
      var waits = [O.setMeta('cfg', CFG)];
      if (!phone) {
        var copy = savedCopy(); // the browser dropped the database: this is still the same phone
        phone = copy.phone || O.randomId(24);
        waits.push(O.setMeta('phone', phone));
        if (copy.phone) saved = copy.account;
        else checkedAt = Date.now(); // the server does not know this phone yet
      }
      if (old) {
        if (!saved && old.exam) saved = { state: 'out', why: 'NEW_WAY', exam: old.exam };
        waits.push(O.setMeta('login', null));
      }
      if (saved && saved !== v[1]) waits.push(O.setMeta('account', saved));
      useAccount(saved);
      items.forEach(function (i) {
        var was = i.ph !== undefined;
        if (was) { // saved by that version too
          i.ex = i.ex && O.examKey(i.ex);
          delete i.ph;
        }
        // scans interrupted by closing the page are sent again
        var again = i.status === 'sending' || (i.status === 'held' && !i.need);
        if (again) i.status = 'queued';
        if (was || again) waits.push(saveItem(i));
      });
      return Promise.all(waits);
    }).then(function () {
      document.body.classList.remove('booting');
      if (isIn()) show('home');
      else showLogin();
      if (sample) {
        $('login-lead').textContent = 'الرقم والرمز لطالب خيالي وهما مكتوبان، اضغط «دخول».';
        $('login-exam').value = sample.exam;
        $('login-code').value = sample.code;
      }
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
      registerWorker();
      (qr ? checkIn(qr, qr.acct === DEMO_CODE ? opened : 0) : Promise.resolve()).then(wake).then(scheduleFlush);
    }).catch(function (e) {
      console.error(e);
      fatal('تعذّر فتح التخزين في هذا المتصفح. أوقف وضع التصفح الخاص أو جرّب متصفحاً آخر.');
    });
  }

  // for demo.js and the automated tests
  window.__hadir = {
    begin: begin,
    get items() { return items; },
    get phone() { return phone; },
    get account() { return account; },
    get report() { return report; },
    loadReport: loadReport,
    flushNow: flushNow,
    refresh: refresh,
    checkIn: function (text) { var qr = O.parseCode(text); return qr ? checkIn(qr) : null; },
  };

  boot();
})();
