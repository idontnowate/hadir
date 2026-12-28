/* الإعدادات. */
import { F, S, toast, call, ask, go, applyState, leave, refreshSections, debounce, syncSummary } from '../ui/store.js';
import { IdentityForm, RulesForm, academicYear } from './forms.js';
import { rulesFor, savedRules } from '../core/model.js';

const TABS = [
  { id: 'attendance', label: 'أخذ الحضور', icon: 'qr' },
  { id: 'absence', label: 'قواعد الغياب', icon: 'bell' },
  { id: 'sections', label: 'الشعب', icon: 'grid' },
  { id: 'identity', label: 'هوية الوثائق', icon: 'stamp' },
  { id: 'account', label: 'الحساب', icon: 'user' },
  { id: 'network', label: 'الاتصال والمزامنة', icon: 'refresh' },
  { id: 'data', label: 'البيانات والفصل الجديد', icon: 'database' },
];
/** What the first page changes; saved a moment after typing. */
const LIVE_KEYS = ['rotateSeconds', 'graceSeconds', 'lateAfterMinutes', 'webIpCheck', 'offlinePolicy', 'offlineMaxHours', 'offlineToleranceSeconds'];
const picked = (s) => Object.fromEntries(LIVE_KEYS.map((k) => [k, s[k]]));

export const SettingsView = {
  components: { IdentityForm, RulesForm },
  props: { tab: String },
  data() {
    return {
      TABS,
      profile: { displayName: S.account.displayName, subject: S.account.subject },
      pw: { old: '', n1: '', n2: '' },
      counts: { morning: 0, evening: 0 },
      set: picked(S.settings),
      cloudPw: '',
      cloudWord: '',
      askWord: false,
      linking: false,
      syncing: false,
      restore: null,
      newKey: null,
      secret: '',
      secretFor: null,
      editing: null,
      term: null,
      busy: false,
    };
  },
  computed: {
    t: {
      get() { return TABS.some((x) => x.id === this.tab) ? this.tab : 'attendance'; },
      set(v) { go('settings', { tab: v === 'attendance' ? undefined : v }, { replace: true }); },
    },
    inDept() { return ['head', 'teacher'].includes(S.dept.role); },
    rules() { return this.inDept ? rulesFor(S.settings, S.dept.info && S.dept.info.rules) : savedRules(S.settings); },
    lockedRules() { return this.inDept && !!(S.dept.info && S.dept.info.rules); },
    identityRows() {
      const i = S.identity;
      return [['الجهة الأعلى', i.top], ['الجامعة', i.university], ['الكلية', i.college], ['القسم', i.department], ['العام الدراسي', i.year], ['الفصل', i.term], ['رئيس القسم', i.head], ['مسؤول الغياب', i.registrar]].filter((r) => r[1]);
    },
    syncRows() {
      const sv = S.server;
      if (!sv || !sv.sync || S.demo) return [];
      const NAMES = { cloud: 'الموقع (الإنترنت)', local: 'الخادم المحلي' };
      return Object.entries(sv.sync).map(([id, r]) => {
        let state = 'جارٍ الاتصال...';
        let cls = 'b-grey';
        if (r.status === 'ok') { state = r.pending ? `بانتظار الإرسال (${r.pending})` : 'متزامن'; cls = r.pending ? 'b-warn' : 'b-ok'; }
        else if (r.status === 'offline') { state = r.pending ? `بدون اتصال · ${r.pending} بانتظار الإرسال` : 'بدون اتصال'; cls = 'b-warn'; }
        else if (r.status === 'auth') { state = 'يحتاج تسجيل دخول'; cls = 'b-fail'; }
        else if (r.status === 'error') { state = 'خطأ'; cls = 'b-fail'; }
        return { id, label: NAMES[id] || id, desc: r.lastSync ? `آخر مزامنة: ${F.rel(r.lastSync)}` : 'لم تتم المزامنة بعد', state, cls, error: r.status === 'error' ? r.error : '' };
      });
    },
    syncState() { return syncSummary(S.server); },
    totals() { return { students: S.sections.reduce((n, s) => n + s.summary.students, 0), sessions: S.sections.reduce((n, s) => n + s.summary.sessions, 0) }; },
  },
  created() {
    this.syncCounts();
    this.saveSettings = debounce(this.saveSettingsNow, 500);
  },
  watch: {
    set: { deep: true, handler() { this.saveSettings(); } },
    'S.sections'() { this.syncCounts(); },
  },
  methods: {
    syncCounts() {
      this.counts.morning = S.sections.filter((s) => s.shift === 'morning').length;
      this.counts.evening = S.sections.filter((s) => s.shift === 'evening').length;
    },
    async saveSettingsNow() {
      if (!LIVE_KEYS.some((k) => this.set[k] !== S.settings[k])) return;
      S.settings = await call('settings:update', { patch: this.set });
      toast('تم حفظ الإعدادات', 'ok', 1800);
    },
    async saveRules(absence) {
      // in a department the percentages shown are the department's: the teacher's own stay as they were
      const own = this.lockedRules ? { ...savedRules(S.settings), planned: absence.planned, hours: absence.hours } : absence;
      S.settings = await call('settings:update', { patch: { absence: own } });
      toast('تم حفظ قواعد الغياب', 'ok');
      refreshSections();
    },
    async saveIdentity(inst) {
      S.settings = await call('settings:update', { patch: { inst } });
      S.identity = await call('identity:get');
      toast('تم الحفظ، وستظهر الترويسة في كل الوثائق', 'ok');
    },
    async saveProfile() {
      S.account = await call('account:update', this.profile);
      toast('تم حفظ بيانات الحساب', 'ok');
    },
    async changePassword() {
      if (this.pw.n1 !== this.pw.n2) return toast('كلمتا المرور غير متطابقتين', 'bad');
      const r = await call('account:changePassword', { oldPassword: this.pw.old, newPassword: this.pw.n1 });
      this.pw = { old: '', n1: '', n2: '' };
      if (r && r.cloudFailed) toast('تم تغيير كلمة المرور على هذا الحاسوب، لكن تعذّر تغييرها على الموقع الآن. غيّرها من الموقع لاحقاً.', 'bad', 8000);
      else toast('تم تغيير كلمة المرور', 'ok');
    },
    askSecret(action) { this.secret = ''; this.secretFor = action; },
    async confirmSecret() {
      const action = this.secretFor;
      const password = this.secret;
      if (action === 'key') {
        this.newKey = await call('account:newRecoveryKey', { password });
        this.secretFor = null;
      } else if (action === 'delete') {
        await call('account:delete', { password });
        this.secretFor = null;
        leave();
        toast('تم حذف الحساب', 'ok');
      }
    },
    async applyCounts() {
      const r = await call('sections:setCounts', this.counts);
      S.sections = r.sections;
      if (r.blocked.length) toast(`لم تُحذف الشعب (${r.blocked.join('، ')}) لأنها تحتوي طلاباً أو محاضرات. احذفها يدوياً إن أردت.`, 'bad', 7000);
      else toast('تم تحديث عدد الشعب', 'ok');
    },
    async addSection(shift) {
      await call('sections:add', { shift });
      refreshSections();
    },
    edit(sec) { this.editing = { id: sec.id, label: sec.label, name: sec.name, stage: sec.stage || '', planned: sec.planned || '' }; },
    async saveSection() {
      const { id, name, stage, planned } = this.editing;
      await call('sections:update', { id, patch: { name, stage, planned: Number(planned) || 0 } });
      this.editing = null;
      refreshSections();
    },
    async deleteSection(sec) {
      const msg = sec.summary.students || sec.summary.sessions
        ? `في هذه الشعبة ${F.students(sec.summary.students)} و${F.lectures(sec.summary.sessions)}، وستُحذف كلها نهائياً.`
        : 'سيتم حذف هذه الشعبة.';
      if (!(await ask({ title: `حذف ${sec.label}`, message: msg, okText: 'حذف', danger: true }))) return;
      await call('sections:delete', { id: sec.id });
      refreshSections();
    },
    async setHost(e) {
      S.server = await call('server:setPreferredHost', { address: e.target.value || null });
    },
    async syncNow() {
      this.syncing = true;
      try {
        S.server = await call('sync:now');
        const bad = this.syncRows.find((r) => r.cls === 'b-fail' || r.cls === 'b-warn');
        toast(bad ? `${bad.label}: ${bad.state}` : 'تمت المزامنة', bad ? 'bad' : 'ok', 3500);
      } finally {
        this.syncing = false;
      }
    },
    async linkCloud() {
      if (!this.cloudPw) return;
      this.linking = true;
      try {
        S.server = await call('account:linkCloud', { password: this.cloudPw, invite: this.cloudWord });
        this.cloudPw = this.cloudWord = '';
        this.askWord = false;
        toast('تم ربط حسابك بالموقع، وستُرسل بياناتك كلما توفر الإنترنت', 'ok', 5000);
      } catch (e) {
        if (e.code === 'INVITE') this.askWord = true;
      } finally {
        this.linking = false;
      }
    },
    async unlinkCloud() {
      if (!(await ask({ title: 'إلغاء الربط بالموقع', message: 'لن تُرسل بيانات هذا الحاسوب إلى الموقع بعد الآن، ولن تصل إلى هنا تسجيلات الطلاب التي تمت عبر الموقع. البيانات الموجودة لا تُحذف.', okText: 'إلغاء الربط' }))) return;
      S.server = await call('account:unlinkCloud');
    },
    async backup() {
      const f = await call('backup:export');
      if (f) toast('تم تنزيل النسخة الاحتياطية', 'ok');
    },
    pickRestore() { this.$refs.restoreFile.click(); },
    async restoreChosen(e) {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (file) this.restore = await call('backup:pick', { file });
    },
    async doRestore() {
      // keep a copy of the current data first
      await call('backup:export', {}, { silent: true }).catch(() => {});
      const s = await call('backup:restore');
      this.restore = null;
      applyState(s);
      toast('تمت استعادة البيانات', 'ok');
      go('home');
    },
    startTerm() { this.term = { students: false, year: S.identity.year || academicYear(), term: '' }; },
    /** The lectures of the old term go only after a backup and the Excel file were saved. */
    async newTerm() {
      const { students, year, term } = this.term;
      const what = students ? 'كل المحاضرات وسجلات الحضور وأسماء الطلاب' : 'كل المحاضرات وسجلات الحضور، وتبقى الشعب والأسماء والرموز';
      this.busy = true;
      try {
        await call('backup:export');
        if (this.totals.students) await call('export:all');
        if (!(await ask({ title: 'بدء فصل جديد', message: `نُزّلت النسخة الاحتياطية وملف Excel على هذا الجهاز، تأكد من وجودهما.\n\nستُحذف الآن ${what}.`, okText: 'ابدأ الفصل الجديد', danger: true }))) return;
        applyState(await call('term:new', { students, inst: { year, term } }));
        this.term = null;
        toast('بدأ فصل جديد', 'ok');
        go('home');
      } finally { this.busy = false; }
    },
  },
  template: `
  <div>
    <tabs class="bare" :tabs="TABS" v-model="t" label="أقسام الإعدادات"/>

    <div v-if="t === 'attendance'" class="panels two">
      <section class="card">
        <div class="card-head"><ic name="refresh"/><h2>الرمز والتوقيت</h2></div>
        <div class="card-body col">
          <field label="تغيير الرمز كل" hint="يُطبّق على أخذ الحضور القادم. كلما قلّت المدة صعُب إرسال صورة الرمز لطالب غائب.">
            <select class="input" v-model.number="set.rotateSeconds"><option :value="2">ثانيتين (موصى به)</option><option :value="3">3 ثوانٍ</option><option :value="5">5 ثوانٍ</option><option :value="10">10 ثوانٍ</option></select>
          </field>
          <field label="مهلة قبول الرمز بعد اختفائه (ثانية)" hint="الوقت المسموح بين اختفاء الرمز عن الشاشة ووصول مسح الطالب. تكفي 8 ثوانٍ للمسح العادي، وتمنع الصور المرسلة."><input class="input" type="number" min="2" max="60" v-model.number="set.graceSeconds"></field>
          <field label="اعتبار الطالب متأخراً بعد (دقيقة)" hint="0 يعني أن التأخير لا يُسجَّل. مثال: 10 تعني أن من يسجّل بعد عشر دقائق من بدء أخذ الحضور يُكتب «متأخر»."><input class="input" type="number" min="0" max="240" v-model.number="set.lateAfterMinutes"></field>
        </div>
      </section>
      <section class="card">
        <div class="card-head"><ic name="wifiOff"/><h2>التسجيل بدون اتصال</h2></div>
        <div class="card-body col">
          <p class="muted small">إذا كان هاتف الطالب بلا إنترنت لحظة المسح، يُحفظ التسجيل في الهاتف ويُرسل وحده عند عودة الاتصال. ويتحقق النظام من أن الرمز حقيقي وأن وقت المسح يطابق وقت ظهوره.</p>
          <field label="عند وصول تسجيل غير متصل" hint="من كان في القاعة يصل تسجيله عادةً قبل نهاية المحاضرة. أما الذي يصل بعدها فقد يكون من صورة أُرسلت لطالب غائب، لذلك يُعرض عليك.">
            <select class="input" v-model="set.offlinePolicy">
              <option value="smart">قبوله إذا وصل أثناء المحاضرة، وإلا يُعرض عليّ (موصى به)</option>
              <option value="accept">قبوله دائماً إذا كان التوقيت سليماً</option>
              <option value="review">يُعرض عليّ دائماً</option>
              <option value="reject">رفض التسجيل بدون اتصال</option>
            </select>
          </field>
          <div class="grid-2">
            <field label="يُقبل خلال (ساعة)"><input class="input" type="number" min="1" max="720" v-model.number="set.offlineMaxHours"></field>
            <field label="سماحية فرق التوقيت (ثانية)"><input class="input" type="number" min="5" max="600" v-model.number="set.offlineToleranceSeconds"></field>
          </div>
        </div>
      </section>
      <section class="card" style="grid-column:1/-1">
        <div class="card-head"><ic name="shield"/><h2>الحماية من التلاعب</h2></div>
        <div class="card-body panels two">
          <div class="rule"><ic name="key"/><span><b>رمز شخصي وهاتف واحد لكل طالب</b><small>يدخل الطالب برقمه الامتحاني ورمزه الشخصي، ويعمل حسابه على هاتف واحد. وإذا سجّل الخروج فلا يدخل أحد من هاتفه، ولا يُفتح حسابه من هاتف آخر، لمدة 15 دقيقة. ولا يسجّل الهاتف الواحد طالبين في المحاضرة نفسها.</small></span></div>
          <toggle v-model="set.webIpCheck" title="طالب واحد لكل جهاز في شبكة القاعة" desc="عند استخدام الخادم المحلي: إذا سجّل طالبان من عنوان الشبكة نفسه في المحاضرة نفسها يُعلَّق الثاني حتى توافق عليه أو ترفضه."/>
        </div>
      </section>
    </div>

    <section v-else-if="t === 'absence'" class="card" style="max-width:900px">
      <div class="card-head"><ic name="bell"/><h2>متى يُنبَّه الطالب ومتى يرسب بالغياب</h2></div>
      <div class="card-body"><rules-form :value="rules" :locked="lockedRules" @save="saveRules"/></div>
    </section>

    <div v-else-if="t === 'sections'" class="panels two">
      <section class="card">
        <div class="card-head"><ic name="grid"/><h2>عدد الشعب</h2></div>
        <div class="card-body">
          <div class="shift-pick">
            <div class="shift-box morning"><div><ic name="sun"/> الشعب الصباحية</div><stepper v-model="counts.morning" :max="28" label="الشعب الصباحية"/></div>
            <div class="shift-box evening"><div><ic name="moon"/> الشعب المسائية</div><stepper v-model="counts.evening" :max="28" label="الشعب المسائية"/></div>
          </div>
          <p class="hint mt-12">عند الزيادة تُضاف شعب بالحرف التالي، وعند الإنقاص تُحذف الشعب الأخيرة الفارغة فقط.</p>
          <button class="btn primary mt-12" @click="applyCounts">تطبيق</button>
        </div>
      </section>
      <section class="card">
        <div class="card-head"><ic name="pencil"/><h2 class="grow">الشعب</h2>
          <button class="btn sm" @click="addSection('morning')"><ic name="plus"/> صباحية</button>
          <button class="btn sm" @click="addSection('evening')"><ic name="plus"/> مسائية</button>
        </div>
        <empty v-if="!S.sections.length" icon="grid" title="لا توجد شعب بعد"/>
        <div class="table-wrap" v-else><table class="table"><tbody>
          <tr v-for="s in S.sections" :key="s.id">
            <td class="name-cell">{{ s.label }}<small>{{ [s.stage, F.students(s.summary.students), s.planned ? s.planned + ' محاضرة مقررة' : ''].filter(Boolean).join(' · ') }}</small></td>
            <td><div class="actions">
              <button class="btn ghost sm icon" title="تعديل" :aria-label="'تعديل ' + s.label" @click="edit(s)"><ic name="pencil"/></button>
              <button class="btn ghost sm icon" title="حذف" :aria-label="'حذف ' + s.label" @click="deleteSection(s)"><ic name="trash"/></button>
            </div></td>
          </tr>
        </tbody></table></div>
      </section>
    </div>

    <div v-else-if="t === 'identity'" class="panels wide-start">
      <section class="card">
        <div class="card-head"><ic name="stamp"/><h2>رأس الوثائق الرسمية</h2></div>
        <div class="card-body" v-if="inDept">
          <p class="muted" style="margin-bottom:12px">هوية الوثائق من القسم، وتظهر كما يكتبها رئيس القسم.</p>
          <dl class="doc-facts" style="gap:4px 28px"><div v-for="r in identityRows" :key="r[0]"><dt>{{ r[0] }}</dt><dd>{{ r[1] }}</dd></div></dl>
          <button class="btn mt-12" v-if="S.dept.role === 'head'" @click="go('dept', { tab: 'identity' })">تعديلها من صفحة القسم</button>
        </div>
        <div class="card-body" v-else><identity-form :value="S.settings.inst" @save="saveIdentity"/></div>
      </section>
      <section class="card card-pad">
        <h2 style="font-size:16.5px">أين تظهر؟</h2>
        <p class="muted small mt-8">في رأس كل وثيقة تطبعها من صفحة التقارير: السجل الرسمي، وقائمة الإنذارات، وكتب التنبيه، وورقة التوقيع. وتظهر في ملفات Excel أيضاً.</p>
        <button class="btn mt-12" v-if="S.sections.length" @click="go('reports', { kind: 'absences' })"><ic name="printer"/> معاينة الوثائق</button>
      </section>
    </div>

    <div v-else-if="t === 'account'" class="panels two">
      <section class="card">
        <div class="card-head"><ic name="user"/><h2>بيانات الأستاذ</h2></div>
        <form class="card-body col" @submit.prevent="saveProfile">
          <field label="اسم المستخدم"><input class="input" :value="S.account.username" disabled></field>
          <field label="اسم الأستاذ"><input class="input" v-model="profile.displayName" autocomplete="name"></field>
          <field label="المادة"><input class="input" v-model="profile.subject"></field>
          <div><button class="btn primary">حفظ</button></div>
        </form>
      </section>
      <div class="col">
        <section class="card">
          <div class="card-head"><ic name="lock"/><h2>كلمة المرور</h2></div>
          <form class="card-body col" @submit.prevent="changePassword">
            <input type="text" :value="S.account.username" autocomplete="username" hidden>
            <field label="كلمة المرور الحالية"><input class="input" type="password" v-model="pw.old" autocomplete="current-password"></field>
            <div class="grid-2">
              <field label="الجديدة"><input class="input" type="password" v-model="pw.n1" autocomplete="new-password"></field>
              <field label="تأكيد الجديدة"><input class="input" type="password" v-model="pw.n2" autocomplete="new-password"></field>
            </div>
            <div><button class="btn">تغيير كلمة المرور</button></div>
          </form>
        </section>
        <section class="card">
          <div class="card-head"><ic name="key"/><h2>مفتاح الاسترداد</h2></div>
          <div class="card-body">
            <p class="muted small">الطريقة الوحيدة لاستعادة كلمة المرور إذا نسيتها. إذا ضاع المفتاح فأنشئ مفتاحاً جديداً، ويتوقف القديم.</p>
            <button class="btn mt-12" @click="askSecret('key')"><ic name="key"/> إنشاء مفتاح جديد</button>
          </div>
        </section>
        <section class="card card-pad">
          <h2 style="font-size:16px">حذف الحساب</h2>
          <p class="muted small">{{ S.server && S.server.mode === 'local' && S.server.cloudLinked ? 'يُحذف الحساب وبياناته من هذا الحاسوب. يبقى حسابك على الموقع كما هو، وتحذفه من صفحة الموقع نفسها.' : 'يُحذف الحساب وكل شعبه وسجلات حضوره نهائياً. نزّل نسخة احتياطية أولاً إن كنت قد تحتاجها.' }}</p>
          <button class="btn danger-ghost sm mt-12" @click="askSecret('delete')"><ic name="trash"/> حذف الحساب</button>
        </section>
      </div>
    </div>

    <div v-else-if="t === 'network'" class="panels two">
      <section class="card">
        <div class="card-head"><ic name="refresh"/><h2>المزامنة</h2></div>
        <div class="card-body col" v-if="S.server">
          <div class="sync" :class="syncState.cls"><span class="led"></span><b class="grow">{{ syncState.text }}</b></div>
          <div v-for="r in syncRows" :key="r.id" class="row between" style="gap:12px">
            <div style="min-width:0"><b>{{ r.label }}</b><div class="muted small">{{ r.desc }}</div><div class="err" v-if="r.error">{{ r.error }}</div></div>
            <span class="badge" :class="r.cls">{{ r.state }}</span>
          </div>
          <div><button class="btn" :disabled="syncing" @click="syncNow"><ic name="refresh"/> {{ syncing ? 'جارٍ المزامنة...' : 'مزامنة الآن' }}</button></div>
          <p class="muted small">كل تعديل يُحفظ على هذا الجهاز أولاً ثم يُرسل عند توفر الاتصال. افتح حسابك من أي جهاز وستجد البيانات نفسها.</p>
        </div>
      </section>
      <section class="card" v-if="S.server && S.server.mode === 'local'">
        <div class="card-head"><ic name="wifi"/><h2>الخادم المحلي (شبكة القاعة)</h2></div>
        <div class="card-body col">
          <div class="banner flat" :class="S.server.running && S.server.primary ? 'info' : ''">
            <ic :name="S.server.running && S.server.primary ? 'checkCircle' : 'xCircle'"/>
            <span v-if="S.server.running && S.server.primary">يعمل، ويصل إليه الطلاب على <b class="ltr">{{ S.server.primary }}:{{ S.server.port }}</b></span>
            <span v-else-if="S.server.running">يعمل، لكن الحاسوب غير متصل بأي شبكة</span>
            <span v-else>لا يستجيب. تأكد أن نافذة الخادم مفتوحة على الحاسوب.</span>
          </div>
          <field v-if="S.server.hosts.length > 1" label="عنوان الشبكة المستخدم في الرمز" hint="غيّره فقط إذا كان الحاسوب متصلاً بأكثر من شبكة ولم يتمكن الطلاب من الاتصال.">
            <select class="input" :value="S.server.preferredHost || ''" @change="setHost">
              <option value="">تلقائي (موصى به)</option>
              <option v-for="h in S.server.hosts" :key="h.address" :value="h.address">{{ h.address }}</option>
            </select>
          </field>
          <template v-if="S.server.cloudConfigured">
            <div class="sep"></div>
            <h3 style="font-size:15.5px">الربط بحسابك على الموقع</h3>
            <p class="muted small" v-if="S.server.cloudLinked">حسابك مربوط بالموقع: كلما توفر الإنترنت على هذا الحاسوب تُرسل بياناتك إلى الموقع، وتصل إلى هنا تسجيلات الطلاب التي تمت عبره.</p>
            <p class="muted small" v-else>اربط حسابك لتصل بياناتك إلى الموقع كلما توفر الإنترنت، وتفتحها من أي جهاز. إذا لم يكن لك حساب هناك فسيُنشأ بالاسم وكلمة المرور نفسيهما.</p>
            <form class="row" v-if="!S.server.cloudLinked" @submit.prevent="linkCloud"><input class="input" type="password" v-model="cloudPw" placeholder="كلمة مرور حسابك" aria-label="كلمة مرور حسابك" autocomplete="current-password" style="max-width:220px"><input class="input" v-if="askWord" v-model="cloudWord" placeholder="كلمة التسجيل" aria-label="كلمة التسجيل" dir="auto" autocomplete="off" autocapitalize="none" style="max-width:220px"><button class="btn primary" :disabled="linking || !cloudPw"><ic name="link"/> ربط</button></form>
            <div v-else><button class="btn danger-ghost sm" @click="unlinkCloud"><ic name="unlink"/> إلغاء الربط</button></div>
          </template>
        </div>
      </section>
      <section class="card card-pad" v-else>
        <h2 style="font-size:16.5px">عند انقطاع الإنترنت</h2>
        <p class="muted mt-8">يستمر الرمز بالتغيّر كالمعتاد. يمسحه الطلاب فتُحفظ تسجيلاتهم في هواتفهم وتصل إليك عند عودة الاتصال. وما تعدّله أنت يُحفظ على جهازك ويُرسل بعد ذلك.</p>
        <p class="muted mt-12">للقاعة التي لا إنترنت فيها أبداً شغّل «الخادم المحلي» على حاسوبك. الخطوات في صفحة <button class="link" @click="go('help')">المساعدة</button>.</p>
      </section>
    </div>

    <div v-else class="panels two">
      <section class="card">
        <div class="card-head"><ic name="database"/><h2>النسخ الاحتياطي</h2></div>
        <div class="card-body col">
          <p class="muted small">بياناتك محفوظة في حسابك وتتزامن بين أجهزتك. ومع ذلك نزّل نسخة بين حين وآخر، واحتفظ بها على فلاش أو في بريدك.</p>
          <div class="row wrap">
            <button class="btn primary" @click="backup"><ic name="download"/> حفظ نسخة احتياطية</button>
            <button class="btn" @click="pickRestore"><ic name="upload"/> استعادة من نسخة</button>
            <input type="file" ref="restoreFile" accept=".hadir,.json,application/json" hidden @change="restoreChosen">
          </div>
        </div>
      </section>
      <section class="card">
        <div class="card-head"><ic name="newTerm"/><h2>فصل دراسي جديد</h2></div>
        <div class="card-body col">
          <p class="muted small">يبدأ العدّ من الصفر: تُحفظ نسخة من هذا الفصل وملف Excel على جهازك، ثم تُحذف محاضراته. وتختار أن تبقى قوائم الطلاب أو تُحذف.</p>
          <div><button class="btn" :disabled="!totals.sessions && !totals.students" @click="startTerm"><ic name="newTerm"/> بدء فصل جديد</button></div>
        </div>
      </section>
      <section class="card card-pad" style="grid-column:1/-1">
        <h2 style="font-size:16.5px">أين تُحفظ البيانات؟</h2>
        <p class="muted small mt-8">{{ S.server && S.server.mode === 'local' ? 'على هذا الحاسوب في مجلد الخادم المحلي (data)، مع نسخة في المتصفح.' : 'في حسابك على الموقع، مع نسخة في متصفح هذا الجهاز لتعمل الصفحة بدون إنترنت. عند تسجيل الخروج تُمسح النسخة من المتصفح بعد إرسال كل التعديلات.' }} <a href="about.html" target="_blank">عن النظام والخصوصية</a>. الإصدار <span class="num">{{ S.version }}</span>.</p>
      </section>
    </div>

    <modal v-if="editing" :title="'تعديل ' + editing.label" icon="pencil" @close="editing = null">
      <form class="col" id="sec-form" @submit.prevent="saveSection">
        <div class="grid-2"><field label="اسم الشعبة"><input class="input" v-model="editing.name" maxlength="30"></field><field label="المرحلة"><input class="input" v-model="editing.stage" maxlength="40" placeholder="المرحلة الثانية"></field></div>
        <field label="المحاضرات المقررة في الفصل" hint="فارغ: العدد العام في «قواعد الغياب»."><input class="input" type="number" min="0" max="200" v-model="editing.planned" :placeholder="rules.planned || ''" style="max-width:160px"></field>
      </form>
      <template #foot><button class="btn primary" form="sec-form">حفظ</button><button class="btn" @click="editing = null">إلغاء</button></template>
    </modal>

    <modal v-if="term" title="بدء فصل جديد" icon="newTerm" @close="term = null">
      <div class="col">
        <p>في هذا الفصل {{ F.lectures(totals.sessions) }} و{{ F.students(totals.students) }}. تُنزَّل أولاً نسخة احتياطية وملف Excel، ثم يُسأل عن الحذف.</p>
        <div class="kinds">
          <label :class="{ on: !term.students }"><input type="radio" :value="false" v-model="term.students"><b><ic name="users"/> الطلاب أنفسهم</b><small>تبقى الشعب والأسماء والرموز، وتُحذف المحاضرات</small></label>
          <label :class="{ on: term.students }"><input type="radio" :value="true" v-model="term.students"><b><ic name="userPlus"/> طلاب جدد</b><small>تبقى الشعب فارغة لقوائم جديدة</small></label>
        </div>
        <div class="grid-2" v-if="!inDept"><field label="العام الدراسي"><input class="input ltr" style="text-align:right" v-model="term.year"></field><field label="الفصل"><input class="input" v-model="term.term" placeholder="الفصل الدراسي الثاني"></field></div>
      </div>
      <template #foot><button class="btn primary" :disabled="busy" @click="newTerm"><ic name="download"/> تنزيل النسخة ثم المتابعة</button><button class="btn" @click="term = null">إلغاء</button></template>
    </modal>

    <modal v-if="restore" title="استعادة نسخة احتياطية" icon="upload" @close="restore = null">
      <p>الملف: <b>{{ restore.file }}</b></p>
      <p v-if="restore.teacher">الأستاذ: {{ restore.teacher.displayName }}، {{ restore.teacher.subject }}</p>
      <p>تاريخ النسخة: {{ F.date(restore.exportedAt) }}</p>
      <p>{{ F.sections(restore.sections) }}، {{ F.students(restore.students) }}، {{ F.lectures(restore.sessions) }}</p>
      <div class="banner mt-12">ستحلّ هذه البيانات محل بيانات حسابك الحالية على كل أجهزتك. تُنزَّل نسخة من بياناتك الحالية أولاً.</div>
      <template #foot><button class="btn danger" @click="doRestore">استعادة</button><button class="btn" @click="restore = null">إلغاء</button></template>
    </modal>

    <modal v-if="secretFor" :title="secretFor === 'delete' ? 'حذف الحساب نهائياً' : 'مفتاح استرداد جديد'" icon="lock" @close="secretFor = null">
      <form id="secret-form" class="col" @submit.prevent="confirmSecret">
        <p v-if="secretFor === 'delete'" class="err">سيُحذف الحساب وكل الشعب والطلاب والمحاضرات {{ S.server && S.server.mode === 'local' && S.server.cloudLinked ? 'من هذا الحاسوب' : 'نهائياً' }}. لا يمكن التراجع، لذا نزّل نسخة احتياطية أولاً.</p>
        <field label="كلمة المرور للتأكيد"><input class="input" type="password" v-model="secret" autocomplete="current-password" autofocus></field>
      </form>
      <template #foot><button class="btn" :class="secretFor === 'delete' ? 'danger' : 'primary'" form="secret-form" :disabled="!secret">تأكيد</button><button class="btn" @click="secretFor = null">إلغاء</button></template>
    </modal>

    <modal v-if="newKey" title="مفتاح الاسترداد الجديد" icon="key" @close="newKey = null">
      <p class="muted" style="margin-bottom:12px">احتفظ به في مكان آمن. المفتاح القديم توقف.</p>
      <div class="key-box">{{ newKey }}</div>
      <template #foot><button class="btn primary" @click="newKey = null">تم</button></template>
    </modal>
  </div>`,
};
