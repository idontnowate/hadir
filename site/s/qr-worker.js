/* فك رموز QR خارج الواجهة حتى تبقى معاينة الكاميرا سلسة */
importScripts('../vendor/jsQR.min.js');

self.onmessage = function (e) {
  var d = e.data;
  var text = null;
  try {
    var r = self.jsQR(new Uint8ClampedArray(d.data), d.width, d.height, { inversionAttempts: 'dontInvert' });
    text = r ? r.data : null;
  } catch (err) {
    text = null;
  }
  self.postMessage({ id: d.id, text: text });
};
