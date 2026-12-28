/* أدوات عامة مشتركة بين صفحة الأستاذ وصفحة الطالب. */
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

function randomBytes(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return a;
}

/** Random base62 id with no modulo bias. */
export function randomId(len = 12) {
  let out = '';
  while (out.length < len) {
    for (const b of randomBytes(len * 2)) {
      if (b < 248) out += ALPHABET[b % 62];
      if (out.length === len) break;
    }
  }
  return out;
}

/** Random 6 digits; never starts with 0, which Excel would drop. */
export function randomCode() {
  const [n] = crypto.getRandomValues(new Uint32Array(1));
  return String(100000 + (n % 900000));
}

export function randomHex(bytes = 32) {
  let s = '';
  for (const b of randomBytes(bytes)) s += b.toString(16).padStart(2, '0');
  return s;
}

export function uuid() {
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Collapse whitespace, strip control and direction characters, cap length. */
export function cleanText(value, max = 200) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export function toInt(value, def, min = -Infinity, max = Infinity) {
  const n = Number(value);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export class AppError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const SECTION_LETTERS = ['أ', 'ب', 'ج', 'د', 'هـ', 'و', 'ز', 'ح', 'ط', 'ي', 'ك', 'ل', 'م', 'ن', 'س', 'ع', 'ف', 'ص', 'ق', 'ر', 'ش', 'ت', 'ث', 'خ', 'ذ', 'ض', 'ظ', 'غ'];
export const SHIFT_LABEL = { morning: 'صباحي', evening: 'مسائي' };

export function sectionLabel(section) {
  if (!section) return '';
  return `شعبة ${section.name} - ${SHIFT_LABEL[section.shift] || ''}`;
}

/** JSON with sorted keys, so equal objects always give the same text. */
export function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
}

export const sameData = (a, b) => stableStringify(a) === stableStringify(b);

export const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export function fileSafe(s) {
  return String(s).replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, '_');
}

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
