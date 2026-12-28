/* تصدير سجلات الحضور إلى Excel واستيراد أسماء الطلاب (مكتبة ExcelJS تُحمَّل عند الحاجة فقط). */
import { cleanText, sectionLabel } from './core/util.js';
import { toLatinDigits } from './core/arabic.js';
import { cleanCode, LEVELS } from './core/model.js';

let lib = null;
function loadExcel() {
  if (lib) return lib;
  lib = new Promise((resolve, reject) => {
    if (self.ExcelJS) return resolve(self.ExcelJS);
    const s = document.createElement('script');
    s.src = new URL('../vendor/exceljs.min.js', import.meta.url).href;
    s.onload = () => resolve(self.ExcelJS);
    s.onerror = () => { lib = null; reject(new Error('تعذّر تحميل مكتبة Excel. تحقق من الاتصال ثم أعد المحاولة')); };
    document.head.appendChild(s);
  });
  return lib;
}

async function toBlob(wb) {
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const STATUS_CELL = {
  present: { text: '✓', fill: 'FFDCFCE7', font: 'FF15803D' },
  late: { text: 'ت', fill: 'FFFFEDD5', font: 'FFC2410C' },
  excused: { text: 'م', fill: 'FFFEF9C3', font: 'FFA16207' },
  pending: { text: '؟', fill: 'FFE0E7FF', font: 'FF4338CA' },
  absent: { text: '✗', fill: 'FFFEE2E2', font: 'FFB91C1C' },
};
const STATUS_TEXT = { present: 'حاضر', late: 'متأخر', excused: 'مجاز', pending: 'بانتظار الموافقة', absent: 'غائب' };
const METHOD_TEXT = { app: 'تطبيق الطالب', web: 'الموقع (إنترنت)', lan: 'شبكة القاعة', manual: 'يدوي', offline: 'بدون اتصال (أُرسل لاحقاً)', qr: 'رمز QR' };
const LEVEL_CELL = {
  notice: { fill: 'FFFEF9C3', font: 'FF854D0E' },
  first: { fill: 'FFFFEDD5', font: 'FFC2410C' },
  final: { fill: 'FFFED7AA', font: 'FF9A3412' },
  fail: { fill: 'FFFEE2E2', font: 'FFB91C1C' },
};

// ------------------------------------------------------------------ import

function cellText(v) {
  if (v == null) return '';
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('');
    if ('result' in v) return cellText(v.result);
    if ('text' in v) return String(v.text);
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return '';
  }
  return String(v);
}

const NUMERIC = /^[\d\s.\-/()+]+$/;
const NAME_HEAD = /(^|[\s_\-/(])(ال)?اسم($|[\s_\-/)])|\bname\b/i;
const PHONE_HEAD = /(هاتف|الهاتف|موبايل|الموبايل|جوال|الجوال|تلفون|تليفون|phone|mobile|tel\b)/i;
const EXAM_HEAD = /(امتحان|exam)/i;
const NO_HEAD = /(رقم|الرقم|\bid\b|\bno\b|number|كود)/i;
const SECRET_HEAD = /(رمز|كود)[\s_-]*(ال)?(شخصي|سري|دخول)|رقم[\s_-]*(ال)?سري|كلمة[\s_-]*(ال)?(مرور|سر)|passw|passcode|\bpin\b/i;
const CODE_HEAD = /(^|[\s_\-/(])(ال)?(رمز|كود)($|[\s_\-/)])|\bcode\b/i;
const STAGE_HEAD = /(^|[\s_\-/(])(ال)?(مرحلة|مرحله)|\bstage\b/i;
const SHIFT_HEAD = /(^|[\s_\-/(])(ال)?(دوام|دراسة|دراسه|وجبة)($|[\s_\-/)])|\bshift\b/i;
const SECTION_HEAD = /(^|[\s_\-/(])(ال)?(شعبة|شعبه|كروب|مجموعة|مجموعه)($|[\s_\-/)])|\b(section|group)\b/i;
const SEQ_HEAD = /^(ت|م|#|ر\.?ت|تسلسل|التسلسل|seq)$/i;

/** Strip "1-", "١)", "3." numbering in front of a pasted name. */
function stripNumbering(s) {
  return toLatinDigits(s).replace(/^\s*\d{1,4}\s*[-.)\]:،,]\s*/, '').trim();
}

function looksLikeName(s) {
  const t = cleanText(s, 200);
  return t.length >= 3 && !NUMERIC.test(toLatinDigits(t)) && /\p{L}/u.test(t);
}

/** An Iraqi mobile number, written in any of the usual ways (07.., 7.. without the zero, +964 7.., 00964 7..). */
function looksLikePhone(s) {
  const d = toLatinDigits(String(s || '')).replace(/[\s\-().]/g, '');
  return /^(\+?964|00964|0)?7\d{9}$/.test(d);
}

/** A phone number as the teacher will see it: digits only, with the leading zero Excel drops put back. */
function tidyPhone(s) {
  const d = toLatinDigits(String(s || '')).replace(/[^\d+]/g, '');
  return /^7\d{9}$/.test(d) ? `0${d}` : d;
}

const shiftOf = (s) => (/مسائ|مسا[ءئ]|evening/i.test(s) ? 'evening' : /صباح|morning/i.test(s) ? 'morning' : '');

/**
 * Pick the name, exam number, phone and personal code columns from a grid of rows (array of arrays of strings).
 * The code, and the stage, shift and section of the student, are taken only from columns that say so in their heading.
 */
function rowsToStudents(rows) {
  rows = rows.map((r) => r.map((c) => cleanText(c, 200))).filter((r) => r.some((c) => c));
  if (!rows.length) return [];
  const width = Math.max(...rows.map((r) => r.length));
  let header = null;
  const headIdx = rows.findIndex((r, i) => i < 5 && r.some((c) => NAME_HEAD.test(c) && !PHONE_HEAD.test(c)) && !r.some(looksLikePhone));
  if (headIdx >= 0) header = rows[headIdx];
  const body = headIdx >= 0 ? rows.slice(headIdx + 1) : rows;

  let nameCol = -1;
  let noCol = -1;
  let phoneCol = -1;
  let codeCol = -1;
  let [stageCol, shiftCol, sectionCol] = [-1, -1, -1];
  if (header) {
    const find = (re) => header.findIndex((c, i) => ![nameCol, phoneCol, noCol, codeCol, stageCol, shiftCol, sectionCol].includes(i) && re.test(c) && !SEQ_HEAD.test(c.trim()));
    nameCol = header.findIndex((c) => NAME_HEAD.test(c) && !PHONE_HEAD.test(c));
    sectionCol = find(SECTION_HEAD);
    stageCol = find(STAGE_HEAD);
    shiftCol = find(SHIFT_HEAD);
    phoneCol = find(PHONE_HEAD);
    noCol = find(EXAM_HEAD);
    codeCol = find(SECRET_HEAD);
    if (noCol < 0) noCol = find(NO_HEAD);
    // just "code": the student's number when the list has no other number
    if (codeCol < 0 && noCol >= 0) codeCol = find(CODE_HEAD);
  }
  if (nameCol < 0) {
    // Column with the most name-like, longest text.
    let best = -1;
    for (let c = 0; c < width; c++) {
      const vals = body.map((r) => r[c] || '');
      const nameLike = vals.filter(looksLikeName);
      const score = nameLike.length * 10 + nameLike.reduce((m, v) => m + v.length, 0) / Math.max(1, nameLike.length);
      if (nameLike.length >= Math.max(1, vals.filter(Boolean).length * 0.5) && score > best) {
        best = score;
        nameCol = c;
      }
    }
  }
  if (nameCol < 0) return [];
  const filled = (c) => body.map((r) => r[c] || '').filter(Boolean);
  if (phoneCol < 0) {
    for (let c = 0; c < width; c++) {
      if (c === nameCol || c === noCol || c === codeCol) continue;
      const vals = filled(c);
      if (vals.length >= Math.max(1, body.length * 0.3) && vals.filter(looksLikePhone).length >= vals.length * 0.7) { phoneCol = c; break; }
    }
  }
  if (noCol < 0) {
    // A number-looking column (not a 1,2,3 sequence, not the phones).
    for (let c = 0; c < width; c++) {
      if ([nameCol, phoneCol, codeCol, stageCol, shiftCol, sectionCol].includes(c)) continue;
      const vals = filled(c).map(toLatinDigits);
      if (vals.length < Math.max(1, body.length * 0.5)) continue;
      const idLike = vals.filter((v) => /^[A-Za-z0-9\-/]{3,}$/.test(v));
      const isSeq = Number(vals[0]) < 10 && vals.every((v, i) => Number(v) === Number(vals[0]) + i);
      if (idLike.length >= vals.length * 0.8 && !isSeq) { noCol = c; break; }
    }
  }
  // personal codes differ from student to student; "department code" and the like do not
  const codes = codeCol >= 0 ? filled(codeCol).map(cleanCode) : [];
  if (new Set(codes).size < codes.length * 0.9) codeCol = -1;
  const out = [];
  for (const r of body) {
    const name = stripNumbering(r[nameCol] || '');
    if (!looksLikeName(name)) continue;
    out.push({
      name,
      studentNo: noCol >= 0 ? toLatinDigits(r[noCol] || '').trim() : '',
      phone: phoneCol >= 0 ? tidyPhone(r[phoneCol]) : '',
      ...(codeCol >= 0 && cleanCode(r[codeCol]) ? { code: cleanCode(r[codeCol]) } : {}),
      ...(sectionCol >= 0 && r[sectionCol] ? { section: r[sectionCol] } : {}),
      ...(stageCol >= 0 && r[stageCol] ? { stage: r[stageCol] } : {}),
      ...(shiftCol >= 0 && shiftOf(r[shiftCol] || '') ? { shift: shiftOf(r[shiftCol]) } : {}),
    });
  }
  return out;
}

const NUM_TOKEN = /^[+\d٠-٩][\d٠-٩\-+/()]*$/;

/** "أحمد علي حسين 1001 0770 123 4567" -> ['أحمد علي حسين', '1001', '07701234567'] */
function splitTrailingNumbers(line) {
  const tokens = line.split(/\s+/).filter(Boolean);
  let k = tokens.length;
  while (k > 0 && NUM_TOKEN.test(tokens[k - 1])) k--;
  const nums = tokens.slice(k);
  if (!k || !nums.length) return [line];
  const cells = [tokens.slice(0, k).join(' ')];
  // a phone number may be written in groups: find the longest ending that is one
  for (let n = Math.min(4, nums.length); n >= 1; n--) {
    const tail = nums.slice(-n).join('');
    if (looksLikePhone(tail)) {
      if (nums.length > n) cells.push(nums.slice(0, -n).join(''));
      cells.push(tail);
      return cells;
    }
  }
  return cells.concat(nums);
}

/** Parse pasted text: one student per line; the exam number and phone separated by tab, comma, ; or spaces. */
function parseText(text) {
  const rows = String(text || '')
    .split(/\r?\n/)
    .map((line) => {
      let cells = line.split(/\t|;|\|/).map((c) => c.trim());
      if (cells.length <= 1) {
        const parts = line.split(/\s*[,،]\s*/).map((c) => c.trim());
        if (parts.length > 1 && parts.slice(1).every((c) => !c || NUM_TOKEN.test(c.replace(/\s+/g, '')))) cells = parts.map((c, i) => (i ? c.replace(/\s+/g, '') : c));
      }
      if (cells.length <= 1) cells = splitTrailingNumbers(stripNumbering(line.trim()));
      return cells;
    });
  // Single-column paste: every line is a name.
  if (rows.every((r) => r.length <= 1)) {
    return rows
      .map((r) => stripNumbering(r[0] || ''))
      .filter(looksLikeName)
      .map((name) => ({ name, studentNo: '', phone: '' }));
  }
  return rowsToStudents(rows);
}

/** "صباحي - أ", "شعبة ب مسائي": the shift and section a worksheet is named after. */
function sectionOfSheet(title) {
  const shift = shiftOf(title);
  const rest = cleanText(title, 60).replace(/(صباحي|الصباحي|صباحية|مسائي|المسائي|مسائية|morning|evening)/gi, ' ');
  const m = rest.match(/(?:شعبة|شعبه|كروب|section|group)\s*[-:_]?\s*([^\s\-_:()]+)/i) || rest.match(/^\s*[-:_]?\s*([^\s\-_:()]{1,3})\s*[-:_]?\s*$/);
  return { ...(m && !/^(ورقة|sheet)/i.test(m[1]) ? { section: m[1] } : {}), ...(shift ? { shift } : {}) };
}

/** The students of a file. everySheet: of all worksheets, each with the section its worksheet is named after. */
async function importStudentsFile(file, { everySheet = false } = {}) {
  const ext = (String(file.name || '').toLowerCase().match(/\.[a-z0-9]+$/) || [''])[0];
  if (ext === '.xlsx' || ext === '.xlsm') {
    const ExcelJS = await loadExcel();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.arrayBuffer());
    let best = [];
    for (const ws of wb.worksheets) {
      const rows = [];
      ws.eachRow({ includeEmpty: false }, (row) => {
        const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
        rows.push(vals.map(cellText));
      });
      const list = rowsToStudents(rows);
      if (everySheet) best.push(...list.map((s) => ({ ...(wb.worksheets.length > 1 ? sectionOfSheet(ws.name) : {}), ...s })));
      else if (list.length > best.length) best = list;
    }
    return best;
  }
  if (ext === '.xls') {
    throw new Error('صيغة xls القديمة غير مدعومة. افتح الملف في Excel واحفظه بصيغة xlsx ثم أعد المحاولة');
  }
  const buf = new Uint8Array(await file.arrayBuffer());
  // UTF-16 LE BOM (Excel "Unicode text") or UTF-8
  const text = new TextDecoder(buf[0] === 0xff && buf[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(buf);
  return parseText(text.replace(/^\uFEFF/, ''));
}

// ------------------------------------------------------------------ export

function safeSheetName(name, used) {
  let base = String(name).replace(/[\\/?*[\]:]/g, ' ').slice(0, 28).trim() || 'ورقة';
  let n = base;
  let i = 2;
  while (used.has(n)) n = `${base.slice(0, 25)} (${i++})`;
  used.add(n);
  return n;
}

function fmtDate(t, opts) {
  return new Date(t).toLocaleDateString('ar-IQ-u-nu-latn', opts || { year: 'numeric', month: '2-digit', day: '2-digit' });
}
function fmtTime(t) {
  return new Date(t).toLocaleTimeString('ar-IQ-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
}

const thin = { style: 'thin', color: { argb: 'FFCBD5E1' } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };

function styleHeader(row, fill = 'FF0F766E') {
  row.eachCell((c) => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' }, name: 'Arial', size: 11 };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    c.border = BORDER;
  });
  row.height = 34;
}

/** The names of the university, college and department in one line. */
const instLine = (inst) => [inst?.university, inst?.college, inst?.department].filter(Boolean).join(' - ');

/** The lines above a table; returns how many rows they take with the heading of the table. */
function titleRows(ws, title, subtitle, span, inst) {
  const line = (text, font, height) => {
    const row = ws.addRow([text]);
    ws.mergeCells(row.number, 1, row.number, Math.max(span, 3));
    row.getCell(1).font = { name: 'Arial', ...font };
    row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    if (height) row.height = height;
  };
  if (instLine(inst)) line(instLine(inst), { bold: true, size: 12, color: { argb: 'FF334155' } }, 20);
  line(title, { bold: true, size: 15, color: { argb: 'FF0F766E' } }, 26);
  line(subtitle, { size: 11, color: { argb: 'FF475569' } });
  ws.addRow([]);
  return ws.rowCount + 1;
}

function levelCell(cell, level) {
  const sty = LEVEL_CELL[level];
  if (!sty) return;
  cell.font = { name: 'Arial', bold: true, color: { argb: sty.font } };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: sty.fill } };
}

/** One worksheet: students x lectures, with totals and absence status. */
function addSectionSheet(wb, used, { td, account, section, identity }) {
  const students = td.studentsOf(section.id);
  const sessions = td.sessionsOf(section.id).filter((s) => s.status === 'closed').sort((a, b) => a.startedAt - b.startedAt);
  const stats = td.studentStats(section.id);
  const rules = td.rulesOf(section);
  const ws = wb.addWorksheet(safeSheetName(`${section.shift === 'morning' ? 'صباحي' : 'مسائي'} - ${section.name}`, used), {
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
  });
  const head = ['ت', 'اسم الطالب', 'الرقم الامتحاني', ...sessions.map((s) => `${fmtDate(s.startedAt, { month: '2-digit', day: '2-digit' })}\n${fmtTime(s.startedAt)}`), 'حضور', 'تأخير', 'مجاز', 'غياب', 'نسبة الحضور', 'نسبة الغياب', 'مع المجاز', 'الحالة'];
  const top = titleRows(
    ws,
    `سجل حضور مادة ${account.subject} - ${sectionLabel(section)}`,
    [section.stage || identity?.stage, `الأستاذ: ${account.displayName}`, `المحاضرات: ${sessions.length}${rules.planned ? ` من ${Math.max(rules.planned, sessions.length)}` : ''}`, `الطلاب: ${students.length}`, `تاريخ التصدير: ${fmtDate(Date.now())}`].filter(Boolean).join('   |   '),
    head.length,
    identity,
  );
  ws.views = [{ rightToLeft: true, state: 'frozen', xSplit: 3, ySplit: top }];
  styleHeader(ws.addRow(head));
  students.forEach((st, i) => {
    const c = stats[st.id];
    const marks = sessions.map((ses) => {
      if (st.createdAt > (ses.endedAt || ses.startedAt)) return '';
      const r = td.getRecord(ses.id, st.id);
      return STATUS_CELL[r?.status || 'absent'].text;
    });
    const row = ws.addRow([
      i + 1, st.name, st.studentNo || '', ...marks,
      c.present, c.late, c.excused, c.absent + c.pending,
      c.attendancePct == null ? '' : c.attendancePct / 100,
      c.total ? c.absencePct / 100 : '',
      c.total ? c.allAbsencePct / 100 : '',
      LEVELS[c.level].label,
    ]);
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      cell.border = BORDER;
      cell.font = { name: 'Arial', size: 11 };
      cell.alignment = { horizontal: col === 2 ? 'right' : 'center', vertical: 'middle' };
    });
    sessions.forEach((ses, k) => {
      const cell = row.getCell(4 + k);
      const r = td.getRecord(ses.id, st.id);
      if (cell.value === '') return;
      const sty = STATUS_CELL[r?.status || 'absent'];
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: sty.fill } };
      cell.font = { name: 'Arial', bold: true, color: { argb: sty.font } };
    });
    const base = 4 + sessions.length;
    row.getCell(base + 4).numFmt = '0%';
    row.getCell(base + 5).numFmt = '0.0%';
    row.getCell(base + 6).numFmt = '0.0%';
    levelCell(row.getCell(base + 7), c.level);
  });
  ws.getColumn(1).width = 5;
  ws.getColumn(2).width = 34;
  ws.getColumn(3).width = 16;
  for (let k = 0; k < sessions.length; k++) ws.getColumn(4 + k).width = 9;
  const base = 4 + sessions.length;
  for (let k = 0; k < 7; k++) ws.getColumn(base + k).width = 11;
  ws.getColumn(base + 7).width = 18;
  ws.addRow([]);
  for (const text of [
    '✓ حاضر    ت متأخر    م مجاز    ✗ غائب    ؟ بانتظار موافقة الأستاذ',
    `نسبة الغياب من ${rules.planned ? `${rules.planned} محاضرة مقررة للفصل (أو من المقامة إذا زادت عليها)` : 'المحاضرات المقامة'}. ${rulesText(rules)}`,
  ]) ws.addRow(['', text]).getCell(2).font = { name: 'Arial', color: { argb: 'FF64748B' } };
  return ws;
}

/** The absence rules in one sentence. */
function rulesText(r) {
  return [r.notice && `تنبيه عند ${r.notice}%`, r.first && `إنذار أولي عند ${r.first}%`, `إنذار نهائي عند ${r.final}%`, `رسوب بالغياب فوق ${r.fail}% بلا عذر أو ${r.excused}% مع العذر`].filter(Boolean).join('، ');
}

async function exportSections({ td, account, sections, identity }) {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Hadir';
  wb.created = new Date();
  const used = new Set();
  for (const section of sections) addSectionSheet(wb, used, { td, account, section, identity });
  return toBlob(wb);
}

async function exportSession({ td, account, session, identity }) {
  const section = td.getSection(session.sectionId);
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('الحضور');
  const head = ['ت', 'اسم الطالب', 'الرقم الامتحاني', 'الحالة', 'وقت التسجيل', 'طريقة التسجيل'];
  const c = td.sessionCounts(session);
  const top = titleRows(
    ws,
    `حضور مادة ${account.subject} - ${sectionLabel(section)}`,
    `${fmtDate(session.startedAt, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })} - ${fmtTime(session.startedAt)}   |   الحاضرون: ${c.present + c.late} من ${c.total}`,
    head.length,
    identity,
  );
  ws.views = [{ rightToLeft: true, state: 'frozen', ySplit: top }];
  styleHeader(ws.addRow(head));
  td.studentsOf(session.sectionId).forEach((st, i) => {
    const r = td.getRecord(session.id, st.id);
    const status = r?.status || 'absent';
    const row = ws.addRow([i + 1, st.name, st.studentNo || '', STATUS_TEXT[status], r?.at ? fmtTime(r.at) : '', r ? METHOD_TEXT[r.method] || '' : '']);
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      cell.border = BORDER;
      cell.font = { name: 'Arial', size: 11 };
      cell.alignment = { horizontal: col === 2 ? 'right' : 'center' };
    });
    const sty = STATUS_CELL[status];
    row.getCell(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: sty.fill } };
    row.getCell(4).font = { name: 'Arial', bold: true, color: { argb: sty.font } };
  });
  [5, 34, 16, 16, 14, 24].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  return toBlob(wb);
}

/** The personal codes to hand out: one worksheet per section. */
async function exportCodes({ td, account, sections, groups, url }) {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  const used = new Set();
  for (const section of groups || sections) {
    const students = groups ? section.students : td.studentsOf(section.id);
    const ws = wb.addWorksheet(safeSheetName(`${section.shift === 'morning' ? 'صباحي' : 'مسائي'} - ${section.name}`, used), {
      views: [{ rightToLeft: true, state: 'frozen', ySplit: 4 }],
      pageSetup: { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
    });
    // numbers and codes as text, so that Excel shows them as they are
    ws.getColumn(3).numFmt = '@';
    ws.getColumn(4).numFmt = '@';
    titleRows(ws, `الرموز الشخصية - ${groups ? section.stage : `مادة ${account.subject}`} - ${sectionLabel(section)}`, [url && `صفحة الطالب: ${url}`, 'سلّم كل طالب رمزه وحده'].filter(Boolean).join('   |   '), 4);
    styleHeader(ws.addRow(['ت', 'الاسم', 'الرقم الامتحاني', 'الرمز الشخصي']));
    students.forEach((st, i) => {
      const row = ws.addRow([i + 1, st.name, st.studentNo || '', st.code || '']);
      row.height = 22;
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        cell.border = BORDER;
        cell.font = { name: 'Arial', size: col === 4 ? 13 : 11, bold: col === 4 };
        cell.alignment = { horizontal: col === 2 ? 'right' : 'center', vertical: 'middle' };
      });
    });
    [6, 38, 20, 20].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  }
  return toBlob(wb);
}

/** A plain table on its own worksheet: head is [title, width, number format]. */
function tableSheet(wb, used, { name, title, subtitle, identity, head, rows, landscape = true, level }) {
  const ws = wb.addWorksheet(safeSheetName(name, used), { pageSetup: { orientation: landscape ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } });
  const top = titleRows(ws, title, subtitle, head.length + 1, identity);
  ws.views = [{ rightToLeft: true, state: 'frozen', ySplit: top }];
  styleHeader(ws.addRow(['ت', ...head.map((h) => h[0])]));
  rows.forEach((r, i) => {
    const row = ws.addRow([i + 1, ...r]);
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      cell.border = BORDER;
      cell.font = { name: 'Arial', size: 11 };
      cell.alignment = { horizontal: col > 1 && head[col - 2][1] > 20 ? 'right' : 'center', vertical: 'middle' };
      if (col > 1 && head[col - 2][2]) cell.numFmt = head[col - 2][2];
    });
    if (level) levelCell(row.getCell(level.col), level.of[i]);
  });
  ws.getColumn(1).width = 5;
  head.forEach((h, i) => { ws.getColumn(i + 2).width = h[1]; });
  if (rows.length) ws.autoFilter = { from: { row: top, column: 1 }, to: { row: top + rows.length, column: head.length + 1 } };
}

/** The follow-up of a department: absences and warnings, teachers, sections, and students across their subjects. */
async function exportDept({ view, identity }) {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Hadir';
  const used = new Set();
  const subtitle = `حتى ${fmtDate(Date.now(), { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}`;
  const share = (v) => (v == null ? '' : v / 100);
  const due = view.students.flatMap((s) => s.items.filter((i) => LEVELS[i.stats.level].rank >= LEVELS.notice.rank).map((i) => ({ s, i })))
    .sort((a, b) => LEVELS[b.i.stats.level].rank - LEVELS[a.i.stats.level].rank || b.i.stats.absencePct - a.i.stats.absencePct);
  tableSheet(wb, used, {
    name: 'الغياب والإنذارات', title: 'الطلبة الذين بلغوا نسب التنبيه والإنذار', subtitle, identity,
    head: [['اسم الطالب', 32], ['الرقم الامتحاني', 16], ['المرحلة', 14], ['المادة', 22], ['الأستاذ', 24], ['الشعبة', 18], ['المقامة', 9], ['المقررة', 9], ['غياب', 8], ['مجاز', 8], ['نسبة الغياب', 11, '0.0%'], ['مع المجاز', 11, '0.0%'], ['الحالة', 16]],
    rows: due.map(({ s, i }) => [s.name, s.studentNo, i.stage || '', i.subject, i.teacher, i.section, i.stats.total, i.stats.base, i.stats.missed, i.stats.excused, share(i.stats.absencePct), share(i.stats.allAbsencePct), LEVELS[i.stats.level].label]),
    level: { col: 14, of: due.map(({ i }) => i.stats.level) },
  });
  tableSheet(wb, used, {
    name: 'الأساتذة', title: 'متابعة أخذ الحضور حسب الأستاذ', subtitle, identity,
    head: [['الأستاذ', 28], ['المادة', 24], ['الشعب', 9], ['الطلبة', 9], ['المحاضرات', 11], ['نسبة الحضور', 12, '0.0%'], ['آخر محاضرة', 16], ['تنبيه', 9], ['إنذار', 9], ['راسب بالغياب', 13]],
    rows: view.teachers.map((t) => [t.teacher, t.subject, t.sections, t.students, t.sessions, share(t.pct), t.lastAt ? fmtDate(t.lastAt) : 'لم يبدأ', t.levels.notice, t.levels.first + t.levels.final, t.levels.fail]),
  });
  tableSheet(wb, used, {
    name: 'الشعب', title: 'الحضور حسب الشعبة والمادة', subtitle, identity,
    head: [['المرحلة', 14], ['الشعبة', 20], ['المادة', 24], ['الأستاذ', 28], ['الطلبة', 9], ['المقامة', 10], ['المقررة', 10], ['نسبة الحضور', 12, '0.0%'], ['آخر محاضرة', 16]],
    rows: view.sections.map((s) => [s.stage, s.label, s.subject, s.teacher, s.count, s.sessions, s.planned || '', share(s.pct), s.lastAt ? fmtDate(s.lastAt) : '']),
  });
  tableSheet(wb, used, {
    name: 'الطلبة', title: 'حضور الطلبة في كل المواد', subtitle, identity,
    head: [['اسم الطالب', 32], ['الرقم الامتحاني', 16], ['المرحلة', 14], ['المواد', 9], ['المحاضرات', 11], ['غياب بلا عذر', 12], ['نسبة الحضور', 12, '0.0%'], ['أعلى حالة', 16]],
    rows: view.students.map((s) => [s.name, s.studentNo, s.stage, s.items.length, s.held, s.missed, share(s.pct), LEVELS[s.level].label]),
    level: { col: 9, of: view.students.map((s) => s.level) },
  });
  return toBlob(wb);
}

async function writeTemplate() {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('الطلاب', { views: [{ rightToLeft: true }] });
  // exam numbers and phones as text, so that Excel keeps the leading zero
  ws.getColumn(3).numFmt = '@';
  ws.getColumn(4).numFmt = '@';
  styleHeader(ws.addRow(['ت', 'الاسم', 'الرقم الامتحاني', 'رقم الهاتف']));
  ws.addRow([1, 'أحمد علي حسين محمد', '2025001', '07701234567']);
  ws.addRow([2, 'زينب كريم عبد الله جاسم', '2025002', '07801234567']);
  ws.getColumn(1).width = 6;
  ws.getColumn(2).width = 38;
  ws.getColumn(3).width = 20;
  ws.getColumn(4).width = 20;
  return toBlob(wb);
}

export { importStudentsFile, parseText, rowsToStudents, looksLikePhone, exportSections, exportSession, exportCodes, exportDept, writeTemplate, rulesText, STATUS_TEXT, METHOD_TEXT };
