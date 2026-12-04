import React, { useEffect, useState } from 'react';
import { AuthUser, DemoAccountHint, EmployeeRole } from '../types';
import { apiFetch, setAuthToken } from '../api';

interface Props {
  onLoginSuccess: (user: AuthUser) => void;
}

const SHORT_ROLE_LABEL: Record<EmployeeRole, string> = {
  director: 'Giám đốc',
  manager: 'Quản lý',
  coordinator: 'Lên Checklist',
  leader: 'Đội trưởng',
  fulltime: 'Cố định',
  parttime: 'Part-time',
  freelancer: 'Vãng lai',
};

export const LoginScreen: React.FC<Props> = ({ onLoginSuccess }) => {
  const [demoAccounts, setDemoAccounts] = useState<DemoAccountHint[]>([]);
  const [identifier, setIdentifier] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    apiFetch<{
      company_name: string;
      show_demo_login: number;
      demo_accounts: DemoAccountHint[];
    }>('/api/auth/public-info')
      .then((res) => {
        setDemoAccounts(res.demo_accounts || []);
      })
      .catch(() => {});
  }, []);

  const doLogin = async (idVal: string, pinVal: string) => {
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier: idVal, pin: pinVal }),
      });
      setAuthToken(res.token);
      onLoginSuccess(res.user);
    } catch (err: any) {
      setError(err.message || 'Đăng nhập thất bại');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    doLogin(identifier, pin);
  };

  return (
    <div className="min-h-screen bg-[#f8fafc] flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-sm bg-white rounded-md border border-slate-200 shadow-xs">
        <div className="px-6 pt-8 pb-5 text-center border-b border-slate-200">
          <img
            src="/logo-kiengo.png"
            alt="Kiến Gỗ"
            className="h-28 w-auto mx-auto object-contain select-none"
          />
          <p className="text-xs text-slate-500 mt-3">
            Hệ thống quản lý nhân sự & vật dụng sự kiện
          </p>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="p-2.5 rounded bg-rose-50 border border-rose-200 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Mã nhân viên hoặc Số điện thoại
            </label>
            <input
              type="text"
              required
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="VD: GD01, CK01, PT03..."
              className="w-full rounded border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#267396]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Mã PIN cá nhân
            </label>
            <input
              type="password"
              required
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="Nhập mã PIN..."
              className="w-full rounded border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#267396]"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white font-medium text-sm transition cursor-pointer disabled:opacity-50"
          >
            {loading ? 'Đang kiểm tra...' : 'Đăng nhập'}
          </button>
        </form>
      </div>

      {demoAccounts.length > 0 && (
        <div className="w-full max-w-xl mt-5 bg-white rounded-md border border-slate-200 p-4 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-800">
              Đăng nhập nhanh tài khoản mẫu (Kiểm thử phân quyền)
            </span>
            <span className="text-slate-400">Tắt được trong Cài đặt Giám đốc</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {demoAccounts.map((acc) => (
              <button
                key={acc.code}
                type="button"
                disabled={loading}
                onClick={() => doLogin(acc.code, acc.demo_pin)}
                className="text-left px-3 py-2 rounded border border-slate-200 hover:border-[#267396] hover:bg-[#f0f7fa] transition flex items-center justify-between gap-2 cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900 truncate">
                    {acc.name} <span className="text-slate-400 font-normal">({acc.code})</span>
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">
                    PIN: {acc.demo_pin} • {acc.specialty}
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-700 shrink-0">
                  {SHORT_ROLE_LABEL[acc.role]}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
