/* تسجيل عامل الخدمة (العمل بدون إنترنت) وإظهار تنبيه عند توفر إصدار جديد من الموقع */
(function () {
  'use strict';
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  var reloading = false;
  var hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (!hadController || reloading) return;
    reloading = true;
    location.reload();
  });

  function showUpdate(worker) {
    if (document.getElementById('hadir-update')) return;
    var bar = document.createElement('div');
    bar.id = 'hadir-update';
    bar.className = 'update-bar';
    bar.setAttribute('role', 'status');
    bar.innerHTML = '<span>يتوفر إصدار جديد من الموقع</span><button type="button">تحديث الآن</button><button type="button" class="later">لاحقاً</button>';
    bar.children[1].addEventListener('click', function () {
      bar.children[1].disabled = true;
      worker.postMessage('skipWaiting');
    });
    bar.children[2].addEventListener('click', function () { bar.remove(); });
    document.body.appendChild(bar);
  }

  function watch(reg) {
    if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg.waiting);
    reg.addEventListener('updatefound', function () {
      var w = reg.installing;
      if (!w) return;
      w.addEventListener('statechange', function () {
        if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdate(w);
      });
    });
    setInterval(function () { reg.update().catch(function () {}); }, 30 * 60 * 1000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) reg.update().catch(function () {});
    });
  }

  window.addEventListener('load', function () {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(watch).catch(function () {});
  });
})();
