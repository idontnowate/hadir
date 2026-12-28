/* إطار الصفحة: القائمة الجانبية والعنوان. */
import { S, F, api, call, ask, go, leave, refreshServer, syncSummary } from '../ui/store.js';
import { HomeView } from './home.js';
import { SectionView, SessionView } from './section.js';
import { ReportsView } from './reports.js';
import { DeptView } from './dept.js';
import { SettingsView } from './settings.js';
import { HelpView } from './help.js';
import { LiveView, SummaryModal } from './live.js';

const ROUTES = { home: HomeView, section: SectionView, session: SessionView, reports: ReportsView, dept: DeptView, settings: SettingsView, help: HelpView };
const TITLES = { home: 'الرئيسية', reports: 'التقارير', dept: 'القسم', settings: 'الإعدادات', help: 'المساعدة وطريقة الاتصال', session: 'المحاضرة' };

export const Shell = {
  components: { LiveView, SummaryModal },
  computed: {
    groups() {
      return [
        { id: 'morning', title: 'الصباحي', icon: 'sun', list: S.sections.filter((s) => s.shift === 'morning') },
        { id: 'evening', title: 'المسائي', icon: 'moon', list: S.sections.filter((s) => s.shift === 'evening') },
      ].filter((g) => g.list.length);
    },
    section() { return S.route.name === 'section' ? S.sections.find((x) => x.id === S.route.params.id) : null; },
    view() { return ROUTES[S.route.name] || HomeView; },
    viewKey() { return `${S.route.name}:${['section', 'session'].includes(S.route.name) ? S.route.params.id : ''}`; },
    title() { return this.section ? [this.section.stage, `شعبة ${this.section.name}`].filter(Boolean).join('، ') : S.here && S.here.title ? S.here.title : S.route.name === 'section' ? 'الشعبة' : S.route.name === 'dept' && S.dept.info && S.dept.info.department ? S.dept.info.department : TITLES[S.route.name] || ''; },
    /** A section and a lecture carry their title in their own head: above it stands only the way back. */
    inner() { return ['section', 'session'].includes(S.route.name); },
    up() { return this.section ? { label: SHIFT_TITLE[this.section.shift] } : S.here && S.here.up; },
    serverState() { return syncSummary(S.server); },
  },
  watch: { viewKey() { S.here = null; }, title: { immediate: true, handler(t) { document.title = `${t} - حاضر`; } } },
  mounted() { this.timer = setInterval(refreshServer, 15000); },
  beforeUnmount() { clearInterval(this.timer); document.title = 'حاضر - نظام تسجيل الحضور'; },
  methods: {
    isActive(name, id) { return S.route.name === name && (!id || S.route.params.id === id); },
    async logout() {
      if (S.demo) return api.demo.exit();
      if (S.live && !(await ask({ title: 'تسجيل الخروج', message: 'يوجد أخذ حضور جارٍ، سيتم إنهاؤه وحفظه. متابعة؟', okText: 'خروج' }))) return;
      await call('auth:logout');
      leave();
    },
    demo(what) { api.demo[what](); },
  },
  template: `
  <a class="skip" href="#main" @click.prevent="$refs.main.focus()">الانتقال إلى المحتوى</a>
  <aside class="demo-bar" v-if="S.demo" aria-label="وضع التجربة"><span>وضع التجربة<span class="long">: أسماء خيالية، ولا يُرسل شيء إلى الإنترنت</span></span>
    <a href="s/?demo" target="_blank" rel="opener">صفحة الطالب</a><button @click="demo('restart')">من جديد</button><button @click="demo('exit')">خروج</button></aside>
  <div class="shell" :class="{ demo: S.demo }">
    <aside class="sidebar" :class="{ open: S.menu }" aria-label="القائمة">
      <div class="brand"><img src="assets/logo.svg" alt=""><div><b>حاضر</b><small>نظام تسجيل الحضور</small></div></div>
      <div class="who"><b>{{ S.account.displayName }}</b><small>{{ S.account.subject }}</small><small v-if="S.identity.department">{{ S.identity.department }}</small></div>
      <nav class="nav" aria-label="الصفحات">
        <button class="nav-item" :class="{ active: isActive('home') }" :aria-current="isActive('home') ? 'page' : null" @click="go('home')"><ic name="dashboard"/> الرئيسية</button>
        <template v-for="g in groups" :key="g.id">
          <div class="nav-group" :class="g.id"><ic :name="g.icon"/> {{ g.title }}</div>
          <div class="nav-sub">
            <button v-for="s in g.list" :key="s.id" class="nav-item" :class="{ active: isActive('section', s.id) }" :aria-current="isActive('section', s.id) ? 'page' : null" @click="go('section', { id: s.id })">
              شعبة {{ s.name }}
              <span v-if="s.summary.live" class="live-dot" title="أخذ الحضور جارٍ"></span><span v-else class="count num" :title="F.students(s.summary.students)">{{ s.summary.students }}</span>
            </button>
          </div>
        </template>
        <hr>
        <button class="nav-item" v-if="S.dept.available !== false" :class="{ active: isActive('dept') }" :aria-current="isActive('dept') ? 'page' : null" @click="go('dept')"><ic name="dept"/> القسم <span class="dot-new num" v-if="S.dept.waiting" :title="'طلبات انضمام: ' + S.dept.waiting">{{ S.dept.waiting }}</span></button>
        <button class="nav-item" :class="{ active: isActive('reports') }" :aria-current="isActive('reports') ? 'page' : null" @click="go('reports')"><ic name="printer"/> التقارير</button>
        <button class="nav-item" :class="{ active: isActive('settings') }" :aria-current="isActive('settings') ? 'page' : null" @click="go('settings')"><ic name="settings"/> الإعدادات</button>
        <button class="nav-item" :class="{ active: isActive('help') }" :aria-current="isActive('help') ? 'page' : null" @click="go('help')"><ic name="help"/> المساعدة</button>
      </nav>
      <div class="sidebar-foot">
        <button class="nav-item sync" :class="serverState.cls" @click="go('settings', { tab: 'network' })"><span class="led"></span><span class="grow">{{ serverState.text }}</span></button>
        <button class="nav-item" @click="logout"><ic name="logout"/> {{ S.demo ? 'الخروج من التجربة' : 'تسجيل الخروج' }}</button>
      </div>
    </aside>
    <div class="drawer-backdrop" v-if="S.menu" @click="S.menu = false"></div>
    <div class="main">
      <header class="topbar">
        <button class="btn icon menu-btn" aria-label="القائمة" @click="S.menu = true"><ic name="menu"/></button>
        <div class="grow">
          <nav class="crumbs" v-if="inner" aria-label="المسار"><button @click="go('home')">الرئيسية</button><template v-if="up"><ic name="chevronLeft"/><button v-if="up.id" @click="go('section', { id: up.id, tab: 'sessions' })">{{ up.label }}</button><span v-else>{{ up.label }}</span></template><ic name="chevronLeft"/><span aria-hidden="true">{{ title }}</span></nav>
          <h1 :class="{ inner }">{{ title }}</h1>
        </div>
        <button v-if="S.live" class="btn primary live-btn" @click="S.liveOpen = true"><span class="live-dot"></span> <span>أخذ الحضور جارٍ: {{ S.live.section.label }}</span></button>
      </header>
      <main class="content" id="main" ref="main" tabindex="-1"><div class="content-inner">
        <component :is="view" :key="viewKey" v-bind="S.route.params"/>
      </div></main>
    </div>
  </div>
  <live-view v-if="S.live && S.liveOpen"/>
  <summary-modal v-if="S.summary"/>`,
};
const SHIFT_TITLE = { morning: 'الصباحي', evening: 'المسائي' };
