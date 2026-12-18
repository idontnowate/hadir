/* رسم رمز QR كصورة SVG داخل المتصفح (بدون إنترنت). */
import QR from '../vendor/qrcode.mjs';

export function qrSvg(text, { dark = '#0b1220', light = '#ffffff', margin = 1, ecl = 'M' } = {}) {
  const q = QR.create(String(text).slice(0, 900), { errorCorrectionLevel: ecl });
  const n = q.modules.size;
  const data = q.modules.data;
  const size = n + margin * 2;
  let d = '';
  for (let y = 0; y < n; y++) {
    let x = 0;
    while (x < n) {
      if (!data[y * n + x]) { x++; continue; }
      let w = 1;
      while (x + w < n && data[y * n + x + w]) w++;
      d += `M${x + margin} ${y + margin}h${w}v1h-${w}z`;
      x += w;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="${light}"/><path d="${d}" fill="${dark}"/></svg>`;
}
