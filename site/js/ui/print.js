/*
 * الوثائق الرسمية: تظهر معاينتها على الشاشة وتُطبع بنفس الشكل على ورق A4.
 * الترويسة من «الهوية الرسمية» في الإعدادات أو من هوية القسم؛ ما لم يُكتب منها لا يظهر.
 */
import { F, LEVEL, STATUS } from './store.js';
import { StudentGuide, TeacherGuide } from './guides.js';

const MARK = { present: '✓', late: 'ت', excused: 'م', absent: 'غ', pending: '؟' };
export const ACTION = { notice: 'تنبيه', first: 'إنذار أولي', final: 'إنذار نهائي', fail: 'راسب بالغياب' };
/** The letter for each level, by its name. */
export const LETTER = { notice: 'تنبيه', first: 'إنذار أولي', final: 'إنذار نهائي', fail: 'رسوب بالغياب' };
export const THE_LETTER = { notice: 'التنبيه', first: 'الإنذار الأولي', final: 'الإنذار النهائي', fail: 'الرسوب بالغياب' };

const DocHead = {
  props: { inst: Object, title: String, sub: String, date: { type: Boolean, default: true } },
  template: `
    <header class="doc-head">
      <div class="doc-org">
        <span v-if="inst.top">{{ inst.top }}</span>
        <b v-if="inst.university">{{ inst.university }}</b>
        <span v-if="inst.college">{{ inst.college }}</span>
        <span v-if="inst.department">{{ inst.department }}</span>
      </div>
      <div class="doc-logo"><img v-if="inst.logo" :src="inst.logo" alt=""></div>
      <div class="doc-when">
        <span v-if="inst.year">العام الدراسي: <b class="ltr">{{ inst.year }}</b></span>
        <span v-if="inst.term">{{ inst.term }}</span>
        <span v-if="date">تاريخ الطباعة: <b class="ltr">{{ F.dateNum(Date.now()) }}</b></span>
      </div>
      <h1>{{ title }}</h1>
      <p v-if="sub">{{ sub }}</p>
    </header>`,
};

/** The places for the signatures: [[role, name], ...] */
const Signs = {
  props: { of: Array },
  template: '<footer class="doc-signs"><div v-for="s in of" :key="s[0]"><b>{{ s[0] }}</b><span>{{ s[1] || \'\' }}</span><i>التوقيع</i></div></footer>',
};

const Facts = {
  props: { of: Array },
  template: '<dl class="doc-facts"><div v-for="f in of.filter((x) => x[1] != null && x[1] !== \'\')" :key="f[0]"><dt>{{ f[0] }}</dt><dd>{{ f[1] }}</dd></div></dl>',
};

const parts = { DocHead, Signs, Facts };
const people = (d) => [['أستاذ المادة', d.teacher], ...(d.identity.registrar ? [['مسؤول الغياب', d.identity.registrar]] : []), ['رئيس القسم', d.identity.head]];
const sectionFacts = (d) => [['المادة', d.subject], ['الأستاذ', d.teacher], ['المرحلة', d.section.stage || d.identity.stage], ['الشعبة', d.section.label], ['عدد الطلبة', d.students.length], ['المحاضرات', d.rules.planned ? `${d.sessions.length} من ${Math.max(d.rules.planned, d.sessions.length)}` : d.sessions.length]];

/** The register of a section: every student and every lecture, with the totals. */
const Register = {
  components: parts,
  props: { d: Object },
  computed: {
    facts() { return sectionFacts(this.d); },
    signs() { return people(this.d); },
    /** So many lectures do not fit on one page: the register goes on over the next ones, the totals are on the last. */
    chunks() {
      const all = this.d.sessions;
      const out = [];
      for (let i = 0; i < all.length || !i; i += 30) out.push(all.slice(i, i + 30));
      return out;
    },
  },
  methods: { mark(st, s) { const m = st.marks[s.id]; return m == null ? '' : MARK[m]; } },
  template: `
    <article class="doc landscape" v-for="(ses, k) in chunks" :key="k">
      <doc-head :inst="d.identity" title="سجل الحضور والغياب" :sub="chunks.length > 1 ? 'الورقة ' + (k + 1) + ' من ' + chunks.length : ''"/>
      <facts :of="facts"/>
      <table class="reg">
        <thead><tr><th class="n">ت</th><th class="name">اسم الطالب</th><th class="no">الرقم الامتحاني</th>
          <th v-for="s in ses" :key="s.id" class="day"><span>{{ F.dayMonth(s.startedAt) }}</span></th>
          <template v-if="k === chunks.length - 1"><th class="sum">حضور</th><th class="sum">غياب</th><th class="sum">مجاز</th><th class="sum">النسبة</th><th class="act">الإجراء</th></template></tr></thead>
        <tbody><tr v-for="(st, i) in d.students" :key="st.id"><td class="n">{{ i + 1 }}</td><td class="name">{{ st.name }}</td><td class="no ltr">{{ st.studentNo }}</td>
          <td v-for="s in ses" :key="s.id" :class="'m-' + (st.marks[s.id] || 'na')">{{ mark(st, s) }}</td>
          <template v-if="k === chunks.length - 1"><td>{{ st.stats.present + st.stats.late }}</td><td>{{ st.stats.missed }}</td><td>{{ st.stats.excused }}</td><td>{{ st.stats.total ? F.pct(st.stats.absencePct) : '' }}</td><td class="act">{{ ACTION[st.stats.level] || '' }}</td></template></tr></tbody>
      </table>
      <p class="doc-note">✓ حاضر &nbsp; ت متأخر &nbsp; م مجاز &nbsp; غ غائب<template v-if="d.students.some((s) => s.stats.pending)"> &nbsp; ؟ بانتظار موافقة الأستاذ</template>. نسبة الغياب من {{ d.rules.planned ? Math.max(d.rules.planned, d.sessions.length) + ' محاضرة مقررة' : 'المحاضرات المقامة' }}.</p>
      <signs :of="signs" v-if="k === chunks.length - 1"/>
    </article>`,
  data: () => ({ ACTION }),
};

/** Students who reached a notice, a warning, or the limit; of one section, of a teacher, or of a department. */
const Absences = {
  components: parts,
  props: { d: Object },
  computed: {
    many() { return new Set(this.d.rows.map((r) => r.subject + r.teacher)).size > 1; },
    signs() { return this.many ? [['مسؤول الغياب', this.d.identity.registrar], ['رئيس القسم', this.d.identity.head]] : people(this.d); },
  },
  template: `
    <article class="doc landscape">
      <doc-head :inst="d.identity" title="قائمة الغياب والإنذارات" :sub="d.sub"/>
      <facts :of="d.facts"/>
      <table class="list abs">
        <thead><tr><th class="n">ت</th><th class="name">اسم الطالب</th><th>الرقم الامتحاني</th><th v-if="many">المادة</th><th v-if="many">الأستاذ</th><th>الشعبة</th><th>المقامة من المقررة</th><th>غياب بلا عذر</th><th>الساعات</th><th>مجاز</th><th>نسبة الغياب</th><th>مع المجاز</th><th>الإجراء</th><th class="sig">تبلّغ الطالب</th></tr></thead>
        <tbody>
          <tr v-for="(r, i) in d.rows" :key="i"><td class="n">{{ i + 1 }}</td><td class="name">{{ r.name }}</td><td class="ltr">{{ r.studentNo }}</td><td v-if="many" class="wrap">{{ r.subject }}</td><td v-if="many">{{ r.teacher }}</td><td>{{ r.section.replace(/^شعبة /, '') }}</td>
            <td><span class="ltr">{{ r.stats.total }} / {{ r.stats.base }}</span></td><td>{{ r.stats.missed }}</td><td>{{ r.stats.missed * r.hours }}</td><td>{{ r.stats.excused }}</td><td>{{ F.pct(r.stats.absencePct) }}</td><td>{{ F.pct(r.stats.allAbsencePct) }}</td><td><b>{{ ACTION[r.stats.level] }}</b></td><td></td></tr>
          <tr v-if="!d.rows.length"><td colspan="14" class="none">لا يوجد طالب بلغ نسبة التنبيه</td></tr>
        </tbody>
      </table>
      <p class="doc-note">{{ d.rulesText }}</p>
      <signs :of="signs"/>
    </article>`,
  data: () => ({ ACTION }),
};

/** A letter to each student: two on a page. */
const Letters = {
  components: parts,
  props: { d: Object },
  data: () => ({ LETTER }),
  computed: {
    pages() {
      const out = [];
      for (let i = 0; i < this.d.rows.length; i += 2) out.push(this.d.rows.slice(i, i + 2));
      return out;
    },
  },
  methods: {
    after(r) {
      const [fail, excused] = [F.pct(r.rules.fail), F.pct(r.rules.excused)];
      if (r.stats.level === 'fail') return `وبذلك تجاوز غيابك الحد المسموح به في التعليمات الامتحانية (${fail} بلا عذر مشروع، أو ${excused} مع العذر)، فتُعدّ راسباً بالغياب في هذه المادة ما لم يقرر مجلس الكلية خلاف ذلك. راجع القسم خلال أسبوع من تاريخه.`;
      return `ونذكّرك بأن الطالب يُعدّ راسباً بالغياب في المادة إذا تجاوز غيابه ${fail} من المحاضرات المقررة بلا عذر مشروع، أو ${excused} مع عذر مشروع يقبله مجلس الكلية. ${r.stats.left ? `بقي لك ${F.lectures(r.stats.left)} قبل بلوغ هذا الحد.` : 'أي غياب آخر بلا عذر يجعلك تتجاوز هذا الحد.'}`;
    },
  },
  template: `
    <article class="doc portrait letters" v-for="(page, k) in pages" :key="k">
      <section class="letter" v-for="r in page" :key="r.name + r.subject">
        <doc-head :inst="d.identity" :title="'م / ' + LETTER[r.stats.level]" :date="false"/>
        <p class="l-no"><span>العدد: ................</span><span>التاريخ: <b class="ltr">{{ F.dateNum(Date.now()) }}</b></span></p>
        <p>إلى الطالب: <b>{{ r.name }}</b><template v-if="r.studentNo"> &nbsp; الرقم الامتحاني: <b class="ltr">{{ r.studentNo }}</b></template> &nbsp; {{ [r.stage || d.identity.stage, r.section].filter(Boolean).join('، ') }}</p>
        <p v-if="r.stats.missed">بلغ غيابك بلا عذر مشروع في مادة <b>{{ r.subject }}</b> <b>{{ F.lectures(r.stats.missed) }}</b>، أي <b>{{ F.pct(r.stats.absencePct) }}</b> من المحاضرات المقررة للفصل ({{ r.stats.base }})<template v-if="r.stats.excused">، ومع الغياب بعذر <b>{{ F.pct(r.stats.allAbsencePct) }}</b></template><template v-if="r.stats.level !== 'fail'">، لذا يوجَّه إليك <b>{{ LETTER[r.stats.level] }}</b></template>.</p>
        <p v-else>بلغ غيابك بعذر في مادة <b>{{ r.subject }}</b> <b>{{ F.lectures(r.stats.excused) }}</b>، أي <b>{{ F.pct(r.stats.allAbsencePct) }}</b> من المحاضرات المقررة للفصل ({{ r.stats.base }}).</p>
        <p>{{ after(r) }}</p>
        <signs :of="[['أستاذ المادة', r.teacher], ['رئيس القسم', d.identity.head], ['استلام الطالب', '']]"/>
      </section>
    </article>`,
};

/** A sheet to sign by hand, for a lecture without electricity or without phones. */
const SignSheet = {
  components: parts,
  props: { d: Object },
  computed: { facts() { return [...sectionFacts(this.d).slice(0, 5)]; }, signs() { return people(this.d); } },
  template: `
    <article class="doc portrait">
      <doc-head :inst="d.identity" title="ورقة تسجيل الحضور" :date="false"/>
      <facts :of="facts"/>
      <table class="list sign"><thead><tr><th class="n">ت</th><th class="name">اسم الطالب</th><th>الرقم الامتحاني</th><th v-for="i in 4" :key="i" class="sig">التاريخ<br>&nbsp; &nbsp;/&nbsp; &nbsp;/&nbsp; &nbsp;</th></tr></thead>
        <tbody><tr v-for="(st, i) in d.students" :key="st.id"><td class="n">{{ i + 1 }}</td><td class="name">{{ st.name }}</td><td class="ltr">{{ st.studentNo }}</td><td v-for="j in 4" :key="j"></td></tr></tbody></table>
      <signs :of="signs"/>
    </article>`,
};

/** One lecture: who was there, and how it was recorded. */
const Lecture = {
  components: parts,
  props: { d: Object },
  data: () => ({ STATUS }),
  computed: {
    facts() {
      const { d } = this;
      return [['المادة', d.subject], ['الأستاذ', d.teacher], ['المرحلة', d.section.stage || d.identity.stage], ['الشعبة', d.section.label], ['التاريخ', F.date(d.session.startedAt)], ['الوقت', `${F.time(d.session.startedAt)}${d.session.endedAt && !d.session.enteredAt ? ` إلى ${F.time(d.session.endedAt)}` : ''}`],
        ['الحاضرون', `${d.counts.present + d.counts.late} من ${d.counts.total}`], ['الغائبون', d.counts.absent + d.counts.pending], ['المجازون', d.counts.excused || '']];
    },
    signs() { return people(this.d); },
    paper() { return !!this.d.session.enteredAt; },
  },
  methods: { of(st) { return st.record ? st.record.status : st.counted === false ? '' : 'absent'; } },
  template: `
    <article class="doc portrait">
      <doc-head :inst="d.identity" title="كشف حضور محاضرة" :sub="d.session.note"/>
      <facts :of="facts"/>
      <table class="list"><thead><tr><th class="n">ت</th><th class="name">اسم الطالب</th><th>الرقم الامتحاني</th><th>الحالة</th><th v-if="!paper">وقت التسجيل</th></tr></thead>
        <tbody><tr v-for="(st, i) in d.students" :key="st.id"><td class="n">{{ i + 1 }}</td><td class="name">{{ st.name }}</td><td class="ltr">{{ st.studentNo }}</td><td :class="'m-' + (of(st) || 'na')">{{ of(st) ? STATUS[of(st)].label : '' }}</td><td class="ltr" v-if="!paper">{{ st.record && st.record.at && st.record.status !== 'absent' ? F.time(st.record.at) : '' }}</td></tr></tbody></table>
      <signs :of="signs"/>
    </article>`,
};

/** The follow-up of a department: totals, teachers, and the warnings. */
const DeptReport = {
  components: parts,
  props: { d: Object },
  computed: {
    facts() { const t = this.d.view.totals; return [['الأساتذة', t.teachers], ['الشعب', t.sections], ['الطلبة', t.students], ['المحاضرات', t.sessions], ['نسبة الحضور', F.pct(t.pct)], ['تنبيه', this.d.view.levels.notice], ['إنذار', this.d.view.levels.first + this.d.view.levels.final], ['راسب بالغياب', this.d.view.levels.fail]]; },
  },
  template: `
    <article class="doc portrait">
      <doc-head :inst="d.identity" title="تقرير متابعة الحضور في القسم" :sub="'حتى ' + F.date(Date.now())"/>
      <facts :of="facts"/>
      <h2>أخذ الحضور حسب الأستاذ</h2>
      <table class="list"><thead><tr><th class="n">ت</th><th class="name">الأستاذ</th><th>المادة</th><th>الشعب</th><th>الطلبة</th><th>المحاضرات</th><th>نسبة الحضور</th><th>آخر محاضرة</th></tr></thead>
        <tbody><tr v-for="(t, i) in d.view.teachers.filter((x) => x.sections)" :key="t.acc"><td class="n">{{ i + 1 }}</td><td class="name">{{ t.teacher }}</td><td>{{ t.subject }}</td><td>{{ t.sections }}</td><td>{{ t.students }}</td><td>{{ t.sessions }}</td><td>{{ F.pct(t.pct) }}</td><td class="ltr">{{ t.lastAt ? F.dateNum(t.lastAt) : 'لم يبدأ' }}</td></tr></tbody></table>
      <h2>نسبة الحضور حسب الشعبة والمادة</h2>
      <table class="list"><thead><tr><th class="n">ت</th><th>المرحلة</th><th>الشعبة</th><th class="name">المادة</th><th>المحاضرات</th><th>نسبة الحضور</th><th>تنبيه</th><th>إنذار</th><th>راسب</th></tr></thead>
        <tbody><tr v-for="(s, i) in d.view.sections" :key="s.acc + s.id"><td class="n">{{ i + 1 }}</td><td>{{ s.stage }}</td><td>{{ s.label }}</td><td class="name">{{ s.subject }}</td><td>{{ s.sessions }}</td><td>{{ F.pct(s.pct) }}</td><td>{{ s.levels.notice || '' }}</td><td>{{ s.levels.first + s.levels.final || '' }}</td><td>{{ s.levels.fail || '' }}</td></tr></tbody></table>
      <signs :of="[['مسؤول الغياب', d.identity.registrar], ['رئيس القسم', d.identity.head]]"/>
    </article>`,
};

/** The personal codes as slips to cut and hand out. */
const Slips = {
  props: { d: Object },
  template: `
    <div class="slips"><section v-for="sec in d.sections" :key="sec.id">
      <header><b>الرموز الشخصية: {{ sec.label }}</b><span>{{ d.subject ? 'مادة ' + d.subject + ' · ' + d.teacher : d.identity.department || '' }} · {{ F.students(sec.students.length) }}</span></header>
      <table>
        <tr v-for="(row, i) in sec.rows" :key="i">
          <td v-for="(st, k) in row" :key="k" :class="{ none: !st }">
            <div class="slip" v-if="st">
              <div class="slip-text">
                <b class="slip-name">{{ st.name }}</b>
                <small>{{ d.subject ? 'مادة ' + d.subject : 'لكل مواد القسم' }}</small>
                <div><small>الرقم الامتحاني</small><span class="ltr">{{ st.studentNo }}</span></div>
                <div><small>الرمز الشخصي</small><strong class="ltr">{{ st.code }}</strong></div>
              </div>
              <div class="slip-qr" v-if="d.qr"><div v-html="d.qr"></div><small>صفحة الطالب</small></div>
            </div>
          </td>
        </tr>
      </table>
    </section></div>`,
};

export const DOCS = { register: Register, absences: Absences, letters: Letters, sign: SignSheet, lecture: Lecture, dept: DeptReport, slips: Slips, student: StudentGuide, teacher: TeacherGuide };

/** The rows of a list of absences, from the students of a section. */
export function absenceRows(d) {
  return d.students.filter((s) => LEVEL[s.stats.level].rank >= LEVEL.notice.rank)
    .map((s) => ({ name: s.name, studentNo: s.studentNo, section: d.section.label, stage: d.section.stage || '', subject: d.subject, teacher: d.teacher, hours: d.rules.hours, rules: d.rules, stats: s.stats }));
}

export function sortAbsences(rows) {
  return rows.sort((a, b) => LEVEL[b.stats.level].rank - LEVEL[a.stats.level].rank || b.stats.absencePct - a.stats.absencePct || a.name.localeCompare(b.name, 'ar'));
}
