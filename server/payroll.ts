export interface SplitHoursResult {
  dayHours: number;
  nightHours: number;
  totalHours: number;
}

function parseTimeMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((n) => parseInt(n, 10) || 0);
  return h * 60 + m;
}

/**
 * Tách chính xác số giờ Ban Ngày và Ban Đêm dựa trên mốc cài đặt (VD: Ngày 06:00 -> 22:00, Đêm 22:00 -> 06:00).
 * Hỗ trợ ca vắt qua nửa đêm hoặc kéo dài nhiều ngày (VD: 20:30 tối 28 -> 14:30 chiều 29), và trừ phút nghỉ giữa ca theo tỷ lệ.
 */
export function calculateSplitHours(
  checkInIso: string,
  checkOutIso: string,
  dayStartStr = '06:00',
  nightStartStr = '22:00',
  breakMinutes = 0
): SplitHoursResult {
  const start = new Date(checkInIso);
  const end = new Date(checkOutIso);

  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
    return { dayHours: 0, nightHours: 0, totalHours: 0 };
  }

  const dayStartMin = parseTimeMinutes(dayStartStr);
  const nightStartMin = parseTimeMinutes(nightStartStr);

  const totalRawMinutes = (end.getTime() - start.getTime()) / 60000;
  let rawDayMinutes = 0;

  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate() - 1, 0, 0, 0, 0);
  const endDayLimit = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1, 23, 59, 59, 999);

  while (cursor <= endDayLimit) {
    const baseMs = cursor.getTime();
    if (dayStartMin < nightStartMin) {
      const winStart = baseMs + dayStartMin * 60000;
      const winEnd = baseMs + nightStartMin * 60000;
      const overlapStart = Math.max(start.getTime(), winStart);
      const overlapEnd = Math.min(end.getTime(), winEnd);
      if (overlapEnd > overlapStart) {
        rawDayMinutes += (overlapEnd - overlapStart) / 60000;
      }
    } else {
      const win1Start = baseMs;
      const win1End = baseMs + nightStartMin * 60000;
      const ov1 = Math.min(end.getTime(), win1End) - Math.max(start.getTime(), win1Start);
      if (ov1 > 0) rawDayMinutes += ov1 / 60000;

      const win2Start = baseMs + dayStartMin * 60000;
      const win2End = baseMs + 24 * 60 * 60000;
      const ov2 = Math.min(end.getTime(), win2End) - Math.max(start.getTime(), win2Start);
      if (ov2 > 0) rawDayMinutes += ov2 / 60000;
    }

    cursor.setDate(cursor.getDate() + 1);
  }

  const validBreak = Math.min(Math.max(0, breakMinutes || 0), totalRawMinutes);
  const netMinutes = Math.max(0, totalRawMinutes - validBreak);

  if (totalRawMinutes === 0 || netMinutes === 0) {
    return { dayHours: 0, nightHours: 0, totalHours: 0 };
  }

  const ratio = netMinutes / totalRawMinutes;
  const dayHours = Math.round(((rawDayMinutes * ratio) / 60) * 100) / 100;
  const totalHours = Math.round((netMinutes / 60) * 100) / 100;
  const nightHours = Math.max(0, Math.round((totalHours - dayHours) * 100) / 100);

  return { dayHours, nightHours, totalHours };
}

export interface PayrollCalcInput {
  dayHours: number;
  nightHours: number;
  appliedDayRate: number;
  appliedNightRate: number;
  multiplier: number;
  allowance: number;
  expenseAmount?: number;
  manualTotalPay?: number | null;
}

/**
 * Tổng phát sinh ca = Tiền công giờ (hoặc Khoán ca) + Tiền chi hộ / tiền cơm hoàn lại (expenseAmount)
 */
export function calculateTotalPay(input: PayrollCalcInput): number {
  const expense = Math.max(0, Math.round(Number(input.expenseAmount || 0)));
  if (
    input.manualTotalPay !== null &&
    input.manualTotalPay !== undefined &&
    input.manualTotalPay !== ('' as any) &&
    !isNaN(Number(input.manualTotalPay))
  ) {
    return Math.round(Number(input.manualTotalPay)) + expense;
  }
  const basePay =
    input.dayHours * input.appliedDayRate +
    input.nightHours * input.appliedNightRate;
  const mult = input.multiplier > 0 ? input.multiplier : 1;
  return Math.round(basePay * mult + (input.allowance || 0)) + expense;
}
