/* الرمز المتغيّر: توقيع HMAC لرقم الخطوة الزمنية بسرّ المحاضرة (لا يعرفه الطالب). */
import { hmacSha256, hexToBytes, b64url } from './sha256.js';

export const TOKEN_LEN = 10;
// <رمز الحساب>.<رقم المحاضرة>.<الخطوة>.<التوقيع>
const CODE_RE = /^([A-Za-z0-9]{8})\.([A-Za-z0-9]{6,16})\.(\d{1,9})\.([A-Za-z0-9_-]{10})$/;

export function stepAt(session, t) {
  return Math.floor((t - session.startedAt) / session.rotateMs);
}

export function stepStart(session, step) {
  return session.startedAt + step * session.rotateMs;
}

export function sign(secretHex, text, len) {
  return b64url(hmacSha256(hexToBytes(secretHex), text)).slice(0, len);
}

export function tokenFor(session, step) {
  return sign(session.secret, `${session.id}.${step}`, TOKEN_LEN);
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

export function verifyToken(session, step, tok) {
  if (typeof tok !== 'string' || tok.length !== TOKEN_LEN) return false;
  if (!Number.isInteger(step) || step < 0) return false;
  return safeEqual(tokenFor(session, step), tok);
}

export function parseCode(code) {
  const m = CODE_RE.exec(String(code || '').trim());
  if (!m) return null;
  return { acct: m[1], sid: m[2], step: Number(m[3]), tok: m[4] };
}

/** Pull the code out of anything a phone may hand us: a full URL, a hash, or the bare code. */
export function extractCode(text) {
  const s = String(text || '').trim();
  const i = s.lastIndexOf('#');
  return parseCode(i >= 0 ? s.slice(i + 1) : s);
}

export function buildUrl(base, acct, sid, step, tok) {
  return `${base}#${acct}.${sid}.${step}.${tok}`;
}
