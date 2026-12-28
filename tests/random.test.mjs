// مدخلات عشوائية: ما يصل من الكاميرا والقوائم والملفات المحفوظة وهواتف الطلبة قد يكون أي شيء، ولا يجوز أن يوقف الصفحة
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

import { tokenFor, stepAt, extractCode, verifyToken } from '../site/js/core/tokens.js';
import { examKey, normalizeName } from '../site/js/core/arabic.js';
import { TeacherData, mergeDoc } from '../site/js/core/model.js';
import { DeptData } from '../site/js/core/dept.js';
import { Evaluator } from '../site/js/core/evaluator.js';
import { rowsToStudents, parseText } from '../site/js/xlsx.js';
import { AppError, sameData } from '../site/js/core/util.js';

const TIMES = 10_000; // of each kind

/** The same "random" numbers in every run, so that a failure can be looked at again. */
function dice(seed, odd = 0.35) {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  return { rnd, pick, some: (list, max) => Array.from({ length: Math.floor(rnd() * (max + 1)) }, () => pick(list)), maybe: (v) => (rnd() < odd ? pick(ODD) : v) };
}

const ODD = [null, undefined, 0, -1, 1e20, NaN, '', 'x', '<img src=x onerror=alert(1)>', true, [], [1], {}, { a: 1 }, 'ا'.repeat(500), '2026-01-01', '%E0%A4%A', '\u202e\u0000'];

function lecture() {
  let now = 1_790_000_000_000;
  const td = new TeacherData({ clock: () => now, codeKey: 'teacher-1' });
  td.setProfile({ displayName: 'د. علي', subject: 'الرياضيات' });
  const sec = td.addSection('morning');
  td.addStudents(sec.id, [{ name: 'أحمد علي حسين', studentNo: '1001', phone: '07701110001' }, { name: 'زينب كريم عبد الله', studentNo: '1002', phone: '' }]);
  const ses = td.startSession(sec.id, 'SESS000001', now);
  return { td, sec, ses, now: () => now, wait: (ms) => { now += ms; } };
}

test('10,000 scanned texts: a code is found only where there is one, on the phone as on the computer', () => {
  const { some, pick, rnd } = dice(1);
  const { ses } = lecture();
  const good = tokenFor(ses, 3);
  const self = { crypto: globalThis.crypto };
  vm.runInNewContext(readFileSync(new URL('../site/s/outbox.js', import.meta.url), 'utf8'), { self, Uint8Array });
  const phone = Object.values(self).find((x) => x && x.parseCode);
  const PARTS = ['#', '.', '.', '/', '%', '%23', '%E0%A4%A', ' ', '\u200f', '\u0000', '\n', 'ACCT1234', ses.id, '3', '٣', '-1', '1e9', good, good.slice(1), 'https://x.test/s/', '<script>', 'أحمد'];
  let found = 0;
  for (let i = 0; i < TIMES; i++) {
    const text = rnd() < 0.05 ? pick(ODD) : rnd() < 0.05 ? `${some(PARTS, 2).join('')}#ACCT1234.${ses.id}.${pick(['3', '4', '٣', ''])}.${pick([good, good.slice(1), 'AAAAAAAAAA'])}` : some(PARTS, 9).join('');
    const own = [extractCode(text), phone.parseCode(text)];
    for (const c of own) {
      if (!c) continue;
      assert.match(`${c.acct}.${c.sid}.${c.step}.${c.tok}`, /^[A-Za-z0-9]{8}\.[A-Za-z0-9]{6,16}\.\d{1,9}\.[A-Za-z0-9_-]{10}$/, JSON.stringify(text));
      assert.equal(verifyToken(ses, c.step, c.tok), c.step === 3 && c.tok === good, 'only the real signature is good');
      found++;
    }
    if (own[0]) assert.ok(own[1], `the phone reads what the computer reads: ${JSON.stringify(text)}`);
  }
  assert.ok(found > 50, `some of them are codes (${found})`);
});

test('10,000 pasted lists: every student taken has a name, and the section stays usable', () => {
  const { some, pick, rnd, maybe } = dice(2);
  const CELLS = ['ت', '1', '2', 'الاسم', 'اسم الطالب', 'الرقم الامتحاني', 'رقم الهاتف', 'الرمز الشخصي', 'الشعبة', 'المرحلة', 'الدوام', 'أحمد علي حسين', 'زينب كريم', '1- سارة محمد', 'Ali Hasan',
    '1001', '٢٠٢٥٠٠١', '07701110001', '+964 770 111 0002', '7701110003', '482913', 'صباحي', 'مسائي', 'أ', '', ' ', '=1+1', '<b>x</b>', '\u202e', 'ا'.repeat(400), '%', '((((', '\\'];
  let taken = 0;
  let t = lecture();
  for (let i = 0; i < TIMES; i++) {
    const rows = Array.from({ length: Math.floor(rnd() * 6) }, () => some(CELLS, 6).map((c) => (rnd() < 0.05 ? maybe(c) : c)));
    const list = rnd() < 0.5 ? rowsToStudents(rows) : parseText(rnd() < 0.02 ? pick(ODD) : rows.map((r) => r.join(pick(['\t', ',', '،', ';', ' ', ' | ']))).join(pick(['\n', '\r\n'])));
    for (const s of list) assert.ok(typeof s.name === 'string' && s.name.trim().length >= 2, JSON.stringify(rows));
    if (i % 200 === 0) t = lecture(); // a section is not filled without end
    t.td.addStudents(t.sec.id, rnd() < 0.02 ? [pick(ODD)] : list);
    const now = t.td.studentsOf(t.sec.id);
    assert.ok(now.every((s) => normalizeName(s.name) && s.code), 'everybody in the section has a name and a code');
    const numbers = now.map((s) => examKey(s.studentNo)).filter(Boolean);
    assert.equal(new Set(numbers).size, numbers.length, 'an exam number is not entered twice');
    taken += list.length;
  }
  assert.ok(taken > 5000, `many of the lists had students (${taken})`);
});

test('10,000 saved documents with wrong values: the pages of the teacher and the department stay open', () => {
  const { pick, maybe, rnd } = dice(3);
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (let i = 0; i < TIMES / 10; i++) {
      const docs = () => [
        ['acct', { settings: maybe({ absence: maybe({ planned: maybe(15), notice: maybe(5) }), rotateSeconds: maybe(2), inst: maybe({ university: maybe('x') }) }), profile: maybe({ displayName: maybe('د. علي'), subject: maybe('مادة') }), su: maybe(1), pu: maybe(1) }],
        ['sec:sec1', { id: maybe('sec1'), shift: maybe('morning'), name: maybe('أ'), stage: maybe('الثانية'), planned: maybe(15), order: maybe(0), grp: maybe('g1'), u: maybe(3) }],
        ['stu:st01', { id: maybe('st01'), sectionId: maybe('sec1'), name: maybe('أحمد'), studentNo: maybe('123'), phone: maybe('0770'), code: maybe('482913'), cu: maybe(2), createdAt: maybe(1), notes: maybe(''), u: maybe(2) }],
        ['ses:se01', { id: maybe('se01'), sectionId: maybe('sec1'), status: maybe('closed'), startedAt: maybe(1.79e12), endedAt: maybe(1.7900001e12), rotateMs: maybe(2000), records: maybe({ st01: maybe({ status: maybe('present'), at: maybe(5), u: maybe(4) }), st02: maybe({ status: 'late' }) }), u: maybe(3) }],
        [maybe(pick(['sec:sec1', 'stu:st01', 'ses:se02'])), maybe({ del: maybe(1), u: maybe(9) })],
      ];
      const [mine, theirs] = [docs(), docs()];
      const td = new TeacherData({ clock: () => 1.8e12, codeKey: 'a1' });
      mine.forEach(([key, data], k) => {
        const other = theirs[k][1];
        if (typeof key === 'string') assert.ok(sameData(mergeDoc(key, data, other), mergeDoc(key, other, data)), `both devices keep the same copy of ${key}: ${JSON.stringify([data, other])}`);
        td.applyDoc(key, data);
        td.applyDoc(key, mergeDoc(key, data, other));
      });
      for (const s of td.listSections()) { td.studentsOf(s.id); td.studentStats(s.id); }
      for (const s of td.d.sessions) td.sessionCounts(s);
      assert.ok(Number.isFinite(td.stamp()), 'the next change gets a real time');
      const dept = new DeptData({ clock: () => 1.8e12 });
      dept.setRules(maybe({ notice: 5, final: 10, fail: 10, excused: 15 }));
      dept.apply(mine.map(([key, data]) => ({ acc: rnd() < 0.5 ? 'a1' : 'a2', key, data })));
      dept.overview([{ id: 'a1', role: 'head', name: maybe('د. علي'), subject: maybe('مادة') }, { id: 'a2', role: 'member', name: 'x', subject: 'y' }]);
    }
  } finally { console.warn = warn; }
});

test('10,000 scans with invented contents: nobody is registered without the real code and the own account', () => {
  const { pick, maybe, rnd } = dice(4, 0.1);
  let marked = 0;
  for (let i = 0; i < TIMES / 100; i++) {
    const t = lecture();
    const ev = new Evaluator({ td: t.td });
    const [ahmed] = t.td.studentsOf(t.sec.id);
    for (let k = 0; k < 100; k++) {
      t.wait(Math.floor(rnd() * 3000));
      const step = maybe(stepAt(t.ses, t.now()) - Math.floor(rnd() * 8));
      const tok = maybe(tokenFor(t.ses, Number.isInteger(step) ? step : 0));
      const auth = maybe({ ex: maybe(pick(['1001', '1002', '1003'])), code: maybe(pick([ahmed.code, '000000'])), at: maybe(1), free: maybe(0) });
      const sid = maybe(t.ses.id);
      const before = JSON.stringify(t.td.d.records);
      const r = ev.handle(rnd() < 0.02 ? { kind: pick(ODD) } : { kind: pick(['scan', 'scan', 'scan', 'claim']), sid, ch: maybe('web'), ip: maybe('10.0.0.1'), receivedAt: maybe(t.now()), body: maybe({ step, tok, dev: maybe(pick(['phoneA', 'phoneB'])), queued: maybe(false), scannedAt: maybe(1), sentAt: maybe(1), auth }) });
      assert.equal(typeof r.ok, 'boolean');
      const after = JSON.stringify(t.td.d.records);
      const real = sid === t.ses.id && tok === tokenFor(t.ses, Number(step)) && String(auth?.ex) === '1001' && String(auth?.code) === ahmed.code;
      if (before !== after || r.ok) { assert.ok(real, 'the real code and the own account'); marked++; } else assert.ok(r.code && r.message, 'the phone gets a reason');
    }
  }
  assert.ok(marked > 100, `some of them were real (${marked})`);
});

test('what a page refuses is said in words, never as an unknown error', () => {
  const { td, sec } = lecture();
  for (const v of ODD) {
    for (const act of [() => td.addSection(v, v), () => td.setProfile({ displayName: v, subject: v }), () => td.addStudents(v, []), () => td.updateSettings(v), () => td.addStudents(sec.id, [v])]) {
      try { act(); } catch (e) { assert.ok(e instanceof AppError && /\p{L}/u.test(e.message), `${JSON.stringify(v)}: ${e.stack}`); }
    }
  }
});
