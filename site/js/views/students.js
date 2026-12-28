/* نوافذ الشعبة: إضافة الطلاب، وتعديل طالب، وسجل حضوره، وتعديل الشعبة، ومراجعة تغيير القائمة الرسمية. */
import { S, F, LEVEL, toast, call, ask, print, debounce } from '../ui/store.js';
import { sortAbsences } from '../ui/print.js';
import { examKey } from '../core/arabic.js';

export const STAGES = ['المرحلة الأولى', 'المرحلة الثانية', 'المرحلة الثالثة', 'المرحلة الرابعة', 'المرحلة الخامسة', 'المرحلة السادسة'];

export const AddStudentsModal = {
  props: { section: Object },
  emits: ['close', 'done'],
  data() { return { tab: this.section.grp || !S.dept.lists.length ? 'paste' : 'dept', text: '', items: [], file: '', busy: false, listId: '', list: null }; },
  computed: {
    tabs() {
      return [{ id: 'paste', label: 'لصق من Excel أو كتابة', icon: 'pencil' }, { id: 'file', label: 'رفع ملف Excel', icon: 'sheet' }, ...(S.dept.lists.length ? [{ id: 'dept', label: 'من قوائم القسم', icon: 'dept' }] : [])];
    },
    noExam() { return this.items.filter((it) => !examKey(it.studentNo)).length; },
    withCode() { return this.tab === 'dept' ? 0 : this.items.filter((it) => it.code).length; },
    dupes() {
      const seen = new Map();
      for (const it of this.items) { const k = examKey(it.studentNo); if (k) seen.set(k, (seen.get(k) || 0) + 1); }
      return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k));
    },
  },
  created() { this.parse = debounce(this.parseNow, 250); },
  watch: {
    text() { this.parse(); },
    tab(t) { this.items = []; this.file = ''; this.listId = ''; if (t === 'paste') this.parseNow(); },
    async listId(id) {
      this.list = id ? await call('dept:list', { id }) : null;
      this.items = this.list ? this.list.students : [];
    },
  },
  methods: {
    async parseNow() {
      this.items = this.text.trim() ? await call('students:parseText', { text: this.text }, { silent: true }).catch(() => []) : [];
    },
    pickFile() { this.$refs.file.click(); },
    async fileChosen(e) {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const r = await call('students:importFile', { file });
      if (r) { this.file = r.file; this.items = r.items; if (!r.items.length) toast('لم يتم العثور على أسماء في الملف', 'bad'); }
    },
    async template() { if (await call('students:template')) toast('تم تنزيل النموذج', 'ok'); },
    isDupe(it) { return this.dupes.has(examKey(it.studentNo)); },
    async save() {
      if (!this.items.length) return;
      if (this.dupes.size && !(await ask({ title: 'أرقام امتحانية مكررة', message: `في القائمة ${this.dupes.size} رقم امتحاني مكرر (معلَّم بالأحمر). الطالب الثاني صاحب الرقم نفسه لن يُضاف، وتُكمَّل بياناته في الطالب الأول. هل تريد المتابعة؟`, okText: 'متابعة' }))) return;
      this.busy = true;
      try {
        const r = this.list ? await call('dept:takeList', { id: this.list.id, sectionId: this.section.id }) : await call('students:add', { sectionId: this.section.id, items: this.items });
        const parts = [r.added ? `أُضيف ${F.students(r.added)}` : 'لا يوجد طالب جديد في القائمة'];
        if (r.updated) parts.push(`واكتملت بيانات ${F.students(r.updated)}`);
        if (r.skipped && r.skipped.length) parts.push(`و${F.students(r.skipped.length)} موجودون مسبقاً`);
        toast(parts.join('، '), 'ok', 5000);
        this.$emit('done');
      } finally {
        this.busy = false;
      }
    },
  },
  template: `
  <modal :title="'إضافة طلاب إلى ' + section.label" wide icon="users" @close="$emit('close')">
    <tabs class="bare" :tabs="tabs" v-model="tab" label="طريقة الإضافة"/>
    <div class="grid-2 start">
      <div>
        <template v-if="tab === 'paste'">
          <textarea class="input" v-model="text" aria-label="قائمة الطلاب" placeholder="انسخ من ملف العمادة أعمدة الاسم والرقم الامتحاني ورقم الهاتف والصقها هنا،&#10;أو اكتب كل طالب في سطر:&#10;أحمد علي حسين 2025001 07701234567&#10;زينب كريم عبد الله 2025002 07801234567" style="min-height:300px" autofocus></textarea>
          <p class="hint mt-8">يتعرف النظام على الأعمدة وحده ويحذف الترقيم. يمكنك لصق القائمة مرة أخرى لاحقاً: الطالب الموجود لا يتكرر، وتُكمَّل أرقامه الناقصة.</p>
        </template>
        <template v-else-if="tab === 'file'">
          <div class="empty drop">
            <ic name="sheet"/>
            <h3>ملف Excel أو CSV</h3>
            <p>يتعرف النظام على أعمدة الاسم والرقم الامتحاني ورقم الهاتف من عناوينها</p>
            <div class="empty-do"><button class="btn primary" @click="pickFile"><ic name="upload"/> اختيار ملف</button></div>
            <input type="file" ref="file" accept=".xlsx,.xlsm,.csv,.txt,.xls,text/csv,text/plain" hidden @change="fileChosen">
            <p class="mt-12" v-if="file">الملف: <b>{{ file }}</b></p>
          </div>
          <button class="btn ghost sm mt-12" @click="template"><ic name="download"/> تنزيل نموذج Excel جاهز</button>
        </template>
        <template v-else>
          <field label="القائمة الرسمية"><select class="input" v-model="listId"><option value="" disabled>اختر القائمة</option><option v-for="g in S.dept.lists" :key="g.id" :value="g.id">{{ [g.stage, g.label].filter(Boolean).join('، ') }} ({{ g.count }})</option></select></field>
          <p class="hint mt-12">تأتي الأسماء والأرقام الامتحانية والرموز الشخصية كما رفعها القسم. رمز الطالب واحد في كل المواد، وإذا غيّر القسم القائمة يظهر لك تنبيه لمراجعة الفرق.</p>
        </template>
      </div>
      <div>
        <div class="row between" style="margin-bottom:8px"><b>المعاينة</b><span class="badge b-grey num">{{ F.students(items.length) }}</span></div>
        <div class="preview-list" v-if="items.length" style="max-height:300px" tabindex="0" role="region" aria-label="معاينة القائمة">
          <div v-for="(it, i) in items" :key="i">
            <span class="n num">{{ i + 1 }}</span>
            <span class="grow">{{ it.name }}</span>
            <span v-if="!it.studentNo" class="badge b-absent">بلا رقم امتحاني</span>
            <span v-else class="ltr num" :class="{ 'text-bad': isDupe(it) }" :title="isDupe(it) ? 'رقم مكرر' : 'الرقم الامتحاني'">{{ it.studentNo }}</span>
            <span v-if="it.phone" class="muted ltr num" title="رقم الهاتف">{{ it.phone }}</span>
            <span v-if="it.code && tab !== 'dept'" class="badge b-ok" title="الرمز الشخصي من القائمة"><ic name="key"/> رمزه من القائمة</span>
          </div>
        </div>
        <div class="empty small drop" v-else>تظهر القائمة هنا قبل إضافتها</div>
        <p class="small mt-8 text-bad" v-if="noExam"><b class="num">{{ noExam }}</b> بلا رقم امتحاني: لن يستطيعوا تسجيل حضورهم حتى تضيف أرقامهم.</p>
        <p class="small mt-8 muted" v-if="withCode"><b class="num">{{ withCode }}</b> طالب رمزه الشخصي موجود في القائمة، والباقون يُنشئ النظام رموزهم.</p>
        <p class="small mt-8 text-bad" v-if="dupes.size"><b class="num">{{ dupes.size }}</b> رقم امتحاني مكرر في القائمة (بالأحمر). تأكد منها قبل الإضافة.</p>
      </div>
    </div>
    <template #foot>
      <button class="btn primary" :disabled="!items.length || busy" @click="save"><ic name="plus"/> إضافة {{ items.length ? F.students(items.length) : 'الطلاب' }}</button>
      <button class="btn" @click="$emit('close')">إلغاء</button>
    </template>
  </modal>`,
};

export const StudentModal = {
  props: { student: Object },
  emits: ['close', 'done'],
  data() {
    const st = this.student;
    return { f: { name: st.name, studentNo: st.studentNo || '', phone: st.phone || '', notes: st.notes || '', sectionId: st.sectionId }, busy: false };
  },
  methods: {
    async save() {
      this.busy = true;
      try {
        await call('students:update', { id: this.student.id, patch: this.f });
        toast('تم حفظ بيانات الطالب', 'ok');
        this.$emit('done');
      } finally { this.busy = false; }
    },
    async remove() {
      if (!(await ask({ title: 'حذف الطالب', message: `سيُحذف ${this.student.name} وكل سجلات حضوره من هذه المادة. لا يمكن التراجع.`, okText: 'حذف', danger: true }))) return;
      await call('students:delete', { ids: [this.student.id] });
      toast('تم حذف الطالب', 'ok');
      this.$emit('done');
    },
  },
  template: `
  <modal title="بيانات الطالب" icon="user" @close="$emit('close')">
    <form class="col" id="student-form" @submit.prevent="save">
      <field label="الاسم"><input class="input" v-model="f.name"></field>
      <div class="grid-2">
        <field label="الرقم الامتحاني"><input class="input ltr" v-model="f.studentNo" inputmode="numeric" placeholder="مطلوب لتسجيل الحضور"></field>
        <field label="رقم الهاتف"><input class="input ltr" v-model="f.phone" type="tel" inputmode="tel" placeholder="اختياري"></field>
      </div>
      <div class="grid-2">
        <field label="الشعبة"><select class="input" v-model="f.sectionId"><option v-for="s in S.sections" :key="s.id" :value="s.id">{{ s.label }}</option></select></field>
        <field label="ملاحظات"><input class="input" v-model="f.notes"></field>
      </div>
      <p class="hint">يدخل الطالب صفحة الطالب بالرقم الامتحاني والرمز الشخصي. تجد رمزه في أيقونة المفتاح بجانب اسمه.</p>
    </form>
    <template #foot>
      <button class="btn primary" :disabled="busy" form="student-form">حفظ</button>
      <button class="btn" @click="$emit('close')">إلغاء</button>
      <span class="grow"></span>
      <button class="btn danger-ghost" @click="remove"><ic name="trash"/> حذف الطالب</button>
    </template>
  </modal>`,
};

/** One student in this subject: the count, what is left before failing, and every lecture. */
export const HistoryModal = {
  props: { studentId: String },
  emits: ['close'],
  data() { return { d: null }; },
  async mounted() { this.d = await call('student:history', { id: this.studentId }); },
  computed: {
    st() { return this.d.student.stats; },
    section() { return S.sections.find((s) => s.id === this.d.student.sectionId); },
    warned() { return LEVEL[this.st.level].rank >= LEVEL.notice.rank; },
    left() {
      const n = this.st.left;
      return this.st.level === 'fail' ? 'تجاوز الحد المسموح به للغياب.' : n == null ? '' : n ? `يستطيع أن يغيب ${F.lectures(n)} بعد بلا عذر قبل الرسوب بالغياب.` : 'أي غياب آخر بلا عذر يجعله راسباً بالغياب.';
    },
  },
  methods: {
    letter() {
      const { student } = this.d;
      const rows = sortAbsences([{ name: student.name, studentNo: student.studentNo, section: this.section.label, stage: this.section.stage || '', subject: S.account.subject, teacher: S.account.displayName, hours: this.section.rules.hours, rules: this.section.rules, stats: this.st }]);
      print('letters', { identity: S.identity, rows, fileName: `${LEVEL[this.st.level].action} ${student.name}` });
    },
  },
  template: `
  <modal :title="d ? d.student.name : 'سجل الطالب'" icon="history" @close="$emit('close')">
    <div v-if="!d" class="empty"><div class="loader"></div></div>
    <template v-else>
      <dl class="figures">
        <div><dt>حضور</dt><dd>{{ st.present + st.late }}</dd></div>
        <div><dt>غياب بلا عذر</dt><dd>{{ st.missed }}</dd></div>
        <div v-if="st.excused"><dt>غياب بعذر</dt><dd>{{ st.excused }}</dd></div>
        <div v-if="st.total"><dt>من {{ st.base }} محاضرة</dt><dd>{{ st.absencePct }}%</dd></div>
        <div style="margin-inline-start:auto;justify-content:center"><level-tag :level="st.level"/></div>
      </dl>
      <p class="mt-12" v-if="left">{{ left }}</p>
      <empty v-if="!d.items.length" icon="calendar" title="لا توجد محاضرات مسجّلة بعد"/>
      <div class="preview-list mt-16" style="max-height:330px" tabindex="0" role="region" aria-label="كل المحاضرات" v-else>
        <div v-for="it in d.items" :key="it.sessionId">
          <span class="grow">{{ F.dateMid(it.startedAt) }} <span class="muted small">{{ F.time(it.startedAt) }}</span></span>
          <span v-if="!it.counted" class="badge b-grey">قبل إضافته</span>
          <template v-else>
            <span class="muted small" v-if="it.record && it.record.method">{{ METHOD[it.record.method] }}</span>
            <span class="badge" :class="'b-' + (it.record ? it.record.status : 'absent')">{{ STATUS[it.record ? it.record.status : 'absent'].label }}</span>
          </template>
        </div>
      </div>
    </template>
    <template #foot v-if="d && warned"><button class="btn primary" @click="letter"><ic name="letter"/> طباعة كتاب {{ LEVEL[st.level].action === 'راسب بالغياب' ? 'الرسوب بالغياب' : 'ال' + LEVEL[st.level].action }}</button><button class="btn" @click="$emit('close')">إغلاق</button></template>
  </modal>`,
};

/** Name, stage and the number of lectures planned for the term. */
export const SectionModal = {
  props: { section: Object },
  emits: ['close', 'done'],
  data() { return { f: { name: this.section.name, stage: this.section.stage || '', planned: this.section.planned || '' }, STAGES, busy: false }; },
  computed: { usual() { return S.settings.absence && S.settings.absence.planned != null ? S.settings.absence.planned : 15; } },
  methods: {
    async save() {
      this.busy = true;
      try {
        await call('sections:update', { id: this.section.id, patch: { ...this.f, planned: Number(this.f.planned) || 0 } });
        toast('تم حفظ بيانات الشعبة', 'ok');
        this.$emit('done');
      } finally { this.busy = false; }
    },
  },
  template: `
  <modal :title="'تعديل ' + section.label" icon="pencil" @close="$emit('close')">
    <form class="col" id="section-form" @submit.prevent="save">
      <div class="grid-2">
        <field label="اسم الشعبة"><input class="input" v-model="f.name" maxlength="30"></field>
        <field label="المرحلة"><input class="input" v-model="f.stage" list="stages" maxlength="40" placeholder="المرحلة الثانية"></field>
      </div>
      <datalist id="stages"><option v-for="s in STAGES" :key="s" :value="s"/></datalist>
      <field label="المحاضرات المقررة في الفصل" :hint="'تُحسب نسبة الغياب من هذا العدد. اتركه فارغاً لاستعمال العدد العام في الإعدادات (' + (usual || 'المحاضرات المقامة') + ').'"><input class="input" type="number" min="0" max="200" v-model="f.planned" :placeholder="usual" style="max-width:160px"></field>
    </form>
    <template #foot><button class="btn primary" :disabled="busy" form="section-form">حفظ</button><button class="btn" @click="$emit('close')">إلغاء</button></template>
  </modal>`,
};

const FIELD = { name: 'الاسم', studentNo: 'الرقم الامتحاني', phone: 'الهاتف', code: 'الرمز الشخصي' };

/** The department changed its official list: what is different here, and what to do with it. */
export const DiffModal = {
  props: { section: Object },
  emits: ['close', 'done'],
  data() { return { d: null, remove: [], busy: false }; },
  async mounted() { this.d = await call('dept:listDiff', { sectionId: this.section.id }).catch(() => { this.$emit('close'); return null; }); },
  methods: {
    what(c) { return Object.entries(c.patch).map(([k, v]) => (k === 'code' ? 'رمز شخصي جديد' : `${FIELD[k]}: ${v}`)).join('، '); },
    async apply() {
      this.busy = true;
      try {
        await call('dept:applyDiff', { sectionId: this.section.id, remove: this.remove });
        toast('صارت قائمتك مطابقة للقائمة الرسمية', 'ok');
        this.$emit('done');
      } finally { this.busy = false; }
    },
  },
  template: `
  <modal title="الفرق عن القائمة الرسمية" wide icon="register" @close="$emit('close')">
    <div v-if="!d" class="empty"><div class="loader"></div></div>
    <div v-else class="col">
      <p v-if="!d.total">قائمتك مطابقة للقائمة الرسمية.</p>
      <section v-if="d.added.length"><h3 class="label">سيُضافون ({{ d.added.length }})</h3><div class="preview-list mt-8" style="max-height:170px"><div v-for="s in d.added" :key="s.id"><span class="grow">{{ s.name }}</span><span class="ltr num muted">{{ s.studentNo }}</span></div></div></section>
      <section v-if="d.changed.length"><h3 class="label">ستتغير بياناتهم ({{ d.changed.length }})</h3><div class="preview-list mt-8" style="max-height:170px"><div v-for="c in d.changed" :key="c.id"><span class="grow">{{ c.name }}</span><span class="muted small">{{ what(c) }}</span></div></div></section>
      <section v-if="d.removed.length">
        <h3 class="label">ليسوا في القائمة الرسمية ({{ d.removed.length }})</h3>
        <p class="hint">يبقون في شعبتك إلا من تؤشر عليه، وعندها تُحذف سجلات حضوره من مادتك.</p>
        <div class="preview-list mt-8" style="max-height:190px"><div v-for="s in d.removed" :key="s.id"><label class="row grow" style="cursor:pointer"><input type="checkbox" :value="s.id" v-model="remove"> <span class="grow">{{ s.name }}</span><span class="ltr num muted">{{ s.studentNo }}</span></label></div></div>
      </section>
    </div>
    <template #foot v-if="d"><button class="btn primary" :disabled="busy" @click="apply">{{ d.total ? 'تطبيق الفرق' : 'تم' }}</button><button class="btn" @click="$emit('close')">لاحقاً</button></template>
  </modal>`,
};
