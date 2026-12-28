/* الرئيسية: الشعب وأخذ الحضور أولاً، ثم حال الفصل. */
import { S, F, call, go, refreshSections, refreshServer, startLive, debounce } from '../ui/store.js';
import { CodesModal } from './codes.js';
import { rulesText, rulesFor } from '../core/model.js';

export const HomeView = {
  components: { CodesModal },
  data() { return { term: null, atRisk: [], recent: [], handing: [] }; },
  computed: {
    due() { return S.sections.filter((s) => s.codesDue); },
    changed() { return S.sections.filter((s) => s.listDue); },
    handingOut() { return S.sections.filter((s) => this.handing.includes(s.id)); },
    shifts() {
      return [
        { key: 'morning', title: 'الشعب الصباحية', icon: 'sun', list: S.sections.filter((s) => s.shift === 'morning') },
        { key: 'evening', title: 'الشعب المسائية', icon: 'moon', list: S.sections.filter((s) => s.shift === 'evening') },
      ].filter((g) => g.list.length);
    },
    rules() { return rulesText(rulesFor(S.settings, S.dept.info && S.dept.info.rules)); },
    /** What to look at in the demonstration. */
    tour() {
      const first = S.sections[0];
      if (!S.demo || S.tour.closed || !first) return null;
      return [
        { id: 'take', title: 'خذ حضور محاضرة', text: 'يتغيّر الرمز كل ثانيتين ويسجّل الطلبة واحداً بعد آخر. امسحه بهاتفك أيضاً: سيخبرك كم كان عمره.', act: 'أخذ الحضور', run: () => startLive(first.id) },
        { id: 'register', title: 'افتح سجل الشعبة', text: 'كل محاضرة وكل طالب في جدول واحد، ونسبة الغياب محسوبة بقواعد القسم.', act: 'السجل', run: () => go('section', { id: first.id, tab: 'matrix' }) },
        { id: 'print', title: 'اطبع التنبيهات والإنذارات', text: 'وثائق جاهزة للتوقيع برأس القسم وشعاره.', act: 'التقارير', run: () => go('reports', { kind: 'letters' }) },
        { id: 'dept', title: 'انظر إلى القسم كله', text: 'كل المواد والأساتذة، والطالب الواحد عبر مواده، والقوائم الرسمية.', act: 'القسم', run: () => go('dept') },
        { id: 'student', title: 'جرّب صفحة الطالب', text: 'ما يراه الطالب في هاتفه: المسح، وغيابه في كل مادة.', act: 'صفحة الطالب', run: () => window.open('s/?demo', '_blank') },
      ];
    },
    /** The first steps of a new account, until the first lecture. */
    steps() {
      if (!this.term || this.term.sessions || !S.sections.length) return null;
      const first = S.sections.find((s) => s.summary.students) || S.sections[0];
      return [
        { id: 'names', done: S.sections.some((s) => s.summary.students), title: 'أضف أسماء الطلاب', text: 'انسخ قائمة العمادة من Excel والصقها، أو ارفع الملف نفسه', act: 'إضافة الأسماء', run: () => go('section', { id: first.id }) },
        { id: 'codes', done: S.sections.some((s) => s.codesAt), title: 'سلّم كل طالب رمزه الشخصي', text: 'قصاصات للطباعة أو ملف Excel، يدخل بها الطالب من هاتفه مرة واحدة', act: 'تسليم الرموز', run: () => { this.handing = this.due.map((s) => s.id); }, off: !this.due.length },
        { id: 'take', done: false, title: 'خذ حضور أول محاضرة', text: 'اعرض الرمز على الشاشة، ويمسحه الطلاب من هواتفهم', act: 'أخذ الحضور', run: () => startLive(first.id) },
      ];
    },
    serverWarning() {
      const sv = S.server;
      if (!sv) return null;
      if (sv.mode === 'local') {
        if (!sv.running) return 'تعذّر الاتصال بالخادم المحلي. تأكد أن نافذة الخادم ما زالت مفتوحة على الحاسوب.';
        if (!sv.primary) return 'الحاسوب غير متصل بأي شبكة. اتصل بشبكة واي فاي أو شغّل نقطة اتصال ليتمكن الطلاب من المسح.';
        return null;
      }
      if (sv.online === false) return 'لا يوجد اتصال بالإنترنت الآن. خذ الحضور كالمعتاد: الرمز يستمر بالتغيّر، وتسجيلات الطلاب تُحفظ في هواتفهم وتصل عند عودة الاتصال.';
      return null;
    },
  },
  created() { this.reload = debounce(this.load, 600); },
  mounted() { this.load(); refreshServer(); },
  watch: { 'S.recordTick'() { this.reload(); } },
  methods: {
    async load() {
      const quiet = (m) => call(m, {}, { silent: true }).catch(() => null);
      const [term, risk, recent] = await Promise.all([quiet('stats:term'), quiet('atRisk:list'), quiet('recent:sessions')]);
      if (term) this.term = term;
      this.atRisk = risk || [];
      this.recent = recent || [];
      refreshSections();
    },
    take(sec) { startLive(sec.id); },
    step(s) { S.tour[s.id] = true; s.run(); },
  },
  template: `
  <div>
    <div class="banner" v-if="serverWarning"><ic name="wifiOff"/><span class="grow">{{ serverWarning }}</span><button class="btn sm" @click="go('help')">طريقة الاتصال</button></div>
    <div class="banner" v-if="S.server && S.server.outdated"><ic name="database"/>
      <span class="grow" v-if="S.server.mode === 'local'">ملف الخادم <b class="ltr">server.py</b> أقدم من صفحات الموقع، ولن يستطيع الطلاب الدخول برموزهم قبل تحديثه: استبدله بالملف الجديد ثم شغّل الخادم من جديد.</span>
      <span class="grow" v-else>قاعدة بيانات الموقع تحتاج تحديثاً، ولن يستطيع الطلاب الدخول برموزهم قبله: شغّل ملف <b class="ltr">hadir.sql</b> من جديد في Supabase (راجع دليل التشغيل)، أو أبلغ من يدير الموقع.</span>
    </div>
    <div class="banner info" v-if="changed.length"><ic name="register"/>
      <span class="grow">غيّر القسم القائمة الرسمية لـ{{ changed.map((s) => s.label).join('، ') }}. راجع الفرق ثم طبّقه.</span>
      <button class="btn sm primary" @click="go('section', { id: changed[0].id })">مراجعة الفرق</button>
    </div>
    <div class="banner info" v-if="due.length && !steps">
      <ic name="key"/>
      <span class="grow">يدخل كل طالب من هاتفه برقمه الامتحاني و<b>رمزه الشخصي</b>. سلّم الرموز قبل المحاضرة القادمة: {{ due.length === 1 ? due[0].label : F.sections(due.length) + ' لم تستلم رموزها' }}.</span>
      <button class="btn sm primary" @click="handing = due.map((s) => s.id)">تسليم الرموز</button>
    </div>
    <codes-modal v-if="handingOut.length" :sections="handingOut" @done="handing = []"/>

    <section class="card" v-if="tour" style="margin-bottom:18px">
      <div class="card-head"><ic name="play"/><h2 class="grow">جولة في خمس خطوات</h2><button class="btn icon ghost sm" aria-label="إخفاء الجولة" @click="S.tour.closed = true"><ic name="x"/></button></div>
      <ol class="todo tour">
        <li v-for="(s, i) in tour" :key="s.id" :class="{ done: S.tour[s.id] }">
          <span class="todo-n"><ic v-if="S.tour[s.id]" name="check"/><template v-else>{{ i + 1 }}</template></span>
          <div class="grow"><b>{{ s.title }}</b><p class="muted small">{{ s.text }}</p></div>
          <button class="btn sm" :class="{ primary: tour.findIndex((x) => !S.tour[x.id]) === i }" @click="step(s)">{{ s.act }}</button>
        </li>
      </ol>
    </section>

    <section class="card" v-if="steps" style="margin-bottom:18px">
      <div class="card-head"><ic name="tasks"/><h2>ثلاث خطوات قبل أول محاضرة</h2></div>
      <ol class="todo">
        <li v-for="(s, i) in steps" :key="s.id" :class="{ done: s.done }">
          <span class="todo-n"><ic v-if="s.done" name="check"/><template v-else>{{ i + 1 }}</template></span>
          <div class="grow"><b>{{ s.title }}</b><p class="muted small">{{ s.text }}</p></div>
          <button class="btn sm" :class="{ primary: !s.done && steps.findIndex((x) => !x.done) === i }" :disabled="s.off" @click="s.run">{{ s.act }}</button>
        </li>
      </ol>
    </section>

    <div class="board" :class="{ one: shifts.length === 1 }">
      <section v-for="g in shifts" :key="g.key" class="card" :class="g.key">
        <div class="board-head"><ic :name="g.icon"/><h2 class="grow">{{ g.title }}</h2><span class="muted small">{{ F.sections(g.list.length) }}</span></div>
        <article v-for="sec in g.list" :key="sec.id" class="sec-card">
          <div class="sec-letter" aria-hidden="true">{{ sec.name }}</div>
          <div>
            <h3><button class="stretch" @click="go('section', { id: sec.id })">شعبة {{ sec.name }}</button>
              <span v-if="sec.summary.live" class="badge b-live"><span class="live-dot"></span> جارٍ</span>
              <span v-if="sec.summary.fail" class="badge b-fail" :title="'راسبون بالغياب: ' + sec.summary.fail"><ic name="xCircle"/>{{ sec.summary.fail }} راسب</span>
              <span v-if="sec.summary.warn" class="badge b-notice" :title="'بلغوا التنبيه أو الإنذار: ' + sec.summary.warn"><ic name="bell"/>{{ sec.summary.warn }} قيد الإنذار</span></h3>
            <div class="sec-facts"><span v-if="sec.stage">{{ sec.stage }}</span><span>{{ F.students(sec.summary.students) }}</span><span>{{ F.lectures(sec.summary.sessions) }}</span></div>
            <div class="sec-foot" v-if="sec.summary.sessions"><meter-bar class="wide" :value="sec.summary.avgAttendance"/><span class="muted small">آخرها {{ F.rel(sec.summary.lastSessionAt) }}</span></div>
          </div>
          <button class="btn primary above" @click="take(sec)" :aria-label="(sec.summary.live ? 'العودة لأخذ الحضور لشعبة ' : 'أخذ الحضور لشعبة ') + sec.label"><ic name="qr"/> {{ sec.summary.live ? 'العودة' : 'أخذ الحضور' }}</button>
        </article>
      </section>
      <section class="card" v-if="!shifts.length" style="grid-column:1/-1">
        <empty icon="grid" title="لا توجد شعب بعد">أضف شعبك الصباحية والمسائية لتبدأ أخذ الحضور.<template #do><button class="btn primary" @click="go('settings', { tab: 'sections' })"><ic name="plus"/> إضافة شعب</button><button class="btn" v-if="S.dept.lists.length" @click="go('dept', { tab: 'lists' })">من قوائم القسم</button></template></empty>
      </section>
    </div>

    <div class="panels wide-start even mt-16" v-if="term && term.sessions">
      <section class="card">
        <div class="card-head"><ic name="trend"/><h2 class="grow">الحضور أسبوعاً بعد أسبوع</h2><span class="muted small">متوسط الفصل <b class="num" style="color:var(--text)">{{ F.pct(term.pct) }}</b> في {{ F.lectures(term.sessions) }}</span></div>
        <div class="card-body">
          <week-chart v-if="term.weeks.length > 1" :weeks="term.weeks" :shifts="shifts.length > 1"/>
          <empty v-else icon="trend" :title="'نسبة هذا الأسبوع ' + F.pct(term.pct)">يظهر المنحنى هنا بعد الأسبوع الثاني من أخذ الحضور.</empty>
        </div>
      </section>
      <section class="card">
        <div class="card-head"><ic name="users"/><h2 class="grow">حال الطلاب مع الغياب</h2></div>
        <div class="card-body"><levels-bar :levels="term.levels"/><p class="muted small mt-12">{{ rules }}.</p></div>
      </section>
    </div>

    <div class="panels two mt-16" v-if="term && term.sessions">
      <section class="card">
        <div class="card-head"><ic name="bell"/><h2 class="grow">بلغوا التنبيه أو الإنذار</h2><button class="link small" v-if="atRisk.length" @click="go('reports', { kind: 'absences' })">القائمة الرسمية ({{ atRisk.length }})</button></div>
        <empty v-if="!atRisk.length" icon="checkCircle" title="لا أحد حتى الآن">غياب كل الطلاب أقل من نسبة التنبيه.</empty>
        <div v-else class="table-wrap" style="max-height:372px" tabindex="0" role="region" aria-label="طلاب بلغوا التنبيه أو الإنذار">
          <table class="table"><thead><tr><th>الطالب</th><th>بلا عذر</th><th>الحالة</th></tr></thead><tbody>
            <tr v-for="s in atRisk.slice(0, 30)" :key="s.id" class="clickable" @click="go('section', { id: s.sectionId })">
              <td class="name-cell"><button class="name-btn" @click.stop="go('section', { id: s.sectionId })">{{ s.name }}</button><small>{{ s.section }}</small></td>
              <td class="num">{{ F.lectures(s.stats.missed) }}</td>
              <td><level-tag :stats="s.stats"/></td>
            </tr>
          </tbody></table>
        </div>
      </section>
      <section class="card">
        <div class="card-head"><ic name="history"/><h2 class="grow">آخر المحاضرات</h2></div>
        <div class="ses-item" v-for="r in recent.slice(0, 6)" :key="r.id">
          <div class="ses-date"><small>{{ F.weekday(r.startedAt) }}</small><b>{{ F.dayMonth(r.startedAt) }}</b></div>
          <div class="grow"><button class="stretch" @click="go('session', { id: r.id })"><b>{{ r.section }}</b></button><div class="muted small">{{ F.time(r.startedAt) }}<template v-if="r.note"> · {{ r.note }}</template></div></div>
          <span v-if="r.status === 'open'" class="badge b-live"><span class="live-dot"></span> جارٍ</span>
          <span class="num"><b>{{ r.counts.present + r.counts.late }}</b> <span class="muted">من {{ r.counts.total }}</span></span>
        </div>
      </section>
    </div>
  </div>`,
};
