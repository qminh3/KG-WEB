import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { Check, Download, Edit3, Phone, Plus, Settings2, Trash2, X } from 'lucide-react';
import {
  AttendanceLog,
  AuthUser,
  CompanySettings,
  DecorEvent,
  Employee,
  EmployeeRole,
  SalaryAdvance,
  WorkType,
} from '../types';
import { apiFetch } from '../api';
import {
  exportCsvExcel,
  formatDateTime,
  formatShortDateTime,
  formatVND,
  ROLE_BADGE_COLORS,
  ROLE_LABELS,
  WORK_TYPE_LABELS,
} from '../utils/format';
import { parseExpenseText } from '../utils/timesheetParser';

interface Props {
  currentUser: AuthUser;
  logs: AttendanceLog[];
  employees: Employee[];
  events: DecorEvent[];
  settings: CompanySettings;
  onRefresh: () => void;
}

export const PayrollAndStaffTab: React.FC<Props> = ({
  currentUser,
  logs,
  employees,
  events,
  settings,
  onRefresh,
}) => {
  const isDirectorUser = currentUser.role === 'director';

  const [subTab, setSubTab] = useState<'logs' | 'summary' | 'staff' | 'oncall'>('logs');
  const [filterEmpId, setFilterEmpId] = useState<string>('all');
  const [filterEventId, setFilterEventId] = useState<string>('all');
  const [filterPayment, setFilterPayment] = useState<string>('all');
  const [filterMonth, setFilterMonth] = useState<string>('');
  const [showInactiveStaff, setShowInactiveStaff] = useState<boolean>(false);

  const [editingLog, setEditingLog] = useState<AttendanceLog | null>(null);
  const [empModalOpen, setEmpModalOpen] = useState(false);
  const [editingEmp, setEditingEmp] = useState<Partial<Employee> | null>(null);

  const [rateConfigOpen, setRateConfigOpen] = useState(false);
  const [cfgForm, setCfgForm] = useState<CompanySettings>(settings);

  // Salary Advances state
  const [advances, setAdvances] = useState<SalaryAdvance[]>([]);
  const [advEmpId, setAdvEmpId] = useState<number>(0);
  const [advAmount, setAdvAmount] = useState<string>('');
  const [advDate, setAdvDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [advNote, setAdvNote] = useState<string>('');

  const loadAdvances = useCallback(async () => {
    try {
      const rows = await apiFetch<SalaryAdvance[]>('/api/salary-advances');
      setAdvances(rows);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadAdvances();
  }, [loadAdvances, logs.length]);

  useEffect(() => {
    const eligible = employees.filter((e) => e.active && e.role !== 'director');
    if (!advEmpId && eligible.length > 0) {
      setAdvEmpId(eligible[0].id);
    }
  }, [employees, advEmpId]);

  const filteredLogs = useMemo(() => {
    return logs.filter((l) => {
      if (filterMonth && !l.check_in.startsWith(filterMonth)) return false;
      if (filterEmpId === 'casual' && l.is_casual !== 1) return false;
      if (
        filterEmpId !== 'all' &&
        filterEmpId !== 'casual' &&
        l.employee_id !== Number(filterEmpId)
      )
        return false;
      if (filterEventId === 'workshop' && l.event_id !== null) return false;
      if (
        filterEventId !== 'all' &&
        filterEventId !== 'workshop' &&
        l.event_id !== Number(filterEventId)
      )
        return false;
      if (filterPayment === 'unpaid' && l.payment_status === 'paid') return false;
      if (filterPayment === 'paid' && l.payment_status !== 'paid') return false;
      if (filterPayment === 'pending_approval' && l.status !== 'pending') return false;
      return true;
    });
  }, [logs, filterMonth, filterEmpId, filterEventId, filterPayment]);

  const completedFilteredLogs = filteredLogs.filter((l) => l.status !== 'working');

  const totals = useMemo(() => {
    return completedFilteredLogs.reduce(
      (acc, l) => {
        const exp = Number(l.expense_amount || 0);
        const tot = Number(l.total_pay || 0);
        const wage = Math.max(0, tot - exp);
        acc.dayHours += Number(l.day_hours || 0);
        acc.nightHours += Number(l.night_hours || 0);
        acc.totalHours += Number(l.total_hours || 0);
        acc.wagePay += wage;
        acc.expensePay += exp;
        acc.totalPay += tot;
        if (l.payment_status === 'paid') {
          acc.paidAmount += tot;
        } else {
          acc.unpaidAmount += Math.max(0, tot - Number(l.advance_amount || 0));
        }
        return acc;
      },
      {
        dayHours: 0,
        nightHours: 0,
        totalHours: 0,
        wagePay: 0,
        expensePay: 0,
        totalPay: 0,
        paidAmount: 0,
        unpaidAmount: 0,
      }
    );
  }, [completedFilteredLogs]);

  // Unified Payroll Settlement (Includes Part-time + On-call Pool + Grouped 1-day Walk-ins + Advances!)
  const staffPayrollSummary = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        code: string;
        name: string;
        phone: string;
        bank_info: string;
        roleLabel: string;
        isWalkIn: boolean;
        shifts: number;
        dayHours: number;
        nightHours: number;
        totalHours: number;
        wagePay: number;
        expensePay: number;
        totalPay: number;
        paidOrAdvanced: number;
        remainingToPay: number;
      }
    >();

    for (const emp of employees) {
      if (emp.role === 'director') continue;
      map.set(`emp_${emp.id}`, {
        key: `emp_${emp.id}`,
        code: emp.code,
        name: emp.name,
        phone: emp.phone,
        bank_info: emp.bank_info || '',
        roleLabel: ROLE_LABELS[emp.role],
        isWalkIn: false,
        shifts: 0,
        dayHours: 0,
        nightHours: 0,
        totalHours: 0,
        wagePay: 0,
        expensePay: 0,
        totalPay: 0,
        paidAlready: 0,
        paidOrAdvanced: 0,
        remainingToPay: 0,
      } as any);
    }

    // Apply unsettled salary advances in matching month
    for (const adv of advances) {
      if (adv.is_settled) continue;
      if (filterMonth && !adv.advance_date.startsWith(filterMonth)) continue;
      const item = map.get(`emp_${adv.employee_id}`);
      if (item) {
        item.paidOrAdvanced += Number(adv.amount || 0);
      }
    }

    for (const log of logs) {
      if (log.status === 'working') continue;
      if (filterMonth && !log.check_in.startsWith(filterMonth)) continue;

      let key = '';
      if (log.employee_id && !log.is_casual) {
        key = `emp_${log.employee_id}`;
      } else {
        const cleanName = (log.casual_name || log.employee_name || 'Vãng lai lẻ').trim();
        key = `casual_${cleanName.toLowerCase()}`;
        if (!map.has(key)) {
          map.set(key, {
            key,
            code: 'VÃNG LAI',
            name: cleanName,
            phone: '',
            bank_info: log.casual_pay_info || '',
            roleLabel: 'Khách vãng lai 1 ngày',
            isWalkIn: true,
            shifts: 0,
            dayHours: 0,
            nightHours: 0,
            totalHours: 0,
            wagePay: 0,
            expensePay: 0,
            totalPay: 0,
            paidOrAdvanced: 0,
            remainingToPay: 0,
          });
        }
      }

      const item = map.get(key);
      if (!item) continue;

      const tot = Number(log.total_pay || 0);
      const exp = Number(log.expense_amount || 0);
      const wage = Math.max(0, tot - exp);
      const shiftAdv = Number(log.advance_amount || 0);

      item.shifts += 1;
      item.dayHours += Number(log.day_hours || 0);
      item.nightHours += Number(log.night_hours || 0);
      item.totalHours += Number(log.total_hours || 0);
      item.wagePay += wage;
      item.expensePay += exp;
      item.totalPay += tot;

      if (log.payment_status === 'paid') {
        item.paidOrAdvanced += tot;
      } else if (shiftAdv > 0) {
        item.paidOrAdvanced += shiftAdv;
      }
    }

    const list = Array.from(map.values()).map((it) => ({
      ...it,
      remainingToPay: Math.max(0, it.totalPay - it.paidOrAdvanced),
    }));

    return list.filter((x) => x.shifts > 0 || x.paidOrAdvanced > 0);
  }, [employees, logs, advances, filterMonth]);

  const handleAddAdvance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!advEmpId || !advAmount) return;
    await apiFetch('/api/salary-advances', {
      method: 'POST',
      body: JSON.stringify({
        employee_id: advEmpId,
        amount: Number(advAmount),
        advance_date: advDate,
        note: advNote,
      }),
    });
    setAdvAmount('');
    setAdvNote('');
    await loadAdvances();
    onRefresh();
  };

  const handleToggleAdvanceSettled = async (id: number) => {
    await apiFetch(`/api/salary-advances/${id}/toggle-settled`, { method: 'POST' });
    await loadAdvances();
    onRefresh();
  };

  const handleDeleteAdvance = async (id: number) => {
    await apiFetch(`/api/salary-advances/${id}`, { method: 'DELETE' });
    await loadAdvances();
    onRefresh();
  };

  const handleApproveSingle = async (log: AttendanceLog) => {
    await apiFetch(`/api/attendance/${log.id}`, {
      method: 'PUT',
      body: JSON.stringify({ ...log, status: 'approved' }),
    });
    onRefresh();
  };

  const handleTogglePayment = async (logId: number) => {
    await apiFetch(`/api/attendance/${logId}/toggle-payment`, { method: 'POST' });
    onRefresh();
  };

  const handleApproveAllPending = async () => {
    await apiFetch('/api/attendance/approve-all', {
      method: 'POST',
      body: JSON.stringify({ month: filterMonth || undefined }),
    });
    onRefresh();
  };

  const handleDeleteLog = async (id: number) => {
    await apiFetch(`/api/attendance/${id}`, { method: 'DELETE' });
    onRefresh();
  };

  const handleSaveEditedLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLog) return;
    await apiFetch(`/api/attendance/${editingLog.id}`, {
      method: 'PUT',
      body: JSON.stringify(editingLog),
    });
    setEditingLog(null);
    onRefresh();
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(cfgForm),
    });
    setRateConfigOpen(false);
    onRefresh();
  };

  const openNewEmpModal = (isTemp24h = false, isOnCall = false) => {
    setEditingEmp({
      code: '',
      name: '',
      phone: '',
      bank_info: '',
      role: isOnCall || isTemp24h ? 'freelancer' : 'parttime',
      specialty: isOnCall ? 'Kêu thêm khi thiếu người' : '',
      use_custom_rate: 0,
      custom_day_rate: settings.default_day_rate,
      custom_night_rate: settings.default_night_rate,
      new_pin: '1234',
      temp_24h: isTemp24h,
      active: 1,
      note: '',
    });
    setEmpModalOpen(true);
  };

  const handleToggleEmpActive = async (emp: Employee, reactivate24h = false) => {
    await apiFetch(`/api/employees/${emp.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        ...emp,
        active: emp.active === 1 ? 0 : 1,
        temp_24h: reactivate24h ? true : undefined,
      }),
    });
    onRefresh();
  };

  const handleSaveEmp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEmp?.name) return;
    if (editingEmp.id) {
      await apiFetch(`/api/employees/${editingEmp.id}`, {
        method: 'PUT',
        body: JSON.stringify(editingEmp),
      });
    } else {
      await apiFetch('/api/employees', {
        method: 'POST',
        body: JSON.stringify(editingEmp),
      });
    }
    setEmpModalOpen(false);
    setEditingEmp(null);
    onRefresh();
  };

  const handleExportLogsCsv = () => {
    exportCsvExcel(
      `Bang_Cong_${filterMonth || 'Tat_Ca'}.csv`,
      [
        'Mã NV',
        'Họ tên',
        'Nơi làm',
        'Hạng mục',
        'Bắt đầu',
        'Kết thúc',
        'Giờ Ngày',
        'Giờ Đêm',
        'Tiền công giờ',
        'Chi hộ / Tiền cơm',
        'Diễn giải chi hộ',
        'Tổng cộng',
        'Thanh toán',
      ],
      completedFilteredLogs.map((l) => {
        const exp = Number(l.expense_amount || 0);
        const tot = Number(l.total_pay || 0);
        return [
          l.employee_code || '',
          l.employee_name || '',
          l.event_name || 'Lên kho',
          WORK_TYPE_LABELS[l.work_type],
          l.check_in,
          l.check_out || '',
          l.day_hours,
          l.night_hours,
          Math.max(0, tot - exp),
          exp,
          l.expense_note || '',
          tot,
          l.payment_status === 'paid' ? 'Đã trả liền' : 'Chờ quyết toán',
        ];
      })
    );
  };

  const handleExportSummaryCsv = () => {
    exportCsvExcel(
      `Quyet_Toan_Luong_${filterMonth || 'Tat_Ca'}.csv`,
      [
        'Mã NV',
        'Họ tên',
        'SĐT',
        'Ngân hàng',
        'Vai trò',
        'Số ca',
        'Giờ Ngày',
        'Giờ Đêm',
        'Tiền Công Giờ',
        'Chi Hộ Hoàn Lại',
        'Tổng Phát Sinh',
        'Đã Ứng / Đã Trả Nóng',
        'Còn Thực Nhận',
      ],
      staffPayrollSummary.map((s) => [
        s.code,
        s.name,
        s.phone,
        s.bank_info,
        s.roleLabel,
        s.shifts,
        Math.round(s.dayHours * 100) / 100,
        Math.round(s.nightHours * 100) / 100,
        s.wagePay,
        s.expensePay,
        s.totalPay,
        s.paidOrAdvanced,
        s.remainingToPay,
      ])
    );
  };

  const pendingCount = filteredLogs.filter((l) => l.status === 'pending').length;
  const regularEmployees = employees.filter((e) => e.role !== 'freelancer');
  const onCallEmployees = employees.filter((e) => e.role === 'freelancer');
  const displayedRegular = showInactiveStaff
    ? regularEmployees
    : regularEmployees.filter((e) => e.active === 1);

  return (
    <div className="space-y-5">
      {/* Minimalist Underline Sub-navigation */}
      <div className="border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-6 text-sm">
          <button
            onClick={() => setSubTab('logs')}
            className={`pb-2.5 font-medium border-b-2 -mb-px cursor-pointer ${
              subTab === 'logs'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Bảng công chi tiết {pendingCount > 0 && `(${pendingCount} chờ duyệt)`}
          </button>

          <button
            onClick={() => setSubTab('summary')}
            className={`pb-2.5 font-medium border-b-2 -mb-px cursor-pointer ${
              subTab === 'summary'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Quyết toán lương & Tạm ứng ({staffPayrollSummary.length})
          </button>

          <button
            onClick={() => setSubTab('staff')}
            className={`pb-2.5 font-medium border-b-2 -mb-px cursor-pointer ${
              subTab === 'staff'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Nhân sự Part-time ({regularEmployees.filter((e) => e.active === 1).length})
          </button>

          <button
            onClick={() => setSubTab('oncall')}
            className={`pb-2.5 font-medium border-b-2 -mb-px cursor-pointer ${
              subTab === 'oncall'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Sổ Vãng lai kêu thêm ({onCallEmployees.filter((e) => e.active === 1).length})
          </button>
        </div>

        {isDirectorUser ? (
          <button
            onClick={() => {
              setCfgForm(settings);
              setRateConfigOpen(!rateConfigOpen);
            }}
            className="mb-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
          >
            <Settings2 className="w-3.5 h-3.5 text-[#267396]" />
            <span>
              Giá chuẩn: Ngày {formatVND(settings.default_day_rate)}/h • Đêm{' '}
              {formatVND(settings.default_night_rate)}/h
            </span>
          </button>
        ) : (
          <div className="mb-2 text-xs text-slate-500">
            Ngày {formatVND(settings.default_day_rate)}/h • Đêm{' '}
            {formatVND(settings.default_night_rate)}/h
          </div>
        )}
      </div>

      {/* Director Global Rate Settings */}
      {isDirectorUser && rateConfigOpen && (
        <form
          onSubmit={handleSaveSettings}
          className="bg-white border border-slate-200 rounded-md p-4 space-y-4"
        >
          <div className="text-sm font-semibold text-slate-900">
            Cấu hình khung giờ & đơn giá mặc định toàn công ty
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
            <div>
              <label className="block text-xs text-slate-600 mb-1">Tên thương hiệu</label>
              <input
                type="text"
                value={cfgForm.company_name}
                onChange={(e) => setCfgForm({ ...cfgForm, company_name: e.target.value })}
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Bắt đầu Giờ Ngày</label>
              <input
                type="time"
                value={cfgForm.day_start}
                onChange={(e) => setCfgForm({ ...cfgForm, day_start: e.target.value })}
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Bắt đầu Giờ Đêm</label>
              <input
                type="time"
                value={cfgForm.night_start}
                onChange={(e) => setCfgForm({ ...cfgForm, night_start: e.target.value })}
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Giá Ngày (đ/h)</label>
              <input
                type="number"
                step={1000}
                value={cfgForm.default_day_rate}
                onChange={(e) =>
                  setCfgForm({ ...cfgForm, default_day_rate: Number(e.target.value) })
                }
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm font-medium"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Giá Đêm (đ/h)</label>
              <input
                type="number"
                step={1000}
                value={cfgForm.default_night_rate}
                onChange={(e) =>
                  setCfgForm({ ...cfgForm, default_night_rate: Number(e.target.value) })
                }
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-sm font-medium"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={cfgForm.show_demo_login === 1}
                onChange={(e) =>
                  setCfgForm({ ...cfgForm, show_demo_login: e.target.checked ? 1 : 0 })
                }
                className="accent-[#267396]"
              />
              Hiện danh sách tài khoản mẫu ngoài trang Đăng nhập
            </label>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setRateConfigOpen(false)}
                className="px-3 py-1.5 rounded border border-slate-300 text-xs font-medium cursor-pointer"
              >
                Đóng
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded bg-[#267396] text-white text-xs font-medium cursor-pointer"
              >
                Lưu cấu hình
              </button>
            </div>
          </div>
        </form>
      )}

      {/* ---------------- SUB-TAB 1: DETAILED ATTENDANCE LOGS ---------------- */}
      {subTab === 'logs' && (
        <div className="space-y-4">
          <div className="bg-white rounded-md border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1">
                <input
                  type="month"
                  value={filterMonth}
                  onChange={(e) => setFilterMonth(e.target.value)}
                  className="rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                />
                {filterMonth && (
                  <button
                    type="button"
                    onClick={() => setFilterMonth('')}
                    className="px-2 py-1.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-600 cursor-pointer"
                  >
                    Tất cả tháng
                  </button>
                )}
              </div>

              <select
                value={filterEmpId}
                onChange={(e) => setFilterEmpId(e.target.value)}
                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="all">Tất cả nhân sự</option>
                <option value="casual">Chỉ khách vãng lai lẻ</option>
                {employees
                  .filter((e) => e.role !== 'director')
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      [{e.code}] {e.name}
                    </option>
                  ))}
              </select>

              <select
                value={filterEventId}
                onChange={(e) => setFilterEventId(e.target.value)}
                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="all">Mọi nơi làm việc</option>
                <option value="workshop">Chỉ Lên kho</option>
                {events.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.name}
                  </option>
                ))}
              </select>

              <select
                value={filterPayment}
                onChange={(e) => setFilterPayment(e.target.value)}
                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="all">Mọi trạng thái</option>
                <option value="pending_approval">Chờ duyệt công</option>
                <option value="unpaid">Chưa thanh toán</option>
                <option value="paid">Đã trả liền</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              {pendingCount > 0 && (
                <button
                  onClick={handleApproveAllPending}
                  className="px-3 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  Duyệt tất cả ({pendingCount})
                </button>
              )}
              <button
                onClick={handleExportLogsCsv}
                className="px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Xuất CSV
              </button>
            </div>
          </div>

          {/* Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white rounded-md border border-slate-200 p-3.5">
              <div className="text-xs text-slate-500">Tổng giờ (Ngày / Đêm)</div>
              <div className="text-base font-semibold text-slate-900 mt-1">
                {Math.round(totals.totalHours * 100) / 100}h{' '}
                <span className="text-xs font-normal text-slate-500">
                  ({Math.round(totals.dayHours * 100) / 100}h /{' '}
                  {Math.round(totals.nightHours * 100) / 100}h)
                </span>
              </div>
            </div>
            <div className="bg-white rounded-md border border-slate-200 p-3.5">
              <div className="text-xs text-slate-500">Tiền công giờ</div>
              <div className="text-base font-semibold text-slate-900 mt-1">
                {formatVND(totals.wagePay)}
              </div>
            </div>
            <div className="bg-white rounded-md border border-slate-200 p-3.5">
              <div className="text-xs text-slate-500">Chi hộ / Tiền cơm hoàn lại</div>
              <div className="text-base font-semibold text-[#267396] mt-1">
                +{formatVND(totals.expensePay)}
              </div>
            </div>
            <div className="bg-white rounded-md border border-slate-200 p-3.5">
              <div className="text-xs text-slate-500">Còn chờ thanh toán</div>
              <div className="text-base font-semibold text-slate-900 mt-1">
                {formatVND(totals.unpaidAmount)}
              </div>
            </div>
          </div>

          {/* Logs Table */}
          <div className="bg-white rounded-md border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Nhân sự</th>
                    <th className="py-2.5 px-3 font-medium">Nơi / Hạng mục</th>
                    <th className="py-2.5 px-3 font-medium">Bắt đầu → Kết thúc</th>
                    <th className="py-2.5 px-3 font-medium text-center">Ngày / Đêm</th>
                    <th className="py-2.5 px-3 font-medium text-right">Chi hộ / Cơm</th>
                    <th className="py-2.5 px-3 font-medium text-right">Tổng cộng</th>
                    <th className="py-2.5 px-3 font-medium text-center">Thanh toán</th>
                    <th className="py-2.5 px-3 font-medium text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredLogs.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-400">
                        Không có bản ghi chấm công nào khớp bộ lọc.
                      </td>
                    </tr>
                  ) : (
                    filteredLogs.map((l) => (
                      <tr key={l.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900">{l.employee_name}</div>
                          <div className="text-[11px] text-slate-400 font-mono">
                            {l.employee_code}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-800">
                            {l.event_name || 'Lên kho'}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {WORK_TYPE_LABELS[l.work_type]}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">
                          <div>{formatDateTime(l.check_in)}</div>
                          <div>
                            {l.check_out ? (
                              `→ ${formatDateTime(l.check_out)}`
                            ) : (
                              <span className="text-[#267396] font-semibold">Đang trong ca...</span>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-center text-slate-700">
                          {l.status === 'working' ? (
                            '—'
                          ) : (
                            <span>
                              {l.day_hours}h / <strong>{l.night_hours}h</strong>
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {l.expense_amount > 0 ? (
                            <div>
                              <div className="font-semibold text-[#267396]">
                                +{formatVND(l.expense_amount)}
                              </div>
                              {l.expense_note && (
                                <div className="text-[11px] text-slate-500 max-w-[160px] truncate ml-auto">
                                  {l.expense_note}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold text-slate-900">
                          {l.status === 'working' ? '—' : formatVND(l.total_pay)}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          {l.status !== 'working' && (
                            <button
                              onClick={() => handleTogglePayment(l.id)}
                              className={`px-2 py-0.5 rounded text-[11px] font-medium border cursor-pointer ${
                                l.payment_status === 'paid'
                                  ? 'bg-slate-800 text-white border-slate-800'
                                  : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              {l.payment_status === 'paid' ? 'Đã trả liền' : 'Chờ lương kỳ'}
                            </button>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            {l.status === 'pending' && (
                              <button
                                onClick={() => handleApproveSingle(l)}
                                title="Duyệt ca"
                                className="px-2 py-1 rounded bg-[#f0f7fa] text-[#267396] hover:bg-[#e1eff5] font-semibold cursor-pointer"
                              >
                                Duyệt
                              </button>
                            )}
                            <button
                              onClick={() => setEditingLog({ ...l })}
                              title="Chỉnh sửa giờ / đơn giá / chi hộ"
                              className="p-1.5 rounded hover:bg-slate-100 text-slate-600 cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleDeleteLog(l.id)}
                              title="Xóa"
                              className="p-1.5 rounded hover:bg-slate-100 text-slate-400 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ---------------- SUB-TAB 2: MONTH SETTLEMENT & ADVANCES ---------------- */}
      {subTab === 'summary' && (
        <div className="space-y-5">
          <div className="bg-white rounded-md border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-700">Kỳ quyết toán:</span>
              <input
                type="month"
                value={filterMonth}
                onChange={(e) => setFilterMonth(e.target.value)}
                className="rounded border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              {filterMonth && (
                <button
                  type="button"
                  onClick={() => setFilterMonth('')}
                  className="px-2.5 py-1.5 rounded border border-slate-200 bg-slate-50 text-xs text-slate-600 cursor-pointer"
                >
                  Tất cả các tháng
                </button>
              )}
            </div>

            <button
              onClick={handleExportSummaryCsv}
              className="px-3.5 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Xuất Bảng Quyết Toán (CSV/Excel)
            </button>
          </div>

          {/* Unified Settlement Table (Part-time + On-call Pool + Grouped Walk-ins) */}
          <div className="bg-white rounded-md border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Nhân sự / Vãng lai</th>
                    <th className="py-2.5 px-3 font-medium">Ngân hàng / Liên hệ</th>
                    <th className="py-2.5 px-3 font-medium text-center">Số ca</th>
                    <th className="py-2.5 px-3 font-medium text-center">Ngày / Đêm</th>
                    <th className="py-2.5 px-3 font-medium text-right">Tiền công giờ</th>
                    <th className="py-2.5 px-3 font-medium text-right">Chi hộ / Cơm (+)</th>
                    <th className="py-2.5 px-3 font-medium text-right">Đã ứng / Trả liền (-)</th>
                    <th className="py-2.5 px-3 font-medium text-right">Còn Thực Nhận</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {staffPayrollSummary.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-400">
                        Chưa có dữ liệu công hoặc tạm ứng trong kỳ này.
                      </td>
                    </tr>
                  ) : (
                    staffPayrollSummary.map((s) => (
                      <tr key={s.key} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-slate-900">{s.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {s.code} • {s.roleLabel}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">
                          <div>{s.bank_info || '—'}</div>
                          {s.phone && <div className="text-[11px] text-slate-400">{s.phone}</div>}
                        </td>
                        <td className="py-2.5 px-3 text-center font-medium">{s.shifts}</td>
                        <td className="py-2.5 px-3 text-center">
                          {Math.round(s.dayHours * 100) / 100}h /{' '}
                          <strong>{Math.round(s.nightHours * 100) / 100}h</strong>
                        </td>
                        <td className="py-2.5 px-3 text-right">{formatVND(s.wagePay)}</td>
                        <td className="py-2.5 px-3 text-right text-[#267396] font-medium">
                          {s.expensePay > 0 ? `+${formatVND(s.expensePay)}` : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right text-slate-600">
                          {s.paidOrAdvanced > 0 ? `-${formatVND(s.paidOrAdvanced)}` : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold text-sm text-[#267396]">
                          {formatVND(s.remainingToPay)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Salary Advances Panel (Ghi nhận Tạm ứng lương giữa kỳ) */}
          <div className="bg-white rounded-md border border-slate-200 p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Sổ Tạm Ứng Lương Giữa Kỳ (Tự động trừ vào cột Đã ứng khi quyết toán)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Dùng khi nhân viên Part-time hoặc Vãng lai xin ứng trước tiền mặt / chuyển khoản giữa tháng.
              </p>
            </div>

            <form
              onSubmit={handleAddAdvance}
              className="p-3.5 rounded bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end"
            >
              <div className="sm:col-span-4">
                <label className="block text-xs font-medium text-slate-700 mb-1">Nhân sự ứng</label>
                <select
                  value={advEmpId}
                  onChange={(e) => setAdvEmpId(Number(e.target.value))}
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  {employees
                    .filter((e) => e.active && e.role !== 'director')
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        [{e.code}] {e.name}
                      </option>
                    ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Số tiền ứng (VNĐ)
                </label>
                <input
                  type="number"
                  step={50000}
                  required
                  placeholder="VD: 500000"
                  value={advAmount}
                  onChange={(e) => setAdvAmount(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Ngày ứng</label>
                <input
                  type="date"
                  value={advDate}
                  onChange={(e) => setAdvDate(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Ghi chú</label>
                <input
                  type="text"
                  placeholder="VD: Ứng tiền xăng..."
                  value={advNote}
                  onChange={(e) => setAdvNote(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="submit"
                  className="w-full py-1.5 px-3 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold cursor-pointer"
                >
                  + Ghi tạm ứng
                </button>
              </div>
            </form>

            {advances.length > 0 && (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded text-xs">
                {advances.map((a) => (
                  <div
                    key={a.id}
                    className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div>
                      <span className="font-semibold text-slate-900">{a.employee_name}</span>{' '}
                      <span className="text-slate-400">({a.advance_date})</span>
                      {a.note && <span className="text-slate-600"> — {a.note}</span>}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-900">{formatVND(a.amount)}</span>
                      <button
                        onClick={() => handleToggleAdvanceSettled(a.id)}
                        className={`px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                          a.is_settled
                            ? 'bg-slate-100 text-slate-500 border-slate-200'
                            : 'bg-[#f0f7fa] text-[#267396] border-[#267396]/30 font-medium'
                        }`}
                      >
                        {a.is_settled ? 'Đã tất toán xong' : 'Đang chờ cấn trừ lương'}
                      </button>
                      <button
                        onClick={() => handleDeleteAdvance(a.id)}
                        className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ---------------- SUB-TAB 3: REGULAR PART-TIME & STAFF ---------------- */}
      {subTab === 'staff' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={showInactiveStaff}
                onChange={(e) => setShowInactiveStaff(e.target.checked)}
                className="accent-[#267396]"
              />
              Hiện cả tài khoản đã khóa
            </label>

            <button
              onClick={() => openNewEmpModal(false, false)}
              className="px-3.5 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Thêm nhân sự mới
            </button>
          </div>

          <div className="bg-white rounded-md border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Mã</th>
                    <th className="py-2.5 px-3 font-medium">Họ tên & Chuyên môn</th>
                    <th className="py-2.5 px-3 font-medium">Vai trò</th>
                    <th className="py-2.5 px-3 font-medium">SĐT / Ngân hàng</th>
                    <th className="py-2.5 px-3 font-medium text-right">Đơn giá Ngày / Đêm</th>
                    <th className="py-2.5 px-3 font-medium text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayedRegular.map((emp) => (
                    <tr key={emp.id} className={!emp.active ? 'opacity-50 bg-slate-50' : ''}>
                      <td className="py-2.5 px-3 font-mono font-semibold text-slate-700">
                        {emp.code}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-900">{emp.name}</div>
                        <div className="text-[11px] text-slate-500">{emp.specialty}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                            ROLE_BADGE_COLORS[emp.role]
                          }`}
                        >
                          {ROLE_LABELS[emp.role]}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-slate-600">
                        <div>{emp.phone || '—'}</div>
                        {emp.bank_info && (
                          <div className="text-[11px] text-slate-400">{emp.bank_info}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-medium text-slate-800">
                        {emp.role === 'director' ? (
                          '—'
                        ) : (
                          <>
                            {formatVND(emp.effective_day_rate)} /{' '}
                            <strong>{formatVND(emp.effective_night_rate)}</strong>
                          </>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => {
                              setEditingEmp({ ...emp, new_pin: '' });
                              setEmpModalOpen(true);
                            }}
                            className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 text-slate-700 cursor-pointer"
                          >
                            Sửa
                          </button>
                          {emp.role !== 'director' && (
                            <button
                              onClick={() => handleToggleEmpActive(emp)}
                              className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 text-slate-600 cursor-pointer"
                            >
                              {emp.active ? 'Khóa' : 'Mở lại'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ---------------- SUB-TAB 4: ON-CALL CASUAL POOL ---------------- */}
      {subTab === 'oncall' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-500">
              Danh bạ thợ thời vụ / bốc xếp / cắm hoa quen thuộc để gọi ngay khi thiếu người. Có thể cấp PIN tạm tự khóa sau 24h.
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => openNewEmpModal(true, true)}
                className="px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
              >
                + Cấp PIN tạm 24h (làm 1 ngày)
              </button>
              <button
                onClick={() => openNewEmpModal(false, true)}
                className="px-3.5 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Thêm vào Sổ Vãng lai
              </button>
            </div>
          </div>

          <div className="bg-white rounded-md border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Mã</th>
                    <th className="py-2.5 px-3 font-medium">Họ tên & Sở trường</th>
                    <th className="py-2.5 px-3 font-medium">Liên hệ & Ngân hàng</th>
                    <th className="py-2.5 px-3 font-medium text-right">Giá Ngày / Đêm</th>
                    <th className="py-2.5 px-3 font-medium">Ghi chú lịch rảnh</th>
                    <th className="py-2.5 px-3 font-medium text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {onCallEmployees.map((emp) => (
                    <tr key={emp.id} className={!emp.active ? 'opacity-55 bg-slate-50' : ''}>
                      <td className="py-2.5 px-3 font-mono font-semibold text-slate-700">
                        {emp.code}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-900">{emp.name}</div>
                        <div className="text-[11px] text-[#267396]">{emp.specialty}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        {emp.phone && (
                          <a
                            href={`tel:${emp.phone}`}
                            className="inline-flex items-center gap-1 font-medium text-slate-800 hover:text-[#267396]"
                          >
                            <Phone className="w-3 h-3" />
                            {emp.phone}
                          </a>
                        )}
                        {emp.bank_info && (
                          <div className="text-[11px] text-slate-500">{emp.bank_info}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-medium">
                        {formatVND(emp.effective_day_rate)} /{' '}
                        <strong>{formatVND(emp.effective_night_rate)}</strong>
                      </td>
                      <td className="py-2.5 px-3 text-slate-500 max-w-[220px]">{emp.note || '—'}</td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => {
                              setEditingEmp({ ...emp, new_pin: '' });
                              setEmpModalOpen(true);
                            }}
                            className="px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
                          >
                            Sửa
                          </button>
                          <button
                            onClick={() => handleToggleEmpActive(emp, !emp.active)}
                            className="px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
                          >
                            {emp.active ? 'Tạm khóa' : 'Mở 24h'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ---------------- MODAL: EDIT ATTENDANCE LOG ---------------- */}
      {editingLog && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveEditedLog}
            className="bg-white rounded-md border border-slate-200 max-w-lg w-full p-5 space-y-4 shadow-lg max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Chỉnh sửa ca làm — {editingLog.employee_name}
              </h3>
              <button
                type="button"
                onClick={() => setEditingLog(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Giờ Bắt đầu</label>
                <input
                  type="datetime-local"
                  value={(editingLog.check_in || '').slice(0, 16)}
                  onChange={(e) => setEditingLog({ ...editingLog, check_in: e.target.value })}
                  className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Giờ Kết thúc</label>
                <input
                  type="datetime-local"
                  value={(editingLog.check_out || '').slice(0, 16)}
                  onChange={(e) => setEditingLog({ ...editingLog, check_out: e.target.value })}
                  className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Giá Ngày/h</label>
                <input
                  type="number"
                  step={1000}
                  value={editingLog.applied_day_rate}
                  onChange={(e) =>
                    setEditingLog({ ...editingLog, applied_day_rate: Number(e.target.value) })
                  }
                  className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Giá Đêm/h</label>
                <input
                  type="number"
                  step={1000}
                  value={editingLog.applied_night_rate}
                  onChange={(e) =>
                    setEditingLog({ ...editingLog, applied_night_rate: Number(e.target.value) })
                  }
                  className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Phụ cấp Show
                </label>
                <input
                  type="number"
                  step={10000}
                  value={editingLog.allowance}
                  onChange={(e) =>
                    setEditingLog({ ...editingLog, allowance: Number(e.target.value) })
                  }
                  className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            {/* Expense / Reimbursement Editor */}
            <div className="p-3 rounded bg-slate-50 border border-slate-200 space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Diễn giải chi hộ / tiền cơm (gõ để tự tính)
                  </label>
                  <input
                    type="text"
                    placeholder="VD: bịch rác 200k + tiền cơm 285k"
                    value={editingLog.expense_note || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      const parsed = parseExpenseText(val);
                      setEditingLog({
                        ...editingLog,
                        expense_note: val,
                        expense_amount:
                          parsed.amount > 0 ? parsed.amount : editingLog.expense_amount,
                      });
                    }}
                    className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Tiền chi hộ (VNĐ)
                  </label>
                  <input
                    type="number"
                    step={5000}
                    value={editingLog.expense_amount || 0}
                    onChange={(e) =>
                      setEditingLog({
                        ...editingLog,
                        expense_amount: Number(e.target.value),
                      })
                    }
                    className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-[#267396]"
                  />
                </div>
              </div>
            </div>

            {/* Manual Override */}
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editingLog.is_manual_override === 1}
                  onChange={(e) =>
                    setEditingLog({
                      ...editingLog,
                      is_manual_override: e.target.checked ? 1 : 0,
                    })
                  }
                  className="accent-[#267396]"
                />
                Chốt cứng mức lương khoán ca (bỏ qua công thức nhân giờ)
              </label>

              {editingLog.is_manual_override === 1 && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Tiền công khoán ca (VNĐ, chưa gồm chi hộ)
                  </label>
                  <input
                    type="number"
                    step={10000}
                    value={editingLog.manual_total_pay ?? ''}
                    onChange={(e) =>
                      setEditingLog({
                        ...editingLog,
                        manual_total_pay: e.target.value === '' ? null : Number(e.target.value),
                      })
                    }
                    className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs font-semibold"
                  />
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setEditingLog(null)}
                className="px-3.5 py-1.5 rounded border border-slate-300 text-xs font-medium cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold cursor-pointer"
              >
                Lưu thay đổi
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ---------------- MODAL: CREATE / EDIT EMPLOYEE ---------------- */}
      {empModalOpen && editingEmp && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveEmp}
            className="bg-white rounded-md border border-slate-200 max-w-lg w-full p-5 space-y-4 shadow-lg max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">
                {editingEmp.id ? 'Cập nhật hồ sơ nhân sự' : 'Thêm nhân sự mới'}
              </h3>
              <button
                type="button"
                onClick={() => setEmpModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Mã NV</label>
                <input
                  type="text"
                  placeholder="Tự tạo nếu trống"
                  value={editingEmp.code || ''}
                  onChange={(e) => setEditingEmp({ ...editingEmp, code: e.target.value })}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs font-mono"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Họ tên *</label>
                <input
                  type="text"
                  required
                  value={editingEmp.name || ''}
                  onChange={(e) => setEditingEmp({ ...editingEmp, name: e.target.value })}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Vai trò</label>
                <select
                  value={editingEmp.role || 'parttime'}
                  onChange={(e) =>
                    setEditingEmp({ ...editingEmp, role: e.target.value as EmployeeRole })
                  }
                  className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-xs"
                >
                  <option value="parttime">Part-time (Pick đồ & Chạy tiệc)</option>
                  <option value="freelancer">Vãng lai (Kêu thêm khi thiếu người)</option>
                  <option value="coordinator">Người lên Checklist & Kho</option>
                  <option value="leader">Đội trưởng hiện trường</option>
                  <option value="manager">Quản lý</option>
                  {isDirectorUser && <option value="director">Giám đốc</option>}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Số điện thoại
                </label>
                <input
                  type="text"
                  value={editingEmp.phone || ''}
                  onChange={(e) => setEditingEmp({ ...editingEmp, phone: e.target.value })}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  STK & Ngân hàng nhận lương
                </label>
                <input
                  type="text"
                  placeholder="VD: 0933445566 - MB Bank"
                  value={editingEmp.bank_info || ''}
                  onChange={(e) => setEditingEmp({ ...editingEmp, bank_info: e.target.value })}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Chuyên môn / Công việc chính
                </label>
                <input
                  type="text"
                  placeholder="VD: Cắm hoa, Bốc xếp khung..."
                  value={editingEmp.specialty || ''}
                  onChange={(e) => setEditingEmp({ ...editingEmp, specialty: e.target.value })}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="p-3 rounded bg-slate-50 border border-slate-200 space-y-2.5">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editingEmp.use_custom_rate === 1}
                  onChange={(e) =>
                    setEditingEmp({
                      ...editingEmp,
                      use_custom_rate: e.target.checked ? 1 : 0,
                    })
                  }
                  className="accent-[#267396]"
                />
                Áp dụng đơn giá Ngày / Đêm riêng cho người này (khác mức mặc định công ty)
              </label>

              {editingEmp.use_custom_rate === 1 && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-600 mb-1">Giá Ngày riêng (đ/h)</label>
                    <input
                      type="number"
                      step={1000}
                      value={editingEmp.custom_day_rate ?? settings.default_day_rate}
                      onChange={(e) =>
                        setEditingEmp({ ...editingEmp, custom_day_rate: Number(e.target.value) })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-600 mb-1">Giá Đêm riêng (đ/h)</label>
                    <input
                      type="number"
                      step={1000}
                      value={editingEmp.custom_night_rate ?? settings.default_night_rate}
                      onChange={(e) =>
                        setEditingEmp({ ...editingEmp, custom_night_rate: Number(e.target.value) })
                      }
                      className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {editingEmp.id ? 'Đặt lại mã PIN mới (để trống nếu giữ nguyên)' : 'Mã PIN đăng nhập'}
                </label>
                <input
                  type="text"
                  placeholder="Mặc định: 1234"
                  value={editingEmp.new_pin || ''}
                  onChange={(e) => setEditingEmp({ ...editingEmp, new_pin: e.target.value })}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs font-mono"
                />
              </div>
              <div className="flex items-end pb-1.5">
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editingEmp.temp_24h)}
                    onChange={(e) => setEditingEmp({ ...editingEmp, temp_24h: e.target.checked })}
                    className="accent-[#267396]"
                  />
                  Tài khoản tạm 1 ngày (tự khóa sau 24h)
                </label>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Ghi chú</label>
              <input
                type="text"
                value={editingEmp.note || ''}
                onChange={(e) => setEditingEmp({ ...editingEmp, note: e.target.value })}
                className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setEmpModalOpen(false)}
                className="px-3.5 py-1.5 rounded border border-slate-300 text-xs font-medium cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold cursor-pointer"
              >
                Lưu nhân sự
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
