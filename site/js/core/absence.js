/*
 * قواعد الغياب حسب التعليمات الامتحانية: النسبة من المحاضرات المقررة للمادة في الفصل كله، لا من التي أُقيمت حتى الآن.
 *   تنبيه ثم إنذار عند بلوغ نسبة معينة، ورسوب بالغياب عند تجاوز نسبة بلا عذر أو نسبة أعلى مع عذر مشروع.
 * النسب قابلة للتعديل لأن الجامعات تختلف فيها، والقيم الافتراضية من دليل الوزارة للسنة 2026–2027.
 *
 * One file for both pages: the teacher's page imports it as a module, the student's page loads it as a plain script,
 * so it only sets a global.
 */
(function (root) {
  'use strict';

  const DEFAULT_RULES = Object.freeze({
    planned: 15, // lectures of the term; 0: count the lectures held so far
    hours: 2, // hours of one lecture, for the reports
    notice: 5, // a notice from this share of absences
    first: 0, // a first warning; 0: not used
    final: 10, // the final warning
    fail: 10, // failed for absence above this share without an excuse
    excused: 15, // and above this one with an excuse
  });

  const PRESETS = Object.freeze([
    { id: 'guide', name: 'دليل الوزارة 2026–2027', notice: 5, first: 0, final: 10, fail: 10, excused: 15 },
    { id: 'steps', name: 'تنبيه ثم إنذاران (3 و5 و7)', notice: 3, first: 5, final: 7, fail: 10, excused: 15 },
  ]);

  const LEVELS = Object.freeze({
    none: { rank: 0, label: '—', action: '' },
    ok: { rank: 1, label: 'منتظم', action: '' },
    notice: { rank: 2, label: 'تنبيه', action: 'تنبيه' },
    first: { rank: 3, label: 'إنذار أولي', action: 'إنذار أولي' },
    final: { rank: 4, label: 'إنذار نهائي', action: 'إنذار نهائي' },
    fail: { rank: 5, label: 'راسب بالغياب', action: 'راسب بالغياب' },
  });

  function num(v, def, min, max) {
    const n = Number(v);
    if (v === '' || v == null || !Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, Math.round(n * 10) / 10));
  }

  /** Rules a person typed, or that came from a server: the missing ones from `base`, all of them possible and in order. */
  function sanitizeRules(patch, base) {
    const b = Object.assign({}, DEFAULT_RULES, base || {});
    const p = patch || {};
    const r = {
      planned: Math.round(num(p.planned, b.planned, 0, 200)),
      hours: num(p.hours, b.hours, 0.5, 8),
      notice: num(p.notice, b.notice, 0, 100),
      first: num(p.first, b.first, 0, 100),
      final: num(p.final, b.final, 1, 100),
      fail: num(p.fail, b.fail, 1, 100),
      excused: num(p.excused, b.excused, 1, 100),
    };
    r.excused = Math.max(r.excused, r.fail);
    r.final = Math.min(r.final, r.fail);
    if (r.first) r.first = Math.min(r.first, r.final);
    if (r.notice) r.notice = Math.min(r.notice, r.first || r.final);
    return r;
  }

  /** The rules a teacher saved. Before version 3 there were two percentages of the lectures held; those the teacher changed are kept. */
  function savedRules(settings) {
    const s = settings || {};
    if (s.absence && typeof s.absence === 'object') return sanitizeRules(s.absence);
    const warn = num(s.warnPercent, 10, 1, 100);
    const fail = num(s.failPercent, 15, 1, 100);
    if (warn === 10 && fail === 15) return DEFAULT_RULES;
    return sanitizeRules({ planned: 0, notice: Math.min(5, warn), final: warn, fail, excused: Math.max(15, fail) });
  }

  /** Only the percentages: what a department decides for all its teachers. */
  function percentsOf(rules) {
    const { notice, first, final, fail, excused } = sanitizeRules(rules);
    return { notice, first, final, fail, excused };
  }

  /** The rules of a section: the teacher's, the department's percentages over them, and the lectures planned for this section. */
  function rulesFor(settings, dept, planned) {
    const r = Object.assign({}, savedRules(settings), dept ? percentsOf(dept) : {});
    if (planned) r.planned = planned;
    return sanitizeRules(r);
  }

  /** The rules in one sentence. */
  function rulesText(r) {
    const p = (v) => `\u200e${v}%`; // the mark keeps the sign after the number inside an Arabic sentence
    return [r.notice && `تنبيه عند ${p(r.notice)}`, r.first && `إنذار أولي عند ${p(r.first)}`, `إنذار نهائي عند ${p(r.final)}`, `رسوب بالغياب فوق ${p(r.fail)} بلا عذر أو ${p(r.excused)} مع العذر`].filter(Boolean).join('، ');
  }

  const round1 = (v) => Math.round(v * 10) / 10;

  /**
   * What the rules say about a student: {held: lectures counted for the student, absent: without an excuse, excused}.
   *  base    the lectures the share is taken of
   *  pct     share of absences without an excuse, allPct: with the excused ones
   *  left    absences without an excuse that are still possible before failing
   *  byExcuse  failed only because of the excused ones: then allPct is the share that counts
   */
  function judge(count, rules) {
    const held = count.held || 0;
    const absent = count.absent || 0;
    const all = absent + (count.excused || 0);
    const base = Math.max(rules.planned || 0, held);
    if (!held || !base) return { base, pct: 0, allPct: 0, left: null, level: 'none' };
    const share = (n) => (n * 100) / base;
    const over = (n, limit) => share(n) > limit + 1e-9;
    const reached = (n, limit) => limit > 0 && share(n) >= limit - 1e-9;
    const most = (limit) => Math.floor((limit * base) / 100 + 1e-9);
    const level = over(absent, rules.fail) || over(all, rules.excused) ? 'fail'
      : reached(absent, rules.final) ? 'final'
        : reached(absent, rules.first) ? 'first'
          : reached(absent, rules.notice) ? 'notice'
            : 'ok';
    const left = level === 'fail' ? 0 : Math.max(0, Math.min(most(rules.fail) - absent, most(rules.excused) - all));
    return { base, pct: round1(share(absent)), allPct: round1(share(all)), left, level, byExcuse: level === 'fail' && !over(absent, rules.fail) };
  }

  /** At which absence without an excuse each level begins, in a term of `rules.planned` lectures: {notice: 2, final: 3, fail: 4}. A level that is jumped over is left out. */
  function thresholds(rules) {
    const out = {};
    const held = rules.planned || 0;
    let rank = LEVELS.ok.rank;
    for (let n = 1; n <= held && !out.fail; n++) {
      const { level } = judge({ held, absent: n }, rules);
      if (LEVELS[level].rank > rank) { out[level] = n; rank = LEVELS[level].rank; }
    }
    return out;
  }

  root.HadirAbsence = { DEFAULT_RULES, PRESETS, LEVELS, sanitizeRules, savedRules, percentsOf, rulesFor, rulesText, judge, thresholds };
})(typeof globalThis !== 'undefined' ? globalThis : self);
