
/**
 * Arabic name normalisation and fuzzy matching, so that a student who types
 * "احمد علي حسين" is matched to "أحمد علي حسين الجبوري" in the teacher's list.
 */

const DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E8\u06EA-\u06ED]/g;

function toLatinDigits(s) {
  return s
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

function normalizeName(input) {
  let s = toLatinDigits(String(input ?? '')).normalize('NFKC');
  s = s.replace(DIACRITICS, '').replace(/\u0640/g, ''); // tashkeel + tatweel
  s = s
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/[ىیے]/g, 'ي')
    .replace(/ئ/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/[ةۀ]/g, 'ه')
    .replace(/ھ/g, 'ه')
    .replace(/ک/g, 'ك')
    .toLowerCase();
  s = s.replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  // "عبد الله" == "عبدالله", "ابو بكر" == "ابوبكر"
  s = s.replace(/(^| )عبد (?=ال)/g, '$1عبد').replace(/(^| )ابو (?=\S)/g, '$1ابو');
  return s;
}

function nameTokens(name) {
  const n = normalizeName(name);
  return n ? n.split(' ') : [];
}

function normalizeStudentNo(no) {
  return toLatinDigits(String(no ?? '')).replace(/[\s\-_/\\.]/g, '').toLowerCase();
}

function leadingMatches(a, b) {
  const k = Math.min(a.length, b.length);
  let i = 0;
  while (i < k && a[i] === b[i]) i++;
  return i;
}

// A name cut short in the middle of a compound: "عبد" for "عبد الله", "ابو" for "ابو بكر".
const COMPOUND_HEADS = new Set(['عبد', 'عبدال', 'ابو']);
function compoundCut(a, b) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return COMPOUND_HEADS.has(short) && long.length > short.length && long.startsWith(short);
}

/** True when the shorter name is the start of the longer one (at least 3 parts). */
function prefixMatch(t, p) {
  const k = Math.min(t.length, p.length);
  if (k < 3) return false;
  const lead = leadingMatches(t, p);
  return lead === k || (lead === k - 1 && compoundCut(t[k - 1], p[k - 1]));
}

/**
 * @param {{name?: string, studentNo?: string}} who
 * @param {Array<{id: string, name: string, studentNo?: string}>} students
 * @returns {{match: object|null, suggestions: string[]}}
 */
function matchStudent(who, students) {
  const no = normalizeStudentNo(who.studentNo);
  if (no.length >= 2) {
    const byNo = students.filter((s) => s.studentNo && normalizeStudentNo(s.studentNo) === no);
    if (byNo.length === 1) return { match: byNo[0], suggestions: [] };
  }
  const p = nameTokens(who.name);
  if (!p.length) return { match: null, suggestions: [] };
  const pj = p.join(' ');
  const prepared = students.map((s) => ({ s, t: nameTokens(s.name) }));

  const exact = prepared.filter((x) => x.t.join(' ') === pj);
  if (exact.length === 1) return { match: exact[0].s, suggestions: [] };
  if (exact.length > 1) return { match: null, suggestions: exact.map((x) => x.s.id) };

  // Prefix match: "first, father, grandfather" at least, e.g. 3-part vs 4-part names.
  const prefix = prepared.filter((x) => prefixMatch(x.t, p));
  if (prefix.length === 1) return { match: prefix[0].s, suggestions: [] };

  // No safe match: rank suggestions for the picker.
  const scored = prepared
    .map((x) => {
      const lead = leadingMatches(x.t, p);
      const overlap = x.t.filter((tok) => p.includes(tok)).length;
      return { id: x.s.id, score: lead * 10 + overlap };
    })
    .filter((x) => x.score >= 10)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((x) => x.id);
  return { match: null, suggestions: scored };
}

export { normalizeName, nameTokens, normalizeStudentNo, matchStudent, toLatinDigits };
