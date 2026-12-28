/* الاتصال بالخادم: Supabase على الإنترنت، أو الخادم المحلي على حاسوب الأستاذ. نفس الدوال ونفس المعاملات. */
import { AppError } from './core/util.js';

export const ERRORS = {
  AUTH: 'انتهت الجلسة، سجّل الدخول مجدداً',
  BAD_LOGIN: 'اسم المستخدم أو كلمة المرور غير صحيحة',
  LOCKED: 'محاولات دخول خاطئة كثيرة. انتظر {m} دقيقة ثم حاول مرة أخرى',
  BAD_USERNAME: 'اسم المستخدم يجب أن يكون من 3 إلى 32 حرفاً: حروف أو أرقام بدون مسافات',
  WEAK_PASSWORD: 'اختر كلمة مرور من 6 أحرف على الأقل، ولا يسهل تخمينها مثل 123456',
  INVITE: 'كلمة التسجيل غير صحيحة. تعطيها إدارة النظام للأساتذة، ولا يُنشأ حساب على الموقع من دونها',
  BAD_NAME: 'اكتب اسم الأستاذ (حرفان على الأقل)',
  BAD_SUBJECT: 'اكتب اسم المادة',
  USERNAME_TAKEN: 'اسم المستخدم محجوز، اختر اسماً آخر',
  EXISTS: 'هذا الحساب موجود مسبقاً',
  BAD_RECOVERY: 'اسم المستخدم أو مفتاح الاسترداد غير صحيح',
  BAD_PASSWORD: 'كلمة المرور غير صحيحة',
  RATE: 'طلبات كثيرة خلال وقت قصير، انتظر قليلاً ثم حاول مرة أخرى',
  BAD_INPUT: 'بيانات غير صالحة',
  BAD_REQUEST: 'طلب غير صالح',
  UNKNOWN: 'هذا الرمز لا يخص أي أستاذ مسجّل في هذا الخادم',
  FULL: 'الطلبات كثيرة لدى الأستاذ الآن، حاول بعد قليل',
  STORAGE: 'امتلأت المساحة المخصّصة لحسابك على الخادم. نزّل نسخة احتياطية ثم ابدأ فصلاً جديداً',
  NOT_FOUND: 'غير موجود',
  BAD_DEPT: 'اكتب اسم القسم (حرفان على الأقل)',
  IN_DEPT: 'حسابك منضم إلى قسم مسبقاً. اخرج منه أولاً',
  BAD_JOIN: 'رمز الانضمام غير صحيح. اطلبه من رئيس القسم',
  NOT_HEAD: 'هذه الصفحة لرئيس القسم فقط',
  NO_DEPT: 'حسابك غير منضم إلى قسم',
  LAST_HEAD: 'أنت الرئيس الوحيد لهذا القسم: عيّن رئيساً آخر أولاً، أو احذف القسم',
  LOCAL_ONLY: 'هذه العملية متاحة من حاسوب الأستاذ فقط',
  OFFLINE: 'لا يوجد اتصال بالخادم',
  SERVER: 'الخادم لا يستجيب حالياً، حاول بعد قليل',
  NO_SCHEMA: 'قاعدة البيانات غير مجهّزة: شغّل ملف hadir.sql في Supabase (راجع دليل التشغيل)',
  NOT_CONFIGURED: 'الموقع غير مربوط بقاعدة بيانات بعد: ضع رابط Supabase ومفتاحه العام في ملف config.js',
};

export function errorText(code, extra = {}) {
  let m = ERRORS[code] || ERRORS.SERVER;
  if (code === 'LOCKED') m = m.replace('{m}', String(Math.max(1, Math.ceil((extra.retryAfter || 60) / 60))));
  return m;
}

export const isOffline = (e) => !!e && (e.code === 'OFFLINE' || e.code === 'SERVER');

export class Remote {
  /** kind: 'cloud' (Supabase), or 'local' and 'server' (server.py in a hall, or for a whole university). */
  constructor({ id, kind, url, key }) {
    this.id = id;
    this.kind = kind;
    // يقبل رابط المشروع حتى لو نُسخ معه /rest/v1/
    this.url = String(url || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/i, '');
    this.key = key || '';
    this.online = null;
  }

  async rpc(fn, params = {}, { timeout = 15000 } = {}) {
    const url = this.kind === 'cloud' ? `${this.url}/rest/v1/rpc/hadir_${fn}` : `${this.url}/api/rpc/${fn}`;
    const headers = { 'Content-Type': 'application/json' };
    if (this.kind === 'cloud') {
      headers.apikey = this.key;
      if (this.key.startsWith('eyJ')) headers.Authorization = `Bearer ${this.key}`; // legacy anon JWT key
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    let res;
    try {
      res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(params), signal: ctl.signal, cache: 'no-store' });
    } catch (e) {
      this.online = false;
      throw new AppError('OFFLINE', ERRORS.OFFLINE);
    } finally {
      clearTimeout(timer);
    }
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    if (!body || (res.status >= 500 && !body.error)) {
      this.online = false;
      throw new AppError('SERVER', ERRORS.SERVER);
    }
    this.online = true;
    if (body.error) {
      const e = new AppError(body.error, errorText(body.error, body));
      e.extra = body;
      throw e;
    }
    if (res.status >= 400) {
      // PostgREST error object: the SQL file was not run (or is outdated)
      if (body.code === 'PGRST202' || body.code === '42883' || res.status === 404) throw new AppError('NO_SCHEMA', ERRORS.NO_SCHEMA);
      throw new AppError('SERVER', body.message ? `${ERRORS.SERVER} (${body.message})` : ERRORS.SERVER);
    }
    return body;
  }
}
