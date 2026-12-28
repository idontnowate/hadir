/*
 * القسم: حضور مواد كل الأساتذة في مكان واحد، والطلبة عبر موادهم، والقوائم الرسمية.
 * يستعمل نفس حسابات صفحة الأستاذ (TeacherData) لكل أستاذ، فلا يختلف رقم عند القسم عنه عند الأستاذ.
 */
import { TeacherData, LEVELS, cleanCode, docKind } from './model.js';
import { examKey, normalizeName, phoneKey } from './arabic.js';
import { randomCode, randomId, cleanText, sectionLabel, AppError, SECTION_LETTERS } from './util.js';

/** A document of somebody else, with the kind of value the pages expect in every field they show. */
function tidy(key, x) {
  const text = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
  const time = (v) => (Number.isFinite(v) && Math.abs(v) < 8.64e15 ? v : 0);
  const kind = docKind(key);
  if (kind === 'sec') return { ...x, name: text(x.name), stage: text(x.stage), shift: x.shift === 'evening' ? 'evening' : 'morning' };
  if (kind === 'stu') return { ...x, name: text(x.name) || '—', studentNo: text(x.studentNo), phone: text(x.phone) };
  if (kind === 'ses') return { ...x, startedAt: time(x.startedAt), endedAt: time(x.endedAt) || null, enteredAt: time(x.enteredAt) || undefined };
  return x;
}

const emptyLevels = () => ({ none: 0, ok: 0, notice: 0, first: 0, final: 0, fail: 0 });
const pct = (part, all) => (all ? Math.round((part * 1000) / all) / 10 : null);

/** Saturday 00:00 of the week of `t`: Friday is the day off of the morning and of the evening studies. */
export function weekStart(t) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 1) % 7));
  return d.getTime();
}

/** Attendance by week of closed lectures: [{start, sessions, morning: {here, all}, evening, here, all, pct}], without gaps. */
export function byWeek(rows) {
  const weeks = new Map();
  for (const r of rows) {
    const start = weekStart(r.at);
    let w = weeks.get(start);
    if (!w) weeks.set(start, w = { start, sessions: 0, here: 0, all: 0, morning: { here: 0, all: 0 }, evening: { here: 0, all: 0 } });
    w.sessions++;
    for (const x of [w, w[r.shift]]) { x.here += r.here; x.all += r.all; }
  }
  const out = [...weeks.values()].sort((a, b) => a.start - b.start);
  for (let i = 1; i < out.length && out.length < 60; i++) {
    const next = weekStart(out[i - 1].start + 8 * 86400000);
    if (out[i].start > next) out.splice(i, 0, { start: next, sessions: 0, here: 0, all: 0, morning: { here: 0, all: 0 }, evening: { here: 0, all: 0 } });
  }
  for (const w of out) for (const x of [w, w.morning, w.evening]) x.pct = pct(x.here, x.all);
  return out;
}

/** The closed lectures of a teacher, as rows for byWeek and for the lists of lectures. */
export function lectureRows(td) {
  const out = [];
  for (const ses of td.d.sessions) {
    const sec = td.getSection(ses.sectionId);
    if (!sec) continue;
    const c = td.sessionCounts(ses);
    out.push({ id: ses.id, at: ses.startedAt, status: ses.status, shift: sec.shift, sectionId: sec.id, section: sectionLabel(sec), stage: sec.stage || '', here: c.present + c.late, all: c.total, excused: c.excused });
  }
  return out;
}

export class DeptData {
  constructor({ clock } = {}) {
    this.clock = clock || Date.now;
    this.teachers = new Map(); // account id -> { td, view }
    this.rules = null;
  }

  /** Documents of the teachers, as dept_pull gives them. */
  apply(docs) {
    for (const d of docs) {
      if (!d.data) continue;
      let t = this.teachers.get(d.acc);
      if (!t) {
        this.teachers.set(d.acc, t = { td: new TeacherData({ clock: this.clock }), view: null });
        t.td.deptRules = this.rules;
      }
      // a document some other program wrote badly must not close the page of the whole department
      try { t.td.applyDoc(d.key, tidy(d.key, d.data)); } catch (e) { console.warn('document', d.acc, d.key, e); }
      t.view = null;
    }
  }

  setRules(rules) {
    if (JSON.stringify(rules || null) === JSON.stringify(this.rules)) return;
    this.rules = rules || null;
    for (const t of this.teachers.values()) { t.td.deptRules = this.rules; t.view = null; }
  }

  forget(acc) { this.teachers.delete(acc); }

  /** Everything about one teacher that the pages of the department show. */
  teacherView(acc) {
    const t = this.teachers.get(acc);
    if (!t) return null;
    if (t.view) return t.view;
    const { td } = t;
    const lectures = lectureRows(td);
    const closed = lectures.filter((l) => l.status === 'closed');
    const sections = td.listSections().map((sec) => {
      const stats = td.studentStats(sec.id);
      const students = td.studentsOf(sec.id);
      const levels = emptyLevels();
      for (const st of students) levels[stats[st.id].level]++;
      const own = closed.filter((l) => l.sectionId === sec.id);
      const sum = own.reduce((m, l) => ({ here: m.here + l.here, all: m.all + l.all }), { here: 0, all: 0 });
      return { id: sec.id, label: sectionLabel(sec), name: sec.name, shift: sec.shift, stage: sec.stage || '', grp: sec.grp || null, students, stats, levels,
        count: students.length, sessions: own.length, ...sum, pct: pct(sum.here, sum.all), lastAt: own.reduce((m, l) => Math.max(m, l.at), 0) || null, rules: td.rulesOf(sec) };
    });
    const levels = emptyLevels();
    for (const s of sections) for (const k of Object.keys(levels)) levels[k] += s.levels[k];
    const here = sections.reduce((n, s) => n + s.here, 0);
    const all = sections.reduce((n, s) => n + s.all, 0);
    t.view = { sections, lectures, levels, students: sections.reduce((n, s) => n + s.count, 0), sessions: closed.length, here, all, pct: pct(here, all),
      lastAt: closed.reduce((m, l) => Math.max(m, l.at), 0) || null };
    return t.view;
  }

  /** The department today: totals, teachers, sections, students across their subjects, weeks and the last lectures. */
  overview(members) {
    const now = this.clock();
    const teachers = [];
    const sections = [];
    const students = new Map();
    const lectures = [];
    const totals = { teachers: 0, sections: 0, students: 0, sessions: 0, here: 0, all: 0, today: 0, live: 0 };
    const day = new Date(now).setHours(0, 0, 0, 0);
    for (const m of members) {
      if (m.role === 'pending') continue;
      const v = this.teacherView(m.id);
      const who = { acc: m.id, teacher: m.name, subject: m.subject };
      const p = this.teachers.get(m.id)?.td.d.profile;
      if (p?.displayName) Object.assign(who, { teacher: p.displayName, subject: p.subject || m.subject });
      teachers.push({ ...who, role: m.role, sections: v ? v.sections.length : 0, students: v ? v.students : 0, sessions: v ? v.sessions : 0, pct: v ? v.pct : null, lastAt: v ? v.lastAt : null, levels: v ? v.levels : emptyLevels() });
      if (!v) continue;
      if (v.sections.length) totals.teachers++;
      totals.sections += v.sections.length;
      totals.sessions += v.sessions;
      totals.here += v.here;
      totals.all += v.all;
      for (const l of v.lectures) {
        lectures.push({ ...l, ...who });
        if (l.at >= day) totals.today++;
        if (l.status === 'open' && now - l.at < 6 * 3600000) totals.live++;
      }
      for (const sec of v.sections) {
        const { students: list, stats, ...row } = sec;
        sections.push({ ...row, ...who });
        for (const st of list) {
          const key = examKey(st.studentNo) || `name:${normalizeName(st.name)}`;
          let x = students.get(key);
          if (!x) students.set(key, x = { key, name: st.name, studentNo: st.studentNo || '', phone: '', stage: '', shift: sec.shift, items: [], rank: 0, level: 'none' });
          if (!x.phone && st.phone) x.phone = st.phone;
          if (!x.stage && sec.stage) x.stage = sec.stage;
          const c = stats[st.id];
          x.items.push({ ...who, id: st.id, sectionId: sec.id, section: sec.label, stage: sec.stage, rules: sec.rules, stats: c });
          if (LEVELS[c.level].rank > x.rank) Object.assign(x, { rank: LEVELS[c.level].rank, level: c.level });
        }
      }
    }
    const people = [...students.values()];
    const levels = emptyLevels();
    for (const x of people) {
      levels[x.level]++;
      x.missed = x.items.reduce((n, i) => n + i.stats.missed, 0);
      x.held = x.items.reduce((n, i) => n + i.stats.total, 0);
      x.pct = pct(x.items.reduce((n, i) => n + i.stats.present + i.stats.late, 0), x.held);
      x.items.sort((a, b) => LEVELS[b.stats.level].rank - LEVELS[a.stats.level].rank || b.stats.absencePct - a.stats.absencePct);
    }
    people.sort((a, b) => b.rank - a.rank || (b.items[0].stats.absencePct - a.items[0].stats.absencePct) || a.name.localeCompare(b.name, 'ar'));
    totals.students = people.length;
    totals.pct = pct(totals.here, totals.all);
    lectures.sort((a, b) => b.at - a.at);
    return { totals, levels, teachers, sections, students: people, weeks: byWeek(lectures.filter((l) => l.status === 'closed')), lectures: lectures.slice(0, 60) };
  }
}

// ------------------------------------------------------------------ official lists
const same = (a, b) => {
  const [x, y] = [examKey(a.studentNo), examKey(b.studentNo)];
  return x && y ? x === y : normalizeName(a.name) === normalizeName(b.name);
};

/**
 * An official list after an upload: the students of the file, with the id and the personal code they had, in this list or
 * in another one of the department. keepOthers: students who are not in the file stay.
 */
export function mergeOfficial({ list, all = [], items, keepOthers = false, now = Date.now() }) {
  const stage = cleanText(list.stage, 40);
  const shift = list.shift === 'evening' ? 'evening' : 'morning';
  const name = cleanText(list.name, 30);
  if (!name) throw new AppError('BAD_INPUT', 'اكتب اسم الشعبة');
  const twin = all.find((g) => g.id !== list.id && g.stage === stage && g.shift === shift && g.name === name);
  if (twin) throw new AppError('EXISTS', `قائمة ${stage ? `${stage}، ` : ''}${sectionLabel(twin)} موجودة مسبقاً`);
  const before = list.students || [];
  const known = [...before, ...all.filter((g) => g.id !== list.id).flatMap((g) => g.students || [])];
  const students = [];
  const count = { added: 0, changed: 0, removed: 0, same: 0 };
  for (const it of items || []) {
    const row = { name: cleanText(it?.name, 120), studentNo: cleanText(it?.studentNo, 40), phone: cleanText(it?.phone, 30), code: cleanCode(it?.code) };
    if (row.name.length < 2 || !normalizeName(row.name) || students.some((s) => same(s, row))) continue;
    const old = known.find((s) => same(s, row));
    const next = { id: old?.id || randomId(12), name: row.name, studentNo: row.studentNo || old?.studentNo || '', phone: row.phone || old?.phone || '', code: row.code || old?.code || randomCode() };
    if (!before.includes(old)) count.added++;
    else if (['name', 'studentNo', 'phone', 'code'].some((k) => (old[k] || '') !== next[k])) count.changed++;
    else count.same++;
    students.push(next);
  }
  const gone = before.filter((s) => !students.some((x) => x.id === s.id));
  if (keepOthers) students.push(...gone);
  else count.removed = gone.length;
  return { list: { id: list.id || randomId(12), stage, shift, name, students, u: Math.max(now, (list.u || 0) + 1) }, count };
}

/** What changed between an official list and the section a teacher took from it. */
export function listDiff(list, students) {
  const out = { added: [], changed: [], removed: [], same: 0 };
  const found = new Set();
  for (const o of list.students || []) {
    const st = students.find((s) => !found.has(s.id) && same(s, o));
    if (!st) { out.added.push(o); continue; }
    found.add(st.id);
    const patch = {};
    if (o.name && o.name !== st.name) patch.name = o.name;
    if (o.studentNo && examKey(o.studentNo) !== examKey(st.studentNo)) patch.studentNo = o.studentNo;
    if (o.phone && phoneKey(o.phone) !== phoneKey(st.phone)) patch.phone = o.phone;
    if (o.code && examKey(o.code) !== examKey(st.code)) patch.code = o.code;
    if (Object.keys(patch).length) out.changed.push({ id: st.id, name: st.name, patch });
    else out.same++;
  }
  out.removed = students.filter((s) => !found.has(s.id)).map((s) => ({ id: s.id, name: s.name, studentNo: s.studentNo }));
  out.total = out.added.length + out.changed.length + out.removed.length;
  return out;
}

/** Rows of one file that name their own stage, shift and section: one list for each; null when the file does not say. */
export function splitBySection(items, defaults = {}) {
  if (!items.some((i) => i.section)) return null;
  const groups = new Map();
  for (const it of items) {
    const stage = cleanText(it.stage || defaults.stage, 40);
    const shift = it.shift || defaults.shift || 'morning';
    const name = cleanText(it.section, 30).replace(/^(شعبة|الشعبة|شعبه)\s*/, '') || '؟';
    const k = `${stage}|${shift}|${name}`;
    if (!groups.has(k)) groups.set(k, { stage, shift, name, items: [] });
    groups.get(k).items.push(it);
  }
  const place = (n) => { const i = SECTION_LETTERS.indexOf(n); return i < 0 ? 99 : i; };
  return [...groups.values()].sort((a, b) => a.stage.localeCompare(b.stage, 'ar') || a.shift.localeCompare(b.shift) * -1 || place(a.name) - place(b.name) || a.name.localeCompare(b.name, 'ar'));
}
