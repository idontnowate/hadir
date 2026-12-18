/*
 * قواعد تسجيل الحضور: حداثة الرمز، سياسة التسجيل بدون اتصال، مطابقة الاسم،
 * ربط كل طالب بهاتف واحد، وطالب واحد لكل هاتف في المحاضرة.
 * تعمل داخل متصفح الأستاذ: الخادم (السحابي أو المحلي) يستلم المسح فقط، والأستاذ يقرر.
 */
import { verifyToken, stepAt, stepStart, sign, safeEqual } from './tokens.js';
import { matchStudent } from './arabic.js';
import { cleanText, sectionLabel } from './util.js';
import { utf8, b64url } from './sha256.js';
import { PRESENT } from './model.js';

export const MESSAGES = {
  BAD_REQUEST: 'طلب غير صالح',
  INVALID: 'رمز غير صالح. امسح الرمز الظاهر على شاشة الأستاذ',
  UNKNOWN_SESSION: 'هذا الرمز لا يخص أي محاضرة لدى الأستاذ',
  EXPIRED: 'انتهت صلاحية الرمز لأنه يتغير كل بضع ثوانٍ. امسح الرمز الظاهر على الشاشة الآن',
  CLOSED: 'انتهى وقت تسجيل الحضور لهذه المحاضرة',
  PAUSED: 'تسجيل الحضور متوقف مؤقتاً من قبل الأستاذ',
  BOUND_OTHER: 'هذا الاسم مسجّل على هاتف آخر. راجع الأستاذ لإلغاء ربط الهاتف القديم',
  DEVICE_BOUND_OTHER: 'هذا الهاتف مرتبط باسم طالب آخر ({name})',
  NOT_IN_SECTION: 'هذا الهاتف مسجّل باسم {name} في {section}، وليس في هذه الشعبة',
  DEVICE_USED: 'تم تسجيل طالب آخر من هذا الهاتف في هذه المحاضرة',
  IP_USED: 'تم تسجيل طالب آخر من هذا الجهاز في هذه المحاضرة',
  OFFLINE_REJECTED: 'الأستاذ لا يقبل التسجيل بدون اتصال. يجب أن يكون هاتفك متصلاً لحظة المسح',
  OFFLINE_TOO_OLD: 'مضى وقت طويل على هذا التسجيل غير المتصل ولم يعد مقبولاً',
  TICKET_EXPIRED: 'انتهت مهلة اختيار الاسم. امسح رمز الحضور مرة أخرى',
  NO_STUDENT: 'الاسم المختار غير موجود في هذه الشعبة',
  SELECT: 'لم يتم التعرف على اسمك تلقائياً. اختر اسمك من قائمة الشعبة',
  EMPTY_SECTION: 'لا توجد أسماء في هذه الشعبة بعد. راجع الأستاذ',
  TOO_MANY_TRIES: 'محاولات كثيرة. امسح رمز الحضور مرة أخرى',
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

const ONLINE_TICKET_MS = 3 * 60_000;
// "smart" offline policy: scans that reach the server this long after the lecture ended need approval.
const SMART_AFTER_END_MS = 3 * 60_000;
// A scan sent late was already checked when it arrived, so choosing a name may take a while.
const OFFLINE_TICKET_MS = 24 * 3_600_000;
const MAX_TRIES = 8;

function b64urlText(s) { return b64url(utf8(s)); }
function fromB64urlText(s) {
  const bin = atob(String(s).replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

const boundElsewhere = (st, ch, deviceId) => {
  const b = st.devices && st.devices[ch];
  return !!(b && b.id && b.id !== deviceId);
};

export class Evaluator {
  /** td: TeacherData; onRecord({sessionId, studentId, record}) is called for every new mark. */
  constructor({ td, onRecord }) {
    this.td = td;
    this.onRecord = onRecord || (() => {});
    this.tries = new Map();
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

  identify(session, { ch, deviceId, name, studentNo, hint }) {
    const td = this.td;
    const binding = td.settings.deviceBinding;
    if (deviceId) {
      const bound = td.findStudentByDevice(ch, deviceId);
      if (bound && bound.sectionId === session.sectionId) return { student: bound };
      if (bound && binding) {
        return { error: this.fail('NOT_IN_SECTION', { name: bound.name, section: sectionLabel(td.getSection(bound.sectionId)) }) };
      }
    }
    const students = td.studentsOf(session.sectionId);
    if (!students.length) return { error: this.fail('EMPTY_SECTION') };
    if (hint) {
      // the name this phone chose last time
      const st = students.find((x) => x.id === hint);
      if (st && !(binding && boundElsewhere(st, ch, deviceId))) return { student: st };
    }
    const m = matchStudent({ name, studentNo }, students);
    if (m.match) {
      if (binding && boundElsewhere(m.match, ch, deviceId)) return { error: this.fail('BOUND_OTHER') };
      return { student: m.match };
    }
    return { select: true, suggestions: m.suggestions };
  }

  mark(session, student, { status, method, reason, ch, deviceId, ip, now, bind }) {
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
    if (bind && td.settings.deviceBinding && deviceId) td.bindDevice(student, ch, deviceId, now);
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

  selectResponse(session, { ch, deviceId, ev, suggestions, ttl, now }) {
    const payload = b64urlText(JSON.stringify({ s: session.id, d: deviceId || '', c: ch, st: ev.status, m: ev.method, r: ev.reason || '', x: now + ttl }));
    const ticket = `${payload}.${sign(session.secret, `tk.${payload}`, 16)}`;
    const binding = this.td.settings.deviceBinding;
    const roster = this.td
      .studentsOf(session.sectionId)
      .map((s) => ({ id: s.id, name: s.name, taken: !!(binding && boundElsewhere(s, ch, deviceId)) }));
    return { ...this.fail('SELECT'), ticket, roster, suggestions: suggestions || [], ...this.context(session) };
  }

  useTicket(ticket, { deviceId, ch, now }) {
    const parts = typeof ticket === 'string' ? ticket.split('.') : [];
    if (parts.length !== 2) return { error: this.fail('TICKET_EXPIRED') };
    let t;
    try { t = JSON.parse(fromB64urlText(parts[0])); } catch { return { error: this.fail('TICKET_EXPIRED') }; }
    const session = t && this.td.getSession(String(t.s || ''));
    if (!session) return { error: this.fail('UNKNOWN_SESSION') };
    if (!safeEqual(sign(session.secret, `tk.${parts[0]}`, 16), parts[1])) return { error: this.fail('TICKET_EXPIRED') };
    if (!(t.x >= now) || !deviceId || t.d !== deviceId || t.c !== ch) return { error: this.fail('TICKET_EXPIRED') };
    const n = (this.tries.get(parts[1]) || 0) + 1;
    this.tries.set(parts[1], n);
    if (this.tries.size > 5000) this.tries.clear();
    if (n > MAX_TRIES) return { error: this.fail('TOO_MANY_TRIES') };
    return { session, ticket: t };
  }

  // ------------------------------------------------------------ inbox items
  /** item: {kind, sid, body, ch, ip, receivedAt}. Returns what the student's phone should show. */
  handle(item) {
    const now = Number(item.receivedAt) || this.td.now();
    const ch = item.ch === 'lan' ? 'lan' : 'web';
    if (item.kind === 'claim') return this.claim(item.body || {}, ch, item.ip || null, now);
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
    const id = this.identify(session, { ch, deviceId, name: cleanText(b.name, 120), studentNo: cleanText(b.studentNo, 40), hint: cleanText(b.hint, 20) });
    if (id.error) return { ...id.error, ...ctx };
    if (id.select) {
      return this.selectResponse(session, { ch, deviceId, ev, suggestions: id.suggestions, ttl: ev.method === 'offline' ? OFFLINE_TICKET_MS : ONLINE_TICKET_MS, now });
    }
    const r = this.mark(session, id.student, { ...ev, ch, deviceId, ip, now, bind: true });
    if (r.error) return { ...r.error, ...ctx };
    return this.success(session, id.student, r.record, r.already);
  }

  claim(b, ch, ip, now) {
    const deviceId = cleanText(b.dev, 64);
    const use = this.useTicket(b.ticket, { deviceId, ch, now });
    if (use.error) return use.error;
    const { session, ticket: t } = use;
    const ctx = this.context(session);
    const td = this.td;
    const student = td.getStudent(String(b.studentId || ''));
    if (!student || student.sectionId !== session.sectionId) return { ...this.fail('NO_STUDENT'), ...ctx };
    if (td.settings.deviceBinding) {
      if (boundElsewhere(student, ch, deviceId)) return { ...this.fail('BOUND_OTHER'), ...ctx };
      const bound = td.findStudentByDevice(ch, deviceId);
      if (bound && bound.id !== student.id) return { ...this.fail('DEVICE_BOUND_OTHER', { name: bound.name }), ...ctx };
    }
    const r = this.mark(session, student, { status: t.st, method: t.m, reason: t.r || null, ch, deviceId, ip, now, bind: true });
    if (r.error) return { ...r.error, ...ctx };
    return this.success(session, student, r.record, r.already);
  }
}
