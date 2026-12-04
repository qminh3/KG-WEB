import React from 'react';
import { ArrowRight } from 'lucide-react';
import { DashboardSummary, DecorEvent } from '../types';
import { EVENT_STATUS_LABELS, formatShortDateTime, formatVND } from '../utils/format';

interface Props {
  summary: DashboardSummary | null;
  events: DecorEvent[];
  onNavigate: (
    tab: 'dashboard' | 'checkin' | 'payroll' | 'events' | 'inventory',
    extra?: { eventId?: number; invSubTab?: 'reusable' | 'consumable' | 'broken' | 'rentals' }
  ) => void;
}

export const DashboardTab: React.FC<Props> = ({ summary, events, onNavigate }) => {
  if (!summary) {
    return <div className="py-12 text-center text-sm text-slate-400">Đang tải dữ liệu...</div>;
  }

  const activeShows = events
    .filter((e) => e.status !== 'completed' && e.status !== 'cancelled')
    .slice(0, 6);

  return (
    <div className="space-y-6">
      {/* Minimalist KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div
          onClick={() => onNavigate('checkin')}
          className="bg-white rounded-md border border-slate-200 p-4 hover:border-[#267396] transition cursor-pointer"
        >
          <div className="text-xs text-slate-500">Nhân sự đang trong ca</div>
          <div className="text-2xl font-semibold text-slate-900 mt-1">
            {summary.activeWorkingCount}
          </div>
          {summary.overtimeOpenShiftsCount && summary.overtimeOpenShiftsCount > 0 ? (
            <div className="text-xs text-red-700 font-medium mt-2">
              {summary.overtimeOpenShiftsCount} ca mở quá 14h (kiểm tra quên ra ca)
            </div>
          ) : (
            <div className="text-xs text-[#267396] mt-2">Mở chấm công →</div>
          )}
        </div>

        <div
          onClick={() => onNavigate('payroll')}
          className="bg-white rounded-md border border-slate-200 p-4 hover:border-[#267396] transition cursor-pointer"
        >
          <div className="text-xs text-slate-500">Lương & Chi hộ chờ thanh toán</div>
          <div className="text-2xl font-semibold text-[#267396] mt-1">
            {formatVND(summary.unpaidPayrollThisMonth ?? summary.totalPayrollThisMonth)}
          </div>
          <div className="text-xs text-slate-500 mt-2">
            Chi hộ: +{formatVND(summary.totalExpenseThisMonth || 0)} •{' '}
            {summary.pendingAttendanceCount} chờ duyệt
          </div>
        </div>

        <div
          onClick={() => onNavigate('events')}
          className="bg-white rounded-md border border-slate-200 p-4 hover:border-[#267396] transition cursor-pointer"
        >
          <div className="text-xs text-slate-500">Tiệc đang & sắp chạy</div>
          <div className="text-2xl font-semibold text-slate-900 mt-1">
            {summary.upcomingEventsCount + summary.activeCheckedOutEventsCount}
          </div>
          <div className="text-xs text-slate-500 mt-2">
            {summary.activeCheckedOutEventsCount} tiệc đang giữ đồ ngoài sảnh
          </div>
        </div>

        <div
          onClick={() => onNavigate('inventory', { invSubTab: 'consumable' })}
          className="bg-white rounded-md border border-slate-200 p-4 hover:border-[#267396] transition cursor-pointer"
        >
          <div className="text-xs text-slate-500">Cảnh báo Kho</div>
          <div className="text-2xl font-semibold text-slate-900 mt-1">
            {summary.lowStockConsumablesCount}{' '}
            <span className="text-xs font-normal text-slate-500">vật tư sắp hết</span>
          </div>
          <div className="text-xs text-slate-500 mt-2">
            {summary.brokenPropsCount} đạo cụ hỏng chờ sửa
          </div>
        </div>
      </div>

      {/* Two-Column Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white rounded-md border border-slate-200">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Cảnh báo thiếu / trùng lịch đạo cụ ({summary.conflictAlerts.length})
            </h3>
          </div>
          <div className="divide-y divide-slate-100">
            {summary.conflictAlerts.length === 0 ? (
              <div className="p-4 text-xs text-slate-500">
                Tất cả các tiệc sắp tới đều đủ đạo cụ theo lịch.
              </div>
            ) : (
              summary.conflictAlerts.map((al, idx) => (
                <div
                  key={idx}
                  onClick={() => onNavigate('events', { eventId: al.event_id })}
                  className="px-4 py-3 hover:bg-slate-50 flex items-center justify-between gap-3 cursor-pointer text-xs"
                >
                  <div>
                    <div className="font-semibold text-slate-900">{al.event_name}</div>
                    <div className="text-rose-700 mt-0.5">
                      Thiếu {al.shortage_qty} {al.unit} — {al.item_name}
                    </div>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-white rounded-md border border-slate-200">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Đồ thuê ngoài chưa hoàn trả ({summary.overdueOrDueSoonRentals.length})
            </h3>
            <button
              onClick={() => onNavigate('inventory', { invSubTab: 'rentals' })}
              className="text-xs font-medium text-[#267396] hover:underline cursor-pointer"
            >
              Xem tất cả
            </button>
          </div>
          <div className="divide-y divide-slate-100">
            {summary.overdueOrDueSoonRentals.length === 0 ? (
              <div className="p-4 text-xs text-slate-500">
                Không có đồ thuê ngoài nào đang chờ trả.
              </div>
            ) : (
              summary.overdueOrDueSoonRentals.map((sr) => (
                <div
                  key={sr.id}
                  className="px-4 py-3 flex items-center justify-between gap-3 text-xs"
                >
                  <div>
                    <div className="font-semibold text-slate-900">
                      {sr.item_name} ({sr.quantity} {sr.unit})
                    </div>
                    <div className="text-slate-500 mt-0.5">
                      NCC: {sr.vendor_name} • Cọc: {formatVND(sr.deposit_amount)}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-medium text-slate-900">
                      Hạn: {formatShortDateTime(sr.due_date)}
                    </div>
                    {sr.vendor_phone && (
                      <a
                        href={`tel:${sr.vendor_phone}`}
                        className="text-[#267396] hover:underline"
                      >
                        {sr.vendor_phone}
                      </a>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Clean Schedule Table */}
      <div className="bg-white rounded-md border border-slate-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">Lịch Tiệc & Tiến độ Pick đồ</h3>
          <button
            onClick={() => onNavigate('events')}
            className="text-xs font-medium text-[#267396] hover:underline cursor-pointer"
          >
            Quản lý tất cả tiệc →
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
              <tr>
                <th className="py-2.5 px-4 font-medium">Tên Show / Tiệc</th>
                <th className="py-2.5 px-4 font-medium">Địa điểm</th>
                <th className="py-2.5 px-4 font-medium">Setup → Tháo dỡ</th>
                <th className="py-2.5 px-4 font-medium text-center">Checklist Pick</th>
                <th className="py-2.5 px-4 font-medium text-right">Trạng thái</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs sm:text-sm">
              {activeShows.map((ev) => (
                <tr
                  key={ev.id}
                  onClick={() => onNavigate('events', { eventId: ev.id })}
                  className="hover:bg-slate-50 cursor-pointer"
                >
                  <td className="py-3 px-4 font-medium text-slate-900">{ev.name}</td>
                  <td className="py-3 px-4 text-slate-600">{ev.venue}</td>
                  <td className="py-3 px-4 text-xs text-slate-500">
                    {formatShortDateTime(ev.setup_start)} → {formatShortDateTime(ev.teardown_end)}
                  </td>
                  <td className="py-3 px-4 text-center text-xs font-medium text-slate-700">
                    {ev.picked_count || 0}/{ev.item_count || 0} món
                  </td>
                  <td className="py-3 px-4 text-right">
                    <span
                      className={`px-2 py-0.5 rounded text-xs font-medium border ${
                        EVENT_STATUS_LABELS[ev.status].badge
                      }`}
                    >
                      {EVENT_STATUS_LABELS[ev.status].label}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
