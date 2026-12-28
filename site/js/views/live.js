/* شاشة أخذ الحضور والرمز المتغير، وملخص المحاضرة بعد إنهائها. */
import { F, S, toast, call, ask, go, refreshSections } from '../ui/store.js';
import { searchKey } from '../core/arabic.js';

export const LiveView = {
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
      const q = searchKey(this.q);
      return S.live.students.filter((s) => {
        const st = s.record ? s.record.status : 'absent';
        if (this.filter === 'present' && st !== 'present' && st !== 'late') return false;
        if (this.filter === 'absent' && (st === 'present' || st === 'late')) return false;
        return !q || searchKey(s.name).includes(q) || searchKey(s.studentNo).includes(q);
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
    this.onKey = (e) => { if (e.key === 'Escape' && !this.fs && !S.confirm) S.liveOpen = false; };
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
  <div class="live" role="region" aria-label="أخذ الحضور">
    <div class="live-top">
      <button class="btn icon" title="تصغير (Esc)" aria-label="تصغير الشاشة، ويستمر أخذ الحضور" @click="S.liveOpen = false"><ic name="chevronRight"/></button>
      <div class="grow">
        <h2>{{ S.account.subject }}، {{ live.section.label }}</h2>
        <div class="sub">{{ [live.section.stage, S.account.displayName].filter(Boolean).join(' · ') }} · بدأ {{ F.time(live.session.startedAt) }}</div>
      </div>
      <span class="net-badge" v-if="offline" title="التسجيلات تُحفظ في هواتف الطلاب وتصل عند عودة الاتصال"><ic name="wifiOff"/> بدون إنترنت</span>
      <span class="timer" role="timer" aria-label="الوقت منذ البدء">{{ elapsed }}</span>
      <div class="live-do">
      <button class="btn" @click="presentMode = !presentMode"><ic :name="presentMode ? 'list' : 'eye'"/> {{ presentMode ? 'إظهار القائمة' : 'وضع العرض' }}</button>
      <button class="btn wide-only" @click="projector"><ic name="monitor"/> {{ live.projectorOpen ? 'إغلاق شاشة العرض' : 'شاشة العرض' }}</button>
      <button class="btn icon wide-only" title="ملء الشاشة (F11)" aria-label="ملء الشاشة" @click="fullscreen"><ic name="maximize"/></button>
      <button class="btn" @click="pause"><ic :name="paused ? 'play' : 'pause'"/> {{ paused ? 'استئناف' : 'إيقاف مؤقت' }}</button>
      <button class="btn end" @click="end"><ic name="stop"/> إنهاء الحضور</button>
      </div>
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
        <div class="big-counter" v-if="presentMode"><b class="num">{{ present }}</b><span class="num">حاضر من {{ counts.total }}</span></div>
      </div>

      <div class="side-panel" v-if="!presentMode">
        <div class="card counter">
          <div class="ring" role="img" :aria-label="'نسبة الحضور الآن ' + pct + '%'">
            <svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="42" fill="none" stroke="#e3eae8" stroke-width="10"/><circle cx="50" cy="50" r="42" fill="none" stroke="#0d9488" stroke-width="10" stroke-linecap="round" :stroke-dasharray="ringDash" style="transition:stroke-dasharray .5s"/></svg>
            <span class="num">{{ F.pct(pct) }}</span>
          </div>
          <div class="grow">
            <div class="muted" style="font-weight:700">الحاضرون</div>
            <div class="big num" aria-live="polite">{{ present }} <small>من {{ counts.total }}</small></div>
            <div class="muted small">غائب {{ counts.absent }}<template v-if="counts.late"> · متأخر {{ counts.late }}</template><template v-if="counts.pending"> · معلّق {{ counts.pending }}</template></div>
          </div>
        </div>

        <div class="pending-box" v-if="pending.length">
          <div class="row" style="gap:8px"><h3 class="grow"><ic name="hourglass"/> تسجيلات تحتاج موافقتك ({{ pending.length }})</h3><button class="btn ok sm" v-if="pending.length > 1" @click="approveAll"><ic name="check"/> قبول الكل</button></div>
          <p class="muted small" v-if="sameIp >= 3">عدة هواتف ظهرت بعنوان شبكة واحد: غالباً راوتر القاعة يخفي عناوين الهواتف. إذا تكرر ذلك أوقف خيار «طالب واحد لكل جهاز في شبكة القاعة» من الإعدادات.</p>
          <div class="pending-row" v-for="s in pending" :key="s.id">
            <div class="grow"><b>{{ s.name }}</b><div class="muted small">{{ s.record.reason }}</div></div>
            <button class="btn ok sm icon" title="قبول" :aria-label="'قبول ' + s.name" @click="review(s, true)"><ic name="check"/></button>
            <button class="btn sm icon danger-ghost" title="رفض" :aria-label="'رفض ' + s.name" @click="review(s, false)"><ic name="x"/></button>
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
            <div class="pills" role="group" aria-label="تصفية القائمة">
              <button v-for="f in [['all', 'الكل'], ['present', 'الحاضرون'], ['absent', 'لم يسجّلوا']]" :key="f[0]" :class="{ on: filter === f[0] }" :aria-pressed="filter === f[0] ? 'true' : 'false'" @click="filter = f[0]">{{ f[1] }}</button>
            </div>
            <input class="input slim search" type="search" style="flex:1;min-width:120px" v-model="q" placeholder="بحث" aria-label="بحث في القائمة">
          </div>
          <div class="roster-list">
            <div v-if="!live.students.length" class="empty small">لا توجد أسماء في هذه الشعبة، ولن يُقبل تسجيل أي طالب حتى تضيف القائمة.</div>
            <button v-for="s in list" :key="s.id" type="button" class="r-item" :class="[statusOf(s), { flash: S.flash[s.id] }]" @click="toggle(s)" :title="'اضغط لتسجيله ' + (statusOf(s) === 'present' ? 'غائباً' : 'حاضراً') + ' يدوياً'" :aria-pressed="['present', 'late'].includes(statusOf(s)) ? 'true' : 'false'">
              <span class="tick"><ic :name="statusOf(s) === 'pending' ? 'hourglass' : 'check'"/></span>
              <span class="grow">{{ s.name }}</span>
              <span class="muted small" v-if="s.record && s.record.method === 'manual'">يدوي</span>
              <span class="muted small num" v-if="s.record && s.record.at">{{ F.time(s.record.at) }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>`,
};

export const SummaryModal = {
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
    <dl class="figures" style="margin-bottom:16px">
      <div><dt>حاضر</dt><dd class="text-ok">{{ d.counts.present + d.counts.late }}</dd></div>
      <div><dt>غائب</dt><dd class="text-bad">{{ d.counts.absent }}</dd></div>
      <div v-if="d.counts.pending"><dt>بانتظار موافقتك</dt><dd>{{ d.counts.pending }}</dd></div>
      <div><dt>كل الشعبة</dt><dd>{{ d.counts.total }}</dd></div>
    </dl>
    <template v-if="absent.length">
      <h3 class="label">الغائبون</h3>
      <div class="preview-list mt-8" style="max-height:240px" tabindex="0" role="region" aria-label="الغائبون">
        <div v-for="(s, i) in absent" :key="s.id"><span class="n num">{{ i + 1 }}</span>{{ s.name }}</div>
      </div>
    </template>
    <p v-else-if="d.counts.total && !d.counts.pending" class="text-ok"><b>حضر كل الطلاب.</b></p>
    <template #foot>
      <button class="btn primary" @click="details">عرض وتعديل</button>
      <button class="btn" @click="exportX"><ic name="sheet"/> Excel</button>
      <button class="btn" @click="close">إغلاق</button>
    </template>
  </modal>`,
};
