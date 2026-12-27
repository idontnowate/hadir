// نفس الاختبارات تُشغَّل على الخادمين: Supabase (عبر PostgREST) والخادم المحلي (server.py)
//   BACKEND=supabase PGRST_URL=http://localhost:54330 node --test tests/backend.test.mjs
//   BACKEND=local node --test tests/backend.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const BACKEND = process.env.BACKEND || 'local';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let base;
let proc;

async function rpc(fn, params = {}, url, headers = {}) {
  const u = url || (BACKEND === 'supabase' ? `${base}/rpc/hadir_${fn}` : `${base}/api/rpc/${fn}`);
  const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(params) });
  const j = await r.json();
  if (r.status >= 400 && !j.error) throw new Error(`${fn}: HTTP ${r.status} ${JSON.stringify(j)}`);
  return j;
}

test.before(async () => {
  if (BACKEND === 'supabase') {
    base = process.env.PGRST_URL || 'http://localhost:54330';
    return;
  }
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'hadir-srv-'));
  const port = 17000 + Math.floor(Math.random() * 2000);
  proc = spawn('python3', [path.join(ROOT, 'local', 'server.py'), '--port', String(port), '--data', data, '--no-browser'], { stdio: ['ignore', 'pipe', 'inherit'] });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { await fetch(`${base}/api/info`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});

test.after(() => { if (proc) proc.kill(); });

const uniq = () => `t${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

test('register, login, profile, recovery and lockout', async () => {
  const user = uniq();
  assert.equal((await rpc('register', { p_username: 'a', p_password: 'secret12', p_display_name: 'د. علي', p_subject: 'رياضيات' })).error, 'BAD_USERNAME');
  assert.equal((await rpc('register', { p_username: user, p_password: '123', p_display_name: 'د. علي', p_subject: 'رياضيات' })).error, 'WEAK_PASSWORD');
  const reg = await rpc('register', { p_username: user.toUpperCase(), p_password: 'secret12', p_display_name: 'د.  علي', p_subject: 'رياضيات' });
  assert.ok(reg.token && reg.token.length === 64, JSON.stringify(reg));
  assert.equal(reg.account.username, user);
  assert.equal(reg.account.displayName, 'د. علي');
  assert.match(reg.account.code, /^[A-Za-z0-9]{8}$/);
  assert.match(reg.recoveryKey, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal((await rpc('register', { p_username: user, p_password: 'secret12', p_display_name: 'x y', p_subject: 'y' })).error, 'USERNAME_TAKEN');

  assert.equal((await rpc('login', { p_username: user, p_password: 'wrong-pass' })).error, 'BAD_LOGIN');
  assert.equal((await rpc('login', { p_username: 'nobody-' + user, p_password: 'wrong-pass' })).error, 'BAD_LOGIN');
  const li = await rpc('login', { p_username: user, p_password: 'secret12' });
  assert.equal(li.account.id, reg.account.id);
  assert.equal((await rpc('me', { p_token: li.token })).account.code, reg.account.code);
  assert.equal((await rpc('me', { p_token: 'f'.repeat(64) })).error, 'AUTH');

  const up = await rpc('update_profile', { p_token: li.token, p_display_name: 'د. علي حسن', p_subject: 'فيزياء' });
  assert.equal(up.account.subject, 'فيزياء');
  assert.equal((await rpc('change_password', { p_token: li.token, p_old: 'nope-nope', p_new: 'newpass12' })).error, 'BAD_PASSWORD');
  assert.equal((await rpc('change_password', { p_token: li.token, p_old: 'secret12', p_new: 'newpass12' })).ok, true);
  assert.equal((await rpc('me', { p_token: reg.token })).error, 'AUTH', 'other logins end after a password change');
  assert.equal((await rpc('me', { p_token: li.token })).account.id, reg.account.id);
  const nk = await rpc('new_recovery', { p_token: li.token, p_password: 'newpass12' });
  assert.match(nk.recoveryKey, /^[A-Z2-9]{4}-/);
  assert.equal((await rpc('recover', { p_username: user, p_recovery_key: reg.recoveryKey, p_new_password: 'another12' })).error, 'BAD_RECOVERY');
  const rc = await rpc('recover', { p_username: user, p_recovery_key: nk.recoveryKey.toLowerCase().replace(/-/g, ' '), p_new_password: 'another12' });
  assert.ok(rc.token);
  assert.equal((await rpc('me', { p_token: li.token })).error, 'AUTH');
  assert.equal((await rpc('logout', { p_token: rc.token })).ok, true);
  assert.equal((await rpc('me', { p_token: rc.token })).error, 'AUTH');

  for (let i = 0; i < 8; i++) await rpc('login', { p_username: user, p_password: 'bad-' + i });
  const locked = await rpc('login', { p_username: user, p_password: 'another12' });
  assert.equal(locked.error, 'LOCKED');
  assert.ok(locked.retryAfter > 0);
});

test('documents: push, conflicts and pull', async () => {
  const reg = await rpc('register', { p_username: uniq(), p_password: 'secret12', p_display_name: 'أستاذ', p_subject: 'كيمياء' });
  const t = reg.token;
  const p1 = await rpc('push', { p_token: t, p_docs: [
    { key: 'acct', base: 0, data: { settings: { rotateSeconds: 2 }, su: 1, profile: { displayName: 'أستاذ', subject: 'كيمياء' }, pu: 1 } },
    { key: 'sec:abcd1234', base: 0, data: { id: 'abcd1234', shift: 'morning', name: 'أ', u: 5 } },
    { key: 'bad key', base: 0, data: {} },
  ] });
  assert.equal(p1.results.length, 3);
  assert.ok(p1.results[0].ok && p1.results[1].ok);
  assert.equal(p1.results[2].error, 'BAD_INPUT');
  const revAcct = p1.results[0].rev;
  const stale = await rpc('push', { p_token: t, p_docs: [{ key: 'acct', base: 0, data: { su: 2 } }] });
  assert.equal(stale.results[0].conflict, true);
  assert.equal(stale.results[0].rev, revAcct);
  assert.equal(stale.results[0].data.profile.subject, 'كيمياء');
  const p2 = await rpc('push', { p_token: t, p_docs: [{ key: 'sec:abcd1234', base: p1.results[1].rev, data: { id: 'abcd1234', del: 1, u: 9 }, deleted: true }] });
  assert.ok(p2.results[0].ok);
  const all = await rpc('pull', { p_token: t, p_since: 0 });
  assert.equal(all.docs.length, 2);
  assert.equal(all.more, false);
  const sec = all.docs.find((d) => d.key === 'sec:abcd1234');
  assert.equal(sec.deleted, true);
  assert.equal(sec.data.del, 1);
  assert.equal(all.rev, p2.results[0].rev);
  assert.equal((await rpc('pull', { p_token: t, p_since: all.rev })).docs.length, 0);
  // another teacher cannot see these documents
  const other = await rpc('register', { p_username: uniq(), p_password: 'secret12', p_display_name: 'آخر', p_subject: 'أحياء' });
  assert.equal((await rpc('pull', { p_token: other.token, p_since: 0 })).docs.length, 0);
  assert.equal((await rpc('pull', { p_token: 'x', p_since: 0 })).error, 'AUTH');
});

test('student scans: submit, inbox, resolve, result, limits', async () => {
  const reg = await rpc('register', { p_username: uniq(), p_password: 'secret12', p_display_name: 'أستاذ', p_subject: 'تاريخ' });
  const code = reg.account.code;
  const dev = 'device-' + uniq();
  assert.equal((await rpc('submit', { p_code: 'ZZZZZZZZ', p_sid: 'SESS000001', p_kind: 'scan', p_body: {}, p_device: dev })).error, 'UNKNOWN');
  assert.equal((await rpc('submit', { p_code: code, p_sid: 'x', p_kind: 'scan', p_body: {}, p_device: dev })).error, 'BAD_REQUEST');
  assert.equal((await rpc('submit', { p_code: code, p_sid: 'SESS000001', p_kind: 'scan', p_body: { big: 'x'.repeat(5000) }, p_device: dev })).error, 'BAD_REQUEST');
  const s = await rpc('submit', { p_code: code, p_sid: 'SESS000001', p_kind: 'scan', p_body: { step: 3, tok: 'abc', dev, ch: 'lan', ip: '1.2.3.4', host: 'forged' }, p_device: dev });
  assert.ok(s.id && s.receipt, JSON.stringify(s));
  assert.equal((await rpc('result', { p_id: s.id, p_receipt: 'wrong' })).error, 'NOT_FOUND');
  assert.equal((await rpc('result', { p_id: s.id, p_receipt: s.receipt })).done, false);
  const inbox = await rpc('inbox', { p_token: reg.token });
  assert.equal(inbox.items.length, 1);
  const it = inbox.items[0];
  assert.equal(it.sid, 'SESS000001');
  assert.equal(it.body.step, 3);
  assert.equal(it.body.ch, undefined, 'the phone cannot choose its channel');
  assert.equal(it.body.ip, undefined);
  assert.equal(it.ch, BACKEND === 'supabase' ? 'web' : 'lan');
  if (BACKEND === 'local') {
    assert.equal(it.ip, '127.0.0.1');
    assert.equal(it.body.host, new URL(base).host, 'the address of this PC the phone used');
  } else {
    assert.equal(it.body.host, undefined);
  }
  assert.ok(Math.abs(it.receivedAt - Date.now()) < 60_000);
  const res = await rpc('resolve', { p_token: reg.token, p_results: [{ id: it.id, result: { ok: true, message: 'تم تسجيل حضورك بنجاح' } }] });
  assert.equal(res.n, 1);
  assert.equal((await rpc('resolve', { p_token: reg.token, p_results: [{ id: it.id, result: { ok: false } }] })).n, 0, 'first decision wins');
  const done = await rpc('result', { p_id: s.id, p_receipt: s.receipt });
  assert.equal(done.done, true);
  assert.equal(done.result.message, 'تم تسجيل حضورك بنجاح');
  assert.equal((await rpc('inbox', { p_token: reg.token })).items.length, 0);
  // another teacher cannot resolve this teacher's scans
  const other = await rpc('register', { p_username: uniq(), p_password: 'secret12', p_display_name: 'آخر', p_subject: 'أحياء' });
  const s2 = await rpc('submit', { p_code: code, p_sid: 'SESS000001', p_kind: 'claim', p_body: { ticket: 't' }, p_device: dev });
  assert.equal((await rpc('resolve', { p_token: other.token, p_results: [{ id: s2.id, result: { ok: true } }] })).n, 0);
  // items the teacher's page set aside (scans for lectures it does not know yet) can be skipped
  const s3 = await rpc('submit', { p_code: code, p_sid: 'SESS000002', p_kind: 'scan', p_body: { step: 1 }, p_device: dev });
  const all = (await rpc('inbox', { p_token: reg.token })).items.map((x) => x.id);
  assert.deepEqual(all.sort(), [s2.id, s3.id].sort());
  const rest = (await rpc('inbox', { p_token: reg.token, p_limit: 1, p_skip: [s2.id] })).items.map((x) => x.id);
  assert.deepEqual(rest, [s3.id], 'skipped items do not use up the page');
  assert.equal((await rpc('inbox', { p_token: reg.token, p_skip: [s2.id, s3.id] })).items.length, 0);
  // one phone cannot flood the inbox
  let last;
  for (let i = 0; i < 20; i++) last = await rpc('submit', { p_code: code, p_sid: 'SESS000001', p_kind: 'scan', p_body: { i }, p_device: dev });
  assert.equal(last.error, 'RATE');
});

test('one phone per student: the sign-in and the scans follow the link made by any teacher', async () => {
  const ch = BACKEND === 'supabase' ? 'web' : 'lan';
  const n = String(Date.now()).slice(-7) + String(Math.floor(Math.random() * 900) + 100);
  const t0 = Date.now() - 1_000_000;
  const S = { no: `${n}1`, name: 'أحمد علي حسين', phone: '07701110001' };
  const F = { no: `${n}2`, name: 'زينب كريم عبد الله', phone: '07701110002' };
  const N = { no: `${n}3`, name: 'مريم سعد', phone: '' };
  const phone = (k) => `phone${k}-${n}`;
  const teacher = async (subject) => {
    const reg = await rpc('register', { p_username: uniq(), p_password: 'secret12', p_display_name: 'أستاذ', p_subject: subject });
    const revs = {};
    /** Save documents the way the teacher's page does. */
    const put = async (docs) => {
      const res = await rpc('push', { p_token: reg.token, p_docs: Object.entries(docs).map(([key, data]) => ({ key, base: revs[key] || 0, data })) });
      for (const r of res.results) { assert.ok(r.ok, JSON.stringify(r)); revs[r.key] = r.rev; }
    };
    const stu = (s, extra = {}) => ({ [`stu:st${s.no}`]: { id: `st${s.no}`, sectionId: 'sec1', name: s.name, studentNo: s.no, phone: s.phone, devices: {}, ...extra } });
    return { code: reg.account.code, put, stu };
  };
  const link = (k, at, extra = {}) => ({ devices: { [ch]: { id: phone(k), at, ...extra } } });
  const ip = { 'x-forwarded-for': `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.7` };
  const login = (s, k, ph = s.phone) => rpc('student_login', { p_exam: s.no, p_phone: ph, ...(k ? { p_dev: phone(k) } : {}) }, undefined, ip);
  const submit = (t, s, k) => rpc('submit', { p_code: t.code, p_sid: 'SESS000001', p_kind: 'scan', p_body: { step: 1, tok: 'x', dev: phone(k), ex: s.no, ph: s.phone.slice(1), host: 'forged' }, p_device: phone(k) });

  const x = await teacher('رياضيات');
  const y = await teacher('فيزياء');
  await x.put({ ...x.stu(S), ...x.stu(F), ...x.stu(N) });
  await y.put({ ...y.stu(S), ...y.stu(F) });
  let r = await login(S, 'A');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.bound, false);

  // the first accepted scan with teacher X linked S to phone A
  await x.put(x.stu(S, link('A', t0)));
  assert.equal((await login(S, 'A')).bound, true);
  assert.equal((await login(S, 'B')).error, 'ACCOUNT_BOUND', 'the account does not open on another phone');
  assert.equal((await login(S, 'B', '07709999999')).error, 'BAD_PHONE', 'and says nothing more to someone guessing');
  r = await login(F, 'A');
  assert.equal(r.error, 'DEVICE_LOCKED', 'another student cannot use the phone');
  assert.equal(r.name, S.name);
  r = await login(S);
  assert.equal(r.ok, true, 'a student page from before the lock still signs in');
  assert.equal(typeof r.bound, 'object');
  for (let i = 0; i < 20; i++) assert.equal((await login(S, 'A')).ok, true, 'a linked phone can ask as often as it likes');

  // the same for scans, whichever teacher receives them
  assert.equal((await submit(y, F, 'A')).error, 'DEVICE_LOCKED');
  assert.equal((await submit(y, S, 'B')).error, 'ACCOUNT_BOUND');
  assert.ok((await submit(y, S, 'A')).id);
  // a teacher who turned "one phone per student" off is left out, both ways
  await y.put({ acct: { settings: { deviceBinding: false }, su: 1, profile: {}, pu: 1 } });
  assert.ok((await submit(y, F, 'A')).id);
  await y.put(y.stu(F, link('Z', t0)));
  assert.equal((await login(F, 'C')).bound, false);
  await y.put({ acct: { settings: { deviceBinding: true }, su: 2, profile: {}, pu: 1 }, ...y.stu(F) });

  // no phone number in the list: the same exam number can be another student of another teacher, so nobody is refused
  await x.put(x.stu(N, link('D', t0)));
  assert.equal((await login(N, 'E', '07805555555')).bound, false);
  assert.equal((await login(N, 'D', '07805555555')).bound, true);

  // S has a new phone: X removes the link, and the old link with Y no longer counts for the sign-in
  await y.put(y.stu(S, link('A', t0 + 5000)));
  assert.equal((await login(S, 'B')).error, 'ACCOUNT_BOUND');
  await x.put(x.stu(S, { released: { [ch]: { id: phone('A'), at: t0 }, at: t0 + 10_000 } }));
  assert.equal((await login(S, 'B')).bound, false);
  r = await login(S, 'A');
  assert.equal(r.bound, false);
  assert.equal(r.releasedAt, t0 + 10_000, 'the old phone hears that it was released');
  assert.equal((await login(F, 'A')).ok, true, 'the old phone is free');
  // registered with X from the new phone; Y removes the old link later: the new one stays
  await x.put(x.stu(S, { ...link('B', t0 + 20_000), released: { [ch]: { id: phone('A'), at: t0 }, at: t0 + 10_000 } }));
  await y.put(y.stu(S, { released: { [ch]: { id: phone('A'), at: t0 + 5000 }, at: t0 + 30_000 } }));
  assert.equal((await login(S, 'B')).bound, true);
  assert.equal((await login(S, 'A')).error, 'ACCOUNT_BOUND');
  assert.equal((await login(F, 'B')).error, 'DEVICE_LOCKED');
  // a teacher who has no phone linked for S allows a new one: every older link goes
  await y.put(y.stu(S, { released: { at: t0 + 40_000 } }));
  assert.equal((await login(S, 'C')).bound, false);

  if (BACKEND === 'supabase') {
    // a teacher's PC with a wrong clock (a link from next year): any other teacher can still release it
    await y.put(y.stu(S, link('W', Date.now() + 365 * 86400_000)));
    assert.equal((await login(S, 'C')).error, 'ACCOUNT_BOUND');
    await x.put(x.stu(S, { released: { at: Date.now() + 1000 } }));
    assert.equal((await login(S, 'C')).bound, false);
  } else {
    // the hall PC joined another network: phones have a new id for its new address, and are not refused for the old one
    await x.put(x.stu(S, link('B', t0 + 50_000, { host: new URL(base).host })));
    assert.equal((await login(S, 'C')).error, 'ACCOUNT_BOUND');
    await x.put(x.stu(S, link('B', t0 + 50_000, { host: '10.9.9.9:7676' })));
    assert.equal((await login(S, 'C')).bound, false);
  }
});

test('student sign-in: exam number and phone from a teacher list', async () => {
  const reg = await rpc('register', { p_username: uniq(), p_password: 'secret12', p_display_name: 'أستاذ', p_subject: 'رياضيات' });
  const n = String(Date.now()).slice(-7) + String(Math.floor(Math.random() * 900) + 100);
  const ex = (i) => `${n}${i}`;
  const stu = (i, name, phone, extra = {}) => ({ key: `stu:st${n}${i}`, base: 0, data: { id: `st${n}${i}`, sectionId: 'sec1', name, studentNo: ex(i), phone, devices: {}, ...extra } });
  const pushed = await rpc('push', { p_token: reg.token, p_docs: [
    stu(1, 'أحمد علي حسين', '07701110001'),
    stu(2, 'زينب كريم', ''),
    stu(3, 'محمد جاسم', '07701110003'),
    { ...stu(4, 'محذوف', '07701110004'), deleted: true },
  ] });
  assert.ok(pushed.results.every((r) => r.ok), JSON.stringify(pushed));
  // a different address for every run, so the address limits of earlier runs do not count (Supabase reads x-forwarded-for)
  const ip = () => ({ 'x-forwarded-for': `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });
  const me = ip();
  const login = (exam, phone, h = me) => rpc('student_login', { p_exam: exam, p_phone: phone }, undefined, h);

  // written differently: Arabic digits, +964, spaces, an invisible mark from a copied cell
  const arabic = ex(1).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
  const ok = await login(`\u200f${arabic} `, '+964 770 111 0001');
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.name, 'أحمد علي حسين');
  assert.equal(ok.exam, ex(1));
  assert.equal(ok.phoneListed, true);
  assert.equal((await login(ex(1), '07709999999')).error, 'BAD_PHONE');
  assert.equal((await login(ex(3), '')).error, 'BAD_PHONE');
  assert.equal((await login(`${n}99`, '07701110001')).error, 'NO_EXAM');
  assert.equal((await login(ex(4), '07701110004')).error, 'NO_EXAM', 'a deleted student cannot sign in');
  assert.equal((await login('  ', '07701110001')).error, 'BAD_INPUT');
  // no phone in the list: the exam number alone signs in
  const open = await login(ex(2), '07805555555');
  assert.equal(open.ok, true);
  assert.equal(open.name, 'زينب كريم');
  assert.equal(open.phoneListed, false);
  // the list changes: the teacher adds the phone
  const pulled = await rpc('pull', { p_token: reg.token, p_since: 0 });
  const doc2 = pulled.docs.find((d) => d.key === `stu:st${n}2`);
  await rpc('push', { p_token: reg.token, p_docs: [{ key: doc2.key, base: doc2.rev, data: { ...doc2.data, phone: '07801112222' } }] });
  assert.equal((await login(ex(2), '07805555555')).error, 'BAD_PHONE');
  assert.equal((await login(ex(2), '7801112222')).ok, true);

  // guessing the phone of one exam number is limited
  let last;
  for (let i = 0; i < 16; i++) last = await login(ex(3), `0770000${String(i).padStart(4, '0')}`, ip());
  assert.equal(last.error, 'RATE');
  // and so are many wrong numbers from one address (the hall server sees all these requests from 127.0.0.1,
  // so the wrong numbers above count too)
  const bad = ip();
  let tries = 0;
  do { last = await login(`${n}9${tries}`, '07701110001', bad); tries++; } while (last.error === 'NO_EXAM' && tries < 80);
  assert.equal(last.error, 'RATE');
  assert.ok(tries > (BACKEND === 'local' ? 30 : 60), `limited after ${tries} tries`);
  assert.equal((await login(ex(1), '07701110001', bad)).error, 'RATE');
  if (BACKEND === 'supabase') assert.equal((await login(ex(1), '07701110001', ip())).ok, true, 'other addresses are not affected');
});

test('linking: same account id and code on both servers, delete account', async () => {
  const id = crypto.randomUUID();
  const reg = await rpc('register', { p_username: uniq(), p_password: 'secret12', p_display_name: 'مرتبط', p_subject: 'لغة', p_id: id, p_code: 'Ab3dE5gH' + '' });
  if (reg.error === 'USERNAME_TAKEN') return;
  assert.equal(reg.account.id, id);
  assert.equal((await rpc('register', { p_username: uniq(), p_password: 'secret12', p_display_name: 'مكرر', p_subject: 'لغة', p_id: id })).error, 'EXISTS');
  assert.equal((await rpc('delete_account', { p_token: reg.token, p_password: 'bad-pass' })).error, 'BAD_PASSWORD');
  assert.equal((await rpc('delete_account', { p_token: reg.token, p_password: 'secret12' })).ok, true);
  assert.equal((await rpc('me', { p_token: reg.token })).error, 'AUTH');
});

test('local server only: adopt a website account, teacher functions stay on this PC', { skip: BACKEND !== 'local' }, async () => {
  const id = crypto.randomUUID();
  const user = uniq();
  const ad = await rpc('adopt', { p_account: { id, username: user, displayName: 'من الموقع', subject: 'رسم', code: 'Qw3rTy7u' }, p_password: 'cloudpass1' });
  assert.equal(ad.account.id, id);
  assert.equal(ad.account.code, 'Qw3rTy7u');
  assert.ok((await rpc('login', { p_username: user, p_password: 'cloudpass1' })).token);
  const again = await rpc('adopt', { p_account: { id, username: user, displayName: 'من الموقع', subject: 'رسم', code: 'Qw3rTy7u' }, p_password: 'changed99' });
  assert.ok(again.token);
  assert.equal((await rpc('login', { p_username: user, p_password: 'cloudpass1' })).error, 'BAD_LOGIN');
  assert.equal((await rpc('recover', { p_username: user, p_recovery_key: 'AAAA-AAAA-AAAA', p_new_password: 'x12345678' })).error, 'BAD_RECOVERY');
  // reach the server through the network address, like a student's phone does
  const lan = Object.values(networkInterfaces()).flat().find((n) => n && n.family === 'IPv4' && !n.internal);
  if (lan) {
    const port = new URL(base).port;
    const blocked = await rpc('login', { p_username: user, p_password: 'changed99' }, `http://${lan.address}:${port}/api/rpc/login`);
    assert.equal(blocked.error, 'LOCAL_ONLY');
    const t = await rpc('time', {}, `http://${lan.address}:${port}/api/rpc/time`);
    assert.ok(t.now);
    const info = await (await fetch(`http://${lan.address}:${port}/api/info`)).json();
    assert.equal(info.local, false);
  }
  const cfg = await (await fetch(`${base}/config.js`)).text();
  assert.match(cfg, /HADIR_CONFIG/);
  assert.match(cfg, /local:/);
  assert.equal((await fetch(`${base}/../../etc/passwd`)).status, 404);
  assert.equal((await fetch(`${base}/s/`)).status, 200);
});
