/*
 * بيانات وضع التجربة: قسم خيالي كامل (الأساتذة والشعب والطلبة وحضور فصل دراسي). تُبنى من بذرة ثابتة، فتظهر الأرقام نفسها
 * في صفحة الأستاذ وصفحة الطالب. كل الأسماء والأرقام مخترعة.
 */
const HOUR = 3600000;
const MIN = 60000;
const WEEKS = 8; // whole weeks before this one

/** The code in the QR of the demonstration: a phone recognises it and sends nothing (demoScan in s/student.js). */
export const DEMO_CODE = 'DEMOdemo';

const MEN = ['أحمد', 'علي', 'مصطفى', 'حسن', 'عمر', 'يوسف', 'كرار', 'محمد', 'حيدر', 'سجاد', 'إبراهيم', 'عبد الله', 'مرتضى', 'ياسر', 'زيد', 'باقر'];
const WOMEN = ['زينب', 'سارة', 'مريم', 'فاطمة', 'دعاء', 'رقية', 'نور', 'آية', 'هدى', 'شهد', 'بنين', 'ضحى', 'رسل', 'تبارك', 'غدير', 'ملاك'];
const FATHERS = ['علي', 'كريم', 'جاسم', 'محمد', 'فلاح', 'صباح', 'عباس', 'سعد', 'خالد', 'رعد', 'ناظم', 'عادل', 'هادي', 'قاسم', 'ماجد', 'فاضل'];
const FAMILIES = ['حسين', 'عبد الله', 'محمد', 'مهدي', 'كاظم', 'جبار', 'إبراهيم', 'سلمان', 'حميد', 'جواد', 'العبيدي', 'الجبوري', 'الساعدي', 'الربيعي', 'التميمي', 'الخفاجي'];

const GROUPS = [
  { id: 'demo-1A', stage: 'المرحلة الأولى', shift: 'morning', name: 'أ', size: 36 },
  { id: 'demo-1B', stage: 'المرحلة الأولى', shift: 'morning', name: 'ب', size: 34 },
  { id: 'demo-1E', stage: 'المرحلة الأولى', shift: 'evening', name: 'أ', size: 29 },
  { id: 'demo-2A', stage: 'المرحلة الثانية', shift: 'morning', name: 'أ', size: 32 },
  { id: 'demo-2B', stage: 'المرحلة الثانية', shift: 'morning', name: 'ب', size: 31 },
  { id: 'demo-2E', stage: 'المرحلة الثانية', shift: 'evening', name: 'أ', size: 27 },
  { id: 'demo-3A', stage: 'المرحلة الثالثة', shift: 'morning', name: 'أ', size: 30 },
  { id: 'demo-3E', stage: 'المرحلة الثالثة', shift: 'evening', name: 'أ', size: 24 },
];

/** at: the two lectures a week of each section, [day from Sunday, hour]. The first teacher is the one who uses the page. */
const TEACHERS = [
  { id: 'demo-t1', role: 'head', name: 'د. زهراء كاظم', subject: 'قواعد البيانات', harder: 1, at: { 'demo-2A': [[0, 8.5], [2, 8.5]], 'demo-2B': [[0, 10.5], [3, 8.5]], 'demo-2E': [[1, 15], [3, 15]] } },
  { id: 'demo-t2', role: 'teacher', name: 'د. حيدر عباس', subject: 'هياكل البيانات', harder: 1.2, at: { 'demo-2A': [[1, 8.5], [3, 10.5]], 'demo-2B': [[1, 10.5], [4, 8.5]], 'demo-2E': [[0, 15], [2, 15]] } },
  { id: 'demo-t3', role: 'teacher', name: 'م.د. سارة فاضل', subject: 'نظم التشغيل', harder: 0.8, at: { 'demo-3A': [[0, 8.5], [2, 10.5]], 'demo-3E': [[1, 16.5], [3, 16.5]] } },
  { id: 'demo-t4', role: 'teacher', name: 'أ.م.د. كريم ناظم', subject: 'شبكات الحاسوب', harder: 1.1, at: { 'demo-3A': [[1, 8.5], [3, 8.5]], 'demo-3E': [[0, 16.5], [2, 16.5]] } },
  { id: 'demo-t5', role: 'teacher', name: 'م. نور الهدى جواد', subject: 'أساسيات البرمجة', harder: 0.7, at: { 'demo-1A': [[0, 10.5], [2, 8.5]], 'demo-1B': [[0, 8.5], [2, 10.5]], 'demo-1E': [[1, 15], [4, 15]] } },
  { id: 'demo-t6', role: 'teacher', name: 'د. سعد خالد', subject: 'الرياضيات', harder: 1.3, at: { 'demo-1A': [[1, 8.5], [3, 8.5]], 'demo-1B': [[1, 10.5], [3, 10.5]], 'demo-1E': [[0, 15], [2, 15]] } },
  { id: 'demo-t7', role: 'teacher', name: 'م.م. مريم عادل', subject: 'الاحتمالات والإحصاء', harder: 0.9, at: { 'demo-2A': [[1, 12.5], [4, 10.5]], 'demo-2E': [[1, 17], [4, 15]] } },
  { id: 'demo-t8', role: 'pending', name: 'م. علي جبار', subject: 'أمن المعلومات', harder: 0.8, at: { 'demo-3A': [[0, 12.5], [4, 8.5]] } },
];
const WEEK_FACTOR = [1.3, 0.8, 0.7, 0.9, 1, 1.9, 1, 0.6, 0.9]; // the week before a holiday, the week of an exam…
const HOLIDAYS = ['2:0', '5:4'];

/** The absences on most days are few and belong to the same students. */
const weakness = (u) => (u < 0.62 ? 0.011 : u < 0.85 ? 0.05 : u < 0.955 ? 0.1 : u < 0.985 ? 0.16 : 0.27);

function maker(seed) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, pick: (a) => a[Math.floor(next() * a.length)] };
}

function hashOf(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h;
}

function makePeople() {
  const seen = new Set();
  GROUPS.forEach((g, k) => {
    const r = maker(hashOf(g.id));
    g.people = Array.from({ length: g.size }, (_, i) => {
      let name;
      do name = `${r.next() < 0.5 ? r.pick(MEN) : r.pick(WOMEN)} ${r.pick(FATHERS)} ${r.pick(FAMILIES)}`; while (seen.has(name) || new Set(name.split(' ')).size < 3);
      seen.add(name);
      const n = (k + 1) * 100 + i + 1;
      return { id: `${g.id}-${String(i + 1).padStart(2, '0')}`, name, studentNo: String(20260000 + n), phone: `07700000${n}`, code: String(100000 + Math.floor(r.next() * 900000)), weak: weakness(r.next()) };
    }).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  });
}

/** The lectures of one section up to now, the oldest first. */
function lecturesOf(t, g, now) {
  const saturday = new Date(now);
  saturday.setHours(0, 0, 0, 0);
  saturday.setDate(saturday.getDate() - ((saturday.getDay() + 1) % 7) - WEEKS * 7);
  const out = [];
  const shift = TEACHERS.indexOf(t) * 97 + GROUPS.indexOf(g) * 13; // no two lectures of the department begin in the same millisecond
  for (let w = 0; w <= WEEKS; w++) {
    for (const [day, hour] of t.at[g.id]) {
      if (HOLIDAYS.includes(`${w}:${day}`)) continue;
      const d = new Date(saturday);
      d.setDate(d.getDate() + w * 7 + day + 1);
      const at = d.getTime() + hour * HOUR + 4 * MIN + shift;
      if (at + HOUR > now) continue;
      const r = maker(hashOf(`${t.id}|${g.id}|${w}|${day}`));
      const records = {};
      for (const p of g.people) {
        if (r.next() < p.weak * WEEK_FACTOR[w] * t.harder * (g.shift === 'evening' ? 1.35 : 1)) {
          if (r.next() < 0.18) records[p.id] = { status: 'excused', at: at + 9 * MIN, method: 'manual' };
          continue;
        }
        const u = r.next();
        const late = u < 0.035;
        const how = r.next();
        records[p.id] = { status: late ? 'late' : 'present', at: at + Math.round(late ? 15 * MIN + u * 90 * MIN : 4000 + r.next() * r.next() * 5 * MIN),
          method: how < 0.03 ? 'manual' : how < 0.1 ? 'offline' : 'web', dev: `phone-${p.id}`, ch: 'web' };
      }
      out.push({ id: sessionId(at, 2), startedAt: at, endedAt: at + 20 * MIN, note: w === 7 && day === t.at[g.id][0][0] ? 'امتحان شهري' : '', records, r });
    }
  }
  return out;
}

/**
 * The name of a lecture of the demonstration carries the seconds of one code and the time it began: a phone that scans the
 * code knows from it alone how long the code had been on the screen.
 */
export function sessionId(startedAt, seconds) {
  return `D${Math.round(seconds).toString(36)}${startedAt.toString(36)}`.toUpperCase();
}

export function buildDemo(now = Date.now()) {
  if (!GROUPS[0].people) makePeople();
  const y = new Date(now).getFullYear() - (new Date(now).getMonth() < 8 ? 1 : 0);
  const lists = GROUPS.map((g) => ({ id: g.id, stage: g.stage, shift: g.shift, name: g.name, students: g.people.map(({ weak, ...p }) => p), u: 1 }));
  const teachers = TEACHERS.map((t, i) => {
    const mine = i === 0;
    const docs = [{ key: 'acct', data: { settings: { lateAfterMinutes: 15, absence: { planned: 30 } }, su: 1, profile: { displayName: t.name, subject: t.subject }, pu: 1 } }];
    GROUPS.filter((g) => t.at[g.id]).forEach((g, order) => {
      const secId = `${t.id}-${g.id}`;
      const lectures = lecturesOf(t, g, now);
      const began = (lectures[0] ? lectures[0].startedAt : now) - 72 * HOUR;
      const own = (p) => `${t.id}-${p.id}`;
      docs.push({ key: `sec:${secId}`, data: { id: secId, shift: g.shift, name: g.name, stage: g.stage, order, createdAt: began, codesAt: began + HOUR, grp: g.id, u: 1 } });
      g.people.forEach(({ weak, ...p }, k) => docs.push({ key: `stu:${own(p)}`, data: { ...p, id: own(p), sectionId: secId, notes: '', order: k, createdAt: began, u: 1 } }));
      for (const { r, records, ...ses } of lectures) {
        const secret = mine ? Array.from({ length: 64 }, () => Math.floor(r.next() * 16).toString(16)).join('') : undefined;
        docs.push({ key: `ses:${ses.id}`, data: { ...ses, sectionId: secId, status: 'closed', paused: false, rotateMs: 2000, secret, u: 1,
          records: Object.fromEntries(Object.entries(records).map(([id, rec]) => [`${t.id}-${id}`, mine ? rec : { status: rec.status }])) } });
      }
    });
    return { id: t.id, code: mine ? DEMO_CODE : '', username: mine ? 'demo' : t.id, displayName: t.name, subject: t.subject, role: t.role, docs };
  });
  const info = { university: 'جامعة تجريبية', college: 'كلية العلوم', department: 'قسم علوم الحاسوب', year: `${y}-${y + 1}`, term: 'الفصل الأول', head: TEACHERS[0].name, registrar: TEACHERS[4].name,
    rules: { notice: 5, first: 0, final: 10, fail: 10, excused: 15 } };
  return { now, info, lists, teachers, weak: new Map(GROUPS.flatMap((g) => g.people.map((p) => [p.studentNo, p.weak]))) };
}

/** The attendance of a student in every subject, as the server tells it to the phone (hadir_student_report). */
export function reportOf(demo, studentNo) {
  const items = [];
  for (const t of demo.teachers) {
    if (t.role === 'pending') continue;
    const of = (kind) => t.docs.filter((d) => d.key.startsWith(kind)).map((d) => d.data);
    for (const st of of('stu:').filter((x) => x.studentNo === studentNo)) {
      const sec = of('sec:').find((x) => x.id === st.sectionId);
      const last = of('ses:').filter((s) => s.sectionId === sec.id).sort((a, b) => b.startedAt - a.startedAt).map((s) => ({ at: s.startedAt, sid: s.id, status: (s.records[st.id] || {}).status || 'absent' }));
      const n = Object.fromEntries(['present', 'late', 'excused', 'pending', 'absent'].map((k) => [k, last.filter((x) => x.status === k).length]));
      items.push({ ...n, held: last.length, last, id: st.id, subject: t.subject, teacher: t.displayName, section: sec.name, shift: sec.shift, stage: sec.stage, settings: { absence: { planned: 30 } }, dept: demo.info.rules });
    }
  }
  return items;
}

/** The student whose page the demonstration opens: a warning in one subject, and good attendance in the others. */
export function sampleStudent(demo) {
  const want = (items) => {
    const missed = items.map((x) => x.absent).sort((a, b) => b - a);
    return -Math.abs(missed[0] - 2) * 3 - Math.abs((missed[1] || 0) - 1) * 2 - (missed[2] || 0) - items.reduce((n, x) => n + Math.max(0, x.excused - 1), 0);
  };
  return demo.lists.find((l) => l.id === 'demo-2A').students
    .map((p) => ({ ...p, items: reportOf(demo, p.studentNo) }))
    .reduce((a, b) => (want(b.items) > want(a.items) ? b : a));
}
