/* التقارير: قائمة الوثائق على اليمين، والورقة كما ستُطبع على اليسار. */
import { S, F, LEVEL, toast, call, go, print, debounce } from '../ui/store.js';
import { DOCS, absenceRows, sortAbsences } from '../ui/print.js';
import { rulesText, rulesFor } from '../core/model.js';

const MINE = [
  { id: 'absences', icon: 'bell', title: 'قائمة الغياب والإنذارات', text: 'من بلغ التنبيه أو الإنذار أو الرسوب، مع النسبة ومكان لتوقيع الطالب', wide: true, all: true },
  { id: 'letters', icon: 'letter', title: 'كتب التنبيه والإنذار', text: 'كتاب لكل طالب بنسبته وما بقي له، كتابان في كل ورقة', all: true },
  { id: 'register', icon: 'register', title: 'سجل الحضور والغياب', text: 'كل طالب في كل محاضرة، لشعبة واحدة', wide: true },
  { id: 'sign', icon: 'pen', title: 'ورقة توقيع يدوية', text: 'لمحاضرة بلا كهرباء أو بلا هواتف، ثم تُدخلها من «محاضرة من ورقة» في صفحة الشعبة' },
];
const DEPT = [
  { id: 'dept', icon: 'chart', title: 'تقرير متابعة القسم', text: 'أخذ الحضور ونسبته لكل أستاذ وشعبة' },
  { id: 'dept-absences', icon: 'bell', title: 'غياب وإنذارات كل المواد', text: 'قائمة واحدة لمسؤول الغياب، حسب المرحلة', wide: true },
  { id: 'dept-letters', icon: 'letter', title: 'كتب التنبيه لكل المواد', text: 'كتاب لكل طالب في كل مادة بلغ فيها التنبيه' },
  { id: 'dept-register', icon: 'register', title: 'سجل شعبة عند أستاذ', text: 'السجل الكامل كما هو عند أستاذ المادة', wide: true },
];
const LEAST = [['notice', 'الكل: تنبيه وإنذار ورسوب'], ['first', 'الإنذارات والراسبون'], ['fail', 'الراسبون بالغياب فقط']];

export const ReportsView = {
  props: { kind: String, id: String },
  data() { return { least: 'notice', stage: '', data: null, busy: true, width: 800, view: null, chosen: '', stages: [], LEAST }; },
  computed: {
    groups() {
      return [
        ...(S.sections.length ? [{ title: 'مادتي', list: MINE }] : []),
        ...(S.dept.role === 'head' ? [{ title: 'القسم', list: DEPT }] : []),
      ];
    },
    doc() { const all = this.groups.flatMap((g) => g.list); return all.find((x) => x.id === this.kind) || all[0]; },
    sectionId() { return this.doc.all && !this.id ? '' : (S.sections.find((s) => s.id === this.id) || S.sections[0] || {}).id; },
    leveled() { return /absences|letters/.test(this.doc.id); },
    /** The document on the paper; it stays until the data of the next one is here. */
    shown() { return (this.data && this.groups.flatMap((g) => g.list).find((x) => x.id === this.data.kind)) || this.doc; },
    body() { return DOCS[this.shown.id.replace(/^dept-/, '')]; },
    ready() { return !!this.data && this.shown === this.doc && !this.empty; },
    /** The paper is as wide as the room for it. */
    zoom() { return Math.max(0.3, Math.min(1.15, this.width / (this.shown.wide ? 1122.5 : 793.7))); },
    noHead() { return !S.identity.university && !S.identity.college; },
    empty() { return !!this.data && (/absences|letters/.test(this.shown.id) ? !this.data.rows.length : this.data.students ? !this.data.students.length : false); },
    teachers() { return this.view ? this.view.sections.filter((s) => s.count) : []; },
  },
  created() { this.reload = debounce(this.load, 600); },
  mounted() {
    this.load();
    this.ro = new ResizeObserver((e) => { this.width = e[0].contentRect.width; });
    if (this.$refs.paper) this.ro.observe(this.$refs.paper);
  },
  beforeUnmount() { this.ro.disconnect(); },
  watch: {
    kind() { this.load(); }, id() { this.load(); }, least() { this.load(); }, stage() { this.load(); },
    'S.recordTick'() { this.reload(); }, 'S.identity'() { this.load(); },
  },
  methods: {
    choose(d) { go('reports', { kind: d.id, id: d.all || d.id.startsWith('dept') ? undefined : this.sectionId || undefined }, { replace: true }); },
    pick(id) { go('reports', { kind: this.doc.id, id: id || undefined }, { replace: true }); },
    async load() {
      if (!this.doc) return;
      const mine = this.ask = {};
      this.busy = true;
      const kind = this.doc.id;
      try {
        const data = this.doc.id.startsWith('dept') ? await this.ofDept() : await this.ofMine();
        if (this.ask === mine) this.data = { ...data, kind };
      } catch (e) {
        if (this.ask === mine) this.data = null;
      } finally { if (this.ask === mine) this.busy = false; }
    },
    enough(rows) { return sortAbsences(rows.filter((r) => LEVEL[r.stats.level].rank >= LEVEL[this.least].rank)); },
    async ofMine() {
      const who = { teacher: S.account.displayName, subject: S.account.subject };
      if (!this.leveled) {
        const d = await call('report:section', { sectionId: this.sectionId });
        return { ...d, fileName: `${this.doc.title} ${d.subject} ${d.section.label}` };
      }
      const secs = this.sectionId ? S.sections.filter((s) => s.id === this.sectionId) : S.sections;
      const all = await Promise.all(secs.map((s) => call('report:section', { sectionId: s.id })));
      const label = secs.length === 1 ? secs[0].label : 'كل الشعب';
      return { identity: S.identity, ...who, rows: this.enough(all.flatMap(absenceRows)), rulesText: this.rulesLine(all.length === 1 ? all[0].rules : null),
        facts: [['المادة', who.subject], ['الأستاذ', who.teacher], ['الشعبة', label], ['عدد الطلبة', all.reduce((n, d) => n + d.students.length, 0)], ['المحاضرات', all.length === 1 ? all[0].sessions.length : '']],
        fileName: `${this.doc.title} ${who.subject} ${label}` };
    },
    async ofDept() {
      if (this.doc.id === 'dept-register') {
        const v = this.view = await call('dept:overview');
        const [acc, id] = String(this.id || '').split('~');
        const sec = v.sections.find((s) => s.acc === acc && s.id === id) || v.sections.find((s) => s.count);
        if (!sec) return { students: [] };
        this.chosen = `${sec.acc}~${sec.id}`;
        const d = await call('dept:section', { acc: sec.acc, id: sec.id });
        return { ...d, fileName: `سجل ${d.subject} ${d.section.label}` };
      }
      const view = await call('dept:overview');
      this.stages = [...new Set(view.sections.map((s) => s.stage).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'));
      if (this.doc.id === 'dept') return { identity: S.identity, view, fileName: this.doc.title };
      const rows = view.students.flatMap((x) => x.items.map((i) => ({ ...i, name: x.name, studentNo: x.studentNo, hours: i.rules.hours }))).filter((r) => !this.stage || r.stage === this.stage);
      return { identity: S.identity, rows: this.enough(rows), rulesText: this.rulesLine(null), sub: this.stage,
        facts: [['القسم', S.identity.department], ['المواد', new Set(rows.map((r) => r.acc)).size], ['الطلبة', new Set(rows.map((r) => r.studentNo || r.name)).size]],
        fileName: [this.doc.title, this.stage].filter(Boolean).join(' ') };
    },
    rulesLine(r) {
      const rules = r || rulesFor(S.settings, S.dept.info && S.dept.info.rules);
      return `النسبة من المحاضرات المقررة للفصل${r && r.planned ? ` (${r.planned})` : ''}. ${rulesText(rules)}.`;
    },
    printNow() { print(this.doc.id.replace(/^dept-/, ''), this.data, { landscape: !!this.doc.wide }); },
    async excel() {
      const done = this.doc.id.startsWith('dept') ? await call('export:dept') : this.sectionId ? await call('export:section', { sectionId: this.sectionId }) : await call('export:all');
      if (done) toast('تم تنزيل ملف Excel', 'ok');
    },
    async exportAll() { if (await call('export:all')) toast('تم تنزيل ملف Excel لكل الشعب', 'ok'); },
  },
  template: `
  <empty v-if="!doc" icon="printer" title="لا توجد تقارير بعد">أضف شعبة واحدة على الأقل لتظهر هنا التقارير والقوائم.<template #do><button class="btn primary" @click="go('settings', { tab: 'sections' })">إضافة شعب</button></template></empty>
  <div v-else class="reports">
    <div class="col">
      <section v-for="g in groups" :key="g.title">
        <h2 class="label" v-if="groups.length > 1" style="margin-bottom:6px">{{ g.title }}</h2>
        <div class="card doc-pick" role="group" :aria-label="'وثائق ' + g.title">
          <button v-for="d in g.list" :key="d.id" :class="{ on: doc.id === d.id }" :aria-pressed="doc.id === d.id ? 'true' : 'false'" @click="choose(d)"><ic :name="d.icon"/><span><b>{{ d.title }}</b><small>{{ d.text }}</small></span></button>
        </div>
      </section>
      <button class="btn" v-if="S.sections.length" @click="exportAll"><ic name="sheet"/> كل شعبي في ملف Excel واحد</button>
    </div>
    <section class="paper-side" :aria-label="'معاينة: ' + doc.title">
      <div class="paper-top">
        <select class="input slim" style="width:auto;max-width:270px" v-if="!doc.id.startsWith('dept')" :value="sectionId" @change="pick($event.target.value)" aria-label="الشعبة">
          <option v-if="doc.all" value="">كل الشعب</option><option v-for="s in S.sections" :key="s.id" :value="s.id">{{ s.label }}</option>
        </select>
        <select class="input slim" style="width:auto;max-width:330px" v-if="doc.id === 'dept-register' && view" :value="chosen" @change="pick($event.target.value)" aria-label="الشعبة والأستاذ"><option v-for="s in teachers" :key="s.acc + s.id" :value="s.acc + '~' + s.id">{{ s.subject }}: {{ [s.stage, s.label].filter(Boolean).join('، ') }}</option></select>
        <select class="input slim" style="width:auto" v-if="doc.id.startsWith('dept-') && leveled && stages.length" v-model="stage" aria-label="المرحلة"><option value="">كل المراحل</option><option v-for="s in stages" :key="s" :value="s">{{ s }}</option></select>
        <select class="input slim" style="width:auto" v-if="leveled" v-model="least" aria-label="الحالة"><option v-for="l in LEAST" :key="l[0]" :value="l[0]">{{ l[1] }}</option></select>
        <span class="grow"></span>
        <button class="btn" @click="excel" :disabled="!data"><ic name="sheet"/> Excel</button>
        <button class="btn primary" @click="printNow" :disabled="!ready"><ic name="printer"/> طباعة أو حفظ PDF</button>
      </div>
      <div class="banner info" v-if="noHead"><ic name="dept"/><span class="grow">اكتب اسم الجامعة والكلية والقسم مرة واحدة ليظهر في رأس كل وثيقة.</span><button class="btn sm" @click="go(S.dept.role === 'head' ? 'dept' : 'settings', { tab: 'identity' })">كتابة الهوية</button></div>
      <div class="paper" ref="paper" tabindex="0" role="region" aria-label="الورقة">
        <div class="card empty" v-if="busy && !data"><div class="loader"></div></div>
        <div class="card" v-else-if="empty"><empty v-if="/absences|letters/.test(shown.id)" icon="checkCircle" title="لا أحد في هذه القائمة">لم يبلغ أي طالب هذه الحالة حتى الآن.</empty><empty v-else icon="users" title="لا يوجد طلاب في هذه الشعبة">أضف الأسماء أولاً ليظهر السجل.</empty></div>
        <div v-else-if="data" :style="{ zoom }"><component :is="body" :d="data"/></div>
      </div>
    </section>
  </div>`,
};
