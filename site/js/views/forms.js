/* نماذج مشتركة بين إعدادات الأستاذ وصفحة القسم: الهوية الرسمية على الوثائق، وقواعد الغياب. */
import { toast } from '../ui/store.js';
import { MAX_LOGO, RULE_PRESETS, rulesText, sanitizeRules, thresholds } from '../core/model.js';

const TERMS = ['الفصل الدراسي الأول', 'الفصل الدراسي الثاني', 'الفصل الصيفي'];

/** The academic year at this date: it begins in September. */
export function academicYear(now = Date.now()) {
  const d = new Date(now);
  const y = d.getFullYear() - (d.getMonth() < 8 ? 1 : 0);
  return `${y}-${y + 1}`;
}

/** A picture as a small data URL that fits on the documents and in the account. */
async function smallLogo(file) {
  const img = new Image();
  img.src = URL.createObjectURL(file);
  try { await img.decode(); } catch { throw new Error('هذا الملف ليس صورة يمكن قراءتها'); }
  const w = img.naturalWidth || 400;
  const h = img.naturalHeight || 400;
  for (const [side, type] of [[360, 'image/png'], [240, 'image/png'], [360, 'image/webp'], [160, 'image/png'], [240, 'image/jpeg']]) {
    const k = Math.min(1, side / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    const g = c.getContext('2d');
    if (type === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, c.width, c.height);
    const url = c.toDataURL(type, 0.85);
    if (url.length <= MAX_LOGO) { URL.revokeObjectURL(img.src); return url; }
  }
  URL.revokeObjectURL(img.src);
  throw new Error('الصورة معقدة جداً، جرّب شعاراً أبسط أو أصغر');
}

/** University, college, department, names for the signatures and the logo. `dept`: the department itself is described. */
export const IdentityForm = {
  props: { value: Object, dept: Boolean },
  emits: ['save'],
  data() { return { f: this.fresh(), busy: false, TERMS, year: academicYear() }; },
  watch: { value(now, before) { if (JSON.stringify(now) !== JSON.stringify(before)) this.f = this.fresh(); } },
  methods: {
    fresh() { return { top: '', university: '', college: '', department: '', year: '', term: '', head: '', registrar: '', logo: '', ...(this.value || {}) }; },
    async pick(e) {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try { this.f.logo = await smallLogo(file); } catch (err) { toast(err.message, 'bad', 5000); }
    },
    save() {
      const { rules, ...inst } = this.f;
      this.$emit('save', inst);
    },
  },
  template: `
  <form class="col" @submit.prevent="save">
    <div class="logo-pick">
      <div class="box"><img v-if="f.logo" :src="f.logo" alt="الشعار الحالي"><ic v-else name="image"/></div>
      <div class="grow"><b class="label">شعار الجامعة أو الكلية</b><p class="hint">يظهر في وسط رأس الوثيقة. صورة PNG بخلفية شفافة أفضل.</p>
        <div class="row mt-8"><button type="button" class="btn sm" @click="$refs.file.click()"><ic name="upload"/> {{ f.logo ? 'تغيير الشعار' : 'اختيار صورة' }}</button><button type="button" class="btn sm danger-ghost" v-if="f.logo" @click="f.logo = ''">إزالة</button></div>
        <input type="file" ref="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden @change="pick"></div>
    </div>
    <field label="الوزارة أو الجهة الأعلى"><input class="input" v-model="f.top" maxlength="90" placeholder="وزارة التعليم العالي والبحث العلمي"></field>
    <div class="grid-2">
      <field label="الجامعة"><input class="input" v-model="f.university" maxlength="90"></field>
      <field label="الكلية"><input class="input" v-model="f.college" maxlength="90"></field>
    </div>
    <field label="القسم"><input class="input" v-model="f.department" maxlength="90"></field>
    <div class="grid-2">
      <field label="العام الدراسي"><input class="input ltr" style="text-align:right" v-model="f.year" maxlength="30" :placeholder="year"></field>
      <field label="الفصل"><input class="input" v-model="f.term" maxlength="30" list="terms" :placeholder="TERMS[0]"></field>
    </div>
    <datalist id="terms"><option v-for="t in TERMS" :key="t" :value="t"/></datalist>
    <div class="grid-2">
      <field label="رئيس القسم (للتوقيع)"><input class="input" v-model="f.head" maxlength="80"></field>
      <field label="مسؤول الغياب (للتوقيع)"><input class="input" v-model="f.registrar" maxlength="80"></field>
    </div>
    <div><button class="btn primary">حفظ</button></div>
  </form>`,
};

const NTH = ['', 'الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن', 'التاسع', 'العاشر'];
const nth = (n) => NTH[n] || `رقم ${n}`;
const SHARES = ['notice', 'first', 'final', 'fail', 'excused'];

/** The absence rules. `percents`: only the percentages (what a department decides); `locked`: the percentages come from the department. */
export const RulesForm = {
  props: { value: Object, percents: Boolean, locked: Boolean },
  emits: ['save'],
  data() { return { f: { ...this.value }, PRESETS: RULE_PRESETS }; },
  watch: { value(now, before) { if (JSON.stringify(now) !== JSON.stringify(before)) this.f = { ...now }; } },
  computed: {
    clean() { return sanitizeRules(this.f, this.value); },
    preset() { const p = RULE_PRESETS.find((x) => SHARES.every((k) => Number(this.f[k] || 0) === x[k])); return p ? p.id : 'own'; },
    text() { return rulesText(this.clean); },
    /** The same percentages as a number of absences: what a teacher tells the students. */
    inLectures() {
      const show = (planned) => {
        const t = thresholds({ ...this.clean, planned });
        const parts = [['notice', 'التنبيه'], ['first', 'الإنذار الأولي'], ['final', 'الإنذار النهائي'], ['fail', 'الرسوب بالغياب']].filter(([k]) => t[k]).map(([k, label]) => `${label} عند الغياب ${nth(t[k])}`);
        return { planned, text: parts.join('، ') };
      };
      return (this.percents ? [15, 30, 45] : [this.clean.planned]).filter(Boolean).map(show);
    },
  },
  methods: {
    use(p) { for (const k of SHARES) this.f[k] = p[k]; },
    save() { this.$emit('save', this.percents ? Object.fromEntries(SHARES.map((k) => [k, this.clean[k]])) : this.clean); },
  },
  template: `
  <form class="col" @submit.prevent="save">
    <div class="grid-2" v-if="!percents">
      <field label="المحاضرات المقررة في الفصل" hint="محاضرة واحدة أسبوعياً في 15 أسبوعاً = 15. لكل شعبة أن تختلف من «تعديل الشعبة». اكتب 0 لتُحسب النسبة من المحاضرات المقامة فقط."><input class="input" type="number" min="0" max="200" v-model="f.planned"></field>
      <field label="ساعات المحاضرة الواحدة" hint="تظهر ساعات الغياب في القوائم الرسمية."><input class="input" type="number" min="0.5" max="8" step="0.5" v-model="f.hours"></field>
    </div>
    <div class="banner info flat" v-if="locked"><ic name="dept"/><span>النسب من القسم، وهي واحدة لكل أساتذته.</span></div>
    <div class="pick" v-else role="group" aria-label="نسب جاهزة">
      <button v-for="p in PRESETS" :key="p.id" type="button" class="btn sm" :class="{ primary: preset === p.id }" :aria-pressed="preset === p.id ? 'true' : 'false'" @click="use(p)">{{ p.name }}</button>
    </div>
    <div class="grid-5">
      <field label="تنبيه"><div class="suffix"><input class="input" type="number" min="0" max="100" step="0.5" v-model="f.notice" :disabled="locked"><span>%</span></div></field>
      <field label="إنذار أولي"><div class="suffix"><input class="input" type="number" min="0" max="100" step="0.5" v-model="f.first" :disabled="locked"><span>%</span></div></field>
      <field label="إنذار نهائي"><div class="suffix"><input class="input" type="number" min="1" max="100" step="0.5" v-model="f.final" :disabled="locked"><span>%</span></div></field>
      <field label="رسوب بلا عذر"><div class="suffix"><input class="input" type="number" min="1" max="100" step="0.5" v-model="f.fail" :disabled="locked"><span>%</span></div></field>
      <field label="رسوب مع عذر"><div class="suffix"><input class="input" type="number" min="1" max="100" step="0.5" v-model="f.excused" :disabled="locked"><span>%</span></div></field>
    </div>
    <div class="rule-lines" role="status">
      <p>{{ text }}.</p>
      <p v-for="l in inLectures" :key="l.planned">في <b class="num">{{ l.planned }}</b> محاضرة: {{ l.text }}.</p>
    </div>
    <p class="hint">النسب من دليل الوزارة، وقد تختلف في جامعتك: تأكد منها مع شعبة التسجيل. الصفر في التنبيه أو الإنذار الأولي يعني أنه غير مستعمل.</p>
    <div><button class="btn primary">حفظ القواعد</button></div>
  </form>`,
};
