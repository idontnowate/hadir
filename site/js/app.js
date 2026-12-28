/* حاضر - صفحة الأستاذ (موقع يعمل حتى عند انقطاع الإنترنت) */
import './api.js';
import { examKey } from './core/arabic.js';

(function () {
  'use strict';
  const { createApp, reactive } = Vue;
  const api = window.hadir;
  const ICONS = window.ICONS;

  // ================================================================ helpers
  const LOCALE = 'ar-IQ-u-nu-latn';
  const F = {
    date: (t) => new Date(t).toLocaleDateString(LOCALE, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
    dateMid: (t) => new Date(t).toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' }),
    dateShort: (t) => new Date(t).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' }),
    day: (t) => new Date(t).getDate(),
    month: (t) => new Date(t).toLocaleDateString(LOCALE, { month: 'short' }),
    time: (t) => new Date(t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' }),
    timeSec: (t) => new Date(t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    duration(ms) {
      const m = Math.max(0, Math.round(ms / 60000));
      if (m < 1) return 'أقل من دقيقة';
      if (m < 60) return `${m} دقيقة`;
      const h = Math.floor(m / 60);
      return `${h} ساعة${m % 60 ? ` و${m % 60} دقيقة` : ''}`;
    },
    clock(ms) {
      const s = Math.max(0, Math.floor(ms / 1000));
      const h = Math.floor(s / 3600);
      const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
      const ss = String(s % 60).padStart(2, '0');
      return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
    },
    rel(t) {
      if (!t) return '—';
      const d = Date.now() - t;
      const days = Math.floor(d / 86400000);
      if (d < 60000) return 'الآن';
      if (d < 3600000) return `قبل ${Math.floor(d / 60000)} دقيقة`;
      if (days < 1) return `اليوم ${F.time(t)}`;
      if (days < 2) return `أمس ${F.time(t)}`;
      if (days < 7) return `قبل ${days} أيام`;
      return F.dateShort(t);
    },
    pct: (v) => (v == null ? '—' : `${v}%`),
    initials(name) {
      const parts = String(name || '').replace(/^(د|أ|م)\.\s*/, '').trim().split(/\s+/);
      return (parts[0] || '?').charAt(0) + (parts[1] ? parts[1].charAt(0) : '');
    },
  };

  const STATUS = {
    present: { label: 'حاضر', short: '✓' },
    late: { label: 'متأخر', short: 'ت' },
    excused: { label: 'مجاز', short: 'م' },
    absent: { label: 'غائب', short: '✗' },
    pending: { label: 'بانتظار موافقتك', short: '؟' },
  };
  const METHOD = { web: 'الموقع (إنترنت)', lan: 'شبكة القاعة', offline: 'بدون اتصال (أُرسل لاحقاً)', manual: 'يدوي', app: 'تطبيق الطالب' };
  const LEVEL = { ok: { label: 'منتظم', cls: 'b-ok' }, warn: { label: 'إنذار', cls: 'b-warn' }, fail: { label: 'تجاوز الغياب', cls: 'b-fail' }, none: { label: '—', cls: 'b-none' } };
  const SHIFT = { morning: 'صباحي', evening: 'مسائي' };

  // ================================================================ store
  const S = reactive({
    booting: true,
    account: null,
    settings: {},
    sections: [],
    server: null,
    live: null,
    liveOpen: false,
    qr: null,
    qrAt: 0,
    feed: [],
    flash: {},
    route: { name: 'home', params: {} },
    toasts: [],
    confirm: null,
    modal: null,
    summary: null,
    recordTick: 0,
    version: '',
    dataDir: '',
    setup: null,
    menu: false,
  });

  let toastId = 0;
  function toast(text, kind = 'info', ms = 3800) {
    const id = ++toastId;
    S.toasts.push({ id, text, kind });
    setTimeout(() => { S.toasts = S.toasts.filter((t) => t.id !== id); }, ms);
  }

  // IPC can only carry plain data; Vue's reactive proxies must be copied first.
  const plain = (v) => (v === undefined ? undefined : v && typeof File !== 'undefined' && v.file instanceof File ? v : JSON.parse(JSON.stringify(v)));

  async function call(method, payload, opts = {}) {
    try {
      return await api.call(method, plain(payload));
    } catch (e) {
      if (!e.code && !/[\u0600-\u06FF]/.test(e.message || '')) {
        console.error(e);
        e.message = 'حدث خطأ غير متوقع، حاول مرة أخرى';
      }
      if (e.code === 'AUTH') { S.account = null; S.live = null; }
      if (!opts.silent) toast(e.message, 'bad', 5000);
      throw e;
    }
  }

  function ask({ title, message, okText = 'تأكيد', cancelText = 'إلغاء', danger = false }) {
    return new Promise((resolve) => { S.confirm = { title, message, okText, cancelText, danger, resolve }; });
  }

  function go(name, params = {}) {
    S.route = { name, params };
    S.menu = false;
  }

  function applyState(s) {
    S.account = s.account;
    S.setup = s.setup || null;
    if (!s.account) return;
    S.settings = s.settings;
    S.sections = s.sections;
    S.server = s.server;
    S.live = s.live;
    S.qr = s.live && s.live.qr ? s.live.qr : null;
    S.qrAt = Date.now();
    S.version = s.version;
    S.dataDir = s.dataDir;
    if (!S.live) S.liveOpen = false;
  }

  async function refreshSections() {
    S.sections = await call('sections:list', {}, { silent: true }).catch(() => S.sections);
  }

  async function refreshServer() {
    S.server = await call('server:info', {}, { silent: true }).catch(() => S.server);
  }

  async function startLive(sectionId) {
    if (S.live) {
      if (S.live.section.id !== sectionId) toast('يوجد أخذ حضور جارٍ لشعبة أخرى، أنهِه أولاً', 'bad');
      S.liveOpen = true;
      return;
    }
    const sec = S.sections.find((s) => s.id === sectionId);
    if (sec && sec.summary.students === 0) {
      const ok = await ask({
        title: 'لا توجد أسماء في هذه الشعبة',
        message: 'أضف أسماء الطلاب أولاً ليتعرّف النظام عليهم عند المسح. هل تريد بدء أخذ الحضور على أي حال؟',
        okText: 'ابدأ على أي حال',
      });
      if (!ok) return;
    }
    const live = await call('live:start', { sectionId });
    S.feed = [];
    S.live = live;
    S.qr = live.qr;
    S.qrAt = Date.now();
    S.liveOpen = true;
  }

  async function resumeLive(sessionId) {
    if (S.live) {
      toast('يوجد أخذ حضور جارٍ، أنهِه أولاً', 'bad');
      S.liveOpen = true;
      return;
    }
    const live = await call('live:resume', { sessionId });
    S.feed = [];
    S.live = live;
    S.qr = live.qr;
    S.qrAt = Date.now();
    S.liveOpen = true;
  }

  function debounce(fn, ms) {
    let t = null;
    return function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  // ---------------------------------------------------------------- connection state (sidebar pill, settings, help)
  function syncSummary(sv) {
    if (!sv) return { cls: 'warn', text: 'جارٍ الاتصال...' };
    if (sv.mode === 'local') {
      if (!sv.running) return { cls: 'off', text: 'الخادم المحلي لا يستجيب' };
      if (!sv.primary) return { cls: 'warn', text: 'غير متصل بشبكة' };
      return { cls: '', text: `جاهز · ${sv.primary}:${sv.port}` };
    }
    const r = sv.sync && sv.sync.cloud;
    if (!r) return { cls: 'warn', text: 'جارٍ الاتصال...' };
    const pending = r.pending || 0;
    if (r.status === 'offline' || sv.online === false) {
      return { cls: 'warn', text: pending ? `بدون إنترنت · ${pending} تعديل بانتظار الإرسال` : 'بدون إنترنت · يعمل على هذا الجهاز' };
    }
    if (r.status === 'auth') return { cls: 'off', text: 'انتهت الجلسة' };
    if (r.status === 'error') return { cls: 'off', text: 'تعذّرت المزامنة' };
    if (pending) return { cls: 'warn', text: `جارٍ الإرسال (${pending})` };
    if (r.status === 'idle') return { cls: 'warn', text: 'جارٍ الاتصال...' };
    return { cls: '', text: 'متصل · كل البيانات محفوظة' };
  }

  // ---------------------------------------------------------------- events from the data layer
  api.on('qr:update', (q) => {
    if (S.live && q.sessionId === S.live.session.id) {
      S.qr = q;
      S.qrAt = Date.now();
    }
  });

  api.on('live:record', (e) => {
    S.recordTick++;
    if (!S.live || e.sessionId !== S.live.session.id) return;
    const st = S.live.students.find((x) => x.id === e.studentId);
    if (st) st.record = e.record;
    if (e.counts) S.live.counts = e.counts;
    if (e.record && !e.manual && e.student) {
      S.feed.unshift({ key: `${e.studentId}-${Date.now()}`, name: e.student.name, at: e.record.at, status: e.record.status, method: e.record.method });
      if (S.feed.length > 30) S.feed.length = 30;
      S.flash[e.studentId] = true;
      setTimeout(() => { delete S.flash[e.studentId]; }, 1300);
    }
  });

  api.on('live:changed', (e) => {
    if (S.live && 'projector' in e) S.live.projectorOpen = e.projector;
  });

  // the lecture was started, ended or updated on another device of this teacher
  api.on('live:sync', (live) => {
    if (!live) {
      if (S.live) {
        S.live = null;
        S.qr = null;
        S.liveOpen = false;
        refreshSections();
      }
    } else {
      const same = S.live && S.live.session.id === live.session.id;
      S.live = live;
      if (live.qr) { S.qr = live.qr; S.qrAt = Date.now(); }
      if (!same) S.feed = [];
    }
    S.recordTick++;
  });
  api.on('data:changed', debounce(() => { refreshSections(); S.recordTick++; }, 400));
  api.on('sync:status', (sv) => { S.server = sv; });
  api.on('auth:lost', () => {
    S.account = null;
    S.live = null;
    S.liveOpen = false;
    toast('انتهت الجلسة، سجّل الدخول مجدداً', 'bad', 6000);
  });

  // ================================================================ components
  const Icon = {
    props: { name: String },
    computed: { svg() { return ICONS[this.name] || ''; } },
    template: '<span class="ic" v-html="svg"></span>',
  };

  const Modal = {
    props: { title: String, wide: Boolean, icon: String },
    emits: ['close'],
    template: `
      <div class="overlay" @mousedown.self="$emit('close')">
        <div class="modal" :class="{ wide }" role="dialog">
          <div class="modal-head">
            <ic v-if="icon" :name="icon" style="width:22px;height:22px;color:var(--primary)"/>
            <h3 class="grow">{{ title }}</h3>
            <button class="btn ghost icon sm" @click="$emit('close')" title="إغلاق"><ic name="x"/></button>
          </div>
          <div class="modal-body"><slot/></div>
          <div class="modal-foot" v-if="$slots.foot"><slot name="foot"/></div>
        </div>
      </div>`,
  };

  const Stepper = {
    props: { modelValue: Number, min: { type: Number, default: 0 }, max: { type: Number, default: 20 } },
    emits: ['update:modelValue'],
    methods: {
      set(v) { this.$emit('update:modelValue', Math.min(this.max, Math.max(this.min, v))); },
    },
    template: `
      <div class="stepper">
        <button type="button" @click="set(modelValue + 1)">+</button>
        <span class="num">{{ modelValue }}</span>
        <button type="button" @click="set(modelValue - 1)">−</button>
      </div>`,
  };

  const Toggle = {
    props: { modelValue: Boolean, title: String, desc: String },
    emits: ['update:modelValue'],
    template: `
      <label class="check">
        <span class="switch"><input type="checkbox" :checked="modelValue" @change="$emit('update:modelValue', $event.target.checked)"><span></span></span>
        <span><b>{{ title }}</b><small v-if="desc">{{ desc }}</small></span>
      </label>`,
  };

  // ---------------------------------------------------------------- auth
  const AuthView = {
    data() {
      return {
        mode: 'login',
        busy: false,
        error: '',
        accounts: [],
        f: { username: '', password: '', password2: '', displayName: '', subject: '', morning: 2, evening: 2, recoveryKey: '', newPassword: '', alsoCloud: true },
        key: '',
        keyState: null,
        copied: false,
        info: { mode: api.mode, cloudConfigured: false },
        cloudNote: '',
      };
    },
    async mounted() {
      try {
        this.info = await api.call('app:info');
        this.accounts = await api.call('auth:accounts');
        if (this.accounts.length) this.f.username = this.accounts[0].username;
      } catch (e) { /* first visit */ }
    },
    methods: {
      switchMode(m) { this.mode = m; this.error = ''; },
      async submit() {
        this.error = '';
        this.busy = true;
        try {
          if (this.mode === 'login') {
            applyState(await api.call('auth:login', { username: this.f.username, password: this.f.password }));
          } else if (this.mode === 'register') {
            if (this.f.password !== this.f.password2) throw new Error('كلمتا المرور غير متطابقتين');
            if (this.f.morning + this.f.evening === 0) throw new Error('حدد عدد الشعب الصباحية أو المسائية');
            const r = await api.call('auth:register', {
              displayName: this.f.displayName, subject: this.f.subject, username: this.f.username, password: this.f.password,
              morningCount: this.f.morning, eveningCount: this.f.evening, alsoCloud: this.f.alsoCloud,
            });
            this.key = r.recoveryKey;
            this.cloudNote = this.info.mode === 'local' && this.info.cloudConfigured && this.f.alsoCloud && !r.cloudLinked
              ? 'تعذّر إنشاء الحساب على الموقع الآن (لا يوجد إنترنت، أو أن اسم المستخدم مستخدم هناك). يمكنك ربطه لاحقاً من الإعدادات ← الاتصال والمزامنة.'
              : '';
            this.keyState = r.state;
            this.mode = 'key';
          } else if (this.mode === 'recover') {
            applyState(await api.call('auth:recover', { username: this.f.username, recoveryKey: this.f.recoveryKey, newPassword: this.f.newPassword }));
            toast('تم تعيين كلمة المرور الجديدة', 'ok');
          }
        } catch (e) {
          this.error = e.message;
        } finally {
          this.busy = false;
        }
      },
      copyKey() {
        navigator.clipboard.writeText(this.key).then(() => { this.copied = true; }).catch(() => {});
      },
      finish() { applyState(this.keyState); },
      pick(a) { this.f.username = a.username; this.$nextTick(() => this.$refs.pw && this.$refs.pw.focus()); },
    },
    template: `
    <div class="auth">
      <section class="auth-hero">
        <div>
          <div class="logo"><img src="assets/logo.svg" alt=""><b>حاضر</b></div>
          <h1>نظام تسجيل حضور الطلاب<br>برمز QR متغيّر</h1>
          <p>خذ حضور شعبتك خلال دقيقة: يظهر رمز يتغيّر كل ثانيتين، ويمسحه الطلاب من هواتفهم فيُسجَّل حضورهم فوراً — حتى بدون إنترنت.</p>
          <div class="features">
            <div class="feature"><ic name="refresh"/><div><b>رمز يتغيّر كل ثانيتين</b><small>تصوير الرمز وإرساله لطالب غائب لا ينفع</small></div></div>
            <div class="feature"><ic name="wifiOff"/><div><b>يعمل عند انقطاع الإنترنت</b><small>تُحفظ التسجيلات في هواتف الطلاب وتصل عند عودة الاتصال</small></div></div>
            <div class="feature"><ic name="key"/><div><b>رمز شخصي لكل طالب</b><small>حسابه يعمل على هاتف واحد، ومن يسجّل الخروج ينتظر 15 دقيقة</small></div></div>
            <div class="feature"><ic name="sheet"/><div><b>تقارير Excel</b><small>نسب الحضور والغياب والإنذارات لكل شعبة</small></div></div>
          </div>
        </div>
        <small style="color:#99f6e4">{{ info.mode === 'local' ? 'الخادم المحلي: البيانات محفوظة على هذا الحاسوب ويعمل بدون إنترنت' : 'بياناتك محفوظة في حسابك وعلى جهازك، وتتزامن تلقائياً' }}</small>
      </section>
      <section class="auth-side">
        <div class="auth-card">
          <div class="banner" v-if="S.setup === 'NOT_CONFIGURED'" style="margin:0 0 18px"><ic name="alert"/><span class="grow">الموقع غير مربوط بقاعدة البيانات بعد. ضع عنوان مشروع Supabase ومفتاحه العام في ملف <span class="kbd ltr">config.js</span> كما في دليل التشغيل.</span></div>
          <template v-if="mode === 'login'">
            <h2>تسجيل الدخول</h2>
            <p class="sub">ادخل إلى حسابك لإدارة شعبك وأخذ الحضور</p>
            <div class="quick-accounts" v-if="accounts.length > 1">
              <button v-for="a in accounts" :key="a.username" type="button" @click="pick(a)">
                <span class="avatar">{{ F.initials(a.displayName) }}</span>{{ a.displayName }} · {{ a.subject }}
              </button>
            </div>
            <form class="col" style="gap:14px" @submit.prevent="submit">
              <div class="field"><label>اسم المستخدم</label><input class="input" v-model="f.username" autofocus></div>
              <div class="field"><label>كلمة المرور</label><input class="input" type="password" v-model="f.password" ref="pw"></div>
              <div class="err" v-if="error">{{ error }}</div>
              <button class="btn primary lg block" :disabled="busy">{{ busy ? 'جارٍ الدخول...' : 'دخول' }}</button>
            </form>
            <div class="auth-switch"><button class="link" @click="switchMode('recover')">نسيت كلمة المرور؟</button></div>
            <div class="auth-switch">أستاذ جديد؟ <button class="link" @click="switchMode('register')">إنشاء حساب</button></div>
          </template>

          <template v-else-if="mode === 'register'">
            <h2>حساب أستاذ جديد</h2>
            <p class="sub">لكل أستاذ مادة حساب منفصل بشعبه وطلابه</p>
            <form class="col" style="gap:13px" @submit.prevent="submit">
              <div class="grid-2">
                <div class="field"><label>اسم الأستاذ</label><input class="input" v-model="f.displayName" placeholder="د. علي حسن"></div>
                <div class="field"><label>المادة</label><input class="input" v-model="f.subject" placeholder="الرياضيات"></div>
              </div>
              <div class="field"><label>اسم المستخدم</label><input class="input" v-model="f.username" placeholder="مثال: ali" dir="auto"></div>
              <div class="grid-2">
                <div class="field"><label>كلمة المرور</label><input class="input" type="password" v-model="f.password"></div>
                <div class="field"><label>تأكيد كلمة المرور</label><input class="input" type="password" v-model="f.password2"></div>
              </div>
              <div class="field"><label>عدد الشعب</label>
                <div class="shift-pick">
                  <div class="shift-box morning"><div><ic name="sun"/> الشعب الصباحية</div><stepper v-model="f.morning" :max="28"/></div>
                  <div class="shift-box evening"><div><ic name="moon"/> الشعب المسائية</div><stepper v-model="f.evening" :max="28"/></div>
                </div>
                <span class="hint">ستُنشأ الشعب تلقائياً بأسماء (أ، ب، ج ...) ويمكنك تعديلها لاحقاً.</span>
              </div>
              <label class="check" v-if="info.mode === 'local' && info.cloudConfigured"><input type="checkbox" v-model="f.alsoCloud"><span>أنشئ الحساب على الموقع أيضاً لتصل بياناتك إلى حسابك على الإنترنت</span></label>
              <div class="err" v-if="error">{{ error }}</div>
              <button class="btn primary lg block" :disabled="busy">{{ busy ? 'جارٍ الإنشاء...' : 'إنشاء الحساب' }}</button>
            </form>
            <div class="auth-switch">لديك حساب؟ <button class="link" @click="switchMode('login')">تسجيل الدخول</button></div>
          </template>

          <template v-else-if="mode === 'recover'">
            <h2>استعادة كلمة المرور</h2>
            <p class="sub">استخدم مفتاح الاسترداد الذي ظهر لك عند إنشاء الحساب</p>
            <form class="col" style="gap:14px" @submit.prevent="submit">
              <div class="field"><label>اسم المستخدم</label><input class="input" v-model="f.username"></div>
              <div class="field"><label>مفتاح الاسترداد</label><input class="input ltr" style="text-align:center;letter-spacing:2px" v-model="f.recoveryKey" placeholder="XXXX-XXXX-XXXX"></div>
              <div class="field"><label>كلمة المرور الجديدة</label><input class="input" type="password" v-model="f.newPassword"></div>
              <div class="err" v-if="error">{{ error }}</div>
              <button class="btn primary lg block" :disabled="busy">تعيين كلمة المرور</button>
            </form>
            <div class="auth-switch"><button class="link" @click="switchMode('login')">رجوع لتسجيل الدخول</button></div>
          </template>

          <template v-else-if="mode === 'key'">
            <h2>تم إنشاء الحساب ✓</h2>
            <p class="sub">هذا مفتاح الاسترداد الخاص بك. اكتبه واحتفظ به في مكان آمن، فهو الطريقة الوحيدة لاستعادة كلمة المرور إذا نسيتها.</p>
            <div class="key-box">{{ key }}</div>
            <p class="muted small mt-12" v-if="cloudNote">{{ cloudNote }}</p>
            <div class="row mt-16">
              <button class="btn" @click="copyKey"><ic name="copy"/>{{ copied ? 'تم النسخ' : 'نسخ المفتاح' }}</button>
              <button class="btn primary grow" @click="finish">حفظت المفتاح، متابعة</button>
            </div>
          </template>
        </div>
      </section>
    </div>`,
  };

  // ---------------------------------------------------------------- personal codes
  const siteOffline = () => !!(S.server && S.server.mode === 'cloud' && S.server.online === false);

  /** The code of one student: to tell it again, or to replace it. */
  const CodeModal = {
    components: { Modal },
    props: { student: Object },
    emits: ['close', 'changed'],
    data() { return { code: this.student.code, fresh: false }; },
    computed: {
      hasExam() { return !!examKey(this.student.studentNo); },
      message() {
        const link = S.server && S.server.mode === 'cloud' ? S.server.studentUrl : '';
        return [
          `رمزك الشخصي لتسجيل الحضور في مادة ${S.account.subject}: ${this.code}`,
          `الرقم الامتحاني: ${this.student.studentNo}`,
          link && `صفحة الطالب: ${link}`,
          'لا تعطِ رمزك لأحد.',
        ].filter(Boolean).join('\n');
      },
    },
    methods: {
      copy() {
        navigator.clipboard.writeText(this.message)
          .then(() => toast('تم نسخ الرسالة، الصقها في محادثة خاصة مع الطالب', 'ok'))
          .catch(() => toast('المتصفح منع النسخ، اكتب الرمز للطالب', 'bad'));
      },
      async renew() {
        const yes = await ask({
          title: 'رمز جديد',
          message: `سيتوقف الرمز الحالي للطالب ${this.student.name} فوراً، ويُسجَّل خروجه من الهاتف الذي دخل منه. يستطيع الدخول بالرمز الجديد من أي هاتف مباشرة دون انتظار.`,
          okText: 'رمز جديد',
        });
        if (!yes) return;
        const st = await call('students:newCode', { id: this.student.id });
        this.code = st.code;
        this.fresh = true;
        this.$emit('changed');
        if (siteOffline()) toast('سيعمل الرمز الجديد عند عودة الاتصال بالإنترنت', 'info', 6000);
      },
    },
    template: `
    <modal title="الرمز الشخصي" icon="key" @close="$emit('close')">
      <div class="center">
        <h3>{{ student.name }}</h3>
        <p class="muted" v-if="hasExam">الرقم الامتحاني <b class="num ltr">{{ student.studentNo }}</b></p>
        <div class="code-big num ltr" :class="{ fresh }">{{ code }}</div>
        <p class="small" v-if="fresh" style="color:var(--ok);font-weight:800">رمز جديد: أعطه للطالب، فالرمز القديم لم يعد يعمل</p>
      </div>
      <div class="banner" v-if="!hasExam" style="margin:14px 0 0"><ic name="alert"/><span>أضف الرقم الامتحاني للطالب أولاً، فهو يدخل بالرقم الامتحاني والرمز الشخصي معاً.</span></div>
      <p class="muted small mt-12">إذا ضاع الرمز، أو عرفه شخص آخر، أو غيّر الطالب هاتفه ولا يريد الانتظار، فأعطه رمزاً جديداً.</p>
      <template #foot>
        <button class="btn primary" v-if="hasExam" @click="copy"><ic name="copy"/> نسخ رسالة للطالب</button>
        <button class="btn" @click="renew"><ic name="refresh"/> رمز جديد</button>
        <span class="grow"></span>
        <button class="btn" @click="$emit('close')">إغلاق</button>
      </template>
    </modal>`,
  };

  /** Hand out the codes of one section or several: slips to cut, or an Excel file. */
  const CodesModal = {
    components: { Modal },
    props: { sections: Array },
    emits: ['close', 'done'],
    data() { return { which: 'all', sheet: null, busy: false }; },
    computed: {
      ids() { return this.sections.map((s) => s.id); },
      title() { return this.sections.length === 1 ? 'الرموز الشخصية: ' + this.sections[0].label : 'الرموز الشخصية لكل الشعب'; },
      due() { return this.sections.reduce((n, s) => n + s.codesDue, 0); },
      total() { return this.sections.reduce((n, s) => n + s.summary.students, 0); },
      /** Some have their codes already, others were added later. */
      mixed() { return this.due > 0 && this.sections.some((s) => s.codesAt); },
      givenAt() { return this.sections.length === 1 ? this.sections[0].codesAt : null; },
    },
    created() { if (this.mixed) this.which = 'new'; },
    beforeUnmount() { document.body.classList.remove('printing'); },
    methods: {
      async given() {
        await call('codes:given', { sectionIds: this.ids });
        this.$emit('done');
      },
      async print() {
        const sheet = await call('codes:sheet', { sectionIds: this.ids, onlyNew: this.which === 'new' });
        sheet.sections = sheet.sections.filter((s) => s.students.length);
        if (!sheet.sections.length) { toast('أضف الأرقام الامتحانية للطلاب أولاً', 'bad'); return; }
        for (const sec of sheet.sections) {
          sec.rows = [];
          for (let i = 0; i < sec.students.length; i += 3) sec.rows.push([0, 1, 2].map((k) => sec.students[i + k] || null));
        }
        this.sheet = sheet;
        await this.$nextTick();
        const over = () => { document.body.classList.remove('printing'); window.removeEventListener('afterprint', over); };
        window.addEventListener('afterprint', over);
        document.body.classList.add('printing'); // the printer sees the slips only
        window.print();
        await call('codes:given', { sectionIds: this.ids });
        refreshSections();
      },
      async excel() {
        this.busy = true;
        try {
          const f = await call('codes:export', { sectionIds: this.ids });
          if (!f) return;
          toast('تم تنزيل ملف Excel', 'ok');
          await call('codes:given', { sectionIds: this.ids });
          refreshSections();
        } finally { this.busy = false; }
      },
    },
    template: `
    <modal :title="title" icon="key" @close="$emit('done')">
      <p>يدخل كل طالب صفحة الطالب <b>برقمه الامتحاني ورمزه الشخصي</b>، ولا يستطيع تسجيل حضوره بدونهما. سلّم كل طالب رمزه وحده.</p>
      <div class="pick mt-12" v-if="mixed">
        <label :class="{ on: which === 'new' }"><input type="radio" value="new" v-model="which"> المضافون بعد آخر تسليم للرموز <b class="num">({{ due }})</b></label>
        <label :class="{ on: which === 'all' }"><input type="radio" value="all" v-model="which"> كل الطلاب <b class="num">({{ total }})</b></label>
      </div>
      <div class="hand-out mt-12">
        <button @click="print"><ic name="printer"/><span><b>طباعة قصاصات للتوزيع</b><small>قصاصة لكل طالب فيها اسمه ورقمه الامتحاني ورمزه، تقصّها وتوزعها في القاعة</small></span></button>
        <button @click="excel" :disabled="busy"><ic name="sheet"/><span><b>تنزيل ملف Excel</b><small>قائمة الأسماء والرموز، لترسل لكل طالب رمزه في محادثة خاصة</small></span></button>
      </div>
      <div class="banner" style="margin:14px 0 0"><ic name="shield"/><span>لا تنشر القائمة في مجموعة الطلاب: من يعرف رمز زميله يستطيع الدخول بحسابه.</span></div>
      <p class="muted small mt-12">لرؤية رمز طالب واحد أو استبداله اضغط أيقونة المفتاح بجانب اسمه في صفحة الشعبة.<template v-if="givenAt"> آخر تسليم للرموز: {{ F.dateMid(givenAt) }}.</template></p>
      <template #foot>
        <button class="btn" v-if="due" @click="given"><ic name="check"/> سلّمتها للطلاب، لا تذكّرني</button>
        <span class="grow"></span>
        <button class="btn" @click="$emit('done')">إغلاق</button>
      </template>
      <teleport to="body">
        <div id="print" v-if="sheet">
          <section v-for="sec in sheet.sections" :key="sec.id">
            <header><b>الرموز الشخصية: {{ sec.label }}</b><span>مادة {{ sheet.subject }} · {{ sheet.teacher }} · {{ sec.students.length }} طالب</span></header>
            <table>
              <tr v-for="(row, i) in sec.rows" :key="i">
                <td v-for="(st, k) in row" :key="k" :class="{ none: !st }">
                  <div class="slip" v-if="st">
                    <div class="slip-text">
                      <b class="slip-name">{{ st.name }}</b>
                      <small>مادة {{ sheet.subject }}</small>
                      <div><small>الرقم الامتحاني</small><span class="ltr">{{ st.studentNo }}</span></div>
                      <div><small>الرمز الشخصي</small><strong class="ltr">{{ st.code }}</strong></div>
                    </div>
                    <div class="slip-qr" v-if="sheet.qr"><div v-html="sheet.qr"></div><small>صفحة الطالب</small></div>
                  </div>
                </td>
              </tr>
            </table>
          </section>
        </div>
      </teleport>
    </modal>`,
  };

  // ---------------------------------------------------------------- home
  const HomeView = {
    components: { CodesModal },
    data() { return { atRisk: [], recent: [], handing: [] }; },
    computed: {
      due() { return S.sections.filter((s) => s.codesDue); },
      handingOut() { return S.sections.filter((s) => this.handing.includes(s.id)); },
      morning() { return S.sections.filter((s) => s.shift === 'morning'); },
      evening() { return S.sections.filter((s) => s.shift === 'evening'); },
      totals() {
        let students = 0, sessions = 0, sum = 0, n = 0;
        for (const s of S.sections) {
          students += s.summary.students;
          sessions += s.summary.sessions;
          if (s.summary.avgAttendance != null) { sum += s.summary.avgAttendance; n++; }
        }
        return { students, sessions, avg: n ? Math.round(sum / n) : null };
      },
      serverWarning() {
        const sv = S.server;
        if (!sv) return null;
        if (sv.mode === 'local') {
          if (!sv.running) return 'تعذّر الاتصال بالخادم المحلي. تأكد أن نافذة الخادم ما زالت مفتوحة على الحاسوب.';
          if (!sv.primary) return 'الحاسوب غير متصل بأي شبكة. اتصل بشبكة واي فاي أو شغّل نقطة اتصال ليتمكن الطلاب من المسح.';
          return null;
        }
        if (sv.online === false) return 'لا يوجد اتصال بالإنترنت الآن. يمكنك أخذ الحضور كالمعتاد: الرمز يستمر بالتغيّر، وتسجيلات الطلاب تُحفظ في هواتفهم وتصل عند عودة الاتصال.';
        return null;
      },
    },
    created() {
      this.reload = debounce(this.load, 600);
    },
    mounted() { this.load(); refreshServer(); },
    watch: { 'S.recordTick'() { this.reload(); } },
    methods: {
      async load() {
        const [a, r] = await Promise.all([call('atRisk:list', {}, { silent: true }), call('recent:sessions', {}, { silent: true })]);
        this.atRisk = a;
        this.recent = r;
        refreshSections();
      },
      barCls(v) { return v == null ? '' : v < 70 ? 'bad' : v < 85 ? 'warn' : ''; },
      open(sec) { go('section', { id: sec.id }); },
      take(sec) { startLive(sec.id); },
    },
    template: `
    <div>
      <div class="hello">
        <div class="avatar" style="width:56px;height:56px;border-radius:16px;font-size:22px">{{ F.initials(S.account.displayName) }}</div>
        <div class="grow">
          <h2>مرحباً، {{ S.account.displayName }}</h2>
          <p>مادة {{ S.account.subject }} · {{ F.date(Date.now()) }}</p>
        </div>
      </div>
      <div class="banner" v-if="serverWarning"><ic name="wifiOff"/><span class="grow">{{ serverWarning }}</span><button class="btn sm" @click="go('help')">طريقة الاتصال</button></div>
      <div class="banner" v-if="S.server && S.server.outdated"><ic name="database"/>
        <span class="grow" v-if="S.server.mode === 'local'">ملف الخادم <b class="ltr">server.py</b> أقدم من صفحات الموقع، ولن يستطيع الطلاب الدخول برموزهم قبل تحديثه: استبدله بالملف الجديد ثم شغّل الخادم من جديد.</span>
        <span class="grow" v-else>قاعدة بيانات الموقع تحتاج تحديثاً، ولن يستطيع الطلاب الدخول برموزهم قبله: شغّل ملف <b class="ltr">hadir.sql</b> من جديد في Supabase (راجع دليل التشغيل)، أو أبلغ من يدير الموقع.</span>
      </div>
      <div class="banner info" v-if="due.length">
        <ic name="key"/>
        <span class="grow">لكل طالب <b>رمز شخصي</b> يدخل به من هاتفه مع رقمه الامتحاني. سلّم الطلاب رموزهم قبل المحاضرة القادمة: {{ due.length === 1 ? due[0].label : due.length + ' شعب لم تستلم رموزها' }}.</span>
        <button class="btn sm primary" @click="handing = due.map((s) => s.id)">تسليم الرموز</button>
      </div>
      <codes-modal v-if="handingOut.length" :sections="handingOut" @done="handing = []"/>

      <div class="stats">
        <div class="card stat"><div class="ic-box tint-teal"><ic name="grid"/></div><div><b class="num">{{ S.sections.length }}</b><small>شعبة</small></div></div>
        <div class="card stat"><div class="ic-box tint-indigo"><ic name="users"/></div><div><b class="num">{{ totals.students }}</b><small>طالب مسجّل</small></div></div>
        <div class="card stat"><div class="ic-box tint-amber"><ic name="calendar"/></div><div><b class="num">{{ totals.sessions }}</b><small>محاضرة مسجّلة</small></div></div>
        <div class="card stat"><div class="ic-box tint-green"><ic name="chart"/></div><div><b class="num">{{ F.pct(totals.avg) }}</b><small>متوسط نسبة الحضور</small></div></div>
      </div>

      <div class="shifts">
        <div v-for="g in [{ key: 'morning', title: 'الشعب الصباحية', icon: 'sun', list: morning }, { key: 'evening', title: 'الشعب المسائية', icon: 'moon', list: evening }]" :key="g.key" class="shift-col" :class="g.key">
          <div class="shift-head">
            <div class="ic-box"><ic :name="g.icon"/></div>
            <h3 class="grow">{{ g.title }}</h3>
            <span class="count-chip num">{{ g.list.length }} شعبة</span>
          </div>
          <div class="sec-grid" v-if="g.list.length">
            <div v-for="sec in g.list" :key="sec.id" class="card sec-card" :class="sec.shift" @click="open(sec)">
              <div class="row">
                <div class="sec-letter">{{ sec.name }}</div>
                <div class="grow">
                  <div style="font-weight:900;font-size:16px">شعبة {{ sec.name }}</div>
                  <div class="muted small">{{ sec.summary.students }} طالب · {{ sec.summary.sessions }} محاضرة</div>
                </div>
                <span v-if="sec.summary.live" class="badge b-live"><span class="live-dot"></span> جارٍ</span>
              </div>
              <div class="sec-meta"><span>نسبة الحضور</span><b class="num">{{ F.pct(sec.summary.avgAttendance) }}</b></div>
              <div class="bar" :class="barCls(sec.summary.avgAttendance)"><i :style="{ width: (sec.summary.avgAttendance || 0) + '%' }"></i></div>
              <div class="row mt-8 small" style="gap:6px;min-height:24px">
                <span v-if="sec.summary.fail" class="badge b-fail">{{ sec.summary.fail }} تجاوز</span>
                <span v-if="sec.summary.warn" class="badge b-warn">{{ sec.summary.warn }} إنذار</span>
                <span class="muted" v-if="sec.summary.lastSessionAt">آخر محاضرة: {{ F.rel(sec.summary.lastSessionAt) }}</span>
              </div>
              <div class="sec-actions">
                <button class="btn primary sm grow" @click.stop="take(sec)"><ic name="qr"/> أخذ الحضور</button>
                <button class="btn sm" @click.stop="open(sec)">الطلاب</button>
              </div>
            </div>
          </div>
          <div v-else class="empty"><ic :name="g.icon"/><h4>لا توجد شعب {{ g.key === 'morning' ? 'صباحية' : 'مسائية' }}</h4><button class="btn sm mt-8" @click="go('settings', { tab: 'sections' })">إضافة شعب</button></div>
        </div>
      </div>

      <div class="grid-2 mt-24" style="align-items:start">
        <div class="card">
          <div class="card-head"><ic name="alert" style="color:var(--warn)"/><h3 class="grow">طلاب تجاوزوا نسبة الغياب أو قاربوها</h3><span class="badge b-grey num">{{ atRisk.length }}</span></div>
          <div v-if="!atRisk.length" class="empty small"><ic name="checkCircle"/><h4>لا يوجد</h4>جميع الطلاب ضمن النسبة المسموحة</div>
          <div v-else class="table-wrap" style="max-height:340px">
            <table class="table"><tbody>
              <tr v-for="s in atRisk.slice(0, 40)" :key="s.id" class="clickable" @click="go('section', { id: s.sectionId })">
                <td class="name-cell">{{ s.name }}<div class="muted small">{{ s.section }}</div></td>
                <td class="num">{{ s.stats.absent + s.stats.pending }} غياب من {{ s.stats.total }}</td>
                <td><span class="badge" :class="LEVEL[s.stats.level].cls">{{ LEVEL[s.stats.level].label }} {{ s.stats.absencePct }}%</span></td>
              </tr>
            </tbody></table>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><ic name="history" style="color:var(--primary)"/><h3 class="grow">آخر المحاضرات</h3></div>
          <div v-if="!recent.length" class="empty small"><ic name="calendar"/><h4>لم تأخذ الحضور بعد</h4>اختر شعبة واضغط «أخذ الحضور»</div>
          <div class="ses-list" v-else>
            <div class="ses-item" v-for="r in recent" :key="r.id" @click="go('session', { id: r.id })">
              <div class="ses-date"><b class="num">{{ F.day(r.startedAt) }}</b><small>{{ F.month(r.startedAt) }}</small></div>
              <div class="grow"><b>{{ r.section }}</b><div class="muted small">{{ F.dateMid(r.startedAt) }} · {{ F.time(r.startedAt) }}</div></div>
              <span v-if="r.status === 'open'" class="badge b-live"><span class="live-dot"></span> جارٍ</span>
              <span class="badge b-present num">{{ r.counts.present + r.counts.late }} / {{ r.counts.total }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>`,
  };

  // ---------------------------------------------------------------- add students modal
  const AddStudentsModal = {
    components: { Modal },
    props: { section: Object },
    emits: ['close', 'done'],
    data() { return { tab: 'paste', text: '', items: [], file: '', busy: false }; },
    computed: {
      noExam() { return this.items.filter((it) => !examKey(it.studentNo)).length; },
      withCode() { return this.items.filter((it) => it.code).length; },
      dupes() {
        const seen = new Map();
        for (const it of this.items) { const k = examKey(it.studentNo); if (k) seen.set(k, (seen.get(k) || 0) + 1); }
        return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k));
      },
    },
    created() { this.parse = debounce(this.parseNow, 250); },
    watch: { text() { this.parse(); } },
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
      async template() {
        const f = await call('students:template');
        if (f) toast('تم تنزيل النموذج', 'ok');
      },
      isDupe(it) { return this.dupes.has(examKey(it.studentNo)); },
      async save() {
        if (!this.items.length) return;
        if (this.dupes.size && !(await ask({ title: 'أرقام امتحانية مكررة', message: `في القائمة ${this.dupes.size} رقم امتحاني مكرر (معلَّم بالأحمر). الطالب الثاني صاحب الرقم نفسه لن يُضاف، وتُكمَّل بياناته في الطالب الأول. هل تريد المتابعة؟`, okText: 'متابعة' }))) return;
        this.busy = true;
        try {
          const r = await call('students:add', { sectionId: this.section.id, items: this.items });
          const parts = [`تمت إضافة ${r.added} طالب`];
          if (r.updated) parts.push(`وتحديث بيانات ${r.updated} طالب موجود`);
          if (r.skipped.length) parts.push(`وتجاهل ${r.skipped.length} موجود مسبقاً`);
          toast(parts.join('، '), 'ok', 5000);
          this.$emit('done');
        } finally {
          this.busy = false;
        }
      },
      switchTab(t) { this.tab = t; this.items = []; this.file = ''; if (t === 'paste') this.parseNow(); },
    },
    template: `
    <modal :title="'إضافة طلاب إلى ' + section.label" wide icon="users" @close="$emit('close')">
      <div class="banner info" style="margin-bottom:14px"><ic name="info"/><span>أضف قائمة العمادة: <b>الاسم والرقم الامتحاني</b>، ورقم الهاتف إن وُجد. يُنشئ النظام لكل طالب رمزاً شخصياً يدخل به من هاتفه، وإذا كان في القائمة عمود «الرمز الشخصي» فسيُستخدم كما هو.</span></div>
      <div class="tabs" style="padding:0;margin-bottom:16px">
        <button class="tab" :class="{ active: tab === 'paste' }" @click="switchTab('paste')"><ic name="pencil"/> لصق من Excel أو كتابة</button>
        <button class="tab" :class="{ active: tab === 'file' }" @click="switchTab('file')"><ic name="sheet"/> رفع ملف Excel</button>
      </div>
      <div class="grid-2" style="align-items:start">
        <div>
          <template v-if="tab === 'paste'">
            <textarea class="input" v-model="text" placeholder="انسخ من ملف العمادة أعمدة الاسم والرقم الامتحاني ورقم الهاتف والصقها هنا،&#10;أو اكتب كل طالب في سطر:&#10;أحمد علي حسين 2025001 07701234567&#10;زينب كريم عبد الله 2025002 07801234567" style="min-height:300px" autofocus></textarea>
            <p class="muted small mt-8">يتعرف النظام على الأعمدة تلقائياً، ويُحذف الترقيم في أول السطر. يمكنك لصق القائمة مرة أخرى لاحقاً: الطالب الموجود لا يتكرر، وتُكمَّل أرقامه الناقصة.</p>
          </template>
          <template v-else>
            <div class="empty" style="border:2px dashed var(--border-2);border-radius:16px">
              <ic name="sheet"/>
              <h4>اختر ملف Excel (xlsx) أو CSV</h4>
              <p class="small">يتعرف النظام تلقائياً على أعمدة الاسم والرقم الامتحاني ورقم الهاتف</p>
              <button class="btn primary mt-12" @click="pickFile"><ic name="upload"/> اختيار ملف</button>
              <input type="file" ref="file" accept=".xlsx,.xlsm,.csv,.txt,.xls,text/csv,text/plain" hidden @change="fileChosen">
              <p class="small mt-12" v-if="file">الملف: <b>{{ file }}</b></p>
            </div>
            <button class="btn ghost sm mt-12" @click="template"><ic name="download"/> تنزيل نموذج Excel جاهز</button>
          </template>
        </div>
        <div>
          <div class="row between" style="margin-bottom:8px"><b>المعاينة</b><span class="badge b-present num">{{ items.length }} طالب</span></div>
          <div class="preview-list" v-if="items.length" style="max-height:300px">
            <div v-for="(it, i) in items" :key="i">
              <span class="n num">{{ i + 1 }}</span>
              <span class="grow">{{ it.name }}</span>
              <span v-if="!it.studentNo" class="badge b-absent">بلا رقم امتحاني</span>
              <span v-else class="ltr num" :style="isDupe(it) ? 'color:var(--bad);font-weight:800' : ''" :title="isDupe(it) ? 'رقم مكرر' : 'الرقم الامتحاني'">{{ it.studentNo }}</span>
              <span v-if="it.phone" class="muted ltr num" title="رقم الهاتف">{{ it.phone }}</span>
              <span v-if="it.code" class="badge b-ok" title="الرمز الشخصي من القائمة"><ic name="key"/> رمزه من القائمة</span>
            </div>
          </div>
          <div class="empty small" v-else style="border:1px solid var(--border);border-radius:12px">ستظهر القائمة هنا</div>
          <p class="small mt-8" v-if="noExam" style="color:var(--bad)"><b class="num">{{ noExam }}</b> بلا رقم امتحاني: لن يستطيعوا تسجيل حضورهم حتى تضيف أرقامهم.</p>
          <p class="small mt-8 muted" v-if="withCode"><b class="num">{{ withCode }}</b> طالب رمزه الشخصي موجود في القائمة، والباقون يُنشئ النظام رموزهم.</p>
          <p class="small mt-8" v-if="dupes.size" style="color:var(--bad)"><b class="num">{{ dupes.size }}</b> رقم امتحاني مكرر في القائمة (بالأحمر). تأكد منها قبل الإضافة.</p>
        </div>
      </div>
      <template #foot>
        <button class="btn primary" :disabled="!items.length || busy" @click="save"><ic name="plus"/> إضافة {{ items.length || '' }} طالب</button>
        <button class="btn" @click="$emit('close')">إلغاء</button>
      </template>
    </modal>`,
  };

  // ---------------------------------------------------------------- student edit modal
  const StudentModal = {
    components: { Modal },
    props: { student: Object },
    emits: ['close', 'done'],
    data() {
      const st = this.student;
      return { f: { name: st.name, studentNo: st.studentNo || '', phone: st.phone || '', notes: st.notes || '', sectionId: st.sectionId }, busy: false };
    },
    computed: { sections() { return S.sections; } },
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
        if (!(await ask({ title: 'حذف الطالب', message: `سيتم حذف ${this.student.name} وكل سجلات حضوره. لا يمكن التراجع.`, okText: 'حذف', danger: true }))) return;
        await call('students:delete', { ids: [this.student.id] });
        toast('تم حذف الطالب', 'ok');
        this.$emit('done');
      },
    },
    template: `
    <modal title="بيانات الطالب" icon="user" @close="$emit('close')">
      <div class="col" style="gap:14px">
        <div class="field"><label>الاسم</label><input class="input" v-model="f.name"></div>
        <div class="grid-2">
          <div class="field"><label>الرقم الامتحاني</label><input class="input ltr" v-model="f.studentNo" inputmode="numeric" placeholder="مطلوب لتسجيل الحضور"></div>
          <div class="field"><label>رقم الهاتف</label><input class="input ltr" v-model="f.phone" type="tel" inputmode="tel" placeholder="اختياري"></div>
        </div>
        <p class="muted small" style="margin:-6px 0 0">يدخل الطالب صفحة الطالب بالرقم الامتحاني والرمز الشخصي. تجد رمزه في أيقونة المفتاح بجانب اسمه.</p>
        <div class="grid-2">
          <div class="field"><label>الشعبة</label>
            <select class="input select" v-model="f.sectionId">
              <option v-for="s in sections" :key="s.id" :value="s.id">{{ s.label }}</option>
            </select>
          </div>
          <div class="field"><label>ملاحظات</label><input class="input" v-model="f.notes"></div>
        </div>
      </div>
      <template #foot>
        <button class="btn primary" :disabled="busy" @click="save">حفظ</button>
        <button class="btn" @click="$emit('close')">إلغاء</button>
        <span class="grow"></span>
        <button class="btn danger-ghost" @click="remove"><ic name="trash"/> حذف الطالب</button>
      </template>
    </modal>`,
  };

  // ---------------------------------------------------------------- student history modal
  const HistoryModal = {
    components: { Modal },
    props: { studentId: String },
    emits: ['close'],
    data() { return { d: null }; },
    async mounted() { this.d = await call('student:history', { id: this.studentId }); },
    template: `
    <modal :title="d ? d.student.name : 'سجل الطالب'" icon="history" @close="$emit('close')">
      <div v-if="!d" class="center"><div class="loader" style="margin:auto"></div></div>
      <template v-else>
        <div class="grid-3" style="margin-bottom:14px">
          <div class="card card-pad center"><b class="num" style="font-size:24px;color:var(--ok)">{{ d.student.stats.present + d.student.stats.late }}</b><div class="muted small">حضور</div></div>
          <div class="card card-pad center"><b class="num" style="font-size:24px;color:var(--bad)">{{ d.student.stats.absent + d.student.stats.pending }}</b><div class="muted small">غياب</div></div>
          <div class="card card-pad center"><b class="num" style="font-size:24px">{{ F.pct(d.student.stats.attendancePct) }}</b><div class="muted small">نسبة الحضور</div></div>
        </div>
        <div v-if="!d.items.length" class="empty small">لا توجد محاضرات مسجّلة بعد</div>
        <div class="preview-list" style="max-height:340px" v-else>
          <div v-for="it in d.items" :key="it.sessionId" style="align-items:center">
            <span class="grow">{{ F.dateMid(it.startedAt) }} <span class="muted small">{{ F.time(it.startedAt) }}</span></span>
            <span v-if="!it.counted" class="badge b-grey">قبل إضافته</span>
            <template v-else>
              <span class="muted small" v-if="it.record && it.record.method">{{ METHOD[it.record.method] }}</span>
              <span class="badge" :class="'b-' + (it.record ? it.record.status : 'absent')">{{ STATUS[it.record ? it.record.status : 'absent'].label }}</span>
            </template>
          </div>
        </div>
      </template>
    </modal>`,
  };

  // ---------------------------------------------------------------- report matrix
  const Matrix = {
    props: { sectionId: String },
    data() { return { d: null, busy: false }; },
    created() { this.reload = debounce(this.load, 700); },
    mounted() { this.load(); },
    watch: { 'S.recordTick'() { this.reload(); } },
    methods: {
      async load() { this.d = await call('report:section', { sectionId: this.sectionId }, { silent: true }); },
      async cycle(st, ses) {
        const cur = st.marks[ses.id];
        if (cur == null) return;
        const order = ['present', 'late', 'excused', 'absent'];
        const next = cur === 'pending' ? 'present' : order[(order.indexOf(cur) + 1) % order.length];
        await call('session:mark', { sessionId: ses.id, studentId: st.id, status: next });
        st.marks[ses.id] = next;
      },
      async exportX() {
        const f = await call('export:section', { sectionId: this.sectionId });
        if (f) toast('تم تنزيل ملف Excel', 'ok');
      },
    },
    template: `
    <div>
      <div class="toolbar">
        <span class="muted small grow">اضغط على أي خانة لتغيير الحالة (حاضر ← متأخر ← مجاز ← غائب)</span>
        <button class="btn sm" @click="exportX"><ic name="sheet"/> تصدير Excel</button>
      </div>
      <div v-if="!d" class="empty"><div class="loader" style="margin:auto"></div></div>
      <div v-else-if="!d.sessions.length" class="empty"><ic name="grid"/><h4>لا توجد محاضرات منتهية بعد</h4>بعد أخذ الحضور سيظهر الجدول هنا</div>
      <div v-else class="table-wrap" style="max-height:calc(100vh - 420px)">
        <table class="matrix">
          <thead><tr>
            <th class="stick">الطالب</th>
            <th v-for="ses in d.sessions" :key="ses.id" :title="F.date(ses.startedAt)">{{ F.dateShort(ses.startedAt) }}<br>{{ F.time(ses.startedAt) }}</th>
            <th>الحضور</th><th>الغياب</th><th>الحالة</th>
          </tr></thead>
          <tbody>
            <tr v-for="st in d.students" :key="st.id">
              <td class="stick">{{ st.name }}</td>
              <td v-for="ses in d.sessions" :key="ses.id">
                <button v-if="st.marks[ses.id] == null" class="mcell na" title="أضيف بعد هذه المحاضرة">—</button>
                <button v-else class="mcell" :class="st.marks[ses.id]" @click="cycle(st, ses)" :title="STATUS[st.marks[ses.id]].label">{{ STATUS[st.marks[ses.id]].short }}</button>
              </td>
              <td class="num" style="padding:0 10px">{{ F.pct(st.stats.attendancePct) }}</td>
              <td class="num" style="padding:0 10px">{{ st.stats.absent + st.stats.pending }}</td>
              <td style="padding:0 10px"><span class="badge" :class="LEVEL[st.stats.level].cls">{{ LEVEL[st.stats.level].label }}</span></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="legend">
        <span><i style="background:var(--ok-bg)"></i> ✓ حاضر</span>
        <span><i style="background:var(--warn-bg)"></i> ت متأخر</span>
        <span><i style="background:var(--excused-bg)"></i> م مجاز</span>
        <span><i style="background:#fff5f5;border:1px solid #fecaca"></i> ✗ غائب</span>
        <span><i style="background:var(--pending-bg)"></i> ؟ بانتظار موافقتك</span>
      </div>
    </div>`,
  };

  // ---------------------------------------------------------------- section view
  const SectionView = {
    components: { AddStudentsModal, StudentModal, HistoryModal, CodeModal, CodesModal, Matrix },
    props: { id: String, tab: String },
    data() { return { d: null, t: this.tab || 'students', q: '', modal: null, editing: null, historyId: null, coding: null, showCodes: false }; },
    computed: {
      students() {
        if (!this.d) return [];
        const q = this.q.trim();
        return q ? this.d.students.filter((s) => s.name.includes(q) || (s.studentNo || '').includes(q) || (s.phone || '').includes(q)) : this.d.students;
      },
      noExam() { return this.d ? this.d.students.filter((s) => !examKey(s.studentNo)).length : 0; },
      live() { return S.live && S.live.section.id === this.id; },
    },
    created() { this.reload = debounce(this.load, 700); },
    mounted() { this.load(); },
    watch: {
      id() { this.d = null; this.load(); },
      'S.recordTick'() { this.reload(); },
    },
    methods: {
      async load() {
        try { this.d = await call('section:get', { id: this.id }); } catch (e) { go('home'); }
      },
      take() { startLive(this.id); },
      async exportX() {
        const f = await call('export:section', { sectionId: this.id });
        if (f) toast('تم تنزيل ملف Excel', 'ok');
      },
      after() { this.modal = null; this.editing = null; this.load(); refreshSections(); },
      async removeStudent(st) {
        if (!(await ask({ title: 'حذف الطالب', message: `سيتم حذف ${st.name} وكل سجلات حضوره.`, okText: 'حذف', danger: true }))) return;
        await call('students:delete', { ids: [st.id] });
        this.after();
      },
      pctCls(c) { return !c || c.level === 'none' ? '' : c.level; },
    },
    template: `
    <div v-if="d">
      <div class="card sec-hero" :class="d.section.shift">
        <div class="sec-letter">{{ d.section.name }}</div>
        <div>
          <div class="row"><h2>شعبة {{ d.section.name }}</h2><span class="badge" :class="'b-' + d.section.shift"><ic :name="d.section.shift === 'morning' ? 'sun' : 'moon'"/> {{ SHIFT[d.section.shift] }}</span></div>
          <div class="mini-stats">
            <span><b class="num">{{ d.students.length }}</b> طالب</span>
            <span><b class="num">{{ d.section.summary.sessions }}</b> محاضرة</span>
            <span>نسبة الحضور <b class="num">{{ F.pct(d.section.summary.avgAttendance) }}</b></span>
            <span v-if="d.section.summary.fail" style="color:var(--bad)"><b class="num" style="color:var(--bad)">{{ d.section.summary.fail }}</b> تجاوزوا الغياب</span>
          </div>
        </div>
        <div class="actions">
          <button class="btn" @click="modal = 'add'"><ic name="plus"/> إضافة طلاب</button>
          <button class="btn" @click="exportX"><ic name="sheet"/> تصدير</button>
          <button class="btn primary xl" @click="take"><ic name="qr"/> {{ live ? 'العودة لأخذ الحضور' : 'أخذ الحضور' }}</button>
        </div>
      </div>

      <div class="card">
        <div class="tabs">
          <button class="tab" :class="{ active: t === 'students' }" @click="t = 'students'"><ic name="users"/> الطلاب <span class="count num">{{ d.students.length }}</span></button>
          <button class="tab" :class="{ active: t === 'sessions' }" @click="t = 'sessions'"><ic name="calendar"/> المحاضرات <span class="count num">{{ d.sessions.length }}</span></button>
          <button class="tab" :class="{ active: t === 'matrix' }" @click="t = 'matrix'"><ic name="grid"/> جدول الحضور</button>
        </div>

        <template v-if="t === 'students'">
          <div class="toolbar">
            <input class="input search" style="max-width:340px;height:40px" v-model="q" placeholder="بحث بالاسم أو الرقم الامتحاني أو الهاتف">
            <span class="grow"></span>
            <template v-if="d.students.length">
              <button class="btn sm" @click="showCodes = !showCodes"><ic :name="showCodes ? 'eyeOff' : 'eye'"/> {{ showCodes ? 'إخفاء الرموز' : 'إظهار الرموز' }}</button>
              <button class="btn sm" @click="modal = 'codes'"><ic name="printer"/> طباعة الرموز الشخصية</button>
            </template>
          </div>
          <div v-if="!d.students.length" class="empty">
            <ic name="users"/><h4>لا يوجد طلاب في هذه الشعبة</h4>
            <p>أضف قائمة العمادة (الاسم والرقم الامتحاني) باللصق أو من ملف Excel</p>
            <button class="btn primary mt-12" @click="modal = 'add'"><ic name="plus"/> إضافة طلاب</button>
          </div>
          <div class="banner" v-if="d.students.length && noExam" style="margin:0 0 12px">
            <ic name="alert"/><span class="grow"><b class="num">{{ noExam }}</b> طالب بلا رقم امتحاني لن يستطيعوا تسجيل حضورهم. أضف أرقامهم من زر التعديل، أو الصق قائمة العمادة من «إضافة طلاب» فتُكمَّل الأرقام الناقصة.</span>
          </div>
          <div class="banner info" v-if="d.section.codesDue" style="margin:0 0 12px">
            <ic name="key"/>
            <span class="grow" v-if="d.section.codesAt"><b class="num">{{ d.section.codesDue }}</b> طالب أُضيفوا بعد تسليم الرموز. سلّمهم رموزهم الشخصية ليستطيعوا الدخول.</span>
            <span class="grow" v-else>سلّم الطلاب رموزهم الشخصية قبل المحاضرة القادمة: يدخل كل طالب من هاتفه برقمه الامتحاني ورمزه الشخصي.</span>
            <button class="btn sm primary" @click="modal = 'codes'">تسليم الرموز</button>
          </div>
          <div class="table-wrap" v-if="d.students.length" style="max-height:calc(100vh - 430px)">
            <table class="table">
              <thead><tr><th style="width:44px">ت</th><th>الاسم</th><th>الرقم الامتحاني</th><th>الرمز الشخصي</th><th>رقم الهاتف</th><th>حضور</th><th>غياب</th><th>نسبة الحضور</th><th>الحالة</th><th></th></tr></thead>
              <tbody>
                <tr v-for="(st, i) in students" :key="st.id" class="clickable" @click="historyId = st.id">
                  <td class="muted num">{{ i + 1 }}</td>
                  <td class="name-cell">{{ st.name }}</td>
                  <td class="ltr num"><span v-if="st.studentNo">{{ st.studentNo }}</span><span v-else class="badge b-absent">لا يوجد</span></td>
                  <td class="ltr num"><b v-if="showCodes" class="code">{{ st.code }}</b><span v-else class="muted" title="اضغط «إظهار الرموز» أو أيقونة المفتاح">••••••</span></td>
                  <td class="muted ltr num">{{ st.phone || '—' }}</td>
                  <td class="num">{{ st.stats.present + st.stats.late }}</td>
                  <td class="num">{{ st.stats.absent + st.stats.pending }}<span class="muted small" v-if="st.stats.excused"> (+{{ st.stats.excused }} مجاز)</span></td>
                  <td><span class="pct num" :class="pctCls(st.stats)">{{ F.pct(st.stats.attendancePct) }}</span></td>
                  <td><span class="badge" :class="LEVEL[st.stats.level].cls">{{ LEVEL[st.stats.level].label }}</span></td>
                  <td @click.stop>
                    <div class="actions">
                      <button class="btn ghost sm icon" title="الرمز الشخصي" @click="coding = st"><ic name="key"/></button>
                      <button class="btn ghost sm icon" title="تعديل" @click="editing = st"><ic name="pencil"/></button>
                      <button class="btn ghost sm icon" title="حذف" @click="removeStudent(st)"><ic name="trash"/></button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>

        <template v-else-if="t === 'sessions'">
          <div v-if="!d.sessions.length" class="empty"><ic name="calendar"/><h4>لا توجد محاضرات بعد</h4><button class="btn primary mt-12" @click="take"><ic name="qr"/> أخذ الحضور الآن</button></div>
          <div class="ses-list" v-else>
            <div class="ses-item" v-for="s in d.sessions" :key="s.id" @click="go('session', { id: s.id })">
              <div class="ses-date"><b class="num">{{ F.day(s.startedAt) }}</b><small>{{ F.month(s.startedAt) }}</small></div>
              <div class="grow">
                <b>{{ F.dateMid(s.startedAt) }}</b>
                <div class="muted small">{{ F.time(s.startedAt) }}<template v-if="s.endedAt"> · {{ F.duration(s.endedAt - s.startedAt) }}</template><template v-if="s.note"> · {{ s.note }}</template></div>
              </div>
              <span v-if="s.status === 'open'" class="badge b-live"><span class="live-dot"></span> جارٍ الآن</span>
              <span v-if="s.counts.pending" class="badge b-pending">{{ s.counts.pending }} بانتظار موافقتك</span>
              <div class="ratio">
                <div class="row between small" style="margin-bottom:4px"><span class="muted">الحضور</span><b class="num">{{ s.counts.present + s.counts.late }} / {{ s.counts.total }}</b></div>
                <div class="bar"><i :style="{ width: (s.counts.total ? (s.counts.present + s.counts.late) / s.counts.total * 100 : 0) + '%' }"></i></div>
              </div>
              <ic name="chevronLeft" style="color:var(--muted-2)"/>
            </div>
          </div>
        </template>

        <matrix v-else :section-id="id"/>
      </div>

      <add-students-modal v-if="modal === 'add'" :section="d.section" @close="modal = null" @done="after"/>
      <codes-modal v-if="modal === 'codes'" :sections="[d.section]" @done="after"/>
      <code-modal v-if="coding" :student="coding" @close="coding = null" @changed="load"/>
      <student-modal v-if="editing" :student="editing" @close="editing = null" @done="after"/>
      <history-modal v-if="historyId" :student-id="historyId" @close="historyId = null"/>
    </div>
    <div v-else class="empty"><div class="loader" style="margin:auto"></div></div>`,
  };

  // ---------------------------------------------------------------- session detail view
  const SessionView = {
    props: { id: String },
    data() { return { d: null, filter: 'all', q: '', note: '' }; },
    computed: {
      list() {
        if (!this.d) return [];
        const q = this.q.trim();
        return this.d.students.filter((s) => {
          const st = s.record ? s.record.status : 'absent';
          if (this.filter === 'present' && st !== 'present' && st !== 'late') return false;
          if (this.filter === 'absent' && st !== 'absent') return false;
          if (this.filter === 'other' && st !== 'excused' && st !== 'pending') return false;
          return !q || s.name.includes(q);
        });
      },
      pending() { return this.d ? this.d.students.filter((s) => s.record && s.record.status === 'pending') : []; },
      isLive() { return this.d && this.d.session.status === 'open'; },
    },
    created() { this.reload = debounce(this.load, 500); },
    mounted() { this.load(); },
    watch: { 'S.recordTick'() { this.reload(); }, id() { this.load(); } },
    methods: {
      async load() {
        try {
          this.d = await call('session:get', { id: this.id });
          this.note = this.d.session.note || '';
        } catch (e) { go('home'); }
      },
      statusOf(s) { return s.record ? s.record.status : 'absent'; },
      async mark(s, status) {
        if (this.statusOf(s) === status) return;
        const r = await call('session:mark', { sessionId: this.id, studentId: s.id, status });
        s.record = r.record;
        this.d.counts = r.counts;
      },
      async markAll(status) {
        const label = STATUS[status].label;
        if (!(await ask({ title: 'تعديل جماعي', message: `تحديد كل الطلاب غير المسجّلين كـ«${label}»؟`, okText: 'تطبيق' }))) return;
        this.d = await call('session:markAll', { sessionId: this.id, status, onlyUnmarked: true });
      },
      async review(s, approve) {
        this.d = await call('session:review', { sessionId: this.id, studentId: s.id, approve });
        toast(approve ? 'تمت الموافقة' : 'تم الرفض', 'ok');
      },
      async saveNote() {
        await call('session:note', { id: this.id, note: this.note });
        toast('تم حفظ الملاحظة', 'ok');
      },
      async exportX() {
        const f = await call('export:session', { id: this.id });
        if (f) toast('تم تنزيل ملف Excel', 'ok');
      },
      async resume() {
        if (!(await ask({ title: 'إكمال أخذ الحضور', message: 'سيظهر رمز الحضور من جديد لهذه المحاضرة لتسجيل المتأخرين. الطلاب المسجّلون سابقاً يبقون حاضرين.', okText: 'إكمال' }))) return;
        await resumeLive(this.id);
      },
      async remove() {
        if (!(await ask({ title: 'حذف المحاضرة', message: 'سيتم حذف هذه المحاضرة وكل سجلات حضورها نهائياً.', okText: 'حذف', danger: true }))) return;
        const sectionId = this.d.section.id;
        await call('session:delete', { id: this.id });
        toast('تم حذف المحاضرة', 'ok');
        refreshSections();
        go('section', { id: sectionId, tab: 'sessions' });
      },
    },
    template: `
    <div v-if="d">
      <div class="card sec-hero" :class="d.section.shift">
        <div class="ses-date" style="width:72px;padding:8px 0"><b class="num" style="font-size:28px">{{ F.day(d.session.startedAt) }}</b><small>{{ F.month(d.session.startedAt) }}</small></div>
        <div>
          <div class="row"><h2>{{ F.dateMid(d.session.startedAt) }}</h2><span class="badge" :class="'b-' + d.section.shift">{{ d.section.label }}</span><span v-if="isLive" class="badge b-live"><span class="live-dot"></span> جارٍ الآن</span></div>
          <div class="mini-stats">
            <span>الساعة <b class="num">{{ F.time(d.session.startedAt) }}</b></span>
            <span v-if="d.session.endedAt">المدة <b>{{ F.duration(d.session.endedAt - d.session.startedAt) }}</b></span>
            <span style="color:var(--ok)">حاضر <b class="num" style="color:var(--ok)">{{ d.counts.present + d.counts.late }}</b></span>
            <span style="color:var(--bad)">غائب <b class="num" style="color:var(--bad)">{{ d.counts.absent }}</b></span>
            <span v-if="d.counts.excused">مجاز <b class="num">{{ d.counts.excused }}</b></span>
            <span v-if="d.counts.late">منهم متأخر <b class="num">{{ d.counts.late }}</b></span>
          </div>
        </div>
        <div class="actions">
          <button class="btn" @click="exportX"><ic name="sheet"/> تصدير</button>
          <button class="btn" v-if="!isLive" @click="resume"><ic name="qr"/> إكمال أخذ الحضور</button>
          <button class="btn primary" v-else @click="S.liveOpen = true"><ic name="qr"/> شاشة أخذ الحضور</button>
          <button class="btn danger-ghost icon" title="حذف المحاضرة" @click="remove"><ic name="trash"/></button>
        </div>
      </div>

      <div class="pending-box" v-if="pending.length" style="margin-bottom:16px">
        <h4><ic name="hourglass"/> تسجيلات تحتاج موافقتك ({{ pending.length }})</h4>
        <div class="pending-row" v-for="s in pending" :key="s.id">
          <b class="grow">{{ s.name }}</b>
          <span class="muted small">{{ s.record.reason }} · {{ F.timeSec(s.record.at) }}</span>
          <button class="btn ok sm" @click="review(s, true)"><ic name="check"/> قبول</button>
          <button class="btn sm danger-ghost" @click="review(s, false)"><ic name="x"/> رفض</button>
        </div>
      </div>

      <div class="card">
        <div class="toolbar">
          <div class="filter-pills">
            <button :class="{ on: filter === 'all' }" @click="filter = 'all'">الكل ({{ d.counts.total }})</button>
            <button :class="{ on: filter === 'present' }" @click="filter = 'present'">الحاضرون ({{ d.counts.present + d.counts.late }})</button>
            <button :class="{ on: filter === 'absent' }" @click="filter = 'absent'">الغائبون ({{ d.counts.absent }})</button>
            <button :class="{ on: filter === 'other' }" @click="filter = 'other'">مجاز/معلّق ({{ d.counts.excused + d.counts.pending }})</button>
          </div>
          <input class="input search" style="max-width:260px;height:36px" v-model="q" placeholder="بحث">
          <span class="grow"></span>
          <button class="btn sm" @click="markAll('present')" title="تحديد كل من لم يسجّل كحاضر"><ic name="checkCircle"/> تحضير الباقين</button>
          <button class="btn sm" @click="markAll('excused')" title="تحديد كل من لم يسجّل كمجاز"><ic name="calendar"/> إجازة للباقين</button>
        </div>
        <div class="table-wrap" style="max-height:calc(100vh - 470px)">
          <table class="table">
            <thead><tr><th style="width:44px">ت</th><th>الاسم</th><th>الحالة</th><th>وقت التسجيل</th><th>الطريقة</th></tr></thead>
            <tbody>
              <tr v-for="(s, i) in list" :key="s.id">
                <td class="muted num">{{ i + 1 }}</td>
                <td class="name-cell">{{ s.name }}</td>
                <td>
                  <div class="seg">
                    <button v-for="k in ['present', 'late', 'excused', 'absent']" :key="k" :class="[k, { on: statusOf(s) === k }]" @click="mark(s, k)">{{ STATUS[k].label }}</button>
                  </div>
                  <span v-if="statusOf(s) === 'pending'" class="badge b-pending" style="margin-right:8px">بانتظار موافقتك</span>
                </td>
                <td class="num muted">{{ s.record && s.record.at ? F.timeSec(s.record.at) : '' }}</td>
                <td class="muted small">{{ s.record ? METHOD[s.record.method] || '' : '' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="toolbar" style="border-top:1px solid var(--border)">
          <ic name="pencil" style="color:var(--muted)"/>
          <input class="input" style="max-width:520px;height:38px" v-model="note" placeholder="ملاحظة على المحاضرة (اختياري)، مثال: الفصل الثالث">
          <button class="btn sm" @click="saveNote">حفظ الملاحظة</button>
        </div>
      </div>
    </div>
    <div v-else class="empty"><div class="loader" style="margin:auto"></div></div>`,
  };

  // ---------------------------------------------------------------- reports
  const ReportsView = {
    computed: { list() { return S.sections; } },
    mounted() { refreshSections(); },
    methods: {
      async exportAll() {
        const f = await call('export:all');
        if (f) toast('تم تنزيل ملف Excel لكل الشعب', 'ok');
      },
      async exportOne(sec) {
        const f = await call('export:section', { sectionId: sec.id });
        if (f) toast('تم تنزيل ملف Excel', 'ok');
      },
    },
    template: `
    <div>
      <div class="card card-pad row" style="margin-bottom:18px;gap:16px">
        <div class="ic-box tint-teal" style="width:54px;height:54px;border-radius:16px;display:grid;place-items:center"><ic name="sheet" style="width:28px;height:28px"/></div>
        <div class="grow"><h3 style="font-size:18px">تصدير سجل الحضور إلى Excel</h3><p class="muted">ملف واحد يحتوي ورقة لكل شعبة: الطلاب والمحاضرات وعلامات الحضور ونسب الغياب والإنذارات، جاهز للطباعة.</p></div>
        <button class="btn primary lg" @click="exportAll"><ic name="download"/> تصدير كل الشعب</button>
      </div>
      <div class="card">
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>الشعبة</th><th>الطلاب</th><th>المحاضرات</th><th>متوسط الحضور</th><th>إنذار</th><th>تجاوز</th><th>آخر محاضرة</th><th></th></tr></thead>
            <tbody>
              <tr v-for="s in list" :key="s.id" class="clickable" @click="go('section', { id: s.id, tab: 'matrix' })">
                <td class="name-cell"><span class="badge" :class="'b-' + s.shift" style="margin-left:8px">{{ SHIFT[s.shift] }}</span>شعبة {{ s.name }}</td>
                <td class="num">{{ s.summary.students }}</td>
                <td class="num">{{ s.summary.sessions }}</td>
                <td class="num"><b>{{ F.pct(s.summary.avgAttendance) }}</b></td>
                <td><span class="badge b-warn num" v-if="s.summary.warn">{{ s.summary.warn }}</span></td>
                <td><span class="badge b-fail num" v-if="s.summary.fail">{{ s.summary.fail }}</span></td>
                <td class="muted">{{ F.rel(s.summary.lastSessionAt) }}</td>
                <td @click.stop><button class="btn sm" @click="exportOne(s)"><ic name="sheet"/> تصدير</button></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <p class="muted small mt-12">نسب الإنذار والتجاوز تُحسب حسب الإعدادات: إنذار عند {{ S.settings.warnPercent }}% غياب، وتجاوز عند {{ S.settings.failPercent }}%.</p>
    </div>`,
  };

  // ---------------------------------------------------------------- settings
  const SettingsView = {
    components: { Modal },
    props: { tab: String },
    data() {
      return {
        t: this.tab || 'attendance',
        profile: { displayName: S.account.displayName, subject: S.account.subject },
        pw: { old: '', n1: '', n2: '' },
        counts: { morning: 0, evening: 0 },
        set: { ...S.settings },
        cloudPw: '',
        linking: false,
        syncing: false,
        restore: null,
        newKey: null,
        secret: '',
        secretFor: null,
        renaming: {},
      };
    },
    computed: {
      sections() { return S.sections; },
      syncRows() {
        const sv = S.server;
        if (!sv || !sv.sync) return [];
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
        const changed = Object.keys(this.set).some((k) => this.set[k] !== S.settings[k]);
        if (!changed) return;
        S.settings = await call('settings:update', { patch: this.set });
        toast('تم حفظ الإعدادات', 'ok', 1800);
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
          S.account = null;
          S.live = null;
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
      async renameSection(sec) {
        const name = (this.renaming[sec.id] || '').trim();
        if (!name || name === sec.name) { delete this.renaming[sec.id]; return; }
        await call('sections:rename', { id: sec.id, name });
        delete this.renaming[sec.id];
        refreshSections();
      },
      async deleteSection(sec) {
        const msg = sec.summary.students || sec.summary.sessions
          ? `تحتوي هذه الشعبة على ${sec.summary.students} طالب و${sec.summary.sessions} محاضرة، وسيتم حذفها كلها نهائياً.`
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
          S.server = await call('account:linkCloud', { password: this.cloudPw });
          this.cloudPw = '';
          toast('تم ربط حسابك بالموقع، وستُرسل بياناتك كلما توفر الإنترنت', 'ok', 5000);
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
    },
    template: `
    <div>
      <div class="card" style="margin-bottom:18px">
        <div class="tabs">
          <button class="tab" :class="{ active: t === 'attendance' }" @click="t = 'attendance'"><ic name="qr"/> قواعد الحضور</button>
          <button class="tab" :class="{ active: t === 'sections' }" @click="t = 'sections'"><ic name="grid"/> الشعب</button>
          <button class="tab" :class="{ active: t === 'account' }" @click="t = 'account'"><ic name="user"/> الحساب</button>
          <button class="tab" :class="{ active: t === 'network' }" @click="t = 'network'"><ic name="refresh"/> الاتصال والمزامنة</button>
          <button class="tab" :class="{ active: t === 'data' }" @click="t = 'data'"><ic name="database"/> البيانات والنسخ الاحتياطي</button>
        </div>
      </div>

      <div v-if="t === 'attendance'" class="grid-2" style="align-items:start">
        <div class="card">
          <div class="card-head"><ic name="refresh"/><h3>رمز QR والتوقيت</h3></div>
          <div class="card-body col" style="gap:16px">
            <div class="field"><label>تغيير الرمز كل</label>
              <select class="input select" v-model.number="set.rotateSeconds">
                <option :value="2">ثانيتين (موصى به)</option><option :value="3">3 ثوانٍ</option><option :value="5">5 ثوانٍ</option><option :value="10">10 ثوانٍ</option>
              </select>
              <span class="hint">يطبّق على أخذ الحضور القادم. كلما قلّت المدة صعُب إرسال صورة الرمز لطالب غائب.</span>
            </div>
            <div class="field"><label>مهلة قبول الرمز بعد ظهوره (ثانية)</label>
              <input class="input" type="number" min="2" max="60" v-model.number="set.graceSeconds">
              <span class="hint">الوقت المسموح بين ظهور الرمز ووصول مسح الطالب. القيمة الافتراضية 8 ثوانٍ تكفي للمسح العادي وتمنع الصور المرسلة.</span>
            </div>
            <div class="field"><label>اعتبار الطالب متأخراً بعد (دقيقة)</label>
              <input class="input" type="number" min="0" max="240" v-model.number="set.lateAfterMinutes">
              <span class="hint">0 = معطّل. مثال: 10 تعني أن من يسجّل بعد 10 دقائق من بدء أخذ الحضور يُسجّل «متأخر».</span>
            </div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><ic name="shield"/><h3>الحماية من التلاعب</h3></div>
          <div class="card-body">
            <div class="rule"><ic name="key"/><span><b>دخول الطالب برمزه الشخصي</b><small>يدخل كل طالب برقمه الامتحاني ورمزه الشخصي، ويعمل حسابه على هاتف واحد. إذا سجّل الخروج فلا يستطيع أحد الدخول من هاتفه، ولا يُفتح حسابه من أي هاتف آخر، لمدة 15 دقيقة. ولا يسجّل الهاتف الواحد طالبين في المحاضرة نفسها.</small></span></div>
            <toggle v-model="set.webIpCheck" title="طالب واحد لكل جهاز في شبكة القاعة" desc="عند استخدام الخادم المحلي: إذا سجّل طالبان من نفس الجهاز (نفس عنوان الشبكة) في المحاضرة نفسها يُعلَّق الثاني حتى توافق عليه أو ترفضه."/>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><ic name="wifiOff"/><h3>التسجيل بدون اتصال</h3></div>
          <div class="card-body col" style="gap:14px">
            <p class="muted small">إذا كان هاتف الطالب بدون إنترنت لحظة المسح، تحفظ صفحة الطالب التسجيل في الهاتف وترسله تلقائياً عند عودة الاتصال. ويتحقق النظام من أن الرمز حقيقي وأن وقت المسح يطابق وقت ظهور الرمز.</p>
            <div class="field"><label>عند وصول تسجيل غير متصل</label>
              <select class="input select" v-model="set.offlinePolicy">
                <option value="smart">قبوله إذا وصل أثناء المحاضرة، وإلا يُعرض عليّ (موصى به)</option>
                <option value="accept">قبوله تلقائياً دائماً إذا كان التوقيت سليماً</option>
                <option value="review">وضعه بانتظار موافقتي دائماً</option>
                <option value="reject">رفض التسجيل بدون اتصال</option>
              </select>
              <span class="hint">الطالب الموجود في القاعة يصل تسجيله عادةً قبل نهاية المحاضرة. أما التسجيل الذي يصل بعدها فقد يكون من صورة رمز أُرسلت لطالب غائب، لذلك يُعرض عليك للموافقة.</span>
            </div>
            <div class="grid-2">
              <div class="field"><label>يُقبل خلال (ساعة)</label><input class="input" type="number" min="1" max="720" v-model.number="set.offlineMaxHours"></div>
              <div class="field"><label>سماحية فرق التوقيت (ثانية)</label><input class="input" type="number" min="5" max="600" v-model.number="set.offlineToleranceSeconds"></div>
            </div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><ic name="alert"/><h3>نسب الغياب</h3></div>
          <div class="card-body col" style="gap:14px">
            <div class="grid-2">
              <div class="field"><label>إنذار عند غياب (%)</label><input class="input" type="number" min="1" max="100" v-model.number="set.warnPercent"></div>
              <div class="field"><label>تجاوز عند غياب (%)</label><input class="input" type="number" min="1" max="100" v-model.number="set.failPercent"></div>
            </div>
            <span class="hint muted small">تظهر الحالة بجانب كل طالب وفي ملفات Excel. الغياب بإجازة (مجاز) لا يُحسب ضمن نسبة الغياب.</span>
          </div>
        </div>
      </div>

      <div v-else-if="t === 'sections'" class="grid-2" style="align-items:start">
        <div class="card">
          <div class="card-head"><ic name="grid"/><h3>عدد الشعب</h3></div>
          <div class="card-body">
            <div class="shift-pick">
              <div class="shift-box morning"><div><ic name="sun"/> الشعب الصباحية</div><stepper v-model="counts.morning" :max="28"/></div>
              <div class="shift-box evening"><div><ic name="moon"/> الشعب المسائية</div><stepper v-model="counts.evening" :max="28"/></div>
            </div>
            <p class="muted small mt-12">عند الزيادة تُضاف شعب جديدة بالحرف التالي. عند الإنقاص تُحذف الشعب الأخيرة الفارغة فقط.</p>
            <button class="btn primary mt-12" @click="applyCounts">تطبيق</button>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><ic name="pencil"/><h3 class="grow">أسماء الشعب</h3>
            <button class="btn sm" @click="addSection('morning')"><ic name="plus"/> صباحية</button>
            <button class="btn sm" @click="addSection('evening')"><ic name="plus"/> مسائية</button>
          </div>
          <div class="table-wrap"><table class="table"><tbody>
            <tr v-for="s in sections" :key="s.id">
              <td style="width:90px"><span class="badge" :class="'b-' + s.shift">{{ SHIFT[s.shift] }}</span></td>
              <td>
                <input v-if="renaming[s.id] !== undefined" class="input" style="height:36px;max-width:160px" v-model="renaming[s.id]" @keyup.enter="renameSection(s)" @blur="renameSection(s)" autofocus>
                <b v-else>شعبة {{ s.name }}</b>
              </td>
              <td class="muted small">{{ s.summary.students }} طالب · {{ s.summary.sessions }} محاضرة</td>
              <td><div class="actions" style="opacity:1">
                <button class="btn ghost sm icon" title="إعادة تسمية" @click="renaming[s.id] = s.name"><ic name="pencil"/></button>
                <button class="btn ghost sm icon" title="حذف" @click="deleteSection(s)"><ic name="trash"/></button>
              </div></td>
            </tr>
          </tbody></table></div>
        </div>
      </div>

      <div v-else-if="t === 'account'" class="grid-2" style="align-items:start">
        <div class="card">
          <div class="card-head"><ic name="user"/><h3>بيانات الأستاذ</h3></div>
          <div class="card-body col" style="gap:14px">
            <div class="field"><label>اسم المستخدم</label><input class="input" :value="S.account.username" disabled></div>
            <div class="field"><label>اسم الأستاذ</label><input class="input" v-model="profile.displayName"></div>
            <div class="field"><label>المادة</label><input class="input" v-model="profile.subject"></div>
            <div><button class="btn primary" @click="saveProfile">حفظ</button></div>
          </div>
        </div>
        <div class="col" style="gap:18px">
          <div class="card">
            <div class="card-head"><ic name="lock"/><h3>تغيير كلمة المرور</h3></div>
            <div class="card-body col" style="gap:12px">
              <div class="field"><label>كلمة المرور الحالية</label><input class="input" type="password" v-model="pw.old"></div>
              <div class="grid-2">
                <div class="field"><label>الجديدة</label><input class="input" type="password" v-model="pw.n1"></div>
                <div class="field"><label>تأكيدها</label><input class="input" type="password" v-model="pw.n2"></div>
              </div>
              <div><button class="btn" @click="changePassword">تغيير كلمة المرور</button></div>
            </div>
          </div>
          <div class="card">
            <div class="card-head"><ic name="key"/><h3>مفتاح الاسترداد</h3></div>
            <div class="card-body">
              <p class="muted small">إذا فقدت مفتاح الاسترداد يمكنك إنشاء مفتاح جديد (يلغي القديم).</p>
              <div class="row mt-12"><button class="btn" @click="askSecret('key')"><ic name="key"/> إنشاء مفتاح جديد</button><span class="grow"></span><button class="btn danger-ghost" @click="askSecret('delete')"><ic name="trash"/> حذف الحساب</button></div>
            </div>
          </div>
        </div>
      </div>

      <div v-else-if="t === 'network'" class="grid-2" style="align-items:start">
        <div class="card">
          <div class="card-head"><ic name="refresh"/><h3>المزامنة</h3></div>
          <div class="card-body col" style="gap:14px" v-if="S.server">
            <div class="server-pill" :class="syncState.cls" style="cursor:default"><span class="led"></span><span class="grow">{{ syncState.text }}</span></div>
            <div v-for="r in syncRows" :key="r.id" class="row between" style="gap:12px">
              <div style="min-width:0"><b>{{ r.label }}</b><div class="muted small">{{ r.desc }}</div><div class="err small" v-if="r.error">{{ r.error }}</div></div>
              <span class="badge" :class="r.cls">{{ r.state }}</span>
            </div>
            <div><button class="btn" :disabled="syncing" @click="syncNow"><ic name="refresh"/> {{ syncing ? 'جارٍ المزامنة...' : 'مزامنة الآن' }}</button></div>
            <p class="muted small">كل تعديل يُحفظ أولاً على هذا الجهاز ثم يُرسل تلقائياً عند توفر الاتصال. يمكنك فتح حسابك من أكثر من جهاز (حاسوب، هاتف، لوحي) وستظهر البيانات نفسها.</p>
          </div>
        </div>
        <div class="card" v-if="S.server && S.server.mode === 'local'">
          <div class="card-head"><ic name="wifi"/><h3>الخادم المحلي (شبكة القاعة)</h3></div>
          <div class="card-body col" style="gap:14px">
            <div class="banner" :class="S.server.running && S.server.primary ? 'info' : ''" style="margin:0">
              <ic :name="S.server.running && S.server.primary ? 'checkCircle' : 'xCircle'"/>
              <span v-if="S.server.running && S.server.primary">يعمل — يصل إليه الطلاب على <b class="ltr">{{ S.server.primary }}:{{ S.server.port }}</b></span>
              <span v-else-if="S.server.running">يعمل، لكن الحاسوب غير متصل بأي شبكة</span>
              <span v-else>لا يستجيب. تأكد أن نافذة الخادم مفتوحة على الحاسوب.</span>
            </div>
            <div class="field" v-if="S.server.hosts.length > 1"><label>عنوان الشبكة المستخدم في الرمز</label>
              <select class="input select" :value="S.server.preferredHost || ''" @change="setHost">
                <option value="">تلقائي (موصى به)</option>
                <option v-for="h in S.server.hosts" :key="h.address" :value="h.address">{{ h.address }}</option>
              </select>
              <span class="hint">غيّره فقط إذا كان الحاسوب متصلاً بأكثر من شبكة ولم يتمكن الطلاب من الاتصال.</span>
            </div>
            <template v-if="S.server.cloudConfigured">
              <div class="sep"></div>
              <b>الربط بحسابك على الموقع</b>
              <p class="muted small" v-if="S.server.cloudLinked">حسابك مربوط بالموقع: كلما توفر الإنترنت على هذا الحاسوب تُرسل بياناتك إلى الموقع، وتصل إلى هنا تسجيلات الطلاب التي تمت عبر الموقع.</p>
              <p class="muted small" v-else>اربط حسابك بالموقع لتصل بياناتك إلى حسابك على الإنترنت (وتفتحها من أي جهاز) كلما توفر الإنترنت على هذا الحاسوب. يُنشأ الحساب على الموقع بنفس الاسم وكلمة المرور إن لم يكن موجوداً.</p>
              <div class="row" v-if="!S.server.cloudLinked"><input class="input" type="password" v-model="cloudPw" placeholder="كلمة مرور حسابك" style="max-width:220px" @keyup.enter="linkCloud"><button class="btn primary" :disabled="linking || !cloudPw" @click="linkCloud"><ic name="link"/> ربط</button></div>
              <div v-else><button class="btn danger-ghost sm" @click="unlinkCloud"><ic name="unlink"/> إلغاء الربط</button></div>
            </template>
          </div>
        </div>
        <div class="card card-pad" v-else>
          <h3 style="margin-bottom:8px">يعمل حتى عند انقطاع الإنترنت</h3>
          <p class="muted">إذا انقطع الإنترنت أثناء المحاضرة يستمر الرمز بالتغيّر كالمعتاد. يمسح الطلاب الرمز فتُحفظ تسجيلاتهم في هواتفهم وتُرسل تلقائياً عند عودة الاتصال، ثم تظهر هنا. وما تعدّله أنت يُحفظ على جهازك ويُرسل عند عودة الإنترنت.</p>
          <p class="muted mt-12">للقاعات التي لا يوجد فيها إنترنت إطلاقاً يمكنك تشغيل «الخادم المحلي» على حاسوبك (راجع صفحة المساعدة).</p>
        </div>
      </div>

      <div v-else-if="t === 'data'" class="grid-2" style="align-items:start">
        <div class="card">
          <div class="card-head"><ic name="database"/><h3>النسخ الاحتياطي</h3></div>
          <div class="card-body col" style="gap:12px">
            <p class="muted small">بياناتك محفوظة في حسابك وتتزامن تلقائياً بين أجهزتك. ومع ذلك يُنصح بتنزيل نسخة احتياطية بين حين وآخر والاحتفاظ بها على فلاش أو في بريدك.</p>
            <div class="row wrap">
              <button class="btn primary" @click="backup"><ic name="download"/> حفظ نسخة احتياطية</button>
              <button class="btn" @click="pickRestore"><ic name="upload"/> استعادة من نسخة</button>
              <input type="file" ref="restoreFile" accept=".hadir,.json,application/json" hidden @change="restoreChosen">
            </div>
          </div>
        </div>
        <div class="card card-pad">
          <h3 style="margin-bottom:8px">أين تُحفظ البيانات؟</h3>
          <p class="muted small">{{ S.server && S.server.mode === 'local' ? 'على هذا الحاسوب في مجلد الخادم المحلي (data)، مع نسخة في المتصفح.' : 'في حسابك على الموقع، مع نسخة كاملة في متصفح الجهاز حتى تعمل الصفحة بدون إنترنت. عند تسجيل الخروج تُمسح النسخة من المتصفح بعد إرسال كل التعديلات.' }}</p>
          <p class="muted small mt-12">الإصدار {{ S.version }}</p>
        </div>
      </div>

      <modal v-if="restore" title="استعادة نسخة احتياطية" icon="upload" @close="restore = null">
        <p>الملف: <b>{{ restore.file }}</b></p>
        <p v-if="restore.teacher">الأستاذ: {{ restore.teacher.displayName }} · {{ restore.teacher.subject }}</p>
        <p>تاريخ النسخة: {{ F.date(restore.exportedAt) }}</p>
        <p>{{ restore.sections }} شعبة · {{ restore.students }} طالب · {{ restore.sessions }} محاضرة</p>
        <div class="banner mt-12">ستحلّ هذه البيانات محل بيانات حسابك الحالية على كل أجهزتك (سيتم تنزيل نسخة من بياناتك الحالية أولاً).</div>
        <template #foot><button class="btn danger" @click="doRestore">استعادة</button><button class="btn" @click="restore = null">إلغاء</button></template>
      </modal>

      <modal v-if="secretFor" :title="secretFor === 'delete' ? 'حذف الحساب نهائياً' : 'مفتاح استرداد جديد'" icon="lock" @close="secretFor = null">
        <p v-if="secretFor === 'delete'" class="err" style="margin-bottom:12px">سيتم حذف الحساب وكل الشعب والطلاب والمحاضرات نهائياً. لا يمكن التراجع، لذا نزّل نسخة احتياطية أولاً إن أردت.</p>
        <div class="field"><label>أدخل كلمة المرور للتأكيد</label><input class="input" type="password" v-model="secret" @keyup.enter="confirmSecret" autofocus></div>
        <template #foot><button class="btn" :class="secretFor === 'delete' ? 'danger' : 'primary'" @click="confirmSecret">تأكيد</button><button class="btn" @click="secretFor = null">إلغاء</button></template>
      </modal>

      <modal v-if="newKey" title="مفتاح الاسترداد الجديد" icon="key" @close="newKey = null">
        <p class="muted" style="margin-bottom:12px">احتفظ به في مكان آمن. المفتاح القديم لم يعد صالحاً.</p>
        <div class="key-box">{{ newKey }}</div>
        <template #foot><button class="btn primary" @click="newKey = null">تم</button></template>
      </modal>
    </div>`,
  };

  // ---------------------------------------------------------------- help
  const HelpView = {
    data() { return { linkQr: null }; },
    computed: {
      local() { return !!(S.server && S.server.mode === 'local'); },
      sync() { return syncSummary(S.server); },
    },
    async mounted() {
      await refreshServer();
      const sv = S.server;
      if (sv && sv.studentUrl) this.linkQr = await call('qr:make', { text: sv.studentUrl }, { silent: true }).catch(() => null);
    },
    methods: {
      copy(text) { navigator.clipboard.writeText(text).then(() => toast('تم نسخ الرابط', 'ok', 1800)).catch(() => {}); },
    },
    template: `
    <div>
      <div class="steps-grid" style="margin-bottom:18px" v-if="!local">
        <div class="card step"><div class="n">1</div><b>افتح الموقع</b><p>سجّل الدخول من حاسوب القاعة أو أي جهاز، واعرض الصفحة على الشاشة أو البروجكتر. يمكنك فتح حسابك من أكثر من جهاز وستظهر البيانات نفسها.</p></div>
        <div class="card step"><div class="n">2</div><b>الرموز الشخصية</b><p>افتح الشعبة واطبع الرموز الشخصية ووزّعها. يفتح الطلاب صفحة الطالب (بمسح الرمز أدناه) ويضيفونها إلى الشاشة الرئيسية، فتعمل بعدها حتى بدون إنترنت.</p></div>
        <div class="card step"><div class="n">3</div><b>أخذ الحضور</b><p>اختر الشعبة واضغط «أخذ الحضور». يظهر رمز QR يتغير كل ثانيتين.</p></div>
        <div class="card step"><div class="n">4</div><b>المسح</b><p>يدخل الطالب صفحة الطالب مرة واحدة برقمه الامتحاني ورمزه الشخصي، ثم يمسح رمز الحضور في كل محاضرة. يبقى حسابه مفتوحاً على هاتفه حتى لو أغلق الموقع.</p></div>
      </div>
      <div class="steps-grid" style="margin-bottom:18px" v-else>
        <div class="card step"><div class="n">1</div><b>شغّل الخادم</b><p>شغّل ملف «Start-Hadir» على الحاسوب واترك نافذته مفتوحة طوال المحاضرة. هذه الصفحة تعمل من الحاسوب نفسه.</p></div>
        <div class="card step"><div class="n">2</div><b>شبكة واحدة</b><p>اربط الحاسوب وهواتف الطلاب بنفس الواي فاي، أو شغّل نقطة اتصال من هاتفك واربط بها الجميع. لا تحتاج رصيد إنترنت.</p></div>
        <div class="card step"><div class="n">3</div><b>أخذ الحضور</b><p>اختر الشعبة واضغط «أخذ الحضور»، واعرض الرمز على البروجكتر.</p></div>
        <div class="card step"><div class="n">4</div><b>المسح بالكاميرا</b><p>يمسح الطالب الرمز بكاميرا هاتفه فتفتح صفحة الطالب. في أول مرة يدخل برقمه الامتحاني ورمزه الشخصي الذي سلّمته له، ثم يبقى حسابه مفتوحاً على هاتفه.</p></div>
      </div>

      <div class="grid-2" style="align-items:start">
        <div class="card">
          <div class="card-head"><ic name="phone"/><h3>{{ local ? 'اختبار اتصال الهواتف' : 'رابط صفحة الطالب' }}</h3></div>
          <div class="card-body">
            <div v-if="S.server && S.server.studentUrl" class="row" style="align-items:flex-start;gap:18px">
              <div class="qr-mini" v-if="linkQr" v-html="linkQr"></div>
              <div class="grow" style="min-width:0">
                <p v-if="local">امسح هذا الرمز من هاتف متصل بنفس الشبكة، يجب أن تفتح صفحة الطالب. إذا لم تفتح راجع «الطلاب لا يستطيعون الاتصال» في الأسئلة أدناه.</p>
                <p v-else>اعرض هذا الرمز على الطلاب في أول محاضرة ليفتحوا صفحة الطالب ويضيفوها إلى الشاشة الرئيسية لهواتفهم.</p>
                <p class="ltr mt-8" style="font-weight:800;color:var(--primary);word-break:break-all">{{ S.server.studentUrl }}</p>
                <button class="btn sm mt-8" @click="copy(S.server.studentUrl)"><ic name="copy"/> نسخ الرابط</button>
                <p class="muted small mt-8" v-if="local && S.server.alts.length">عناوين بديلة: <span class="ltr">{{ S.server.alts.join('، ') }}</span></p>
              </div>
            </div>
            <div v-else class="banner" style="margin:0"><ic name="wifiOff"/>{{ local ? 'الحاسوب غير متصل بأي شبكة حالياً' : 'تعذّر تحديد رابط صفحة الطالب' }}</div>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><ic :name="local ? 'wifi' : 'cloud'"/><h3>حالة الاتصال الآن</h3></div>
          <div class="card-body col" style="gap:12px">
            <div class="server-pill" :class="sync.cls" style="cursor:default"><span class="led"></span><span class="grow">{{ sync.text }}</span></div>
            <p class="muted small" v-if="!local">إذا انقطع الإنترنت أثناء المحاضرة لا تغلق الصفحة: الرمز يستمر بالتغيّر، والطلاب يمسحونه فتُحفظ تسجيلاتهم في هواتفهم ثم تصل تلقائياً عند عودة الاتصال (حسب إعدادات «التسجيل بدون اتصال»).</p>
            <p class="muted small" v-else>الطلاب يصلون إلى الحاسوب عبر شبكة القاعة فقط، لذلك لا يمكن لطالب خارج القاعة التسجيل حتى لو وصلته صورة الرمز.</p>
          </div>
        </div>
      </div>

      <div class="card mt-24">
        <div class="card-head"><ic name="help"/><h3>أسئلة شائعة وحل المشاكل</h3></div>
        <div class="faq">
          <details open><summary>كيف يمنع النظام تصوير الرمز وإرساله لطالب غائب؟</summary>
            <p>الرمز يتغير كل ثانيتين ويحمل توقيعاً سرياً مرتبطاً بالوقت، ولا يُقبل إلا الرمز الحديث (خلال ثوانٍ من ظهوره). ولا يدخل أحد بحساب طالب بدون رمزه الشخصي، وكل هاتف يسجّل طالباً واحداً فقط في المحاضرة. عبر الإنترنت يبقى احتمال ضئيل أن يرسل طالب الرمز لزميل غائب في نفس اللحظة، لذلك أبقِ «مهلة قبول الرمز» قصيرة (8 ثوانٍ). أما مع الخادم المحلي فلا يستطيع التسجيل إلا من هو متصل بشبكة القاعة.</p></details>
          <details><summary>ماذا يحدث إذا انقطع الإنترنت أثناء المحاضرة؟</summary>
            <p>تستمر صفحة الأستاذ بعرض الرمز المتغير. صفحة الطالب تحفظ المسح في الهاتف وترسله تلقائياً عند عودة الإنترنت، ويتحقق النظام من أن وقت المسح يطابق وقت ظهور الرمز. التسجيلات التي تصل بعد انتهاء المحاضرة بمدة تُعرض عليك للموافقة (يمكن تغيير ذلك من الإعدادات ← قواعد الحضور).</p></details>
          <details><summary>قاعة لا يوجد فيها إنترنت إطلاقاً</summary>
            <p>شغّل «الخادم المحلي» على حاسوبك (مجلد hadir-local ← ملف Start-Hadir). يعمل بدون إنترنت عبر واي فاي القاعة أو نقطة اتصال، ويمكن ربطه بحسابك على الموقع لتُرسل بياناته كلما توفر الإنترنت.</p></details>
          <details><summary>الطلاب لا يستطيعون الاتصال بالخادم المحلي</summary>
            <p>1) تأكد أن الهاتف والحاسوب على نفس الشبكة. 2) عند أول تشغيل يسأل ويندوز عن السماح لـ Python بالشبكة: اختر «سماح» للشبكات الخاصة والعامة. إذا رفضتها سابقاً: لوحة التحكم ← جدار حماية Windows ← السماح لتطبيق ← فعّل Python للنوعين. 3) بعض شبكات الجامعات تمنع اتصال الأجهزة ببعضها، استخدم نقطة اتصال أو راوتر خاصاً بالقاعة. 4) إذا لم تفتح الصفحة اطلب من الطالب إيقاف بيانات الهاتف مؤقتاً.</p></details>
          <details><summary>عدد الطلاب كبير ونقطة الاتصال لا تقبل الجميع</summary>
            <p>نقطة الاتصال في ويندوز تقبل 8 أجهزة فقط، ونقطة اتصال الهاتف تقبل غالباً نحو 10 أجهزة. للشعب الكبيرة استخدم راوتر واي فاي عادياً (لا يحتاج اشتراك إنترنت) يتصل به الحاسوب والطلاب.</p></details>
          <details><summary>كيف أعطي كل طالب رمزه الشخصي؟</summary>
            <p>يُنشئ النظام الرموز تلقائياً عند إضافة القائمة. افتح الشعبة واضغط «طباعة الرموز الشخصية»: اطبع قصاصات تقصّها وتوزعها، أو نزّل ملف Excel وأرسل لكل طالب رمزه في محادثة خاصة. لا تنشر القائمة كاملة في مجموعة الطلاب. وإذا كان في قائمة العمادة عمود بعنوان «الرمز الشخصي» فسيُستخدم كما هو.</p></details>
          <details><summary>هل يستطيع الطالب تسجيل الخروج والدخول بحساب زميله؟</summary>
            <p>يحتاج إلى رمز زميله أولاً، وبعد تسجيل الخروج لا يستطيع أحد الدخول من ذلك الهاتف لمدة 15 دقيقة، ولا يستطيع هو الدخول من هاتف آخر خلالها. وحتى بعد انتهائها لا يسجّل الهاتف الواحد طالبين في المحاضرة نفسها، والرمز الذي مُسح أثناء الانتظار لا يُقبل تلقائياً بل يُعرض عليك. وإذا عرف أحد رمز زميله فأعطِ الطالب رمزاً جديداً.</p></details>
          <details><summary>طالب نسي رمزه، أو يقول إن حسابه مفتوح على هاتف آخر</summary>
            <p>اضغط أيقونة المفتاح بجانب اسمه في صفحة الشعبة لترى رمزه وتنسخه له. وإذا غيّر هاتفه أو مُسحت بيانات متصفحه فلديه طريقان: يدخل برمزه من الهاتف الجديد وينتظر 15 دقيقة حتى ينتقل حسابه، أو تعطيه «رمزاً جديداً» فيدخل به مباشرة ويتوقف الرمز القديم على الهاتف السابق.</p></details>
          <details><summary>طلاب الآيفون يُطلب منهم الدخول مرة أخرى</summary>
            <p>في الآيفون تختلف أيقونة الشاشة الرئيسية عن متصفح Safari، وقد يمسح Safari بيانات الموقع إذا لم يُفتح مدة أسبوع. لذلك يُفضّل أن يضيف طلاب الآيفون صفحة الطالب إلى الشاشة الرئيسية أولاً، ثم يدخلوا برمزهم من الأيقونة ويمسحوا رمز الحضور منها دائماً. وفي كل أنواع الهواتف: التصفح الخاص ومسح بيانات المتصفح يجعلان الهاتف يبدو جديداً، فيُطلب الدخول مرة أخرى.</p></details>
          <details><summary>طالب ليس لديه هاتف</summary>
            <p>في شاشة أخذ الحضور اضغط على اسمه في القائمة لتسجيله حاضراً يدوياً. ويمكنك تعديل أي حالة لاحقاً من صفحة المحاضرة.</p></details>
          <details><summary>استخدام شاشة عرض ثانية (بروجكتر)</summary>
            <p>اضغط «شاشة العرض» أثناء أخذ الحضور لفتح نافذة تعرض الرمز وعدد الحاضرين فقط، اسحبها إلى الشاشة الثانية واضغط F11. إذا منع المتصفح فتح النافذة فاسمح بالنوافذ المنبثقة لهذا الموقع.</p></details>
          <details><summary>هل يمكن أخذ الحضور من الهاتف؟</summary>
            <p>نعم. سجّل الدخول من هاتفك واضغط «أخذ الحضور» واعرض الرمز على شاشته أمام الطلاب. البيانات نفسها تظهر على كل أجهزتك.</p></details>
        </div>
      </div>
    </div>`,
  };

  // ---------------------------------------------------------------- live attendance overlay
  const LiveView = {
    data() { return { now: Date.now(), filter: 'all', q: '', presentMode: false, fs: false }; },
    computed: {
      live() { return S.live; },
      qr() { return S.qr; },
      offline() { return !!(S.server && S.server.mode === 'cloud' && S.server.online === false); },
      counts() { return S.live.counts; },
      present() { return this.counts.present + this.counts.late; },
      pct() { return this.counts.total ? Math.round((this.present / this.counts.total) * 100) : 0; },
      elapsed() { return F.clock(this.now - S.live.session.startedAt); },
      ringDash() { const c = 2 * Math.PI * 42; return `${(c * this.pct) / 100} ${c}`; },
      list() {
        const q = this.q.trim();
        return S.live.students.filter((s) => {
          const st = s.record ? s.record.status : 'absent';
          if (this.filter === 'present' && st !== 'present' && st !== 'late') return false;
          if (this.filter === 'absent' && (st === 'present' || st === 'late')) return false;
          return !q || s.name.includes(q);
        });
      },
      pending() { return S.live.students.filter((s) => s.record && s.record.status === 'pending'); },
      sameIp() { return this.pending.filter((s) => String(s.record.reason || '').startsWith('من نفس جهاز ')).length; },
      paused() { return S.live.session.paused; },
      rotateLabel() { const s = Math.round((this.qr ? this.qr.rotateMs : S.live.session.rotateMs) / 1000); return s === 1 ? 'ثانية' : s === 2 ? 'ثانيتين' : `${s} ثوانٍ`; },
    },
    mounted() {
      this.clock = setInterval(() => { this.now = Date.now(); }, 1000);
      const loop = () => {
        this.raf = requestAnimationFrame(loop);
        const q = S.qr;
        const bar = this.$refs.bar;
        if (!q || !bar) return;
        const elapsed = Date.now() - S.qrAt + (q.serverNow - q.stepStartsAt);
        const left = Math.max(0, Math.min(1, 1 - elapsed / q.rotateMs));
        bar.style.width = `${(left * 100).toFixed(1)}%`;
      };
      loop();
      this.onKey = (e) => { if (e.key === 'Escape' && !this.fs) S.liveOpen = false; };
      window.addEventListener('keydown', this.onKey);
    },
    beforeUnmount() {
      clearInterval(this.clock);
      cancelAnimationFrame(this.raf);
      window.removeEventListener('keydown', this.onKey);
      if (this.fs) call('window:fullscreen', { on: false }, { silent: true }).catch(() => {});
    },
    methods: {
      statusOf(s) { return s.record ? s.record.status : 'absent'; },
      async toggle(s) {
        const st = this.statusOf(s);
        const next = st === 'present' || st === 'late' ? 'absent' : 'present';
        if (next === 'absent' && s.record && s.record.method !== 'manual') {
          if (!(await ask({ title: 'إلغاء حضور', message: `${s.name} سجّل حضوره بالمسح. هل تريد تحويله إلى غائب؟`, okText: 'نعم، غائب' }))) return;
        }
        const r = await call('session:mark', { sessionId: S.live.session.id, studentId: s.id, status: next });
        s.record = r.record;
        S.live.counts = r.counts;
      },
      async approveAll() {
        for (const s of this.pending.slice()) await this.review(s, true);
      },
      async review(s, approve) {
        const v = await call('session:review', { sessionId: S.live.session.id, studentId: s.id, approve });
        const fresh = v.students.find((x) => x.id === s.id);
        s.record = fresh ? fresh.record : null;
        S.live.counts = v.counts;
      },
      async pause() {
        const v = await call('live:pause', { paused: !this.paused });
        S.live.session = v.session;
      },
      async end() {
        if (!(await ask({ title: 'إنهاء أخذ الحضور', message: `حضر ${this.present} من ${this.counts.total}. سيُسجَّل الباقون غائبين ويمكنك تعديل أي حالة لاحقاً.`, okText: 'إنهاء وحفظ' }))) return;
        const v = await call('live:end');
        S.live = null;
        S.qr = null;
        S.liveOpen = false;
        if (v) S.summary = v;
        refreshSections();
      },
      projector() { call(S.live.projectorOpen ? 'projector:close' : 'projector:open'); },
      async fullscreen() { this.fs = await call('window:fullscreen', {}); },
    },
    template: `
    <div class="live">
      <div class="live-top">
        <button class="btn icon" title="تصغير (Esc)" @click="S.liveOpen = false"><ic name="chevronRight"/></button>
        <div class="grow">
          <h2>أخذ الحضور — {{ live.section.label }}</h2>
          <div class="sub">{{ S.account.subject }} · {{ S.account.displayName }} · بدأ {{ F.time(live.session.startedAt) }}</div>
        </div>
        <span class="net-badge" v-if="offline" title="التسجيلات تُحفظ في هواتف الطلاب وتصل عند عودة الاتصال"><ic name="wifiOff"/> بدون إنترنت</span>
        <span class="timer">{{ elapsed }}</span>
        <button class="btn" @click="presentMode = !presentMode"><ic :name="presentMode ? 'list' : 'eye'"/> {{ presentMode ? 'إظهار القائمة' : 'وضع العرض' }}</button>
        <button class="btn" @click="projector"><ic name="monitor"/> {{ live.projectorOpen ? 'إغلاق شاشة العرض' : 'شاشة العرض' }}</button>
        <button class="btn icon" title="ملء الشاشة (F11)" @click="fullscreen"><ic name="maximize"/></button>
        <button class="btn" @click="pause"><ic :name="paused ? 'play' : 'pause'"/> {{ paused ? 'استئناف' : 'إيقاف مؤقت' }}</button>
        <button class="btn end" @click="end"><ic name="stop"/> إنهاء الحضور</button>
      </div>
      <div class="live-body" :class="{ 'present-mode': presentMode }">
        <div class="card qr-panel">
          <div class="qr-box">
            <div class="qr-frame"></div>
            <div class="qr-svg" v-if="qr && qr.svg && !paused" v-html="qr.svg"></div>
            <div class="qr-cover" v-if="paused"><div><ic name="pause"/><h3>أخذ الحضور متوقف مؤقتاً</h3><p class="muted">اضغط «استئناف» لإظهار الرمز</p></div></div>
            <div class="qr-cover" v-else-if="qr && qr.error === 'network'"><div><ic name="wifiOff"/><h3>الحاسوب غير متصل بأي شبكة</h3><p class="muted">اتصل بشبكة واي فاي أو شغّل نقطة اتصال، وسيظهر الرمز تلقائياً</p></div></div>
            <div class="qr-cover" v-else-if="qr && qr.error === 'server'"><div><ic name="alert"/><h3>خادم الحضور متوقف</h3><p class="muted">راجع الإعدادات ← الاتصال والمزامنة</p></div></div>
            <div class="qr-cover" v-else-if="!qr"><div class="loader"></div></div>
          </div>
          <div class="rotate-bar"><i ref="bar"></i></div>
          <div class="qr-hint">
            <b>{{ qr && qr.mode === 'local' ? 'امسح الرمز بكاميرا هاتفك' : 'امسح الرمز من صفحة الطالب أو بكاميرا الهاتف' }}</b>
            <div class="addr">يتغير الرمز كل {{ rotateLabel }}<template v-if="qr && qr.mode === 'local'"> · اتصل بشبكة القاعة</template><span v-if="qr && qr.label"> · <span class="ltr">{{ qr.label }}</span></span></div>
          </div>
          <div class="big-counter" v-if="presentMode"><b class="num">{{ present }}</b><span class="num">/ {{ counts.total }} حاضر</span></div>
        </div>

        <div class="side-panel" v-if="!presentMode">
          <div class="card counter">
            <div class="ring">
              <svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="42" fill="none" stroke="#e2e8f0" stroke-width="10"/><circle cx="50" cy="50" r="42" fill="none" stroke="#0d9488" stroke-width="10" stroke-linecap="round" :stroke-dasharray="ringDash" style="transition:stroke-dasharray .5s"/></svg>
              <span class="num">{{ pct }}%</span>
            </div>
            <div class="grow">
              <div class="muted" style="font-weight:700">الحاضرون</div>
              <div class="big num">{{ present }} <small>/ {{ counts.total }}</small></div>
              <div class="muted small">غائب {{ counts.absent }}<template v-if="counts.late"> · متأخر {{ counts.late }}</template><template v-if="counts.pending"> · معلّق {{ counts.pending }}</template></div>
            </div>
          </div>

          <div class="pending-box" v-if="pending.length">
            <div class="row" style="gap:8px"><h4 class="grow"><ic name="hourglass"/> تسجيلات تحتاج موافقتك ({{ pending.length }})</h4><button class="btn ok sm" v-if="pending.length > 1" @click="approveAll"><ic name="check"/> قبول الكل</button></div>
            <p class="muted small" v-if="sameIp >= 3">عدة هواتف ظهرت بعنوان شبكة واحد: غالباً راوتر القاعة يخفي عناوين الهواتف. إذا تكرر ذلك أوقف خيار «طالب واحد لكل جهاز في شبكة القاعة» من الإعدادات.</p>
            <div class="pending-row" v-for="s in pending" :key="s.id">
              <b class="grow">{{ s.name }}</b><span class="muted small">{{ s.record.reason }}</span>
              <button class="btn ok sm icon" title="قبول" @click="review(s, true)"><ic name="check"/></button>
              <button class="btn sm icon danger-ghost" title="رفض" @click="review(s, false)"><ic name="x"/></button>
            </div>
          </div>

          <div class="card" v-if="S.feed.length">
            <div class="card-head" style="padding:10px 16px"><ic name="zap" style="color:var(--ok)"/><h3 style="font-size:14.5px">آخر من سجّل</h3></div>
            <div class="feed">
              <div class="feed-item" v-for="f in S.feed.slice(0, 4)" :key="f.key">
                <ic :name="f.status === 'pending' ? 'hourglass' : 'checkCircle'"/>
                <b class="grow">{{ f.name }}</b>
                <span class="badge" v-if="f.status !== 'present'" :class="'b-' + f.status">{{ STATUS[f.status].label }}</span>
                <span class="muted small num">{{ F.timeSec(f.at) }}</span>
              </div>
            </div>
          </div>

          <div class="card roster">
            <div class="toolbar" style="padding:10px 14px;border-bottom:1px solid var(--border)">
              <div class="filter-pills">
                <button :class="{ on: filter === 'all' }" @click="filter = 'all'">الكل</button>
                <button :class="{ on: filter === 'present' }" @click="filter = 'present'">الحاضرون</button>
                <button :class="{ on: filter === 'absent' }" @click="filter = 'absent'">لم يسجّلوا</button>
              </div>
              <input class="input search" style="height:34px;flex:1;min-width:120px" v-model="q" placeholder="بحث">
            </div>
            <div class="roster-list">
              <div v-if="!live.students.length" class="empty small">لا توجد أسماء في هذه الشعبة، ولن يُقبل تسجيل أي طالب حتى تضيف القائمة.</div>
              <div v-for="s in list" :key="s.id" class="r-item" :class="[statusOf(s), { flash: S.flash[s.id] }]" @click="toggle(s)" :title="'اضغط لتسجيله ' + (statusOf(s) === 'present' ? 'غائباً' : 'حاضراً') + ' يدوياً'">
                <span class="tick"><ic :name="statusOf(s) === 'pending' ? 'hourglass' : 'check'"/></span>
                <span class="grow">{{ s.name }}</span>
                <span class="muted small" v-if="s.record && s.record.method === 'manual'">يدوي</span>
                <span class="muted small num" v-if="s.record && s.record.at">{{ F.time(s.record.at) }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>`,
  };

  // ---------------------------------------------------------------- end summary
  const SummaryModal = {
    components: { Modal },
    computed: {
      d() { return S.summary; },
      absent() { return this.d.students.filter((s) => !s.record || s.record.status === 'absent'); },
    },
    methods: {
      close() { S.summary = null; },
      details() { const id = this.d.session.id; S.summary = null; go('session', { id }); },
      async exportX() {
        const f = await call('export:session', { id: this.d.session.id });
        if (f) toast('تم تنزيل ملف Excel', 'ok');
      },
    },
    template: `
    <modal title="تم حفظ الحضور" icon="checkCircle" @close="close">
      <div class="grid-3" style="margin-bottom:16px">
        <div class="card card-pad center"><b class="num" style="font-size:30px;color:var(--ok)">{{ d.counts.present + d.counts.late }}</b><div class="muted small">حاضر</div></div>
        <div class="card card-pad center"><b class="num" style="font-size:30px;color:var(--bad)">{{ d.counts.absent }}</b><div class="muted small">غائب</div></div>
        <div class="card card-pad center"><b class="num" style="font-size:30px">{{ d.counts.total }}</b><div class="muted small">العدد الكلي</div></div>
      </div>
      <template v-if="absent.length">
        <b>الغائبون:</b>
        <div class="preview-list mt-8" style="max-height:220px">
          <div v-for="(s, i) in absent" :key="s.id"><span class="n num">{{ i + 1 }}</span>{{ s.name }}</div>
        </div>
      </template>
      <p v-else class="center" style="color:var(--ok);font-weight:800">حضر جميع الطلاب 🎉</p>
      <template #foot>
        <button class="btn primary" @click="details">عرض وتعديل</button>
        <button class="btn" @click="exportX"><ic name="sheet"/> تصدير Excel</button>
        <button class="btn" @click="close">إغلاق</button>
      </template>
    </modal>`,
  };

  // ---------------------------------------------------------------- shell
  const ROUTES = { home: HomeView, section: SectionView, session: SessionView, reports: ReportsView, settings: SettingsView, help: HelpView };
  const TITLES = { home: 'الرئيسية', reports: 'التقارير والتصدير', settings: 'الإعدادات', help: 'المساعدة وطريقة الاتصال' };

  const Shell = {
    components: { LiveView, SummaryModal },
    computed: {
      morning() { return S.sections.filter((s) => s.shift === 'morning'); },
      evening() { return S.sections.filter((s) => s.shift === 'evening'); },
      view() { return ROUTES[S.route.name] || HomeView; },
      viewKey() { return S.route.name + ':' + (S.route.params.id || '') + ':' + (S.route.params.tab || ''); },
      title() {
        const r = S.route;
        if (r.name === 'section') { const s = S.sections.find((x) => x.id === r.params.id); return s ? `شعبة ${s.name}` : 'الشعبة'; }
        if (r.name === 'session') return 'تفاصيل المحاضرة';
        return TITLES[r.name] || '';
      },
      crumb() {
        const r = S.route;
        if (r.name === 'section') { const s = S.sections.find((x) => x.id === r.params.id); return s ? (s.shift === 'morning' ? 'الشعب الصباحية' : 'الشعب المسائية') : ''; }
        return '';
      },
      serverState() { return syncSummary(S.server); },
    },
    mounted() { this.timer = setInterval(refreshServer, 15000); },
    beforeUnmount() { clearInterval(this.timer); },
    methods: {
      isActive(name, id) { return S.route.name === name && (!id || S.route.params.id === id); },
      async logout() {
        if (S.live && !(await ask({ title: 'تسجيل الخروج', message: 'يوجد أخذ حضور جارٍ، سيتم إنهاؤه وحفظه. متابعة؟', okText: 'خروج' }))) return;
        await call('auth:logout');
        S.account = null;
        S.live = null;
        S.liveOpen = false;
        S.route = { name: 'home', params: {} };
      },
    },
    template: `
    <div class="shell">
      <aside class="sidebar" :class="{ open: S.menu }">
        <div class="brand"><img src="assets/logo.svg" alt=""><div><b>حاضر</b><small>نظام تسجيل الحضور</small></div></div>
        <div class="teacher-card">
          <div class="avatar">{{ F.initials(S.account.displayName) }}</div>
          <div class="grow" style="min-width:0"><b>{{ S.account.displayName }}</b><small>{{ S.account.subject }}</small></div>
        </div>
        <nav class="nav">
          <button class="nav-item" :class="{ active: isActive('home') }" @click="go('home')"><ic name="dashboard"/> الرئيسية</button>
          <div class="nav-group morning"><ic name="sun"/> الشعب الصباحية ({{ morning.length }})</div>
          <div class="nav-sub">
            <button v-for="s in morning" :key="s.id" class="nav-item morning" :class="{ active: isActive('section', s.id) }" @click="go('section', { id: s.id })">
              <span class="dot"></span> شعبة {{ s.name }}
              <span v-if="s.summary.live" class="live-dot"></span><span v-else class="count num">{{ s.summary.students }}</span>
            </button>
          </div>
          <div class="nav-group evening"><ic name="moon"/> الشعب المسائية ({{ evening.length }})</div>
          <div class="nav-sub">
            <button v-for="s in evening" :key="s.id" class="nav-item evening" :class="{ active: isActive('section', s.id) }" @click="go('section', { id: s.id })">
              <span class="dot"></span> شعبة {{ s.name }}
              <span v-if="s.summary.live" class="live-dot"></span><span v-else class="count num">{{ s.summary.students }}</span>
            </button>
          </div>
          <div style="height:12px"></div>
          <button class="nav-item" :class="{ active: isActive('reports') }" @click="go('reports')"><ic name="sheet"/> التقارير والتصدير</button>
          <button class="nav-item" :class="{ active: isActive('settings') }" @click="go('settings')"><ic name="settings"/> الإعدادات</button>
          <button class="nav-item" :class="{ active: isActive('help') }" @click="go('help')"><ic name="help"/> المساعدة وطريقة الاتصال</button>
        </nav>
        <div class="sidebar-foot">
          <div class="server-pill" :class="serverState.cls" @click="go('settings', { tab: 'network' })"><span class="led"></span><span class="grow">{{ serverState.text }}</span></div>
          <button class="nav-item" @click="logout"><ic name="logout"/> تسجيل الخروج</button>
        </div>
      </aside>
      <div class="drawer-backdrop" v-if="S.menu" @click="S.menu = false"></div>
      <div class="main">
        <header class="topbar">
          <button class="btn icon menu-btn" title="القائمة" @click="S.menu = true"><ic name="menu"/></button>
          <div class="grow" style="min-width:0">
            <div class="crumbs" v-if="crumb"><button @click="go('home')">الرئيسية</button><ic name="chevronLeft" style="width:13px;height:13px"/><span>{{ crumb }}</span></div>
            <h1>{{ title }}</h1>
          </div>
          <button v-if="S.live" class="btn primary live-btn" @click="S.liveOpen = true"><span class="live-dot"></span> <span>أخذ الحضور جارٍ — {{ S.live.section.label }}</span></button>
        </header>
        <div class="content"><div class="content-inner">
          <component :is="view" :key="viewKey" v-bind="S.route.params"/>
        </div></div>
      </div>
    </div>
    <live-view v-if="S.live && S.liveOpen"/>
    <summary-modal v-if="S.summary"/>`,
  };

  // ---------------------------------------------------------------- root
  const Root = {
    components: { AuthView, Shell, Modal },
    async mounted() {
      try { applyState(await api.call('app:bootstrap')); } catch (e) { if (e && e.message && e.code !== 'AUTH') toast(e.message, 'bad', 6000); }
      S.booting = false;
    },
    methods: {
      answer(v) { const c = S.confirm; S.confirm = null; if (c) c.resolve(v); },
    },
    template: `
    <div v-if="S.booting" class="boot"><div class="loader"></div></div>
    <auth-view v-else-if="!S.account"/>
    <shell v-else/>
    <div class="overlay" v-if="S.confirm" @mousedown.self="answer(false)" style="z-index:70">
      <div class="modal" role="alertdialog">
        <div class="modal-head"><ic :name="S.confirm.danger ? 'alert' : 'info'" :style="{ width: '22px', height: '22px', color: S.confirm.danger ? 'var(--bad)' : 'var(--primary)' }"/><h3>{{ S.confirm.title }}</h3></div>
        <div class="modal-body"><p>{{ S.confirm.message }}</p></div>
        <div class="modal-foot">
          <button class="btn" :class="S.confirm.danger ? 'danger' : 'primary'" @click="answer(true)">{{ S.confirm.okText }}</button>
          <button class="btn" @click="answer(false)">{{ S.confirm.cancelText }}</button>
        </div>
      </div>
    </div>
    <div class="toasts">
      <div v-for="t in S.toasts" :key="t.id" class="toast" :class="t.kind"><ic :name="t.kind === 'bad' ? 'alert' : t.kind === 'ok' ? 'checkCircle' : 'info'"/><span>{{ t.text }}</span></div>
    </div>`,
  };

  const app = createApp(Root);
  Object.assign(app.config.globalProperties, { S, F, STATUS, METHOD, LEVEL, SHIFT, go, Date });
  app.component('ic', Icon);
  app.component('modal', Modal);
  app.component('stepper', Stepper);
  app.component('toggle', Toggle);
  app.config.errorHandler = (err) => { console.error(err); toast('خطأ في الواجهة: ' + err.message, 'bad', 6000); };
  app.mount('#app');
  window.__hadir = { S, go };
})();
