/* تصدير سجلات الحضور إلى Excel واستيراد أسماء الطلاب (مكتبة ExcelJS تُحمَّل عند الحاجة فقط). */
import { cleanText, sectionLabel } from './core/util.js';
import { toLatinDigits } from './core/arabic.js';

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
const LEVEL_TEXT = { ok: 'منتظم', warn: 'إنذار', fail: 'تجاوز نسبة الغياب', none: '—' };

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

const NUMERIC = /^[\d\s.\-/()]+$/;

/** Strip "1-", "١)", "3." numbering in front of a pasted name. */
function stripNumbering(s) {
  return toLatinDigits(s).replace(/^\s*\d{1,4}\s*[-.)\]:،,]\s*/, '').trim();
}

function looksLikeName(s) {
  const t = cleanText(s, 200);
  return t.length >= 3 && !NUMERIC.test(toLatinDigits(t)) && /\p{L}/u.test(t);
}

/** Pick name / number columns from a grid of rows (array of arrays of strings). */
function rowsToStudents(rows) {
  rows = rows.map((r) => r.map((c) => cleanText(c, 200))).filter((r) => r.some((c) => c));
  if (!rows.length) return [];
  const width = Math.max(...rows.map((r) => r.length));
  let header = null;
  const headIdx = rows.findIndex((r, i) => i < 5 && r.some((c) => /(اسم|الاسم|name)/i.test(c)));
  if (headIdx >= 0) header = rows[headIdx];
  const body = headIdx >= 0 ? rows.slice(headIdx + 1) : rows;

  let nameCol = -1;
  let noCol = -1;
  if (header) {
    nameCol = header.findIndex((c) => /(اسم|الاسم|name)/i.test(c));
    noCol = header.findIndex((c, i) => i !== nameCol && /(رقم|الرقم|id|no\b|number|كود)/i.test(c) && !/^ت$|تسلسل/.test(c));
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
  if (noCol < 0) {
    // An ID-looking column (not a 1,2,3 sequence).
    for (let c = 0; c < width; c++) {
      if (c === nameCol) continue;
      const vals = body.map((r) => toLatinDigits(r[c] || '')).filter(Boolean);
      if (vals.length < Math.max(1, body.length * 0.5)) continue;
      const idLike = vals.filter((v) => /^[A-Za-z0-9\-/]{3,}$/.test(v));
      const isSeq = vals.every((v, i) => Number(v) === i + 1 || Number(v) === Number(vals[0]) + i);
      if (idLike.length >= vals.length * 0.8 && !isSeq) { noCol = c; break; }
    }
  }
  const out = [];
  for (const r of body) {
    const name = stripNumbering(r[nameCol] || '');
    if (!looksLikeName(name)) continue;
    out.push({ name, studentNo: noCol >= 0 ? toLatinDigits(r[noCol] || '') : '' });
  }
  return out;
}

/** Parse pasted text: one student per line, optional number separated by tab/comma. */
function parseText(text) {
  const rows = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.split(/\t|;|,(?=\s*[\dA-Za-z٠-٩]+\s*$)/).map((c) => c.trim()));
  // Single-column paste: every line is a name.
  if (rows.every((r) => r.length <= 1)) {
    return rows
      .map((r) => stripNumbering(r[0] || ''))
      .filter(looksLikeName)
      .map((name) => ({ name, studentNo: '' }));
  }
  return rowsToStudents(rows);
}

async function importStudentsFile(file) {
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
      if (list.length > best.length) best = list;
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

function titleRows(ws, title, subtitle, span) {
  ws.addRow([title]);
  ws.mergeCells(1, 1, 1, Math.max(span, 3));
  const t = ws.getCell(1, 1);
  t.font = { bold: true, size: 15, color: { argb: 'FF0F766E' }, name: 'Arial' };
  t.alignment = { horizontal: 'center' };
  ws.getRow(1).height = 26;
  ws.addRow([subtitle]);
  ws.mergeCells(2, 1, 2, Math.max(span, 3));
  const s = ws.getCell(2, 1);
  s.font = { size: 11, color: { argb: 'FF475569' }, name: 'Arial' };
  s.alignment = { horizontal: 'center' };
  ws.addRow([]);
}

/** One worksheet: students x lectures, with totals and absence status. */
function addSectionSheet(wb, used, { td, account, section }) {
  const students = td.studentsOf(section.id);
  const sessions = td.sessionsOf(section.id).filter((s) => s.status === 'closed').sort((a, b) => a.startedAt - b.startedAt);
  const stats = td.studentStats(section.id);
  const ws = wb.addWorksheet(safeSheetName(`${section.shift === 'morning' ? 'صباحي' : 'مسائي'} - ${section.name}`, used), {
    views: [{ rightToLeft: true, state: 'frozen', xSplit: 3, ySplit: 4 }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
  });
  const head = ['ت', 'اسم الطالب', 'الرقم', ...sessions.map((s) => `${fmtDate(s.startedAt, { month: '2-digit', day: '2-digit' })}\n${fmtTime(s.startedAt)}`), 'حضور', 'تأخير', 'مجاز', 'غياب', 'نسبة الحضور', 'نسبة الغياب', 'الحالة'];
  titleRows(
    ws,
    `سجل حضور مادة ${account.subject} - ${sectionLabel(section)}`,
    `الأستاذ: ${account.displayName}   |   عدد المحاضرات: ${sessions.length}   |   عدد الطلاب: ${students.length}   |   تاريخ التصدير: ${fmtDate(Date.now())}`,
    head.length,
  );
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
      LEVEL_TEXT[c.level],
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
    const lvl = row.getCell(base + 6);
    if (c.level === 'fail') { lvl.font = { name: 'Arial', bold: true, color: { argb: 'FFB91C1C' } }; lvl.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } }; }
    if (c.level === 'warn') { lvl.font = { name: 'Arial', bold: true, color: { argb: 'FFC2410C' } }; lvl.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFEDD5' } }; }
  });
  ws.getColumn(1).width = 5;
  ws.getColumn(2).width = 34;
  ws.getColumn(3).width = 13;
  for (let k = 0; k < sessions.length; k++) ws.getColumn(4 + k).width = 9;
  const base = 4 + sessions.length;
  for (let k = 0; k < 6; k++) ws.getColumn(base + k).width = 11;
  ws.getColumn(base + 6).width = 18;
  ws.addRow([]);
  const legend = ws.addRow(['', '✓ حاضر    ت متأخر    م مجاز    ✗ غائب    ؟ بانتظار موافقة الأستاذ']);
  legend.getCell(2).font = { name: 'Arial', color: { argb: 'FF64748B' } };
  return ws;
}

async function exportSections({ td, account, sections }) {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Hadir';
  wb.created = new Date();
  const used = new Set();
  for (const section of sections) addSectionSheet(wb, used, { td, account, section });
  return toBlob(wb);
}

async function exportSession({ td, account, session }) {
  const section = td.getSection(session.sectionId);
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('الحضور', { views: [{ rightToLeft: true, state: 'frozen', ySplit: 4 }] });
  const head = ['ت', 'اسم الطالب', 'الرقم', 'الحالة', 'وقت التسجيل', 'طريقة التسجيل'];
  const c = td.sessionCounts(session);
  titleRows(
    ws,
    `حضور مادة ${account.subject} - ${sectionLabel(section)}`,
    `${fmtDate(session.startedAt, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })} - ${fmtTime(session.startedAt)}   |   الحاضرون: ${c.present + c.late} من ${c.total}`,
    head.length,
  );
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
  [5, 34, 13, 16, 14, 24].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  return toBlob(wb);
}

async function writeTemplate() {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('الطلاب', { views: [{ rightToLeft: true }] });
  styleHeader(ws.addRow(['ت', 'الاسم', 'الرقم الجامعي (اختياري)']));
  ws.addRow([1, 'أحمد علي حسين محمد', '']);
  ws.addRow([2, 'زينب كريم عبد الله جاسم', '']);
  ws.getColumn(1).width = 6;
  ws.getColumn(2).width = 38;
  ws.getColumn(3).width = 24;
  return toBlob(wb);
}

export { importStudentsFile, parseText, rowsToStudents, exportSections, exportSession, writeTemplate, STATUS_TEXT, METHOD_TEXT };
