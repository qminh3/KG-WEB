import { EmployeeRole, EventStatus, EventType, WorkType } from '../types';

export function formatVND(amount: number | undefined | null): string {
  const num = Math.round(Number(amount || 0));
  return num.toLocaleString('vi-VN') + 'đ';
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatShortDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function nowLocalInput(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

export function exportCsvExcel(filename: string, headers: string[], rows: (string | number)[][]) {
  const escapeCell = (val: string | number) => {
    const str = String(val ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [
    headers.map(escapeCell).join(','),
    ...rows.map((r) => r.map(escapeCell).join(',')),
  ];

  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function compressImageFileToDataUrl(file: File, maxDim = 220): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Không đọc được ảnh'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Định dạng ảnh không hợp lệ'));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.8));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export const ROLE_LABELS: Record<EmployeeRole, string> = {
  director: 'Giám đốc',
  manager: 'Quản lý',
  coordinator: 'Người lên Checklist',
  leader: 'Đội trưởng',
  fulltime: 'Nhân sự cố định',
  parttime: 'Part-time',
  freelancer: 'Vãng lai (Kêu thêm)',
};

export const ROLE_BADGE_COLORS: Record<EmployeeRole, string> = {
  director: 'bg-[#267396] text-white',
  manager: 'bg-[#f0f7fa] text-[#267396] border border-[#267396]/30',
  coordinator: 'bg-[#f0f7fa] text-[#267396] border border-[#267396]/30',
  leader: 'bg-slate-100 text-slate-800 border border-slate-300',
  fulltime: 'bg-slate-100 text-slate-700 border border-slate-200',
  parttime: 'bg-slate-100 text-slate-700 border border-slate-200',
  freelancer: 'bg-slate-50 text-slate-600 border border-slate-300',
};

export const WORK_TYPE_LABELS: Record<WorkType, string> = {
  workshop: 'Lên kho',
  setup: 'Đi tiệc (Setup)',
  standby: 'Trực tiệc',
  teardown: 'Dọn tiệc (Tháo dỡ)',
  other: 'Công việc khác',
};

export const CHECKLIST_SECTIONS: string[] = [
  'Sảnh đón & Cổng hoa',
  'Bàn Gallery',
  'Sân khấu & Backdrop',
  'Lối đi & Bàn tiệc',
  'Lễ Gia Tiên',
  'Ánh sáng & Điện',
  'Đồ nghề & Vật tư chung',
];

export const EVENT_TYPE_LABELS: Record<EventType, string> = {
  wedding: 'Tiệc Cưới',
  giatien: 'Lễ Gia Tiên',
  corporate: 'Sự kiện Công ty',
  birthday: 'Sinh nhật / Party',
  other: 'Trang trí khác',
};

export const EVENT_STATUS_LABELS: Record<EventStatus, { label: string; badge: string }> = {
  planned: { label: 'Chuẩn bị / Pick đồ', badge: 'bg-[#f0f7fa] text-[#267396] border-[#267396]/30' },
  checked_out: { label: 'Đã xuất kho đi tiệc', badge: 'bg-slate-800 text-white border-slate-800' },
  in_progress: { label: 'Đang diễn ra', badge: 'bg-[#267396] text-white border-[#267396]' },
  completed: { label: 'Đã hoàn thành', badge: 'bg-slate-100 text-slate-600 border-slate-200' },
  cancelled: { label: 'Đã hủy', badge: 'bg-slate-50 text-slate-400 border-slate-200' },
};
