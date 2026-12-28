// نفس الاختبارات تُشغَّل على الخادمين: Supabase (عبر PostgREST) والخادم المحلي (server.py)
//   BACKEND=supabase PGRST_URL=http://localhost:54330 node --test tests/backend.test.mjs
//   BACKEND=local node --test tests/backend.test.mjs
// الانتظار 15 دقيقة بعد تسجيل الخروج يُختصر إلى ثوانٍ: الخادم المحلي بالخيار --wait-minutes، وقاعدة الاختبار بهذا الأمر:
//   create or replace function hadir__wait() returns interval language sql immutable as $$ select interval '3 seconds' $$;
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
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
  proc = spawn('python3', [path.join(ROOT, 'local', 'server.py'), '--port', String(port), '--data', data, '--no-browser', '--wait-minutes', '0.05'], { stdio: ['ignore', 'pipe', 'inherit'] });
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
  const s = await rpc('submit', { p_code: code, p_sid: 'SESS000001', p_kind: 'scan', p_body: { step: 3, tok: 'abc', dev, ch: 'lan', ip: '1.2.3.4', host: 'forged', auth: { ex: '1', code: '123456' } }, p_device: dev });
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
  assert.equal(it.body.host, undefined);
  assert.equal(it.body.auth, undefined, 'nor the account');
  assert.equal(it.ch, BACKEND === 'supabase' ? 'web' : 'lan');
  if (BACKEND === 'local') assert.equal(it.ip, '127.0.0.1');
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

// ------------------------------------------------------------------ students' accounts
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const digits = () => String(Date.now()).slice(-7) + String(Math.floor(Math.random() * 900) + 100);
// a different address for every run, so that the address limits of earlier runs do not count (Supabase reads x-forwarded-for)
const address = () => ({ 'x-forwarded-for': `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });

/** A teacher with a list: put({ ahmad: {name, no, code, ...} }) saves students the way the teacher's page does. */
async function teacher(subject, displayName = 'أستاذ') {
  const reg = await rpc('register', { p_username: uniq(), p_password: 'secret12', p_display_name: displayName, p_subject: subject });
  const revs = {};
  const put = async (students) => {
    const docs = Object.entries(students).map(([id, x]) => ({
      key: `stu:test-${id}`, base: revs[`stu:test-${id}`] || 0, deleted: !!x.deleted,
      data: { id, sectionId: 'sec1', name: x.name, studentNo: x.no, phone: x.phone || '', ...(x.code ? { code: x.code } : {}) },
    }));
    const res = await rpc('push', { p_token: reg.token, p_docs: docs });
    for (const r of res.results) { assert.ok(r.ok, JSON.stringify(r)); revs[r.key] = r.rev; }
  };
  const inbox = async () => {
    const { items } = await rpc('inbox', { p_token: reg.token });
    await rpc('resolve', { p_token: reg.token, p_results: items.map((x) => ({ id: x.id, result: { ok: true } })) });
    return items.map((x) => x.body);
  };
  return { code: reg.account.code, put, inbox };
}

/** What the student page of one phone asks the server. */
function phoneOf(id) {
  const ip = address();
  return {
    id,
    login: (no, code, more = {}) => rpc('student_login', { p_exam: no, p_code: code, p_dev: id, ...more }, undefined, ip),
    state: () => rpc('student_state', { p_dev: id }),
    logout: () => rpc('student_logout', { p_dev: id }),
    scan: (t, body = {}) => rpc('submit', { p_code: t.code, p_sid: 'SESS000001', p_kind: 'scan', p_body: { v: 3, step: 1, tok: 'x', ...body }, p_device: id }),
  };
}

test('a student signs in with the exam number and the personal code', async () => {
  const n = digits();
  const x = await teacher('رياضيات', 'د. علي');
  const y = await teacher('فيزياء', 'د. سعاد');
  const z = await teacher('كيمياء');
  await x.put({
    ahmad: { name: 'أحمد علي حسين', no: `${n}1`, code: '482913' },
    zainab: { name: 'زينب كريم', no: `${n}2`, code: 'Ab-12 34' },
    gone: { name: 'محذوف', no: `${n}4`, code: '555555', deleted: true },
    // lists numbered 1, 2, 3... in each section: two students of one teacher with the same number
    ali: { name: 'علي (الشعبة أ)', no: `${n}7`, code: '111111' },
    omar: { name: 'عمر (الشعبة ب)', no: `${n}7`, code: '222222' },
  });
  await y.put({ ahmad: { name: 'احمد علي حسين', no: `${n}1`, code: '700700' }, sara: { name: 'سارة', no: `${n}5` } });
  const a = phoneOf(`phoneA-${n}`);
  assert.equal((await a.state()).ok, false);
  assert.equal((await a.state()).wait, 0);
  assert.equal((await a.scan(x)).error, 'LOGIN_REQUIRED');

  assert.equal((await a.login(`${n}1`, '482914')).error, 'BAD_CODE');
  assert.equal((await a.login(`${n}9`, '482913')).error, 'NO_EXAM');
  assert.equal((await a.login(`${n}4`, '555555')).error, 'NO_EXAM', 'a deleted student cannot sign in');
  assert.equal((await a.login(`${n}5`, '123456')).error, 'NO_CODE', 'the teacher has not made the codes yet');
  assert.equal((await a.login('  ', '482913')).error, 'BAD_INPUT');
  assert.equal((await a.login(`${n}1`, ' ')).error, 'BAD_INPUT');
  assert.equal((await rpc('student_login', { p_exam: `${n}1`, p_code: '482913', p_dev: 'x' })).error, 'BAD_INPUT');
  // written differently: Arabic digits, spaces, an invisible mark from a copied cell
  const arabic = (t) => t.replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
  let r = await a.login(`\u200f${arabic(`${n}1`)} `, arabic('482 913'));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.name, 'أحمد علي حسين');
  assert.equal(r.exam, `${n}1`);
  assert.ok(Math.abs(r.since - r.now) < 5000);
  assert.equal((await a.state()).name, 'أحمد علي حسين');
  assert.equal((await a.login(`${n}1`, '482913')).since, r.since, 'signing in again on the same phone changes nothing');

  // the scan reaches the teacher with the account that is open on the phone, whatever the phone says
  assert.ok((await a.scan(x, { auth: { ex: `${n}2`, code: 'ab1234' }, ex: `${n}2`, dev: 'forged', host: 'forged' })).id);
  const [body] = await x.inbox();
  assert.deepEqual(body.auth, { ex: `${n}1`, code: '482913', at: r.since });
  assert.equal(body.dev, createHash('sha256').update(a.id).digest('hex'), 'the teacher does not see the secret id of the phone');
  assert.equal(body.host, undefined);

  // another teacher has another code for the same student, and a third one does not know the student
  r = await a.scan(y);
  assert.deepEqual([r.error, r.teacher, r.subject], ['NEED_CODE', 'د. سعاد', 'فيزياء']);
  assert.equal((await a.login(`${n}1`, '482913', { p_teacher: y.code })).error, 'BAD_CODE');
  assert.equal((await a.login(`${n}1`, '700700', { p_teacher: 'ZZZZZZZZ' })).error, 'UNKNOWN');
  assert.equal((await a.login(`${n}1`, '700700', { p_teacher: y.code })).ok, true);
  assert.ok((await a.scan(y)).id);
  assert.ok((await a.scan(x)).id, 'the first teacher still knows the phone');
  assert.equal((await a.scan(z)).error, 'NOT_LISTED');

  // nobody else signs in on this phone meanwhile
  r = await a.login(`${n}2`, 'AB1234');
  assert.deepEqual([r.error, r.name], ['PHONE_OTHER', 'أحمد علي حسين']);
  const b = phoneOf(`phoneB-${n}`);
  assert.equal((await b.login(`${n}2`, 'AB1234')).ok, true, 'letters in either case');
  // the same number, not the same student
  const c = phoneOf(`phoneC-${n}`);
  assert.equal((await c.login(`${n}7`, '111111')).name, 'علي (الشعبة أ)');
  assert.equal((await c.login(`${n}7`, '222222')).error, 'PHONE_OTHER');
  assert.equal((await phoneOf(`phoneD-${n}`).login(`${n}7`, '222222')).name, 'عمر (الشعبة ب)');

  // the deanship's list came with the codes: one code for every teacher
  await x.put({ mariam: { name: 'مريم سعد', no: `${n}8`, code: '808080' } });
  await y.put({ mariam: { name: 'مريم سعد', no: `${n}8`, code: '808080' } });
  const e = phoneOf(`phoneE-${n}`);
  assert.equal((await e.login(`${n}8`, '808080')).ok, true);
  assert.ok((await e.scan(x)).id);
  assert.ok((await e.scan(y)).id);
});

test('signing out: nobody opens the account, and nobody uses the phone, until the time is over', async (t) => {
  const n = digits();
  const x = await teacher('رياضيات');
  const y = await teacher('فيزياء');
  const S = { name: 'أحمد علي حسين', no: `${n}1`, code: '482913' };
  const F = { name: 'زينب كريم', no: `${n}2`, code: '551200' };
  await x.put({ s: S, f: F });
  await y.put({ s: { ...S, code: '700700' } });
  const [a, b, c] = ['A', 'B', 'C'].map((k) => phoneOf(`phone${k}-${n}`));
  assert.equal((await a.login(S.no, S.code)).ok, true);
  assert.equal((await a.login(S.no, '700700')).ok, true);

  // open on another phone: it moves after the same time, and the first phone works until then
  let r = await b.login(S.no, S.code);
  assert.equal(r.error, 'ACCOUNT_OPEN');
  const wait = r.wait;
  assert.ok(wait > 0);
  assert.ok((await a.scan(x)).id);
  if (wait > 10) return t.diagnostic(`the wait is ${wait} s: the rest needs a shorter one (see the top of this file)`);
  assert.equal((await c.login(F.no, F.code)).ok, true);
  await sleep(wait * 1000 + 200);
  assert.ok((await a.scan(x)).id, 'the other phone did not come back');
  assert.equal((await b.login(S.no, S.code)).ok, true);
  assert.equal((await b.login(S.no, '700700')).ok, true, 'the accounts of all teachers move together');
  assert.equal((await a.scan(x)).error, 'LOGIN_REQUIRED');
  assert.equal((await a.state()).ok, false);
  assert.ok((await b.scan(x)).id);
  // the teacher's page learns until when the student had to wait, to decide about codes scanned meanwhile
  let last = (await x.inbox()).pop();
  assert.ok(last.auth.free <= last.auth.at && last.auth.free > last.auth.at - 5000, JSON.stringify(last.auth));

  // signing out
  assert.equal((await a.logout()).wait, 0, 'nobody was signed in on this phone');
  r = await b.logout();
  assert.equal(r.ok, false);
  assert.ok(Math.abs(r.wait - wait) <= 1, JSON.stringify(r));
  r = await b.scan(x);
  assert.equal(r.error, 'LOGIN_REQUIRED');
  assert.ok(r.wait > 0);
  assert.ok((await b.state()).wait > 0);
  for (const [phone, no, code, error] of [
    [b, S.no, S.code, 'PHONE_WAIT'], // the same student on the same phone
    [b, F.no, F.code, 'PHONE_WAIT'], // another student on this phone
    [a, S.no, S.code, 'ACCOUNT_WAIT'], // the student on another phone
    [a, S.no, '700700', 'ACCOUNT_WAIT'], // also with the other teacher
  ]) {
    r = await phone.login(no, code);
    assert.equal(r.error, error);
    assert.ok(r.wait > 0 && r.wait <= wait);
  }
  assert.equal((await a.login(S.no, '999999')).error, 'BAD_CODE', 'the wait is not told to somebody who does not have the code');
  await sleep(wait * 1000 + 200);
  assert.equal((await b.state()).wait, 0);
  assert.equal((await a.login(S.no, S.code)).ok, true);
  assert.equal((await b.login(F.no, F.code)).error, 'ACCOUNT_OPEN');
  await c.logout();
  await sleep(wait * 1000 + 200);
  assert.equal((await b.login(F.no, F.code)).ok, true, 'another student, after the time is over');
  assert.ok((await a.scan(x)).id);
  assert.ok((await b.scan(x)).id);
  for (last of (await x.inbox()).slice(-2)) assert.ok(last.auth.free > last.auth.at - 5000 && last.auth.free <= last.auth.at, JSON.stringify(last.auth));

  // a new code from the teacher ends the old sign-in at once, and opens without waiting
  await a.logout();
  assert.equal((await a.login(S.no, S.code)).error, 'PHONE_WAIT');
  await x.put({ s: { ...S, code: '919191' } });
  await y.put({ s: { ...S, code: '919191' } });
  assert.equal((await a.login(S.no, S.code)).error, 'BAD_CODE');
  assert.equal((await a.login(S.no, '919191')).ok, true);
  assert.ok((await a.scan(x)).id);
  assert.ok((await a.scan(y)).id);
  assert.equal((await x.inbox()).pop().auth.free, undefined, 'a new code: there was nothing to wait for');
  await x.put({ s: { ...S, code: '828282' } });
  assert.equal((await a.scan(x)).error, 'NEED_CODE', 'still signed in with the other teacher');
  await y.put({ s: { ...S, code: '828282' } });
  assert.equal((await a.scan(x)).error, 'LOGIN_REQUIRED');
  assert.equal((await phoneOf(`phoneZ-${n}`).login(S.no, '828282')).ok, true, 'on any phone');
});

test('guessing codes is limited', async () => {
  const n = digits();
  const x = await teacher('رياضيات');
  await x.put({ s: { name: 'أحمد علي حسين', no: `${n}1`, code: '482913' }, f: { name: 'زينب كريم', no: `${n}2`, code: '551200' }, m: { name: 'محمد جاسم', no: `${n}3`, code: '661300' } });
  const signedIn = phoneOf(`phoneS-${n}`);
  assert.equal((await signedIn.login(`${n}1`, '482913')).ok, true);
  // for one exam number, from any address
  let last;
  for (let i = 0; i < 11; i++) last = await phoneOf(`guess${i}-${n}`).login(`${n}1`, String(100000 + i));
  assert.equal(last.error, 'RATE');
  assert.equal((await phoneOf(`guessX-${n}`).login(`${n}1`, '482913')).error, 'RATE', 'the right code is not told either');
  assert.ok((await signedIn.scan(x)).id, 'the student who is signed in is not disturbed');
  assert.equal((await phoneOf(`phoneF-${n}`).login(`${n}2`, '551200')).ok, true, 'nor are the others');
  // and from one address (the hall server sees all these requests from 127.0.0.1, so the wrong codes above count too)
  const one = phoneOf(`guessY-${n}`);
  let tries = 0;
  do { last = await one.login(`${n}9${tries}`, '482913'); tries++; } while (last.error === 'NO_EXAM' && tries < 250);
  assert.equal(last.error, 'RATE');
  assert.ok(tries > (BACKEND === 'local' ? 150 : 200), `limited after ${tries} tries`);
  assert.equal((await one.login(`${n}3`, '661300')).error, 'RATE');
  if (BACKEND === 'supabase') assert.equal((await phoneOf(`phoneM-${n}`).login(`${n}3`, '661300')).ok, true, 'other addresses are not affected');
});

test('website only: pages from before the personal codes keep working until they are updated', { skip: BACKEND !== 'supabase' }, async () => {
  const n = digits();
  const x = await teacher('رياضيات');
  await x.put({ s: { name: 'أحمد علي حسين', no: `${n}1`, phone: '07701110001', code: '482913' }, f: { name: 'زينب كريم', no: `${n}2` } });
  const dev = `phoneO-${n}`;
  const login = (no, phone) => rpc('student_login', { p_exam: no, p_phone: phone, p_dev: dev }, undefined, address());
  const r = await login(`${n}1`, '+964 770 111 0001');
  assert.deepEqual([r.ok, r.name, r.phoneListed], [true, 'أحمد علي حسين', true]);
  assert.equal((await login(`${n}1`, '07709999999')).error, 'BAD_PHONE');
  assert.equal((await login(`${n}2`, '07709999999')).phoneListed, false);
  assert.equal((await rpc('student_state', { p_dev: dev })).ok, false, 'the phone number opens no account');
  // their scans reach the teacher's page as they are
  assert.ok((await rpc('submit', { p_code: x.code, p_sid: 'SESS000001', p_kind: 'scan', p_body: { step: 1, tok: 'x', dev, ex: `${n}1`, ph: '7701110001', auth: { ex: 'x' } }, p_device: dev })).id);
  const [body] = await x.inbox();
  assert.deepEqual([body.dev, body.ex, body.ph, body.auth], [dev, `${n}1`, '7701110001', undefined]);
  assert.equal((await rpc('time')).schema, 3);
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
