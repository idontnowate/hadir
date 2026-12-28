/*
 * واجهة البيانات لصفحة الأستاذ: نفس أوامر النسخة السابقة لكنها تعمل داخل المتصفح.
 * البيانات تُحفظ على الجهاز وتُزامن مع الخادم، والرمز المتغير وقرار قبول مسح الطلاب يتمّان هنا.
 */
import { TeacherData, LEVELS, sanitizeInst, percentsOf } from './core/model.js';
import { Evaluator } from './core/evaluator.js';
import { stepAt, stepStart, tokenFor, buildUrl } from './core/tokens.js';
import { examKey } from './core/arabic.js';
import { AppError, sectionLabel, toInt, randomId, fileSafe, today, sleep, cleanText } from './core/util.js';
import { Remote, ERRORS, isOffline } from './remote.js';
import { Syncer } from './sync.js';
import { Department } from './dept.js';
import { inMemory } from './idb.js';
import { sessionId as demoSessionId } from './demo-data.js';
import { lectureRows, byWeek, mergeOfficial, listDiff, splitBySection } from './core/dept.js';
import { qrSvg } from './qr.js';
import * as xlsx from './xlsx.js';

const CFG = self.HADIR_CONFIG || {};
const MODE = CFG.local ? 'local' : 'cloud';
const VERSION = '3.0.0';
const SCHEMA = 4; // the version of hadir.sql (and server.py) this page needs, as told by the function `time`
/** The demonstration: an invented department, with a server inside the page (demo.js). Nothing is sent, and this device keeps nothing. */
const DEMO = /[?&]demo(?=[&=]|$)/.test(location.search);
const demoServer = () => import('./demo.js');
const demo = DEMO ? { id: MODE, kind: 'demo', online: true, rpc: async (fn, p) => (await demoServer()).rpc(fn, p) } : null;
if (DEMO) inMemory();
const cloud = demo ? (MODE === 'cloud' ? demo : null) 
  : CFG.server ? new Remote({ id: 'cloud', kind: 'server', url: new URL('.', location.href).href }) // the site on a server of the university (server.py --public)
  : CFG.supabaseUrl && CFG.supabaseKey ? new Remote({ id: 'cloud', kind: 'cloud', url: CFG.supabaseUrl, key: CFG.supabaseKey }) : null;
const local = MODE === 'local' ? demo || new Remote({ id: 'local', kind: 'local', url: location.origin }) : null;
const primary = MODE === 'local' ? local : cloud;

const LS = { session: 'hadir.session', offset: 'hadir.offset', host: 'hadir.host', last: 'hadir.lastUser' };
const box = new Map(); // instead of localStorage in the demonstration
function lsGet(k, d = null) {
  if (DEMO) return box.has(k) ? box.get(k) : d;
  try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; }
}
function lsSet(k, v) {
  if (DEMO) return void box.set(k, v);
  try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ }
}

let offset = Number(lsGet(LS.offset, 0)) || 0; // server clock minus this device's clock
const clock = () => Date.now() + offset;

let session = null; // { account, tokens: { local?, cloud? } }
let td = null;
let syncer = null;
let evaluator = null;
let dept = null;
let deptTimer = null;
let ticker = null;
let lastQr = null;
let inboxTimer = null;
let inboxBusy = null;
let netInfo = null;
let netTimer = null;
let clockTimer = null;
let projectorWin = null;
let projectorWatch = null;
let pendingRestore = null;
let schema = null; // of the server; null: not asked yet
let ready = false; // the teacher's data is on this device
const listeners = new Map();
const channel = 'BroadcastChannel' in self ? new BroadcastChannel(DEMO ? 'hadir-projector-demo' : 'hadir-projector') : null;

function emit(event, data) {
  for (const cb of listeners.get(event) || []) {
    try { cb(data); } catch (e) { console.error(e); }
  }
  if (event === 'qr:update' || event === 'live:record' || event === 'live:changed') postProjector();
}

const need = (cond, code, msg) => { if (!cond) throw new AppError(code, msg); };

// ------------------------------------------------------------------ views (same shapes as the desktop app)
function account() {
  const a = session.account;
  return { ...a, displayName: td.d.profile.displayName || a.displayName, subject: td.d.profile.subject || a.subject };
}

function publicSession(s) {
  if (!s) return null;
  const { secret, ...rest } = s;
  return rest;
}

function studentRow(st, stats) {
  return {
    id: st.id,
    name: st.name,
    studentNo: st.studentNo,
    phone: st.phone || '',
    notes: st.notes,
    sectionId: st.sectionId,
    code: st.code || '',
    createdAt: st.createdAt,
    stats: stats ? stats[st.id] : undefined,
  };
}

/** The students who still need their personal code: those added after the codes of the section were last handed out. */
function withoutCode(sec) {
  return td.studentsOf(sec.id).filter((st) => examKey(st.studentNo) && (!sec.codesAt || st.createdAt > sec.codesAt));
}

function sectionWithSummary(sec) {
  return { ...sec, label: sectionLabel(sec), summary: td.sectionSummary(sec.id), codesDue: withoutCode(sec).length, rules: td.rulesOf(sec), listDue: listDue(sec) };
}

// ------------------------------------------------------------------ department
const officialList = (id) => (dept && dept.member && id ? dept.groups().find((g) => g.id === id) || null : null);

/** How many students differ from the official list the section was taken from, since the teacher last looked at it. */
function listDue(sec) {
  const g = officialList(sec.grp);
  return g && g.rev !== sec.grpRev ? listDiff(g, td.studentsOf(sec.id)).total : 0;
}

/** The names on the reports: those of the department over those the teacher wrote. */
function identity() {
  const { rules, ...info } = (dept && dept.info) || {};
  return sanitizeInst(info, td.settings.inst);
}

function deptView() {
  const me = dept && dept.me;
  const out = { role: me ? me.role : null, identity: identity(), available: schema === null || schema >= 4, pulledAt: dept ? dept.pulledAt : 0, checkedAt: dept ? dept.checkedAt : 0, error: dept ? dept.error : null, lists: [] };
  if (!me) return out;
  const { info, lists, members, ...rest } = me;
  return { ...out, ...rest, info: info || {}, members: members || [], waiting: (members || []).filter((m) => m.role === 'pending').length,
    lists: dept.member ? dept.groups().map(({ students, ...g }) => ({ ...g, count: (students || []).length, label: sectionLabel(g), used: td.d.sections.find((s) => s.grp === g.id)?.id || null })) : [] };
}

function onDeptChange() {
  if (!td || !dept) return;
  td.deptRules = dept.rules;
  emit('dept:changed', deptView());
}

/** A function of the department on the server; the answer is what this account sees of its department now. */
async function deptRpc(fn, params) {
  need(dept, 'AUTH', ERRORS.AUTH);
  const r = await dept.rpc(fn, params);
  await dept.accept(r.dept || null);
  if (dept.member) dept.refresh();
  return deptView();
}

const deptInfo = (p) => ({ ...sanitizeInst(p), ...(p.rules ? { rules: percentsOf(p.rules) } : {}) });

function needHead() {
  need(dept && dept.isHead, 'NOT_HEAD', ERRORS.NOT_HEAD);
}

/** The section register: lectures and the mark of every student in each of them. */
function sectionReport(data, sec, who) {
  const sessions = data.sessionsOf(sec.id).filter((s) => s.status === 'closed').sort((a, b) => a.startedAt - b.startedAt);
  const stats = data.studentStats(sec.id);
  return {
    ...who,
    identity: identity(),
    section: { ...sec, label: sectionLabel(sec), summary: data.sectionSummary(sec.id) },
    rules: data.rulesOf(sec),
    sessions: sessions.map((s) => ({ id: s.id, startedAt: s.startedAt, endedAt: s.endedAt, note: s.note || '', counts: data.sessionCounts(s) })),
    students: data.studentsOf(sec.id).map((st) => ({
      ...studentRow(st, stats),
      marks: Object.fromEntries(sessions.map((s) => [s.id, data.markOf(s, st)])),
    })),
  };
}

function sessionView(ses) {
  return {
    session: publicSession(ses),
    section: sectionWithSummary(td.getSection(ses.sectionId)),
    counts: td.sessionCounts(ses),
    students: td.studentsOf(ses.sectionId).map((st) => ({ ...studentRow(st), record: td.getRecord(ses.id, st.id), counted: td.markOf(ses, st) !== null })),
  };
}

function liveView() {
  if (!td) return null;
  const ses = td.liveSession();
  if (!ses || !td.getSection(ses.sectionId)) return null;
  return { ...sessionView(ses), qr: lastQr && lastQr.sessionId === ses.id ? lastQr : null, projectorOpen: projectorOpen() };
}

function lanTarget() {
  const ips = (netInfo && netInfo.ips) || [];
  const pref = lsGet(LS.host);
  const host = ips.includes(pref) ? pref : ips[0];
  return host ? { host, port: netInfo.port } : null;
}

function studentBase() {
  if (MODE === 'cloud') {
    const u = new URL('s/', location.href);
    return { url: u.origin + u.pathname, label: (u.host + u.pathname).replace(/\/$/, '') };
  }
  const t = lanTarget();
  return t ? { url: `http://${t.host}:${t.port}/s/`, label: `${t.host}:${t.port}/s`, host: t.host, port: t.port } : null;
}

function serverInfo() {
  const st = syncer ? syncer.status() : {};
  const t = MODE === 'local' ? lanTarget() : null;
  const ips = (netInfo && netInfo.ips) || [];
  const base = studentBase();
  return {
    mode: MODE,
    version: VERSION,
    cloudConfigured: !!cloud,
    cloudLinked: !!(session && session.tokens && session.tokens.cloud),
    outdated: schema !== null && schema < SCHEMA,
    sync: st,
    online: primary ? primary.online !== false : false,
    siteUrl: MODE === 'cloud' ? new URL('./', location.href).href : null,
    studentUrl: base ? base.url : null,
    // local network (local mode)
    running: MODE === 'local' ? !!netInfo : true,
    primary: t ? t.host : null,
    port: t ? t.port : null,
    alts: ips.filter((ip) => !t || ip !== t.host),
    hosts: ips.map((address) => ({ address, name: '' })),
    preferredHost: lsGet(LS.host),
  };
}

function bootstrap() {
  if (!session || !td) return { account: null, setup: primary ? null : 'NOT_CONFIGURED', mode: MODE };
  return {
    account: account(),
    settings: td.settings,
    sections: td.listSections().map(sectionWithSummary),
    server: serverInfo(),
    live: liveView(),
    dept: deptView(),
    identity: identity(),
    version: VERSION,
    dataDir: '',
    mode: MODE,
  };
}

// ------------------------------------------------------------------ rotating QR
function makeQr(ses) {
  const now = clock();
  const step = stepAt(ses, now);
  const base = { sessionId: ses.id, step, stepStartsAt: stepStart(ses, step), rotateMs: ses.rotateMs, serverNow: now, paused: !!ses.paused };
  if (ses.paused) return base;
  const target = studentBase();
  if (!target) return { ...base, error: 'network' };
  const url = buildUrl(target.url, session.account.code, ses.id, step, tokenFor(ses, step));
  return { ...base, url, svg: qrSvg(url), host: target.label, port: '', label: target.label, mode: MODE };
}

function stopTicker() {
  if (ticker) clearTimeout(ticker);
  ticker = null;
}

function startTicker() {
  stopTicker();
  const tick = () => {
    ticker = null;
    const ses = td ? td.liveSession() : null;
    if (!ses) {
      lastQr = null;
      return;
    }
    try {
      lastQr = makeQr(ses);
      emit('qr:update', lastQr);
    } catch (e) {
      console.error('qr', e);
    }
    const next = stepStart(ses, stepAt(ses, clock()) + 1);
    ticker = setTimeout(tick, Math.max(40, next - clock() + 15));
  };
  tick();
}

function endLive() {
  if (!td) return null;
  const ses = td.liveSession();
  if (!ses) return null;
  td.endSession(ses.id, clock());
  syncer.commit();
  stopTicker();
  lastQr = null;
  emit('live:changed', { live: false, sessionId: ses.id });
  return ses;
}

function onRecord(evt) {
  const ses = td.getSession(evt.sessionId);
  const st = td.getStudent(evt.studentId);
  emit('live:record', {
    sessionId: evt.sessionId,
    studentId: evt.studentId,
    record: evt.record,
    student: st ? { id: st.id, name: st.name } : null,
    counts: ses ? td.sessionCounts(ses) : null,
  });
}

// ------------------------------------------------------------------ projector window
function projectorOpen() {
  return !!(projectorWin && !projectorWin.closed);
}

function postProjector() {
  if (!channel || !td) return;
  const live = td.liveSession();
  const c = live ? td.sessionCounts(live) : null;
  channel.postMessage({
    type: 'state',
    live: !!live,
    qr: live && lastQr && lastQr.sessionId === live.id ? lastQr : null,
    title: live ? td.d.profile.subject || 'أخذ الحضور' : 'لا يوجد أخذ حضور الآن',
    sub: live ? [sectionLabel(td.getSection(live.sectionId)), td.d.profile.displayName].filter(Boolean).join(' · ') : '',
    present: c ? c.present + c.late : 0,
    total: c ? c.total : 0,
    mode: MODE,
  });
}
if (channel) channel.onmessage = (e) => { if (e.data && e.data.type === 'hello') postProjector(); };

function openProjector() {
  if (projectorOpen()) {
    projectorWin.focus();
    return;
  }
  projectorWin = window.open(DEMO ? 'projector.html?demo' : 'projector.html', DEMO ? 'hadir-projector-demo' : 'hadir-projector', 'popup=yes,width=1200,height=800');
  if (!projectorWin) throw new AppError('POPUP', 'المتصفح منع فتح شاشة العرض. اسمح بالنوافذ المنبثقة لهذا الموقع ثم حاول مرة أخرى');
  clearInterval(projectorWatch);
  projectorWatch = setInterval(() => {
    if (!projectorOpen()) {
      clearInterval(projectorWatch);
      emit('live:changed', { projector: false });
    }
  }, 1000);
  emit('live:changed', { projector: true });
}

// ------------------------------------------------------------------ inbox: students' scans waiting for a decision
function inboxRemotes() {
  const out = [];
  if (primary && session && session.tokens[primary.id]) out.push(primary);
  if (cloud && cloud !== primary && session && session.tokens.cloud) out.push(cloud);
  return out;
}

// Scans for a lecture this device does not know yet (started on another device of the teacher and
// not synced here) wait up to 10 minutes. They are left out of the next requests so they never hold up the rest.
const deferred = new Map(); // remote id -> Map(scan id -> first seen)
let deferredReset = 0;

async function drainInbox(r) {
  const token = session.tokens[r.id];
  if (Date.now() - deferredReset > 30_000) {
    deferred.clear();
    deferredReset = Date.now();
  }
  if (!deferred.has(r.id)) deferred.set(r.id, new Map());
  const waiting = deferred.get(r.id);
  const skip = [...waiting.keys()].slice(-1500);
  const res = await r.rpc('inbox', { p_token: token, p_limit: 200, p_skip: skip.length ? skip : null }, { timeout: 12000 });
  const items = res.items || [];
  if (!items.length || !td) return 0;
  const results = [];
  for (const it of items) {
    if (!td.getSession(it.sid) && clock() - it.receivedAt < 10 * 60_000) {
      waiting.set(it.id, Date.now());
      continue;
    }
    let result;
    try {
      result = evaluator.handle(it);
    } catch (e) {
      console.error('evaluate', e);
      result = { ok: false, code: 'INTERNAL', message: 'حدث خطأ أثناء التسجيل، امسح الرمز مرة أخرى' };
    }
    results.push({ id: it.id, result });
  }
  syncer.commit();
  if (results.length) await r.rpc('resolve', { p_token: token, p_results: results });
  return results.length;
}

function pollInbox() {
  if (inboxBusy) return inboxBusy;
  inboxBusy = (async () => {
    let n = 0;
    for (const r of inboxRemotes()) {
      try {
        n += await drainInbox(r);
      } catch (e) {
        if (e.code === 'AUTH') onAuthError(r.id);
        else if (!isOffline(e)) console.error('inbox', e);
      }
    }
    return n;
  })().finally(() => { inboxBusy = null; });
  return inboxBusy;
}

function scheduleInbox(ms) {
  clearTimeout(inboxTimer);
  inboxTimer = setTimeout(async () => {
    if (!td) return;
    const n = await pollInbox().catch(() => 0);
    if (!td) return;
    const live = td.liveSession();
    // no connection: ask less often; the 'online' event asks again at once
    const offline = navigator.onLine === false || inboxRemotes().every((r) => r.online === false);
    scheduleInbox(live ? (n ? 250 : offline ? 3000 : 1000) : document.hidden ? 30000 : 10000);
  }, ms);
}

// ------------------------------------------------------------------ clock, network, sync callbacks
async function syncClock() {
  if (!primary) return;
  try {
    const t0 = Date.now();
    const r = await primary.rpc('time', {}, { timeout: 6000 });
    const t1 = Date.now();
    schema = Number(r.schema) || 1;
    if (t1 - t0 < 4000 && Number.isFinite(r.now)) {
      offset = Math.round(r.now - (t0 + t1) / 2);
      lsSet(LS.offset, offset);
    }
  } catch { /* keep the last known offset */ }
}

async function refreshNet() {
  if (MODE !== 'local') return null;
  try {
    const r = await fetch('api/info', { cache: 'no-store' });
    netInfo = await r.json();
  } catch {
    netInfo = null;
  }
  return netInfo;
}

function onRemoteChange(keys) {
  // students added by a page of an older version have no personal code yet
  if (ready && keys.some((k) => k.startsWith('stu:')) && td.ensureCodes()) syncer.commit();
  // a lecture from another device arrived: scans waiting for it can be decided now
  if (keys.some((k) => k.startsWith('ses:'))) deferred.clear();
  const wasLive = lastQr ? lastQr.sessionId : null;
  const live = td.liveSession();
  if (live && !ticker) startTicker();
  if (!live && ticker) {
    stopTicker();
    lastQr = null;
  }
  if ((live ? live.id : null) !== wasLive || keys.some((k) => live && k === `ses:${live.id}`)) {
    emit('live:sync', liveView());
  }
  emit('data:changed', { keys });
}

function onStatus() {
  emit('sync:status', serverInfo());
}

function onAuthError(id) {
  if (!session) return;
  if (primary && id === primary.id) {
    const acc = session.account;
    closeAccount();
    setSession(null);
    emit('auth:lost', { username: acc.username });
    return;
  }
  delete session.tokens[id];
  setSession(session);
  if (syncer) syncer.removeRemote(id);
  connectDept();
  onStatus();
}

/** The department lives where all its teachers are: on the website, or on the university's own server. */
function connectDept() {
  const r = cloud && session.tokens.cloud ? cloud : primary;
  if (dept && r) dept.connect(r, session.tokens[r.id]);
}

// ------------------------------------------------------------------ account lifecycle
function setSession(s) {
  session = s;
  lsSet(LS.session, s ? { account: s.account, tokens: s.tokens } : null);
}

function closeAccount() {
  stopTicker();
  clearTimeout(inboxTimer);
  clearInterval(netTimer);
  clearInterval(clockTimer);
  clearInterval(deptTimer);
  if (syncer) syncer.close();
  if (dept) dept.close();
  dept = null;
  ready = false;
  td = null;
  syncer = null;
  evaluator = null;
  lastQr = null;
}

async function openAccount(acc) {
  closeAccount();
  const t = new TeacherData({ clock, codeKey: acc.id });
  const s = new Syncer({ td: t, accountId: acc.id, onRemoteChange, onStatus, onAuthError });
  await s.open();
  td = t;
  syncer = s;
  evaluator = new Evaluator({ td, onRecord });
  dept = new Department({ accountId: acc.id, clock, onChange: onDeptChange, onAuthError });
  await dept.open().catch((e) => console.error('department', e));
  td.deptRules = dept.rules;
  connectDept();
  for (const r of [primary, cloud]) if (r && session.tokens[r.id]) syncer.addRemote(r, session.tokens[r.id]);
  if (MODE === 'local') {
    await refreshNet();
    netTimer = setInterval(() => refreshNet().then(onStatus), 15000);
  }
  await syncClock();
  clockTimer = setInterval(syncClock, 5 * 60_000);
  if (!syncer.hasLocalData) {
    // first time on this device: bring the data before showing it
    await Promise.race([syncer.kick(), sleep(20000)]);
  }
  ready = true;
  td.ensureCodes();
  if (!td.d.profile.displayName) td.d.profile = { displayName: acc.displayName || '', subject: acc.subject || '' };
  // a lecture left open for hours (closed tab, flat battery) is closed at its last activity
  td.closeStaleSessions(clock(), 4 * 3_600_000);
  syncer.commit();
  syncer.start();
  if (td.liveSession()) startTicker();
  scheduleInbox(400);
  dept.refresh();
  deptTimer = setInterval(() => { if (!document.hidden && dept) dept.refresh(); }, 10 * 60_000);
  lsSet(LS.last, { username: acc.username, displayName: account().displayName, subject: account().subject });
}

async function tryCloud(fn, params) {
  if (!cloud || cloud === primary) return null;
  try {
    return await cloud.rpc(fn, params, { timeout: 8000 });
  } catch (e) {
    return { failed: e };
  }
}

async function finishLogin(acc, tokens) {
  setSession({ account: acc, tokens });
  await openAccount(acc);
  return bootstrap();
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
  return name;
}

/** The student page's address for the slips; in the hall the address changes and the QR code opens the page anyway. */
const codesUrl = () => (MODE === 'cloud' ? studentBase().url : null);

function codeSections(ids) {
  const sections = td.listSections().filter((sec) => (ids || []).includes(sec.id));
  need(sections.length, 'NO_SECTION', 'الشعبة غير موجودة');
  return sections;
}

// ------------------------------------------------------------------ RPC methods
const PUBLIC = new Set(['auth:accounts', 'auth:invite', 'auth:register', 'auth:login', 'auth:recover', 'app:bootstrap', 'app:info', 'qr:make']);

const METHODS = {
  // ---- auth
  'auth:accounts': () => {
    const last = lsGet(LS.last);
    return last ? [last] : [];
  },
  /** Does the administration of this server give accounts only to those who know its registration word? (a hall computer never does) */
  'auth:invite': async () => {
    const r = await (cloud || primary)?.rpc('time', {}, { timeout: 6000 }).catch(() => null);
    return !!(r && r.invite);
  },
  'app:info': () => ({ mode: MODE, version: VERSION, configured: !!primary, cloudConfigured: !!cloud }),
  'auth:register': async (p) => {
    need(primary, 'NOT_CONFIGURED', ERRORS.NOT_CONFIGURED);
    const head = p.kind === 'dept'; // the account of a department: it may have no sections of its own
    const morning = head ? 0 : toInt(p.morningCount, 0, 0, 28);
    const evening = head ? 0 : toInt(p.eveningCount, 0, 0, 28);
    need(head || morning + evening > 0, 'BAD_INPUT', 'حدد عدد الشعب الصباحية أو المسائية');
    need(!head || cleanText(p.department, 90).length >= 2, 'BAD_DEPT', ERRORS.BAD_DEPT);
    const invite = p.invite ? { p_invite: p.invite } : {}; // a server that does not ask for it may be from before it existed
    const r = await primary.rpc('register', { p_username: p.username, p_password: p.password, p_display_name: p.displayName, p_subject: head ? 'إدارة القسم' : p.subject, ...(MODE === 'local' ? {} : invite) });
    const tokens = { [primary.id]: r.token };
    let cloudError = '';
    if (MODE === 'local' && p.alsoCloud) {
      const c = await tryCloud('register', {
        p_username: r.account.username, p_password: p.password, p_display_name: r.account.displayName, p_subject: r.account.subject, p_id: r.account.id, p_code: r.account.code, ...invite,
      });
      if (c && c.token) tokens.cloud = c.token;
      else if (c) cloudError = isOffline(c.failed) ? 'لا يوجد اتصال بالإنترنت' : c.failed.message;
    }
    setSession({ account: r.account, tokens });
    await openAccount(r.account);
    td.setProfile({ displayName: r.account.displayName, subject: r.account.subject });
    td.setSectionCounts(morning, evening);
    await syncer.commit();
    lsSet(LS.last, { username: r.account.username, displayName: r.account.displayName, subject: r.account.subject });
    // the account exists now: when this part fails, the department is created or joined from its page later
    let deptError = '';
    try {
      if (head) await deptRpc('dept_create', { p_info: deptInfo({ department: p.department, college: p.college, university: p.university, head: r.account.displayName }) });
      else if (p.joinCode) await deptRpc('dept_join', { p_code: p.joinCode });
    } catch (e) {
      deptError = e.message;
    }
    return { recoveryKey: r.recoveryKey, state: bootstrap(), cloudError, deptError };
  },
  'auth:login': async (p) => {
    need(primary, 'NOT_CONFIGURED', ERRORS.NOT_CONFIGURED);
    const params = { p_username: p.username, p_password: p.password };
    let r;
    const tokens = {};
    try {
      r = await primary.rpc('login', params);
      tokens[primary.id] = r.token;
    } catch (e) {
      if (!(MODE === 'local' && cloud && e.code === 'BAD_LOGIN')) throw e;
      // the account may exist only on the website: copy it to this PC (same id, so the data follows)
      const c = await tryCloud('login', params);
      if (!c) throw e;
      if (c.failed && !isOffline(c.failed)) throw c.failed;
      if (c.failed) {
        // the website could not be asked: the account may be there
        throw new AppError('BAD_LOGIN', 'اسم المستخدم أو كلمة المرور غير صحيحة. إذا كان حسابك على الموقع فقط، اتصل بالإنترنت مرة واحدة ليُنقل إلى هذا الحاسوب');
      }
      r = await local.rpc('adopt', { p_account: c.account, p_password: p.password });
      tokens.local = r.token;
      tokens.cloud = c.token;
    }
    if (MODE === 'local' && !tokens.cloud) {
      const c = await tryCloud('login', params);
      if (c && c.token && c.account.id === r.account.id) tokens.cloud = c.token;
    }
    return finishLogin(r.account, tokens);
  },
  'auth:recover': async (p) => {
    need(primary, 'NOT_CONFIGURED', ERRORS.NOT_CONFIGURED);
    const params = { p_username: p.username, p_recovery_key: p.recoveryKey, p_new_password: p.newPassword };
    try {
      const r = await primary.rpc('recover', params);
      return finishLogin(r.account, { [primary.id]: r.token });
    } catch (e) {
      if (!(MODE === 'local' && cloud && e.code === 'BAD_RECOVERY')) throw e;
      const c = await tryCloud('recover', params);
      if (!c || c.failed) throw e;
      const r = await local.rpc('adopt', { p_account: c.account, p_password: p.newPassword });
      return finishLogin(r.account, { local: r.token, cloud: c.token });
    }
  },
  'auth:logout': async () => {
    endLive();
    let pending = 1;
    if (syncer) {
      await Promise.race([syncer.kick(), sleep(4000)]);
      const st = Object.values(syncer.status());
      pending = st.length ? st.reduce((n, r) => n + (r.pending || 0), 0) : 1;
    }
    const id = session ? session.account.id : null;
    const tokens = session ? { ...session.tokens } : {};
    for (const r of [primary, cloud]) if (r && tokens[r.id]) r.rpc('logout', { p_token: tokens[r.id] }, { timeout: 4000 }).catch(() => {});
    if (projectorOpen()) projectorWin.close();
    closeAccount();
    setSession(null);
    // a shared hall computer should not keep the teacher's data, unless something is still unsent
    if (id && !pending) await Syncer.wipe(id).catch(() => {});
    if (id) await Department.wipe(id).catch(() => {});
    return true;
  },
  'app:bootstrap': async () => {
    if (!primary) return { account: null, setup: 'NOT_CONFIGURED', mode: MODE };
    if (DEMO && !session) {
      const m = await demoServer();
      m.watch(window.hadir);
      lsSet(LS.session, { account: m.account, tokens: { [demo.id]: 'demo' } });
    }
    const s = lsGet(LS.session);
    if (!s || !s.account || !s.tokens || !s.tokens[primary.id]) return { account: null, mode: MODE };
    if (!td || !session || session.account.id !== s.account.id) {
      session = s;
      await openAccount(s.account);
    }
    return bootstrap();
  },

  // ---- account
  'account:update': async (p) => {
    td.setProfile(p);
    syncer.commit();
    const prof = td.d.profile;
    for (const r of [primary, cloud]) {
      if (r && session.tokens[r.id]) r.rpc('update_profile', { p_token: session.tokens[r.id], p_display_name: prof.displayName, p_subject: prof.subject }, { timeout: 8000 }).catch(() => {});
    }
    session.account = { ...session.account, displayName: prof.displayName, subject: prof.subject };
    setSession(session);
    return account();
  },
  'account:changePassword': async (p) => {
    await primary.rpc('change_password', { p_token: session.tokens[primary.id], p_old: p.oldPassword, p_new: p.newPassword });
    if (MODE === 'local' && session.tokens.cloud) {
      const c = await tryCloud('change_password', { p_token: session.tokens.cloud, p_old: p.oldPassword, p_new: p.newPassword });
      if (c && c.failed) return { cloudFailed: true };
    }
    return true;
  },
  'account:newRecoveryKey': async (p) => (await primary.rpc('new_recovery', { p_token: session.tokens[primary.id], p_password: p.password })).recoveryKey,
  'account:delete': async (p) => {
    await primary.rpc('delete_account', { p_token: session.tokens[primary.id], p_password: p.password });
    const id = session.account.id;
    endLive();
    closeAccount();
    setSession(null);
    await Promise.all([Syncer.wipe(id), Department.wipe(id)]);
    return true;
  },
  'account:linkCloud': async (p) => {
    need(MODE === 'local' && cloud, 'BAD_INPUT', 'الموقع غير مربوط بقاعدة بيانات على الإنترنت');
    const a = account();
    let c = await cloud.rpc('register', { p_username: a.username, p_password: p.password, p_display_name: a.displayName, p_subject: a.subject, p_id: a.id, p_code: a.code, ...(p.invite ? { p_invite: p.invite } : {}) }).catch((e) => ({ failed: e }));
    if (c.failed && ['EXISTS', 'USERNAME_TAKEN', 'INVITE'].includes(c.failed.code)) {
      // it may be on the website already (linked before, or created there first)
      const first = c.failed;
      c = await cloud.rpc('login', { p_username: a.username, p_password: p.password }).catch((e) => ({ failed: e }));
      if (!c.failed && c.account.id !== a.id) throw new AppError('USERNAME_TAKEN', 'اسم المستخدم مستخدم على الموقع من حساب آخر. لا يمكن الربط بهذا الاسم');
      if (c.failed && c.failed.code === 'BAD_LOGIN' && first.code === 'INVITE') throw first;
    }
    if (c.failed) throw c.failed;
    session.tokens.cloud = c.token;
    setSession(session);
    syncer.addRemote(cloud, c.token);
    syncer.kick();
    connectDept();
    dept.refresh();
    return serverInfo();
  },
  'account:unlinkCloud': () => {
    delete session.tokens.cloud;
    setSession(session);
    syncer.removeRemote('cloud');
    connectDept();
    return serverInfo();
  },

  // ---- settings
  'settings:update': (p) => td.updateSettings(p.patch || {}),
  'identity:get': () => identity(),

  // ---- sections
  'sections:list': () => td.listSections().map(sectionWithSummary),
  'sections:add': (p) => sectionWithSummary(td.addSection(p.shift, p.name)),
  'sections:rename': (p) => sectionWithSummary(td.renameSection(p.id, p.name)),
  'sections:update': (p) => sectionWithSummary(td.updateSection(p.id, p.patch || {})),
  'sections:delete': (p) => {
    td.deleteSection(p.id);
    return true;
  },
  'sections:setCounts': (p) => {
    const r = td.setSectionCounts(p.morning, p.evening);
    return { blocked: r.blocked, sections: td.listSections().map(sectionWithSummary) };
  },
  'section:get': (p) => {
    const sec = td.getSection(p.id);
    need(sec, 'NO_SECTION', 'الشعبة غير موجودة');
    const stats = td.studentStats(sec.id);
    return {
      section: sectionWithSummary(sec),
      students: td.studentsOf(sec.id).map((st) => studentRow(st, stats)),
      sessions: td.sessionsOf(sec.id).map((s) => ({ ...publicSession(s), counts: td.sessionCounts(s) })),
    };
  },

  // ---- students
  'students:add': (p) => {
    const r = td.addStudents(p.sectionId, p.items || []);
    return { added: r.added.length, updated: r.updated.length, skipped: r.skipped };
  },
  'students:update': (p) => studentRow(td.updateStudent(p.id, p.patch || {})),
  'students:delete': (p) => td.deleteStudents(p.ids || []),
  'students:parseText': (p) => xlsx.parseText(String(p.text || '')),
  'students:importFile': async (p) => {
    need(p.file && typeof p.file.arrayBuffer === 'function', 'BAD_INPUT', 'اختر ملفاً');
    return { file: p.file.name, items: await xlsx.importStudentsFile(p.file) };
  },
  'students:template': async () => download(await xlsx.writeTemplate(), 'نموذج_أسماء_الطلاب.xlsx'),
  'student:history': (p) => {
    const st = td.getStudent(p.id);
    need(st, 'NO_STUDENT', 'الطالب غير موجود');
    const sessions = td.sessionsOf(st.sectionId).filter((s) => s.status === 'closed');
    return {
      student: studentRow(st, td.studentStats(st.sectionId)),
      items: sessions.map((s) => ({ sessionId: s.id, startedAt: s.startedAt, counted: td.markOf(s, st) !== null, record: td.getRecord(s.id, st.id) })),
    };
  },

  // ---- personal codes
  'students:newCode': (p) => studentRow(td.newCode(p.id)),
  'codes:sheet': (p) => {
    const acc = account();
    const url = codesUrl();
    const head = { url, qr: url ? qrSvg(url) : null, identity: identity() };
    if (p.listIds) { // the codes of the department: one for all subjects
      needHead();
      return {
        ...head,
        sections: dept.groups().filter((g) => p.listIds.includes(g.id)).map((g) => ({
          id: g.id, label: [g.stage, sectionLabel(g)].filter(Boolean).join(' · '),
          students: g.students.filter((st) => examKey(st.studentNo)).map((st) => ({ id: st.id, name: st.name, studentNo: st.studentNo, code: st.code })),
        })),
      };
    }
    return {
      ...head,
      subject: acc.subject,
      teacher: acc.displayName,
      sections: codeSections(p.sectionIds).map((sec) => ({
        id: sec.id,
        label: sectionLabel(sec),
        students: (p.onlyNew ? withoutCode(sec) : td.studentsOf(sec.id).filter((st) => examKey(st.studentNo)))
          .map((st) => ({ id: st.id, name: st.name, studentNo: st.studentNo, code: st.code })),
      })),
    };
  },
  'codes:export': async (p) => {
    if (p.listIds) {
      needHead();
      const groups = dept.groups().filter((g) => p.listIds.includes(g.id));
      return download(await xlsx.exportCodes({ groups, url: codesUrl() }), fileSafe(`رموز_الطلبة_${groups.length === 1 ? sectionLabel(groups[0]) : 'كل_الشعب'}_${today()}.xlsx`));
    }
    const sections = codeSections(p.sectionIds);
    const acc = account();
    const which = sections.length === 1 ? sectionLabel(sections[0]) : 'كل_الشعب';
    return download(await xlsx.exportCodes({ td, account: acc, sections, url: codesUrl() }), fileSafe(`رموز_الطلاب_${acc.subject}_${which}_${today()}.xlsx`));
  },
  'codes:given': (p) => {
    for (const sec of codeSections(p.sectionIds)) td.codesGiven(sec.id);
    return true;
  },

  // ---- live attendance
  'live:get': () => liveView(),
  'live:start': (p) => {
    const now = clock();
    const ses = td.startSession(p.sectionId, DEMO ? demoSessionId(now, td.settings.rotateSeconds) : randomId(10), now);
    syncer.commit();
    lastQr = null;
    startTicker();
    emit('live:changed', { live: true, sessionId: ses.id });
    scheduleInbox(300);
    return liveView();
  },
  'live:resume': (p) => {
    const ses = td.reopenSession(p.sessionId);
    syncer.commit();
    startTicker();
    emit('live:changed', { live: true, sessionId: ses.id });
    scheduleInbox(300);
    return liveView();
  },
  'live:pause': (p) => {
    const ses = td.liveSession();
    if (!ses) return null;
    td.setPaused(ses.id, !!p.paused);
    syncer.commit();
    startTicker();
    return liveView();
  },
  'live:end': async () => {
    const live = td.liveSession();
    if (!live) return null;
    // scans that already reached the server still count
    await Promise.race([pollInbox().catch(() => 0), sleep(2500)]);
    const ses = endLive();
    return ses ? sessionView(td.getSession(ses.id)) : null;
  },

  // ---- sessions
  /** A lecture taken on paper; the teacher marks the students of its list afterwards. */
  'session:add': (p) => publicSession(td.addSession(p.sectionId, randomId(10), p, clock())),
  'session:get': (p) => {
    const ses = td.getSession(p.id);
    need(ses, 'NO_SESSION', 'المحاضرة غير موجودة');
    return sessionView(ses);
  },
  'session:mark': (p) => {
    const rec = td.markManual(p.sessionId, p.studentId, p.status, clock());
    const ses = td.getSession(p.sessionId);
    const st = td.getStudent(p.studentId);
    emit('live:record', { sessionId: p.sessionId, studentId: p.studentId, record: rec, student: { id: st.id, name: st.name }, counts: td.sessionCounts(ses), manual: true });
    return { record: rec, counts: td.sessionCounts(ses) };
  },
  'session:markAll': (p) => {
    const ses = td.getSession(p.sessionId);
    need(ses, 'NO_SESSION', 'المحاضرة غير موجودة');
    for (const st of td.studentsOf(ses.sectionId)) {
      if (p.onlyUnmarked && td.markOf(ses, st) !== 'absent') continue;
      td.markManual(ses.id, st.id, p.status, clock());
    }
    emit('live:record', { sessionId: ses.id, counts: td.sessionCounts(ses), manual: true });
    return sessionView(ses);
  },
  'session:review': (p) => {
    const rec = td.getRecord(p.sessionId, p.studentId);
    if (rec && rec.status === 'pending') {
      if (p.approve) td.markManual(p.sessionId, p.studentId, 'present', clock());
      else td.removeRecord(p.sessionId, p.studentId);
      emit('live:record', { sessionId: p.sessionId, counts: td.sessionCounts(td.getSession(p.sessionId)), manual: true });
    }
    return sessionView(td.getSession(p.sessionId));
  },
  'session:note': (p) => publicSession(td.setSessionNote(p.id, p.note)),
  'session:delete': (p) => {
    if (td.liveSession()?.id === p.id) endLive();
    td.deleteSession(p.id);
    return true;
  },

  // ---- reports & export
  'report:section': (p) => {
    const sec = td.getSection(p.sectionId);
    need(sec, 'NO_SECTION', 'الشعبة غير موجودة');
    const acc = account();
    return sectionReport(td, sec, { teacher: acc.displayName, subject: acc.subject });
  },
  /** The term so far: weeks, totals and how many students each absence level has. */
  'stats:term': () => {
    const rows = lectureRows(td).filter((l) => l.status === 'closed');
    const levels = Object.fromEntries(Object.keys(LEVELS).map((k) => [k, 0]));
    for (const sec of td.listSections()) for (const c of Object.values(td.studentStats(sec.id))) levels[c.level]++;
    const here = rows.reduce((n, l) => n + l.here, 0);
    const all = rows.reduce((n, l) => n + l.all, 0);
    return { weeks: byWeek(rows), levels, sessions: rows.length, students: td.d.students.length, pct: all ? Math.round((here / all) * 1000) / 10 : null };
  },
  'atRisk:list': () => {
    const out = [];
    for (const sec of td.listSections()) {
      const stats = td.studentStats(sec.id);
      for (const st of td.studentsOf(sec.id)) {
        const c = stats[st.id];
        if (LEVELS[c.level].rank >= LEVELS.notice.rank) out.push({ id: st.id, name: st.name, studentNo: st.studentNo, sectionId: sec.id, section: sectionLabel(sec), stats: c });
      }
    }
    return out.sort((a, b) => LEVELS[b.stats.level].rank - LEVELS[a.stats.level].rank || b.stats.absencePct - a.stats.absencePct || a.name.localeCompare(b.name, 'ar'));
  },
  'recent:sessions': () => td.d.sessions
    .filter((s) => td.getSection(s.sectionId))
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, 8)
    .map((s) => ({ ...publicSession(s), section: sectionLabel(td.getSection(s.sectionId)), counts: td.sessionCounts(s) })),
  'export:section': async (p) => {
    const sec = td.getSection(p.sectionId);
    need(sec, 'NO_SECTION', 'الشعبة غير موجودة');
    const acc = account();
    return download(await xlsx.exportSections({ td, account: acc, sections: [sec], identity: identity() }), fileSafe(`حضور_${acc.subject}_${sectionLabel(sec)}_${today()}.xlsx`));
  },
  'export:all': async () => {
    const acc = account();
    return download(await xlsx.exportSections({ td, account: acc, sections: td.listSections(), identity: identity() }), fileSafe(`حضور_${acc.subject}_كل_الشعب_${today()}.xlsx`));
  },
  'export:session': async (p) => {
    const ses = td.getSession(p.id);
    need(ses, 'NO_SESSION', 'المحاضرة غير موجودة');
    const acc = account();
    const d = new Date(ses.startedAt);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return download(await xlsx.exportSession({ td, account: acc, session: ses, identity: identity() }), fileSafe(`حضور_${acc.subject}_${sectionLabel(td.getSection(ses.sectionId))}_${day}.xlsx`));
  },
  'export:dept': async () => {
    needHead();
    return download(await xlsx.exportDept({ view: dept.overview(), identity: identity() }), fileSafe(`متابعة_الحضور_${dept.info.department || 'القسم'}_${today()}.xlsx`));
  },

  // ---- department
  'dept:get': () => deptView(),
  'dept:refresh': async () => {
    await dept.refresh();
    return deptView();
  },
  'dept:create': (p) => deptRpc('dept_create', { p_info: deptInfo(p.info || {}) }),
  'dept:join': (p) => deptRpc('dept_join', { p_code: p.code }),
  'dept:save': (p) => deptRpc('dept_save', { p_info: deptInfo(p.info || {}) }),
  'dept:newCode': () => deptRpc('dept_code'),
  'dept:member': (p) => deptRpc('dept_member', { p_account: p.id, p_role: p.role }),
  'dept:leave': () => deptRpc('dept_member', { p_account: session.account.id, p_role: 'none' }),
  'dept:delete': async (p) => {
    await dept.rpc('dept_delete', { p_password: p.password });
    await dept.accept(null);
    return deptView();
  },
  /** What the head sees; pull: ask the server for what changed first. */
  'dept:overview': async (p) => {
    needHead();
    if (p.pull) await dept.pull();
    needHead();
    return { ...dept.overview(), error: dept.error, pulledAt: dept.pulledAt };
  },
  'dept:section': (p) => {
    needHead();
    const t = dept.data.teachers.get(p.acc);
    const sec = t && t.td.getSection(p.id);
    need(sec, 'NO_SECTION', 'الشعبة غير موجودة');
    const m = dept.overview().teachers.find((x) => x.acc === p.acc);
    return sectionReport(t.td, sec, { teacher: m.teacher, subject: m.subject });
  },
  'dept:list': (p) => {
    const g = officialList(p.id);
    need(g, 'NOT_FOUND', 'القائمة غير موجودة');
    return { ...g, label: sectionLabel(g) };
  },
  /** Students of a file or of pasted text, with the lists they would make; nothing is saved. */
  'dept:readList': async (p) => {
    needHead();
    const items = p.file ? await xlsx.importStudentsFile(p.file, { everySheet: true }) : xlsx.parseText(String(p.text || ''));
    return { file: p.file ? p.file.name : '', items, groups: splitBySection(items, { stage: p.stage, shift: p.shift }) };
  },
  'dept:previewList': (p) => {
    needHead();
    const all = dept.groups();
    const old = all.find((g) => (p.list.id ? g.id === p.list.id : g.stage === cleanText(p.list.stage, 40) && g.shift === p.list.shift && g.name === cleanText(p.list.name, 30)));
    return mergeOfficial({ list: { ...(old || {}), ...p.list, id: old ? old.id : undefined, students: old ? old.students : [] }, all, items: p.items || (old ? old.students : []), keepOthers: !!p.keepOthers, now: clock() });
  },
  'dept:saveLists': async (p) => {
    needHead();
    await dept.saveLists(p.lists);
    return deptView();
  },
  'dept:deleteList': async (p) => {
    needHead();
    await dept.saveLists([{ id: p.id }], { deleted: true });
    return deptView();
  },
  /** A teacher takes an official list: a new section, or the students of one that exists. */
  'dept:takeList': (p) => {
    const g = officialList(p.id);
    need(g, 'NOT_FOUND', 'القائمة غير موجودة');
    const sec = p.sectionId ? td.getSection(p.sectionId)
      : td.listSections().find((s) => s.shift === g.shift && s.name === g.name && !td.studentsOf(s.id).length) || td.addSection(g.shift, g.name);
    td.updateSection(sec.id, { stage: g.stage, grp: g.id, grpRev: g.rev });
    const r = td.addStudents(sec.id, g.students);
    return { section: sectionWithSummary(td.getSection(sec.id)), added: r.added.length, updated: r.updated.length };
  },
  'dept:listDiff': (p) => {
    const sec = td.getSection(p.sectionId);
    const g = sec && officialList(sec.grp);
    need(g, 'NOT_FOUND', 'القائمة غير موجودة');
    return { list: { id: g.id, label: sectionLabel(g), stage: g.stage }, ...listDiff(g, td.studentsOf(sec.id)) };
  },
  'dept:applyDiff': (p) => {
    const sec = td.getSection(p.sectionId);
    const g = sec && officialList(sec.grp);
    need(g, 'NOT_FOUND', 'القائمة غير موجودة');
    const d = listDiff(g, td.studentsOf(sec.id));
    td.deleteStudents(d.removed.filter((s) => (p.remove || []).includes(s.id)).map((s) => s.id));
    for (const c of d.changed) {
      const { code, ...patch } = c.patch;
      if (Object.keys(patch).length) td.updateStudent(c.id, patch);
    }
    td.addStudents(sec.id, g.students); // the new ones, and the personal codes of the department
    td.updateSection(sec.id, { grp: g.id, grpRev: g.rev });
    return sectionWithSummary(td.getSection(sec.id));
  },

  /** A new term: the lectures go, and with `students` the lists too; the page has saved a backup before. */
  'term:new': (p) => {
    need(!td.liveSession(), 'LIVE', 'أنهِ أخذ الحضور المفتوح أولاً');
    for (const s of [...td.d.sessions]) td.deleteSession(s.id);
    if (p.students) td.deleteStudents(td.d.students.map((s) => s.id));
    if (p.inst) td.updateSettings({ inst: { ...td.settings.inst, ...p.inst } });
    return bootstrap();
  },
  'file:reveal': () => true,

  // ---- connection
  'server:info': async () => {
    if (MODE === 'local') await refreshNet();
    return serverInfo();
  },
  'server:setPreferredHost': (p) => {
    lsSet(LS.host, p.address || null);
    if (lastQr) startTicker();
    return serverInfo();
  },
  'sync:now': async () => {
    if (MODE === 'local') await refreshNet();
    if (syncer) await syncer.kick();
    await pollInbox().catch(() => 0);
    return serverInfo();
  },

  // ---- backup
  'backup:export': () => {
    const acc = account();
    const payload = { app: 'hadir', type: 'teacher-backup', version: 2, exportedAt: Date.now(), teacher: { displayName: acc.displayName, subject: acc.subject }, data: td.exportData() };
    return download(new Blob([JSON.stringify(payload)], { type: 'application/json' }), fileSafe(`نسخة_احتياطية_حاضر_${acc.subject}_${today()}.hadir`));
  },
  'backup:pick': async (p) => {
    need(p.file && typeof p.file.text === 'function', 'NO_FILE', 'اختر ملف النسخة أولاً');
    let payload;
    try {
      payload = JSON.parse(await p.file.text());
    } catch {
      throw new AppError('BAD_FILE', 'الملف تالف أو ليس نسخة احتياطية من حاضر');
    }
    const d = payload && payload.app === 'hadir' ? payload.data : null;
    if (!d || !Array.isArray(d.sections) || !Array.isArray(d.students) || !Array.isArray(d.sessions)) {
      throw new AppError('BAD_FILE', 'الملف ليس نسخة احتياطية صحيحة من حاضر');
    }
    pendingRestore = payload;
    return { file: p.file.name, teacher: payload.teacher, exportedAt: payload.exportedAt, sections: d.sections.length, students: d.students.length, sessions: d.sessions.length };
  },
  'backup:restore': () => {
    need(pendingRestore, 'NO_FILE', 'اختر ملف النسخة أولاً');
    endLive();
    td.replaceAll(pendingRestore.data);
    pendingRestore = null;
    syncer.commit();
    return bootstrap();
  },

  // ---- screen
  'qr:make': (p) => qrSvg(String(p.text || '').slice(0, 600)),
  'window:fullscreen': async (p) => {
    const on = p.on === undefined ? !document.fullscreenElement : !!p.on;
    try {
      if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen();
      if (!on && document.fullscreenElement) await document.exitFullscreen();
    } catch { /* not allowed on this browser */ }
    return !!document.fullscreenElement;
  },
  'projector:open': () => {
    openProjector();
    return true;
  },
  'projector:close': () => {
    if (projectorOpen()) projectorWin.close();
    emit('live:changed', { projector: false });
    return true;
  },
};

async function call(method, payload) {
  const fn = Object.prototype.hasOwnProperty.call(METHODS, method) ? METHODS[method] : null;
  if (!fn) throw new Error(`unknown method ${method}`);
  if (!PUBLIC.has(method) && !td) throw new AppError('AUTH', ERRORS.AUTH);
  try {
    return await fn(payload || {});
  } finally {
    if (syncer) syncer.commit();
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && td) {
    if (syncer) syncer.kick();
    scheduleInbox(100);
  }
});
window.addEventListener('online', () => {
  if (!td) return;
  if (syncer) syncer.kick();
  scheduleInbox(100);
});

window.hadir = {
  call,
  on(event, cb) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(cb);
    return () => listeners.get(event).delete(cb);
  },
  mode: MODE,
  version: VERSION,
  demo: DEMO ? {
    restart() { location.replace(`${location.pathname}?demo`); },
    exit() { location.href = location.pathname; },
  } : null,
};
export { MODE, VERSION };
