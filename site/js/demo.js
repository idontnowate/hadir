/*
 * وضع التجربة (?demo): خادم صغير داخل الصفحة بدل الخادم الحقيقي، وطلبة خياليون يمسحون الرمز الظاهر على الشاشة.
 * مسحهم يمر من الطريق الحقيقي نفسه: صندوق الوارد، ثم قرار صفحة الأستاذ. لا يُرسل شيء ولا يُحفظ شيء، ما عدا الأسماء التي
 * يكتبها المستخدم لرأس الوثائق (الجامعة والقسم والشعار)، فتبقى على هذا الجهاز للعرض القادم.
 */
import { buildDemo } from './demo-data.js';
import { AppError, randomId } from './core/util.js';
import { extractCode } from './core/tokens.js';

const KEPT = 'hadir-demo.names';
const kept = (() => { try { return JSON.parse(localStorage.getItem(KEPT)) || {}; } catch { return {}; } })();
function keep(patch) {
  Object.assign(kept, patch);
  try { localStorage.setItem(KEPT, JSON.stringify(kept)); } catch { /* private mode */ }
}

const demo = buildDemo();
const [me] = demo.teachers;
if (kept.profile) Object.assign(me, kept.profile);

export const account = { id: me.id, code: me.code, username: me.username, displayName: me.displayName, subject: me.subject };

let rev = 1;
const docs = new Map(); // `${account}|${key}` -> {acc, key, data, rev, deleted}
const lists = new Map();
const dept = { id: 'demo', at: 1, code: 'DEMO2027', info: { ...demo.info, ...(kept.info || {}) } };
const store = (acc, key, data, deleted = false) => { const d = { acc, key, data, rev: ++rev, deleted }; docs.set(`${acc}|${key}`, d); return d; };
for (const l of demo.lists) lists.set(`grp:${l.id}`, { key: `grp:${l.id}`, data: l, rev: ++rev, deleted: false });
for (const t of demo.teachers) {
  for (const { key, data } of t.docs) {
    if (data.grp) data.grpRev = lists.get(`grp:${data.grp}`).rev;
    if (t === me && key === 'acct') data.profile = { displayName: me.displayName, subject: me.subject };
    store(t.id, key, data);
  }
  delete t.docs;
}

// ------------------------------------------------------------------ the clock
let shift = 0; // the right time minus the clock of this computer
const now = () => Date.now() + shift;

/** The phones of the audience compare the code with their clock: a hall computer with a wrong one is corrected from the site's own answer. */
async function setClock() {
  try {
    const r = await fetch('version.js', { method: 'HEAD', cache: 'no-store' });
    const off = Date.parse(r.headers.get('date')) + 500 - Date.now();
    shift = Math.abs(off) > 1500 ? off : 0; // the answer knows whole seconds only
  } catch { /* no connection: the computer's clock */ }
}

// ------------------------------------------------------------------ the students in the hall
const phones = new Map(); // id of a lecture -> the phones that will scan its code
let screen = null; // what the code on the screen says now
let before = null; // and what it said some seconds ago: the photo that somebody sent
const answers = new Map();

/** Most scan within the first seconds, some take longer, and a few are not there. */
async function fillHall(sid) {
  const hall = [];
  phones.set(sid, hall);
  const live = await self.hadir.call('live:get');
  if (!live || live.session.id !== sid) return;
  const begin = now();
  for (const st of live.students) {
    if (st.record || !st.studentNo) continue;
    if (Math.random() < Math.min(0.9, Math.max(0.03, (demo.weak.get(st.studentNo) ?? 0) * 2))) continue;
    hall.push({ exam: st.studentNo, code: st.code, dev: randomId(24), at: begin + 1800 + Math.min(40000, -Math.log(1 - Math.random()) * 9000), how: 'web' });
  }
  hall.sort((a, b) => a.at - b.at);
  const late = hall.slice(-6);
  // two without internet: their phones keep the scan and send it later
  for (const p of late.slice(0, 2)) Object.assign(p, { how: 'saved', at: begin + 9000 + Math.random() * 5000, sendAt: begin + 24000 + Math.random() * 9000 });
  // one who just signed out of another phone: the teacher decides
  if (late[2]) Object.assign(late[2], { how: 'waiting', at: begin + 15000 });
  // one who is not there and got a photo of the code
  if (late[3]) Object.assign(late[3], { how: 'photo', at: begin + 20000 });
}

/** The code on the screen changed. */
function look(qr) {
  const c = qr.url && !qr.paused ? extractCode(qr.url) : null;
  screen = c ? { ...c, since: now() } : null;
  if (!c) return;
  if (!before || before.sid !== c.sid || now() - before.since > 14000) before = { ...screen };
  if (!phones.has(c.sid)) fillHall(c.sid);
}

function scanOf(p, code, extra = {}) {
  return { id: randomId(16), kind: 'scan', sid: code.sid, ch: 'web', ip: null, receivedAt: Math.round(now()),
    body: { v: 3, dev: p.dev, step: code.step, tok: code.tok, queued: false, scannedAt: Math.round(p.at), sentAt: Math.round(now()), auth: { ex: p.exam, code: p.code, at: Math.round(p.at) - 86400000, free: 0 }, ...extra } };
}

function arrivals() {
  const out = [];
  if (screen) {
    for (const p of phones.get(screen.sid) || []) {
      if (p.done || p.at > now()) continue;
      if (p.how === 'saved' && !p.saw) p.saw = { ...screen, at: now() };
      if (p.how === 'saved') {
        if (p.sendAt > now()) continue;
        out.push(scanOf({ ...p, at: p.saw.at }, p.saw, { queued: true }));
      } else if (p.how === 'photo') {
        if (now() - before.since < 12000) continue;
        out.push(scanOf(p, before));
      } else {
        const item = scanOf(p, screen);
        if (p.how === 'waiting') item.body.auth.free = Math.round(now()) + 60000;
        out.push(item);
      }
      p.done = true;
    }
  }
  return out;
}

export function watch(hadir) { hadir.on('qr:update', look); }

// ------------------------------------------------------------------ the server
const member = (id) => demo.teachers.find((t) => t.id === id);
const maxRev = (all) => all.reduce((m, x) => Math.max(m, x.rev), 0);

/** hadir__dept_json of hadir.sql, for the head. */
function deptJson(have) {
  const joinedAt = demo.now - 60 * 86400000;
  const out = { id: dept.id, role: 'head', joinedAt, at: dept.at, lists: maxRev([...lists.values()]), heads: demo.teachers.filter((t) => t.role === 'head').map((t) => t.displayName), code: dept.code,
    members: demo.teachers.filter((t) => t.role).map((t) => ({ id: t.id, name: t.displayName, subject: t.subject, username: t.username, role: t.role, joinedAt })) };
  if (have !== dept.at) out.info = dept.info;
  return out;
}

const FN = {
  async time() {
    await setClock();
    return { now: now(), schema: 4 };
  },
  update_profile(p) {
    Object.assign(me, { displayName: p.p_display_name, subject: p.p_subject });
    keep({ profile: { displayName: me.displayName, subject: me.subject } });
    return { ok: true };
  },
  pull: (p) => ({ docs: [...docs.values()].filter((d) => d.acc === me.id && d.rev > p.p_since).map((d) => ({ ...d, data: d.deleted ? null : d.data })), rev, more: false }),
  push: (p) => ({ results: p.p_docs.map((d) => ({ ok: true, rev: store(me.id, d.key, d.data, d.deleted).rev })) }),
  inbox: () => ({ items: arrivals() }),
  resolve(p) {
    for (const r of p.p_results) answers.set(r.id, r.result);
    return { ok: true };
  },
  dept: (p) => ({ dept: deptJson(p.p_at) }),
  dept_pull: (p) => ({ docs: [...docs.values()].filter((d) => member(d.acc).role && member(d.acc).role !== 'pending' && d.rev > (p.p_since[d.acc] || 0)), more: false, dept: deptJson(p.p_at) }),
  dept_lists: (p) => ({ docs: [...lists.values()].filter((l) => l.rev > p.p_since).sort((a, b) => a.rev - b.rev), more: false }),
  dept_list_save(p) {
    for (const d of p.p_docs) lists.set(d.key, { key: d.key, data: d.data, rev: ++rev, deleted: !!d.deleted });
    return { n: p.p_docs.length };
  },
  dept_save(p) {
    dept.info = p.p_info;
    dept.at++;
    keep({ info: p.p_info });
    return { dept: deptJson() };
  },
  dept_code() {
    dept.code = randomId(8).toUpperCase();
    return { dept: deptJson() };
  },
  dept_member(p) {
    const t = member(p.p_account);
    if (t === me) throw new AppError('LAST_HEAD', 'في التجربة تبقى أنت رئيس القسم');
    t.role = p.p_role === 'none' ? null : p.p_role;
    return { dept: deptJson() };
  },
};

export async function rpc(fn, params) {
  if (!FN[fn]) throw new AppError('DEMO', 'هذه العملية غير متاحة في وضع التجربة');
  return JSON.parse(JSON.stringify(await FN[fn](params || {})));
}

/** For the automated tests: what the phones were told. */
export const heard = () => [...answers.values()];
