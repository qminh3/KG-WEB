import React, { useEffect, useState, useCallback } from 'react';
import {
  Calendar,
  Clock,
  Database,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  RefreshCw,
  Users,
  X,
} from 'lucide-react';
import {
  AttendanceLog,
  AuthUser,
  CompanySettings,
  DashboardSummary,
  DecorEvent,
  Employee,
  InventoryItem,
  SubRental,
} from './types';
import { apiFetch, getAuthToken, setAuthToken } from './api';
import { LoginScreen } from './components/LoginScreen';
import { DashboardTab } from './components/DashboardTab';
import { QuickCheckInTab } from './components/QuickCheckInTab';
import { PayrollAndStaffTab } from './components/PayrollAndStaffTab';
import { EventsAndPackingTab } from './components/EventsAndPackingTab';
import { InventoryAndRentalsTab } from './components/InventoryAndRentalsTab';
import { ROLE_LABELS } from './utils/format';

type MainTab = 'dashboard' | 'checkin' | 'payroll' | 'events' | 'inventory';

export function App() {
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [checkingAuth, setCheckingAuth] = useState<boolean>(() => Boolean(getAuthToken()));

  const [activeTab, setActiveTab] = useState<MainTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [jumpEventId, setJumpEventId] = useState<number | null>(null);
  const [jumpInvSubTab, setJumpInvSubTab] = useState<
    'reusable' | 'consumable' | 'broken' | 'rentals'
  >('reusable');
  const [dataMenuOpen, setDataMenuOpen] = useState(false);

  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [pinMsg, setPinMsg] = useState('');

  const [settings, setSettings] = useState<CompanySettings>({
    company_name: 'Kiến Gỗ',
    day_start: '06:00',
    night_start: '22:00',
    default_day_rate: 35000,
    default_night_rate: 50000,
    show_demo_login: 1,
  });
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceLog[]>([]);
  const [events, setEvents] = useState<DecorEvent[]>([]);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [subRentals, setSubRentals] = useState<SubRental[]>([]);

  const isAdminUser =
    currentUser?.role === 'director' || currentUser?.role === 'manager';
  const isCoordinatorUser = currentUser?.role === 'coordinator';
  const isPlannerUser = isAdminUser || isCoordinatorUser;
  const isDirectorUser = currentUser?.role === 'director';

  const getDefaultTabForRole = (role: string): MainTab => {
    if (role === 'director' || role === 'manager') return 'dashboard';
    if (role === 'coordinator') return 'events';
    return 'checkin';
  };

  useEffect(() => {
    const onExpired = () => setCurrentUser(null);
    window.addEventListener('kg-auth-expired', onExpired);
    return () => window.removeEventListener('kg-auth-expired', onExpired);
  }, []);

  useEffect(() => {
    if (!getAuthToken()) {
      setCheckingAuth(false);
      return;
    }
    apiFetch<{ user: AuthUser }>('/api/auth/me')
      .then((res) => {
        setCurrentUser(res.user);
        setActiveTab(getDefaultTabForRole(res.user.role));
      })
      .catch(() => {
        setAuthToken(null);
        setCurrentUser(null);
      })
      .finally(() => setCheckingAuth(false));
  }, []);

  const loadAll = useCallback(async () => {
    if (!currentUser) return;
    try {
      const role = currentUser.role;
      if (role === 'director' || role === 'manager') {
        const [cfg, dash, emps, logs, evs, inv, rentals] = await Promise.all([
          apiFetch<CompanySettings>('/api/settings'),
          apiFetch<DashboardSummary>('/api/dashboard'),
          apiFetch<Employee[]>('/api/employees'),
          apiFetch<AttendanceLog[]>('/api/attendance'),
          apiFetch<DecorEvent[]>('/api/events'),
          apiFetch<InventoryItem[]>('/api/inventory'),
          apiFetch<SubRental[]>('/api/sub-rentals'),
        ]);
        setSettings(cfg);
        setSummary(dash);
        setEmployees(emps);
        setAttendanceLogs(logs);
        setEvents(evs);
        setInventory(inv);
        setSubRentals(rentals);
      } else if (role === 'coordinator') {
        const [cfg, emps, logs, evs, inv, rentals] = await Promise.all([
          apiFetch<CompanySettings>('/api/settings'),
          apiFetch<Employee[]>('/api/employees'),
          apiFetch<AttendanceLog[]>('/api/attendance'),
          apiFetch<DecorEvent[]>('/api/events'),
          apiFetch<InventoryItem[]>('/api/inventory'),
          apiFetch<SubRental[]>('/api/sub-rentals'),
        ]);
        setSettings(cfg);
        setSummary(null);
        setEmployees(emps);
        setAttendanceLogs(logs);
        setEvents(evs);
        setInventory(inv);
        setSubRentals(rentals);
      } else {
        const [cfg, emps, logs, evs] = await Promise.all([
          apiFetch<CompanySettings>('/api/settings'),
          apiFetch<Employee[]>('/api/employees'),
          apiFetch<AttendanceLog[]>('/api/attendance'),
          apiFetch<DecorEvent[]>('/api/events'),
        ]);
        setSettings(cfg);
        setSummary(null);
        setEmployees(emps);
        setAttendanceLogs(logs);
        setEvents(evs);
        setInventory([]);
        setSubRentals([]);
      }
    } catch (err) {
      console.error('Failed to load data:', err);
    }
  }, [currentUser]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleLoginSuccess = (user: AuthUser) => {
    setCurrentUser(user);
    setActiveTab(getDefaultTabForRole(user.role));
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setCurrentUser(null);
    setDataMenuOpen(false);
    setMobileMenuOpen(false);
  };

  const handleChangeOwnPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinMsg('');
    try {
      await apiFetch('/api/auth/change-pin', {
        method: 'POST',
        body: JSON.stringify({ current_pin: oldPin, new_pin: newPin }),
      });
      setOldPin('');
      setNewPin('');
      setPinModalOpen(false);
      alert('Đổi mã PIN thành công!');
    } catch (err: any) {
      setPinMsg(err.message);
    }
  };

  const handleNavigate = (
    tab: MainTab,
    extra?: { eventId?: number; invSubTab?: 'reusable' | 'consumable' | 'broken' | 'rentals' }
  ) => {
    if (extra?.eventId) setJumpEventId(extra.eventId);
    if (extra?.invSubTab) setJumpInvSubTab(extra.invSubTab);
    setActiveTab(tab);
    setMobileMenuOpen(false);
  };

  const handleDownloadBackup = async () => {
    try {
      const token = getAuthToken();
      const res = await fetch('/api/system/backup', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Không thể tải bản sao lưu');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `KienGo_Backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setDataMenuOpen(false);
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleResetDemo = async () => {
    if (!confirm('Khôi phục lại toàn bộ dữ liệu mẫu?')) return;
    await apiFetch('/api/system/reset-demo', { method: 'POST' });
    setDataMenuOpen(false);
    handleLogout();
  };

  const handleClearForProduction = async () => {
    if (
      !confirm(
        'Xóa toàn bộ dữ liệu mẫu (chỉ giữ lại tài khoản Giám đốc hiện tại) để bắt đầu nhập dữ liệu thật?'
      )
    )
      return;
    await apiFetch('/api/system/clear-all', { method: 'POST' });
    setDataMenuOpen(false);
    loadAll();
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-500 text-sm">
        Đang tải hệ thống...
      </div>
    );
  }

  if (!currentUser) {
    return <LoginScreen onLoginSuccess={handleLoginSuccess} />;
  }

  const activeLogs = attendanceLogs.filter((l) => l.status === 'working');
  const pendingCount = attendanceLogs.filter((l) => l.status === 'pending').length;
  const conflictCount = summary?.conflictAlerts.length || 0;

  const navItems: Array<{
    id: MainTab;
    label: string;
    icon: React.FC<{ className?: string }>;
    badge?: number;
  }> = isAdminUser
    ? [
        { id: 'dashboard', label: 'Tổng quan', icon: LayoutDashboard },
        {
          id: 'checkin',
          label: 'Chấm công',
          icon: Clock,
          badge: activeLogs.length > 0 ? activeLogs.length : undefined,
        },
        {
          id: 'payroll',
          label: 'Bảng lương & Nhân sự',
          icon: Users,
          badge: pendingCount > 0 ? pendingCount : undefined,
        },
        {
          id: 'events',
          label: 'Lịch Tiệc & Checklist',
          icon: Calendar,
          badge: conflictCount > 0 ? conflictCount : undefined,
        },
        { id: 'inventory', label: 'Kho & Thuê ngoài', icon: Package },
      ]
    : isCoordinatorUser
    ? [
        { id: 'events', label: 'Lên Checklist Tiệc', icon: Calendar },
        { id: 'inventory', label: 'Kho & Thuê ngoài', icon: Package },
        {
          id: 'checkin',
          label: 'Chấm công cá nhân',
          icon: Clock,
          badge: activeLogs.length > 0 ? 1 : undefined,
        },
      ]
    : [
        {
          id: 'checkin',
          label: 'Chấm công cá nhân',
          icon: Clock,
          badge: activeLogs.length > 0 ? 1 : undefined,
        },
        {
          id: 'events',
          label: 'Pick đồ & Tiệc được giao',
          icon: Calendar,
          badge: events.length > 0 ? events.length : undefined,
        },
      ];

  const currentNavTitle = navItems.find((i) => i.id === activeTab)?.label || 'Hệ thống';

  const SidebarContent = () => (
    <div className="flex flex-col h-full bg-white border-r border-slate-200 w-60 select-none">
      {/* Brand Logo */}
      <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200">
        <img
          src="/logo-header.png"
          alt="Kiến Gỗ"
          className="h-9 w-auto object-contain"
        />
        <button
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 py-4 px-3 space-y-1 overflow-y-auto">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => {
                setActiveTab(item.id);
                setMobileMenuOpen(false);
              }}
              className={`w-full flex items-center justify-between px-3 py-2.5 rounded text-sm transition cursor-pointer ${
                active
                  ? 'bg-[#f0f7fa] text-[#267396] font-semibold border-l-2 border-[#267396]'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </div>
              {item.badge !== undefined && (
                <span
                  className={`px-1.5 py-0.5 rounded text-[11px] font-semibold ${
                    active ? 'bg-[#267396] text-white' : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom User Account & Actions */}
      <div className="p-4 border-t border-slate-200 space-y-3 bg-slate-50/50">
        <div>
          <div className="text-sm font-semibold text-slate-900 truncate">
            {currentUser.name}
          </div>
          <div className="text-xs text-slate-500 mt-0.5 flex items-center justify-between">
            <span>{ROLE_LABELS[currentUser.role]}</span>
            <span className="font-mono text-[11px]">{currentUser.code}</span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            onClick={() => {
              setPinMsg('');
              setPinModalOpen(true);
            }}
            className="px-2.5 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>Đổi PIN</span>
          </button>

          <button
            onClick={handleLogout}
            className="px-2.5 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Thoát</span>
          </button>
        </div>

        {isDirectorUser && (
          <div className="pt-1 border-t border-slate-200/80">
            <button
              onClick={() => setDataMenuOpen(!dataMenuOpen)}
              className="w-full px-2.5 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-600 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Database className="w-3.5 h-3.5 text-[#267396]" />
              <span>Quản trị dữ liệu</span>
            </button>

            {dataMenuOpen && (
              <div className="mt-1.5 bg-white rounded border border-slate-200 p-1.5 space-y-1 shadow-sm">
                <button
                  onClick={handleDownloadBackup}
                  className="w-full text-left px-2.5 py-1.5 rounded hover:bg-slate-50 text-xs font-medium text-[#267396] cursor-pointer"
                >
                  Tải bản sao lưu (.json)
                </button>
                <button
                  onClick={handleResetDemo}
                  className="w-full text-left px-2.5 py-1.5 rounded hover:bg-slate-50 text-xs text-slate-700 cursor-pointer"
                >
                  Khôi phục dữ liệu mẫu
                </button>
                <button
                  onClick={handleClearForProduction}
                  className="w-full text-left px-2.5 py-1.5 rounded hover:bg-slate-50 text-xs text-rose-700 cursor-pointer"
                >
                  Xóa trắng để nhập mới
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#f8fafc] text-slate-900 print:bg-white">
      {/* Desktop Persistent Sidebar */}
      <aside className="hidden lg:block w-60 shrink-0 fixed inset-y-0 left-0 z-30 print:hidden">
        <SidebarContent />
      </aside>

      {/* Mobile Slide-Over Sidebar */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex print:hidden">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 h-full">
            <SidebarContent />
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-60 print:pl-0 flex flex-col min-w-0">
        {/* Clean Minimalist Top Bar */}
        <header className="h-14 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between sticky top-0 z-20 print:hidden">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="text-sm sm:text-base font-semibold text-slate-900">
              {currentNavTitle}
            </h1>
          </div>

          <button
            onClick={loadAll}
            title="Làm mới dữ liệu"
            className="px-2.5 py-1.5 rounded border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-600 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Làm mới</span>
          </button>
        </header>

        {/* Page Body */}
        <main className="p-4 sm:p-6 max-w-6xl w-full mx-auto flex-1">
          {isAdminUser && activeTab === 'dashboard' && (
            <DashboardTab summary={summary} events={events} onNavigate={handleNavigate} />
          )}

          {activeTab === 'checkin' && (
            <QuickCheckInTab
              currentUser={currentUser}
              employees={employees}
              events={events}
              allLogs={attendanceLogs}
              settings={settings}
              onRefresh={loadAll}
            />
          )}

          {isAdminUser && activeTab === 'payroll' && (
            <PayrollAndStaffTab
              currentUser={currentUser}
              logs={attendanceLogs}
              employees={employees}
              events={events}
              settings={settings}
              onRefresh={loadAll}
            />
          )}

          {activeTab === 'events' && (
            <EventsAndPackingTab
              currentUser={currentUser}
              events={events}
              inventory={inventory}
              employees={employees}
              initialSelectedEventId={jumpEventId}
              onClearInitialEvent={() => setJumpEventId(null)}
              onRefresh={loadAll}
            />
          )}

          {isPlannerUser && activeTab === 'inventory' && (
            <InventoryAndRentalsTab
              key={jumpInvSubTab}
              inventory={inventory}
              subRentals={subRentals}
              events={events}
              initialSubTab={jumpInvSubTab}
              onRefresh={loadAll}
            />
          )}
        </main>
      </div>

      {/* Change Own PIN Modal */}
      {pinModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleChangeOwnPin}
            className="bg-white rounded-md border border-slate-200 max-w-sm w-full p-5 space-y-4 shadow-lg"
          >
            <h3 className="text-base font-semibold text-slate-900">Đổi mã PIN cá nhân</h3>
            {pinMsg && (
              <div className="p-2.5 rounded bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                {pinMsg}
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Mã PIN hiện tại
              </label>
              <input
                type="password"
                required
                value={oldPin}
                onChange={(e) => setOldPin(e.target.value)}
                className="w-full rounded border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#267396]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Mã PIN mới (tối thiểu 4 ký tự)
              </label>
              <input
                type="password"
                required
                minLength={4}
                value={newPin}
                onChange={(e) => setNewPin(e.target.value)}
                className="w-full rounded border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#267396]"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPinModalOpen(false)}
                className="px-3.5 py-1.5 rounded border border-slate-300 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-medium cursor-pointer"
              >
                Lưu mã PIN
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
