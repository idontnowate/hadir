
/**
 * Arabic name normalisation (to find the same name written differently), and the forms in which exam
 * numbers, personal codes and phone numbers are compared.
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

/**
 * The form of an exam number or a personal code used to compare it: Latin digits, lower case, without spaces,
 * separators (- _ / \\ .) and the invisible direction marks that text copied from Excel or Word often carries.
 * The same rule is in the student page (s/outbox.js), supabase/hadir.sql and local/server.py.
 */
const EXAM_SEPARATORS = /[\s\-_/\\.\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** Latin digits, without spaces, separators or invisible marks; upper and lower case stay as they are. */
function compact(v) {
  return toLatinDigits(String(v ?? '')).replace(EXAM_SEPARATORS, '');
}

function examKey(no) {
  return compact(no).toLowerCase();
}

/**
 * The part of a phone number used to compare it: its last 10 digits, so that "07701234567",
 * "7701234567" (Excel drops the leading zero) and "+964 770 123 4567" are the same number.
 * Empty when there are fewer than 7 digits. Same rule in s/outbox.js, hadir.sql and server.py.
 */
function phoneKey(phone) {
  const d = toLatinDigits(String(phone ?? '')).replace(/\D/g, '');
  return d.length >= 7 ? d.slice(-10) : '';
}

/** What a search box compares: a name without its hamzas and vowel marks, a number without its spaces. */
function searchKey(v) {
  return normalizeName(v).replace(/(\d) (?=\d)/g, '$1');
}

export { normalizeName, examKey, phoneKey, compact, toLatinDigits, searchKey };
