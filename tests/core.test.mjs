// اختبارات منطق الحضور المشترك (يُشغَّل بـ node --test)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';

import { sha256, hmacSha256, toHex, hexToBytes } from '../site/js/core/sha256.js';
import { tokenFor, verifyToken, stepAt, parseCode, extractCode, buildUrl } from '../site/js/core/tokens.js';
import { normalizeName, examKey, phoneKey, searchKey } from '../site/js/core/arabic.js';
import { TeacherData, mergeDoc, cleanCode, firstCode } from '../site/js/core/model.js';
import { Evaluator } from '../site/js/core/evaluator.js';
import { rowsToStudents, parseText } from '../site/js/xlsx.js';
import { stableStringify } from '../site/js/core/util.js';

test('sha256 and hmac match node:crypto', () => {
  for (const s of ['', 'abc', 'حاضر'.repeat(40), 'x'.repeat(55), 'y'.repeat(64), 'z'.repeat(1000)]) {
    assert.equal(toHex(sha256(s)), createHash('sha256').update(s).digest('hex'));
    const key = 'ab'.repeat(32);
    assert.equal(toHex(hmacSha256(hexToBytes(key), s)), createHmac('sha256', Buffer.from(key, 'hex')).update(s).digest('hex'));
  }
  const longKey = 'k'.repeat(100);
  assert.equal(toHex(hmacSha256(longKey, 'm')), createHmac('sha256', longKey).update('m').digest('hex'));
});

test('tokens rotate, verify and travel in a link', () => {
  const ses = { id: 'ABCD123456', secret: 'ab'.repeat(32), startedAt: 1_000_000, rotateMs: 2000 };
  const expected = createHmac('sha256', Buffer.from(ses.secret, 'hex')).update('ABCD123456.7').digest('base64url').slice(0, 10);
  assert.equal(tokenFor(ses, 7), expected);
  assert.ok(verifyToken(ses, 7, expected));
  assert.ok(!verifyToken(ses, 8, expected));
  assert.equal(stepAt(ses, 1_000_000 + 5_999), 2);
  const url = buildUrl('https://x.github.io/hadir/s/', 'Ab3dE5gH', ses.id, 7, expected);
  assert.deepEqual(extractCode(url), { acct: 'Ab3dE5gH', sid: ses.id, step: 7, tok: expected });
  assert.equal(parseCode('bad'), null);
  assert.equal(extractCode('http://192.168.1.5:7676/s/#Ab3dE5gH.ABCD123456.7.' + expected).sid, ses.id);
});

test('arabic names, exam numbers and phone numbers in their normal form', () => {
  assert.equal(normalizeName('أحمدُ  علــي'), normalizeName('احمد علي'));
  assert.equal(normalizeName('عبد الله'), normalizeName('عبدالله'));
  assert.equal(normalizeName('فاطمة'), normalizeName('فاطمه'));
  assert.notEqual(normalizeName('علاء'), normalizeName('علا'));
  assert.equal(examKey(' ٢٠٢٤-0015 '), '20240015');
  assert.equal(examKey('B 12/4'), 'b124');
  assert.equal(phoneKey('07701234567'), '7701234567');
  assert.equal(phoneKey('7701234567'), '7701234567'); // Excel dropped the leading zero
  assert.equal(phoneKey('+964 770 123 4567'), '7701234567');
  assert.equal(phoneKey('٠٧٧٠١٢٣٤٥٦٧'), '7701234567');
  assert.equal(phoneKey('12345'), '');
});

// ------------------------------------------------------------------ evaluator
const LIST = [
  { name: 'أحمد علي حسين', studentNo: '1001', phone: '07701110001' },
  { name: 'زينب كريم عبد الله', studentNo: '1002', phone: '07701110002' },
  { name: 'محمد جاسم محمد', studentNo: '1003', phone: '07701110003' },
  { name: 'سارة محمد علي', studentNo: '1004', phone: '' }, // the deanship list had no phone for her
];
function setup(settings = {}) {
  let now = 10_000_000;
  const clock = { get: () => now, set: (t) => { now = t; }, add: (ms) => { now += ms; } };
  const td = new TeacherData({ clock: clock.get, codeKey: 'teacher-1' });
  td.setProfile({ displayName: 'د. علي', subject: 'الرياضيات' });
  td.updateSettings(settings);
  const sec = td.addSection('morning');
  td.addStudents(sec.id, LIST);
  const events = [];
  const ev = new Evaluator({ td, onRecord: (e) => events.push(e) });
  const ses = td.startSession(sec.id, 'SESS000001', now);
  const scan = (body, extra = {}) => {
    const step = body.step ?? stepAt(ses, now);
    return ev.handle({ kind: 'scan', sid: ses.id, ch: 'web', receivedAt: now, ...extra, body: { step, tok: tokenFor(ses, step), ...body } });
  };
  const student = (name) => td.studentsOf(sec.id).find((s) => s.name === name);
  /** What the server writes on a scan: the account that is open on the phone, and since when. */
  const who = (name, at = ses.startedAt - 60_000) => { const s = student(name); return { auth: { ex: examKey(s.studentNo), code: s.code, at } }; };
  return { td, ev, sec, ses, clock, scan, events, student, who };
}

test('a signed-in student is marked present, once per phone and lecture', () => {
  const t = setup();
  const r = t.scan({ dev: 'phoneA', ...t.who('أحمد علي حسين') });
  assert.equal(r.ok, true);
  assert.equal(r.result, 'present');
  assert.equal(r.student.name, 'أحمد علي حسين');
  assert.equal(r.student.id, undefined, 'the phone does not need the id');
  assert.equal(r.subject, 'الرياضيات');
  assert.equal(t.events.length, 1);
  t.clock.add(3000);
  assert.equal(t.scan({ dev: 'phoneA', ...t.who('أحمد علي حسين') }).result, 'already');
  // the student signed out and somebody else signed in on the same phone: not in the same lecture
  assert.equal(t.scan({ dev: 'phoneA', ...t.who('زينب كريم عبد الله') }).code, 'DEVICE_USED');
  assert.equal(t.scan({ dev: 'phoneB', ...t.who('زينب كريم عبد الله') }).result, 'present');
});

test('the exam number and the personal code must match the list of the section', () => {
  const t = setup();
  const sara = t.student('سارة محمد علي');
  // written differently: Arabic digits, separators
  assert.equal(t.scan({ dev: 'p1', auth: { ex: '١٠٠٢', code: ` ${t.student('زينب كريم عبد الله').code} ` } }).result, 'present');
  // what the phone itself says is not a sign-in: a page from before the codes, or a forged one
  const muhammad = t.student('محمد جاسم محمد');
  assert.equal(t.scan({ dev: 'p2', ex: '1003', ph: '7701110003', code: muhammad.code }).code, 'LOGIN_REQUIRED');
  assert.equal(t.scan({ dev: 'p2', auth: { ex: '1003' } }).code, 'LOGIN_REQUIRED');
  assert.equal(t.ev.handle({ kind: 'claim', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body: { ticket: 'x', studentId: 'y', dev: 'p5' } }).code, 'LOGIN_REQUIRED');
  assert.equal(t.scan({ dev: 'p3', auth: { ex: '9999', code: '123456' } }).code, 'NOT_LISTED');
  // the teacher gave a new code: the phone that is still signed in with the old one has to enter it
  const old = t.who('سارة محمد علي');
  t.td.newCode(sara.id);
  assert.notEqual(sara.code, old.auth.code);
  assert.equal(t.scan({ dev: 'p4', ...old }).code, 'NEED_CODE');
  assert.equal(t.scan({ dev: 'p4', ...t.who('سارة محمد علي') }).result, 'present');
  // a student of another section of this teacher, with a number that this section has too
  const other = t.td.addSection('evening');
  t.td.addStudents(other.id, [{ name: 'علي كاظم جواد', studentNo: '1003', phone: '07702220001' }, { name: 'هدى صباح نوري', studentNo: '2001' }]);
  const [ali, huda] = t.td.studentsOf(other.id);
  for (const st of [ali, huda]) {
    const r = t.scan({ dev: 'p6', auth: { ex: st.studentNo, code: st.code } });
    assert.equal(r.code, 'OTHER_SECTION');
    assert.match(r.message, /مسائي/);
  }
  assert.equal(t.scan({ dev: 'p7', auth: { ex: '1003', code: muhammad.code } }).result, 'present');
});

test('expired, forged and unknown codes are refused', () => {
  const t = setup();
  const step = stepAt(t.ses, t.clock.get());
  t.clock.add(20_000);
  assert.equal(t.scan({ dev: 'p1', ...t.who('سارة محمد علي'), step }).code, 'EXPIRED');
  assert.equal(t.ev.handle({ kind: 'scan', sid: t.ses.id, receivedAt: t.clock.get(), body: { step: 1, tok: 'AAAAAAAAAA', dev: 'p1' } }).code, 'INVALID');
  assert.equal(t.ev.handle({ kind: 'scan', sid: 'NOPE000000', receivedAt: t.clock.get(), body: { step: 1, tok: 'AAAAAAAAAA', dev: 'p1' } }).code, 'UNKNOWN_SESSION');
  assert.equal(t.ev.handle({ kind: 'scan', sid: t.ses.id, receivedAt: t.clock.get(), body: { step: 1 } }).code, 'BAD_REQUEST');
});

test('a scan that reached the server before the end still counts when processed later', () => {
  const t = setup();
  const arrived = t.clock.get() + 1000;
  const step = stepAt(t.ses, arrived);
  t.clock.add(60_000);
  t.td.endSession(t.ses.id, t.clock.get());
  const r = t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: arrived, body: { step, tok: tokenFor(t.ses, step), dev: 'p9', ...t.who('محمد جاسم محمد') } });
  assert.equal(r.result, 'present');
});

test('importing the deanship list again fills in what is missing and adds nobody twice', () => {
  let now = 20_000_000;
  const td = new TeacherData({ clock: () => now });
  const sec = td.addSection('morning');
  td.addStudents(sec.id, [{ name: 'أحمد علي حسين' }, { name: 'زينب كريم عبد الله', studentNo: '1002' }]);
  const r = td.addStudents(sec.id, [
    { name: 'احمد علي حسين', studentNo: '1001', phone: '07701110001' }, // same name, written differently
    { name: 'زينب كريم عبدالله', studentNo: '١٠٠٢', phone: '07701110002' }, // same exam number
    { name: 'أحمد علي حسين', studentNo: '3333', phone: '07703330000' }, // same name, another exam number: another student
    { name: 'مريم سعد جبار', studentNo: '1005', phone: '' },
  ]);
  assert.equal(r.added.length, 2);
  assert.equal(r.updated.length, 2);
  const list = td.studentsOf(sec.id);
  assert.equal(list.length, 4);
  assert.equal(list[0].studentNo, '1001');
  assert.equal(list[0].phone, '07701110001');
  assert.equal(list[1].phone, '07701110002');
  assert.equal(td.addStudents(sec.id, [{ name: 'مريم سعد جبار', studentNo: '1005' }]).skipped.length, 1);
  assert.throws(() => td.updateStudent(list[3].id, { studentNo: '1001' }), /مسجّل للطالب/);
  td.updateStudent(list[3].id, { phone: '07805550000' });
  assert.equal(td.getStudent(list[3].id).phone, '07805550000');
});

// ------------------------------------------------------------------ personal codes
const copyTo = (from, to) => { for (const k of from.allKeys()) to.applyDoc(k, JSON.parse(JSON.stringify(from.docData(k)))); };

test('every student gets a personal code, and one student has the same code in every section', () => {
  let now = 30_000_000;
  const td = new TeacherData({ clock: () => now, codeKey: 'teacher-1' });
  const morning = td.addSection('morning');
  const lab = td.addSection('evening');
  td.addStudents(morning.id, LIST);
  for (const s of td.studentsOf(morning.id)) {
    assert.match(s.code, /^[1-9]\d{5}$/);
    assert.equal(s.code, firstCode('teacher-1', s));
  }
  assert.equal(new Set(td.d.students.map((s) => s.code)).size, 4);
  assert.notEqual(firstCode('teacher-2', td.d.students[0]), td.d.students[0].code, 'only this teacher can work it out');
  const [ahmad, zainab] = td.studentsOf(morning.id);
  now += 1000;
  td.addStudents(lab.id, [
    { name: 'احمد علي حسين', studentNo: '1001', phone: '7701110001' }, // the same student
    { name: 'هدى صباح نوري', studentNo: '1002', phone: '07709990002' }, // another student with a number used in the first section
  ]);
  const [ahmad2, huda] = td.studentsOf(lab.id);
  assert.equal(ahmad2.code, ahmad.code);
  assert.notEqual(huda.code, zainab.code);
  // a new code goes to both entries, and to nobody else
  const before = zainab.code;
  td.takeTouched();
  td.newCode(ahmad2.id);
  assert.match(ahmad.code, /^[1-9]\d{5}$/);
  assert.equal(ahmad2.code, ahmad.code);
  assert.deepEqual(td.takeTouched().sort(), [`stu:${ahmad.id}`, `stu:${ahmad2.id}`].sort());
  assert.equal(zainab.code, before);
  // correcting the exam number of an entry makes it the same student: one code
  const wrong = td.addStudents(lab.id, [{ name: 'محمد جاسم محمد', studentNo: '1033', phone: '07701110003' }]).added[0];
  const muhammad = td.studentsOf(morning.id)[2];
  assert.notEqual(wrong.code, muhammad.code);
  td.updateStudent(wrong.id, { studentNo: '1003' });
  assert.equal(wrong.code, muhammad.code);
  assert.equal(td.ensureCodes(), 0, 'nothing left to do');
  // the list is deleted and added again: the codes that were handed out stay right
  const given = td.studentsOf(lab.id).map((s) => [s.studentNo, s.code]).filter(([no]) => no !== '1001');
  td.deleteSection(lab.id);
  const again = td.addSection('evening');
  td.addStudents(again.id, [{ name: 'محمد جاسم محمد', studentNo: '1003', phone: '07701110003' }, { name: 'هدى صباح نورى', studentNo: '1002', phone: '07709990002' }]);
  assert.deepEqual(td.studentsOf(again.id).map((s) => [s.studentNo, s.code]).sort(), given.sort());
});

test('devices of one teacher agree on the codes, whatever they do before synchronising', () => {
  let now = 40_000_000;
  const mk = () => new TeacherData({ clock: () => now, codeKey: 'teacher-1' });
  const a = mk();
  const sec = a.addSection('morning');
  const lab = a.addSection('evening');
  a.addStudents(sec.id, LIST);
  a.addStudents(lab.id, [LIST[0]]);
  // lists from before the codes, on two devices
  for (const s of a.d.students) { delete s.code; delete s.cu; }
  const b = mk();
  copyTo(a, b);
  assert.equal(a.ensureCodes(), 5);
  assert.equal(b.ensureCodes(), 5);
  for (const k of a.allKeys()) assert.equal(stableStringify(a.docData(k)), stableStringify(b.docData(k)));
  // A gives a new code; B (not synchronised) corrects the phone number later: both changes stay
  const [ahmad] = a.studentsOf(sec.id);
  now += 1000;
  a.newCode(ahmad.id);
  now += 1000;
  b.updateStudent(ahmad.id, { phone: '07800000001' });
  const merge = (x, y) => { for (const k of new Set([...x.allKeys(), ...y.allKeys()])) x.applyDoc(k, mergeDoc(k, x.docData(k), JSON.parse(JSON.stringify(y.docData(k))))); };
  const key = `stu:${ahmad.id}`;
  assert.equal(stableStringify(mergeDoc(key, a.docData(key), b.docData(key))), stableStringify(mergeDoc(key, b.docData(key), a.docData(key))));
  const newest = ahmad.code;
  merge(b, a);
  merge(a, b);
  for (const td of [a, b]) {
    td.ensureCodes();
    assert.equal(td.getStudent(ahmad.id).code, newest);
    assert.equal(td.getStudent(ahmad.id).phone, '07800000001');
    assert.deepEqual([...new Set(td.d.students.filter((s) => s.studentNo === '1001').map((s) => s.code))], [newest]);
  }
  for (const k of a.allKeys()) assert.equal(stableStringify(a.docData(k)), stableStringify(b.docData(k)));
  // an older page (no codes) saves the student without the code: the code comes back, with the older page's change
  const old = { ...a.docData(key), name: 'أحمد علي حسن', u: now + 5000 };
  delete old.code;
  delete old.cu;
  const m = mergeDoc(key, a.docData(key), old);
  assert.equal(m.code, newest);
  assert.equal(m.name, 'أحمد علي حسن');
  assert.ok(m.u > old.u, 'the older page takes the result');
  assert.equal(stableStringify(mergeDoc(key, m, old)), stableStringify(m));
  assert.equal(stableStringify(mergeDoc(key, old, m)), stableStringify(m));
  // a deleted student stays deleted
  assert.ok(mergeDoc(key, a.docData(key), { id: ahmad.id, del: 1, u: now + 9000 }).del);
});

test('codes that come with the list are used, and backups keep the codes', () => {
  let now = 45_000_000;
  const td = new TeacherData({ clock: () => now, codeKey: 'teacher-1' });
  const sec = td.addSection('morning');
  const lab = td.addSection('evening');
  td.addStudents(sec.id, LIST);
  td.addStudents(lab.id, [LIST[0]]);
  const zainab = td.studentsOf(sec.id)[1];
  const generated = zainab.code;
  now += 1000;
  const r = td.addStudents(sec.id, [{ ...LIST[0], code: 'Ab-12 34' }, { ...LIST[1], code: '12' }, { name: 'مريم سعد جبار', studentNo: '1005', code: '٠٠٤٥٦٧' }]);
  assert.equal(r.updated.length, 1);
  assert.equal(r.added[0].code, '004567');
  assert.equal(zainab.code, generated, 'too short to be a code');
  assert.deepEqual(td.d.students.filter((s) => s.studentNo === '1001').map((s) => s.code), ['Ab1234', 'Ab1234']);
  // the same list again, with and without the codes: nothing changes
  assert.equal(td.addStudents(sec.id, [{ ...LIST[0], code: 'AB1234' }, LIST[0]]).updated.length, 0);
  assert.equal(cleanCode('  1 2 3 '), '');
  assert.equal(cleanCode('9'.repeat(30)), '');
  // a backup on another PC, then a backup from before the codes
  const backup = JSON.parse(JSON.stringify(td.exportData()));
  const other = new TeacherData({ clock: () => now, codeKey: 'teacher-9' });
  other.replaceAll(backup);
  for (const s of td.d.students) assert.equal(other.getStudent(s.id).code, s.code);
  for (const s of backup.students) delete s.code;
  const same = new TeacherData({ clock: () => now, codeKey: 'teacher-1' });
  same.replaceAll(backup);
  assert.equal(same.getStudent(zainab.id).code, generated);
});

test('the code column of a list is recognised by its heading only', () => {
  const pick = (...rows) => rowsToStudents(rows);
  const [a] = pick(['ت', 'اسم الطالب', 'الرقم الامتحاني', 'رقم الهاتف', 'الرمز الشخصي'], ['1', 'أحمد علي حسين', '1001', '7701110001', '482913']);
  assert.deepEqual(a, { name: 'أحمد علي حسين', studentNo: '1001', phone: '07701110001', code: '482913' });
  const [b] = pick(['الرقم السري', 'الاسم', 'الرقم'], ['9911', 'أحمد علي حسين', '1001']);
  assert.deepEqual([b.studentNo, b.code], ['1001', '9911']);
  const [c] = pick(['الاسم', 'الرقم الامتحاني', 'الرمز'], ['أحمد علي حسين', '1001', '٤٨٢٩١٣']);
  assert.deepEqual([c.studentNo, c.code], ['1001', '482913']);
  // the only number of the list is called "code": it is the student's number
  const [d] = pick(['الاسم', 'كود الطالب'], ['أحمد علي حسين', '20251001']);
  assert.deepEqual([d.studentNo, d.code], ['20251001', undefined]);
  // a code that is the same for everybody is not personal ("department code")
  const dept = pick(['الاسم', 'الرقم الامتحاني', 'رمز القسم'], ['أحمد علي حسين', '1001', '4410'], ['زينب كريم', '1002', '4410'], ['سارة محمد', '1003', '4410']);
  assert.deepEqual(dept.map((s) => [s.studentNo, s.code]), [['1001', undefined], ['1002', undefined], ['1003', undefined]]);
  const both = pick(['الاسم', 'الرقم الامتحاني', 'رمز القسم', 'الرمز الشخصي'], ['أحمد علي حسين', '1001', '4410', '482913'], ['زينب كريم', '1002', '4410', '771205']);
  assert.deepEqual(both.map((s) => s.code), ['482913', '771205']);
  // no heading: a third number is not taken for a code
  const [e] = parseText('أحمد علي حسين\t1001\t07701110001\t482913');
  assert.equal(e.code, undefined);
  assert.equal(e.studentNo, '1001');
});

test('local network: a second student from the same address waits for the teacher', () => {
  const t = setup();
  assert.equal(t.scan({ dev: 'L1', ...t.who('أحمد علي حسين') }, { ch: 'lan', ip: '192.168.1.20' }).result, 'present');
  // A second student from the same address waits for the teacher (one phone, two browsers; or a router hiding the phones).
  assert.equal(t.scan({ dev: 'L2', ...t.who('زينب كريم عبد الله') }, { ch: 'lan', ip: '192.168.1.20' }).result, 'pending');
  const zainab = t.student('زينب كريم عبد الله');
  assert.match(t.td.getRecord(t.ses.id, zainab.id).reason, /أحمد علي حسين/);
  assert.equal(t.scan({ dev: 'L2', ...t.who('زينب كريم عبد الله') }, { ch: 'lan', ip: '192.168.1.20' }).result, 'pending');
  assert.equal(t.scan({ dev: 'L2', ...t.who('زينب كريم عبد الله') }, { ch: 'lan', ip: '192.168.1.21' }).result, 'present');
  // The same student may also use the website from his phone (a different browser storage).
  t.td.endSession(t.ses.id, t.clock.get());
  const ses2 = t.td.startSession(t.sec.id, 'SESS000003', t.clock.get());
  const step = stepAt(ses2, t.clock.get());
  const r = t.ev.handle({ kind: 'scan', sid: ses2.id, ch: 'web', receivedAt: t.clock.get(), body: { step, tok: tokenFor(ses2, step), dev: 'W1', ...t.who('أحمد علي حسين') } });
  assert.equal(r.result, 'present');
});

test('offline scans: accepted in the lecture, reviewed after it, refused when stale', () => {
  const t = setup();
  const scannedAt = t.clock.get() + 500;
  const step = stepAt(t.ses, scannedAt);
  t.clock.add(90_000);
  // phone clock is 50 s behind the server
  const sentAt = t.clock.get() - 50_000;
  const body = { step, tok: tokenFor(t.ses, step), dev: 'off1', ...t.who('سارة محمد علي'), queued: true, scannedAt: scannedAt - 50_000, sentAt };
  assert.equal(t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body }).result, 'present');
  // impossible timing -> pending
  const bad = { ...body, dev: 'off2', ...t.who('محمد جاسم محمد'), scannedAt: scannedAt - 50_000 + 120_000 };
  const r2 = t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body: bad });
  assert.equal(r2.result, 'pending');
  // arrives long after the end -> review (smart)
  t.td.endSession(t.ses.id, t.clock.get());
  t.clock.add(10 * 60_000);
  const late = { ...body, dev: 'off3', ...t.who('زينب كريم عبد الله'), sentAt: t.clock.get() - 50_000 };
  const r3 = t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body: late });
  assert.equal(r3.result, 'pending');
  assert.equal(t.td.getRecord(t.ses.id, t.student('زينب كريم عبد الله').id).reason, 'وصل بعد انتهاء المحاضرة');
  // policy reject
  t.td.updateSettings({ offlinePolicy: 'reject' });
  assert.equal(t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body: { ...late, dev: 'off4', ...t.who('أحمد علي حسين') } }).code, 'OFFLINE_REJECTED');
  // signed in on this phone long after the scan: the teacher decides, whatever the policy
  t.td.updateSettings({ offlinePolicy: 'accept' });
  assert.equal(t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body: { ...late, dev: 'off4', ...t.who('أحمد علي حسين', t.clock.get()) } }).result, 'pending');
  assert.match(t.td.getRecord(t.ses.id, t.student('أحمد علي حسين').id).reason, /سجّل الدخول على هذا الهاتف بعد المسح بـ 1[12] دقيقة/);
  t.td.removeRecord(t.ses.id, t.student('أحمد علي حسين').id);
  // and when the code was scanned while nobody was allowed to sign in
  const signedIn = t.who('أحمد علي حسين', scannedAt + 5 * 60_000);
  const waited = (free) => t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body: { ...late, dev: 'off4', auth: { ...signedIn.auth, free } } });
  assert.equal(waited(scannedAt + 60_000).result, 'pending');
  assert.match(t.td.getRecord(t.ses.id, t.student('أحمد علي حسين').id).reason, /أثناء الانتظار 15 دقيقة/);
  t.td.removeRecord(t.ses.id, t.student('أحمد علي حسين').id);
  assert.equal(waited(scannedAt - 60_000).result, 'present', 'the waiting was over');
  t.td.removeRecord(t.ses.id, t.student('أحمد علي حسين').id);
  assert.equal(waited(undefined).result, 'present');
  t.td.removeRecord(t.ses.id, t.student('أحمد علي حسين').id);
  t.td.updateSettings({ offlinePolicy: 'smart', offlineMaxHours: 1 });
  t.clock.add(2 * 3_600_000);
  assert.equal(t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body: { ...late, dev: 'off5', ...t.who('أحمد علي حسين') } }).code, 'OFFLINE_TOO_OLD');
});

test('paused lecture, late marking and manual edits', () => {
  const t = setup({ lateAfterMinutes: 5 });
  t.td.setPaused(t.ses.id, true);
  assert.equal(t.scan({ dev: 'a', ...t.who('أحمد علي حسين') }).code, 'PAUSED');
  t.td.setPaused(t.ses.id, false);
  t.clock.add(6 * 60_000);
  assert.equal(t.scan({ dev: 'a', ...t.who('أحمد علي حسين') }).result, 'late');
  const sara = t.student('سارة محمد علي');
  t.td.markManual(t.ses.id, sara.id, 'excused', t.clock.get());
  assert.equal(t.td.sessionCounts(t.ses).excused, 1);
  t.td.markManual(t.ses.id, sara.id, 'absent', t.clock.get());
  assert.equal(t.td.getRecord(t.ses.id, sara.id), null);
  t.td.endSession(t.ses.id, t.clock.get());
  const stats = t.td.studentStats(t.sec.id);
  assert.equal(stats[sara.id].absent, 1);
  assert.equal(stats[t.student('أحمد علي حسين').id].late, 1);
});

test('a lecture that was taken on paper is entered afterwards', () => {
  const DAY = 86400000;
  let now = Date.UTC(2026, 9, 4, 8);
  const td = new TeacherData({ clock: () => now });
  const sec = td.addSection('morning', 'أ');
  td.addStudents(sec.id, [{ name: 'أحمد علي', studentNo: '1' }, { name: 'زينب كريم', studentNo: '2' }]);
  const [ahmad, zainab] = td.studentsOf(sec.id);
  // held before the list was in the system: it counts for everybody in the list of today
  const at = now - 3 * DAY;
  const ses = td.addSession(sec.id, 'PAPER00001', { at, note: ' الفصل  الأول ', status: 'present' }, now);
  assert.deepEqual([ses.startedAt, ses.status, ses.note, td.liveSession()], [at, 'closed', 'الفصل الأول', null]);
  assert.deepEqual(td.sessionCounts(ses), { total: 2, present: 2, late: 0, excused: 0, pending: 0, absent: 0 });
  td.markManual(ses.id, zainab.id, 'absent', now);
  let c = td.studentStats(sec.id);
  assert.deepEqual([c[ahmad.id].present, c[ahmad.id].total, c[zainab.id].absent, c[zainab.id].total], [1, 1, 1, 1]);
  // everybody absent to begin with
  const two = td.addSession(sec.id, 'PAPER00002', { at: now - DAY }, now);
  assert.equal(td.sessionCounts(two).absent, 2);
  assert.throws(() => td.addSession(sec.id, 'PAPER00003', { at: now - DAY + 10 * 60_000 }, now), /مسجّلة في هذا الوقت/, 'the same lecture twice');
  assert.throws(() => td.addSession(sec.id, 'PAPER00003', { at: now + 60_000 }, now), /لم يأتِ بعد/);
  for (const bad of [NaN, undefined, 'x', now - 500 * DAY]) assert.throws(() => td.addSession(sec.id, 'PAPER00003', { at: bad }, now), /تاريخ المحاضرة/);
  assert.throws(() => td.reopenSession(ses.id), /من ورقة/);
  // a student who joins the list later is not absent from it, until the teacher marks something by hand
  now += DAY;
  td.addStudents(sec.id, [{ name: 'حسن جاسم', studentNo: '3' }]);
  const hasan = td.studentsOf(sec.id)[2];
  assert.deepEqual([td.markOf(ses, hasan), td.studentStats(sec.id)[hasan.id].total, td.sessionCounts(ses).total], [null, 0, 2]);
  td.markManual(ses.id, hasan.id, 'excused', now);
  assert.deepEqual([td.markOf(ses, hasan), td.studentStats(sec.id)[hasan.id].total, td.sessionCounts(ses).total], ['excused', 1, 3]);
  // the same on another device and after a backup
  const other = new TeacherData({ clock: () => now });
  for (const k of td.allKeys()) other.applyDoc(k, JSON.parse(JSON.stringify(td.docData(k))));
  const copy = new TeacherData({ clock: () => now });
  copy.replaceAll(JSON.parse(JSON.stringify(td.exportData())));
  c = td.studentStats(sec.id);
  assert.deepEqual([other.studentStats(sec.id), copy.studentStats(sec.id)], [c, c]);
});

// ------------------------------------------------------------------ sync merge
test('two devices editing offline converge to the same data', () => {
  let now = 50_000_000;
  const a = new TeacherData({ clock: () => now });
  a.setProfile({ displayName: 'د. علي', subject: 'فيزياء' });
  const sec = a.addSection('morning');
  a.addStudents(sec.id, [{ name: 'أحمد علي' }, { name: 'زينب كريم' }]);
  const ses = a.startSession(sec.id, 'SESS0000AA', now);
  const b = new TeacherData({ clock: () => now });
  for (const k of a.allKeys()) b.applyDoc(k, a.docData(k));
  a.takeTouched();
  const [s1, s2] = a.studentsOf(sec.id);
  // Device A marks one student, device B marks another and renames the section.
  now += 1000;
  a.markManual(ses.id, s1.id, 'present', now);
  now += 1000;
  b.markManual(ses.id, s2.id, 'late', now);
  b.renameSection(sec.id, 'أ1');
  now += 1000;
  a.markManual(ses.id, s2.id, 'excused', now); // newer than B's mark
  b.deleteStudents([s1.id]);
  const keys = new Set([...a.allKeys(), ...b.allKeys()]);
  const ab = {};
  const ba = {};
  for (const k of keys) {
    ab[k] = mergeDoc(k, a.docData(k), b.docData(k));
    ba[k] = mergeDoc(k, b.docData(k), a.docData(k));
  }
  assert.equal(stableStringify(ab), stableStringify(ba));
  const m = new TeacherData({ clock: () => now });
  for (const k of keys) m.applyDoc(k, ab[k]);
  assert.equal(m.getSection(sec.id).name, 'أ1');
  assert.equal(m.getStudent(s1.id), null);
  assert.equal(m.getRecord(ses.id, s2.id).status, 'excused');
  assert.equal(m.getRecord(ses.id, s1.id).status, 'present');
  // idempotent
  for (const k of keys) assert.equal(stableStringify(mergeDoc(k, ab[k], ab[k])), stableStringify(ab[k]));
});

test('backup restore replaces data and keeps it syncable', () => {
  let now = 70_000_000;
  const a = new TeacherData({ clock: () => now });
  const sec = a.addSection('evening');
  a.addStudents(sec.id, [{ name: 'علي حسين', studentNo: '777', phone: '07701112233' }]);
  const backup = JSON.parse(JSON.stringify(a.exportData()));
  const other = a.addSection('morning');
  a.takeTouched();
  now += 5000;
  a.replaceAll(backup);
  assert.equal(a.getSection(other.id), null);
  assert.ok(a.d.tombs[`sec:${other.id}`]);
  assert.ok(a.takeTouched().includes(`sec:${other.id}`));
  assert.equal(a.studentsOf(sec.id).length, 1);
  assert.equal(a.studentsOf(sec.id)[0].phone, '07701112233');
});

test('absence rules: warnings and failing by the share of the lectures planned for the term', () => {
  const { judge, rulesFor, sanitizeRules, DEFAULT_RULES } = globalThis.HadirAbsence;
  const level = (held, absent, excused = 0, more = {}) => judge({ held, absent, excused }, { ...DEFAULT_RULES, planned: 30, ...more }).level;
  assert.equal(level(0, 0), 'none');
  assert.equal(level(10, 1), 'ok');
  assert.equal(level(10, 2), 'notice', '6.7%');
  assert.equal(level(20, 3), 'final', 'exactly 10%');
  assert.equal(level(20, 4), 'fail', 'more than 10%');
  assert.equal(level(20, 3, 1), 'final');
  assert.equal(level(20, 0, 4), 'ok', 'excused absences bring no warning');
  assert.equal(level(20, 1, 4), 'fail', 'more than 15% with the excused ones');
  assert.equal(level(20, 3, 0, { first: 5, final: 7, notice: 3 }), 'final');
  assert.equal(level(20, 2, 0, { first: 5, final: 7, notice: 3 }), 'first');
  assert.equal(level(20, 1, 0, { first: 5, final: 7, notice: 3 }), 'notice');
  assert.equal(level(4, 1, 0, { planned: 0 }), 'fail', 'without a plan: of the lectures held');
  // more lectures than planned: of those held
  assert.deepEqual(judge({ held: 40, absent: 4, excused: 0 }, { ...DEFAULT_RULES, planned: 30 }), { base: 40, pct: 10, allPct: 10, left: 0, level: 'final', byExcuse: false });
  assert.equal(judge({ held: 5, absent: 1, excused: 0 }, { ...DEFAULT_RULES, planned: 30 }).left, 2);
  assert.equal(judge({ held: 5, absent: 0, excused: 4 }, { ...DEFAULT_RULES, planned: 30 }).left, 0);

  // failed only because of the excused ones: the share that decided is the one with them
  assert.deepEqual(judge({ held: 30, absent: 1, excused: 4 }, { ...DEFAULT_RULES, planned: 30 }), { base: 30, pct: 3.3, allPct: 16.7, left: 0, level: 'fail', byExcuse: true });
  assert.equal(judge({ held: 30, absent: 5, excused: 4 }, { ...DEFAULT_RULES, planned: 30 }).byExcuse, false);

  assert.deepEqual(sanitizeRules({ notice: 50, final: 20, fail: 8, excused: 2, planned: -4, hours: 'x' }), { planned: 0, hours: 2, notice: 8, first: 0, final: 8, fail: 8, excused: 8 });
  // settings from before version 3: the ministry's rules, unless the teacher had chosen other percentages
  assert.deepEqual(rulesFor({ warnPercent: 10, failPercent: 15 }), DEFAULT_RULES);
  assert.deepEqual(rulesFor({ warnPercent: 12, failPercent: 20 }), { planned: 0, hours: 2, notice: 5, first: 0, final: 12, fail: 20, excused: 20 });
  // the department decides about the percentages, the teacher about the lectures
  assert.deepEqual(rulesFor({ absence: { planned: 28, notice: 1, hours: 3 } }, { notice: 3, first: 5, final: 7, fail: 10, excused: 15, planned: 99 }, 12),
    { planned: 12, hours: 3, notice: 3, first: 5, final: 7, fail: 10, excused: 15 });
});

test('absence rules in words: at which absence each level begins', () => {
  const { thresholds, rulesText, DEFAULT_RULES, PRESETS } = globalThis.HadirAbsence;
  const at = (planned, more) => thresholds({ ...DEFAULT_RULES, ...more, planned });
  // one lecture a week: the second absence is already more than a tenth, so there is no room for a final warning
  assert.deepEqual(at(15), { notice: 1, fail: 2 });
  assert.deepEqual(at(30), { notice: 2, final: 3, fail: 4 });
  assert.deepEqual(at(45), { notice: 3, fail: 5 });
  assert.deepEqual(at(60), { notice: 3, final: 6, fail: 7 });
  assert.deepEqual(at(0), {}, 'without a plan there is nothing to say in advance');
  assert.deepEqual(Object.keys(at(100, PRESETS.find((p) => p.id === 'steps'))), ['notice', 'first', 'final', 'fail']);
  // every level in words is where judge() puts it
  const { judge } = globalThis.HadirAbsence;
  for (const planned of [12, 15, 24, 28, 30, 45, 60]) {
    const t = at(planned);
    for (const [level, n] of Object.entries(t)) assert.equal(judge({ held: planned, absent: n }, { ...DEFAULT_RULES, planned }).level, level, `${planned} lectures, ${n} absences`);
  }
  assert.equal(rulesText({ ...DEFAULT_RULES }).replace(/\u200e/g, ''), 'تنبيه عند 5%، إنذار نهائي عند 10%، رسوب بالغياب فوق 10% بلا عذر أو 15% مع العذر');
});

test('searching a name: the letters one types are enough', () => {
  const has = (name, q) => searchKey(name).includes(searchKey(q));
  assert.ok(has('أحمد عبد الله الجبوري', 'احمد عبدالله'));
  assert.ok(has('فاطمة الزهراء', 'فاطمه'));
  assert.ok(has('مصطفى قاسم', 'مصطفي'));
  assert.ok(has('20250101', '٢٠٢٥٠١'));
  assert.ok(!has('أحمد علي', 'حسن'));
  assert.equal(searchKey(''), '');
});

test('absence rules in the statistics of a section, in the settings and in a backup', () => {
  let now = Date.UTC(2026, 9, 4, 8);
  const td = new TeacherData({ clock: () => now });
  const sec = td.addSection('morning', 'أ');
  td.addStudents(sec.id, [{ name: 'أحمد علي', studentNo: '1' }, { name: 'زينب كريم', studentNo: '2' }]);
  const [ahmad, zainab] = td.studentsOf(sec.id);
  for (let i = 0; i < 6; i++) {
    now += 86400000;
    const ses = td.startSession(sec.id, `SESS00000${i}`, now);
    td.setRecord(ses.id, ahmad.id, { status: 'present', at: now, method: 'manual' });
    if (i < 3) td.setRecord(ses.id, zainab.id, { status: 'present', at: now, method: 'manual' });
    if (i === 3) td.setRecord(ses.id, zainab.id, { status: 'excused', at: now, method: 'manual' });
    now += 3600000;
    td.endSession(ses.id, now);
  }
  let c = td.studentStats(sec.id)[zainab.id];
  assert.deepEqual([c.total, c.missed, c.excused, c.absencePct, c.allAbsencePct, c.base, c.level], [6, 2, 1, 13.3, 20, 15, 'fail'], '15 lectures planned at first');
  td.updateSection(sec.id, { planned: 40, stage: ' المرحلة  الثانية ' });
  c = td.studentStats(sec.id)[zainab.id];
  assert.deepEqual([c.absencePct, c.level, c.left], [5, 'notice', 2]);
  td.updateSettings({ absence: { ...td.settings.absence, notice: 6 } });
  assert.equal(td.studentStats(sec.id)[zainab.id].level, 'ok');
  td.deptRules = { notice: 3, first: 5, final: 7, fail: 10, excused: 15 };
  assert.equal(td.studentStats(sec.id)[zainab.id].level, 'first');
  assert.deepEqual([td.sectionSummary(sec.id).warn, td.sectionSummary(sec.id).fail], [1, 0]);

  td.updateSettings({ inst: { university: ' جامعة  المثال ', logo: 'data:image/png;base64,AAAA', other: 'x' } });
  assert.deepEqual(td.settings.inst, { university: 'جامعة المثال', logo: 'data:image/png;base64,AAAA' });
  td.updateSettings({ inst: { logo: 'javascript:alert(1)' } });
  assert.deepEqual(td.settings.inst, { university: 'جامعة المثال' });
  const copy = new TeacherData({ clock: () => now });
  copy.replaceAll(JSON.parse(JSON.stringify(td.exportData())));
  assert.deepEqual([copy.d.sections[0].stage, copy.d.sections[0].planned, copy.settings.absence.notice, copy.settings.inst.university], ['المرحلة الثانية', 40, 6, 'جامعة المثال']);
  // and on another device
  const other = new TeacherData({ clock: () => now });
  for (const k of td.allKeys()) other.applyDoc(k, JSON.parse(JSON.stringify(td.docData(k))));
  assert.deepEqual([other.d.sections[0].planned, other.settings.absence.notice, other.settings.inst.university], [40, 6, 'جامعة المثال']);
});

// ------------------------------------------------------------------ department
test('the department sees the numbers of every teacher, and each student across the subjects', async () => {
  const { DeptData, weekStart, byWeek } = await import('../site/js/core/dept.js');
  const start = new Date(2026, 9, 4, 8, 30).getTime(); // a Sunday
  assert.equal(new Date(weekStart(start)).getDay(), 6);
  assert.equal(weekStart(new Date(2026, 9, 2, 23).getTime()), weekStart(new Date(2026, 8, 26, 1).getTime()), 'Friday closes the week');
  let now = start;
  const teach = (subject, names, absentOf) => {
    now = start;
    const td = new TeacherData({ clock: () => now });
    td.setProfile({ displayName: `أستاذ ${subject}`, subject });
    const sec = td.addSection('morning', 'أ');
    td.updateSection(sec.id, { stage: 'الثانية', planned: 30 });
    td.addStudents(sec.id, names);
    for (let i = 0; i < 8; i++) {
      now = start + i * 3 * 86400000;
      const ses = td.startSession(sec.id, `${subject === 'رياضيات' ? 'MATH' : 'PHYS'}00000${i}`, now);
      for (const st of td.studentsOf(sec.id)) if (i >= (absentOf[st.studentNo] || 0)) td.setRecord(ses.id, st.id, { status: 'present', at: now, method: 'web', dev: 'x' });
      td.endSession(ses.id, now + 3600000);
    }
    return td;
  };
  const math = teach('رياضيات', [{ name: 'أحمد علي', studentNo: '100-1' }, { name: 'زينب كريم', studentNo: '1002' }], { '100-1': 4 });
  const phys = teach('فيزياء', [{ name: 'احمد علي حسن', studentNo: '١٠٠١' }, { name: 'سارة محمد', studentNo: '' }], { '١٠٠١': 2 });
  const d = new DeptData({ clock: () => now });
  const docs = (acc, td) => td.allKeys().map((key, i) => ({ acc, key, rev: i + 1, data: JSON.parse(JSON.stringify(td.docData(key))) }));
  d.apply(docs('A', math));
  d.apply(docs('B', phys));
  const members = [{ id: 'H', name: 'رئيس القسم', subject: 'إدارة القسم', role: 'head' }, { id: 'A', name: 'x', subject: 'y', role: 'teacher' }, { id: 'B', name: 'x', subject: 'y', role: 'teacher' }, { id: 'C', name: 'جديد', role: 'pending' }];
  let v = d.overview(members);
  assert.deepEqual([v.totals.teachers, v.totals.sections, v.totals.students, v.totals.sessions, v.totals.pct], [2, 2, 3, 16, 81.3]);
  assert.deepEqual(v.teachers.map((t) => [t.teacher, t.sessions, t.pct]), [['رئيس القسم', 0, null], ['أستاذ رياضيات', 8, 75], ['أستاذ فيزياء', 8, 87.5]]);
  const [first] = v.students;
  assert.deepEqual([first.name, first.level, first.missed, first.items.map((i) => [i.subject, i.stats.level, i.stats.absencePct])], ['أحمد علي', 'fail', 6, [['رياضيات', 'fail', 13.3], ['فيزياء', 'notice', 6.7]]]);
  assert.deepEqual([v.levels.fail, v.levels.ok], [1, 2]);
  assert.equal(v.weeks.reduce((n, w) => n + w.sessions, 0), 16);
  assert.ok(v.weeks.every((w) => w.evening.all === 0 && w.morning.all === w.all));
  // the rules of the department, and a lecture that was removed
  d.setRules({ notice: 3, first: 5, final: 7, fail: 20, excused: 25 });
  v = d.overview(members);
  assert.deepEqual(v.students[0].items.map((i) => i.stats.level), ['final', 'first']);
  d.apply([{ acc: 'A', key: 'ses:MATH000000', rev: 99, deleted: true, data: { id: 'MATH000000', del: 1, u: now + 10 } }]);
  assert.equal(d.overview(members).totals.sessions, 15);
  // weeks without lectures are there too
  assert.deepEqual(byWeek([{ at: start, shift: 'morning', here: 1, all: 2 }, { at: start + 21 * 86400000, shift: 'evening', here: 2, all: 2 }]).map((w) => [w.sessions, w.pct, w.evening.pct]), [[1, 50, null], [0, null, null], [0, null, null], [1, 100, 100]]);
});

test('official lists: codes stay with the students, and a teacher sees what changed', async () => {
  const { mergeOfficial, listDiff, splitBySection } = await import('../site/js/core/dept.js');
  let r = mergeOfficial({ list: { stage: 'الثانية', shift: 'morning', name: 'أ' }, items: [{ name: 'أحمد علي', studentNo: '1001' }, { name: 'زينب كريم', studentNo: '1002', phone: '07701234567' }, { name: 'زينب كريم', studentNo: '1002' }, { name: 'سارة', studentNo: '1003', code: '445566' }] });
  assert.deepEqual(r.count, { added: 3, changed: 0, removed: 0, same: 0 });
  const a = r.list;
  assert.ok(a.students.every((s) => /^\d{6}$/.test(s.code)) && a.students[2].code === '445566');
  // the next file: one left, one corrected, one new, the others as they were
  r = mergeOfficial({ list: { ...a }, all: [a], items: [{ name: 'أحمد علي حسن', studentNo: '١٠٠١' }, { name: 'سارة', studentNo: '1003' }, { name: 'نور', studentNo: '1004' }] });
  assert.deepEqual(r.count, { added: 1, changed: 1, removed: 1, same: 1 });
  assert.equal(r.list.students[0].code, a.students[0].code);
  assert.ok(r.list.u > a.u);
  assert.equal(mergeOfficial({ list: { ...a }, all: [a], items: [{ name: 'نور', studentNo: '1004' }], keepOthers: true }).list.students.length, 4);
  // a student who moved to another section keeps the code
  const b = mergeOfficial({ list: { stage: 'الثانية', shift: 'morning', name: 'ب' }, all: [a], items: [{ name: 'زينب كريم', studentNo: '1002' }] }).list;
  assert.deepEqual([b.students[0].code, b.students[0].phone], [a.students[1].code, '07701234567']);
  assert.throws(() => mergeOfficial({ list: { stage: 'الثانية', shift: 'morning', name: 'أ' }, all: [a], items: [] }), /موجودة/);

  const td = new TeacherData({ clock: () => Date.now() });
  const sec = td.addSection('morning', 'أ');
  td.addStudents(sec.id, a.students);
  assert.equal(listDiff(a, td.studentsOf(sec.id)).total, 0);
  const d = listDiff(r.list, td.studentsOf(sec.id));
  assert.deepEqual([d.added.map((s) => s.name), d.changed.map((c) => c.patch), d.removed.map((s) => s.name), d.same], [['نور'], [{ name: 'أحمد علي حسن' }], ['زينب كريم'], 1]);

  const g = splitBySection([{ name: 'x', section: 'ب', stage: 'الأولى' }, { name: 'y', section: 'شعبة أ', stage: 'الأولى' }, { name: 'z', section: 'أ', shift: 'evening', stage: 'الأولى' }], {});
  assert.deepEqual(g.map((x) => [x.shift, x.name, x.items.length]), [['morning', 'أ', 1], ['morning', 'ب', 1], ['evening', 'أ', 1]]);
  assert.equal(splitBySection([{ name: 'x' }]), null);
});

test('a list for the whole department names the stage, shift and section of each student', async () => {
  const { rowsToStudents } = await import('../site/js/xlsx.js');
  const rows = rowsToStudents([['ت', 'اسم الطالب', 'الرقم الامتحاني', 'المرحلة', 'الدراسة', 'الشعبة'], ['1', 'أحمد علي حسين', '2025001', 'الثانية', 'صباحي', 'أ'], ['2', 'زينب كريم', '2025002', 'الثانية', 'المسائية', 'ب']]);
  assert.deepEqual(rows, [
    { name: 'أحمد علي حسين', studentNo: '2025001', phone: '', section: 'أ', stage: 'الثانية', shift: 'morning' },
    { name: 'زينب كريم', studentNo: '2025002', phone: '', section: 'ب', stage: 'الثانية', shift: 'evening' }]);
});
