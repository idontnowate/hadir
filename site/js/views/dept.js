/* القسم: متابعة الحضور في كل المواد، والطلبة والإنذارات، والقوائم الرسمية، والأعضاء، والهوية والقواعد. */
import { S, F, LEVEL, SHIFT, toast, call, ask, go, print, debounce, setDept } from '../ui/store.js';
import { sortAbsences } from '../ui/print.js';
import { CodesModal } from './codes.js';
import { STAGES } from './students.js';
import { IdentityForm, RulesForm } from './forms.js';
import { searchKey } from '../core/arabic.js';
import { randomCode } from '../core/util.js';
import { DEFAULT_RULES } from '../core/model.js';

const warnings = (x) => x.items.filter((i) => LEVEL[i.stats.level].rank >= LEVEL.notice.rank);
const letterRows = (x) => sortAbsences(warnings(x).map((i) => ({ ...i, name: x.name, studentNo: x.studentNo, hours: i.rules.hours })));

/** One student in all the subjects of the department. */
const PersonModal = {
  props: { x: Object },
  emits: ['close'],
  computed: { rows() { return letterRows(this.x); } },
  methods: { letters() { print('letters', { identity: S.identity, rows: this.rows, fileName: `كتب ${this.x.name}` }); } },
  template: `
  <modal :title="x.name" wide icon="user" @close="$emit('close')">
    <p class="muted"><span class="ltr num">{{ x.studentNo }}</span><template v-if="x.stage"> · {{ x.stage }}</template> · {{ SHIFT[x.shift] }} · نسبة حضوره في كل المواد <b class="num" style="color:var(--text)">{{ F.pct(x.pct) }}</b></p>
    <div class="table-wrap mt-12"><table class="table"><thead><tr><th>المادة</th><th>الأستاذ</th><th>الشعبة</th><th>غياب بلا عذر</th><th>مجاز</th><th>الحالة</th></tr></thead>
      <tbody><tr v-for="i in x.items" :key="i.acc + i.sectionId"><td class="name-cell">{{ i.subject }}</td><td>{{ i.teacher }}</td><td>{{ i.section }}</td><td class="num">{{ i.stats.missed }} من {{ i.stats.base }}</td><td class="num">{{ i.stats.excused || '' }}</td><td><level-tag :stats="i.stats"/></td></tr></tbody></table></div>
    <template #foot v-if="rows.length"><button class="btn primary" @click="letters"><ic name="letter"/> طباعة كتب التنبيه ({{ rows.length }})</button><button class="btn" @click="$emit('close')">إغلاق</button></template>
  </modal>`,
};

/** The sections of one teacher. */
const TeacherModal = {
  props: { t: Object, sections: Array },
  emits: ['close'],
  methods: { open(s) { this.$emit('close'); go('reports', { kind: 'dept-register', id: `${s.acc}~${s.id}` }); } },
  template: `
  <modal :title="t.teacher + '، ' + t.subject" wide icon="user" @close="$emit('close')">
    <empty v-if="!sections.length" icon="grid" title="لا شعب لديه بعد">تظهر شعبه هنا بعد أن يضيفها في صفحته.</empty>
    <div class="table-wrap" v-else><table class="table"><thead><tr><th>الشعبة</th><th>الطلبة</th><th>المحاضرات</th><th>نسبة الحضور</th><th>تنبيه</th><th>إنذار</th><th>راسب</th><th><span class="sr-only">أوامر</span></th></tr></thead>
      <tbody><tr v-for="s in sections" :key="s.id"><td class="name-cell">{{ s.label }}<small v-if="s.stage">{{ s.stage }}</small></td><td class="num">{{ s.count }}</td><td class="num">{{ s.sessions }}<span class="muted" v-if="s.rules.planned"> من {{ Math.max(s.rules.planned, s.sessions) }}</span></td><td><meter-bar :value="s.pct"/></td><td class="num">{{ s.levels.notice || '' }}</td><td class="num">{{ s.levels.first + s.levels.final || '' }}</td><td class="num">{{ s.levels.fail || '' }}</td><td><button class="btn sm" @click="open(s)">السجل</button></td></tr></tbody></table></div>
  </modal>`,
};

/** Official lists from one file or a pasted list: what each would change, before anything is saved. */
const UploadModal = {
  emits: ['close', 'done'],
  data() { return { stage: '', shift: 'morning', name: '', text: '', file: '', items: null, groups: [], keep: false, busy: false, STAGES }; },
  created() { this.parse = debounce(() => this.read({ text: this.text }), 350); },
  watch: {
    text() { this.parse(); },
    keep() { this.preview(); },
    stage() { this.regroup(); }, shift() { this.regroup(); }, name() { this.regroup(); },
  },
  computed: {
    /** The file names the section of every student. */
    split() { return !!this.items && this.items.some((i) => i.section); },
    ready() { return this.groups.length > 0 && this.groups.every((g) => g.count && !g.error); },
    total() { return this.groups.reduce((n, g) => n + g.items.length, 0); },
  },
  methods: {
    async read(src) {
      const r = await call('dept:readList', { ...src, stage: this.stage, shift: this.shift }).catch(() => null);
      if (!r) return;
      this.file = r.file || '';
      this.items = r.items;
      if (r.file && !r.items.length) toast('لم يتم العثور على أسماء في الملف', 'bad');
      this.regroup(r.groups);
    },
    async chosen(e) {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (file) { this.text = ''; await this.read({ file }); }
    },
    regroup(groups) {
      if (!this.items || !this.items.length) { this.groups = []; return; }
      const from = groups || (this.split ? this.groups.map((g) => ({ ...g })) : null);
      if (from) this.groups = from.map((g) => ({ ...g, given: g.given ?? !!g.stage, stage: (g.given ?? !!g.stage) ? g.stage : this.stage }));
      else this.groups = this.name.trim() ? [{ stage: this.stage, shift: this.shift, name: this.name.trim(), items: this.items }] : [];
      this.preview();
    },
    async preview() {
      const mine = this.turn = {};
      for (const g of this.groups) {
        try {
          const r = await call('dept:previewList', { list: { stage: g.stage, shift: g.shift, name: g.name }, items: g.items, keepOthers: this.keep }, { silent: true });
          if (this.turn !== mine) return;
          Object.assign(g, { list: r.list, count: r.count, error: '' });
        } catch (e) { Object.assign(g, { count: null, error: e.message }); }
      }
    },
    async save() {
      this.busy = true;
      try {
        await call('dept:saveLists', { lists: this.groups.map((g) => g.list) });
        toast('حُفظت القوائم الرسمية، ووصلت إلى أساتذة القسم', 'ok', 5000);
        this.$emit('done');
      } finally { this.busy = false; }
    },
    template() { call('students:template'); },
  },
  template: `
  <modal title="رفع القوائم الرسمية" xwide icon="upload" @close="$emit('close')">
    <div class="grid-2 start">
      <div class="col">
        <div class="empty drop" style="padding:20px">
          <h3>ملف Excel من شعبة التسجيل</h3>
          <p>ملف واحد لكل الشعب: ورقة لكل شعبة، أو عمود اسمه «الشعبة». ويتعرف النظام على أعمدة المرحلة ونوع الدراسة والرقم الامتحاني.</p>
          <div class="empty-do"><button class="btn primary" @click="$refs.file.click()"><ic name="upload"/> اختيار ملف</button></div>
          <input type="file" ref="file" accept=".xlsx,.xlsm,.csv,.txt,.xls,text/csv,text/plain" hidden @change="chosen">
          <p class="mt-8" v-if="file">الملف: <b>{{ file }}</b></p>
        </div>
        <field label="أو الصق قائمة شعبة واحدة"><textarea class="input" v-model="text" style="min-height:110px" placeholder="الاسم والرقم الامتحاني، كل طالب في سطر"></textarea></field>
        <div class="grid-3">
          <field label="المرحلة"><input class="input" v-model="stage" list="dept-stages" placeholder="المرحلة الثانية"></field>
          <field label="الدراسة"><select class="input" v-model="shift" :disabled="split"><option value="morning">صباحي</option><option value="evening">مسائي</option></select></field>
          <field label="الشعبة"><input class="input" v-model="name" :disabled="split" placeholder="أ"></field>
        </div>
        <datalist id="dept-stages"><option v-for="s in STAGES" :key="s" :value="s"/></datalist>
      </div>
      <div>
        <div class="row between" style="margin-bottom:8px"><b>ما سيُحفظ</b><span class="badge b-grey num" v-if="total">{{ F.students(total) }}</span></div>
        <div class="empty small drop" v-if="!groups.length">{{ items && items.length ? 'وجدنا ' + F.students(items.length) + '. اكتب اسم الشعبة.' : 'تظهر هنا كل شعبة وعدد طلابها قبل الحفظ' }}</div>
        <div class="table-wrap card" v-else style="max-height:330px" tabindex="0" role="region" aria-label="القوائم التي ستُحفظ"><table class="table">
          <thead><tr><th>القائمة</th><th>الطلبة</th><th>التغيير</th></tr></thead>
          <tbody><tr v-for="(g, i) in groups" :key="i"><td class="name-cell">شعبة {{ g.name }} - {{ SHIFT[g.shift] }}<small>{{ g.stage || 'بلا مرحلة' }}</small></td><td class="num">{{ g.items.length }}</td>
            <td class="small"><span class="text-bad" v-if="g.error">{{ g.error }}</span><template v-else-if="g.count"><span v-if="g.count.added">{{ g.count.added }} جديد </span><span v-if="g.count.changed">{{ g.count.changed }} تغيّرت بياناته </span><span v-if="g.count.removed" class="text-bad">{{ g.count.removed }} سيُحذف </span><span v-if="g.count.same" class="muted">{{ g.count.same }} كما هو</span></template></td></tr></tbody></table></div>
        <label class="check mt-12" v-if="groups.some((g) => g.count && (g.count.removed || keep))"><input type="checkbox" v-model="keep"><span>أبقِ في القائمة الطلاب غير الموجودين في الملف</span></label>
        <p class="hint mt-12">لكل طالب رمز شخصي واحد لكل مواد القسم. يبقى رمزه كما هو عند رفع قائمة جديدة.</p>
      </div>
    </div>
    <template #foot><button class="btn primary" :disabled="!ready || busy" @click="save">حفظ {{ groups.length ? F.count(groups.length, ['قائمة واحدة', 'قائمتين', 'قوائم', 'قائمة', 'قائمة']) : 'القوائم' }}</button><button class="btn" @click="$emit('close')">إلغاء</button><span class="grow"></span><button class="btn ghost" @click="template"><ic name="download"/> نموذج Excel</button></template>
  </modal>`,
};

/** The students of one official list: names, numbers and codes. */
const ListModal = {
  props: { id: String },
  emits: ['close', 'done'],
  data() { return { list: null, rows: [], show: false, busy: false, fresh: {}, STAGES }; },
  async mounted() {
    this.list = await call('dept:list', { id: this.id });
    this.rows = this.list.students.map((s) => ({ ...s }));
  },
  methods: {
    add() { this.rows.push({ id: '', name: '', studentNo: '', phone: '', code: '' }); this.$nextTick(() => { const all = this.$refs.body.querySelectorAll('.f-name'); all[all.length - 1].focus(); }); },
    async code(r) {
      if (!(await ask({ title: 'رمز جديد', message: `رمز ${r.name} الجديد يعمل في كل مواد القسم بعد أن يطبّق الأساتذة تغيير القائمة، ويتوقف القديم.`, okText: 'رمز جديد' }))) return;
      r.code = randomCode();
      this.fresh[r.id] = true;
      this.show = true;
    },
    async save() {
      this.busy = true;
      try {
        const { id, stage, shift, name } = this.list;
        const r = await call('dept:previewList', { list: { id, stage, shift, name }, items: this.rows.filter((x) => x.name.trim()) });
        await call('dept:saveLists', { lists: [r.list] });
        toast('حُفظت القائمة', 'ok');
        this.$emit('done');
      } finally { this.busy = false; }
    },
    async drop() {
      if (!(await ask({ title: 'حذف القائمة الرسمية', message: `تُحذف قائمة ${this.list.label} من القسم فقط، وتبقى عند الأساتذة شعبهم وسجلات الحضور.`, okText: 'حذف', danger: true }))) return;
      await call('dept:deleteList', { id: this.id });
      toast('حُذفت القائمة', 'ok');
      this.$emit('done');
    },
  },
  template: `
  <modal :title="list ? [list.stage, list.label].filter(Boolean).join('، ') : 'القائمة'" xwide icon="register" @close="$emit('close')">
    <div v-if="!list" class="empty"><div class="loader"></div></div>
    <template v-else>
      <div class="grid-3" style="margin-bottom:14px">
        <field label="المرحلة"><input class="input slim" v-model="list.stage" list="list-stages"></field>
        <field label="الدراسة"><select class="input slim" v-model="list.shift"><option value="morning">صباحي</option><option value="evening">مسائي</option></select></field>
        <field label="الشعبة"><input class="input slim" v-model="list.name"></field>
      </div>
      <datalist id="list-stages"><option v-for="s in STAGES" :key="s" :value="s"/></datalist>
      <div class="table-wrap card" style="max-height:52vh"><table class="table compact"><thead><tr><th class="n">ت</th><th>الاسم</th><th>الرقم الامتحاني</th><th>الهاتف</th><th>الرمز <button class="btn ghost sm icon" @click="show = !show" :aria-label="show ? 'إخفاء الرموز' : 'إظهار الرموز'"><ic :name="show ? 'eyeOff' : 'eye'"/></button></th><th><span class="sr-only">أوامر</span></th></tr></thead>
        <tbody ref="body"><tr v-for="(r, i) in rows" :key="r.id || i"><td class="n num">{{ i + 1 }}</td><td><input class="input slim f-name" v-model="r.name" :aria-label="'اسم الطالب ' + (i + 1)" style="min-width:210px"></td><td><input class="input slim ltr" v-model="r.studentNo" :aria-label="'الرقم الامتحاني ' + (i + 1)" style="min-width:120px"></td><td><input class="input slim ltr" v-model="r.phone" :aria-label="'هاتف ' + (i + 1)" style="min-width:130px"></td>
          <td class="ltr num"><b v-if="show && r.code" class="code" :class="{ 'text-ok': fresh[r.id] }">{{ r.code }}</b><span v-else class="none">••••••</span></td>
          <td><div class="actions"><button class="btn ghost sm icon" v-if="r.id" title="رمز جديد" :aria-label="'رمز جديد: ' + r.name" @click="code(r)"><ic name="refresh"/></button><button class="btn ghost sm icon" title="حذف" :aria-label="'حذف ' + r.name" @click="rows.splice(i, 1)"><ic name="trash"/></button></div></td></tr></tbody></table></div>
      <button class="btn sm mt-12" @click="add"><ic name="plus"/> إضافة طالب</button>
    </template>
    <template #foot v-if="list"><button class="btn primary" :disabled="busy" @click="save">حفظ القائمة</button><button class="btn" @click="$emit('close')">إلغاء</button><span class="grow"></span><button class="btn danger-ghost" @click="drop"><ic name="trash"/> حذف القائمة</button></template>
  </modal>`,
};

/** Not in a department yet: join one, or start one. */
const Setup = {
  data() { return { code: '', busy: false, f: { department: '', college: '', university: '' } }; },
  methods: {
    async join() {
      this.busy = true;
      try { setDept(await call('dept:join', { code: this.code })); toast('أُرسل طلبك إلى رئيس القسم', 'ok'); } finally { this.busy = false; }
    },
    async create() {
      this.busy = true;
      try {
        setDept(await call('dept:create', { info: { ...this.f, head: S.account.displayName } }));
        toast('أُنشئ القسم. أرسل رمز الانضمام إلى الأساتذة', 'ok', 5000);
        go('dept', { tab: 'members' }, { replace: true });
      } finally { this.busy = false; }
    },
  },
  template: `
  <div class="setup">
    <p style="margin-bottom:18px;max-width:46em">إذا انضم أساتذة القسم إلى قسم واحد هنا، تصلهم القوائم الرسمية مباشرة، وتكون قواعد الغياب واحدة، ويرى رئيس القسم ومسؤول الغياب الحضور والإنذارات في كل المواد. ويبقى لكل أستاذ حسابه وشعبه كما هي.</p>
    <div class="choices">
      <form class="card card-pad col" @submit.prevent="join">
        <h2 style="font-size:18px">الانضمام إلى قسم</h2>
        <field label="رمز القسم" hint="تأخذه من رئيس القسم أو مسؤول الغياب."><input class="input ltr" v-model="code" style="text-align:center;letter-spacing:3px;font-weight:700" placeholder="ABCD-1234" autocomplete="off"></field>
        <button class="btn primary" :disabled="busy || code.trim().length < 6">إرسال طلب الانضمام</button>
      </form>
      <form class="card card-pad col" @submit.prevent="create">
        <h2 style="font-size:18px">إنشاء قسم</h2>
        <field label="اسم القسم"><input class="input" v-model="f.department" placeholder="قسم علوم الحاسوب"></field>
        <div class="grid-2"><field label="الكلية"><input class="input" v-model="f.college" placeholder="كلية العلوم"></field><field label="الجامعة"><input class="input" v-model="f.university" placeholder="جامعة ..."></field></div>
        <button class="btn" :disabled="busy || f.department.trim().length < 2">إنشاء القسم وإدارته</button>
      </form>
    </div>
  </div>`,
};

/** What a teacher sees of the department: its lists and rules. */
const MemberView = {
  data() { return { busy: '' }; },
  methods: {
    async take(g) {
      this.busy = g.id;
      try {
        const r = await call('dept:takeList', { id: g.id });
        toast(`${r.section.label}: أُضيف ${F.students(r.added)}`, 'ok');
        go('section', { id: r.section.id });
      } finally { this.busy = ''; }
    },
    async leave() {
      if (!(await ask({ title: 'مغادرة القسم', message: 'لن يرى القسم حضور شعبك بعد الآن، ولن تصلك تغييرات القوائم الرسمية. تبقى شعبك وبياناتك كما هي.', okText: 'مغادرة', danger: true }))) return;
      setDept(await call('dept:leave'));
    },
  },
  template: `
  <div class="panels wide-start">
    <section class="card">
      <div class="card-head"><ic name="register"/><h2 class="grow">القوائم الرسمية</h2></div>
      <empty v-if="!S.dept.lists.length" icon="register" title="لم يرفع القسم قوائم بعد">تظهر هنا قوائم الشعب عندما يرفعها القسم، فتضيفها إلى شعبك بضغطة واحدة.</empty>
      <div class="table-wrap" v-else><table class="table"><tbody><tr v-for="g in S.dept.lists" :key="g.id"><td class="name-cell">{{ g.label }}<small>{{ g.stage }}</small></td><td class="num">{{ F.students(g.count) }}</td><td style="text-align:end"><button v-if="g.used" class="btn sm" @click="go('section', { id: g.used })">فتح الشعبة</button><button v-else class="btn sm primary" :disabled="!!busy" @click="take(g)"><ic name="plus"/> إضافتها إلى شعبي</button></td></tr></tbody></table></div>
    </section>
    <section class="card card-pad col">
      <div><h2 style="font-size:18px">{{ S.dept.info.department }}</h2><p class="muted">{{ [S.dept.info.college, S.dept.info.university].filter(Boolean).join('، ') }}</p></div>
      <div v-if="(S.dept.heads || []).length"><b class="label">إدارة القسم</b><p>{{ S.dept.heads.join('، ') }}</p></div>
      <p class="muted small">يرى القسم قوائم شعبك ومحاضراتها ونسبها. لا يرى رموز الطلاب الشخصية ولا ملاحظاتك عليهم.</p>
      <div><button class="btn danger-ghost sm" @click="leave">مغادرة القسم</button></div>
    </section>
  </div>`,
};

const HEAD_TABS = ['overview', 'students', 'lists', 'members', 'identity'];

export const DeptView = {
  components: { Setup, MemberView, PersonModal, TeacherModal, UploadModal, ListModal, CodesModal, IdentityForm, RulesForm },
  props: { tab: String, id: String },
  data() { return { v: null, busy: false, q: '', stage: '', least: 'all', person: null, teacher: null, upload: false, listId: null, codes: null, limit: 60, secret: null }; },
  computed: {
    role() { return S.dept.role; },
    t: {
      get() { return HEAD_TABS.includes(this.tab) ? this.tab : 'overview'; },
      set(v) { go('dept', { tab: v === 'overview' ? undefined : v }, { replace: true }); },
    },
    tabs() {
      return [
        { id: 'overview', label: 'المتابعة', icon: 'chart' },
        { id: 'students', label: 'الطلبة والإنذارات', icon: 'users', count: this.v ? this.v.totals.students : undefined },
        { id: 'lists', label: 'القوائم الرسمية', icon: 'register', count: S.dept.lists.length },
        { id: 'members', label: 'الأساتذة والانضمام', icon: 'userPlus', count: S.dept.waiting || undefined },
        { id: 'identity', label: 'الهوية والقواعد', icon: 'stamp' },
      ];
    },
    stages() { return [...new Set((this.v ? this.v.sections : []).map((s) => s.stage).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar')); },
    people() {
      if (!this.v) return [];
      const q = searchKey(this.q);
      const least = this.least === 'all' ? 0 : LEVEL[this.least].rank;
      return this.v.students.filter((x) => x.rank >= least && (!this.stage || x.stage === this.stage) && (!q || searchKey(x.name).includes(q) || searchKey(x.studentNo).includes(q)));
    },
    /** Everybody who teaches; a head without sections of their own only follows. */
    teachers() { return this.v.teachers.filter((x) => x.sections || x.role !== 'head'); },
    waiting() { return (S.dept.members || []).filter((m) => m.role === 'pending'); },
    team() { return (S.dept.members || []).filter((m) => m.role !== 'pending'); },
    both() { const s = new Set((this.v ? this.v.sections : []).map((x) => x.shift)); return s.size > 1; },
    invite() { return [`رمز الانضمام إلى ${S.dept.info.department} في نظام حاضر: ${S.dept.code}`, S.server && S.server.siteUrl && `الصفحة: ${S.server.siteUrl}`, 'من صفحة «القسم» اضغط «الانضمام إلى قسم» واكتب الرمز.'].filter(Boolean).join('\n'); },
  },
  created() { this.reload = debounce(() => this.load(false), 500); },
  mounted() { this.load(true); },
  watch: { 'S.recordTick'() { this.reload(); }, role() { this.load(true); }, q() { this.limit = 60; } },
  methods: {
    warnings,
    async load(pull) {
      if (this.role !== 'head') return;
      this.busy = !!pull;
      try {
        if (pull && !this.v) this.v = await call('dept:overview', {}, { silent: true }); // what is on this device, at once
        this.v = await call('dept:overview', { pull }, { silent: true });
      } catch (e) { /* no longer a head: the next answer of dept:get says so */ } finally { this.busy = false; }
    },
    async refresh() { setDept(await call('dept:refresh', {}, { silent: true }).catch(() => S.dept)); await this.load(true); },
    async role_(m, role) {
      if (role === 'none' && !(await ask({ title: m.role === 'pending' ? 'رفض الطلب' : 'إخراج من القسم', message: m.role === 'pending' ? `لن ينضم ${m.name} إلى القسم.` : `لن تظهر شعب ${m.name} في متابعة القسم. يبقى حسابه وبياناته كما هي.`, okText: m.role === 'pending' ? 'رفض' : 'إخراج', danger: true }))) return;
      setDept(await call('dept:member', { id: m.id, role }));
      toast(role === 'none' ? 'تم' : m.role === 'pending' ? `انضم ${m.name} إلى القسم` : 'تم الحفظ', 'ok');
      this.load(true);
    },
    async cancel() { setDept(await call('dept:leave')); },
    copyInvite() { navigator.clipboard.writeText(this.invite).then(() => toast('نُسخت الدعوة، أرسلها إلى أساتذة القسم', 'ok')).catch(() => {}); },
    async newCode() {
      if (!(await ask({ title: 'رمز انضمام جديد', message: 'يتوقف الرمز الحالي، ويبقى كل الأعضاء في القسم.', okText: 'رمز جديد' }))) return;
      setDept(await call('dept:newCode'));
    },
    async save(info) {
      setDept(await call('dept:save', { info: { ...S.dept.info, ...info } }));
      toast('تم حفظ بيانات القسم', 'ok');
    },
    async remove() {
      setDept(await call('dept:delete', { password: this.secret }));
      this.secret = null;
      toast('حُذف القسم، وبقيت حسابات الأساتذة وبياناتهم', 'ok', 5000);
      go('dept', {}, { replace: true });
    },
    after() { this.upload = false; this.listId = null; this.load(false); },
    rules() { return S.dept.info.rules || DEFAULT_RULES; },
  },
  template: `
  <div>
    <empty v-if="S.dept.available === false" icon="database" title="القسم يحتاج تحديث الخادم">شغّل ملف hadir.sql الجديد على قاعدة البيانات، ثم افتح هذه الصفحة من جديد.</empty>
    <setup v-else-if="!role"/>
    <div v-else-if="role === 'pending'" class="card"><empty icon="hourglass" title="طلبك عند رئيس القسم">يظهر القسم هنا عندما يقبل رئيس القسم انضمامك إلى {{ S.dept.info.department || 'القسم' }}.<template #do><button class="btn" @click="refresh"><ic name="refresh"/> تحديث</button><button class="btn danger-ghost" @click="cancel">إلغاء الطلب</button></template></empty></div>
    <member-view v-else-if="role === 'teacher'"/>

    <template v-else>
      <div class="banner info" v-if="S.dept.waiting && t !== 'members'"><ic name="userPlus"/><span class="grow">{{ F.teachers(S.dept.waiting) }} بانتظار موافقتك للانضمام إلى القسم.</span><button class="btn sm primary" @click="t = 'members'">مراجعة الطلبات</button></div>
      <tabs class="bare" :tabs="tabs" v-model="t" label="صفحات القسم"/>

      <template v-if="t === 'overview'">
        <div class="card empty" v-if="!v"><div class="loader"></div></div>
        <template v-else>
          <section class="card card-pad row wrap" style="gap:14px 34px">
            <dl class="figures grow">
              <div><dt>نسبة الحضور</dt><dd>{{ F.pct(v.totals.pct) }}</dd></div>
              <div><dt>أساتذة</dt><dd>{{ v.totals.teachers }}</dd></div>
              <div><dt>شعبة</dt><dd>{{ v.totals.sections }}</dd></div>
              <div><dt>طالب</dt><dd>{{ v.totals.students }}</dd></div>
              <div><dt>محاضرة</dt><dd>{{ v.totals.sessions }}</dd></div>
              <div><dt>اليوم</dt><dd>{{ v.totals.today }}</dd></div>
            </dl>
            <div class="figures-side">
              <span class="badge b-live" v-if="v.totals.live"><span class="live-dot"></span> يُؤخذ الحضور الآن في {{ F.sections(v.totals.live) }}</span>
              <div class="muted small" :class="{ 'mt-8': v.totals.live }">{{ v.error ? 'بدون اتصال، آخر البيانات ' : 'حُدّثت ' }}{{ F.rel(v.pulledAt) }} · <button class="link" @click="refresh" :disabled="busy">{{ busy ? 'جارٍ التحديث...' : 'تحديث الآن' }}</button></div>
            </div>
          </section>
          <div class="card mt-16" v-if="!v.totals.sessions"><empty icon="chart" title="لا توجد محاضرات في القسم بعد">أرسل رمز الانضمام إلى الأساتذة وارفع القوائم الرسمية. تظهر المتابعة هنا مع أول محاضرة.<template #do><button class="btn primary" @click="t = 'members'">رمز الانضمام</button><button class="btn" @click="t = 'lists'">القوائم الرسمية</button></template></empty></div>
          <template v-else>
            <div class="panels wide-start mt-16">
              <section class="card"><div class="card-head"><ic name="trend"/><h2>الحضور أسبوعاً بعد أسبوع</h2></div><div class="card-body"><week-chart v-if="v.weeks.length > 1" :weeks="v.weeks" :shifts="both"/><empty v-else icon="trend" title="يظهر المنحنى بعد الأسبوع الثاني"/></div></section>
              <section class="card"><div class="card-head"><ic name="users"/><h2 class="grow">الطلبة حسب أشد حالة في مادة</h2></div><div class="card-body"><levels-bar :levels="v.levels"/><button class="link mt-16" @click="least = 'notice'; t = 'students'">عرض من بلغ التنبيه أو أكثر</button></div></section>
            </div>
            <section class="card mt-16"><div class="card-head"><ic name="user"/><h2 class="grow">الأساتذة</h2><button class="btn sm" @click="go('reports', { kind: 'dept' })"><ic name="printer"/> تقرير المتابعة</button></div>
              <div class="table-wrap" tabindex="0" role="region" aria-label="الأساتذة"><table class="table"><thead><tr><th>الأستاذ</th><th>الشعب</th><th class="hide-s">الطلبة</th><th>المحاضرات</th><th>نسبة الحضور</th><th class="hide-s">تنبيه وإنذار</th><th class="hide-s">راسب بالغياب</th><th>آخر محاضرة</th></tr></thead>
                <tbody><tr v-for="x in teachers" :key="x.acc" class="clickable" @click="teacher = x"><td class="name-cell"><button class="name-btn" @click.stop="teacher = x">{{ x.teacher }}</button><small>{{ x.subject }}</small></td><td class="num">{{ x.sections }}</td><td class="num hide-s">{{ x.students }}</td><td class="num">{{ x.sessions }}</td><td><meter-bar :value="x.pct"/></td><td class="num hide-s">{{ x.levels.notice + x.levels.first + x.levels.final || '' }}</td><td class="num hide-s">{{ x.levels.fail || '' }}</td><td class="muted">{{ x.lastAt ? F.rel(x.lastAt) : 'لم يبدأ' }}</td></tr></tbody></table></div>
            </section>
            <section class="card mt-16"><div class="card-head"><ic name="history"/><h2>آخر المحاضرات في القسم</h2></div>
              <div class="table-wrap" tabindex="0" role="region" aria-label="آخر المحاضرات"><table class="table"><thead><tr><th>الوقت</th><th>المادة</th><th>الشعبة</th><th>الحاضرون</th></tr></thead><tbody><tr v-for="l in v.lectures.slice(0, 12)" :key="l.id"><td class="num">{{ F.weekday(l.at) }} <span class="ltr">{{ F.dayMonth(l.at) }}</span>، {{ F.time(l.at) }}</td><td class="name-cell">{{ l.subject }}<small>{{ l.teacher }}</small></td><td>{{ [l.stage, l.section].filter(Boolean).join('، ') }}</td><td class="num"><span class="badge b-live" v-if="l.status === 'open'"><span class="live-dot"></span> جارٍ</span> {{ l.here }} من {{ l.all }}</td></tr></tbody></table></div>
            </section>
          </template>
        </template>
      </template>

      <section class="card" v-else-if="t === 'students'">
        <div class="toolbar">
          <input class="input slim search" type="search" v-model="q" placeholder="بحث بالاسم أو الرقم الامتحاني" aria-label="بحث في الطلبة">
          <select class="input slim" style="width:auto" v-model="stage" v-if="stages.length" aria-label="المرحلة"><option value="">كل المراحل</option><option v-for="s in stages" :key="s" :value="s">{{ s }}</option></select>
          <select class="input slim" style="width:auto" v-model="least" aria-label="الحالة"><option value="all">كل الطلبة</option><option value="notice">بلغ التنبيه أو أكثر</option><option value="first">الإنذارات والراسبون</option><option value="fail">الراسبون بالغياب</option></select>
          <span class="muted small">{{ F.students(people.length) }}</span><span class="grow"></span>
          <button class="btn sm" @click="go('reports', { kind: 'dept-absences' })"><ic name="printer"/> القائمة الرسمية</button>
          <button class="btn sm" @click="go('reports', { kind: 'dept-letters' })"><ic name="letter"/> كتب التنبيه</button>
        </div>
        <empty v-if="!people.length" icon="users" :title="v && v.totals.students ? 'لا أحد بهذا البحث' : 'لا يوجد طلبة بعد'"/>
        <div class="table-wrap" v-else><table class="table"><thead><tr><th>الطالب</th><th class="hide-s">المرحلة</th><th class="hide-s">المواد التي بلغ فيها التنبيه</th><th>الحالة</th></tr></thead>
          <tbody><tr v-for="x in people.slice(0, limit)" :key="x.key" class="clickable" @click="person = x"><td class="name-cell"><button class="name-btn" @click.stop="person = x">{{ x.name }}</button><small class="ltr num">{{ x.studentNo }}</small></td><td class="hide-s">{{ x.stage }}<div class="muted small">{{ SHIFT[x.shift] }}</div></td>
            <td class="hide-s"><div class="subj"><span v-for="i in warnings(x).slice(0, 4)" :key="i.acc + i.sectionId">{{ i.subject }} <b class="num">{{ F.pct(F.share(i.stats)) }}</b></span><span class="muted small" style="background:none;padding:0" v-if="!warnings(x).length">في {{ F.count(x.items.length, ['مادة واحدة', 'مادتين', 'مواد', 'مادة', 'مادة']) }}، حضوره {{ F.pct(x.pct) }}</span></div></td><td><level-tag :level="x.level"/></td></tr></tbody></table></div>
        <div class="center" style="padding:12px" v-if="people.length > limit"><button class="btn sm" @click="limit += 100">عرض المزيد ({{ people.length - limit }})</button></div>
      </section>

      <section class="card" v-else-if="t === 'lists'">
        <div class="toolbar"><p class="muted small grow">يأخذ الأساتذة شعبهم من هذه القوائم. وعند تغييرها يصل تنبيه لكل أستاذ ليراجع الفرق.</p>
          <button class="btn sm" v-if="S.dept.lists.length" @click="codes = S.dept.lists"><ic name="key"/> رموز كل الطلبة</button><button class="btn sm primary" @click="upload = true"><ic name="upload"/> رفع القوائم</button></div>
        <empty v-if="!S.dept.lists.length" icon="register" title="لا توجد قوائم رسمية بعد">ارفع ملف شعبة التسجيل مرة واحدة، فتصل الأسماء والرموز إلى كل أستاذ دون أن يكتبها.<template #do><button class="btn primary" @click="upload = true"><ic name="upload"/> رفع القوائم</button></template></empty>
        <div class="table-wrap" v-else><table class="table"><thead><tr><th>القائمة</th><th>الطلبة</th><th><span class="sr-only">أوامر</span></th></tr></thead><tbody><tr v-for="g in S.dept.lists" :key="g.id" class="clickable" @click="listId = g.id"><td class="name-cell"><button class="name-btn" @click.stop="listId = g.id">{{ [g.stage, g.label].filter(Boolean).join('، ') }}</button></td><td class="num">{{ g.count }}</td><td @click.stop><div class="actions"><button class="btn sm" :aria-label="'رموز ' + g.label" @click="codes = [g]"><ic name="key"/><span class="hide-s">الرموز</span></button><button class="btn sm hide-s" @click="listId = g.id"><ic name="pencil"/> تعديل</button></div></td></tr></tbody></table></div>
      </section>

      <div class="panels wide-start" v-else-if="t === 'members'">
        <div class="col">
          <section class="card" v-if="waiting.length"><div class="card-head"><ic name="userPlus"/><h2>طلبات الانضمام</h2></div>
            <div class="table-wrap"><table class="table"><tbody><tr v-for="m in waiting" :key="m.id"><td class="name-cell">{{ m.name }}<small>{{ m.subject }}<template v-if="m.username"> · <span class="ltr">{{ m.username }}</span></template></small></td><td><div class="actions"><button class="btn ok sm" @click="role_(m, 'teacher')"><ic name="check"/> قبول</button><button class="btn sm danger-ghost" @click="role_(m, 'none')">رفض</button></div></td></tr></tbody></table></div>
          </section>
          <section class="card"><div class="card-head"><ic name="users"/><h2>أعضاء القسم</h2></div>
            <div class="table-wrap"><table class="table"><thead><tr><th>الاسم</th><th>الصلاحية</th><th><span class="sr-only">أوامر</span></th></tr></thead><tbody><tr v-for="m in team" :key="m.id"><td class="name-cell">{{ m.name }}<small>{{ m.subject }}</small></td><td><select class="input slim" style="width:auto" :value="m.role" @change="role_(m, $event.target.value).catch(() => { $event.target.value = m.role; })" :aria-label="'صلاحية ' + m.name"><option value="teacher">أستاذ مادة</option><option value="head">إدارة القسم</option></select></td><td><div class="actions"><button class="btn ghost sm icon" v-if="m.id !== S.account.id" title="إخراج من القسم" :aria-label="'إخراج ' + m.name + ' من القسم'" @click="role_(m, 'none')"><ic name="userMinus"/></button></div></td></tr></tbody></table></div>
            <p class="hint" style="padding:12px 20px">إدارة القسم (رئيس القسم، المقرر، مسؤول الغياب) ترى كل المواد وتغيّر القوائم والقواعد. أستاذ المادة يرى شعبه فقط.</p>
          </section>
        </div>
        <section class="card card-pad col center">
          <h2 style="font-size:17px">رمز انضمام الأساتذة</h2>
          <div class="join-code">{{ S.dept.code }}</div>
          <p class="muted small">يكتبه الأستاذ في صفحة «القسم» أو عند إنشاء حسابه، ثم تقبل طلبه هنا.</p>
          <div class="row wrap" style="justify-content:center"><button class="btn primary" @click="copyInvite"><ic name="copy"/> نسخ الدعوة</button><button class="btn" @click="newCode"><ic name="refresh"/> رمز جديد</button></div>
        </section>
      </div>

      <div class="panels two" v-else>
        <section class="card"><div class="card-head"><ic name="stamp"/><h2>هوية القسم على الوثائق</h2></div><div class="card-body"><identity-form :value="S.dept.info" dept @save="save"/></div></section>
        <div class="col">
          <section class="card"><div class="card-head"><ic name="bell"/><h2>قواعد الغياب لكل أساتذة القسم</h2></div><div class="card-body"><rules-form :value="rules()" percents @save="(r) => save({ rules: r })"/></div></section>
          <section class="card card-pad"><h2 style="font-size:16px">حذف القسم</h2><p class="muted small">تُحذف القوائم الرسمية ومتابعة القسم. تبقى حسابات الأساتذة وشعبهم وسجلات الحضور.</p><button class="btn danger-ghost sm mt-12" @click="secret = ''"><ic name="trash"/> حذف القسم</button></section>
        </div>
      </div>

      <person-modal v-if="person" :x="person" @close="person = null"/>
      <teacher-modal v-if="teacher" :t="teacher" :sections="v.sections.filter((s) => s.acc === teacher.acc)" @close="teacher = null"/>
      <upload-modal v-if="upload" @close="upload = false" @done="after"/>
      <list-modal v-if="listId" :id="listId" @close="listId = null" @done="after"/>
      <codes-modal v-if="codes" :lists="codes" @done="codes = null"/>
      <modal v-if="secret !== null" title="حذف القسم نهائياً" icon="lock" @close="secret = null"><form id="dept-del" @submit.prevent="remove"><field label="كلمة مرور حسابك للتأكيد"><input class="input" type="password" v-model="secret" autocomplete="current-password"></field></form><template #foot><button class="btn danger" form="dept-del" :disabled="!secret">حذف القسم</button><button class="btn" @click="secret = null">إلغاء</button></template></modal>
    </template>
  </div>`,
};
