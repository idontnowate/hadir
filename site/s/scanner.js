(function () {
'use strict';
/**
 * Camera QR scanner inside the page: getUserMedia for the picture, the
 * platform BarcodeDetector when it exists, and jsQR in a worker as a fallback
 * (also tried every few frames, because some phones expose BarcodeDetector
 * without a working engine behind it).
 */

class CameraError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

function cameraError(e) {
  const name = (e && e.name) || '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return new CameraError('denied', 'لم يُسمح للمتصفح باستخدام الكاميرا. اضغط رمز القفل بجانب عنوان الموقع واسمح بالكاميرا، أو امسح الرمز بتطبيق الكاميرا في هاتفك.');
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') {
    return new CameraError('none', 'لم يتم العثور على كاميرا في هذا الجهاز.');
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return new CameraError('busy', 'الكاميرا مستخدمة من تطبيق آخر. أغلق التطبيقات الأخرى ثم حاول مجدداً.');
  }
  return new CameraError('error', 'تعذّر تشغيل الكاميرا. أعد تحميل الصفحة ثم حاول مجدداً، أو امسح الرمز بتطبيق الكاميرا في هاتفك.');
}

async function makeDetector() {
  const BD = globalThis.BarcodeDetector;
  if (!BD) return null;
  try {
    const formats = await BD.getSupportedFormats();
    if (!formats.includes('qr_code')) return null;
    return new BD({ formats: ['qr_code'] });
  } catch {
    return null;
  }
}

const MAX_SIDE = 720;

class Scanner {
  /**
   * @param {HTMLVideoElement} video
   * @param {(text: string) => boolean} onCode return true to stop scanning
   */
  constructor(video, onCode) {
    this.video = video;
    this.onCode = onCode;
    this.running = false;
    this.frame = 0;
    this.reqId = 0;
  }

  async start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new CameraError('unsupported', 'هذا المتصفح لا يسمح باستخدام الكاميرا داخل الصفحة. امسح الرمز بتطبيق الكاميرا في هاتفك فتفتح هذه الصفحة وتسجّل حضورك.');
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
    } catch (e) {
      throw cameraError(e);
    }
    this.stream = stream;
    this.running = true;
    const v = this.video;
    v.muted = true;
    v.setAttribute('playsinline', '');
    v.srcObject = stream;
    try {
      await v.play();
    } catch {
      /* autoplay of a muted camera stream is allowed; ignore odd rejections */
    }
    this.track = stream.getVideoTracks()[0] || null;
    this.detector = await makeDetector();
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.worker = new Worker('qr-worker.js');
    this.tick();
  }

  tick() {
    if (!this.running) return;
    this.raf = requestAnimationFrame(() => this.scanFrame());
  }

  async scanFrame() {
    const v = this.video;
    if (!this.running) return;
    if (v.readyState < 2 || !v.videoWidth) {
      this.tick();
      return;
    }
    this.frame++;
    let text = null;
    try {
      const useWorker = !this.detector || this.frame % 3 === 0;
      text = useWorker ? await this.decodeWithWorker() : await this.decodeNative();
    } catch {
      text = null;
    }
    if (!this.running) return;
    if (text && this.onCode(text)) return;
    this.tick();
  }

  async decodeNative() {
    const codes = await this.detector.detect(this.video);
    return codes && codes.length ? codes[0].rawValue : null;
  }

  /** The middle square of the picture (where the on-screen frame is), at most 720 px. */
  decodeWithWorker() {
    const v = this.video;
    const side = Math.min(v.videoWidth, v.videoHeight);
    const size = Math.min(side, MAX_SIDE);
    if (this.canvas.width !== size) {
      this.canvas.width = size;
      this.canvas.height = size;
    }
    this.ctx.drawImage(v, (v.videoWidth - side) / 2, (v.videoHeight - side) / 2, side, side, 0, 0, size, size);
    const img = this.ctx.getImageData(0, 0, size, size);
    const id = ++this.reqId;
    return new Promise((resolve) => {
      const worker = this.worker;
      if (!worker) {
        resolve(null);
        return;
      }
      const done = (e) => {
        if (e.data.id !== id) return;
        worker.removeEventListener('message', done);
        resolve(e.data.text);
      };
      worker.addEventListener('message', done);
      worker.postMessage({ id, data: img.data.buffer, width: size, height: size }, [img.data.buffer]);
    });
  }

  /** Optical zoom range of the camera, or null when the phone does not offer it. */
  zoomRange() {
    const t = this.track;
    const caps = t && t.getCapabilities ? t.getCapabilities() : {};
    if (!caps.zoom || !(caps.zoom.max > caps.zoom.min)) return null;
    const cur = (t.getSettings && t.getSettings().zoom) || caps.zoom.min;
    return { min: caps.zoom.min, max: Math.min(caps.zoom.max, 10), step: caps.zoom.step || 0.1, value: cur };
  }

  setZoom(z) {
    if (!this.track) return Promise.resolve();
    return this.track.applyConstraints({ advanced: [{ zoom: z }] }).catch(() => {});
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.track = null;
    if (this.worker) this.worker.terminate();
    this.worker = null;
    this.video.srcObject = null;
  }
}

self.Scanner = Scanner;
self.CameraError = CameraError;
})();
