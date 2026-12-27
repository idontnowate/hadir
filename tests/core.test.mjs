// اختبارات منطق الحضور المشترك (يُشغَّل بـ node --test)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';

import { sha256, hmacSha256, toHex, hexToBytes } from '../site/js/core/sha256.js';
import { tokenFor, verifyToken, stepAt, parseCode, extractCode, buildUrl } from '../site/js/core/tokens.js';
import { normalizeName, examKey, phoneKey } from '../site/js/core/arabic.js';
import { TeacherData, mergeDoc } from '../site/js/core/model.js';
import { Evaluator } from '../site/js/core/evaluator.js';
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
/** What a signed-in student's phone sends with each scan. */
const who = (name) => { const s = LIST.find((x) => x.name === name); return { ex: s.studentNo, ph: phoneKey(s.phone) }; };

function setup(settings = {}) {
  let now = 10_000_000;
  const clock = { get: () => now, set: (t) => { now = t; }, add: (ms) => { now += ms; } };
  const td = new TeacherData({ clock: clock.get });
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
  return { td, ev, sec, ses, clock, scan, events, student: (name) => td.studentsOf(sec.id).find((s) => s.name === name) };
}

test('a signed-in student is marked present and the phone is linked', () => {
  const t = setup();
  const r = t.scan({ dev: 'phoneA', ...who('أحمد علي حسين') });
  assert.equal(r.ok, true);
  assert.equal(r.result, 'present');
  assert.equal(r.student.name, 'أحمد علي حسين');
  assert.equal(r.subject, 'الرياضيات');
  assert.equal(t.student('أحمد علي حسين').devices.web.id, 'phoneA');
  assert.equal(t.events.length, 1);
  t.clock.add(3000);
  assert.equal(t.scan({ dev: 'phoneA', ...who('أحمد علي حسين') }).result, 'already');
  // the same exam number and phone from another phone: the account is linked to the first one
  assert.equal(t.scan({ dev: 'phoneB', ...who('أحمد علي حسين') }).code, 'BOUND_OTHER');
  // a phone linked to one student cannot sign in as another
  assert.equal(t.scan({ dev: 'phoneA', ...who('زينب كريم عبد الله') }).code, 'DEVICE_BOUND_OTHER');
  // one phone cannot mark a second student in the same lecture, even after its link is removed
  t.td.resetDevice(t.student('أحمد علي حسين').id);
  assert.equal(t.scan({ dev: 'phoneA', ...who('زينب كريم عبد الله') }).code, 'DEVICE_USED');
});

test('the answer tells the phone whether it is linked now (no sign-out from then on)', () => {
  const t = setup();
  assert.equal(t.scan({ dev: 'phoneA', ...who('أحمد علي حسين') }).bound, true);
  assert.equal(t.scan({ dev: 'phoneA', ...who('أحمد علي حسين') }).bound, true, 'scanning again');
  // marked by hand before scanning: nothing was registered from the phone
  t.td.markManual(t.ses.id, t.student('محمد جاسم محمد').id, 'present', t.clock.get());
  const r = t.scan({ dev: 'phoneC', ...who('محمد جاسم محمد') });
  assert.equal(r.result, 'already');
  assert.equal(r.bound, false);
  // waiting for the teacher because of a shared address: not linked yet
  assert.equal(t.scan({ dev: 'L1', ...who('زينب كريم عبد الله') }, { ch: 'lan', ip: '10.0.0.5' }).bound, true);
  const p = t.scan({ dev: 'L2', ...who('سارة محمد علي') }, { ch: 'lan', ip: '10.0.0.5' });
  assert.equal(p.result, 'pending');
  assert.equal(p.bound, false);
  // the teacher turned the setting off: students may sign out
  const off = setup({ deviceBinding: false });
  assert.equal(off.scan({ dev: 'phoneA', ...who('أحمد علي حسين') }).bound, false);
});

test('a student in two sections keeps one phone for both, and the teacher releases both at once', () => {
  const t = setup();
  const lab = t.td.addSection('evening');
  t.td.addStudents(lab.id, [
    { name: 'أحمد علي حسين', studentNo: '1001', phone: '7701110001' }, // the same student
    { name: 'هدى صباح نوري', studentNo: '1002', phone: '07709990002' }, // another student with a number used in the first section
  ]);
  const labScan = (dev, ex, ph) => {
    const step = stepAt(labSes, t.clock.get());
    return t.ev.handle({ kind: 'scan', sid: labSes.id, ch: 'web', receivedAt: t.clock.get(), body: { step, tok: tokenFor(labSes, step), dev, ex, ph: phoneKey(ph) } });
  };
  assert.equal(t.scan({ dev: 'phoneA', ...who('أحمد علي حسين') }).result, 'present');
  assert.equal(t.scan({ dev: 'phoneB', ...who('زينب كريم عبد الله') }).result, 'present');
  t.td.endSession(t.ses.id, t.clock.get());
  const labSes = t.td.startSession(lab.id, 'SESS0000LB', t.clock.get());
  assert.equal(labScan('phoneX', '1001', '07701110001').code, 'BOUND_OTHER', 'the link of the first section counts here too');
  assert.equal(labScan('phoneA', '1001', '07701110001').result, 'present');
  assert.equal(labScan('phoneB', '1002', '07709990002').code, 'DEVICE_BOUND_OTHER', 'the same number, but not the same student');
  // a new phone: one release clears the link in both sections and remembers it
  t.clock.add(60_000);
  const first = t.student('أحمد علي حسين');
  t.td.takeTouched();
  t.td.resetDevice(first.id);
  assert.equal(t.td.takeTouched().length, 2);
  const [a, b] = t.td.entriesOf(first);
  assert.deepEqual([a.devices, b.devices], [{}, {}]);
  assert.equal(a.released.web.id, 'phoneA');
  assert.equal(a.released.at, t.clock.get());
  assert.deepEqual(a.released, b.released);
  // a scan that reached the server just before the release is newer than it
  assert.equal(t.td.getRecord(labSes.id, b.id).status, 'present');
  t.td.removeRecord(labSes.id, b.id);
  t.clock.add(-5000);
  assert.equal(labScan('phoneN', '1001', '07701110001').bound, true);
  assert.ok(b.devices.web.at > b.released.at);
  // the record of what was released is kept in backups
  const copy = new TeacherData({ clock: t.clock.get });
  copy.replaceAll(JSON.parse(JSON.stringify(t.td.exportData())));
  assert.equal(copy.getStudent(b.id).released.web.id, 'phoneA');
  assert.equal(copy.getStudent(b.id).devices.web.id, 'phoneN');
});

test('hall network: a new address of the teacher PC does not lock students out', () => {
  const t = setup({ webIpCheck: false });
  const at = (host, dev, name) => t.scan({ dev, host, ...who(name) }, { ch: 'lan' });
  assert.equal(at('192.168.1.5:7676', 'L1', 'أحمد علي حسين').result, 'present');
  assert.equal(t.student('أحمد علي حسين').devices.lan.host, '192.168.1.5:7676');
  assert.equal(at('192.168.1.5:7676', 'L9', 'أحمد علي حسين').code, 'BOUND_OTHER');
  t.td.endSession(t.ses.id, t.clock.get());
  const next = t.td.startSession(t.sec.id, 'SESS0000NX', t.clock.get());
  const scan2 = (host, dev, name) => {
    const step = stepAt(next, t.clock.get());
    return t.ev.handle({ kind: 'scan', sid: next.id, ch: 'lan', receivedAt: t.clock.get(), body: { step, tok: tokenFor(next, step), dev, host, ...who(name) } });
  };
  // the same phone has another id for the new address
  assert.equal(scan2('192.168.43.7:7676', 'L1b', 'أحمد علي حسين').result, 'present');
  assert.deepEqual([t.student('أحمد علي حسين').devices.lan.id, t.student('أحمد علي حسين').devices.lan.host], ['L1b', '192.168.43.7:7676']);
  assert.equal(scan2('192.168.43.7:7676', 'L1b', 'زينب كريم عبد الله').code, 'DEVICE_BOUND_OTHER');
  // on the website there is one address: what the phone says about it is ignored
  t.td.bindDevice(t.student('محمد جاسم محمد'), 'web', 'W1', t.clock.get());
  const step = stepAt(next, t.clock.get());
  const r = t.ev.handle({ kind: 'scan', sid: next.id, ch: 'web', receivedAt: t.clock.get(), body: { step, tok: tokenFor(next, step), dev: 'W2', host: 'x', ...who('محمد جاسم محمد') } });
  assert.equal(r.code, 'BOUND_OTHER');
});

test('exam number and phone must match the section list', () => {
  const t = setup();
  // written differently: Arabic digits, +964 and spaces
  assert.equal(t.scan({ dev: 'p1', ex: '١٠٠٢', ph: phoneKey('+964 770 111 0002') }).result, 'present');
  assert.equal(t.scan({ dev: 'p2', ex: '1003', ph: phoneKey('07709999999') }).code, 'WRONG_PHONE');
  assert.equal(t.scan({ dev: 'p2', ex: '1003', ph: '' }).code, 'WRONG_PHONE');
  assert.equal(t.scan({ dev: 'p3', ex: '9999', ph: phoneKey('07701110003') }).code, 'NOT_LISTED');
  // listed without a phone: the exam number is enough
  assert.equal(t.scan({ dev: 'p4', ex: '1004', ph: phoneKey('07805555555') }).result, 'present');
  // not signed in (a student page from before the sign-in), or a name picked from the old list
  assert.equal(t.scan({ dev: 'p5', name: 'محمد جاسم محمد' }).code, 'LOGIN_REQUIRED');
  assert.equal(t.ev.handle({ kind: 'claim', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body: { ticket: 'x', studentId: 'y', dev: 'p5' } }).code, 'LOGIN_REQUIRED');
  // a student of another section of this teacher
  const other = t.td.addSection('evening');
  t.td.addStudents(other.id, [{ name: 'علي كاظم جواد', studentNo: '2001', phone: '07702220001' }]);
  const r = t.scan({ dev: 'p6', ex: '2001', ph: phoneKey('07702220001') });
  assert.equal(r.code, 'OTHER_SECTION');
  assert.match(r.message, /مسائي/);
});

test('expired, forged and unknown codes are refused', () => {
  const t = setup();
  const step = stepAt(t.ses, t.clock.get());
  t.clock.add(20_000);
  assert.equal(t.scan({ dev: 'p1', ...who('سارة محمد علي'), step }).code, 'EXPIRED');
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
  const r = t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: arrived, body: { step, tok: tokenFor(t.ses, step), dev: 'p9', ...who('محمد جاسم محمد') } });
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

test('local network: IP check and separate phone binding per channel', () => {
  const t = setup();
  assert.equal(t.scan({ dev: 'L1', ...who('أحمد علي حسين') }, { ch: 'lan', ip: '192.168.1.20' }).result, 'present');
  // A second student from the same address waits for the teacher (one phone, two browsers; or a router hiding the phones).
  assert.equal(t.scan({ dev: 'L2', ...who('زينب كريم عبد الله') }, { ch: 'lan', ip: '192.168.1.20' }).result, 'pending');
  const zainab = t.student('زينب كريم عبد الله');
  assert.match(t.td.getRecord(t.ses.id, zainab.id).reason, /أحمد علي حسين/);
  assert.equal(zainab.devices && zainab.devices.lan, undefined, 'a doubtful check-in does not link the phone');
  assert.equal(t.scan({ dev: 'L2', ...who('زينب كريم عبد الله') }, { ch: 'lan', ip: '192.168.1.20' }).result, 'pending');
  assert.equal(t.scan({ dev: 'L2', ...who('زينب كريم عبد الله') }, { ch: 'lan', ip: '192.168.1.21' }).result, 'present');
  const ahmad = t.student('أحمد علي حسين');
  assert.equal(ahmad.devices.lan.id, 'L1');
  assert.equal(ahmad.devices.web, undefined);
  // The same student may also use the website from his phone (a different browser storage).
  t.td.endSession(t.ses.id, t.clock.get());
  const ses2 = t.td.startSession(t.sec.id, 'SESS000003', t.clock.get());
  const step = stepAt(ses2, t.clock.get());
  const r = t.ev.handle({ kind: 'scan', sid: ses2.id, ch: 'web', receivedAt: t.clock.get(), body: { step, tok: tokenFor(ses2, step), dev: 'W1', ...who('أحمد علي حسين') } });
  assert.equal(r.result, 'present');
});

test('offline scans: accepted in the lecture, reviewed after it, refused when stale', () => {
  const t = setup();
  const scannedAt = t.clock.get() + 500;
  const step = stepAt(t.ses, scannedAt);
  t.clock.add(90_000);
  // phone clock is 50 s behind the server
  const sentAt = t.clock.get() - 50_000;
  const body = { step, tok: tokenFor(t.ses, step), dev: 'off1', ...who('سارة محمد علي'), queued: true, scannedAt: scannedAt - 50_000, sentAt };
  assert.equal(t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body }).result, 'present');
  // impossible timing -> pending
  const bad = { ...body, dev: 'off2', ...who('محمد جاسم محمد'), scannedAt: scannedAt - 50_000 + 120_000 };
  const r2 = t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body: bad });
  assert.equal(r2.result, 'pending');
  // arrives long after the end -> review (smart)
  t.td.endSession(t.ses.id, t.clock.get());
  t.clock.add(10 * 60_000);
  const late = { ...body, dev: 'off3', ...who('زينب كريم عبد الله'), sentAt: t.clock.get() - 50_000 };
  const r3 = t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body: late });
  assert.equal(r3.result, 'pending');
  assert.equal(t.td.getRecord(t.ses.id, t.student('زينب كريم عبد الله').id).reason, 'وصل بعد انتهاء المحاضرة');
  // policy reject
  t.td.updateSettings({ offlinePolicy: 'reject' });
  assert.equal(t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body: { ...late, dev: 'off4', ...who('أحمد علي حسين') } }).code, 'OFFLINE_REJECTED');
  t.td.updateSettings({ offlinePolicy: 'smart', offlineMaxHours: 1 });
  t.clock.add(2 * 3_600_000);
  assert.equal(t.ev.handle({ kind: 'scan', sid: t.ses.id, ch: 'web', receivedAt: t.clock.get(), body: { ...late, dev: 'off5', ...who('أحمد علي حسين') } }).code, 'OFFLINE_TOO_OLD');
});

test('paused lecture, late marking and manual edits', () => {
  const t = setup({ lateAfterMinutes: 5 });
  t.td.setPaused(t.ses.id, true);
  assert.equal(t.scan({ dev: 'a', ...who('أحمد علي حسين') }).code, 'PAUSED');
  t.td.setPaused(t.ses.id, false);
  t.clock.add(6 * 60_000);
  assert.equal(t.scan({ dev: 'a', ...who('أحمد علي حسين') }).result, 'late');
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
