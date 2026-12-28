/*
 * قواعد تسجيل الحضور: حداثة الرمز، سياسة التسجيل بدون اتصال، التعرف على الطالب من الحساب المفتوح على هاتفه
 * (الرقم الامتحاني والرمز الشخصي كما في قائمة الشعبة)، وطالب واحد لكل هاتف في المحاضرة.
 * تعمل داخل متصفح الأستاذ: الخادم (السحابي أو المحلي) يستلم المسح ويختمه بحساب الهاتف، والأستاذ يقرر.
 */
import { verifyToken, stepAt, stepStart } from './tokens.js';
import { examKey } from './arabic.js';
import { cleanText, sectionLabel } from './util.js';
import { PRESENT } from './model.js';

export const MESSAGES = {
  BAD_REQUEST: 'طلب غير صالح',
  INVALID: 'رمز غير صالح. امسح الرمز الظاهر على شاشة الأستاذ',
  UNKNOWN_SESSION: 'هذا الرمز لا يخص أي محاضرة لدى الأستاذ',
  EXPIRED: 'انتهت صلاحية الرمز لأنه يتغير كل بضع ثوانٍ. امسح الرمز الظاهر على الشاشة الآن',
  CLOSED: 'انتهى وقت تسجيل الحضور لهذه المحاضرة',
  PAUSED: 'تسجيل الحضور متوقف مؤقتاً من قبل الأستاذ',
  LOGIN_REQUIRED: 'سجّل دخولك أولاً بالرقم الامتحاني ورمزك الشخصي. إذا لم تظهر خانة الرمز فأغلق صفحة الطالب وافتحها من جديد',
  NEED_CODE: 'رمزك الشخصي تغيّر لدى الأستاذ. أدخل الرمز الجديد الذي أعطاك إياه',
  NOT_LISTED: 'رقمك الامتحاني غير موجود في قائمة هذه الشعبة. تأكد من الرقم، أو راجع الأستاذ لإضافتك',
  OTHER_SECTION: 'رقمك الامتحاني مسجّل في {section} وليس في هذه الشعبة. تأكد أنك تمسح رمز شعبتك',
  DEVICE_USED: 'تم تسجيل طالب آخر من هذا الهاتف في هذه المحاضرة',
  IP_USED: 'تم تسجيل طالب آخر من هذا الجهاز في هذه المحاضرة',
  OFFLINE_REJECTED: 'الأستاذ لا يقبل التسجيل بدون اتصال. يجب أن يكون هاتفك متصلاً لحظة المسح',
  OFFLINE_TOO_OLD: 'مضى وقت طويل على هذا التسجيل غير المتصل ولم يعد مقبولاً',
  EMPTY_SECTION: 'لا توجد أسماء في هذه الشعبة بعد. راجع الأستاذ',
};

/** Start of the reason shown to the teacher when two students check in from one network address. */
export const SAME_IP = 'من نفس جهاز ';

export const SUCCESS = {
  present: 'تم تسجيل حضورك بنجاح',
  late: 'تم تسجيل حضورك (متأخر)',
  pending: 'تم استلام تسجيلك، وهو بانتظار موافقة الأستاذ',
  already: 'حضورك مسجّل مسبقاً في هذه المحاضرة',
  excused: 'تم تسجيلك',
};

// "smart" offline policy: scans that reach the server this long after the lecture ended need approval.
const SMART_AFTER_END_MS = 3 * 60_000;
// A code can be scanned before signing in (with the phone's camera app). When the sign-in comes this long after the scan
// the teacher decides, and also when nobody was allowed to sign in at that time (auth.free: until when).
const SIGN_IN_AFTER_SCAN_MS = 10 * 60_000;

export class Evaluator {
  /** td: TeacherData; onRecord({sessionId, studentId, record}) is called for every new mark. */
  constructor({ td, onRecord }) {
    this.td = td;
    this.onRecord = onRecord || (() => {});
  }

  fail(code, vars = {}) {
    let message = MESSAGES[code] || code;
    for (const [k, v] of Object.entries(vars)) message = message.replace(`{${k}}`, v);
    return { ok: false, code, message };
  }

  context(session) {
    const p = this.td.d.profile;
    return {
      subject: p.subject || '',
      teacher: p.displayName || '',
      section: sectionLabel(this.td.getSection(session.sectionId)),
      sessionId: session.id,
    };
  }

  isFresh(session, step, now) {
    const cur = stepAt(session, now);
    const grace = Math.ceil((this.td.settings.graceSeconds * 1000) / session.rotateMs);
    return step <= cur + 1 && step >= cur - grace;
  }

  locate(sid, step, tok) {
    if (typeof sid !== 'string' || !/^[A-Za-z0-9]{6,16}$/.test(sid)) return { error: this.fail('INVALID') };
    const session = this.td.getSession(sid);
    if (!session) return { error: this.fail('UNKNOWN_SESSION') };
    if (!verifyToken(session, step, tok)) return { error: this.fail('INVALID') };
    return { session };
  }

  lateOr(session, step) {
    const mins = this.td.settings.lateAfterMinutes;
    if (mins > 0 && stepStart(session, step) - session.startedAt > mins * 60_000) return 'late';
    return 'present';
  }

  /** Decide what a (valid) scan is worth: {status, method, reason} or {error}. `now` = when the server received it. */
  evaluate(session, step, { queued, scannedAt, sentAt, via }, now) {
    const s = this.td.settings;
    const openAtArrival = session.status === 'open' || (session.endedAt && now <= session.endedAt);
    if (openAtArrival && this.isFresh(session, step, now)) {
      if (session.paused && session.status === 'open') return { error: this.fail('PAUSED') };
      return { status: this.lateOr(session, step), method: via, reason: null };
    }
    if (!queued) return { error: this.fail(session.status === 'open' ? 'EXPIRED' : 'CLOSED') };

    // ---- a scan saved on the phone without a connection, sent later
    if (s.offlinePolicy === 'reject') return { error: this.fail('OFFLINE_REJECTED') };
    const shownAt = stepStart(session, step);
    const endAt = session.endedAt ?? now;
    if (shownAt < session.startedAt || shownAt > endAt + session.rotateMs) return { error: this.fail('INVALID') };
    if (now - endAt > s.offlineMaxHours * 3_600_000) return { error: this.fail('OFFLINE_TOO_OLD') };
    let reason = null;
    if (Number.isFinite(scannedAt) && Number.isFinite(sentAt) && scannedAt > 0 && sentAt > 0) {
      const offset = now - sentAt; // server clock minus phone clock, measured at arrival
      const drift = Math.abs(scannedAt + offset - shownAt);
      if (drift > s.offlineToleranceSeconds * 1000) reason = `فرق توقيت المسح ${Math.round(drift / 1000)} ثانية`;
    } else {
      reason = 'لا يحمل وقت المسح';
    }
    if (!reason && s.offlinePolicy === 'review') reason = 'تسجيل بدون اتصال يتطلب موافقتك';
    if (!reason && s.offlinePolicy === 'smart' && session.endedAt && now - session.endedAt > SMART_AFTER_END_MS) {
      reason = 'وصل بعد انتهاء المحاضرة';
    }
    return { status: reason ? 'pending' : this.lateOr(session, step), method: 'offline', reason };
  }

  /**
   * The student a scan belongs to. `auth` is the account that is open on the phone: the server that received the scan
   * writes it, never the phone. The exam number and the personal code must both match the list of this lecture's
   * section: lists numbered 1, 2, 3... in each section have other students with the same number.
   */
  identify(session, auth) {
    const td = this.td;
    const ek = examKey(auth?.ex);
    const ck = examKey(auth?.code);
    if (!ek || !ck) return { error: this.fail('LOGIN_REQUIRED') };
    const listed = td.studentsOf(session.sectionId);
    if (!listed.length) return { error: this.fail('EMPTY_SECTION') };
    const number = (s) => examKey(s.studentNo) === ek;
    const account = (s) => number(s) && examKey(s.code) === ck;
    const student = listed.find(account);
    if (student) return { student };
    const other = td.d.students.find(account);
    if (!other && listed.some(number)) return { error: this.fail('NEED_CODE') }; // the teacher gave a new code
    const elsewhere = other || td.d.students.find(number);
    if (elsewhere) return { error: this.fail('OTHER_SECTION', { section: sectionLabel(td.getSection(elsewhere.sectionId)) }) };
    return { error: this.fail('NOT_LISTED') };
  }

  mark(session, student, { status, method, reason, ch, deviceId, ip, now }) {
    const td = this.td;
    const prev = td.getRecord(session.id, student.id);
    if (prev && (PRESENT.has(prev.status) || (prev.status === 'pending' && status === 'pending'))) {
      return { record: prev, already: true };
    }
    if (deviceId) {
      const other = td.findRecordBy(session.id, 'dev', deviceId);
      if (other && other.studentId !== student.id) return { error: this.fail('DEVICE_USED') };
    }
    if (ch === 'lan' && td.settings.webIpCheck && ip) {
      // the same network address as another student: one phone used for two students (two browsers),
      // or a hall router that shows every phone with one address. The teacher decides.
      const other = td.findRecordBy(session.id, 'ip', ip);
      if (other && other.studentId !== student.id) {
        const o = td.getStudent(other.studentId);
        status = 'pending';
        reason = `${SAME_IP}${o ? o.name : 'طالب آخر'}`;
        if (prev && prev.status === 'pending') return { record: prev, already: true };
      }
    }
    const rec = { status, method, at: now, dev: deviceId || null, ch };
    if (ip) rec.ip = ip;
    if (status === 'pending' && reason) rec.reason = reason;
    td.setRecord(session.id, student.id, rec);
    this.onRecord({ sessionId: session.id, studentId: student.id, record: rec });
    return { record: rec, already: false };
  }

  success(session, student, record, already) {
    const result = already ? (record.status === 'pending' ? 'pending' : 'already') : record.status;
    return {
      ok: true,
      result,
      student: { name: student.name },
      ...this.context(session),
      at: record.at,
      message: SUCCESS[result] || SUCCESS.present,
    };
  }

  // ------------------------------------------------------------ inbox items
  /** item: {kind, sid, body, ch, ip, receivedAt}. Returns what the student's phone should show. */
  handle(item) {
    const now = Number(item.receivedAt) || this.td.now();
    const ch = item.ch === 'lan' ? 'lan' : 'web';
    // 'claim' was the name picked from the section list by student pages from before the sign-in
    if (item.kind === 'claim') return this.fail('LOGIN_REQUIRED');
    if (item.kind === 'scan') return this.scan(item.sid, item.body || {}, ch, item.ip || null, now);
    return this.fail('BAD_REQUEST');
  }

  scan(sid, b, ch, ip, now) {
    const step = Number(b.step);
    const deviceId = cleanText(b.dev, 64);
    if (!deviceId || !Number.isInteger(step)) return this.fail('BAD_REQUEST');
    const loc = this.locate(sid, step, b.tok);
    if (loc.error) return loc.error;
    const { session } = loc;
    const ctx = this.context(session);
    const ev = this.evaluate(session, step, { queued: !!b.queued, scannedAt: Number(b.scannedAt), sentAt: Number(b.sentAt), via: ch }, now);
    if (ev.error) return { ...ev.error, ...ctx };
    const id = this.identify(session, b.auth);
    if (id.error) return { ...id.error, ...ctx };
    const shownAt = stepStart(session, step);
    const signedInAfter = Number(b.auth.at) - shownAt;
    if (shownAt < Number(b.auth.free)) {
      ev.status = 'pending';
      ev.reason = 'مسح الرمز أثناء الانتظار 15 دقيقة (بعد تسجيل خروج أو نقل الحساب من هاتف آخر)';
    } else if (signedInAfter > SIGN_IN_AFTER_SCAN_MS) {
      ev.status = 'pending';
      ev.reason = `سجّل الدخول على هذا الهاتف بعد المسح بـ ${Math.round(signedInAfter / 60_000)} دقيقة`;
    }
    const r = this.mark(session, id.student, { ...ev, ch, deviceId, ip, now });
    if (r.error) return { ...r.error, ...ctx };
    return this.success(session, id.student, r.record, r.already);
  }
}
