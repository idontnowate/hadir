/* الشعبة: الطلاب والمحاضرات وجدول الحضور، وصفحة محاضرة واحدة. */
import { STATUS, LEVEL, F, S, toast, call, ask, go, print, refreshSections, startLive, resumeLive, debounce } from '../ui/store.js';
import { CodeModal, CodesModal } from './codes.js';
import { AddStudentsModal, StudentModal, HistoryModal, SectionModal, DiffModal } from './students.js';
import { examKey, searchKey } from '../core/arabic.js';

export const Matrix = {
  props: { sectionId: String },
  data() { return { d: null }; },
  created() { this.reload = debounce(this.load, 700); },
  mounted() { this.load(); },
  watch: { 'S.recordTick'() { this.reload(); } },
  methods: {
    async load() {
      const first = !this.d;
      this.d = await call('report:section', { sectionId: this.sectionId }, { silent: true }).catch(() => null);
      await this.$nextTick();
      const wrap = this.$refs.wrap;
      if (!first || !wrap) return;
      // the last lectures are what one comes for, with the totals beside them where there is room
      const totals = [...wrap.querySelectorAll('thead .sum')].reduce((n, x) => n + x.offsetWidth, 0);
      wrap.scrollLeft = -(wrap.scrollWidth - wrap.clientWidth - (wrap.clientWidth < 600 ? totals : 0));
    },
    async cycle(st, ses) {
      const cur = st.marks[ses.id];
      if (cur == null) return;
      const order = ['present', 'late', 'excused', 'absent'];
      const next = cur === 'pending' ? 'present' : order[(order.indexOf(cur) + 1) % order.length];
      await call('session:mark', { sessionId: ses.id, studentId: st.id, status: next });
      st.marks[ses.id] = next;
    },
  },
  template: `
  <div>
    <div v-if="!d" class="empty"><div class="loader"></div></div>
    <empty v-else-if="!d.sessions.length" icon="grid" title="لا توجد محاضرات منتهية بعد">بعد أول محاضرة يظهر هنا سجل كل طالب في كل محاضرة.</empty>
    <template v-else>
      <div class="legend"><span>اضغط على الخانة لتغيير الحالة:</span><span><b>✓</b> حاضر</span><span><b>ت</b> متأخر</span><span><b>م</b> مجاز</span><span><b>✗</b> غائب</span><span v-if="d.students.some((s) => s.stats.pending)"><b>؟</b> بانتظار موافقتك</span></div>
      <div class="table-wrap" ref="wrap" style="max-height:calc(100vh - 300px);border-top:1px solid var(--border)" tabindex="0" role="region" aria-label="جدول الحضور">
        <table class="matrix">
          <thead><tr>
            <th class="stick" scope="col">الطالب</th>
            <th v-for="ses in d.sessions" :key="ses.id" scope="col" :title="F.date(ses.startedAt) + ' ' + F.time(ses.startedAt)">{{ F.dayMonth(ses.startedAt) }}</th>
            <th class="sum" scope="col">حضور</th><th class="sum" scope="col">غياب</th><th class="sum" scope="col">الحالة</th>
          </tr></thead>
          <tbody>
            <tr v-for="st in d.students" :key="st.id">
              <th class="stick" scope="row">{{ st.name }}</th>
              <td v-for="ses in d.sessions" :key="ses.id">
                <span v-if="st.marks[ses.id] == null" class="muted" title="أضيف بعد هذه المحاضرة">·</span>
                <button v-else class="mcell" :class="st.marks[ses.id]" @click="cycle(st, ses)" :aria-label="st.name + '، ' + F.dateMid(ses.startedAt) + ': ' + STATUS[st.marks[ses.id]].label">{{ STATUS[st.marks[ses.id]].short }}</button>
              </td>
              <td class="sum num">{{ st.stats.present + st.stats.late }}</td>
              <td class="sum num">{{ st.stats.missed }}</td>
              <td class="sum"><level-tag :stats="st.stats"/></td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>`,
};

const two = (n) => String(n).padStart(2, '0');
const dayOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const HALF_HOUR = 30 * 60000;

/** A lecture whose attendance was taken on paper: no electricity, or no phones. */
const PaperModal = {
  props: { section: Object, last: Number },
  emits: ['close'],
  data() {
    const now = new Date();
    // the usual time of the section, as its last lecture had it
    const at = new Date(this.last ? Math.round(this.last / HALF_HOUR) * HALF_HOUR : Math.floor(now / HALF_HOUR) * HALF_HOUR);
    return { today: dayOf(now), f: { day: dayOf(now), time: `${two(at.getHours())}:${two(at.getMinutes())}`, note: '', all: 'present' }, busy: false };
  },
  methods: {
    async save() {
      const [y, m, d] = this.f.day.split('-').map(Number);
      const [h, min] = this.f.time.split(':').map(Number);
      this.busy = true;
      try {
        const { id } = await call('session:add', { sectionId: this.section.id, at: new Date(y, m - 1, d, h, min).getTime(), note: this.f.note, status: this.f.all });
        toast(this.f.all === 'present' ? 'أُضيفت المحاضرة. حدّد الغائبين الآن' : 'أُضيفت المحاضرة. حدّد الحاضرين الآن', 'ok');
        refreshSections();
        go('session', { id });
      } finally { this.busy = false; }
    },
  },
  template: `
  <modal title="محاضرة من ورقة" icon="pen" @close="$emit('close')">
    <form class="col" id="paper-form" @submit.prevent="save">
      <p class="muted">لمحاضرة أخذت حضورها على ورقة لأن الكهرباء انقطعت أو لأن الهواتف غير متاحة. تُحسب مع بقية المحاضرات.</p>
      <div class="grid-2">
        <field label="تاريخ المحاضرة"><input class="input" type="date" v-model="f.day" :max="today" required></field>
        <field label="وقت بدايتها"><input class="input" type="time" v-model="f.time" required></field>
      </div>
      <field label="الموضوع أو ملاحظة (اختياري)"><input class="input" v-model="f.note" maxlength="200" placeholder="مثال: الفصل الثالث"></field>
      <div>
        <b class="label" id="paper-all" style="display:block;margin-bottom:6px">في البداية</b>
        <div class="pick" role="radiogroup" aria-labelledby="paper-all">
          <label :class="{ on: f.all === 'present' }"><input type="radio" value="present" v-model="f.all"> الكل حاضر، ثم أحدّد الغائبين</label>
          <label :class="{ on: f.all === 'absent' }"><input type="radio" value="absent" v-model="f.all"> الكل غائب، ثم أحدّد الحاضرين</label>
        </div>
      </div>
    </form>
    <template #foot><button class="btn primary" :disabled="busy" form="paper-form">إضافة المحاضرة</button><button class="btn" @click="$emit('close')">إلغاء</button></template>
  </modal>`,
};

export const SectionView = {
  components: { AddStudentsModal, StudentModal, HistoryModal, SectionModal, DiffModal, CodeModal, CodesModal, PaperModal, Matrix },
  props: { id: String, tab: String },
  data() { return { d: null, q: '', sort: '', modal: null, editing: null, historyId: null, coding: null, showCodes: false }; },
  computed: {
    t: {
      get() { return ['sessions', 'matrix'].includes(this.tab) ? this.tab : 'students'; },
      set(v) { go('section', { id: this.id, tab: v === 'students' ? undefined : v }, { replace: true }); },
    },
    tabs() {
      return [
        { id: 'students', label: 'الطلاب', icon: 'users', count: this.d.students.length },
        { id: 'sessions', label: 'المحاضرات', icon: 'calendar', count: this.d.sessions.length },
        { id: 'matrix', label: 'جدول الحضور', icon: 'grid' },
      ];
    },
    students() {
      if (!this.d) return [];
      const q = searchKey(this.q);
      let list = this.d.students.map((s, i) => ({ ...s, at: i + 1 }));
      if (q) list = list.filter((s) => searchKey(s.name).includes(q) || searchKey(s.studentNo).includes(q) || searchKey(s.phone).includes(q));
      if (this.sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      if (this.sort === 'absence') list.sort((a, b) => LEVEL[b.stats.level].rank - LEVEL[a.stats.level].rank || b.stats.allAbsencePct - a.stats.allAbsencePct || a.at - b.at);
      return list;
    },
    noExam() { return this.d ? this.d.students.filter((s) => !examKey(s.studentNo)).length : 0; },
    live() { return S.live && S.live.section.id === this.id; },
    risk() { const s = this.d.section.summary; return s.warn + s.fail; },
  },
  created() { this.reload = debounce(this.load, 700); },
  mounted() { this.load(); },
  watch: { 'S.recordTick'() { this.reload(); } },
  methods: {
    async load() {
      try { this.d = await call('section:get', { id: this.id }); } catch (e) { go('home', {}, { replace: true }); }
    },
    take() { startLive(this.id); },
    async exportX() { if (await call('export:section', { sectionId: this.id })) toast('تم تنزيل ملف Excel', 'ok'); },
    after() { this.modal = null; this.editing = null; this.load(); refreshSections(); },
    by(key) { this.sort = this.sort === key ? '' : key; },
    async removeStudent(st) {
      if (!(await ask({ title: 'حذف الطالب', message: `سيُحذف ${st.name} وكل سجلات حضوره من هذه المادة.`, okText: 'حذف', danger: true }))) return;
      await call('students:delete', { ids: [st.id] });
      this.after();
    },
  },
  template: `
  <div v-if="d">
    <section class="card sec-hero" :class="d.section.shift">
      <div class="sec-letter" aria-hidden="true">{{ d.section.name }}</div>
      <div class="grow">
        <h2><span class="t">{{ [d.section.stage, 'شعبة ' + d.section.name].filter(Boolean).join('، ') }}</span> <span class="badge" :class="'b-' + d.section.shift"><ic :name="d.section.shift === 'morning' ? 'sun' : 'moon'"/> {{ SHIFT[d.section.shift] }}</span> <button class="btn ghost sm icon" title="تعديل الشعبة" aria-label="تعديل الشعبة" @click="modal = 'section'"><ic name="pencil"/></button></h2>
        <div class="facts">
          <span><b class="num">{{ d.students.length }}</b> طالب</span>
          <span v-if="d.section.rules.planned"><b class="num">{{ d.section.summary.sessions }}</b> من {{ Math.max(d.section.rules.planned, d.section.summary.sessions) }} محاضرة مقررة</span><span v-else>{{ F.lectures(d.section.summary.sessions) }}</span>
          <span v-if="d.section.summary.sessions">نسبة الحضور <b class="num">{{ F.pct(d.section.summary.avgAttendance) }}</b></span>
          <button class="link small" v-if="risk" @click="t = 'students'; sort = 'absence'">{{ risk }} بلغوا التنبيه أو أكثر</button>
        </div>
      </div>
      <div class="actions">
        <button class="btn" @click="modal = 'add'"><ic name="plus"/> إضافة طلاب</button>
        <button class="btn" @click="go('reports', { kind: 'register', id })" v-if="d.students.length"><ic name="printer"/> السجل الرسمي</button>
        <button class="btn" @click="exportX" v-if="d.students.length"><ic name="sheet"/> Excel</button>
        <button class="btn primary lg" @click="take"><ic name="qr"/> {{ live ? 'العودة لأخذ الحضور' : 'أخذ الحضور' }}</button>
      </div>
    </section>

    <div class="banner info" v-if="d.section.listDue"><ic name="register"/><span class="grow">تغيّرت القائمة الرسمية لهذه الشعبة عند القسم: <b class="num">{{ d.section.listDue }}</b> فرق عن قائمتك.</span><button class="btn sm primary" @click="modal = 'diff'">مراجعة الفرق</button></div>
    <div class="banner" v-if="d.students.length && noExam">
      <ic name="alert"/><span class="grow"><b class="num">{{ noExam }}</b> طالب بلا رقم امتحاني لن يستطيعوا تسجيل حضورهم. أضف أرقامهم من زر التعديل، أو الصق قائمة العمادة من «إضافة طلاب» فتُكمَّل الأرقام الناقصة.</span>
    </div>
    <div class="banner info" v-if="d.section.codesDue">
      <ic name="key"/>
      <span class="grow" v-if="d.section.codesAt"><b class="num">{{ d.section.codesDue }}</b> طالب أُضيفوا بعد تسليم الرموز. سلّمهم رموزهم الشخصية ليستطيعوا الدخول.</span>
      <span class="grow" v-else>سلّم الطلاب رموزهم الشخصية قبل المحاضرة القادمة: يدخل كل طالب من هاتفه برقمه الامتحاني ورمزه الشخصي.</span>
      <button class="btn sm primary" @click="modal = 'codes'">تسليم الرموز</button>
    </div>

    <section class="card">
      <tabs :tabs="tabs" v-model="t" label="محتوى الشعبة"/>

      <template v-if="t === 'students'">
        <div class="toolbar" v-if="d.students.length">
          <input class="input slim search" type="search" v-model="q" placeholder="بحث بالاسم أو الرقم الامتحاني أو الهاتف" aria-label="بحث في الطلاب">
          <span class="grow"></span>
          <button class="btn sm" @click="showCodes = !showCodes" :aria-pressed="showCodes ? 'true' : 'false'"><ic :name="showCodes ? 'eyeOff' : 'eye'"/> {{ showCodes ? 'إخفاء الرموز' : 'إظهار الرموز' }}</button>
          <button class="btn sm" @click="modal = 'codes'"><ic name="key"/> طباعة الرموز الشخصية</button>
        </div>
        <empty v-if="!d.students.length" icon="users" title="لا يوجد طلاب في هذه الشعبة">أضف قائمة العمادة (الاسم والرقم الامتحاني) باللصق أو من ملف Excel.<template #do><button class="btn primary" @click="modal = 'add'"><ic name="plus"/> إضافة طلاب</button></template></empty>
        <div class="table-wrap" v-else>
          <table class="table">
            <thead><tr><th class="n hide-s" scope="col">ت</th>
              <th scope="col" :aria-sort="sort === 'name' ? 'ascending' : 'none'"><button class="btn-th" :class="{ on: sort === 'name' }" @click="by('name')">الاسم <ic name="chevronDown"/></button></th>
              <th class="hide-s" scope="col">الرقم الامتحاني</th><th :class="{ 'hide-s': !showCodes }" scope="col">الرمز الشخصي</th><th class="hide-m" scope="col">رقم الهاتف</th><th class="hide-s" scope="col">حضور</th><th class="hide-s" scope="col">غياب</th>
              <th scope="col" :aria-sort="sort === 'absence' ? 'descending' : 'none'"><button class="btn-th" :class="{ on: sort === 'absence' }" @click="by('absence')">نسبة الغياب <ic name="chevronDown"/></button></th><th scope="col"><span class="sr-only">أوامر</span></th></tr></thead>
            <tbody>
              <tr v-for="st in students" :key="st.id" class="clickable" @click="historyId = st.id">
                <td class="n num hide-s">{{ st.at }}</td>
                <td class="name-cell"><button class="name-btn" @click.stop="historyId = st.id">{{ st.name }}</button><small class="only-s ltr num">{{ st.studentNo }}</small></td>
                <td class="ltr num hide-s"><span v-if="st.studentNo">{{ st.studentNo }}</span><span v-else class="badge b-absent">لا يوجد</span></td>
                <td class="ltr num" :class="{ 'hide-s': !showCodes }"><b v-if="showCodes" class="code">{{ st.code }}</b><span v-else class="none" aria-label="الرمز مخفي">••••••</span></td>
                <td class="muted ltr num hide-m">{{ st.phone }}</td>
                <td class="num hide-s">{{ st.stats.present + st.stats.late }}</td>
                <td class="num hide-s">{{ st.stats.missed }}<span class="muted small" v-if="st.stats.excused"> + {{ st.stats.excused }} مجاز</span></td>
                <td><level-tag :stats="st.stats"/></td>
                <td @click.stop>
                  <div class="actions">
                    <button class="btn ghost sm icon" title="الرمز الشخصي" :aria-label="'الرمز الشخصي: ' + st.name" @click="coding = st"><ic name="key"/></button>
                    <button class="btn ghost sm icon" title="تعديل" :aria-label="'تعديل ' + st.name" @click="editing = st"><ic name="pencil"/></button>
                    <button class="btn ghost sm icon hide-s" title="حذف" :aria-label="'حذف ' + st.name" @click="removeStudent(st)"><ic name="trash"/></button>
                  </div>
                </td>
              </tr>
              <tr v-if="!students.length"><td colspan="9" class="center muted">لا يوجد طالب بهذا البحث</td></tr>
            </tbody>
          </table>
        </div>
      </template>

      <template v-else-if="t === 'sessions'">
        <empty v-if="!d.sessions.length" icon="calendar" title="لا توجد محاضرات بعد">تظهر هنا كل محاضرة تأخذ حضورها، ويمكنك تعديلها لاحقاً.<template #do><button class="btn primary" @click="take"><ic name="qr"/> أخذ الحضور الآن</button><button class="btn" @click="modal = 'paper'"><ic name="pen"/> محاضرة من ورقة</button></template></empty>
        <div v-else>
          <div class="toolbar"><p class="muted small">أخذت حضور محاضرة على ورقة؟ أدخلها هنا لتُحسب مع البقية.</p><button class="btn sm" @click="modal = 'paper'"><ic name="pen"/> محاضرة من ورقة</button></div>
          <div class="ses-item" v-for="s in d.sessions" :key="s.id">
            <div class="ses-date"><small>{{ F.weekday(s.startedAt) }}</small><b>{{ F.dayMonth(s.startedAt) }}</b></div>
            <div class="grow">
              <button class="stretch" @click="go('session', { id: s.id })"><b>{{ s.note || F.dateMid(s.startedAt) }}</b></button>
              <div class="muted small">{{ F.time(s.startedAt) }}<template v-if="s.enteredAt"> · من ورقة</template><template v-else-if="s.endedAt"> · {{ F.duration(s.endedAt - s.startedAt) }}</template></div>
            </div>
            <span v-if="s.status === 'open'" class="badge b-live"><span class="live-dot"></span> جارٍ الآن</span>
            <span v-if="s.counts.pending" class="badge b-pending">{{ s.counts.pending }} بانتظار موافقتك</span>
            <span class="num"><b>{{ s.counts.present + s.counts.late }}</b> <span class="muted">من {{ s.counts.total }}</span></span>
            <meter-bar class="hide-s" :value="s.counts.total ? Math.round((s.counts.present + s.counts.late) / s.counts.total * 100) : 0"/>
            <ic name="chevronLeft"/>
          </div>
        </div>
      </template>

      <matrix v-else :section-id="id"/>
    </section>

    <add-students-modal v-if="modal === 'add'" :section="d.section" @close="modal = null" @done="after"/>
    <paper-modal v-if="modal === 'paper'" :section="d.section" :last="d.sessions.length ? d.sessions[0].startedAt : 0" @close="modal = null"/>
    <section-modal v-if="modal === 'section'" :section="d.section" @close="modal = null" @done="after"/>
    <diff-modal v-if="modal === 'diff'" :section="d.section" @close="modal = null" @done="after"/>
    <codes-modal v-if="modal === 'codes'" :sections="[d.section]" @done="after"/>
    <code-modal v-if="coding" :student="coding" @close="coding = null" @changed="load"/>
    <student-modal v-if="editing" :student="editing" @close="editing = null" @done="after"/>
    <history-modal v-if="historyId" :student-id="historyId" @close="historyId = null"/>
  </div>
  <div v-else class="empty"><div class="loader"></div></div>`,
};

export const SessionView = {
  props: { id: String },
  data() { return { d: null, filter: 'all', q: '', note: '' }; },
  computed: {
    list() {
      if (!this.d) return [];
      const q = searchKey(this.q);
      return this.d.students.map((s, i) => ({ s, at: i + 1 })).filter(({ s }) => {
        const st = this.statusOf(s);
        if (this.filter === 'present' && st !== 'present' && st !== 'late') return false;
        if (this.filter === 'absent' && st !== 'absent') return false;
        if (this.filter === 'other' && st !== 'excused' && st !== 'pending') return false;
        return !q || searchKey(s.name).includes(q) || searchKey(s.studentNo).includes(q);
      });
    },
    filters() {
      const c = this.d.counts;
      return [['all', 'الكل', c.total], ['present', 'الحاضرون', c.present + c.late], ['absent', 'الغائبون', c.absent], ['other', 'مجاز أو معلّق', c.excused + c.pending]];
    },
    pending() { return this.d ? this.d.students.filter((s) => s.record && s.record.status === 'pending') : []; },
    isLive() { return this.d && this.d.session.status === 'open'; },
  },
  created() { this.reload = debounce(this.load, 500); },
  mounted() { this.load(); },
  watch: { 'S.recordTick'() { this.reload(); } },
  methods: {
    async load() {
      try {
        const typed = this.d && this.note !== (this.d.session.note || '');
        this.d = await call('session:get', { id: this.id });
        if (!typed) this.note = this.d.session.note || '';
        S.here = { title: F.dateMid(this.d.session.startedAt), up: { label: this.d.section.label, id: this.d.section.id } };
      } catch (e) { go('home', {}, { replace: true }); }
    },
    /** '' for a student who joined the list after this lecture */
    statusOf(s) { return s.record ? s.record.status : s.counted === false ? '' : 'absent'; },
    async mark(s, status) {
      if (this.statusOf(s) === status) return;
      const r = await call('session:mark', { sessionId: this.id, studentId: s.id, status });
      s.record = r.record;
      this.d.counts = r.counts;
    },
    async markAll(status) {
      const label = STATUS[status].label;
      const left = this.d.counts.absent;
      if (!(await ask({ title: 'تعديل جماعي', message: `سيصبح كل من لم يسجّل حضوره (${left}) «${label}» في هذه المحاضرة.`, okText: 'تطبيق' }))) return;
      this.d = await call('session:markAll', { sessionId: this.id, status, onlyUnmarked: true });
    },
    async review(s, approve) {
      this.d = await call('session:review', { sessionId: this.id, studentId: s.id, approve });
      toast(approve ? 'تمت الموافقة' : 'تم الرفض', 'ok');
    },
    async saveNote() {
      this.d.session = await call('session:note', { id: this.id, note: this.note });
      toast('تم حفظ الملاحظة', 'ok');
    },
    async exportX() { if (await call('export:session', { id: this.id })) toast('تم تنزيل ملف Excel', 'ok'); },
    printX() {
      const { d } = this;
      print('lecture', { ...d, identity: S.identity, teacher: S.account.displayName, subject: S.account.subject, fileName: `حضور ${S.account.subject} ${d.section.label} ${F.dateNum(d.session.startedAt).replace(/\D+/g, '-')}` });
    },
    async resume() {
      if (!(await ask({ title: 'إكمال أخذ الحضور', message: 'سيظهر رمز الحضور من جديد لهذه المحاضرة لتسجيل المتأخرين. الطلاب المسجّلون سابقاً يبقون حاضرين.', okText: 'إكمال' }))) return;
      await resumeLive(this.id);
    },
    async remove() {
      if (!(await ask({ title: 'حذف المحاضرة', message: 'ستُحذف هذه المحاضرة وكل سجلات حضورها نهائياً.', okText: 'حذف', danger: true }))) return;
      const sectionId = this.d.section.id;
      await call('session:delete', { id: this.id });
      toast('تم حذف المحاضرة', 'ok');
      refreshSections();
      go('section', { id: sectionId, tab: 'sessions' }, { replace: true });
    },
  },
  template: `
  <div v-if="d">
    <section class="card sec-hero" :class="d.section.shift">
      <button class="sec-letter" style="border:0;cursor:pointer" :title="'فتح شعبة ' + d.section.label" :aria-label="'فتح شعبة ' + d.section.label" @click="go('section', { id: d.section.id, tab: 'sessions' })">{{ d.section.name }}</button>
      <div class="grow">
        <h2><span class="t">{{ F.dateMid(d.session.startedAt) }}</span> <span class="badge" :class="'b-' + d.section.shift">{{ d.section.label }}</span> <span v-if="isLive" class="badge b-live"><span class="live-dot"></span> جارٍ الآن</span></h2>
        <div class="facts">
          <span><b class="num">{{ F.time(d.session.startedAt) }}</b><template v-if="d.session.enteredAt">، أُدخلت من ورقة</template><template v-else-if="d.session.endedAt">، {{ F.duration(d.session.endedAt - d.session.startedAt) }}</template></span>
          <span>حاضر <b class="num text-ok">{{ d.counts.present + d.counts.late }}</b><template v-if="d.counts.late"> (منهم {{ d.counts.late }} متأخر)</template></span>
          <span>غائب <b class="num text-bad">{{ d.counts.absent }}</b></span>
          <span v-if="d.counts.excused">مجاز <b class="num">{{ d.counts.excused }}</b></span>
        </div>
      </div>
      <div class="actions">
        <button class="btn danger-ghost icon" title="حذف المحاضرة" aria-label="حذف المحاضرة" @click="remove"><ic name="trash"/></button>
        <button class="btn" @click="exportX"><ic name="sheet"/> Excel</button>
        <button class="btn" @click="printX"><ic name="printer"/> طباعة الكشف</button>
        <button class="btn primary" v-if="!isLive && !d.session.enteredAt" @click="resume"><ic name="qr"/> إكمال أخذ الحضور</button>
        <button class="btn primary" v-if="isLive" @click="S.liveOpen = true"><ic name="qr"/> شاشة أخذ الحضور</button>
      </div>
    </section>

    <section class="pending-box" v-if="pending.length" style="margin-bottom:14px">
      <h3><ic name="hourglass"/> تسجيلات تحتاج موافقتك ({{ pending.length }})</h3>
      <div class="pending-row" v-for="s in pending" :key="s.id">
        <div class="grow"><b>{{ s.name }}</b><div class="muted small">{{ s.record.reason }} · {{ F.timeSec(s.record.at) }}</div></div>
        <button class="btn ok sm" @click="review(s, true)"><ic name="check"/> قبول</button>
        <button class="btn sm danger-ghost" @click="review(s, false)"><ic name="x"/> رفض</button>
      </div>
    </section>

    <section class="card">
      <div class="toolbar">
        <div class="pills" role="group" aria-label="تصفية الطلاب"><button v-for="f in filters" :key="f[0]" :class="{ on: filter === f[0] }" :aria-pressed="filter === f[0] ? 'true' : 'false'" @click="filter = f[0]">{{ f[1] }} <span class="num">{{ f[2] }}</span></button></div>
        <input class="input slim search" type="search" style="max-width:220px" v-model="q" placeholder="بحث" aria-label="بحث في الطلاب">
        <span class="grow"></span>
        <template v-if="d.counts.absent">
          <button class="btn sm" @click="markAll('present')"><ic name="checkCircle"/> تحضير الباقين</button>
          <button class="btn sm" @click="markAll('excused')"><ic name="calendar"/> إجازة للباقين</button>
        </template>
      </div>
      <div class="table-wrap">
        <table class="table marks">
          <thead><tr><th class="n" scope="col">ت</th><th scope="col">الاسم</th><th scope="col">الحالة</th><template v-if="!d.session.enteredAt"><th class="hide-s" scope="col">وقت التسجيل</th><th class="hide-s" scope="col">الطريقة</th></template></tr></thead>
          <tbody>
            <tr v-for="{ s, at } in list" :key="s.id">
              <td class="n num hide-s">{{ at }}</td>
              <td class="name-cell">{{ s.name }}</td>
              <td>
                <div class="seg" role="group" :aria-label="'حالة ' + s.name">
                  <button v-for="k in ['present', 'late', 'excused', 'absent']" :key="k" :class="[k, { on: statusOf(s) === k }]" :aria-pressed="statusOf(s) === k ? 'true' : 'false'" @click="mark(s, k)">{{ STATUS[k].label }}</button>
                </div>
                <span v-if="statusOf(s) === 'pending'" class="badge b-pending" style="margin-inline-start:8px">بانتظار موافقتك</span>
                <span v-else-if="!statusOf(s)" class="badge b-grey" style="margin-inline-start:8px">قبل إضافته</span>
              </td>
              <template v-if="!d.session.enteredAt">
                <td class="num muted hide-s">{{ s.record && s.record.at ? F.timeSec(s.record.at) : '' }}</td>
                <td class="muted small hide-s">{{ s.record ? METHOD[s.record.method] || '' : '' }}</td>
              </template>
            </tr>
            <tr v-if="!list.length"><td colspan="5" class="center muted">لا أحد في هذه القائمة</td></tr>
          </tbody>
        </table>
      </div>
      <form class="toolbar" style="border-top:1px solid var(--border)" @submit.prevent="saveNote">
        <label class="label" for="ses-note">موضوع المحاضرة أو ملاحظة</label>
        <input class="input slim grow" id="ses-note" style="max-width:480px" v-model="note" placeholder="مثال: الفصل الثالث">
        <button class="btn sm">حفظ</button>
      </form>
    </section>
  </div>
  <div v-else class="empty"><div class="loader"></div></div>`,
};
