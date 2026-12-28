/*
 * بيانات الأستاذ: الشعب والطلاب والمحاضرات وسجلات الحضور.
 * تُخزَّن كوثائق منفصلة قابلة للمزامنة بين الهاتف والحاسوب والسحابة والخادم المحلي:
 *   acct        الإعدادات وبيانات الأستاذ
 *   sec:<id>    شعبة
 *   stu:<id>    طالب مع رمزه الشخصي
 *   ses:<id>    محاضرة مع سجلات حضورها
 * كل تعديل يحمل طابعاً زمنياً (u)، وعند التعارض يفوز الأحدث لكل وثيقة، ولكل طالب داخل سجل المحاضرة.
 */
import { randomId, randomHex, randomCode, cleanText, toInt, AppError, SECTION_LETTERS, stableStringify } from './util.js';
import { normalizeName, examKey, phoneKey, compact } from './arabic.js';
import { hmacSha256 } from './sha256.js';
import './absence.js';

export const { DEFAULT_RULES, PRESETS: RULE_PRESETS, LEVELS, sanitizeRules, savedRules, percentsOf, rulesFor, rulesText, judge, thresholds } = globalThis.HadirAbsence;

/**
 * What to do with a scan the phone saved offline and sent later:
 *  smart  - accept it if it arrives while the lecture is open (or just after it ends);
 *           later arrivals wait for the teacher's approval
 *  accept - accept whenever the timing is plausible
 *  review - always wait for the teacher's approval
 *  reject - never accept
 */
export const OFFLINE_POLICIES = ['smart', 'accept', 'review', 'reject'];

export const DEFAULT_SETTINGS = Object.freeze({
  rotateSeconds: 2, // QR changes every N seconds
  graceSeconds: 8, // how long after it left the screen a code still counts, when it reaches the server
  lateAfterMinutes: 0, // 0 = off; scans after N minutes are "late"
  allowWeb: true, // kept for backups of the desktop version
  webIpCheck: true, // local network: one student per IP address per lecture
  offlinePolicy: 'smart',
  offlineMaxHours: 72,
  offlineToleranceSeconds: 10,
  absence: DEFAULT_RULES, // when a student is warned, and when failed for absence (absence.js)
  inst: Object.freeze({}), // the university, college and department on the reports
});

/** What the reports print at the top; everything is optional. */
const INST_TEXT = { top: 90, university: 90, college: 90, department: 90, stage: 40, year: 30, term: 30, head: 80, registrar: 80 };
const LOGO_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
export const MAX_LOGO = 120000;

export function sanitizeInst(patch, base) {
  const out = {};
  const p = { ...(base || {}), ...(patch || {}) };
  for (const [k, max] of Object.entries(INST_TEXT)) {
    const v = cleanText(p[k], max);
    if (v) out[k] = v;
  }
  if (typeof p.logo === 'string' && p.logo.length <= MAX_LOGO && LOGO_RE.test(p.logo)) out.logo = p.logo;
  return out;
}

// Saved documents may come from an older page or another program: a value of the wrong kind counts as missing.
const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const when = (v) => (Number.isFinite(v) && v > 0 && v < 8.64e15 ? v : 0);

export const PRESENT = new Set(['present', 'late']);
export const STATUSES = new Set(['present', 'late', 'excused', 'absent', 'pending']);
const SHIFTS = new Set(['morning', 'evening']);
const STALE_RECORD = 5 * 60_000;
const SAME_LECTURE = 30 * 60_000;
const OLDEST_LECTURE = 400 * 86_400_000;

export function sanitizeSettings(patch, base) {
  const s = { ...base };
  const p = plain(patch) || {};
  if ('rotateSeconds' in p) s.rotateSeconds = toInt(p.rotateSeconds, 2, 1, 30);
  if ('graceSeconds' in p) s.graceSeconds = toInt(p.graceSeconds, 8, 2, 60);
  if ('lateAfterMinutes' in p) s.lateAfterMinutes = toInt(p.lateAfterMinutes, 0, 0, 240);
  if ('allowWeb' in p) s.allowWeb = !!p.allowWeb;
  if ('webIpCheck' in p) s.webIpCheck = !!p.webIpCheck;
  if ('offlinePolicy' in p) s.offlinePolicy = OFFLINE_POLICIES.includes(p.offlinePolicy) ? p.offlinePolicy : 'smart';
  if ('offlineMaxHours' in p) s.offlineMaxHours = toInt(p.offlineMaxHours, 72, 1, 24 * 30);
  if ('offlineToleranceSeconds' in p) s.offlineToleranceSeconds = toInt(p.offlineToleranceSeconds, 10, 5, 600);
  s.absence = sanitizeRules(p.absence, s.absence);
  s.inst = sanitizeInst(p.inst, s.inst);
  return s;
}

// ------------------------------------------------------------------ merging
export const docKind = (key) => (key === 'acct' ? 'acct' : String(key).slice(0, 3));

function pickLww(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const ua = when(a.u);
  const ub = when(b.u);
  if (ua !== ub) return ua > ub ? a : b;
  return stableStringify(a) >= stableStringify(b) ? a : b;
}

/** Combine two copies of the same document; the result does not depend on the order. */
export function mergeDoc(key, a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const kind = docKind(key);
  if (kind === 'acct') {
    const newer = (part, u) => (when(a[u]) !== when(b[u]) ? when(a[u]) > when(b[u]) : stableStringify(a[part]) >= stableStringify(b[part]));
    const s = newer('settings', 'su') ? a : b;
    const p = newer('profile', 'pu') ? a : b;
    return { settings: s.settings ?? null, su: when(s.su), profile: p.profile ?? null, pu: when(p.pu) };
  }
  const base = pickLww(a, b);
  if (a.del || b.del) return base;
  if (kind === 'stu') return withLatestCode(base, base === a ? b : a);
  if (kind !== 'ses') return base;
  const ra = plain(a.records) || {};
  const rb = plain(b.records) || {};
  const records = {};
  for (const id of new Set([...Object.keys(ra), ...Object.keys(rb)])) records[id] = pickLww(ra[id], rb[id]);
  return { ...base, records };
}

/**
 * The personal code is merged on its own: a new code stays when another device changed something else later, and a copy
 * from before the codes (an older page) does not remove it. `u` grows, so that older pages take the result too.
 */
function withLatestCode(base, other) {
  const newer = when(other.cu) > when(base.cu) || (when(other.cu) === when(base.cu) && !base.code);
  if (!newer || !other.code || (other.code === base.code && other.cu === base.cu)) return base;
  const { cu, ...rest } = base;
  return { ...rest, code: other.code, ...(other.cu ? { cu: other.cu } : {}), u: when(base.u) + 1 };
}

const liveRec = (r) => (r && r.status !== 'absent' ? r : null);

/**
 * One student entered twice by the teacher (in two sections): the same exam number and the same phone, or the
 * same name when a phone is missing. Lists numbered 1, 2, 3... in each section are different students.
 */
export function samePerson(a, b) {
  if (a.id === b.id) return true;
  const ek = examKey(a.studentNo);
  if (!ek || ek !== examKey(b.studentNo)) return false;
  const pa = phoneKey(a.phone);
  const pb = phoneKey(b.phone);
  return pa && pb ? pa === pb : normalizeName(a.name) === normalizeName(b.name);
}

// ------------------------------------------------------------------ personal codes
/** A code written by the teacher or the deanship: 4 to 20 characters without spaces, or '' when it cannot be one. */
export function cleanCode(v) {
  const c = compact(cleanText(v, 60));
  return c.length >= 4 && c.length <= 20 ? c : '';
}

/**
 * The first code of a student: 6 digits that only this teacher's devices can work out (`key`: the account's id). It comes
 * from the exam number and the name, so a student who is deleted and added again gets the code that was handed out.
 */
export function firstCode(key, st) {
  const ek = examKey(st.studentNo);
  const h = hmacSha256(String(key), `code:${ek ? `${ek}|${normalizeName(st.name)}` : st.id}`);
  return String(100000 + ((((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0) % 900000));
}

/** Of two entries of one student, does `a` hold the code to keep? The newest one, then the one listed first. */
function codeFirst(a, b) {
  if (!a.code !== !b.code) return !!a.code;
  if ((a.cu || 0) !== (b.cu || 0)) return (a.cu || 0) > (b.cu || 0);
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt;
  return a.id < b.id;
}

// ------------------------------------------------------------------ teacher data
export class TeacherData {
  /** codeKey: the id of the teacher's account, the same on every device. */
  constructor({ clock, codeKey } = {}) {
    this.clock = clock || (() => Date.now());
    this.codeKey = codeKey || '';
    this.d = {
      settings: { ...DEFAULT_SETTINGS },
      su: 0,
      profile: { displayName: '', subject: '' },
      pu: 0,
      sections: [],
      students: [],
      sessions: [],
      records: {},
      tombs: {},
    };
    this.deptRules = null; // {notice, first, final, fail, excused} set by the department
    this.touched = new Set();
    this.lastU = 0;
  }

  get settings() { return this.d.settings; }

  /** The absence rules of a section: the department's percentages when there are any, and the lectures planned for the section. */
  rulesOf(section) {
    return rulesFor(this.settings, this.deptRules, section?.planned);
  }

  now() { return this.clock(); }

  /** A timestamp that never goes backwards on this device. */
  stamp() {
    const t = Math.max(this.now(), this.lastU + 1);
    this.lastU = t;
    return t;
  }

  touch(key) { this.touched.add(key); }

  takeTouched() {
    const t = [...this.touched];
    this.touched.clear();
    return t;
  }

  tomb(key) {
    const id = key.slice(4);
    this.d.tombs[key] = { id, del: 1, u: this.stamp() };
    this.touch(key);
  }

  // ---------------------------------------------------------------- documents
  allKeys() {
    return [
      'acct',
      ...this.d.sections.map((s) => `sec:${s.id}`),
      ...this.d.students.map((s) => `stu:${s.id}`),
      ...this.d.sessions.map((s) => `ses:${s.id}`),
      ...Object.keys(this.d.tombs),
    ];
  }

  docData(key) {
    const d = this.d;
    if (key === 'acct') return { settings: { ...d.settings }, su: d.su, profile: { ...d.profile }, pu: d.pu };
    const id = key.slice(4);
    const kind = docKind(key);
    if (kind === 'sec') { const s = this.getSection(id); if (s) return { ...s }; }
    if (kind === 'stu') { const s = this.getStudent(id); if (s) return { ...s }; }
    if (kind === 'ses') {
      const s = this.getSession(id);
      if (s) return { ...s, records: { ...(d.records[id] || {}) } };
    }
    return d.tombs[key] ? { ...d.tombs[key] } : null;
  }

  applyDoc(key, data) {
    const d = this.d;
    if (typeof key !== 'string' || (data && !plain(data))) return; // not a document of this page
    if (key === 'acct') {
      if (!data) return;
      const saved = plain(data.settings) || {};
      d.settings = sanitizeSettings(saved, { ...DEFAULT_SETTINGS, ...saved, absence: savedRules(saved) });
      d.su = when(data.su);
      d.profile = { displayName: cleanText(data.profile?.displayName, 80), subject: cleanText(data.profile?.subject, 80) };
      d.pu = when(data.pu);
      this.lastU = Math.max(this.lastU, d.su, d.pu);
      return;
    }
    const id = key.slice(4);
    const kind = docKind(key);
    const list = kind === 'sec' ? 'sections' : kind === 'stu' ? 'students' : kind === 'ses' ? 'sessions' : null;
    if (!list) return;
    d[list] = d[list].filter((x) => x.id !== id);
    delete d.tombs[key];
    if (kind === 'ses') delete d.records[id];
    if (!data) return;
    this.lastU = Math.max(this.lastU, when(data.u), when(data.cu));
    if (data.del) {
      d.tombs[key] = { id, del: 1, u: when(data.u) };
      return;
    }
    if (kind === 'ses') {
      const { records, ...ses } = data;
      d.sessions.push({ ...ses, id });
      d.records[id] = { ...plain(records) };
      for (const r of Object.values(d.records[id])) this.lastU = Math.max(this.lastU, when(r?.u));
    } else {
      d[list].push({ ...data, id });
    }
  }

  // ---------------------------------------------------------------- profile & settings
  setProfile(p) {
    const displayName = cleanText(p.displayName, 80);
    const subject = cleanText(p.subject, 80);
    if (displayName.length < 2) throw new AppError('BAD_INPUT', 'اكتب اسم الأستاذ');
    if (!subject) throw new AppError('BAD_INPUT', 'اكتب اسم المادة');
    this.d.profile = { displayName, subject };
    this.d.pu = this.stamp();
    this.touch('acct');
    return this.d.profile;
  }

  updateSettings(patch) {
    this.d.settings = sanitizeSettings(patch, this.settings);
    this.d.su = this.stamp();
    this.touch('acct');
    return this.settings;
  }

  // ---------------------------------------------------------------- sections
  listSections() {
    const order = { morning: 0, evening: 1 };
    return [...this.d.sections].sort((a, b) => order[a.shift] - order[b.shift] || a.order - b.order);
  }

  getSection(id) {
    return this.d.sections.find((s) => s.id === id) || null;
  }

  _section(id) {
    const s = this.getSection(id);
    if (!s) throw new AppError('NO_SECTION', 'الشعبة غير موجودة');
    return s;
  }

  addSection(shift, name) {
    if (!SHIFTS.has(shift)) throw new AppError('BAD_INPUT', 'نوع الشعبة غير صحيح');
    const same = this.d.sections.filter((s) => s.shift === shift);
    let n = cleanText(name, 30);
    if (!n) {
      const used = new Set(same.map((s) => s.name));
      n = SECTION_LETTERS.find((l) => !used.has(l)) || String(same.length + 1);
    }
    if (same.some((s) => s.name === n)) throw new AppError('EXISTS', `توجد شعبة ${n} في هذا الدوام مسبقاً`);
    const order = same.reduce((m, s) => Math.max(m, s.order), -1) + 1;
    const sec = { id: randomId(10), shift, name: n, order, createdAt: this.now(), u: this.stamp() };
    this.d.sections.push(sec);
    this.touch(`sec:${sec.id}`);
    return sec;
  }

  renameSection(id, name) {
    const sec = this._section(id);
    const n = cleanText(name, 30);
    if (!n) throw new AppError('BAD_INPUT', 'اكتب اسم الشعبة');
    if (this.d.sections.some((s) => s.id !== id && s.shift === sec.shift && s.name === n)) {
      throw new AppError('EXISTS', `توجد شعبة ${n} في هذا الدوام مسبقاً`);
    }
    sec.name = n;
    sec.u = this.stamp();
    this.touch(`sec:${id}`);
    return sec;
  }

  /** Name, stage (المرحلة) and the lectures planned for this section; an empty number means the number of the account. */
  updateSection(id, patch) {
    if ('name' in patch) this.renameSection(id, patch.name);
    const sec = this._section(id);
    if ('stage' in patch) sec.stage = cleanText(patch.stage, 40) || undefined;
    if ('planned' in patch) sec.planned = toInt(patch.planned, 0, 0, 200) || undefined;
    if ('grp' in patch) Object.assign(sec, { grp: patch.grp || undefined, grpRev: patch.grp ? toInt(patch.grpRev, 0) : undefined });
    for (const k of ['stage', 'planned', 'grp', 'grpRev']) if (sec[k] === undefined) delete sec[k];
    sec.u = this.stamp();
    this.touch(`sec:${id}`);
    return sec;
  }

  sectionHasData(id) {
    return this.d.students.some((s) => s.sectionId === id) || this.d.sessions.some((s) => s.sectionId === id);
  }

  deleteSection(id) {
    this._section(id);
    if (this.liveSession()?.sectionId === id) throw new AppError('LIVE', 'أنهِ أخذ الحضور لهذه الشعبة أولاً');
    const removedSessions = this.d.sessions.filter((s) => s.sectionId === id).map((s) => s.id);
    const removedStudents = this.d.students.filter((s) => s.sectionId === id).map((s) => s.id);
    for (const sid of removedSessions) delete this.d.records[sid];
    this.d.sessions = this.d.sessions.filter((s) => s.sectionId !== id);
    this.d.students = this.d.students.filter((s) => s.sectionId !== id);
    this.d.sections = this.d.sections.filter((s) => s.id !== id);
    for (const sid of removedSessions) this.tomb(`ses:${sid}`);
    for (const sid of removedStudents) this.tomb(`stu:${sid}`);
    this.tomb(`sec:${id}`);
    return { removedSessions };
  }

  /** Make the number of morning/evening sections match; only empty sections are removed. */
  setSectionCounts(morning, evening) {
    const want = { morning: toInt(morning, 0, 0, 28), evening: toInt(evening, 0, 0, 28) };
    const blocked = [];
    for (const shift of ['morning', 'evening']) {
      let list = this.listSections().filter((s) => s.shift === shift);
      while (list.length < want[shift]) {
        this.addSection(shift);
        list = this.listSections().filter((s) => s.shift === shift);
      }
      for (let i = list.length - 1; i >= want[shift]; i--) {
        if (this.sectionHasData(list[i].id)) blocked.push(list[i].name);
        else this.deleteSection(list[i].id);
      }
    }
    return { blocked };
  }

  // ---------------------------------------------------------------- students
  getStudent(id) {
    return this.d.students.find((s) => s.id === id) || null;
  }

  studentsOf(sectionId) {
    return this.d.students.filter((s) => s.sectionId === sectionId).sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
  }

  /** The entries of the lists grouped by student: one entered in two sections is one student with one code. */
  people() {
    const byExam = new Map();
    const out = [];
    for (const s of this.d.students) {
      const k = examKey(s.studentNo);
      if (!k) { out.push([s]); continue; }
      const groups = byExam.get(k) || [];
      const same = groups.filter((g) => g.some((o) => samePerson(o, s)));
      byExam.set(k, [...groups.filter((g) => !same.includes(g)), [...same.flat(), s]]);
    }
    for (const groups of byExam.values()) out.push(...groups);
    return out;
  }

  /**
   * Every student gets a personal code, and one student has the same code in every section. The result depends on the
   * lists only, so two devices of the teacher that do this before they synchronise give the same codes.
   */
  ensureCodes() {
    let n = 0;
    for (const group of this.people()) {
      const from = group.reduce((m, s) => (codeFirst(s, m) ? s : m));
      const code = from.code || firstCode(this.codeKey, from);
      const cu = from.cu || 0;
      for (const s of group) {
        if (s.code === code && (s.cu || 0) === cu) continue;
        s.code = code;
        if (cu) s.cu = cu;
        s.u = (s.u || 0) + 1;
        this.lastU = Math.max(this.lastU, s.u);
        this.touch(`stu:${s.id}`);
        n++;
      }
    }
    return n;
  }

  /** A new code (lost, or known to somebody else): the old one stops working at once, on the phone it is used on too. */
  newCode(id) {
    const st = this.getStudent(id);
    if (!st) throw new AppError('NO_STUDENT', 'الطالب غير موجود');
    const code = randomCode();
    const cu = this.stamp();
    for (const s of this.people().find((g) => g.includes(st))) {
      Object.assign(s, { code, cu, u: this.stamp() });
      this.touch(`stu:${s.id}`);
    }
    return st;
  }

  /** The teacher printed or handed out the codes of this section. */
  codesGiven(sectionId) {
    const sec = this._section(sectionId);
    sec.codesAt = this.now();
    sec.u = this.stamp();
    this.touch(`sec:${sectionId}`);
    return sec;
  }

  /** The student of a section with this exam number (compared in its normal form). */
  studentByExam(sectionId, studentNo, exceptId = null) {
    const k = examKey(studentNo);
    if (!k) return null;
    return this.d.students.find((s) => s.sectionId === sectionId && s.id !== exceptId && s.studentNo && examKey(s.studentNo) === k) || null;
  }

  /**
   * Add students from the teacher's list or the deanship's file: [{name, studentNo, phone, code}].
   * A student already in the section (same exam number, or the same name without a different exam number)
   * is not added twice: the missing exam number or phone is filled in, so the file can be imported again.
   * `code` is for lists that come with a personal code; the others get one here.
   */
  addStudents(sectionId, items) {
    this._section(sectionId);
    let order = this.studentsOf(sectionId).reduce((m, s) => Math.max(m, s.order), -1) + 1;
    const added = [];
    const updated = [];
    const skipped = [];
    const now = this.now();
    for (const it of items || []) {
      const name = cleanText(it?.name, 120);
      if (name.length < 2 || !normalizeName(name)) continue;
      const studentNo = cleanText(it?.studentNo, 40);
      const phone = cleanText(it?.phone, 30);
      const code = cleanCode(it?.code);
      const norm = normalizeName(name);
      const same = (studentNo && this.studentByExam(sectionId, studentNo))
        || this.studentsOf(sectionId).find((s) => normalizeName(s.name) === norm && (!s.studentNo || !studentNo || examKey(s.studentNo) === examKey(studentNo)));
      if (same) {
        const patch = {};
        if (studentNo && !same.studentNo) patch.studentNo = studentNo;
        if (phone && phone !== same.phone) patch.phone = phone;
        if (code && examKey(code) !== examKey(same.code)) Object.assign(patch, { code, cu: this.stamp() });
        if (Object.keys(patch).length) {
          Object.assign(same, patch, { u: this.stamp() });
          this.touch(`stu:${same.id}`);
          updated.push(same);
        } else {
          skipped.push(name);
        }
        continue;
      }
      const st = {
        id: randomId(12),
        sectionId,
        name,
        studentNo,
        phone,
        notes: '',
        ...(code ? { code, cu: this.stamp() } : {}),
        order: order++,
        createdAt: now,
        u: this.stamp(),
      };
      this.d.students.push(st);
      this.touch(`stu:${st.id}`);
      added.push(st);
    }
    this.ensureCodes();
    return { added, updated, skipped };
  }

  updateStudent(id, patch) {
    const st = this.getStudent(id);
    if (!st) throw new AppError('NO_STUDENT', 'الطالب غير موجود');
    const sectionId = 'sectionId' in patch ? patch.sectionId : st.sectionId;
    if ('name' in patch) {
      const name = cleanText(patch.name, 120);
      if (name.length < 2) throw new AppError('BAD_INPUT', 'اكتب اسم الطالب');
      st.name = name;
    }
    const studentNo = 'studentNo' in patch ? cleanText(patch.studentNo, 40) : st.studentNo;
    const other = ('studentNo' in patch || sectionId !== st.sectionId) && this.studentByExam(sectionId, studentNo, st.id);
    if (other) throw new AppError('EXISTS', `الرقم الامتحاني ${studentNo} مسجّل للطالب ${other.name} في هذه الشعبة`);
    st.studentNo = studentNo || '';
    if ('phone' in patch) st.phone = cleanText(patch.phone, 30);
    if ('notes' in patch) st.notes = cleanText(patch.notes, 300);
    if (sectionId !== st.sectionId) {
      this._section(sectionId);
      st.sectionId = sectionId;
      st.order = this.studentsOf(sectionId).reduce((m, s) => Math.max(m, s.order), -1) + 1;
    }
    st.u = this.stamp();
    this.touch(`stu:${id}`);
    this.ensureCodes();
    return st;
  }

  deleteStudents(ids) {
    const set = new Set((ids || []).filter((id) => this.getStudent(id)));
    this.d.students = this.d.students.filter((s) => !set.has(s.id));
    for (const id of set) this.tomb(`stu:${id}`);
    return set.size;
  }

  // ---------------------------------------------------------------- sessions
  getSession(id) {
    return this.d.sessions.find((s) => s.id === id) || null;
  }

  _session(id) {
    const s = this.getSession(id);
    if (!s) throw new AppError('NO_SESSION', 'المحاضرة غير موجودة');
    return s;
  }

  liveSession() {
    return this.d.sessions.filter((s) => s.status === 'open').sort((a, b) => b.startedAt - a.startedAt)[0] || null;
  }

  sessionsOf(sectionId) {
    return this.d.sessions.filter((s) => s.sectionId === sectionId).sort((a, b) => b.startedAt - a.startedAt);
  }

  _touchSes(ses) {
    ses.u = this.stamp();
    this.touch(`ses:${ses.id}`);
  }

  startSession(sectionId, sessionId, now) {
    this._section(sectionId);
    const live = this.liveSession();
    if (live) throw new AppError('LIVE', 'يوجد أخذ حضور مفتوح لشعبة أخرى، أنهِه أولاً');
    const ses = {
      id: sessionId,
      sectionId,
      startedAt: now,
      endedAt: null,
      status: 'open',
      paused: false,
      rotateMs: this.settings.rotateSeconds * 1000,
      secret: randomHex(32),
      note: '',
    };
    this.d.sessions.push(ses);
    this.d.records[ses.id] = {};
    this._touchSes(ses);
    return ses;
  }

  /** A lecture whose attendance was taken on paper: `at` is when it was held, and everybody is `status` to begin with. */
  addSession(sectionId, sessionId, { at, note, status }, now) {
    this._section(sectionId);
    const startedAt = Math.round(Number(at));
    if (!(startedAt > now - OLDEST_LECTURE)) throw new AppError('BAD_INPUT', 'اكتب تاريخ المحاضرة ووقتها');
    if (startedAt > now) throw new AppError('BAD_INPUT', 'هذا الوقت لم يأتِ بعد، تأكد من التاريخ والوقت');
    if (this.sessionsOf(sectionId).some((s) => Math.abs(s.startedAt - startedAt) < SAME_LECTURE)) throw new AppError('BAD_INPUT', 'لهذه الشعبة محاضرة مسجّلة في هذا الوقت، افتحها من القائمة وعدّلها');
    const ses = {
      id: sessionId,
      sectionId,
      startedAt,
      endedAt: startedAt,
      enteredAt: now,
      status: 'closed',
      paused: false,
      rotateMs: this.settings.rotateSeconds * 1000,
      secret: randomHex(32),
      note: cleanText(note, 200),
    };
    this.d.sessions.push(ses);
    this.d.records[ses.id] = {};
    this._touchSes(ses);
    if (status === 'present') for (const st of this.studentsOf(sectionId)) this.markManual(ses.id, st.id, status, now);
    return ses;
  }

  endSession(id, now) {
    const ses = this._session(id);
    if (ses.status === 'open') {
      ses.status = 'closed';
      ses.paused = false;
      ses.endedAt = now;
      this._touchSes(ses);
    }
    return ses;
  }

  reopenSession(id) {
    const ses = this._session(id);
    if (ses.enteredAt) throw new AppError('BAD_INPUT', 'هذه المحاضرة أُدخلت من ورقة، عدّل حالات الطلاب من قائمتها');
    const live = this.liveSession();
    if (live && live.id !== id) throw new AppError('LIVE', 'يوجد أخذ حضور مفتوح لشعبة أخرى، أنهِه أولاً');
    ses.status = 'open';
    ses.paused = false;
    ses.endedAt = null;
    this._touchSes(ses);
    return ses;
  }

  setPaused(id, paused) {
    const ses = this._session(id);
    ses.paused = !!paused;
    this._touchSes(ses);
    return ses;
  }

  setSessionNote(id, note) {
    const ses = this._session(id);
    ses.note = cleanText(note, 200);
    this._touchSes(ses);
    return ses;
  }

  deleteSession(id) {
    this._session(id);
    this.d.sessions = this.d.sessions.filter((s) => s.id !== id);
    delete this.d.records[id];
    this.tomb(`ses:${id}`);
  }

  lastActivity(ses) {
    const recs = Object.values(this.d.records[ses.id] || {});
    return recs.reduce((m, r) => Math.max(m, r?.at || 0), ses.startedAt);
  }

  /** Close lectures left open (closed tab, flat battery) once nothing happened for a while. */
  closeStaleSessions(now, idleMs = 0) {
    let n = 0;
    for (const ses of this.d.sessions) {
      if (ses.status !== 'open') continue;
      const last = this.lastActivity(ses);
      if (now - last < idleMs) continue;
      ses.status = 'closed';
      ses.paused = false;
      ses.endedAt = Math.max(ses.startedAt, Math.min(now, last + STALE_RECORD));
      this._touchSes(ses);
      n++;
    }
    return n;
  }

  // ---------------------------------------------------------------- records
  recordsOf(sessionId) {
    if (!this.d.records[sessionId]) this.d.records[sessionId] = {};
    return this.d.records[sessionId];
  }

  /** The record of a student, or null when absent (an 'absent' entry only remembers a removal). */
  getRecord(sessionId, studentId) {
    return liveRec(this.d.records[sessionId]?.[studentId]);
  }

  setRecord(sessionId, studentId, rec) {
    rec.u = this.stamp();
    this.recordsOf(sessionId)[studentId] = rec;
    this.touch(`ses:${sessionId}`);
    return rec;
  }

  removeRecord(sessionId, studentId) {
    if (!this.getRecord(sessionId, studentId)) return;
    this.recordsOf(sessionId)[studentId] = { status: 'absent', at: this.now(), method: 'manual', u: this.stamp() };
    this.touch(`ses:${sessionId}`);
  }

  /** Teacher sets a status by hand. 'absent' just removes the record. */
  markManual(sessionId, studentId, status, now) {
    this._session(sessionId);
    const st = this.getStudent(studentId);
    if (!st) throw new AppError('NO_STUDENT', 'الطالب غير موجود');
    if (!STATUSES.has(status) || status === 'pending') throw new AppError('BAD_INPUT', 'حالة غير صحيحة');
    if (status === 'absent') {
      this.removeRecord(sessionId, studentId);
      return null;
    }
    const prev = this.getRecord(sessionId, studentId);
    const rec = { ...(prev || {}), status, at: prev?.at || now, method: prev && prev.method !== 'manual' ? prev.method : 'manual', editedAt: now };
    if (prev?.status === 'pending') delete rec.reason;
    return this.setRecord(sessionId, studentId, rec);
  }

  findRecordBy(sessionId, field, value) {
    if (!value) return null;
    const recs = this.d.records[sessionId] || {};
    for (const [studentId, r] of Object.entries(recs)) if (liveRec(r) && r[field] === value) return { studentId, record: r };
    return null;
  }

  // ---------------------------------------------------------------- stats
  /**
   * What a student is in a lecture, or null when the lecture does not count: a student who joined the list after it is not
   * absent from it, unless the teacher marked something by hand. A lecture from paper counts for the list it was entered with.
   */
  markOf(ses, st) {
    const rec = this.getRecord(ses.id, st.id);
    if (rec) return rec.status;
    return st.createdAt > (ses.enteredAt || ses.endedAt || (ses.status === 'open' ? this.now() : ses.startedAt)) ? null : 'absent';
  }

  /** Per-student counters over the closed sessions of a section. */
  studentStats(sectionId) {
    const sessions = this.sessionsOf(sectionId).filter((s) => s.status === 'closed');
    const rules = this.rulesOf(this.getSection(sectionId));
    const out = {};
    for (const st of this.studentsOf(sectionId)) {
      const c = { present: 0, late: 0, excused: 0, absent: 0, pending: 0, total: 0 };
      for (const ses of sessions) {
        const status = this.markOf(ses, st);
        if (!status) continue;
        c.total++;
        c[status] = (c[status] || 0) + 1;
      }
      const j = judge({ held: c.total, absent: c.absent + c.pending, excused: c.excused }, rules);
      c.missed = c.absent + c.pending; // without an excuse, as far as the teacher has decided
      c.attendancePct = c.total ? Math.round(((c.present + c.late) / c.total) * 100) : null;
      c.absencePct = j.pct;
      c.allAbsencePct = j.allPct;
      c.byExcuse = !!j.byExcuse;
      c.base = j.base;
      c.left = j.left;
      c.level = j.level;
      out[st.id] = c;
    }
    return out;
  }

  sessionCounts(ses) {
    const c = { total: 0, present: 0, late: 0, excused: 0, pending: 0, absent: 0 };
    for (const st of this.studentsOf(ses.sectionId)) {
      const status = this.markOf(ses, st);
      if (!status) continue;
      c.total++;
      c[status] = (c[status] || 0) + 1;
    }
    return c;
  }

  sectionSummary(sectionId) {
    const students = this.studentsOf(sectionId);
    const sessions = this.sessionsOf(sectionId);
    const closed = sessions.filter((s) => s.status === 'closed');
    let sum = 0;
    let n = 0;
    for (const ses of closed) {
      const c = this.sessionCounts(ses);
      if (c.total) { sum += (c.present + c.late) / c.total; n++; }
    }
    const stats = this.studentStats(sectionId);
    const levels = Object.values(stats).reduce((m, c) => { m[c.level] = (m[c.level] || 0) + 1; return m; }, {});
    return {
      students: students.length,
      sessions: closed.length,
      avgAttendance: n ? Math.round((sum / n) * 100) : null,
      lastSessionAt: sessions[0]?.startedAt || null,
      levels,
      warn: (levels.notice || 0) + (levels.first || 0) + (levels.final || 0),
      fail: levels.fail || 0,
      live: sessions.some((s) => s.status === 'open'),
    };
  }

  // ---------------------------------------------------------------- backup
  exportData() {
    const d = this.d;
    return {
      settings: { ...d.settings },
      sections: d.sections.map((s) => ({ ...s })),
      students: d.students.map((s) => ({ ...s })),
      sessions: d.sessions.map((s) => ({ ...s })),
      records: Object.fromEntries(Object.entries(d.records).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).filter(([, r]) => liveRec(r)))])),
    };
  }

  /** Replace everything with a backup (from this website or from the desktop app). */
  replaceAll(data) {
    const old = this.allKeys().filter((k) => k !== 'acct' && !this.d.tombs[k]);
    const keep = new Set();
    const now = this.now();
    const sections = (data.sections || []).filter((s) => s && s.id && SHIFTS.has(s.shift));
    const secIds = new Set(sections.map((s) => s.id));
    this.d.sections = sections.map((s, i) => ({
      id: String(s.id), shift: s.shift, name: cleanText(s.name, 30) || SECTION_LETTERS[i % 28], order: toInt(s.order, i), createdAt: toInt(s.createdAt, now),
      ...(s.codesAt ? { codesAt: toInt(s.codesAt, now) } : {}), ...(cleanText(s.stage, 40) ? { stage: cleanText(s.stage, 40) } : {}),
      ...(toInt(s.planned, 0, 0, 200) ? { planned: toInt(s.planned, 0, 0, 200) } : {}), u: this.stamp(),
    }));
    this.d.students = (data.students || []).filter((s) => s && s.id && secIds.has(s.sectionId) && cleanText(s.name, 120).length >= 2).map((s, i) => ({
      id: String(s.id), sectionId: s.sectionId, name: cleanText(s.name, 120), studentNo: cleanText(s.studentNo, 40), phone: cleanText(s.phone, 30), notes: cleanText(s.notes, 300),
      ...(cleanCode(s.code) ? { code: cleanCode(s.code), cu: this.stamp() } : {}),
      order: toInt(s.order, i), createdAt: toInt(s.createdAt, now), u: this.stamp(),
    }));
    this.ensureCodes();
    const stuIds = new Set(this.d.students.map((s) => s.id));
    this.d.sessions = [];
    this.d.records = {};
    for (const s of data.sessions || []) {
      if (!s || !s.id || !secIds.has(s.sectionId)) continue;
      const startedAt = toInt(s.startedAt, now);
      this.d.sessions.push({
        id: String(s.id), sectionId: s.sectionId, startedAt, endedAt: s.endedAt ? toInt(s.endedAt, startedAt) : startedAt + 60_000, ...(s.enteredAt ? { enteredAt: toInt(s.enteredAt, now) } : {}),
        status: 'closed', paused: false, rotateMs: toInt(s.rotateMs, 2000, 1000, 30000), secret: /^[0-9a-f]{64}$/.test(s.secret || '') ? s.secret : randomHex(32), note: cleanText(s.note, 200), u: this.stamp(),
      });
      const recs = {};
      for (const [stid, r] of Object.entries((data.records || {})[s.id] || {})) {
        if (!stuIds.has(stid) || !r || !STATUSES.has(r.status) || r.status === 'absent') continue;
        recs[stid] = { ...r, u: this.stamp() };
      }
      this.d.records[s.id] = recs;
    }
    if (data.settings) this.updateSettings({ ...data.settings, absence: savedRules(data.settings) });
    for (const k of this.allKeys()) { keep.add(k); this.touch(k); }
    for (const k of old) if (!keep.has(k)) this.tomb(k);
  }
}
