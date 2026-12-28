/*
 * وضع التجربة لصفحة الطالب (?demo): الطالب نفسه وأرقامه كما في تجربة صفحة الأستاذ، بلا خادم ولا حفظ في الهاتف.
 * تُستبدل هنا دوال outbox.js التي تكلّم الخادم أو تكتب في الهاتف، وتبقى الصفحة كما هي.
 */
import { buildDemo, reportOf, sampleStudent } from '../js/demo-data.js';

const O = self.HadirOutbox;
const demo = buildDemo();
const me = sampleStudent(demo);
const meta = new Map();
const items = new Map();
const copy = (x) => JSON.parse(JSON.stringify(x));
const refuse = (code) => Promise.reject(Object.assign(new Error(code), { code, data: {} }));
const soon = (v) => new Promise((r) => setTimeout(() => r(v), 450));

// the last lectures the phone took part in
const scans = me.items.flatMap((x) => x.last.filter((l) => l.status === 'present' || l.status === 'late').map((l) => ({ x, l }))).sort((a, b) => b.l.at - a.l.at).slice(0, 7);
scans.forEach(({ x, l }, i) => items.set(`demo${i}`, { id: `demo${i}`, status: 'done', result: l.status, ex: O.examKey(me.studentNo), acct: 'demo', sid: `demo${i}`, scannedAt: l.at + 9000, subject: x.subject, teacher: x.teacher,
  section: `شعبة ${x.section} - ${x.shift === 'evening' ? 'مسائي' : 'صباحي'}`, studentName: me.name, message: 'تم تسجيل حضورك بنجاح' }));

Object.assign(O, {
  getMeta: async (k) => meta.get(k),
  setMeta: async (k, v) => { meta.set(k, v); },
  allItems: async () => copy([...items.values()]).sort((a, b) => b.scannedAt - a.scannedAt),
  putItem: async (it) => { items.set(it.id, copy(it)); },
  delItem: async (id) => { items.delete(id); },
  signIn: async (cfg, phone, who) => {
    await soon();
    if (O.examKey(who.exam) !== O.examKey(me.studentNo)) return refuse('NO_EXAM');
    if (O.examKey(who.code) !== me.code) return refuse('BAD_CODE');
    return { state: 'open', exam: me.studentNo, name: me.name, since: Date.now() };
  },
  refreshAccount: async () => meta.get('account'),
  signOut: async () => {
    const a = await soon({ state: 'wait', why: 'PHONE_WAIT', until: Date.now() + 15 * 60000 });
    meta.set('account', a);
    return a;
  },
  fetchReport: async () => soon({ ok: true, items: reportOf(demo, me.studentNo) }),
  flush: async () => ({ changed: [], account: false, offline: false, later: false, queued: 0, sending: 0, results: [] }),
});

self.__hadir.begin({ exam: me.studentNo, code: me.code });
