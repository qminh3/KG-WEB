import { WorkType } from '../types';

export interface ParsedExpenseResult {
  amount: number;
  note: string;
}

export interface ParsedTimesheetRow {
  lineNumber: number;
  rawLine: string;
  placeLabel: string;
  workType: WorkType;
  checkIn: string;
  checkOut: string;
  expenseAmount: number;
  expenseNote: string;
  valid: boolean;
  error?: string;
}

/**
 * Tự động đọc số tiền chi hộ / tiền cơm viết tự nhiên tiếng Việt.
 * Ví dụ:
 * - "bịch rác 200k + tiền cơm 285k" -> { amount: 485000, note: "bịch rác 200k + tiền cơm 285k" }
 * - "gửi xe 30k, băng keo 45.000" -> { amount: 75000, ... }
 * - "150000" -> { amount: 150000, note: "" }
 */
export function parseExpenseText(raw: string): ParsedExpenseResult {
  const clean = String(raw || '').trim();
  if (!clean) return { amount: 0, note: '' };

  if (/^\d+$/.test(clean)) {
    const num = Number(clean);
    return { amount: num < 1000 ? num * 1000 : num, note: '' };
  }

  let total = 0;
  // Match tokens with unit suffixes (200k, 1.5tr, 285 nghìn, 50.000đ) or standalone >= 1000
  const regex =
    /(\d+(?:[.,]\d+)?)\s*(k|ngàn|ngan|nghìn|nghin|tr|triệu|trieu|đ|d\b)|(\d{1,3}(?:[.,]\d{3})+|\d{4,})/gi;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(clean)) !== null) {
    if (match[1] !== undefined) {
      const unit = (match[2] || '').toLowerCase();
      if (unit === 'đ' || unit === 'd') {
        const plain = Number(match[1].replace(/[.,]/g, ''));
        if (!isNaN(plain)) total += plain;
      } else if (unit.startsWith('tr')) {
        const val = Number(match[1].replace(',', '.'));
        if (!isNaN(val)) total += Math.round(val * 1_000_000);
      } else {
        // k / ngàn / nghìn
        const val = Number(match[1].replace(',', '.'));
        if (!isNaN(val)) total += Math.round(val * 1_000);
      }
    } else if (match[3] !== undefined) {
      const plain = Number(match[3].replace(/[.,]/g, ''));
      if (!isNaN(plain)) total += plain;
    }
  }

  return { amount: total, note: clean };
}

/**
 * Chuyển đổi giờ viết tắt ("10", "9:30", "15h30", "09:30:00", "8:30 tối 28", "14:30 ngày 29")
 * thành { hour, minute, dayHint }
 */
export function parseFlexibleTimeToken(raw: string): {
  hour: number;
  minute: number;
  dayHint: number | null;
} | null {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;

  // Check optional explicit day hint like "ngày 29" or trailing "tối 28"
  let dayHint: number | null = null;
  const explicitDay = s.match(/(?:ngày|ngay|đêm|dem|tối|toi|sáng|sang|chiều|chieu|trưa|trua)\s*(\d{1,2})\b/);
  if (explicitDay) {
    dayHint = Number(explicitDay[1]);
  }

  // Remove explicit day phrase before matching HH:MM so "ngày 29 14:30" or "tối 8:30" also works
  const cleanedForTime = s
    .replace(/(?:ngày|ngay)\s*\d{1,2}\b/g, ' ')
    .replace(/\b(?:tối|toi|đêm|dem|sáng|sang|chiều|chieu|trưa|trua)\s+\d{1,2}\b$/g, (m) =>
      // If string already starts with digits like "8:30 tối 28", strip trailing day "28"
      /^\d/.test(s) ? m.replace(/\d{1,2}\b$/, '') : m
    )
    .trim();

  const timeMatch = cleanedForTime.match(/(\d{1,2})(?:[:hg](\d{1,2}))?(?::\d{1,2})?/i);
  if (!timeMatch) return null;

  let hour = Number(timeMatch[1]);
  const minute = timeMatch[2] !== undefined ? Number(timeMatch[2]) : 0;

  const isPM = /(tối|toi|chiều|chieu|đêm|dem|pm)/.test(s);
  const isMidnight = /(khuya|rạng sáng|rang sang|am)/.test(s);

  if (isPM && hour < 12) {
    hour += 12;
  } else if (isMidnight && hour === 12) {
    hour = 0;
  }

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute, dayHint };
}

export function mapPlaceToWorkType(placeRaw: string): WorkType {
  const p = String(placeRaw || '').trim().toLowerCase();
  if (/(dọn|don|tháo|thao|thu hồi|thu hoi)/.test(p)) return 'teardown';
  if (/(trực|truc|standby)/.test(p)) return 'standby';
  if (/(tiệc|tiec|show|setup|lắp|lap|sảnh|sanh|cưới|cuoi|gia tiên|gia tien)/.test(p)) {
    return 'setup';
  }
  if (/(kho|xưởng|xuong|pick)/.test(p)) return 'workshop';
  return 'other';
}

function splitCsvLine(line: string): string[] {
  const sep = line.includes('\t') ? '\t' : ',';
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === sep && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Đọc toàn bộ nội dung CSV / Bảng công viết tay (như file Note thực tế của Kiến Gỗ)
 */
export function parseManualTimesheetText(
  text: string,
  fallbackYear = new Date().getFullYear()
): ParsedTimesheetRow[] {
  const rawLines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Detect dominant year from ISO dates like 2026-11-03 in the sheet
  let inferredYear = fallbackYear;
  for (const line of rawLines) {
    const ym = line.match(/\b(20\d{2})[-/]\d{1,2}[-/]\d{1,2}\b/);
    if (ym) {
      inferredYear = Number(ym[1]);
      break;
    }
  }

  const output: ParsedTimesheetRow[] = [];

  rawLines.forEach((line, idx) => {
    const cols = splitCsvLine(line);
    const firstLower = (cols[0] || '').toLowerCase();
    // Skip header row ("Ngày,Nơi,Bắt đầu,Kết Thúc,...")
    if (
      idx === 0 &&
      (firstLower.includes('ngày') ||
        firstLower.includes('ngay') ||
        firstLower === 'date' ||
        firstLower === 'stt')
    ) {
      return;
    }

    const dateCol = cols[0] || '';
    const placeCol = cols[1] || 'Lên kho';
    const startCol = cols[2] || '';
    const endCol = cols[3] || '';
    const noteCol = cols.slice(4).filter(Boolean).join(', ');

    // Parse dateCol:
    // Format 1: YYYY-MM-DD or YYYY/MM/DD
    // Format 2: DD/MM/YYYY or DD-MM-YYYY or DD/MM
    // Format 3: Multi-day "28+29/11" or "28-29/11/2026"
    let year = inferredYear;
    let month = 0;
    let startDay = 0;
    let endDay = 0;

    const isoMatch = dateCol.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    const multiDayMatch = dateCol.match(
      /^(\d{1,2})\s*[+&~-]\s*(\d{1,2})\s*[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/
    );
    const vnDateMatch = dateCol.match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?$/);

    if (isoMatch) {
      year = Number(isoMatch[1]);
      month = Number(isoMatch[2]);
      startDay = Number(isoMatch[3]);
      endDay = startDay;
      inferredYear = year;
    } else if (multiDayMatch) {
      startDay = Number(multiDayMatch[1]);
      endDay = Number(multiDayMatch[2]);
      month = Number(multiDayMatch[3]);
      if (multiDayMatch[4]) {
        const y = Number(multiDayMatch[4]);
        year = y < 100 ? 2000 + y : y;
      }
    } else if (vnDateMatch) {
      startDay = Number(vnDateMatch[1]);
      endDay = startDay;
      month = Number(vnDateMatch[2]);
      if (vnDateMatch[3]) {
        const y = Number(vnDateMatch[3]);
        year = y < 100 ? 2000 + y : y;
      }
    } else {
      output.push({
        lineNumber: idx + 1,
        rawLine: line,
        placeLabel: placeCol,
        workType: mapPlaceToWorkType(placeCol),
        checkIn: '',
        checkOut: '',
        expenseAmount: 0,
        expenseNote: noteCol,
        valid: false,
        error: `Không đọc được cột Ngày "${dateCol}"`,
      });
      return;
    }

    const tStart = parseFlexibleTimeToken(startCol);
    const tEnd = parseFlexibleTimeToken(endCol);

    if (!tStart || !tEnd) {
      output.push({
        lineNumber: idx + 1,
        rawLine: line,
        placeLabel: placeCol,
        workType: mapPlaceToWorkType(placeCol),
        checkIn: '',
        checkOut: '',
        expenseAmount: 0,
        expenseNote: noteCol,
        valid: false,
        error: `Không đọc được giờ Bắt đầu ("${startCol}") hoặc Kết thúc ("${endCol}")`,
      });
      return;
    }

    const finalStartDay = tStart.dayHint || startDay;
    let finalEndDay = tEnd.dayHint || endDay;

    const startDateObj = new Date(year, month - 1, finalStartDay, tStart.hour, tStart.minute, 0);
    let endDateObj = new Date(year, month - 1, finalEndDay, tEnd.hour, tEnd.minute, 0);

    // If end time <= start time (e.g. 20:30 -> 02:30 without explicit next day), roll forward +1 day
    if (endDateObj.getTime() <= startDateObj.getTime()) {
      endDateObj = new Date(endDateObj.getTime() + 24 * 3600 * 1000);
    }

    const toLocalIso = (d: Date) =>
      `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

    const exp = parseExpenseText(noteCol);

    output.push({
      lineNumber: idx + 1,
      rawLine: line,
      placeLabel: placeCol || 'Lên kho',
      workType: mapPlaceToWorkType(placeCol),
      checkIn: toLocalIso(startDateObj),
      checkOut: toLocalIso(endDateObj),
      expenseAmount: exp.amount,
      expenseNote: exp.note,
      valid: true,
    });
  });

  return output;
}

export const SAMPLE_MANUAL_NOTE_CSV = `Ngày,Nơi,Bắt đầu,Kết Thúc,Cột 1
2026-11-03,Lên kho,09:30:00,16:00:00,
2026-11-04,Lên kho,08:30:00,17:00:00,
2026-11-05,Lên kho,08:30:00,12:00:00,
2026-11-09,Lên kho,09:00:00,17:00:00,
2026-11-11,Lên kho,13:00:00,18:30:00,
2026-11-12,Lên kho,09:00:00,12:30:00,
2026-11-13,Lên kho,09:00:00,18:00:00,
2026-11-15,Lên kho,09:00:00,15h30,
2026-11-18,Lên kho,10,17:30:00,
2026-11-19,Lên kho,10,17:30:00,
2026-11-20,Lên kho,10:30:00,17:30:00,
2026-11-23,Lên kho,09:30:00,15:30:00,
2026-11-26,Lên kho,10:30:00,17:00:00,
28+29/11,Đi tiệc,8:30 tối 28,14:30 ngày 29,
2026-11-29,Dọn tiệc,21:30:00,23:30:00,
2026-12-02,Lên kho,10:00:00,16:30:00,bịch rác 200k + tiền cơm 285k`;
