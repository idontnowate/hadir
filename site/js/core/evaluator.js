/*
 * قواعد تسجيل الحضور: حداثة الرمز، سياسة التسجيل بدون اتصال، التعرف على الطالب برقمه الامتحاني ورقم هاتفه
 * (كما في قائمة الشعبة)، ربط كل طالب بهاتف واحد، وطالب واحد لكل هاتف في المحاضرة.
 * تعمل داخل متصفح الأستاذ: الخادم (السحابي أو المحلي) يستلم المسح فقط، والأستاذ يقرر.
 */
import { verifyToken, stepAt, stepStart } from './tokens.js';
import { examKey, phoneKey } from './arabic.js';
import { cleanText, sectionLabel } from './util.js';
import { PRESENT } from './model.js';

export const MESSAGES = {
  BAD_REQUEST: 'طلب غير صالح',
  INVALID: 'رمز غير صالح. امسح الرمز الظاهر على شاشة الأستاذ',
  UNKNOWN_SESSION: 'هذا الرمز لا يخص أي محاضرة لدى الأستاذ',
  EXPIRED: 'انتهت صلاحية الرمز لأنه يتغير كل بضع ثوانٍ. امسح الرمز الظاهر على الشاشة الآن',
  CLOSED: 'انتهى وقت تسجيل الحضور لهذه المحاضرة',
  PAUSED: 'تسجيل الحضور متوقف مؤقتاً من قبل الأستاذ',
  LOGIN_REQUIRED: 'سجّل دخولك أولاً بالرقم الامتحاني ورقم الهاتف. إذا لم تظهر صفحة الدخول فأغلق صفحة الطالب وافتحها من جديد',
  NOT_LISTED: 'رقمك الامتحاني غير موجود في قائمة هذه الشعبة. تأكد من الرقم، أو راجع الأستاذ لإضافتك',
  OTHER_SECTION: 'رقمك الامتحاني مسجّل في {section} وليس في هذه الشعبة. تأكد أنك تمسح رمز شعبتك',
  WRONG_PHONE: 'رقم الهاتف لا يطابق المسجّل مع رقمك الامتحاني في قائمة الأستاذ. تأكد من بيانات الدخول، أو راجع الأستاذ لتصحيحه',
  BOUND_OTHER: 'حسابك مرتبط لدى هذا الأستاذ بهاتف آخر سجّلت منه أول مرة. إذا كان هذا هاتفك نفسه فافتح الصفحة من المتصفح أو الأيقونة التي سجّلت منها، وإذا غيّرت هاتفك فاطلب من الأستاذ السماح بهاتف جديد',
  DEVICE_BOUND_OTHER: 'هذا الهاتف مرتبط بطالب آخر ({name}) لدى هذا الأستاذ. سجّل حضورك من هاتفك أنت',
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

/**
 * Is this student linked to another phone? In the hall network a phone has a separate id for each address of the
 * teacher's PC, so a link made through another address says nothing about this phone.
 */
const boundElsewhere = (st, ch, deviceId, host) => {
  const b = st.devices && st.devices[ch];
  return !!(b && b.id && b.id !== deviceId && (!b.host || !host || b.host === host));
};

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
   * The student a scan belongs to: the exam number and phone the student signed in with must match the list
   * of this lecture's section (a student listed without a phone is recognised by the exam number alone).
   */
  identify(session, { ch, deviceId, host, exam, phone }) {
    const td = this.td;
    const ek = examKey(exam);
    if (!ek) return { error: this.fail('LOGIN_REQUIRED') };
    const listed = td.studentsOf(session.sectionId);
    if (!listed.length) return { error: this.fail('EMPTY_SECTION') };
    const same = listed.filter((s) => s.studentNo && examKey(s.studentNo) === ek);
    if (!same.length) {
      const other = td.d.students.find((s) => s.studentNo && examKey(s.studentNo) === ek);
      if (other) return { error: this.fail('OTHER_SECTION', { section: sectionLabel(td.getSection(other.sectionId)) }) };
      return { error: this.fail('NOT_LISTED') };
    }
    const pk = phoneKey(phone);
    const student = same.find((s) => phoneKey(s.phone) && phoneKey(s.phone) === pk) || same.find((s) => !phoneKey(s.phone));
    if (!student) return { error: this.fail('WRONG_PHONE') };
    if (td.settings.deviceBinding && deviceId) {
      // a student in two sections of this teacher uses the same phone in both
      if (td.entriesOf(student).some((s) => boundElsewhere(s, ch, deviceId, host))) return { error: this.fail('BOUND_OTHER') };
      const other = td.otherOnDevice(ch, deviceId, student);
      if (other) return { error: this.fail('DEVICE_BOUND_OTHER', { name: other.name }) };
    }
    return { student };
  }

  mark(session, student, { status, method, reason, ch, deviceId, host, ip, now, bind }) {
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
      // or a hall router that shows every phone with one address. The teacher decides; the phone is not linked.
      const other = td.findRecordBy(session.id, 'ip', ip);
      if (other && other.studentId !== student.id) {
        const o = td.getStudent(other.studentId);
        status = 'pending';
        reason = `${SAME_IP}${o ? o.name : 'طالب آخر'}`;
        bind = false;
        if (prev && prev.status === 'pending') return { record: prev, already: true };
      }
    }
    const rec = { status, method, at: now, dev: deviceId || null, ch };
    if (ip) rec.ip = ip;
    if (status === 'pending' && reason) rec.reason = reason;
    td.setRecord(session.id, student.id, rec);
    if (bind && td.settings.deviceBinding && deviceId) td.bindDevice(student, ch, deviceId, now, host);
    this.onRecord({ sessionId: session.id, studentId: student.id, record: rec });
    return { record: rec, already: false };
  }

  success(session, student, record, already) {
    const result = already ? (record.status === 'pending' ? 'pending' : 'already') : record.status;
    return {
      ok: true,
      result,
      student: { id: student.id, name: student.name },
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
    const host = ch === 'lan' ? cleanText(b.host, 60) : '';
    const id = this.identify(session, { ch, deviceId, host, exam: cleanText(b.ex, 40), phone: cleanText(b.ph, 30) });
    if (id.error) return { ...id.error, ...ctx };
    const r = this.mark(session, id.student, { ...ev, ch, deviceId, host, ip, now, bind: true });
    if (r.error) return { ...r.error, ...ctx };
    // the student's phone keeps the account (no sign-out) once it is linked here
    const bound = this.td.settings.deviceBinding && id.student.devices?.[ch]?.id === deviceId;
    return { ...this.success(session, id.student, r.record, r.already), bound };
  }
}
