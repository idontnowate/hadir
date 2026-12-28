/* الرموز الشخصية للطلاب: عرض رمز، واستبداله، وتسليم الرموز مطبوعة أو في ملف. */
import { S, F, toast, call, ask, print, refreshSections, siteOffline } from '../ui/store.js';
import { examKey } from '../core/arabic.js';

/** The code of one student: to tell it again, or to replace it. */
export const CodeModal = {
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
      <p class="small text-ok" v-if="fresh"><b>رمز جديد: أعطه للطالب، فالرمز القديم لم يعد يعمل</b></p>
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

/** Hand out the codes: slips to cut, or an Excel file. `sections`: of this teacher; `lists`: official lists, one code for all subjects. */
export const CodesModal = {
  props: { sections: { type: Array, default: () => [] }, lists: { type: Array, default: () => [] } },
  emits: ['close', 'done'],
  data() { return { which: 'all', busy: false }; },
  computed: {
    dept() { return this.lists.length > 0; },
    ids() { return this.dept ? { listIds: this.lists.map((g) => g.id) } : { sectionIds: this.sections.map((s) => s.id) }; },
    all() { return this.dept ? this.lists : this.sections; },
    title() { return this.all.length === 1 ? 'الرموز الشخصية: ' + this.all[0].label : 'الرموز الشخصية لكل الشعب'; },
    due() { return this.sections.reduce((n, s) => n + s.codesDue, 0); },
    total() { return this.dept ? this.lists.reduce((n, g) => n + g.count, 0) : this.sections.reduce((n, s) => n + s.summary.students, 0); },
    /** Some have their codes already, others were added later. */
    mixed() { return this.due > 0 && this.sections.some((s) => s.codesAt); },
    givenAt() { return this.sections.length === 1 ? this.sections[0].codesAt : null; },
  },
  created() { if (this.mixed) this.which = 'new'; },
  methods: {
    async remember() {
      if (this.dept) return;
      await call('codes:given', this.ids);
      refreshSections();
    },
    async given() {
      await this.remember();
      this.$emit('done');
    },
    async slips() {
      const sheet = await call('codes:sheet', { ...this.ids, onlyNew: this.which === 'new' });
      sheet.sections = sheet.sections.filter((s) => s.students.length);
      if (!sheet.sections.length) { toast('أضف الأرقام الامتحانية للطلاب أولاً', 'bad'); return; }
      for (const sec of sheet.sections) {
        sec.rows = [];
        for (let i = 0; i < sec.students.length; i += 3) sec.rows.push([0, 1, 2].map((k) => sec.students[i + k] || null));
      }
      await print('slips', { ...sheet, fileName: this.title });
      await this.remember();
    },
    async excel() {
      this.busy = true;
      try {
        if (!(await call('codes:export', this.ids))) return;
        toast('تم تنزيل ملف Excel', 'ok');
        await this.remember();
      } finally { this.busy = false; }
    },
  },
  template: `
  <modal :title="title" icon="key" @close="$emit('done')">
    <p>يدخل كل طالب صفحة الطالب <b>برقمه الامتحاني ورمزه الشخصي</b>، ولا يستطيع تسجيل حضوره بدونهما. <template v-if="dept">هذا الرمز واحد لكل مواد القسم. </template>سلّم كل طالب رمزه وحده.</p>
    <div class="pick mt-12" v-if="mixed">
      <label :class="{ on: which === 'new' }"><input type="radio" value="new" v-model="which"> المضافون بعد آخر تسليم للرموز <b class="num">({{ due }})</b></label>
      <label :class="{ on: which === 'all' }"><input type="radio" value="all" v-model="which"> كل الطلاب <b class="num">({{ total }})</b></label>
    </div>
    <div class="hand-out mt-12">
      <button @click="slips"><ic name="printer"/><span><b>طباعة قصاصات للتوزيع</b><small>قصاصة لكل طالب فيها اسمه ورقمه الامتحاني ورمزه، تقصّها وتوزعها في القاعة</small></span></button>
      <button @click="excel" :disabled="busy"><ic name="sheet"/><span><b>تنزيل ملف Excel</b><small>قائمة الأسماء والرموز، لترسل لكل طالب رمزه في محادثة خاصة</small></span></button>
    </div>
    <div class="banner" style="margin:14px 0 0"><ic name="shield"/><span>لا تنشر القائمة في مجموعة الطلاب: من يعرف رمز زميله يستطيع الدخول بحسابه.</span></div>
    <p class="muted small mt-12" v-if="!dept">لرؤية رمز طالب واحد أو استبداله اضغط أيقونة المفتاح بجانب اسمه في صفحة الشعبة.<template v-if="givenAt"> آخر تسليم للرموز: {{ F.dateMid(givenAt) }}.</template></p>
    <template #foot>
      <button class="btn" v-if="due" @click="given"><ic name="check"/> سلّمتها للطلاب، لا تذكّرني</button>
      <span class="grow"></span>
      <button class="btn" @click="$emit('done')">إغلاق</button>
    </template>
  </modal>`,
};
