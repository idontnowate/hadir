/* الدخول وإنشاء الحساب واستعادته. على الجانب: الرمز نفسه يتغير أمام الزائر كما يتغير في القاعة. */
import { api, S, toast, applyState, startHere } from '../ui/store.js';

const EVERY = 2000;

export const AuthView = {
  data() {
    return {
      mode: 'login',
      busy: false,
      error: '',
      accounts: [],
      f: { kind: 'teacher', username: '', password: '', password2: '', displayName: '', subject: '', morning: 2, evening: 2, joinCode: '', invite: '', department: '', college: '', university: '', recoveryKey: '', newPassword: '', alsoCloud: true },
      key: '',
      keyState: null,
      copied: false,
      info: { mode: api.mode, cloudConfigured: false },
      invite: false,
      notes: [],
      qr: '',
    };
  },
  async mounted() {
    this.turn();
    this.timer = setInterval(() => { if (!document.hidden && innerWidth > 900) this.turn(); }, EVERY);
    try {
      this.info = await api.call('app:info');
      this.accounts = await api.call('auth:accounts');
      if (this.accounts.length) this.f.username = this.accounts[0].username;
    } catch (e) { /* first visit */ }
  },
  beforeUnmount() { clearInterval(this.timer); },
  computed: {
    head() { return this.f.kind === 'dept'; },
    askInvite() { return this.invite && (this.info.mode === 'cloud' || this.f.alsoCloud); },
  },
  methods: {
    /** The next code of the picture: it only opens this page, with a different ending each time. */
    async turn() {
      const end = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(36).padStart(2, '0')).join('');
      this.qr = await api.call('qr:make', { text: `${location.origin}${location.pathname}#${end}` }).catch(() => '');
      const bar = this.$refs.bar;
      if (bar && bar.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) bar.animate([{ width: '100%' }, { width: '0%' }], { duration: EVERY });
    },
    switchMode(m) {
      this.mode = m;
      this.error = '';
      if (m === 'register') api.call('auth:invite').then((yes) => { this.invite = yes; }).catch(() => {});
    },
    enter(state) { applyState(state); startHere(); },
    async submit() {
      this.error = '';
      this.busy = true;
      const { f } = this;
      try {
        if (this.mode === 'login') {
          this.enter(await api.call('auth:login', { username: f.username, password: f.password }));
        } else if (this.mode === 'register') {
          if (f.password !== f.password2) throw new Error('كلمتا المرور غير متطابقتين');
          if (!this.head && f.morning + f.evening === 0) throw new Error('حدد عدد الشعب الصباحية أو المسائية');
          const r = await api.call('auth:register', {
            kind: f.kind, displayName: f.displayName, subject: f.subject, username: f.username, password: f.password,
            morningCount: f.morning, eveningCount: f.evening, alsoCloud: f.alsoCloud, joinCode: this.head ? '' : f.joinCode, invite: this.askInvite ? f.invite : '',
            department: f.department, college: f.college, university: f.university,
          });
          this.key = r.recoveryKey;
          this.notes = [
            r.deptError && `${this.head ? 'لم يُنشأ القسم' : 'لم يُرسل طلب الانضمام إلى القسم'}: ${r.deptError}. أعد المحاولة من صفحة «القسم».`,
            r.cloudError && `لم يُنشأ الحساب على الموقع: ${r.cloudError}. يمكنك ربطه لاحقاً من الإعدادات.`,
          ].filter(Boolean);
          this.keyState = r.state;
          this.mode = 'key';
        } else if (this.mode === 'recover') {
          this.enter(await api.call('auth:recover', { username: f.username, recoveryKey: f.recoveryKey, newPassword: f.newPassword }));
          toast('تم تعيين كلمة المرور الجديدة', 'ok');
        }
      } catch (e) {
        this.error = e.message;
        if (e.code === 'INVITE') this.invite = true;
      } finally {
        this.busy = false;
      }
    },
    copyKey() {
      navigator.clipboard.writeText(this.key).then(() => { this.copied = true; }).catch(() => {});
    },
    async finish() {
      applyState(await api.call('app:bootstrap').catch(() => this.keyState)); // with the department, when it was made a moment ago
      startHere({ fresh: true });
    },
    pick(a) { this.f.username = a.username; this.$nextTick(() => this.$refs.pw && this.$refs.pw.focus()); },
  },
  template: `
  <div class="auth">
    <section class="auth-hero" aria-label="عن النظام">
      <div class="logo"><img src="assets/logo.svg" alt=""><b>حاضر</b></div>
      <div class="auth-main">
        <div><h1>حضور الشعبة كلها في دقيقة، برمز لا تنفع صورته</h1>
          <p>يظهر الرمز على شاشة القاعة ويتغيّر كل ثانيتين. يمسحه كل طالب من هاتفه، فيصل اسمه إلى قائمتك في اللحظة نفسها.</p></div>
        <div class="auth-code" aria-hidden="true"><div class="qr-svg" v-html="qr"></div><div class="rotate-bar"><i ref="bar"></i></div><small>هكذا يتغيّر الرمز أمام الطلاب</small></div>
      </div>
      <ul class="auth-points">
        <li><b>الصورة لا تنفع الغائب</b><span>ينتهي الرمز قبل أن تصله، ولكل طالب رمز شخصي وهاتف واحد</span></li>
        <li><b>يعمل بلا إنترنت</b><span>تُحفظ التسجيلات في هواتف الطلاب وتصل عند عودة الاتصال</span></li>
        <li><b>الإنذارات محسوبة</b><span>تنبيه وإنذار ورسوب بالغياب حسب نسب الجامعة</span></li>
        <li><b>وثائق جاهزة للقسم</b><span>سجل رسمي وقوائم وكتب تنبيه للطباعة أو Excel</span></li>
      </ul>
    </section>
    <main class="auth-side">
      <div class="auth-card">
        <div class="banner" v-if="S.setup === 'NOT_CONFIGURED'" style="margin:0 0 18px"><ic name="alert"/><span class="grow">الموقع غير مربوط بقاعدة البيانات بعد. ضع عنوان مشروع Supabase ومفتاحه العام في ملف <span class="kbd">config.js</span> كما في دليل التشغيل.</span></div>
        <template v-if="mode === 'login'">
          <h2>تسجيل الدخول</h2>
          <p class="sub">للأساتذة وإدارة القسم</p>
          <div class="quick-accounts" v-if="accounts.length > 1"><button v-for="a in accounts" :key="a.username" type="button" @click="pick(a)">{{ a.displayName }}، {{ a.subject }}</button></div>
          <form class="col" @submit.prevent="submit">
            <field label="اسم المستخدم"><input class="input" v-model="f.username" autocomplete="username" autocapitalize="none" autofocus></field>
            <field label="كلمة المرور"><input class="input" type="password" v-model="f.password" ref="pw" autocomplete="current-password"></field>
            <div class="err" role="alert" v-if="error">{{ error }}</div>
            <button class="btn primary lg block" :disabled="busy">{{ busy ? 'جارٍ الدخول...' : 'دخول' }}</button>
          </form>
          <div class="auth-foot"><button class="link" @click="switchMode('recover')">نسيت كلمة المرور؟</button><span>جديد هنا؟ <button class="link" @click="switchMode('register')">إنشاء حساب</button></span></div>
          <div class="auth-try"><p class="grow">تريد أن تراه أولاً؟ جرّبه بقسم كامل من الأسماء الخيالية، بلا حساب.</p><a class="btn" href="?demo"><ic name="play"/> تجربة النظام</a></div>
          <div class="auth-foot"><a class="link" href="about.html">عن النظام والخصوصية</a><a class="link" href="s/">صفحة الطالب</a></div>
        </template>

        <template v-else-if="mode === 'register'">
          <h2>حساب جديد</h2>
          <p class="sub">لكل أستاذ حساب بشعبه وطلابه، وللقسم حساب يتابع كل المواد</p>
          <form class="col" @submit.prevent="submit">
            <div class="kinds" role="group" aria-label="نوع الحساب">
              <label :class="{ on: !head }"><input type="radio" name="kind" value="teacher" v-model="f.kind"><b><ic name="user"/> أستاذ مادة</b><small>يأخذ حضور شعبه</small></label>
              <label :class="{ on: head }"><input type="radio" name="kind" value="dept" v-model="f.kind"><b><ic name="dept"/> إدارة القسم</b><small>تتابع كل الأساتذة والقوائم</small></label>
            </div>
            <div class="grid-2" v-if="!head">
              <field label="اسم الأستاذ"><input class="input" v-model="f.displayName" placeholder="د. علي حسن" autocomplete="name"></field>
              <field label="المادة"><input class="input" v-model="f.subject" placeholder="الرياضيات"></field>
            </div>
            <template v-else>
              <field label="اسم القسم"><input class="input" v-model="f.department" placeholder="قسم علوم الحاسوب"></field>
              <div class="grid-2"><field label="الكلية"><input class="input" v-model="f.college"></field><field label="الجامعة"><input class="input" v-model="f.university"></field></div>
              <field label="اسم رئيس القسم أو المسؤول"><input class="input" v-model="f.displayName" autocomplete="name"></field>
            </template>
            <field label="اسم المستخدم"><input class="input" v-model="f.username" placeholder="مثال: ali" dir="auto" autocomplete="username" autocapitalize="none"></field>
            <div class="grid-2">
              <field label="كلمة المرور"><input class="input" type="password" v-model="f.password" autocomplete="new-password"></field>
              <field label="تأكيد كلمة المرور"><input class="input" type="password" v-model="f.password2" autocomplete="new-password"></field>
            </div>
            <template v-if="!head">
              <div class="shift-pick">
                <div class="shift-box morning"><div><ic name="sun"/> الشعب الصباحية</div><stepper v-model="f.morning" :max="28" label="الشعب الصباحية"/></div>
                <div class="shift-box evening"><div><ic name="moon"/> الشعب المسائية</div><stepper v-model="f.evening" :max="28" label="الشعب المسائية"/></div>
              </div>
              <field label="رمز القسم (إن وُجد)" hint="يعطيه رئيس القسم لأساتذته، ويمكن إضافته لاحقاً."><input class="input ltr" v-model="f.joinCode" autocomplete="off" placeholder="ABCD-1234" style="text-align:center"></field>
            </template>
            <label class="check" v-if="info.mode === 'local' && info.cloudConfigured"><input type="checkbox" v-model="f.alsoCloud"><span>أنشئ الحساب على الموقع أيضاً لتصل بياناتك إلى حسابك على الإنترنت</span></label>
            <field v-if="askInvite" label="كلمة التسجيل" hint="تعطيها إدارة النظام للأساتذة، فلا ينشئ حساباً غيرهم."><input class="input" v-model="f.invite" dir="auto" autocomplete="off" autocapitalize="none"></field>
            <div class="err" role="alert" v-if="error">{{ error }}</div>
            <button class="btn primary lg block" :disabled="busy">{{ busy ? 'جارٍ الإنشاء...' : 'إنشاء الحساب' }}</button>
          </form>
          <div class="auth-foot"><span>لديك حساب؟ <button class="link" @click="switchMode('login')">تسجيل الدخول</button></span></div>
        </template>

        <template v-else-if="mode === 'recover'">
          <h2>استعادة كلمة المرور</h2>
          <p class="sub">بمفتاح الاسترداد الذي ظهر لك عند إنشاء الحساب</p>
          <form class="col" @submit.prevent="submit">
            <field label="اسم المستخدم"><input class="input" v-model="f.username" autocomplete="username" autocapitalize="none"></field>
            <field label="مفتاح الاسترداد"><input class="input ltr" style="text-align:center;letter-spacing:2px" v-model="f.recoveryKey" placeholder="XXXX-XXXX-XXXX" autocomplete="off"></field>
            <field label="كلمة المرور الجديدة"><input class="input" type="password" v-model="f.newPassword" autocomplete="new-password"></field>
            <div class="err" role="alert" v-if="error">{{ error }}</div>
            <button class="btn primary lg block" :disabled="busy">تعيين كلمة المرور</button>
          </form>
          <div class="auth-foot"><button class="link" @click="switchMode('login')">رجوع لتسجيل الدخول</button></div>
        </template>

        <template v-else-if="mode === 'key'">
          <h2>تم إنشاء الحساب</h2>
          <p class="sub">هذا مفتاح الاسترداد. اكتبه واحتفظ به في مكان آمن، فهو الطريقة الوحيدة لاستعادة كلمة المرور إذا نسيتها.</p>
          <div class="key-box">{{ key }}</div>
          <p class="err mt-12" v-for="n in notes" :key="n">{{ n }}</p>
          <div class="row mt-16">
            <button class="btn" @click="copyKey"><ic name="copy"/>{{ copied ? 'تم النسخ' : 'نسخ المفتاح' }}</button>
            <button class="btn primary grow" @click="finish">حفظت المفتاح، متابعة</button>
          </div>
        </template>
      </div>
    </main>
  </div>`,
};
