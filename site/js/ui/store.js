/* حالة الصفحة ودوال مشتركة بين كل الشاشات: التواريخ، الرسائل، الأسئلة، التنقل، وأخذ الحضور. */
const { reactive, nextTick } = Vue;
export const api = window.hadir;
export const ICONS = window.ICONS;

export const LOCALE = 'ar-IQ-u-nu-latn';
const two = (n) => String(n).padStart(2, '0');
const MINUTES = ['دقيقة', 'دقيقتان', 'دقائق', 'دقيقة', 'دقيقة'];
const HOURS = ['ساعة', 'ساعتان', 'ساعات', 'ساعة', 'ساعة'];
export const F = {
  date: (t) => new Date(t).toLocaleDateString(LOCALE, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
  // written here and not by the browser: its Arabic dates carry hidden marks that turn the day and the month around
  dateNum: (t) => `${F.dayMonth(t)}/${new Date(t).getFullYear()}`,
  dayMonth: (t) => `${two(new Date(t).getDate())}/${two(new Date(t).getMonth() + 1)}`,
  weekday: (t) => new Date(t).toLocaleDateString(LOCALE, { weekday: 'long' }),
  dateMid: (t) => new Date(t).toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' }),
  dateShort: (t) => new Date(t).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' }),
  day: (t) => new Date(t).getDate(),
  month: (t) => new Date(t).toLocaleDateString(LOCALE, { month: 'short' }),
  time: (t) => new Date(t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' }),
  timeSec: (t) => new Date(t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
  duration(ms) {
    const m = Math.max(0, Math.round(ms / 60000));
    if (m < 1) return 'أقل من دقيقة';
    if (m < 60) return F.count(m, MINUTES);
    return F.count(Math.floor(m / 60), HOURS) + (m % 60 ? ` و${F.count(m % 60, MINUTES)}` : '');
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
    if (d < 3600000) return `قبل ${F.count(Math.floor(d / 60000), ['دقيقة', 'دقيقتين', 'دقائق', 'دقيقة', 'دقيقة'])}`;
    if (days < 1) return `اليوم ${F.time(t)}`;
    if (days < 2) return `أمس ${F.time(t)}`;
    if (days < 7) return days === 2 ? 'قبل يومين' : `قبل ${days} أيام`;
    return F.dateShort(t);
  },
  /** عدد مع معدوده: "طالبان"، "5 طلاب"، "12 طالباً"، "100 طالب" */
  count(n, [one, two, few, many, hundred]) {
    if (n === 1) return one;
    if (n === 2) return two;
    const r = n % 100;
    return `${n} ${r >= 3 && r <= 10 ? few : r >= 11 ? many : hundred || one}`;
  },
  students: (n) => (n ? F.count(n, ['طالب واحد', 'طالبان', 'طلاب', 'طالباً', 'طالب']) : 'لا طلاب'),
  lectures: (n) => (n ? F.count(n, ['محاضرة واحدة', 'محاضرتان', 'محاضرات', 'محاضرة', 'محاضرة']) : 'لا محاضرات'),
  sections: (n) => (n ? F.count(n, ['شعبة واحدة', 'شعبتان', 'شعب', 'شعبة', 'شعبة']) : 'لا شعب'),
  teachers: (n) => (n ? F.count(n, ['أستاذ واحد', 'أستاذان', 'أساتذة', 'أستاذاً', 'أستاذ']) : 'لا أساتذة'),
  /** the mark before it keeps the sign after the number, also inside an Arabic sentence */
  pct: (v) => (v == null ? '—' : `\u200e${v}%`),
  /** The share of absences that decided the level of a student. */
  share: (stats) => (!stats.total ? null : stats.byExcuse ? stats.allAbsencePct : stats.absencePct),
  initials(name) {
    const parts = String(name || '').replace(/^(د|أ|م)\.\s*/, '').trim().split(/\s+/);
    return (parts[0] || '?').charAt(0) + (parts[1] ? parts[1].charAt(0) : '');
  },
};

export const STATUS = {
  present: { label: 'حاضر', short: '✓' },
  late: { label: 'متأخر', short: 'ت' },
  excused: { label: 'مجاز', short: 'م' },
  absent: { label: 'غائب', short: '✗' },
  pending: { label: 'بانتظار موافقتك', short: '؟' },
};
export const METHOD = { web: 'الموقع (إنترنت)', lan: 'شبكة القاعة', offline: 'بدون اتصال (أُرسل لاحقاً)', manual: 'يدوي', app: 'تطبيق الطالب' };
const levelLook = { none: ['b-none', 'minus'], ok: ['b-ok', 'check'], notice: ['b-notice', 'bell'], first: ['b-warn', 'alert'], final: ['b-final', 'alert'], fail: ['b-fail', 'xCircle'] };
export const LEVEL = Object.fromEntries(Object.entries(globalThis.HadirAbsence.LEVELS).map(([k, v]) => [k, { ...v, cls: levelLook[k][0], icon: levelLook[k][1] }]));
export const SHIFT = { morning: 'صباحي', evening: 'مسائي' };

// ================================================================ store
export const S = reactive({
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
  dept: { role: null, lists: [], members: [] },
  identity: {},
  here: null, // what the page on the screen says about itself: { title, up: { label, id } }
  print: null,
  demo: !!api.demo,
  tour: {}, // the steps of the demonstration already taken
});

let toastId = 0;
export function toast(text, kind = 'info', ms = 3800) {
  const id = ++toastId;
  S.toasts.push({ id, text, kind });
  setTimeout(() => { S.toasts = S.toasts.filter((t) => t.id !== id); }, ms);
}

// IPC can only carry plain data; Vue's reactive proxies must be copied first.
export const plain = (v) => (v === undefined ? undefined : v && typeof File !== 'undefined' && v.file instanceof File ? v : JSON.parse(JSON.stringify(v)));

export async function call(method, payload, opts = {}) {
  try {
    return await api.call(method, plain(payload));
  } catch (e) {
    if (!e.code && !/[\u0600-\u06FF]/.test(e.message || '')) {
      console.error(e);
      e.message = 'حدث خطأ غير متوقع، حاول مرة أخرى';
    }
    if (e.code === 'AUTH') leave();
    if (!opts.silent) toast(e.message, 'bad', 5000);
    throw e;
  }
}

export function ask({ title, message, okText = 'تأكيد', cancelText = 'إلغاء', danger = false }) {
  return new Promise((resolve) => { S.confirm = { title, message, okText, cancelText, danger, resolve }; });
}

// ---------------------------------------------------------------- where the user is, in the address of the page
const PARAMS = { section: ['id', 'tab'], session: ['id'], reports: ['kind', 'id'], dept: ['tab', 'id'], settings: ['tab'] };

export function routeHash({ name, params }) {
  const parts = [name];
  for (const k of PARAMS[name] || []) {
    if (!params[k]) break;
    parts.push(encodeURIComponent(params[k]));
  }
  return `#/${parts.join('/')}`;
}

export function parseHash(hash) {
  const [name, ...rest] = String(hash || '').replace(/^#\/?/, '').split('/').map((x) => { try { return decodeURIComponent(x); } catch { return ''; } });
  if (!['home', 'help', ...Object.keys(PARAMS)].includes(name)) return null;
  const params = {};
  (PARAMS[name] || []).forEach((k, i) => { if (rest[i]) params[k] = rest[i]; });
  return { name, params };
}

/** Open a page of the app; `replace`: without a step for the Back button (switching tabs). */
export function go(name, params = {}, { replace = false } = {}) {
  S.route = { name, params };
  S.menu = false;
  const hash = routeHash(S.route);
  if (location.hash === hash) return;
  if (replace) history.replaceState(null, '', hash);
  else {
    history.pushState(null, '', hash);
    nextTick(() => document.getElementById('main')?.scrollTo(0, 0));
  }
}
window.addEventListener('popstate', () => {
  const r = parseHash(location.hash);
  if (r && S.account) { S.route = r; S.menu = false; }
});

/** The page to begin with: the one in the address, or the first page of this account. */
export function startHere({ fresh = false } = {}) {
  const r = fresh ? null : parseHash(location.hash);
  if (r) S.route = r;
  else go(S.dept.role === 'head' && !S.sections.length ? 'dept' : 'home', {}, { replace: true });
}

/** Signed out: the next one to sign in does not land on this one's page. */
export function leave() {
  unprint();
  S.account = null;
  S.live = null;
  S.liveOpen = false;
  S.route = { name: 'home', params: {} };
  S.dept = { role: null, lists: [], members: [] };
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}

let unprint = () => {};
/** Print a document of ui/print.js; the printer sees nothing else of the page. */
export async function print(kind, data, { landscape = false } = {}) {
  unprint();
  S.print = { kind, data, landscape };
  await nextTick();
  await Promise.all([...document.querySelectorAll('#print img')].map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; }))));
  const size = document.createElement('style');
  const wall = kind === 'student' || kind === 'teacher'; // one sheet to hang up: no page number
  size.textContent = `@page { size: A4 ${landscape ? 'landscape' : 'portrait'};${wall ? ' @bottom-center { content: none; }' : ''} }`;
  document.head.append(size);
  document.body.classList.add('printing');
  const title = document.title;
  if (data.fileName) document.title = data.fileName; // the name of the PDF file
  window.print();
  // Phones say "afterprint" before their print window has read the page, and read it again when the paper is changed there.
  // So the document (names, codes) leaves the page when the page is used again.
  const events = ['pointerdown', 'keydown'];
  const over = () => {
    events.forEach((e) => window.removeEventListener(e, over, true));
    unprint = () => {};
    document.body.classList.remove('printing');
    size.remove();
    document.title = title;
    S.print = null;
  };
  unprint = over;
  events.forEach((e) => window.addEventListener(e, over, true));
}

export function applyState(s) {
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
  S.dept = s.dept || S.dept;
  S.identity = s.identity || {};
  S.dataDir = s.dataDir;
  if (!S.live) S.liveOpen = false;
}

export async function refreshSections() {
  S.sections = await call('sections:list', {}, { silent: true }).catch(() => S.sections);
}

/** An answer of the data layer about the department; the head of the documents comes with it. */
export function setDept(d) {
  S.dept = d;
  if (d.identity) S.identity = d.identity;
}

export async function refreshServer() {
  S.server = await call('server:info', {}, { silent: true }).catch(() => S.server);
}

export async function startLive(sectionId) {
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

export async function resumeLive(sessionId) {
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

export function debounce(fn, ms) {
  let t = null;
  return function (...args) {
    clearTimeout(t);
    t = setTimeout(() => fn.apply(this, args), ms);
  };
}

// ---------------------------------------------------------------- connection state (sidebar pill, settings, help)
export function syncSummary(sv) {
  if (S.demo) return { cls: '', text: 'وضع التجربة · بلا خادم' };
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
api.on('dept:changed', debounce((d) => { setDept(d); refreshSections(); S.recordTick++; }, 60));
api.on('auth:lost', () => {
  leave();
  toast('انتهت الجلسة، سجّل الدخول مجدداً', 'bad', 6000);
});

export const siteOffline = () => !!(S.server && S.server.mode === 'cloud' && S.server.online === false);
