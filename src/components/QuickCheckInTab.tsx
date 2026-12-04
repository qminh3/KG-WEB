import React, { useState, useEffect, useMemo } from 'react';
import { AlertTriangle, FileSpreadsheet, MapPin, Upload } from 'lucide-react';
import {
  AttendanceLog,
  AuthUser,
  CompanySettings,
  DecorEvent,
  Employee,
  WorkType,
} from '../types';
import { apiFetch } from '../api';
import {
  formatDateTime,
  formatShortDateTime,
  formatVND,
  nowLocalInput,
  ROLE_LABELS,
  WORK_TYPE_LABELS,
} from '../utils/format';
import {
  parseExpenseText,
  parseManualTimesheetText,
  SAMPLE_MANUAL_NOTE_CSV,
} from '../utils/timesheetParser';

interface Props {
  currentUser: AuthUser;
  employees: Employee[];
  events: DecorEvent[];
  allLogs: AttendanceLog[];
  settings: CompanySettings;
  onRefresh: () => void;
}

function splitHoursClientPreview(
  checkInIso: string,
  checkOutIso: string,
  dayStart = '06:00',
  nightStart = '22:00'
) {
  const start = new Date(checkInIso);
  const end = new Date(checkOutIso);
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end.getTime() <= start.getTime()) {
    return { dayHours: 0, nightHours: 0, totalHours: 0 };
  }
  const toMin = (s: string) => {
    const [h, m] = s.split(':').map((x) => parseInt(x, 10) || 0);
    return h * 60 + m;
  };
  const dMin = toMin(dayStart);
  const nMin = toMin(nightStart);
  const totalRaw = (end.getTime() - start.getTime()) / 60000;
  let dayRaw = 0;
  const cur = new Date(start.getFullYear(), start.getMonth(), start.getDate() - 1, 0, 0, 0, 0);
  const lim = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1, 23, 59, 59, 999);
  while (cur <= lim) {
    const b = cur.getTime();
    const ovStart = Math.max(start.getTime(), b + dMin * 60000);
    const ovEnd = Math.min(end.getTime(), b + nMin * 60000);
    if (ovEnd > ovStart) dayRaw += (ovEnd - ovStart) / 60000;
    cur.setDate(cur.getDate() + 1);
  }
  const dayHours = Math.round((dayRaw / 60) * 100) / 100;
  const totalHours = Math.round((totalRaw / 60) * 100) / 100;
  const nightHours = Math.max(0, Math.round((totalHours - dayHours) * 100) / 100);
  return { dayHours, nightHours, totalHours };
}

export const QuickCheckInTab: React.FC<Props> = ({
  currentUser,
  employees,
  events,
  allLogs,
  settings,
  onRefresh,
}) => {
  const isAdminUser = currentUser.role === 'director' || currentUser.role === 'manager';
  const canBulkOrCasual = isAdminUser || currentUser.role === 'leader';

  const checkInEligibleEmployees = employees.filter(
    (e) => e.active && e.role !== 'director'
  );
  const onCallPool = employees.filter((e) => e.active && e.role === 'freelancer');
  const activeEvents = events.filter(
    (e) => e.status !== 'completed' && e.status !== 'cancelled'
  );
  const activeLogs = allLogs.filter((l) => l.status === 'working');
  const myCompletedLogs = allLogs.filter(
    (l) => l.employee_id === currentUser.id && l.status !== 'working'
  );

  const [mode, setMode] = useState<'self' | 'notebook' | 'bulk' | 'casual'>('self');

  // ---------------- MODE 1: SELF CHECK-IN / CHECK-OUT ----------------
  const [selectedEmpId, setSelectedEmpId] = useState<number>(
    isAdminUser ? checkInEligibleEmployees[0]?.id || currentUser.id : currentUser.id
  );
  const [targetPlace, setTargetPlace] = useState<'workshop' | 'event'>('workshop');
  const [selectedEventId, setSelectedEventId] = useState<number>(activeEvents[0]?.id || 0);
  const [workType, setWorkType] = useState<WorkType>('workshop');
  const [gpsText, setGpsText] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [breakMinutes, setBreakMinutes] = useState<number>(0);
  const [checkoutExpenseRaw, setCheckoutExpenseRaw] = useState<string>('');
  const [loadingGps, setLoadingGps] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  // ---------------- MODE 2: NOTEBOOK QUICK ENTRY & CSV IMPORT ----------------
  const [nbEmpId, setNbEmpId] = useState<number>(
    checkInEligibleEmployees[0]?.id || currentUser.id
  );
  const [nbDate, setNbDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [nbPlace, setNbPlace] = useState<WorkType>('workshop');
  const [nbEventId, setNbEventId] = useState<string>('');
  const [nbStartStr, setNbStartStr] = useState<string>('09:00');
  const [nbEndStr, setNbEndStr] = useState<string>('17:00');
  const [nbNextDay, setNbNextDay] = useState<boolean>(false);
  const [nbExpenseText, setNbExpenseText] = useState<string>('');
  const [nbApproveNow, setNbApproveNow] = useState<boolean>(true);

  const [csvRawText, setCsvRawText] = useState<string>('');
  const [csvDefaultEventId, setCsvDefaultEventId] = useState<string>('');

  // ---------------- MODE 3: BULK SHIFT ENTRY ----------------
  const [bulkSelectedIds, setBulkSelectedIds] = useState<number[]>([]);
  const [bulkEventId, setBulkEventId] = useState<string>(
    activeEvents[0] ? String(activeEvents[0].id) : isAdminUser ? 'workshop' : ''
  );
  const [bulkWorkType, setBulkWorkType] = useState<WorkType>('setup');
  const [bulkCheckIn, setBulkCheckIn] = useState<string>(() => {
    const d = new Date();
    d.setHours(20, 0, 0, 0);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const [bulkCheckOut, setBulkCheckOut] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(2, 0, 0, 0);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const [bulkBreakMin, setBulkBreakMin] = useState<number>(0);
  const [bulkNote, setBulkNote] = useState<string>('');
  const [bulkPreview, setBulkPreview] = useState<{
    dayHours: number;
    nightHours: number;
    totalHours: number;
  } | null>(null);

  // ---------------- MODE 4: ON-CALL / CASUAL WORKER ENTRY ----------------
  const [casualPoolEmpId, setCasualPoolEmpId] = useState<string>(''); // '' = 1-day walk-in stranger
  const [casualName, setCasualName] = useState('');
  const [casualPayInfo, setCasualPayInfo] = useState('');
  const [casualEventId, setCasualEventId] = useState<string>(
    activeEvents[0] ? String(activeEvents[0].id) : isAdminUser ? 'workshop' : ''
  );
  const [casualWorkType, setCasualWorkType] = useState<WorkType>('setup');
  const [casualCheckIn, setCasualCheckIn] = useState<string>(() => {
    const d = new Date();
    d.setHours(18, 0, 0, 0);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const [casualCheckOut, setCasualCheckOut] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(1, 0, 0, 0);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const [casualBreakMin, setCasualBreakMin] = useState<number>(0);
  const [casualDayRate, setCasualDayRate] = useState<string>('');
  const [casualNightRate, setCasualNightRate] = useState<string>('');
  const [casualManualPay, setCasualManualPay] = useState<string>('');
  const [casualExpenseRaw, setCasualExpenseRaw] = useState<string>('');
  const [casualPaidNow, setCasualPaidNow] = useState<boolean>(false);
  const [casualNote, setCasualNote] = useState<string>('');
  const [casualPreview, setCasualPreview] = useState<{
    dayHours: number;
    nightHours: number;
    totalHours: number;
    totalPay: number;
  } | null>(null);

  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!isAdminUser) {
      setSelectedEmpId(currentUser.id);
    } else if (!selectedEmpId && checkInEligibleEmployees.length > 0) {
      setSelectedEmpId(checkInEligibleEmployees[0].id);
    }
    if (!nbEmpId && checkInEligibleEmployees.length > 0) {
      setNbEmpId(checkInEligibleEmployees[0].id);
    }
  }, [isAdminUser, currentUser.id, checkInEligibleEmployees.length]);

  useEffect(() => {
    if (activeEvents.length > 0 && !activeEvents.some((e) => e.id === selectedEventId)) {
      setSelectedEventId(activeEvents[0].id);
    }
    if (activeEvents.length > 0 && !bulkEventId) {
      setBulkEventId(String(activeEvents[0].id));
    }
    if (activeEvents.length > 0 && !casualEventId) {
      setCasualEventId(String(activeEvents[0].id));
    }
  }, [activeEvents.length]);

  useEffect(() => {
    if (mode !== 'bulk' || !bulkCheckIn || !bulkCheckOut) return;
    apiFetch<any>('/api/attendance/preview', {
      method: 'POST',
      body: JSON.stringify({
        employee_id: currentUser.id,
        event_id: bulkEventId === 'workshop' || !bulkEventId ? null : Number(bulkEventId),
        check_in: bulkCheckIn,
        check_out: bulkCheckOut,
        break_minutes: bulkBreakMin,
      }),
    })
      .then((res) =>
        setBulkPreview({
          dayHours: res.dayHours,
          nightHours: res.nightHours,
          totalHours: res.totalHours,
        })
      )
      .catch(() => setBulkPreview(null));
  }, [mode, bulkCheckIn, bulkCheckOut, bulkBreakMin, bulkEventId, currentUser.id]);

  const parsedCasualExpense = useMemo(
    () => parseExpenseText(casualExpenseRaw),
    [casualExpenseRaw]
  );

  useEffect(() => {
    if (mode !== 'casual' || !casualCheckIn || !casualCheckOut) return;
    apiFetch<any>('/api/attendance/preview', {
      method: 'POST',
      body: JSON.stringify({
        is_casual: !casualPoolEmpId,
        employee_id: casualPoolEmpId ? Number(casualPoolEmpId) : undefined,
        event_id: casualEventId === 'workshop' || !casualEventId ? null : Number(casualEventId),
        check_in: casualCheckIn,
        check_out: casualCheckOut,
        break_minutes: casualBreakMin,
        custom_day_rate: casualDayRate !== '' ? Number(casualDayRate) : undefined,
        custom_night_rate: casualNightRate !== '' ? Number(casualNightRate) : undefined,
        expense_amount: parsedCasualExpense.amount,
        manual_total_pay: casualManualPay !== '' ? Number(casualManualPay) : undefined,
      }),
    })
      .then((res) =>
        setCasualPreview({
          dayHours: res.dayHours,
          nightHours: res.nightHours,
          totalHours: res.totalHours,
          totalPay: res.totalPay,
        })
      )
      .catch(() => setCasualPreview(null));
  }, [
    mode,
    casualPoolEmpId,
    casualCheckIn,
    casualCheckOut,
    casualBreakMin,
    casualEventId,
    casualDayRate,
    casualNightRate,
    casualManualPay,
    parsedCasualExpense.amount,
  ]);

  const handlePickFromOnCallPool = (empIdStr: string) => {
    setCasualPoolEmpId(empIdStr);
    if (!empIdStr) {
      setCasualName('');
      setCasualPayInfo('');
      return;
    }
    const emp = onCallPool.find((x) => x.id === Number(empIdStr));
    if (!emp) return;
    setCasualName(emp.name);
    setCasualPayInfo([emp.phone, emp.bank_info].filter(Boolean).join(' - '));
    setCasualPaidNow(false); // Default to month-end grouped settlement when in On-call Pool!
    if (isAdminUser && emp.effective_day_rate) {
      setCasualDayRate(String(emp.effective_day_rate));
      setCasualNightRate(String(emp.effective_night_rate || settings.default_night_rate));
    }
  };

  const effectiveTargetEmpId = isAdminUser ? Number(selectedEmpId) : currentUser.id;
  const currentActiveShift = activeLogs.find((l) => l.employee_id === effectiveTargetEmpId);
  const parsedCheckoutExpense = useMemo(
    () => parseExpenseText(checkoutExpenseRaw),
    [checkoutExpenseRaw]
  );

  // Quick 1-line Notebook calculation preview
  const nbParsedSingle = useMemo(() => {
    const placeName =
      nbPlace === 'workshop'
        ? 'Lên kho'
        : nbPlace === 'teardown'
        ? 'Dọn tiệc'
        : nbPlace === 'standby'
        ? 'Trực tiệc'
        : 'Đi tiệc';
    let dateExpr = nbDate;
    if (nbNextDay && /^\d{4}-\d{2}-\d{2}$/.test(nbDate)) {
      const d1 = new Date(nbDate + 'T00:00:00');
      const d2 = new Date(d1.getTime() + 24 * 3600 * 1000);
      dateExpr = `${d1.getDate()}+${d2.getDate()}/${d1.getMonth() + 1}/${d1.getFullYear()}`;
    }
    const rows = parseManualTimesheetText(
      `${dateExpr},${placeName},${nbStartStr},${nbEndStr},${nbExpenseText}`
    );
    return rows[0] || null;
  }, [nbDate, nbPlace, nbStartStr, nbEndStr, nbNextDay, nbExpenseText]);

  // CSV Multi-row parsed preview
  const csvParsedRows = useMemo(() => {
    if (!csvRawText.trim()) return [];
    const targetEmp = employees.find((e) => e.id === Number(nbEmpId));
    const dayR = targetEmp?.effective_day_rate || settings.default_day_rate || 35000;
    const nightR = targetEmp?.effective_night_rate || settings.default_night_rate || 50000;

    return parseManualTimesheetText(csvRawText).map((r) => {
      if (!r.valid) {
        return { ...r, dayHours: 0, nightHours: 0, totalHours: 0, estPay: 0 };
      }
      const sp = splitHoursClientPreview(
        r.checkIn,
        r.checkOut,
        settings.day_start || '06:00',
        settings.night_start || '22:00'
      );
      const estPay = Math.round(sp.dayHours * dayR + sp.nightHours * nightR) + r.expenseAmount;
      return {
        ...r,
        dayHours: sp.dayHours,
        nightHours: sp.nightHours,
        totalHours: sp.totalHours,
        estPay,
      };
    });
  }, [csvRawText, nbEmpId, employees, settings]);

  const detectGps = () => {
    if (!navigator.geolocation) {
      setGpsText('Không hỗ trợ định vị');
      return;
    }
    setLoadingGps(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsText(`GPS (${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)})`);
        setLoadingGps(false);
      },
      () => {
        setGpsText('Tại hiện trường');
        setLoadingGps(false);
      },
      { timeout: 6000 }
    );
  };

  const handleCheckIn = async () => {
    setSubmitting(true);
    setFeedback(null);
    try {
      await apiFetch('/api/attendance/check-in', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: effectiveTargetEmpId,
          event_id: targetPlace === 'event' ? selectedEventId : null,
          work_type: targetPlace === 'workshop' ? 'workshop' : workType,
          check_in: nowLocalInput(),
          gps_location:
            gpsText || (targetPlace === 'workshop' ? 'Lên kho' : 'Tại sảnh tiệc'),
          note,
        }),
      });
      setNote('');
      setFeedback({ type: 'ok', msg: 'Đã bắt đầu ca làm việc.' });
      onRefresh();
    } catch (err: any) {
      setFeedback({ type: 'err', msg: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckOut = async (logId: number) => {
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await apiFetch<any>(`/api/attendance/${logId}/check-out`, {
        method: 'POST',
        body: JSON.stringify({
          check_out: nowLocalInput(),
          break_minutes: breakMinutes,
          expense_amount: parsedCheckoutExpense.amount,
          expense_note: parsedCheckoutExpense.note,
          note: note || undefined,
        }),
      });
      setBreakMinutes(0);
      setCheckoutExpenseRaw('');
      setNote('');
      setFeedback({
        type: 'ok',
        msg: `Đã kết thúc ca: Tổng ${res.totalHours}h (Ngày ${res.dayHours}h + Đêm ${res.nightHours}h)${
          res.expenseAmount > 0 ? ` + Chi hộ ${formatVND(res.expenseAmount)}` : ''
        } — Tổng ${formatVND(res.totalPay)}`,
      });
      onRefresh();
    } catch (err: any) {
      setFeedback({ type: 'err', msg: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveSingleNotebookRow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nbParsedSingle || !nbParsedSingle.valid) {
      setFeedback({
        type: 'err',
        msg: nbParsedSingle?.error || 'Giờ bắt đầu / kết thúc chưa hợp lệ!',
      });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      await apiFetch('/api/attendance/import-rows', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: nbEmpId,
          default_event_id: nbPlace === 'workshop' || !nbEventId ? null : Number(nbEventId),
          approve_immediately: nbApproveNow,
          rows: [
            {
              work_type: nbPlace,
              check_in: nbParsedSingle.checkIn,
              check_out: nbParsedSingle.checkOut,
              expense_amount: nbParsedSingle.expenseAmount,
              expense_note: nbParsedSingle.expenseNote,
              note: nbParsedSingle.placeLabel,
            },
          ],
        }),
      });
      setNbExpenseText('');
      setFeedback({
        type: 'ok',
        msg: `Đã ghi sổ ca ngày ${formatShortDateTime(nbParsedSingle.checkIn)} → ${formatShortDateTime(
          nbParsedSingle.checkOut
        )}.`,
      });
      onRefresh();
    } catch (err: any) {
      setFeedback({ type: 'err', msg: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleImportCsvRows = async () => {
    const validRows = csvParsedRows.filter((r) => r.valid);
    if (validRows.length === 0) {
      setFeedback({ type: 'err', msg: 'Không có dòng hợp lệ nào để lưu!' });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ count: number }>('/api/attendance/import-rows', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: nbEmpId,
          default_event_id: csvDefaultEventId ? Number(csvDefaultEventId) : null,
          approve_immediately: nbApproveNow,
          rows: validRows.map((r) => ({
            work_type: r.workType,
            check_in: r.checkIn,
            check_out: r.checkOut,
            expense_amount: r.expenseAmount,
            expense_note: r.expenseNote,
            note: r.placeLabel,
          })),
        }),
      });
      setCsvRawText('');
      setFeedback({
        type: 'ok',
        msg: `Đã nhập thành công ${res.count} dòng chấm công (tự động tách giờ Ngày/Đêm và cộng khoản chi hộ/tiền cơm).`,
      });
      onRefresh();
    } catch (err: any) {
      setFeedback({ type: 'err', msg: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCsvFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setCsvRawText(String(reader.result || ''));
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const toggleBulkEmp = (id: number) => {
    setBulkSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);
    try {
      await apiFetch('/api/attendance/bulk', {
        method: 'POST',
        body: JSON.stringify({
          employee_ids: bulkSelectedIds,
          event_id: bulkEventId === 'workshop' ? null : Number(bulkEventId),
          work_type: bulkEventId === 'workshop' ? 'workshop' : bulkWorkType,
          check_in: bulkCheckIn,
          check_out: bulkCheckOut,
          break_minutes: bulkBreakMin,
          note: bulkNote,
        }),
      });
      setBulkSelectedIds([]);
      setBulkNote('');
      setFeedback({ type: 'ok', msg: 'Đã lưu bảng chấm công nhóm.' });
      onRefresh();
    } catch (err: any) {
      setFeedback({ type: 'err', msg: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCasualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await apiFetch<any>('/api/attendance/casual', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: casualPoolEmpId ? Number(casualPoolEmpId) : null,
          casual_name: casualName,
          casual_pay_info: casualPayInfo,
          event_id: casualEventId === 'workshop' ? null : Number(casualEventId),
          work_type: casualEventId === 'workshop' ? 'workshop' : casualWorkType,
          check_in: casualCheckIn,
          check_out: casualCheckOut,
          break_minutes: casualBreakMin,
          applied_day_rate: casualDayRate !== '' ? Number(casualDayRate) : undefined,
          applied_night_rate: casualNightRate !== '' ? Number(casualNightRate) : undefined,
          expense_amount: parsedCasualExpense.amount,
          expense_note: parsedCasualExpense.note,
          manual_total_pay: casualManualPay !== '' ? Number(casualManualPay) : undefined,
          paid_now: isAdminUser ? casualPaidNow : false,
          note: casualNote,
        }),
      });
      if (!casualPoolEmpId) {
        setCasualName('');
        setCasualPayInfo('');
      }
      setCasualManualPay('');
      setCasualExpenseRaw('');
      setCasualNote('');
      setFeedback({
        type: 'ok',
        msg: `Đã lưu công vãng lai (${res.totalHours}h = Ngày ${res.dayHours}h + Đêm ${res.nightHours}h) — ${formatVND(
          res.totalPay
        )}`,
      });
      onRefresh();
    } catch (err: any) {
      setFeedback({ type: 'err', msg: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  const getElapsedHours = (checkInIso: string) => {
    return Math.max(0, (Date.now() - new Date(checkInIso).getTime()) / 3600000);
  };

  const getElapsedText = (checkInIso: string) => {
    const diffMin = Math.max(0, Math.floor((Date.now() - new Date(checkInIso).getTime()) / 60000));
    return `${Math.floor(diffMin / 60)}h ${diffMin % 60}p`;
  };

  const myTotalEarned = myCompletedLogs.reduce((s, l) => s + Number(l.total_pay || 0), 0);
  const myTotalHours =
    Math.round(myCompletedLogs.reduce((s, l) => s + Number(l.total_hours || 0), 0) * 100) / 100;

  return (
    <div className="max-w-4xl space-y-6">
      {/* Minimalist Underline Mode Tabs */}
      {canBulkOrCasual && (
        <div className="border-b border-slate-200 flex flex-wrap gap-6 text-sm">
          <button
            onClick={() => {
              setMode('self');
              setFeedback(null);
            }}
            className={`pb-2.5 font-medium transition cursor-pointer border-b-2 -mb-px ${
              mode === 'self'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {isAdminUser ? 'Bấm Vào / Ra ca' : 'Chấm công cá nhân'}
          </button>

          <button
            onClick={() => {
              setMode('notebook');
              setFeedback(null);
            }}
            className={`pb-2.5 font-medium transition cursor-pointer border-b-2 -mb-px ${
              mode === 'notebook'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Ghi sổ nhanh & Nhập CSV
          </button>

          <button
            onClick={() => {
              setMode('bulk');
              setFeedback(null);
            }}
            className={`pb-2.5 font-medium transition cursor-pointer border-b-2 -mb-px ${
              mode === 'bulk'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Chấm công nhóm
          </button>

          <button
            onClick={() => {
              setMode('casual');
              setFeedback(null);
            }}
            className={`pb-2.5 font-medium transition cursor-pointer border-b-2 -mb-px ${
              mode === 'casual'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Kêu thêm vãng lai
          </button>
        </div>
      )}

      {feedback && (
        <div
          className={`p-3 rounded border text-xs font-medium ${
            feedback.type === 'ok'
              ? 'bg-[#f0f7fa] border-[#267396]/30 text-slate-900'
              : 'bg-slate-50 border-red-300 text-red-700'
          }`}
        >
          {feedback.msg}
        </div>
      )}

      {/* ---------------- MODE 1: SELF CHECK-IN / CHECK-OUT ---------------- */}
      {mode === 'self' && (
        <div className="bg-white rounded-md border border-slate-200">
          <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {isAdminUser ? 'Chấm công trực tiếp' : `Chấm công — ${currentUser.name}`}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Giờ Ngày ({settings.day_start} – {settings.night_start}) • Giờ Đêm (
                {settings.night_start} – {settings.day_start})
              </p>
            </div>
            {!isAdminUser && (
              <div className="text-xs text-slate-600">
                Ngày: <strong>{formatVND(currentUser.effective_day_rate)}/h</strong> • Đêm:{' '}
                <strong>{formatVND(currentUser.effective_night_rate)}/h</strong>
              </div>
            )}
          </div>

          <div className="p-5 space-y-4">
            {isAdminUser && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Nhân sự chấm công
                </label>
                <select
                  value={selectedEmpId}
                  onChange={(e) => setSelectedEmpId(Number(e.target.value))}
                  className="w-full rounded border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#267396]"
                >
                  {checkInEligibleEmployees.map((emp) => (
                    <option key={emp.id} value={emp.id}>
                      [{emp.code}] {emp.name} — {ROLE_LABELS[emp.role]} (Ngày{' '}
                      {formatVND(emp.effective_day_rate)} / Đêm {formatVND(emp.effective_night_rate)})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {currentActiveShift ? (
              <div className="p-4 rounded border border-[#267396] bg-[#f0f7fa]/50 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#267396]">ĐANG TRONG CA LÀM VIỆC</span>
                  <span className="font-medium text-slate-700">
                    Thời gian đã làm: {getElapsedText(currentActiveShift.check_in)}
                  </span>
                </div>

                {getElapsedHours(currentActiveShift.check_in) > 14 && (
                  <div className="p-2.5 rounded bg-white border-l-2 border-l-red-600 border border-slate-200 text-xs text-red-700 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      Ca làm đã mở quá 14 tiếng — Nếu quên bấm Kết thúc ca tối qua, vui lòng báo Quản lý chỉnh lại đúng giờ ra.
                    </span>
                  </div>
                )}

                <div className="text-xs text-slate-700 space-y-1 bg-white p-3 rounded border border-slate-200">
                  <div>
                    Nơi làm:{' '}
                    <strong>{currentActiveShift.event_name || 'Lên kho'}</strong>
                  </div>
                  <div>Hạng mục: {WORK_TYPE_LABELS[currentActiveShift.work_type]}</div>
                  <div>Giờ bắt đầu: {formatDateTime(currentActiveShift.check_in)}</div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Trừ nghỉ giữa ca (phút)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={15}
                      value={breakMinutes}
                      onChange={(e) => setBreakMinutes(Number(e.target.value))}
                      className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Chi hộ mua đồ / Tiền cơm hoàn lại (nếu có)
                    </label>
                    <input
                      type="text"
                      placeholder="VD: bịch rác 200k + tiền cơm 285k"
                      value={checkoutExpenseRaw}
                      onChange={(e) => setCheckoutExpenseRaw(e.target.value)}
                      className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
                    />
                    {parsedCheckoutExpense.amount > 0 && (
                      <div className="text-[11px] text-[#267396] font-medium mt-1">
                        Tự động cộng hoàn lại: +{formatVND(parsedCheckoutExpense.amount)}
                      </div>
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Ghi chú công việc cuối ca
                  </label>
                  <input
                    type="text"
                    placeholder="VD: Đã đóng xong 4 thùng đồ Gallery..."
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
                  />
                </div>

                <button
                  onClick={() => handleCheckOut(currentActiveShift.id)}
                  disabled={submitting}
                  className="w-full py-2.5 px-4 rounded bg-slate-900 hover:bg-slate-800 text-white font-semibold text-sm transition cursor-pointer disabled:opacity-50"
                >
                  Kết thúc ca (Check-out & Tính giờ Ngày/Đêm)
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setTargetPlace('workshop');
                      setWorkType('workshop');
                    }}
                    className={`py-2.5 px-3 rounded border text-xs font-semibold transition cursor-pointer ${
                      targetPlace === 'workshop'
                        ? 'border-[#267396] bg-[#f0f7fa] text-[#267396]'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    Lên kho (Chuẩn bị / Pick đồ)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTargetPlace('event');
                      setWorkType('setup');
                    }}
                    disabled={activeEvents.length === 0}
                    className={`py-2.5 px-3 rounded border text-xs font-semibold transition cursor-pointer disabled:opacity-40 ${
                      targetPlace === 'event'
                        ? 'border-[#267396] bg-[#f0f7fa] text-[#267396]'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    Đi tiệc / Dọn tiệc ({activeEvents.length})
                  </button>
                </div>

                {targetPlace === 'event' && activeEvents.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 p-3.5 rounded border border-slate-200">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Show / Tiệc được giao
                      </label>
                      <select
                        value={selectedEventId}
                        onChange={(e) => setSelectedEventId(Number(e.target.value))}
                        className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
                      >
                        {activeEvents.map((ev) => (
                          <option key={ev.id} value={ev.id}>
                            {ev.name} ({ev.venue})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Loại công việc
                      </label>
                      <select
                        value={workType}
                        onChange={(e) => setWorkType(e.target.value as WorkType)}
                        className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
                      >
                        <option value="setup">Đi tiệc (Setup lắp đặt)</option>
                        <option value="standby">Trực tiệc</option>
                        <option value="teardown">Dọn tiệc (Tháo dỡ)</option>
                      </select>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Vị trí hiện tại
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        readOnly
                        value={
                          gpsText ||
                          (targetPlace === 'workshop' ? 'Lên kho Kiến Gỗ' : 'Sảnh tiệc')
                        }
                        className="flex-1 rounded border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-600"
                      />
                      <button
                        type="button"
                        onClick={detectGps}
                        disabled={loadingGps}
                        className="px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1 cursor-pointer"
                      >
                        <MapPin className="w-3.5 h-3.5 text-[#267396]" />
                        <span>{loadingGps ? '...' : 'GPS'}</span>
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Ghi chú đầu ca
                    </label>
                    <input
                      type="text"
                      placeholder="Không bắt buộc..."
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                    />
                  </div>
                </div>

                <button
                  onClick={handleCheckIn}
                  disabled={submitting}
                  className="w-full py-2.5 px-4 rounded bg-[#267396] hover:bg-[#1e5c79] text-white font-semibold text-sm transition cursor-pointer disabled:opacity-50"
                >
                  Bắt đầu vào ca (Check-in)
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ---------------- MODE 2: NOTEBOOK QUICK ENTRY & CSV IMPORT ---------------- */}
      {canBulkOrCasual && mode === 'notebook' && (
        <div className="space-y-5">
          {/* Shared Employee Selector */}
          <div className="bg-white rounded-md border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex-1 min-w-[240px]">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Chọn Nhân sự cần ghi sổ công / nhập bảng công
              </label>
              <select
                value={nbEmpId}
                onChange={(e) => setNbEmpId(Number(e.target.value))}
                className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium focus:outline-none focus:border-[#267396]"
              >
                {checkInEligibleEmployees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    [{emp.code}] {emp.name} — {ROLE_LABELS[emp.role]}
                    {isAdminUser && emp.effective_day_rate
                      ? ` (Ngày ${formatVND(emp.effective_day_rate)} / Đêm ${formatVND(
                          emp.effective_night_rate
                        )})`
                      : ''}
                  </option>
                ))}
              </select>
            </div>

            {isAdminUser && (
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-4">
                <input
                  type="checkbox"
                  checked={nbApproveNow}
                  onChange={(e) => setNbApproveNow(e.target.checked)}
                  className="accent-[#267396]"
                />
                <span>Duyệt công luôn khi lưu</span>
              </label>
            )}
          </div>

          {/* 1-Line Quick Spreadsheet Entry */}
          <form
            onSubmit={handleSaveSingleNotebookRow}
            className="bg-white rounded-md border border-slate-200 p-5 space-y-4"
          >
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                1. Ghi sổ nhanh từng buổi (Gõ giờ tự nhiên như sổ tay)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Hỗ trợ gõ tắt giờ như <code>9:30</code>, <code>10</code>, <code>15h30</code>, ca xuyên qua ngày hôm sau (VD <code>20:30</code> → <code>14:30</code>), và tự tính tiền chi hộ như <code>bịch rác 200k + tiền cơm 285k</code>.
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-12 gap-2.5 items-end">
              <div className="col-span-2 sm:col-span-3">
                <label className="block text-xs font-medium text-slate-700 mb-1">Ngày</label>
                <input
                  type="date"
                  value={nbDate}
                  onChange={(e) => setNbDate(e.target.value)}
                  className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                />
              </div>

              <div className="col-span-2 sm:col-span-3">
                <label className="block text-xs font-medium text-slate-700 mb-1">Nơi làm</label>
                <select
                  value={nbPlace}
                  onChange={(e) => setNbPlace(e.target.value as WorkType)}
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium"
                >
                  <option value="workshop">Lên kho</option>
                  <option value="setup">Đi tiệc (Setup)</option>
                  <option value="teardown">Dọn tiệc (Tháo dỡ)</option>
                  <option value="standby">Trực tiệc</option>
                </select>
              </div>

              <div className="col-span-1 sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Bắt đầu</label>
                <input
                  type="text"
                  placeholder="09:00 / 10 / 20:30"
                  value={nbStartStr}
                  onChange={(e) => setNbStartStr(e.target.value)}
                  className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>

              <div className="col-span-1 sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Kết thúc</label>
                <input
                  type="text"
                  placeholder="17:00 / 15h30"
                  value={nbEndStr}
                  onChange={(e) => setNbEndStr(e.target.value)}
                  className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                />
              </div>

              <div className="col-span-2 sm:col-span-2">
                <label className="flex items-center gap-1.5 text-xs text-slate-700 py-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={nbNextDay}
                    onChange={(e) => setNbNextDay(e.target.checked)}
                    className="accent-[#267396]"
                  />
                  <span>Qua ngày sau</span>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
              {nbPlace !== 'workshop' && (
                <div className="sm:col-span-4">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Gắn vào Show / Tiệc (tùy chọn)
                  </label>
                  <select
                    value={nbEventId}
                    onChange={(e) => setNbEventId(e.target.value)}
                    className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="">-- Không chọn Tiệc cụ thể --</option>
                    {events.map((ev) => (
                      <option key={ev.id} value={ev.id}>
                        {ev.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className={nbPlace !== 'workshop' ? 'sm:col-span-5' : 'sm:col-span-9'}>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Chi hộ mua đồ / Tiền cơm / Ghi chú (Cột phụ)
                </label>
                <input
                  type="text"
                  placeholder="VD: bịch rác 200k + tiền cơm 285k"
                  value={nbExpenseText}
                  onChange={(e) => setNbExpenseText(e.target.value)}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>

              <div className="sm:col-span-3">
                <button
                  type="submit"
                  disabled={submitting || !nbParsedSingle?.valid}
                  className="w-full py-1.5 px-3 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
                >
                  + Lưu dòng công
                </button>
              </div>
            </div>

            {nbParsedSingle && nbParsedSingle.valid && (
              <div className="text-xs text-slate-600 bg-slate-50 px-3 py-2 rounded border border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Xem trước: <strong>{formatDateTime(nbParsedSingle.checkIn)}</strong> →{' '}
                  <strong>{formatDateTime(nbParsedSingle.checkOut)}</strong>
                </span>
                {nbParsedSingle.expenseAmount > 0 && (
                  <span className="font-semibold text-[#267396]">
                    Chi hộ hoàn lại: +{formatVND(nbParsedSingle.expenseAmount)}
                  </span>
                )}
              </div>
            )}
          </form>

          {/* Multi-row CSV / Note Paste Importer */}
          <div className="bg-white rounded-md border border-slate-200 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-[#267396]" />
                  2. Nhập cả bảng từ File CSV / Dán từ Note hoặc Excel
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Định dạng cột: <code>Ngày, Nơi, Bắt đầu, Kết thúc, Ghi chú chi hộ</code> (hiểu cả <code>28+29/11, Đi tiệc, 8:30 tối 28, 14:30 ngày 29</code>).
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCsvRawText(SAMPLE_MANUAL_NOTE_CSV)}
                  className="px-2.5 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Nạp thử bảng Note 16 dòng mẫu
                </button>
                <label className="px-2.5 py-1.5 rounded border border-[#267396] bg-[#f0f7fa] hover:bg-[#e1eff5] text-xs font-medium text-[#267396] flex items-center gap-1.5 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Chọn file .CSV</span>
                  <input
                    type="file"
                    accept=".csv,.txt,.tsv"
                    onChange={handleCsvFileUpload}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            <textarea
              rows={6}
              placeholder={`Dán nội dung bảng công vào đây, ví dụ:\nNgày,Nơi,Bắt đầu,Kết Thúc,Cột 1\n2026-11-03,Lên kho,09:30:00,16:00:00,\n28+29/11,Đi tiệc,8:30 tối 28,14:30 ngày 29,\n2026-12-02,Lên kho,10:00:00,16:30:00,bịch rác 200k + tiền cơm 285k`}
              value={csvRawText}
              onChange={(e) => setCsvRawText(e.target.value)}
              className="w-full rounded border border-slate-300 p-3 text-xs font-mono focus:outline-none focus:border-[#267396]"
            />

            {csvParsedRows.length > 0 && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-800">
                    Kết quả đọc tự động: {csvParsedRows.filter((r) => r.valid).length} /{' '}
                    {csvParsedRows.length} dòng hợp lệ
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-slate-500">Gắn các dòng Đi tiệc/Dọn tiệc vào Show:</span>
                    <select
                      value={csvDefaultEventId}
                      onChange={(e) => setCsvDefaultEventId(e.target.value)}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs"
                    >
                      <option value="">-- Để trống (Tiệc chung) --</option>
                      {events.map((ev) => (
                        <option key={ev.id} value={ev.id}>
                          {ev.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="max-h-72 overflow-y-auto border border-slate-200 rounded">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 sticky top-0">
                      <tr>
                        <th className="py-2 px-3 font-medium">Nơi</th>
                        <th className="py-2 px-3 font-medium">Bắt đầu → Kết thúc</th>
                        <th className="py-2 px-3 font-medium text-center">Ngày / Đêm</th>
                        <th className="py-2 px-3 font-medium text-right">Chi hộ hoàn lại</th>
                        <th className="py-2 px-3 font-medium text-right">Tạm tính</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {csvParsedRows.map((r, i) => (
                        <tr key={i} className={r.valid ? 'bg-white' : 'bg-red-50/50'}>
                          <td className="py-2 px-3 font-medium text-slate-800">
                            {WORK_TYPE_LABELS[r.workType]}
                          </td>
                          <td className="py-2 px-3 text-slate-600">
                            {r.valid ? (
                              <>
                                {formatDateTime(r.checkIn)} → {formatDateTime(r.checkOut)}
                              </>
                            ) : (
                              <span className="text-red-700">{r.error}</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-center text-slate-700">
                            {r.valid ? `${r.dayHours}h / ${r.nightHours}h` : '—'}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {r.expenseAmount > 0 ? (
                              <div>
                                <div className="font-semibold text-[#267396]">
                                  +{formatVND(r.expenseAmount)}
                                </div>
                                <div className="text-[11px] text-slate-500">{r.expenseNote}</div>
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right font-semibold text-slate-900">
                            {r.valid ? formatVND(r.estPay) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setCsvRawText('')}
                    className="px-3.5 py-2 rounded border border-slate-300 bg-white text-xs font-medium text-slate-700 cursor-pointer"
                  >
                    Xóa nội dung
                  </button>
                  <button
                    type="button"
                    onClick={handleImportCsvRows}
                    disabled={submitting || csvParsedRows.filter((r) => r.valid).length === 0}
                    className="px-4 py-2 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
                  >
                    Lưu tất cả {csvParsedRows.filter((r) => r.valid).length} dòng vào Bảng công
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ---------------- MODE 3: TEAM BULK ENTRY ---------------- */}
      {canBulkOrCasual && mode === 'bulk' && (
        <form
          onSubmit={handleBulkSubmit}
          className="bg-white rounded-md border border-slate-200 p-5 space-y-4"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Chấm công nhóm (Đi tiệc / Dọn tiệc cùng khung giờ)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Tích chọn các thành viên làm chung ca, hệ thống tự động nhân đúng mức lương Ngày/Đêm của từng người.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Show / Nơi làm việc
              </label>
              <select
                value={bulkEventId}
                onChange={(e) => setBulkEventId(e.target.value)}
                className="w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {isAdminUser && <option value="workshop">Lên kho Kiến Gỗ</option>}
                {events.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Hạng mục</label>
              <select
                value={bulkWorkType}
                onChange={(e) => setBulkWorkType(e.target.value as WorkType)}
                disabled={bulkEventId === 'workshop'}
                className="w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="setup">Đi tiệc (Setup)</option>
                <option value="teardown">Dọn tiệc (Tháo dỡ)</option>
                <option value="standby">Trực tiệc</option>
                <option value="workshop">Lên kho</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Giờ Bắt đầu</label>
              <input
                type="datetime-local"
                required
                value={bulkCheckIn}
                onChange={(e) => setBulkCheckIn(e.target.value)}
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Giờ Kết thúc</label>
              <input
                type="datetime-local"
                required
                value={bulkCheckOut}
                onChange={(e) => setBulkCheckOut(e.target.value)}
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Nghỉ (phút)</label>
              <input
                type="number"
                min={0}
                step={15}
                value={bulkBreakMin}
                onChange={(e) => setBulkBreakMin(Number(e.target.value))}
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>
          </div>

          {bulkPreview && (
            <div className="p-2.5 rounded bg-slate-50 border border-slate-200 text-xs text-slate-700">
              Tự động tách giờ: <strong>{bulkPreview.totalHours}h tổng</strong> = Giờ Ngày{' '}
              <strong>{bulkPreview.dayHours}h</strong> + Giờ Đêm{' '}
              <strong>{bulkPreview.nightHours}h</strong>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-2">
              Chọn nhân sự ({bulkSelectedIds.length} đã chọn)
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto p-2 rounded border border-slate-200 bg-slate-50/50">
              {checkInEligibleEmployees.map((emp) => {
                const checked = bulkSelectedIds.includes(emp.id);
                return (
                  <label
                    key={emp.id}
                    className={`flex items-center gap-2.5 p-2 rounded border text-xs cursor-pointer ${
                      checked
                        ? 'border-[#267396] bg-[#f0f7fa] text-slate-900'
                        : 'border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleBulkEmp(emp.id)}
                      className="accent-[#267396]"
                    />
                    <div className="truncate">
                      <span className="font-semibold">{emp.name}</span>{' '}
                      <span className="text-slate-400">({emp.code})</span>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || bulkSelectedIds.length === 0}
            className="w-full py-2.5 px-4 rounded bg-[#267396] hover:bg-[#1e5c79] text-white font-semibold text-sm transition cursor-pointer disabled:opacity-40"
          >
            Lưu bảng công nhóm ({bulkSelectedIds.length} người)
          </button>
        </form>
      )}

      {/* ---------------- MODE 4: ON-CALL / CASUAL WORKER ---------------- */}
      {canBulkOrCasual && mode === 'casual' && (
        <form
          onSubmit={handleCasualSubmit}
          className="bg-white rounded-md border border-slate-200 p-5 space-y-4"
        >
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Ghi công Nhân sự Vãng lai (Kêu thêm khi thiếu người)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Nếu chọn từ Sổ Vãng lai quen thuộc, tiền công sẽ được gộp chung vào 1 dòng quyết toán cuối tháng kèm STK Ngân hàng.
            </p>
          </div>

          {onCallPool.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Chọn người từ Sổ Vãng lai (Kêu thêm) hoặc khách lẻ 1 ngày
              </label>
              <select
                value={casualPoolEmpId}
                onChange={(e) => handlePickFromOnCallPool(e.target.value)}
                className="w-full rounded border border-slate-300 bg-white px-3 py-2 text-xs font-medium focus:outline-none focus:border-[#267396]"
              >
                <option value="">-- Khách vãng lai lẻ 1 ngày (chưa lưu danh bạ) --</option>
                {onCallPool.map((p) => (
                  <option key={p.id} value={p.id}>
                    [{p.code}] {p.name} — {p.phone} {p.bank_info ? `(${p.bank_info})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {!casualPoolEmpId && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Họ tên người vãng lai *
                </label>
                <input
                  type="text"
                  required={!casualPoolEmpId}
                  placeholder="VD: Anh Hùng phụ khiêng khung"
                  value={casualName}
                  onChange={(e) => setCasualName(e.target.value)}
                  className="w-full rounded border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  SĐT / Số tài khoản nhận tiền
                </label>
                <input
                  type="text"
                  placeholder="VD: 0938112233 - VCB"
                  value={casualPayInfo}
                  onChange={(e) => setCasualPayInfo(e.target.value)}
                  className="w-full rounded border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Nơi làm / Show tiệc
              </label>
              <select
                value={casualEventId}
                onChange={(e) => setCasualEventId(e.target.value)}
                className="w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {isAdminUser && <option value="workshop">Lên kho Kiến Gỗ</option>}
                {events.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Công việc</label>
              <select
                value={casualWorkType}
                onChange={(e) => setCasualWorkType(e.target.value as WorkType)}
                className="w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="setup">Đi tiệc (Setup)</option>
                <option value="teardown">Dọn tiệc (Tháo dỡ)</option>
                <option value="workshop">Lên kho</option>
                <option value="other">Công việc khác</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Giờ Bắt đầu</label>
              <input
                type="datetime-local"
                required
                value={casualCheckIn}
                onChange={(e) => setCasualCheckIn(e.target.value)}
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Giờ Kết thúc</label>
              <input
                type="datetime-local"
                required
                value={casualCheckOut}
                onChange={(e) => setCasualCheckOut(e.target.value)}
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Nghỉ (phút)</label>
              <input
                type="number"
                min={0}
                step={15}
                value={casualBreakMin}
                onChange={(e) => setCasualBreakMin(Number(e.target.value))}
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>
          </div>

          {isAdminUser && (
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-200">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Giá Ngày (đ/h)
                </label>
                <input
                  type="number"
                  step={5000}
                  placeholder={String(settings.default_day_rate)}
                  value={casualDayRate}
                  onChange={(e) => setCasualDayRate(e.target.value)}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Giá Đêm (đ/h)
                </label>
                <input
                  type="number"
                  step={5000}
                  placeholder={String(settings.default_night_rate)}
                  value={casualNightRate}
                  onChange={(e) => setCasualNightRate(e.target.value)}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Hoặc Khoán ca (VNĐ)
                </label>
                <input
                  type="number"
                  step={10000}
                  placeholder="Để trống = tính giờ"
                  value={casualManualPay}
                  onChange={(e) => setCasualManualPay(e.target.value)}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Chi hộ / Tiền cơm
                </label>
                <input
                  type="text"
                  placeholder="VD: cơm 50k"
                  value={casualExpenseRaw}
                  onChange={(e) => setCasualExpenseRaw(e.target.value)}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
            </div>
          )}

          {casualPreview && (
            <div className="p-3 rounded bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span>
                Tổng <strong>{casualPreview.totalHours}h</strong> (Ngày {casualPreview.dayHours}h +
                Đêm {casualPreview.nightHours}h)
                {parsedCasualExpense.amount > 0 &&
                  ` + Chi hộ ${formatVND(parsedCasualExpense.amount)}`}
              </span>
              {isAdminUser && (
                <span className="font-semibold text-[#267396] text-sm">
                  Thành tiền: {formatVND(casualPreview.totalPay)}
                </span>
              )}
            </div>
          )}

          {isAdminUser && (
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={casualPaidNow}
                onChange={(e) => setCasualPaidNow(e.target.checked)}
                className="accent-[#267396]"
              />
              <span>
                Đã trả tiền liền sau buổi làm (sẽ không cộng trùng vào lương cuối tháng)
              </span>
            </label>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 rounded bg-[#267396] hover:bg-[#1e5c79] text-white font-semibold text-sm transition cursor-pointer disabled:opacity-50"
          >
            Lưu công vãng lai
          </button>
        </form>
      )}

      {/* Active Working Crew */}
      {activeLogs.length > 0 && (
        <div className="bg-white rounded-md border border-slate-200">
          <div className="px-4 py-3 border-b border-slate-200 text-xs font-semibold text-slate-800">
            Ca đang hoạt động ({activeLogs.length})
          </div>
          <div className="divide-y divide-slate-100">
            {activeLogs.map((log) => {
              const over14h = getElapsedHours(log.check_in) > 14;
              return (
                <div
                  key={log.id}
                  className="px-4 py-3 flex items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-medium text-slate-900 flex items-center gap-2">
                      <span>{log.employee_name}</span>
                      {over14h && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-red-300 text-red-700 text-[10px] font-semibold">
                          Quá 14h (Kiểm tra quên ra ca)
                        </span>
                      )}
                    </div>
                    <div className="text-slate-500 mt-0.5">
                      {log.event_name || 'Lên kho'} • Vào lúc {formatShortDateTime(log.check_in)} (
                      {getElapsedText(log.check_in)})
                    </div>
                  </div>
                  {(isAdminUser || log.employee_id === currentUser.id) && (
                    <button
                      onClick={() => handleCheckOut(log.id)}
                      className="px-3 py-1 rounded border border-slate-300 hover:bg-slate-50 font-medium text-slate-700 cursor-pointer"
                    >
                      Kết thúc ca
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Personal Shift History for Non-Admin Staff */}
      {!isAdminUser && (
        <div className="bg-white rounded-md border border-slate-200">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-800">
              Lịch sử ca làm của bạn ({myCompletedLogs.length} ca — {myTotalHours}h)
            </span>
            <span className="font-semibold text-[#267396]">
              Tổng cộng: {formatVND(myTotalEarned)}
            </span>
          </div>
          {myCompletedLogs.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              Chưa có ca làm việc nào hoàn thành.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {myCompletedLogs.map((l) => (
                <div key={l.id} className="px-4 py-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-slate-900">
                      {l.event_name || 'Lên kho'} — {WORK_TYPE_LABELS[l.work_type]}
                    </div>
                    <div className="text-slate-500 mt-0.5">
                      {formatShortDateTime(l.check_in)} → {formatShortDateTime(l.check_out)} • Ngày{' '}
                      {l.day_hours}h / Đêm {l.night_hours}h
                      {l.expense_amount > 0 &&
                        ` • Chi hộ +${formatVND(l.expense_amount)} (${l.expense_note})`}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-semibold text-slate-900">{formatVND(l.total_pay)}</div>
                    <div className="text-[11px] text-slate-500">
                      {l.payment_status === 'paid'
                        ? 'Đã nhận tiền'
                        : l.status === 'approved'
                        ? 'Đã duyệt'
                        : 'Chờ duyệt'}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
