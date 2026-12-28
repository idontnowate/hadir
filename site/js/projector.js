/* شاشة العرض: تعرض الرمز وعدد الحاضرين فقط، وتستقبل التحديثات من صفحة الأستاذ */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var qr = null;
  var qrAt = 0;
  var lastSvg = '';
  var DEMO = location.search === '?demo';
  var channel = 'BroadcastChannel' in window ? new BroadcastChannel(DEMO ? 'hadir-projector-demo' : 'hadir-projector') : null;

  function cover(html) {
    $('cover').innerHTML = html;
    $('cover').style.display = html ? 'grid' : 'none';
  }

  function render(state) {
    $('title').textContent = state.title || 'أخذ الحضور';
    $('count').textContent = state.present || 0;
    $('total').textContent = state.total || 0;
    $('hint').textContent = state.mode === 'local' ? 'اتصل بشبكة القاعة ثم امسح الرمز بكاميرا هاتفك' : 'امسح الرمز من صفحة الطالب أو بكاميرا الهاتف';
    if (!state.live) {
      qr = null;
      lastSvg = '';
      $('qr').innerHTML = '';
      $('sub').textContent = $('teacher').textContent = '';
      return cover('<div><h3>لا يوجد أخذ حضور الآن</h3><p class="muted">ابدأ أخذ الحضور من صفحة الأستاذ</p></div>');
    }
    qr = state.qr;
    qrAt = Date.now();
    if (qr) {
      var secs = Math.round(qr.rotateMs / 1000);
      $('teacher').textContent = state.sub || '';
      $('sub').textContent = 'يتغير الرمز كل ' + (secs === 1 ? 'ثانية' : secs === 2 ? 'ثانيتين' : secs + ' ثوانٍ');
    }
    if (!qr) return cover('<div class="loader"></div>');
    if (qr.paused) return cover('<div><h3>أخذ الحضور متوقف مؤقتاً</h3></div>');
    if (qr.error === 'network') return cover('<div><h3>الحاسوب غير متصل بأي شبكة</h3></div>');
    if (qr.svg !== lastSvg) {
      $('qr').innerHTML = qr.svg;
      lastSvg = qr.svg;
    }
    cover('');
  }

  if (channel) {
    channel.onmessage = function (e) { if (e.data && e.data.type === 'state') render(e.data); };
    channel.postMessage({ type: 'hello' });
  } else {
    cover('<div><h3>المتصفح لا يدعم شاشة العرض</h3><p class="muted">استخدم «وضع العرض» في صفحة الأستاذ بدلاً منها</p></div>');
  }

  (function loop() {
    requestAnimationFrame(loop);
    if (!qr || qr.error || qr.paused) return;
    var elapsed = Date.now() - qrAt + (qr.serverNow - qr.stepStartsAt);
    var left = Math.max(0, Math.min(1, 1 - elapsed / qr.rotateMs));
    $('bar').style.width = (left * 100).toFixed(1) + '%';
  })();

  // if the teacher page is closed nothing arrives any more: say so instead of freezing on an old code
  setInterval(function () {
    if (qr && Date.now() - qrAt > Math.max(8000, qr.rotateMs * 3)) {
      qr = null;
      lastSvg = '';
      $('qr').innerHTML = '';
      cover('<div><h3>انقطع الاتصال بصفحة الأستاذ</h3><p class="muted">أبقِ صفحة الأستاذ مفتوحة</p></div>');
      if (channel) channel.postMessage({ type: 'hello' });
    }
  }, 2000);

  window.addEventListener('keydown', function (e) { if (e.key === 'Escape') window.close(); });
  document.addEventListener('dblclick', function () {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(function () {});
  });
})();
