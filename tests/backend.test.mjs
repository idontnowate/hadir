// نفس الاختبارات تُشغَّل على الخادمين: Supabase (عبر PostgREST) والخادم المحلي (server.py)
//   BACKEND=supabase PGRST_URL=http://localhost:54330 PSQL="psql -d hadir" node --test tests/backend.test.mjs
//   BACKEND=local node --test tests/backend.test.mjs
//   BACKEND=local PUBLIC=1 node --test tests/backend.test.mjs      (خادم الجامعة: server.py --public)
// الانتظار 15 دقيقة بعد تسجيل الخروج يُختصر إلى ثوانٍ: الخادم المحلي بالخيار --wait-minutes، وقاعدة الاختبار بهذا الأمر:
//   create or replace function hadir__wait() returns interval language sql immutable as $$ select interval '3 seconds' $$;
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const BACKEND = process.env.BACKEND || 'local';
const PUBLIC = !!process.env.PUBLIC;
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PSQL = process.env.PSQL; // how to reach the database as its owner, for the functions of the administration
let base;
let proc;
let dataDir;

async function rpc(fn, params = {}, url, headers = PUBLIC ? address() : {}) {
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
  const data = dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hadir-srv-'));
  const port = 17000 + Math.floor(Math.random() * 2000);
  proc = spawn('python3', [path.join(ROOT, 'local', 'server.py'), '--port', String(port), '--data', data, '--no-browser', '--wait-minutes', '0.05', ...(PUBLIC ? ['--public'] : [])], { stdio: ['ignore', 'pipe', 'inherit'] });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { await fetch(`${base}/api/info`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('server did not start');
});

test.after(() => { if (proc) proc.kill(); });

const uniq = () => `t${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

/** The commands of the administration: SQL functions on Supabase, options of server.py on a server. */
function manage(sql, ...args) {
  if (BACKEND === 'supabase') return execFileSync(PSQL.split(' ')[0], [...PSQL.split(' ').slice(1), '-qAt', '-c', `select ${sql}`], { encoding: 'utf8' }).trim();
  const r = spawnSync('python3', [path.join(ROOT, 'local', 'server.py'), '--data', dataDir, ...args], { encoding: 'utf8' });
  assert.equal(r.stderr, '');
  return r.stdout.trim();
}

test('register, login, profile, recovery and lockout', async () => {
  const user = uniq();
  assert.equal((await rpc('register', { p_username: 'a', p_password: 'secret12', p_display_name: 'د. علي', p_subject: 'رياضيات' })).error, 'BAD_USERNAME');
  for (const easy of ['123', '123456', '٠١٢٣٤٥٦٧', '987654', 'aaaaaaa', 'QWERTY', 'Password1', 'abc123', user]) {
    assert.equal((await rpc('register', { p_username: user, p_password: easy, p_display_name: 'د. علي', p_subject: 'رياضيات' })).error, 'WEAK_PASSWORD', easy);
  }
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

  // wrong passwords close the account for the address they came from, and only sixty of them for everybody
  const cafe = address();
  for (let i = 0; i < 8; i++) assert.equal((await rpc('login', { p_username: user, p_password: 'bad-' + i }, undefined, cafe)).error, 'BAD_LOGIN');
  const locked = await rpc('login', { p_username: user, p_password: 'another12' }, undefined, cafe);
  assert.equal(locked.error, 'LOCKED');
  assert.ok(locked.retryAfter > 500 && locked.retryAfter <= 600, `wait ${locked.retryAfter} s`);
  assert.equal((await rpc('recover', { p_username: user, p_recovery_key: nk.recoveryKey, p_new_password: 'another34' }, undefined, cafe)).error, 'LOCKED', 'the key is not guessed there either');
  if (BACKEND === 'local' && !PUBLIC) return; // everybody comes from this computer
  const home = address();
  for (let i = 0; i < 3; i++) {
    for (let k = 0; k < 7; k++) await rpc('login', { p_username: user, p_password: 'typo-' + k }, undefined, home);
    assert.ok((await rpc('login', { p_username: user, p_password: 'another12' }, undefined, home)).token, 'elsewhere the right password opens it, and starts the count again');
  }
  const many = (await Promise.all(Array.from({ length: 40 }, () => rpc('login', { p_username: user, p_password: 'guess' }, undefined, address())))).map((r) => r.error);
  assert.ok(many.includes('BAD_LOGIN') && many.includes('LOCKED'), many.join(' '));
  assert.equal((await rpc('login', { p_username: user, p_password: 'another12' }, undefined, address())).error, 'LOCKED');
});

test('the password typed again before an important change cannot be guessed', async () => {
  const user = uniq();
  const reg = await rpc('register', { p_username: user, p_password: 'secret12', p_display_name: 'أستاذ', p_subject: 'لغة' });
  const said = [];
  for (let i = 0; i < 21; i++) {
    const [fn, params] = [['delete_account', { p_password: 'bad-' + i }], ['new_recovery', { p_password: 'bad-' + i }], ['change_password', { p_old: 'bad-' + i, p_new: 'newpass12' }]][i % 3];
    said.push((await rpc(fn, { p_token: reg.token, ...params })).error);
  }
  assert.deepEqual([said.filter((e) => e === 'BAD_PASSWORD').length, said[20]], [20, 'RATE']);
  assert.equal((await rpc('delete_account', { p_token: reg.token, p_password: 'secret12' })).error, 'RATE');
  assert.ok((await rpc('me', { p_token: reg.token })).account, 'nothing changed');
});

test('the administration: only those who know the registration word make an account, and a new recovery key', { skip: BACKEND === 'supabase' ? !PSQL : !PUBLIC }, async () => {
  const one = { p_password: 'secret12', p_display_name: 'أستاذ', p_subject: 'مادة' };
  const register = (more) => rpc('register', { ...one, p_username: uniq(), ...more }, undefined, address());
  const word = (w) => manage(`hadir__registration(${w == null ? 'null' : `'${w}'`})`, '--registration', w ?? '');
  try {
    assert.match(word('قسم'), /6 أحرف/, 'too short to be a secret');
    assert.equal((await rpc('time')).invite, false);
    assert.match(word('حاسوب المستنصرية ٢٠٢٦'), /إلا بهذه الكلمة/);
    assert.equal((await rpc('time')).invite, true);
    assert.equal((await register()).error, 'INVITE');
    assert.equal((await register({ p_invite: 'حاسوب' })).error, 'INVITE');
    const made = await register({ p_invite: ' حاسوب المستنصرية 2026' });
    assert.ok(made.token, 'spaces and the kind of digits do not matter');
    assert.ok(!JSON.stringify([await rpc('time'), made]).includes('حاسوب'), 'nobody is told the word');
    assert.match(manage(`hadir__new_key('nobody-at-all')`, '--new-key', 'nobody-at-all'), /لا يوجد/);
  } finally {
    word(null);
  }
  const reg = await register();
  assert.ok(reg.token, 'open again');
  const key = manage(`hadir__new_key('${reg.account.username.toUpperCase()}')`, '--new-key', reg.account.username.toUpperCase()).match(/[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}/)[0];
  assert.equal((await rpc('recover', { p_username: reg.account.username, p_recovery_key: reg.recoveryKey, p_new_password: 'another12' })).error, 'BAD_RECOVERY');
  assert.ok((await rpc('recover', { p_username: reg.account.username, p_recovery_key: key, p_new_password: 'another12' })).token);
  if (BACKEND === 'local') assert.ok(manage('', '--accounts').includes(reg.account.username));
});

test('website only: the functions and tables of the administration are closed to visitors', { skip: BACKEND !== 'supabase' }, async () => {
  for (const [fn, params] of [['registration', { p_word: null }], ['new_key', { p_username: 'ali' }], ['attempt', { p_account: crypto.randomUUID() }], ['retyped', { p_account: crypto.randomUUID(), p_password: 'x' }]]) {
    const r = await fetch(`${base}/rpc/hadir__${fn}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) });
    assert.ok([401, 403, 404].includes(r.status), `${fn}: ${r.status}`);
  }
  for (const table of ['config', 'accounts', 'rate', 'docs', 'seats']) {
    const r = await fetch(`${base}/hadir_${table}?limit=1`);
    assert.ok([401, 403, 404].includes(r.status), `${table}: ${r.status}`);
  }
});

test('documents: push, conflicts and pull', async () => {
  const reg = await rpc('register', { p_username: uniq(), p_password: 'secret12', p_display_name: 'أستاذ', p_subject: 'كيمياء' });
  const t = reg.token;
  const p1 = await rpc('push', { p_token: t, p_docs: [
    { key: 'acct', base: 0, data: { settings: { rotateSeconds: 2 }, su: 1, profile: { displayName: 'أستاذ', subject: 'كيمياء' }, pu: 1 } },
    { key: 'sec:abcd1234', base: 0, data: { id: 'abcd1234', shift: 'morning', name: 'أ', u: 5 } },
    { key: 'bad key', base: 0, data: {} },
    { key: 'sec:abcd1235' }, { key: 'sec:abcd1236', data: null }, { key: 'sec:abcd1237', data: [] }, {}, 5,
  ] });
  assert.equal(p1.results.length, 8);
  assert.ok(p1.results[0].ok && p1.results[1].ok);
  assert.ok(p1.results.slice(2).every((r) => r.error === 'BAD_INPUT'), 'a document without contents does not stop the others');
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
  for (const odd of [{ p_code: null }, { p_sid: null }, { p_kind: null }, { p_kind: 'x' }, { p_body: null }, { p_body: [] }, { p_device: null }, { p_device: '' }]) {
    assert.equal((await rpc('submit', { p_code: code, p_sid: 'SESS000001', p_kind: 'scan', p_body: {}, p_device: dev, ...odd })).error, 'BAD_REQUEST', JSON.stringify(odd));
  }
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
  assert.equal(it.ch, BACKEND === 'supabase' || PUBLIC ? 'web' : 'lan');
  if (PUBLIC) assert.equal(it.ip, null, 'a campus can show every phone with one address');
  else if (BACKEND === 'local') assert.equal(it.ip, '127.0.0.1');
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
  const push = async (docs) => {
    const res = await rpc('push', { p_token: reg.token, p_docs: docs.map((d) => ({ deleted: false, ...d, base: revs[d.key] || 0 })) });
    for (const r of res.results) { assert.ok(r.ok, JSON.stringify(r)); revs[r.key] = r.rev; }
  };
  const put = (students) => push(Object.entries(students).map(([id, x]) => ({
    key: `stu:test-${id}`, deleted: !!x.deleted,
    data: { id, sectionId: x.sec || 'sec1', name: x.name, studentNo: x.no, phone: x.phone || '', createdAt: x.at || 0, ...(x.code ? { code: x.code } : {}) },
  })));
  const inbox = async () => {
    const { items } = await rpc('inbox', { p_token: reg.token });
    await rpc('resolve', { p_token: reg.token, p_results: items.map((x) => ({ id: x.id, result: { ok: true } })) });
    return items.map((x) => x.body);
  };
  return { code: reg.account.code, id: reg.account.id, token: reg.token, push, put, inbox };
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
  assert.deepEqual([r.error, r.name], ['PHONE_OTHER', (await a.state()).name], 'told with the name this phone shows');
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

test('a student sees the attendance every teacher recorded', async () => {
  const n = digits();
  const DAY = 86400000;
  const t0 = Date.now() - 20 * DAY;
  const x = await teacher('رياضيات', 'د. علي');
  const y = await teacher('فيزياء', 'د. سعاد');
  const ses = (id, sec, day, records, more = {}) => ({ key: `ses:${id}`, data: { id, sectionId: sec, status: 'closed', startedAt: t0 + day * DAY, endedAt: t0 + day * DAY + 3600000, secret: 'ab'.repeat(32), records, ...more } });
  const here = (status) => ({ status, at: 1, dev: 'phone', ip: '1.2.3.4', ch: 'web', method: 'web' });
  await x.push([
    { key: 'acct', data: { settings: { absence: { planned: 30, notice: 5 }, inst: { university: 'x' } }, su: 1 } },
    { key: 'sec:sec1', data: { id: 'sec1', shift: 'morning', name: 'أ', stage: 'الثانية', planned: 20 } },
    ses('ses1', 'sec1', 1, { ahmad: here('present'), other: here('present') }),
    ses('ses2', 'sec1', 2, { ahmad: here('late') }),
    ses('ses3', 'sec1', 3, { other: here('present') }),
    ses('ses4', 'sec1', 4, { ahmad: here('excused') }),
    ses('ses5', 'sec1', 5, { ahmad: here('pending') }),
    ses('ses6', 'sec1', 6, { ahmad: here('present') }, { status: 'open', endedAt: null }),
    ses('ses7', 'sec2', 7, {}),
    { ...ses('ses8', 'sec1', 8, {}), deleted: true },
  ]);
  await x.put({ ahmad: { name: 'أحمد علي', no: `${n}1`, code: '482913' }, other: { name: 'زينب', no: `${n}2`, code: '551200' } });
  await y.push([{ key: 'sec:sec1', data: { id: 'sec1', shift: 'evening', name: 'ب' } }, ses('ses1', 'sec1', 1, {}), ses('ses2', 'sec1', 9, {})]);
  await y.put({ ahmad: { name: 'أحمد علي', no: `${n}1`, code: '482913', at: t0 + 5 * DAY } });
  const phone = phoneOf(`phoneR-${n}`);
  const report = () => rpc('student_report', { p_dev: phone.id });
  assert.deepEqual([(await report()).ok, (await report()).items], [false, undefined], 'nobody is signed in');
  assert.equal((await rpc('student_report', { p_dev: 'x' })).error, 'BAD_INPUT');
  assert.equal((await phone.login(`${n}1`, '482913')).ok, true);
  const r = await report();
  assert.deepEqual([r.ok, r.name, r.exam, r.items.length], [true, 'أحمد علي', `${n}1`, 2]);
  const a = r.items.find((i) => i.subject === 'رياضيات');
  assert.deepEqual([a.held, a.present, a.late, a.excused, a.absent, a.pending], [5, 1, 1, 1, 1, 1], 'closed lectures of the own section');
  assert.deepEqual([a.teacher, a.section, a.shift, a.stage, a.planned], ['د. علي', 'أ', 'morning', 'الثانية', 20]);
  assert.deepEqual([a.settings.absence, a.dept ?? null], [{ planned: 30, notice: 5 }, null]);
  assert.deepEqual(a.last.map((l) => l.status), ['pending', 'excused', 'absent', 'late', 'present'], 'the last one first');
  assert.equal(a.last[0].at, t0 + 5 * DAY);
  assert.deepEqual([typeof a.last[0].sid, r.items.every((i) => /^[A-Za-z0-9]{8}$/.test(i.acct))], ['string', true], 'the phone finds the lectures it registered in');
  const b = r.items.find((i) => i.subject === 'فيزياء');
  assert.deepEqual([b.held, b.absent, b.settings], [1, 1, {}], 'the lecture before the student was added does not count');
  assert.ok(!/secret|1\.2\.3\.4|"dev"/.test(JSON.stringify(r)));
  // a lecture from paper counts for the list it was entered with; a mark by hand counts whenever the student joined
  await y.push([ses('ses3', 'sec1', 2, {}, { enteredAt: t0 + 6 * DAY }), ses('ses4', 'sec1', 3, {}, { enteredAt: t0 + 4 * DAY }), ses('ses5', 'sec1', 4, { ahmad: here('present') })]);
  const c = (await report()).items.find((i) => i.subject === 'فيزياء');
  assert.deepEqual([c.held, c.absent, c.present, c.last.map((l) => l.sid)], [3, 2, 1, ['ses2', 'ses5', 'ses3']]);
  await y.push(['ses3', 'ses4', 'ses5'].map((id) => ({ ...ses(id, 'sec1', 2, {}), deleted: true })));
  // a document of one teacher that another program wrote badly does not hide the other subjects
  await y.push([{ key: 'ses:ses1', data: { id: 'ses1', sectionId: 'sec1', status: 'closed', startedAt: 'yesterday', records: [] } }]);
  assert.deepEqual((await report()).items.map((i) => i.subject), ['رياضيات']);
  await y.push([ses('ses1', 'sec1', 1, {})]);
  // a new code ends the sign-in, and with it the report
  await x.put({ ahmad: { name: 'أحمد علي', no: `${n}1`, code: '919191' } });
  assert.deepEqual((await report()).items.map((i) => i.subject), ['فيزياء']);
});

test('departments: a head accepts teachers, reads their attendance and gives them the official lists', async () => {
  const n = digits();
  const [head, ali, suad, stranger] = [await teacher('إدارة القسم', 'رئيس القسم'), await teacher('رياضيات', 'د. علي'), await teacher('فيزياء', 'د. سعاد'), await teacher('أحياء')];
  const call = (t, fn, params = {}) => rpc(fn, { p_token: t.token, ...params });
  const info = { department: 'قسم علوم الحاسوب', college: 'كلية العلوم', rules: { notice: 3, first: 5, final: 7, fail: 10, excused: 15 }, logo: 'data:image/png;base64,AAAA' };
  assert.equal((await call(head, 'dept')).dept, null);
  assert.equal((await call(head, 'dept_create', { p_info: { department: ' ' } })).error, 'BAD_DEPT');
  assert.equal((await call(head, 'dept_create', { p_info: { department: 'x'.repeat(20), logo: 'x'.repeat(200001) } })).error, 'BAD_DEPT');
  let d = (await call(head, 'dept_create', { p_info: info })).dept;
  assert.deepEqual([d.role, d.info, d.heads, d.members.map((m) => m.role)], ['head', info, ['رئيس القسم'], ['head']]);
  assert.match(d.code, /^[A-Z2-9]{8}$/);
  assert.equal((await call(head, 'dept_create', { p_info: info })).error, 'IN_DEPT');
  assert.equal((await call(head, 'dept', { p_at: d.at })).dept.info, undefined, 'not sent again to a page that has it');
  assert.deepEqual((await call(head, 'dept', { p_at: d.at - 1 })).dept.info, info);

  // joining needs the code and a head's consent
  assert.equal((await call(ali, 'dept_join', { p_code: 'AAAAAAAA' })).error, 'BAD_JOIN');
  let m = (await call(ali, 'dept_join', { p_code: ` ${d.code.slice(0, 4).toLowerCase()}-${d.code.slice(4)} ` })).dept;
  assert.deepEqual([m.role, m.info, m.code, m.members, m.lists], ['pending', { department: info.department, college: info.college }, undefined, undefined, undefined]);
  assert.equal((await call(ali, 'dept_join', { p_code: d.code })).error, 'IN_DEPT');
  assert.equal((await call(ali, 'dept_lists')).error, 'NO_DEPT');
  await ali.push([
    { key: 'acct', data: { settings: { absence: { planned: 30 }, inst: { head: 'x' }, rotateSeconds: 2 }, su: 1, profile: { displayName: 'د. علي', subject: 'رياضيات' }, pu: 1 } },
    { key: 'sec:sec1', data: { id: 'sec1', shift: 'morning', name: 'أ' } },
    { key: 'ses:ses1', data: { id: 'ses1', sectionId: 'sec1', status: 'closed', startedAt: 5, secret: 'topsecret', records: { s: { status: 'present', at: 4, dev: 'phone-id', ip: '10.9.8.7', ch: 'web' } } } },
  ]);
  await ali.put({ s: { name: 'أحمد علي', no: `${n}1`, code: '482913', phone: '07701110001' } });
  await suad.push([{ key: 'sec:sec1', data: { id: 'sec1', shift: 'evening', name: 'ب' } }]);
  let pull = await call(head, 'dept_pull', { p_since: {} });
  assert.deepEqual(pull.docs.filter((x) => x.acc !== head.id), [], 'nothing before the head accepts the teacher');
  for (const t of [ali, stranger]) for (const fn of ['dept_pull', 'dept_code']) assert.equal((await call(t, fn)).error, 'NOT_HEAD');
  assert.equal((await call(ali, 'dept_member', { p_account: ali.id, p_role: 'teacher' })).error, 'NOT_HEAD', 'nobody accepts themselves');
  assert.equal((await call(ali, 'dept_save', { p_info: info })).error, 'NOT_HEAD');
  assert.equal((await call(ali, 'dept_list_save', { p_docs: [] })).error, 'NOT_HEAD');
  d = (await call(head, 'dept_member', { p_account: ali.id, p_role: 'teacher' })).dept;
  assert.deepEqual(d.members.map((x) => [x.name, x.role]), [['رئيس القسم', 'head'], ['د. علي', 'teacher']]);

  // what the head reads
  pull = await call(head, 'dept_pull', { p_since: {} });
  const of = (key) => pull.docs.find((x) => x.acc === ali.id && x.key === key);
  assert.deepEqual(of('ses:ses1').data.records, { s: { status: 'present' } });
  assert.deepEqual(of('acct').data, { profile: { displayName: 'د. علي', subject: 'رياضيات' }, settings: { absence: { planned: 30 } } });
  assert.deepEqual([of('stu:test-s').data.name, of('stu:test-s').data.code], ['أحمد علي', undefined]);
  assert.ok(!/topsecret|482913|phone-id|10\.9\.8\.7/.test(JSON.stringify(pull)), 'neither secrets, codes nor phones');
  assert.deepEqual([pull.more, pull.dept.role], [false, 'head']);
  const since = Object.fromEntries(pull.docs.map((x) => [x.acc, Math.max(...pull.docs.filter((z) => z.acc === x.acc).map((z) => z.rev))]));
  assert.deepEqual((await call(head, 'dept_pull', { p_since: since })).docs, []);
  await ali.push([{ key: 'ses:ses1', data: { id: 'ses1', sectionId: 'sec1', status: 'closed', startedAt: 5, records: {} } }, { key: 'sec:sec1', deleted: true, data: { id: 'sec1', del: 1 } }]);
  assert.deepEqual((await call(head, 'dept_pull', { p_since: since })).docs.map((x) => [x.key, x.deleted]), [['ses:ses1', false], ['sec:sec1', true]]);

  // the student's page gets the rules of the department
  const phone = phoneOf(`phoneD-${n}`);
  await ali.push([{ key: 'sec:sec1', data: { id: 'sec1', shift: 'morning', name: 'أ' } }]);
  assert.equal((await phone.login(`${n}1`, '482913')).ok, true);
  assert.deepEqual((await rpc('student_report', { p_dev: phone.id })).items[0].dept, info.rules);

  // the official lists
  const grp = (id, students) => ({ key: `grp:${id}`, data: { id, stage: 'الثانية', shift: 'morning', name: 'أ', students } });
  for (const odd of [{ key: 'sec:abcd', data: {} }, { key: 'grp:abcd1234' }, { key: 'grp:abcd1234', data: null }, {}, 5]) {
    assert.equal((await call(head, 'dept_list_save', { p_docs: [odd] })).error, 'BAD_INPUT', JSON.stringify(odd));
  }
  let saved = await call(head, 'dept_list_save', { p_docs: [grp('group1', [{ id: 's1', name: 'أحمد علي', studentNo: `${n}1`, code: '482913' }]), grp('group2', [])] });
  assert.equal(saved.n, 2);
  m = (await call(ali, 'dept')).dept;
  assert.deepEqual([m.role, m.lists, m.code, m.members, m.heads, m.info], ['teacher', saved.lists, undefined, undefined, ['رئيس القسم'], info]);
  let lists = await call(ali, 'dept_lists');
  assert.deepEqual(lists.docs.map((x) => [x.key, x.data.students.length]), [['grp:group1', 1], ['grp:group2', 0]]);
  saved = await call(head, 'dept_list_save', { p_docs: [{ key: 'grp:group2', data: { id: 'group2' }, deleted: true }] });
  assert.deepEqual((await call(ali, 'dept_lists', { p_since: lists.docs.at(-1).rev })).docs.map((x) => [x.key, x.deleted]), [['grp:group2', true]]);
  assert.equal((await call(stranger, 'dept_lists')).error, 'NO_DEPT');

  // a new code, a second head, leaving; a head always remains
  const old = d.code;
  d = (await call(head, 'dept_code')).dept;
  assert.notEqual(d.code, old);
  assert.equal((await call(suad, 'dept_join', { p_code: old })).error, 'BAD_JOIN');
  assert.equal((await call(suad, 'dept_join', { p_code: d.code })).dept.role, 'pending');
  assert.equal((await call(head, 'dept_member', { p_account: head.id, p_role: 'none' })).error, 'LAST_HEAD');
  assert.equal((await call(head, 'dept_member', { p_account: head.id, p_role: 'teacher' })).error, 'LAST_HEAD');
  assert.equal((await call(head, 'delete_account', { p_password: 'secret12' })).error, 'LAST_HEAD');
  assert.equal((await call(head, 'dept_member', { p_account: stranger.id, p_role: 'none' })).error, 'NOT_FOUND');
  assert.equal((await call(head, 'dept_member', { p_account: ali.id, p_role: 'boss' })).error, 'BAD_INPUT');
  assert.equal((await call(head, 'dept_member', { p_account: ali.id, p_role: 'head' })).dept.members.filter((x) => x.role === 'head').length, 2);
  assert.equal((await call(ali, 'dept_pull', { p_since: {} })).dept.role, 'head');
  assert.equal((await call(ali, 'dept_member', { p_account: head.id, p_role: 'none' })).dept.members.length, 2, 'a head can remove another');
  assert.equal((await call(head, 'dept')).dept, null);
  assert.equal((await call(head, 'dept_pull')).error, 'NOT_HEAD');
  assert.equal((await call(suad, 'dept_member', { p_account: suad.id, p_role: 'none' })).dept, null, 'withdrawing the request');
  const changed = { ...info, department: 'قسم الرياضيات' };
  const before = (await call(ali, 'dept')).dept.at;
  d = (await call(ali, 'dept_save', { p_info: changed })).dept;
  assert.ok(d.at > before && d.info.department === 'قسم الرياضيات');
  assert.equal((await call(ali, 'dept_delete', { p_password: 'wrong-one' })).error, 'BAD_PASSWORD');
  assert.equal((await call(ali, 'dept_delete', { p_password: 'secret12' })).ok, true);
  assert.equal((await call(ali, 'dept')).dept, null);
  // the last head's account goes, and an empty department with it
  d = (await call(suad, 'dept_create', { p_info: info })).dept;
  assert.equal((await call(stranger, 'dept_join', { p_code: d.code })).dept.role, 'pending');
  assert.equal((await call(suad, 'delete_account', { p_password: 'secret12' })).ok, true);
  assert.equal((await call(stranger, 'dept')).dept, null);
});

// the hall server sees every request from 127.0.0.1: after this test nobody signs in there for a while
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
  assert.ok(tries > (BACKEND === 'local' && !PUBLIC ? 150 : 200), `limited after ${tries} tries`);
  assert.equal((await one.login(`${n}3`, '661300')).error, 'RATE');
  if (BACKEND === 'supabase' || PUBLIC) assert.equal((await phoneOf(`phoneM-${n}`).login(`${n}3`, '661300')).ok, true, 'other addresses are not affected');
});

test('website only: pages from before the personal codes keep working until they are updated', { skip: BACKEND !== 'supabase' }, async () => {
  const n = digits();
  const x = await teacher('رياضيات');
  await x.put({ s: { name: 'أحمد علي حسين', no: `${n}1`, phone: '07701110001' }, f: { name: 'زينب كريم', no: `${n}2` }, m: { name: 'محمد جاسم', no: `${n}3`, phone: '07701110003', code: '482913' } });
  const dev = `phoneO-${n}`;
  const login = (no, phone) => rpc('student_login', { p_exam: no, p_phone: phone, p_dev: dev }, undefined, address());
  const r = await login(`${n}1`, '+964 770 111 0001');
  assert.deepEqual([r.ok, r.name, r.phoneListed], [true, 'أحمد علي حسين', true]);
  assert.equal((await login(`${n}1`, '07709999999')).error, 'BAD_PHONE');
  assert.equal((await login(`${n}2`, '07709999999')).phoneListed, false);
  assert.equal((await rpc('student_state', { p_dev: dev })).ok, false, 'the phone number opens no account');
  const coded = [await login(`${n}3`, '07701110003'), await login(`${n}3`, '')];
  assert.deepEqual(coded.map((c) => c.error), ['OLD_PAGE', 'OLD_PAGE'], 'a student who has a code is not named to somebody who only has the numbers');
  assert.ok(!JSON.stringify(coded).includes('محمد'));
  // their scans reach the teacher's page as they are
  assert.ok((await rpc('submit', { p_code: x.code, p_sid: 'SESS000001', p_kind: 'scan', p_body: { step: 1, tok: 'x', dev, ex: `${n}1`, ph: '7701110001', auth: { ex: 'x' } }, p_device: dev })).id);
  const [body] = await x.inbox();
  assert.deepEqual([body.dev, body.ex, body.ph, body.auth], [dev, `${n}1`, '7701110001', undefined]);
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

test('server.py only: the files of the site are sent compressed, and only when they changed', { skip: BACKEND !== 'local' }, async () => {
  const get = (p, headers = {}) => fetch(base + p, { headers });
  const a = await get('/s/student.js');
  assert.equal(a.headers.get('content-encoding'), 'gzip');
  assert.equal(await a.text(), fs.readFileSync(path.join(ROOT, 'site/s/student.js'), 'utf8'));
  const plain = await get('/s/student.js', { 'accept-encoding': 'identity' });
  assert.equal(plain.headers.get('content-encoding'), null);
  assert.equal(Number(plain.headers.get('content-length')), fs.statSync(path.join(ROOT, 'site/s/student.js')).size);
  const same = await get('/s/student.js', { 'if-none-match': a.headers.get('etag') });
  assert.equal(same.status, 304);
  assert.equal((await get('/s/student.js', { 'if-none-match': '"old"' })).status, 200);
  assert.equal(Buffer.compare(Buffer.from(await (await get('/assets/icon-192.png')).arrayBuffer()), fs.readFileSync(path.join(ROOT, 'site/assets/icon-192.png'))), 0);
});

test('the server of a university: open to teachers everywhere, limits per address, nothing about its network', { skip: !PUBLIC }, async () => {
  const user = uniq();
  const at = address();
  const one = { p_password: 'secret12', p_display_name: 'أستاذ', p_subject: 'مادة' };
  const reg = await rpc('register', { ...one, p_username: user }, undefined, at);
  assert.ok(reg.token, JSON.stringify(reg));
  let last;
  // a training day: every teacher of a college behind one address
  for (let i = 0; i < 99; i++) last = await rpc('register', { ...one, p_username: user }, undefined, at);
  assert.equal(last.error, 'USERNAME_TAKEN');
  assert.equal((await rpc('register', { ...one, p_username: `${user}-1` }, undefined, at)).error, 'RATE', '100 an hour from one address');
  // the web server in front adds the address it saw at the end: what the visitor wrote before it does not count
  assert.equal((await rpc('register', { ...one, p_username: `${user}-x` }, undefined, { 'x-forwarded-for': `1.2.3.4, ${at['x-forwarded-for']}` })).error, 'RATE');
  assert.ok((await rpc('register', { ...one, p_username: `${user}-y` })).token, 'other addresses are not affected');
  // many guesses at the same moment count too, and nobody waits for them
  const began = Date.now();
  const guesses = Promise.all(Array.from({ length: 24 }, (_, i) => rpc('login', { p_username: user, p_password: `wrong-${i}` }, undefined, at)));
  await rpc('time');
  const waited = Date.now() - began;
  const said = (await guesses).map((r) => r.error);
  assert.equal(said.filter((x) => x === 'BAD_LOGIN').length, 8);
  assert.equal(said.filter((x) => x === 'LOCKED').length, 16);
  assert.ok(waited < 400, `waited ${waited} ms`);
  assert.equal((await rpc('login', { p_username: user, p_password: 'secret12' }, undefined, at)).error, 'LOCKED');
  assert.ok((await rpc('login', { p_username: user, p_password: 'secret12' })).token, 'the teacher signs in from elsewhere');
  for (const odd of ['/%00', '/assets/%0alogo.svg', '/s/..%2f..%2fserver.py', '/%2e%2e/server.py']) assert.equal((await fetch(base + odd)).status, 404, odd);
  assert.equal((await rpc('adopt', { p_account: { id: 'b3b3b3b3-1111-4222-8333-444455556666', username: `${user}-z`, displayName: 'من الموقع', subject: 'رسم', code: 'Qw3rTy7u' }, p_password: 'cloudpass1' })).error, 'LOCAL_ONLY');
  assert.deepEqual(Object.keys(await (await fetch(`${base}/api/info`)).json()).sort(), ['app', 'now', 'version']);
  assert.equal(await (await fetch(`${base}/config.js`)).text(), 'self.HADIR_CONFIG = { server: true };\n', 'the pages never talk to Supabase');
  assert.equal((await fetch(`${base}/`)).headers.get('x-frame-options'), 'DENY');
  const lan = Object.values(networkInterfaces()).flat().find((n) => n && n.family === 'IPv4' && !n.internal);
  if (lan) await assert.rejects(fetch(`http://${lan.address}:${new URL(base).port}/`), 'only the web server on this machine reaches it');
});

test('local server only: adopt a website account, teacher functions stay on this PC', { skip: BACKEND !== 'local' || PUBLIC }, async () => {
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
