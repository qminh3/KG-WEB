import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import {
  db,
  dbPath,
  initSchema,
  seedDemoData,
  clearTransactionalData,
  expireOutdatedTempAccounts,
} from './db.ts';
import { calculateSplitHours, calculateTotalPay } from './payroll.ts';
import { generateSessionToken, hashPin, verifyPin } from './auth.ts';

initSchema();
seedDemoData(false);

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

interface AuthUserRow {
  id: number;
  code: string;
  name: string;
  phone: string;
  role: string;
  specialty: string;
  effective_day_rate: number;
  effective_night_rate: number;
  access_expires_at: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUserRow;
    }
  }
}

function getSettings() {
  return db.prepare('SELECT * FROM company_settings WHERE id = 1').get() as {
    company_name: string;
    day_start: string;
    night_start: string;
    default_day_rate: number;
    default_night_rate: number;
    show_demo_login: number;
  };
}

function getEmployeeRates(employeeId: number | null) {
  const settings = getSettings();
  if (!employeeId) {
    return { dayRate: settings.default_day_rate, nightRate: settings.default_night_rate };
  }
  const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(employeeId) as any;
  if (!emp) {
    return { dayRate: settings.default_day_rate, nightRate: settings.default_night_rate };
  }
  const dayRate =
    emp.use_custom_rate && emp.custom_day_rate != null
      ? Number(emp.custom_day_rate)
      : settings.default_day_rate;
  const nightRate =
    emp.use_custom_rate && emp.custom_night_rate != null
      ? Number(emp.custom_night_rate)
      : settings.default_night_rate;
  return { dayRate, nightRate };
}

function getEventPayModifiers(eventId: number | null | undefined) {
  if (!eventId) return { multiplier: 1.0, allowance: 0 };
  const ev = db
    .prepare('SELECT rate_multiplier, show_allowance FROM events WHERE id = ?')
    .get(eventId) as any;
  if (!ev) return { multiplier: 1.0, allowance: 0 };
  return {
    multiplier: Number(ev.rate_multiplier || 1.0),
    allowance: Number(ev.show_allowance || 0),
  };
}

function isDirector(role?: string) {
  return role === 'director';
}

function isAdmin(role?: string) {
  return role === 'director' || role === 'manager';
}

function isPlanner(role?: string) {
  return role === 'director' || role === 'manager' || role === 'coordinator';
}

function isLeader(role?: string) {
  return role === 'leader';
}

function isAssignedToEvent(employeeId: number, eventId: number): boolean {
  const row = db
    .prepare('SELECT 1 FROM event_assignments WHERE event_id = ? AND employee_id = ?')
    .get(eventId, employeeId);
  return Boolean(row);
}

function canViewEvent(user: AuthUserRow, eventId: number): boolean {
  if (isPlanner(user.role)) return true;
  return isAssignedToEvent(user.id, eventId);
}

function formatNowShortVN(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(now.getDate())}/${pad(now.getMonth() + 1)} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function requireAuth(req: Request, res: Response, next: NextFunction) {
  expireOutdatedTempAccounts();

  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục!' });
    return;
  }

  const session = db
    .prepare(
      `SELECT s.token, s.expires_at, e.*
       FROM auth_sessions s
       JOIN employees e ON e.id = s.employee_id
       WHERE s.token = ? AND e.active = 1`
    )
    .get(token) as any;

  if (!session || new Date(session.expires_at).getTime() < Date.now()) {
    res.status(401).json({ error: 'Tài khoản đã hết hạn truy cập hoặc bị khóa!' });
    return;
  }

  const rates = getEmployeeRates(session.id);
  req.user = {
    id: session.id,
    code: session.code,
    name: session.name,
    phone: session.phone,
    role: session.role,
    specialty: session.specialty,
    effective_day_rate: rates.dayRate,
    effective_night_rate: rates.nightRate,
    access_expires_at: session.access_expires_at || null,
  };
  next();
}

function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user || !isAdmin(req.user.role)) {
    res.status(403).json({ error: 'Chỉ Giám đốc hoặc Quản lý mới có quyền truy cập mục này!' });
    return;
  }
  next();
}

function requirePlanner(req: Request, res: Response, next: NextFunction) {
  if (!req.user || !isPlanner(req.user.role)) {
    res.status(403).json({
      error: 'Chỉ Giám đốc, Quản lý hoặc Người lên Checklist mới có quyền thực hiện thao tác này!',
    });
    return;
  }
  next();
}

function requireDirector(req: Request, res: Response, next: NextFunction) {
  if (!req.user || !isDirector(req.user.role)) {
    res.status(403).json({ error: 'Chỉ Giám đốc mới có quyền thực hiện thao tác này!' });
    return;
  }
  next();
}

function getInventoryWithLiveStock() {
  const rows = db.prepare(`
    SELECT
      i.*,
      COALESCE(SUM(CASE WHEN ei.status = 'checked_out' THEN ei.exported_qty ELSE 0 END), 0) AS checked_out_quantity
    FROM inventory_items i
    LEFT JOIN event_items ei ON ei.item_id = i.id
    GROUP BY i.id
    ORDER BY i.item_type ASC, i.category ASC, i.name ASC
  `).all() as any[];

  return rows.map((r) => {
    const checkedOut = Number(r.checked_out_quantity || 0);
    const inWarehouse =
      r.item_type === 'reusable'
        ? Math.max(0, Number(r.total_quantity) - Number(r.broken_quantity) - checkedOut)
        : Number(r.total_quantity);
    return {
      ...r,
      checked_out_quantity: checkedOut,
      in_warehouse_quantity: inWarehouse,
    };
  });
}

function getEventItemsWithConflicts(eventId: number, hideFinancials = false) {
  const targetEvent = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId) as any;
  if (!targetEvent) return [];

  const allocs = db.prepare(`
    SELECT
      ei.*,
      COALESCE(i.sku, 'ĐỒ LẺ') AS resolved_sku,
      CASE WHEN ei.is_custom = 1 THEN ei.custom_name ELSE i.name END AS resolved_name,
      CASE WHEN ei.is_custom = 1 THEN 'custom' ELSE i.item_type END AS resolved_type,
      CASE WHEN ei.is_custom = 1 THEN 'Đồ riêng theo Tiệc' ELSE i.category END AS resolved_category,
      CASE WHEN ei.is_custom = 1 THEN ei.custom_location ELSE i.location END AS resolved_location,
      CASE WHEN ei.is_custom = 1 THEN ei.custom_unit ELSE i.unit END AS resolved_unit,
      COALESCE(i.image_url, '') AS resolved_image,
      COALESCE(i.unit_cost, 0) AS resolved_cost,
      COALESCE(i.total_quantity, 0) AS total_quantity,
      COALESCE(i.broken_quantity, 0) AS broken_quantity,
      COALESCE((
        SELECT SUM(ei2.exported_qty)
        FROM event_items ei2
        WHERE ei2.item_id = i.id AND ei2.item_id IS NOT NULL AND ei2.status = 'checked_out'
      ), 0) AS global_checked_out
    FROM event_items ei
    LEFT JOIN inventory_items i ON i.id = ei.item_id
    WHERE ei.event_id = ?
    ORDER BY ei.section_name ASC, ei.is_picked ASC, resolved_location ASC, resolved_name ASC
  `).all(eventId) as any[];

  const overlapQuery = db.prepare(`
    SELECT
      e.id AS event_id,
      e.name AS event_name,
      e.setup_start,
      e.teardown_end,
      CASE WHEN ei.status = 'checked_out' THEN ei.exported_qty ELSE ei.planned_qty END AS qty
    FROM event_items ei
    JOIN events e ON e.id = ei.event_id
    WHERE ei.item_id = ?
      AND ei.event_id != ?
      AND ei.status != 'returned'
      AND e.status NOT IN ('completed', 'cancelled')
      AND e.setup_start < ?
      AND e.teardown_end > ?
  `);

  return allocs.map((a) => {
    const inWarehouse =
      a.resolved_type === 'reusable'
        ? Math.max(
            0,
            Number(a.total_quantity) - Number(a.broken_quantity) - Number(a.global_checked_out)
          )
        : Number(a.total_quantity);

    const baseObj = {
      id: a.id,
      event_id: a.event_id,
      item_id: a.item_id,
      is_custom: a.is_custom,
      section_name: a.section_name || 'Sân khấu & Backdrop',
      item_sku: a.resolved_sku,
      item_name: a.resolved_name,
      item_type: a.resolved_type,
      category: a.resolved_category,
      location: a.resolved_location,
      image_url: a.resolved_image,
      unit: a.resolved_unit,
      unit_cost: hideFinancials ? 0 : a.resolved_cost,
      planned_qty: a.planned_qty,
      picked_qty: Number(a.picked_qty ?? (a.is_picked ? a.planned_qty : 0)),
      exported_qty: a.exported_qty,
      returned_good_qty: a.returned_good_qty,
      damaged_qty: a.damaged_qty,
      lost_qty: a.lost_qty,
      is_picked: a.is_picked,
      picked_by: a.picked_by,
      picked_at: a.picked_at,
      pick_note: a.pick_note,
      teardown_checked: Number(a.teardown_checked || 0),
      teardown_by: a.teardown_by || '',
      status: a.status,
      incident_note: a.incident_note,
    };

    if (
      a.is_custom === 1 ||
      !a.item_id ||
      targetEvent.status === 'completed' ||
      targetEvent.status === 'cancelled' ||
      a.status === 'returned'
    ) {
      return {
        ...baseObj,
        in_warehouse_quantity: hideFinancials ? undefined : inWarehouse,
        available_for_window: hideFinancials ? undefined : inWarehouse,
        shortage_qty: 0,
        conflicting_events: [],
      };
    }

    if (a.resolved_type === 'reusable') {
      const conflicts = overlapQuery.all(
        a.item_id,
        eventId,
        targetEvent.teardown_end,
        targetEvent.setup_start
      ) as any[];

      const otherReserved = conflicts.reduce((sum, c) => sum + Number(c.qty || 0), 0);
      const usablePool = Math.max(0, Number(a.total_quantity) - Number(a.broken_quantity));
      const availableForWindow = usablePool - otherReserved;
      const needed = a.status === 'checked_out' ? Number(a.exported_qty) : Number(a.planned_qty);
      const shortage = Math.max(0, needed - Math.max(0, availableForWindow));

      return {
        ...baseObj,
        in_warehouse_quantity: hideFinancials ? undefined : inWarehouse,
        available_for_window: hideFinancials ? undefined : availableForWindow,
        shortage_qty: shortage,
        conflicting_events: hideFinancials ? [] : conflicts,
      };
    } else {
      const shortage =
        a.status === 'planned'
          ? Math.max(0, Number(a.planned_qty) - Number(a.total_quantity))
          : 0;
      return {
        ...baseObj,
        in_warehouse_quantity: hideFinancials ? undefined : inWarehouse,
        available_for_window: hideFinancials ? undefined : Number(a.total_quantity),
        shortage_qty: shortage,
        conflicting_events: [],
      };
    }
  });
}

// -------------------- PUBLIC AUTH ROUTES --------------------
app.get('/api/auth/public-info', (_req, res) => {
  expireOutdatedTempAccounts();
  const settings = getSettings();
  let demo_accounts: any[] = [];
  if (settings.show_demo_login) {
    const rows = db
      .prepare(
        `SELECT code, name, role, specialty FROM employees WHERE active = 1 AND access_expires_at IS NULL ORDER BY
          CASE role
            WHEN 'director' THEN 0
            WHEN 'manager' THEN 1
            WHEN 'coordinator' THEN 2
            WHEN 'leader' THEN 3
            WHEN 'parttime' THEN 4
            ELSE 5
          END ASC, code ASC`
      )
      .all() as any[];

    demo_accounts = rows.map((r) => ({
      ...r,
      demo_pin: r.role === 'director' ? '9999' : '1234',
    }));
  }

  res.json({
    company_name: settings.company_name,
    show_demo_login: settings.show_demo_login,
    demo_accounts,
  });
});

app.post('/api/auth/login', (req, res) => {
  expireOutdatedTempAccounts();
  const { identifier = '', pin = '' } = req.body || {};
  const cleanId = String(identifier).trim();
  const cleanPin = String(pin).trim();

  if (!cleanId || !cleanPin) {
    res.status(400).json({ error: 'Vui lòng nhập Mã nhân viên (hoặc SĐT) và Mã PIN!' });
    return;
  }

  const emp = db
    .prepare(
      `SELECT * FROM employees
       WHERE (UPPER(code) = UPPER(?) OR (phone != '' AND phone = ?))`
    )
    .get(cleanId, cleanId) as any;

  if (!emp) {
    res.status(401).json({ error: 'Sai Mã nhân viên/SĐT hoặc Mã PIN không đúng!' });
    return;
  }

  if (!emp.active) {
    res.status(403).json({
      error: emp.access_expires_at
        ? 'Tài khoản thời vụ 1 ngày của bạn đã hết hạn 24h và tự động khóa!'
        : 'Tài khoản này đã ngưng hoạt động. Vui lòng liên hệ Quản lý!',
    });
    return;
  }

  if (!verifyPin(cleanPin, emp.pin_hash)) {
    res.status(401).json({ error: 'Sai Mã nhân viên/SĐT hoặc Mã PIN không đúng!' });
    return;
  }

  const token = generateSessionToken();
  const now = new Date();
  const defaultExp = new Date(now.getTime() + 30 * 24 * 3600 * 1000);
  const sessionExpires = emp.access_expires_at
    ? new Date(Math.min(defaultExp.getTime(), new Date(emp.access_expires_at).getTime()))
    : defaultExp;

  db.prepare(
    `INSERT INTO auth_sessions (token, employee_id, created_at, expires_at) VALUES (?, ?, ?, ?)`
  ).run(token, emp.id, now.toISOString(), sessionExpires.toISOString());

  const rates = getEmployeeRates(emp.id);
  res.json({
    token,
    user: {
      id: emp.id,
      code: emp.code,
      name: emp.name,
      phone: emp.phone,
      role: emp.role,
      specialty: emp.specialty,
      effective_day_rate: rates.dayRate,
      effective_night_rate: rates.nightRate,
      access_expires_at: emp.access_expires_at || null,
    },
  });
});

app.post('/api/auth/logout', (req, res) => {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (token) {
    db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(token);
  }
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.post('/api/auth/change-pin', requireAuth, (req, res) => {
  const { current_pin = '', new_pin = '' } = req.body || {};
  if (String(new_pin).trim().length < 4) {
    res.status(400).json({ error: 'Mã PIN mới cần ít nhất 4 ký tự!' });
    return;
  }
  const emp = db.prepare('SELECT pin_hash FROM employees WHERE id = ?').get(req.user!.id) as any;
  if (!emp || !verifyPin(String(current_pin).trim(), emp.pin_hash)) {
    res.status(400).json({ error: 'Mã PIN hiện tại không đúng!' });
    return;
  }
  db.prepare('UPDATE employees SET pin_hash = ? WHERE id = ?').run(
    hashPin(String(new_pin).trim()),
    req.user!.id
  );
  res.json({ ok: true });
});

// -------------------- ALL ROUTES BELOW REQUIRE AUTH --------------------
app.use('/api', requireAuth);

// -------------------- SETTINGS & SYSTEM --------------------
app.get('/api/settings', (req, res) => {
  const s = getSettings();
  if (isAdmin(req.user!.role)) {
    res.json(s);
  } else {
    res.json({
      company_name: s.company_name,
      day_start: s.day_start,
      night_start: s.night_start,
      default_day_rate: 0,
      default_night_rate: 0,
      show_demo_login: s.show_demo_login,
    });
  }
});

app.put('/api/settings', requireDirector, (req, res) => {
  const cur = getSettings();
  const {
    company_name = cur.company_name,
    day_start = cur.day_start,
    night_start = cur.night_start,
    default_day_rate = cur.default_day_rate,
    default_night_rate = cur.default_night_rate,
    show_demo_login = cur.show_demo_login,
  } = req.body;

  db.prepare(`
    UPDATE company_settings
    SET company_name = ?, day_start = ?, night_start = ?, default_day_rate = ?, default_night_rate = ?, show_demo_login = ?
    WHERE id = 1
  `).run(
    company_name,
    day_start,
    night_start,
    Number(default_day_rate),
    Number(default_night_rate),
    show_demo_login ? 1 : 0
  );
  res.json(getSettings());
});

app.post('/api/system/reset-demo', requireDirector, (_req, res) => {
  seedDemoData(true);
  res.json({ ok: true });
});

app.post('/api/system/clear-all', requireDirector, (req, res) => {
  clearTransactionalData(req.user!.id);
  res.json({ ok: true });
});

// 1-Click Database Backup Download (.db)
app.get('/api/system/backup', requireDirector, (_req, res) => {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const dateTag = new Date().toISOString().slice(0, 10);
    res.download(dbPath, `KienGo_Backup_${dateTag}.db`);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------- DASHBOARD (ADMIN ONLY) --------------------
app.get('/api/dashboard', requireAdmin, (_req, res) => {
  const workingRows = db
    .prepare(`SELECT check_in FROM attendance_logs WHERE status = 'working'`)
    .all() as Array<{ check_in: string }>;
  const activeWorkingCount = workingRows.length;
  const nowMs = Date.now();
  const overtimeOpenShiftsCount = workingRows.filter((r) => {
    const t = new Date(r.check_in).getTime();
    return !isNaN(t) && (nowMs - t) / 3600000 > 14;
  }).length;

  const pendingAttendanceCount = (
    db.prepare(`SELECT COUNT(*) as c FROM attendance_logs WHERE status = 'pending'`).get() as any
  ).c;
  const upcomingEventsCount = (
    db
      .prepare(`SELECT COUNT(*) as c FROM events WHERE status IN ('planned', 'in_progress')`)
      .get() as any
  ).c;
  const activeCheckedOutEventsCount = (
    db.prepare(`SELECT COUNT(*) as c FROM events WHERE status = 'checked_out'`).get() as any
  ).c;

  const inv = getInventoryWithLiveStock();
  const lowStockConsumablesCount = inv.filter(
    (i) => i.item_type === 'consumable' && i.in_warehouse_quantity <= i.min_stock
  ).length;
  const brokenPropsCount = inv.reduce((sum, i) => sum + Number(i.broken_quantity || 0), 0);

  const allStats = db.prepare(`
    SELECT
      COALESCE(SUM(total_pay), 0) AS totalPayroll,
      COALESCE(SUM(expense_amount), 0) AS totalExpense,
      COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_pay ELSE advance_amount END), 0) AS paidInstant,
      COALESCE(SUM(CASE WHEN payment_status != 'paid' THEN MAX(0, total_pay - advance_amount) ELSE 0 END), 0) AS unpaidPayroll,
      COALESCE(SUM(total_hours), 0) AS totalHours
    FROM attendance_logs
    WHERE status != 'working'
  `).get() as any;

  const unsettledAdvances = (
    db
      .prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM salary_advances WHERE is_settled = 0`)
      .get() as any
  ).s;

  const overdueOrDueSoonRentals = db.prepare(`
    SELECT sr.*, e.name AS event_name
    FROM sub_rentals sr
    LEFT JOIN events e ON e.id = sr.event_id
    WHERE sr.status != 'returned'
    ORDER BY sr.due_date ASC
  `).all() as any[];

  const activeEvents = db.prepare(`
    SELECT id, name FROM events WHERE status NOT IN ('completed', 'cancelled')
  `).all() as any[];

  const conflictAlerts: any[] = [];
  for (const ev of activeEvents) {
    const items = getEventItemsWithConflicts(ev.id, false);
    for (const it of items) {
      if (it.shortage_qty > 0) {
        conflictAlerts.push({
          event_id: ev.id,
          event_name: ev.name,
          item_name: it.item_name,
          shortage_qty: it.shortage_qty,
          unit: it.unit,
        });
      }
    }
  }

  res.json({
    activeWorkingCount,
    overtimeOpenShiftsCount,
    pendingAttendanceCount,
    upcomingEventsCount,
    activeCheckedOutEventsCount,
    lowStockConsumablesCount,
    brokenPropsCount,
    overdueOrDueSoonRentals,
    totalPayrollThisMonth: allStats.totalPayroll,
    totalExpenseThisMonth: allStats.totalExpense,
    paidInstantThisMonth: Number(allStats.paidInstant || 0) + Number(unsettledAdvances || 0),
    unpaidPayrollThisMonth: Math.max(
      0,
      Number(allStats.unpaidPayroll || 0) - Number(unsettledAdvances || 0)
    ),
    totalHoursThisMonth: Math.round(allStats.totalHours * 100) / 100,
    conflictAlerts,
  });
});

// -------------------- EMPLOYEES --------------------
app.get('/api/employees', (req, res) => {
  expireOutdatedTempAccounts();
  const user = req.user!;
  const settings = getSettings();

  if (isAdmin(user.role)) {
    const rows = db
      .prepare(
        `SELECT id, code, name, phone, bank_info, role, specialty, use_custom_rate, custom_day_rate, custom_night_rate, active, access_expires_at, note
         FROM employees
         ORDER BY active DESC, code ASC`
      )
      .all() as any[];

    const enriched = rows.map((emp) => ({
      ...emp,
      effective_day_rate:
        emp.use_custom_rate && emp.custom_day_rate != null
          ? Number(emp.custom_day_rate)
          : settings.default_day_rate,
      effective_night_rate:
        emp.use_custom_rate && emp.custom_night_rate != null
          ? Number(emp.custom_night_rate)
          : settings.default_night_rate,
    }));
    res.json(enriched);
    return;
  }

  if (isPlanner(user.role) || isLeader(user.role)) {
    const rows = db
      .prepare(
        `SELECT id, code, name, phone, role, specialty, active
         FROM employees
         WHERE active = 1 AND role NOT IN ('director', 'manager')
         ORDER BY
           CASE WHEN role = 'parttime' THEN 0 WHEN role = 'leader' THEN 1 ELSE 2 END ASC,
           code ASC`
      )
      .all() as any[];

    const sanitized = rows.map((r) => ({
      ...r,
      bank_info: '',
      use_custom_rate: 0,
      custom_day_rate: null,
      custom_night_rate: null,
      note: '',
      effective_day_rate: r.id === user.id ? user.effective_day_rate : 0,
      effective_night_rate: r.id === user.id ? user.effective_night_rate : 0,
    }));
    res.json(sanitized);
    return;
  }

  res.json([
    {
      id: user.id,
      code: user.code,
      name: user.name,
      phone: user.phone,
      bank_info: '',
      role: user.role,
      specialty: user.specialty,
      use_custom_rate: 0,
      custom_day_rate: null,
      custom_night_rate: null,
      active: 1,
      access_expires_at: user.access_expires_at,
      note: '',
      effective_day_rate: user.effective_day_rate,
      effective_night_rate: user.effective_night_rate,
    },
  ]);
});

app.post('/api/employees', requireAdmin, (req, res) => {
  try {
    const {
      code,
      name,
      phone = '',
      bank_info = '',
      role = 'parttime',
      specialty = '',
      use_custom_rate = 0,
      custom_day_rate = null,
      custom_night_rate = null,
      new_pin = '1234',
      temp_24h = false,
      note = '',
    } = req.body;

    if (role === 'director' && !isDirector(req.user!.role)) {
      res.status(403).json({ error: 'Chỉ Giám đốc mới được tạo tài khoản cấp Giám đốc!' });
      return;
    }

    const prefix =
      role === 'freelancer' ? 'VL' : temp_24h ? 'TV' : role === 'coordinator' ? 'CK' : 'PT';
    const finalCode = (code || '').trim() || `${prefix}${String(Date.now()).slice(-4)}`;
    const pinToHash = String(new_pin || '1234').trim() || '1234';
    const expiresIso = temp_24h
      ? new Date(Date.now() + 24 * 3600 * 1000).toISOString()
      : null;

    const info = db.prepare(`
      INSERT INTO employees (code, name, phone, bank_info, role, specialty, use_custom_rate, custom_day_rate, custom_night_rate, pin_hash, active, access_expires_at, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      finalCode,
      name.trim(),
      phone.trim(),
      bank_info.trim(),
      role,
      specialty.trim(),
      use_custom_rate ? 1 : 0,
      use_custom_rate && custom_day_rate != null ? Number(custom_day_rate) : null,
      use_custom_rate && custom_night_rate != null ? Number(custom_night_rate) : null,
      hashPin(pinToHash),
      expiresIso,
      note.trim()
    );
    res.json({ id: info.lastInsertRowid });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/employees/:id', requireAdmin, (req, res) => {
  try {
    const id = Number(req.params.id);
    const target = db
      .prepare('SELECT role, access_expires_at FROM employees WHERE id = ?')
      .get(id) as any;
    if (!target) {
      res.status(404).json({ error: 'Không tìm thấy nhân sự' });
      return;
    }

    if ((target.role === 'director' || req.body.role === 'director') && !isDirector(req.user!.role)) {
      res.status(403).json({ error: 'Chỉ Giám đốc mới được chỉnh sửa tài khoản cấp Giám đốc!' });
      return;
    }

    const {
      code,
      name,
      phone = '',
      bank_info = '',
      role = 'parttime',
      specialty = '',
      use_custom_rate = 0,
      custom_day_rate = null,
      custom_night_rate = null,
      active = 1,
      temp_24h,
      new_pin = '',
      note = '',
    } = req.body;

    let nextExpires = target.access_expires_at;
    if (temp_24h === true) {
      nextExpires = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    } else if (temp_24h === false) {
      nextExpires = null;
    }

    const finalActive = active ? 1 : 0;

    db.prepare(`
      UPDATE employees
      SET code = ?, name = ?, phone = ?, bank_info = ?, role = ?, specialty = ?,
          use_custom_rate = ?, custom_day_rate = ?, custom_night_rate = ?,
          active = ?, access_expires_at = ?, note = ?
      WHERE id = ?
    `).run(
      code.trim(),
      name.trim(),
      phone.trim(),
      (bank_info || '').trim(),
      role,
      specialty.trim(),
      use_custom_rate ? 1 : 0,
      use_custom_rate && custom_day_rate != null ? Number(custom_day_rate) : null,
      use_custom_rate && custom_night_rate != null ? Number(custom_night_rate) : null,
      finalActive,
      nextExpires,
      note.trim(),
      id
    );

    if (!finalActive) {
      db.prepare('DELETE FROM auth_sessions WHERE employee_id = ?').run(id);
    }

    if (new_pin && String(new_pin).trim().length >= 4) {
      db.prepare('UPDATE employees SET pin_hash = ? WHERE id = ?').run(
        hashPin(String(new_pin).trim()),
        id
      );
    }

    res.json({ ok: true });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/employees/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user!.id) {
    res.status(400).json({ error: 'Không thể tự xóa tài khoản đang đăng nhập!' });
    return;
  }
  const target = db.prepare('SELECT role FROM employees WHERE id = ?').get(id) as any;
  if (target?.role === 'director' && !isDirector(req.user!.role)) {
    res.status(403).json({ error: 'Chỉ Giám đốc mới được xóa tài khoản Giám đốc!' });
    return;
  }
  db.prepare('DELETE FROM employees WHERE id = ?').run(id);
  res.json({ ok: true });
});

// -------------------- SALARY ADVANCES (TẠM ỨNG LƯƠNG) --------------------
app.get('/api/salary-advances', requireAdmin, (_req, res) => {
  const rows = db.prepare(`
    SELECT sa.*, e.name AS employee_name, e.code AS employee_code
    FROM salary_advances sa
    JOIN employees e ON e.id = sa.employee_id
    ORDER BY sa.is_settled ASC, sa.advance_date DESC, sa.id DESC
  `).all();
  res.json(rows);
});

app.post('/api/salary-advances', requireAdmin, (req, res) => {
  try {
    const { employee_id, amount, advance_date, note = '' } = req.body;
    const cleanAmt = Math.max(0, Math.round(Number(amount || 0)));
    if (!employee_id || cleanAmt <= 0) {
      res.status(400).json({ error: 'Vui lòng chọn nhân sự và nhập số tiền tạm ứng hợp lệ!' });
      return;
    }
    const dt = advance_date || new Date().toISOString().slice(0, 10);
    const info = db
      .prepare(
        `INSERT INTO salary_advances (employee_id, amount, advance_date, note, is_settled)
         VALUES (?, ?, ?, ?, 0)`
      )
      .run(Number(employee_id), cleanAmt, dt, String(note || '').trim());
    res.json({ id: info.lastInsertRowid });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/salary-advances/:id/toggle-settled', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT is_settled FROM salary_advances WHERE id = ?').get(id) as any;
  if (!row) {
    res.status(404).json({ error: 'Không tìm thấy khoản tạm ứng' });
    return;
  }
  const next = row.is_settled ? 0 : 1;
  db.prepare('UPDATE salary_advances SET is_settled = ? WHERE id = ?').run(next, id);
  res.json({ ok: true, is_settled: next });
});

app.delete('/api/salary-advances/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM salary_advances WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// -------------------- ATTENDANCE & PAYROLL --------------------
app.get('/api/attendance', (req, res) => {
  const user = req.user!;
  const { month, employee_id, event_id, status } = req.query;
  const conditions: string[] = [];
  const params: any[] = [];

  if (!isAdmin(user.role)) {
    conditions.push('a.employee_id = ?');
    params.push(user.id);
  } else if (employee_id === 'casual') {
    conditions.push('a.is_casual = 1');
  } else if (employee_id) {
    conditions.push('a.employee_id = ?');
    params.push(Number(employee_id));
  }

  if (month && typeof month === 'string') {
    conditions.push('substr(a.check_in, 1, 7) = ?');
    params.push(month);
  }
  if (event_id === 'workshop') {
    conditions.push('a.event_id IS NULL');
  } else if (event_id) {
    conditions.push('a.event_id = ?');
    params.push(Number(event_id));
  }
  if (status && typeof status === 'string' && status !== 'all') {
    conditions.push('a.status = ?');
    params.push(status);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db.prepare(`
    SELECT
      a.*,
      COALESCE(emp.name, a.casual_name) AS employee_name,
      CASE WHEN a.is_casual = 1 THEN 'VÃNG LAI' ELSE emp.code END AS employee_code,
      CASE WHEN a.is_casual = 1 THEN 'casual' ELSE emp.role END AS employee_role,
      ev.name AS event_name,
      ev.code AS event_code
    FROM attendance_logs a
    LEFT JOIN employees emp ON emp.id = a.employee_id
    LEFT JOIN events ev ON ev.id = a.event_id
    ${whereClause}
    ORDER BY
      CASE WHEN a.status = 'working' THEN 0 ELSE 1 END ASC,
      a.check_in DESC
  `).all(...params);

  res.json(rows);
});

app.post('/api/attendance/preview', (req, res) => {
  const settings = getSettings();
  const user = req.user!;
  const isCasual = Boolean(req.body.is_casual) && !req.body.employee_id;
  const targetEmpId = isCasual
    ? null
    : isAdmin(user.role) || isLeader(user.role)
    ? Number(req.body.employee_id || user.id)
    : user.id;

  const {
    event_id,
    check_in,
    check_out,
    break_minutes = 0,
    custom_day_rate,
    custom_night_rate,
    custom_multiplier,
    custom_allowance,
    expense_amount = 0,
    manual_total_pay,
  } = req.body;

  const rates = getEmployeeRates(targetEmpId);
  const mods = getEventPayModifiers(event_id ? Number(event_id) : null);

  const appliedDayRate =
    isAdmin(user.role) && custom_day_rate != null && custom_day_rate !== ''
      ? Number(custom_day_rate)
      : rates.dayRate;
  const appliedNightRate =
    isAdmin(user.role) && custom_night_rate != null && custom_night_rate !== ''
      ? Number(custom_night_rate)
      : rates.nightRate;
  const multiplier =
    custom_multiplier != null && custom_multiplier !== ''
      ? Number(custom_multiplier)
      : mods.multiplier;
  const allowance =
    custom_allowance != null && custom_allowance !== ''
      ? Number(custom_allowance)
      : mods.allowance;
  const cleanExpense = Math.max(0, Math.round(Number(expense_amount || 0)));

  const split = calculateSplitHours(
    check_in,
    check_out,
    settings.day_start,
    settings.night_start,
    Number(break_minutes || 0)
  );

  const totalPay = calculateTotalPay({
    dayHours: split.dayHours,
    nightHours: split.nightHours,
    appliedDayRate,
    appliedNightRate,
    multiplier,
    allowance,
    expenseAmount: cleanExpense,
    manualTotalPay:
      isAdmin(user.role) && manual_total_pay !== undefined && manual_total_pay !== ''
        ? manual_total_pay
        : null,
  });

  res.json({
    ...split,
    appliedDayRate: isAdmin(user.role) || targetEmpId === user.id || isCasual ? appliedDayRate : 0,
    appliedNightRate:
      isAdmin(user.role) || targetEmpId === user.id || isCasual ? appliedNightRate : 0,
    multiplier,
    allowance,
    expenseAmount: cleanExpense,
    totalPay: isAdmin(user.role) || targetEmpId === user.id || isCasual ? totalPay : 0,
  });
});

// Batch Import Rows (from Manual Timesheet CSV / Note or Quick Single-Line Entry!)
app.post('/api/attendance/import-rows', (req, res) => {
  try {
    const user = req.user!;
    if (!isAdmin(user.role) && !isLeader(user.role)) {
      res.status(403).json({
        error: 'Chỉ Quản lý hoặc Đội trưởng mới có quyền nhập bảng công nhanh / CSV!',
      });
      return;
    }

    const settings = getSettings();
    const {
      employee_id = null,
      casual_name = '',
      casual_pay_info = '',
      default_event_id = null,
      approve_immediately = false,
      rows = [],
    } = req.body;

    const linkedEmpId = employee_id ? Number(employee_id) : null;
    if (!linkedEmpId && !String(casual_name).trim()) {
      res.status(400).json({ error: 'Vui lòng chọn nhân sự hoặc nhập tên nhân sự vãng lai!' });
      return;
    }

    if (!Array.isArray(rows) || rows.length === 0) {
      res.status(400).json({ error: 'Không có dòng chấm công hợp lệ nào để lưu!' });
      return;
    }

    const rates = getEmployeeRates(linkedEmpId);
    const finalStatus = isAdmin(user.role) && approve_immediately ? 'approved' : 'pending';

    const insertStmt = db.prepare(`
      INSERT INTO attendance_logs (
        employee_id, is_casual, casual_name, casual_pay_info,
        event_id, work_type, check_in, check_out, break_minutes,
        day_hours, night_hours, total_hours, applied_day_rate, applied_night_rate,
        multiplier, allowance, expense_amount, expense_note, advance_amount,
        is_manual_override, manual_total_pay, total_pay,
        payment_status, paid_at, gps_location, created_by, status, note
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, 'unpaid', NULL, ?, ?, ?, ?
      )
    `);

    let insertedCount = 0;
    db.exec('BEGIN TRANSACTION;');
    try {
      for (const r of rows) {
        const rowEvId =
          r.event_id !== undefined
            ? r.event_id
              ? Number(r.event_id)
              : null
            : r.work_type === 'workshop'
            ? null
            : default_event_id
            ? Number(default_event_id)
            : null;

        const split = calculateSplitHours(
          r.check_in,
          r.check_out,
          settings.day_start,
          settings.night_start,
          Number(r.break_minutes || 0)
        );
        if (split.totalHours <= 0) continue;

        const mods = getEventPayModifiers(rowEvId);
        const expAmt = Math.max(0, Math.round(Number(r.expense_amount || 0)));
        const expNote = String(r.expense_note || '').trim();
        const advAmt = Math.max(0, Math.round(Number(r.advance_amount || 0)));

        const totalPay = calculateTotalPay({
          dayHours: split.dayHours,
          nightHours: split.nightHours,
          appliedDayRate: rates.dayRate,
          appliedNightRate: rates.nightRate,
          multiplier: mods.multiplier,
          allowance: mods.allowance,
          expenseAmount: expAmt,
        });

        insertStmt.run(
          linkedEmpId,
          linkedEmpId ? 0 : 1,
          linkedEmpId ? '' : String(casual_name).trim(),
          linkedEmpId ? '' : String(casual_pay_info || '').trim(),
          rowEvId,
          r.work_type || 'workshop',
          r.check_in,
          r.check_out,
          Number(r.break_minutes || 0),
          split.dayHours,
          split.nightHours,
          split.totalHours,
          rates.dayRate,
          rates.nightRate,
          mods.multiplier,
          mods.allowance,
          expAmt,
          expNote,
          advAmt,
          totalPay,
          `Ghi sổ / Import bởi ${user.name}`,
          isAdmin(user.role) ? 'manager' : 'leader',
          finalStatus,
          String(r.note || '').trim()
        );
        insertedCount++;
      }
      db.exec('COMMIT;');
    } catch (e) {
      db.exec('ROLLBACK;');
      throw e;
    }

    res.json({ ok: true, count: insertedCount });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/attendance/casual', (req, res) => {
  try {
    const user = req.user!;
    if (!isAdmin(user.role) && !isLeader(user.role)) {
      res.status(403).json({
        error: 'Chỉ Quản lý hoặc Đội trưởng mới có quyền ghi nhận công nhân sự vãng lai!',
      });
      return;
    }

    const settings = getSettings();
    const {
      employee_id = null,
      casual_name = '',
      casual_pay_info = '',
      event_id = null,
      work_type = 'setup',
      check_in,
      check_out,
      break_minutes = 0,
      applied_day_rate,
      applied_night_rate,
      allowance,
      expense_amount = 0,
      expense_note = '',
      advance_amount = 0,
      manual_total_pay = null,
      paid_now = false,
      note = '',
    } = req.body;

    // If picked from Sổ Vãng lai (employee_id provided), link directly to employee_id so month-end payroll merges cleanly!
    const linkedEmpId = employee_id ? Number(employee_id) : null;

    if (!linkedEmpId && !String(casual_name).trim()) {
      res.status(400).json({ error: 'Vui lòng chọn hoặc nhập họ tên người làm vãng lai!' });
      return;
    }

    if (isLeader(user.role)) {
      if (!event_id || !isAssignedToEvent(user.id, Number(event_id))) {
        res.status(403).json({
          error: 'Đội trưởng chỉ được ghi nhận thợ vãng lai cho Show/Tiệc mình phụ trách!',
        });
        return;
      }
    }

    const split = calculateSplitHours(
      check_in,
      check_out,
      settings.day_start,
      settings.night_start,
      Number(break_minutes || 0)
    );

    if (split.totalHours <= 0) {
      res.status(400).json({ error: 'Giờ Kết thúc phải lớn hơn Giờ Bắt đầu!' });
      return;
    }

    const empRates = getEmployeeRates(linkedEmpId);
    const mods = getEventPayModifiers(event_id ? Number(event_id) : null);
    const dayRate =
      isAdmin(user.role) && applied_day_rate != null && applied_day_rate !== ''
        ? Number(applied_day_rate)
        : empRates.dayRate;
    const nightRate =
      isAdmin(user.role) && applied_night_rate != null && applied_night_rate !== ''
        ? Number(applied_night_rate)
        : empRates.nightRate;
    const finalAllowance =
      isAdmin(user.role) && allowance != null && allowance !== ''
        ? Number(allowance)
        : mods.allowance;
    const cleanExpense = Math.max(0, Math.round(Number(expense_amount || 0)));
    const cleanAdvance = Math.max(0, Math.round(Number(advance_amount || 0)));
    const cleanManualTotal =
      isAdmin(user.role) && manual_total_pay !== null && manual_total_pay !== ''
        ? Number(manual_total_pay)
        : null;

    const totalPay = calculateTotalPay({
      dayHours: split.dayHours,
      nightHours: split.nightHours,
      appliedDayRate: dayRate,
      appliedNightRate: nightRate,
      multiplier: mods.multiplier,
      allowance: finalAllowance,
      expenseAmount: cleanExpense,
      manualTotalPay: cleanManualTotal,
    });

    const isPaidNow = isAdmin(user.role) && Boolean(paid_now);
    const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);

    const info = db.prepare(`
      INSERT INTO attendance_logs (
        employee_id, is_casual, casual_name, casual_pay_info,
        event_id, work_type, check_in, check_out, break_minutes,
        day_hours, night_hours, total_hours, applied_day_rate, applied_night_rate,
        multiplier, allowance, expense_amount, expense_note, advance_amount,
        is_manual_override, manual_total_pay, total_pay,
        payment_status, paid_at, gps_location, created_by, status, note
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
    `).run(
      linkedEmpId,
      linkedEmpId ? 0 : 1,
      linkedEmpId ? '' : String(casual_name).trim(),
      linkedEmpId ? '' : String(casual_pay_info || '').trim(),
      event_id ? Number(event_id) : null,
      work_type,
      check_in,
      check_out,
      Number(break_minutes || 0),
      split.dayHours,
      split.nightHours,
      split.totalHours,
      dayRate,
      nightRate,
      mods.multiplier,
      finalAllowance,
      cleanExpense,
      String(expense_note || '').trim(),
      cleanAdvance,
      cleanManualTotal != null ? 1 : 0,
      cleanManualTotal,
      totalPay,
      isPaidNow ? 'paid' : 'unpaid',
      isPaidNow ? nowLocal : null,
      `Kêu thêm vãng lai (nhập bởi ${user.name})`,
      isAdmin(user.role) ? 'manager' : 'leader',
      isPaidNow ? 'approved' : 'pending',
      String(note || '').trim()
    );

    res.json({ id: info.lastInsertRowid, ...split, totalPay });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/attendance/:id/toggle-payment', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const row = db
    .prepare('SELECT payment_status, status FROM attendance_logs WHERE id = ?')
    .get(id) as any;
  if (!row) {
    res.status(404).json({ error: 'Không tìm thấy bản ghi công' });
    return;
  }

  const nextPayment = row.payment_status === 'paid' ? 'unpaid' : 'paid';
  const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
  const nextStatus = nextPayment === 'paid' && row.status === 'pending' ? 'approved' : row.status;

  db.prepare(`
    UPDATE attendance_logs
    SET payment_status = ?, paid_at = ?, status = ?
    WHERE id = ?
  `).run(nextPayment, nextPayment === 'paid' ? nowLocal : null, nextStatus, id);

  res.json({ ok: true, payment_status: nextPayment });
});

app.post('/api/attendance/check-in', (req, res) => {
  try {
    const user = req.user!;
    const targetEmpId =
      isAdmin(user.role) && req.body.employee_id ? Number(req.body.employee_id) : user.id;
    const {
      event_id = null,
      work_type = 'workshop',
      check_in,
      gps_location = '',
      note = '',
    } = req.body;

    if (event_id && !isPlanner(user.role) && !isAssignedToEvent(targetEmpId, Number(event_id))) {
      res.status(403).json({ error: 'Bạn chỉ được chấm công vào các Show/Tiệc đã được phân công!' });
      return;
    }

    const existing = db
      .prepare(`SELECT id FROM attendance_logs WHERE employee_id = ? AND status = 'working'`)
      .get(targetEmpId) as any;
    if (existing) {
      res.status(400).json({ error: 'Đang có ca làm việc chưa bấm Kết thúc ca (Check-out)!' });
      return;
    }

    const rates = getEmployeeRates(targetEmpId);
    const mods = getEventPayModifiers(event_id ? Number(event_id) : null);
    const nowLocal =
      check_in ||
      new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);

    const info = db.prepare(`
      INSERT INTO attendance_logs (
        employee_id, is_casual, casual_name, casual_pay_info,
        event_id, work_type, check_in, check_out, break_minutes,
        day_hours, night_hours, total_hours, applied_day_rate, applied_night_rate,
        multiplier, allowance, expense_amount, expense_note, advance_amount,
        is_manual_override, manual_total_pay, total_pay,
        payment_status, paid_at, gps_location, created_by, status, note
      ) VALUES (?, 0, '', '', ?, ?, ?, NULL, 0, 0, 0, 0, ?, ?, ?, ?, 0, '', 0, 0, NULL, 0, 'unpaid', NULL, ?, ?, 'working', ?)
    `).run(
      targetEmpId,
      event_id ? Number(event_id) : null,
      work_type,
      nowLocal,
      rates.dayRate,
      rates.nightRate,
      mods.multiplier,
      mods.allowance,
      gps_location,
      isAdmin(user.role) && targetEmpId !== user.id ? 'manager' : 'self',
      note
    );

    res.json({ id: info.lastInsertRowid });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/attendance/:id/check-out', (req, res) => {
  try {
    const user = req.user!;
    const id = Number(req.params.id);
    const log = db.prepare('SELECT * FROM attendance_logs WHERE id = ?').get(id) as any;
    if (!log) {
      res.status(404).json({ error: 'Không tìm thấy ca làm việc' });
      return;
    }

    if (!isAdmin(user.role) && log.employee_id !== user.id) {
      res.status(403).json({ error: 'Bạn không có quyền kết thúc ca của người khác!' });
      return;
    }

    const settings = getSettings();
    const checkOutTime =
      req.body.check_out ||
      new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const breakMinutes = Number(req.body.break_minutes ?? log.break_minutes ?? 0);
    const expenseAmount = Math.max(
      0,
      Math.round(Number(req.body.expense_amount ?? log.expense_amount ?? 0))
    );
    const expenseNote = String(req.body.expense_note ?? log.expense_note ?? '').trim();

    const split = calculateSplitHours(
      log.check_in,
      checkOutTime,
      settings.day_start,
      settings.night_start,
      breakMinutes
    );

    if (split.totalHours <= 0) {
      res.status(400).json({ error: 'Giờ Ra phải lớn hơn Giờ Vào!' });
      return;
    }

    const totalPay = calculateTotalPay({
      dayHours: split.dayHours,
      nightHours: split.nightHours,
      appliedDayRate: Number(log.applied_day_rate),
      appliedNightRate: Number(log.applied_night_rate),
      multiplier: Number(log.multiplier || 1),
      allowance: Number(log.allowance || 0),
      expenseAmount,
    });

    const nextNote = req.body.note != null ? req.body.note : log.note;

    db.prepare(`
      UPDATE attendance_logs
      SET check_out = ?, break_minutes = ?, day_hours = ?, night_hours = ?, total_hours = ?,
          expense_amount = ?, expense_note = ?, total_pay = ?, status = 'pending', note = ?
      WHERE id = ?
    `).run(
      checkOutTime,
      breakMinutes,
      split.dayHours,
      split.nightHours,
      split.totalHours,
      expenseAmount,
      expenseNote,
      totalPay,
      nextNote,
      id
    );

    res.json({ ok: true, ...split, expenseAmount, totalPay });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/attendance/bulk', (req, res) => {
  try {
    const user = req.user!;
    if (!isAdmin(user.role) && !isLeader(user.role)) {
      res.status(403).json({ error: 'Chỉ Quản lý hoặc Đội trưởng mới có quyền chấm công nhóm!' });
      return;
    }

    const settings = getSettings();
    const {
      employee_ids = [],
      event_id = null,
      work_type = 'setup',
      check_in,
      check_out,
      break_minutes = 0,
      custom_multiplier,
      custom_allowance,
      note = '',
    } = req.body;

    if (isLeader(user.role)) {
      if (!event_id || !isAssignedToEvent(user.id, Number(event_id))) {
        res.status(403).json({
          error: 'Đội trưởng chỉ được chấm công nhóm cho các Show/Tiệc mình được phân công phụ trách!',
        });
        return;
      }
    }

    if (!Array.isArray(employee_ids) || employee_ids.length === 0) {
      res.status(400).json({ error: 'Vui lòng chọn ít nhất 1 nhân sự!' });
      return;
    }

    const split = calculateSplitHours(
      check_in,
      check_out,
      settings.day_start,
      settings.night_start,
      Number(break_minutes || 0)
    );

    if (split.totalHours <= 0) {
      res.status(400).json({ error: 'Khoảng thời gian Vào - Ra không hợp lệ!' });
      return;
    }

    const mods = getEventPayModifiers(event_id ? Number(event_id) : null);
    const multiplier =
      isAdmin(user.role) && custom_multiplier != null && custom_multiplier !== ''
        ? Number(custom_multiplier)
        : mods.multiplier;
    const allowance =
      isAdmin(user.role) && custom_allowance != null && custom_allowance !== ''
        ? Number(custom_allowance)
        : mods.allowance;

    const insertStmt = db.prepare(`
      INSERT INTO attendance_logs (
        employee_id, is_casual, casual_name, casual_pay_info,
        event_id, work_type, check_in, check_out, break_minutes,
        day_hours, night_hours, total_hours, applied_day_rate, applied_night_rate,
        multiplier, allowance, expense_amount, expense_note, advance_amount,
        is_manual_override, manual_total_pay, total_pay,
        payment_status, paid_at, gps_location, created_by, status, note
      ) VALUES (?, 0, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', 0, 0, NULL, ?, 'unpaid', NULL, ?, ?, 'pending', ?)
    `);

    db.exec('BEGIN TRANSACTION;');
    try {
      for (const empId of employee_ids) {
        const rates = getEmployeeRates(Number(empId));
        const totalPay = calculateTotalPay({
          dayHours: split.dayHours,
          nightHours: split.nightHours,
          appliedDayRate: rates.dayRate,
          appliedNightRate: rates.nightRate,
          multiplier,
          allowance,
        });

        insertStmt.run(
          Number(empId),
          event_id ? Number(event_id) : null,
          work_type,
          check_in,
          check_out,
          Number(break_minutes || 0),
          split.dayHours,
          split.nightHours,
          split.totalHours,
          rates.dayRate,
          rates.nightRate,
          multiplier,
          allowance,
          totalPay,
          `Chấm nhóm bởi ${user.name}`,
          isAdmin(user.role) ? 'manager' : 'leader',
          note
        );
      }
      db.exec('COMMIT;');
    } catch (e) {
      db.exec('ROLLBACK;');
      throw e;
    }

    res.json({ ok: true, count: employee_ids.length });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/attendance/:id', requireAdmin, (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM attendance_logs WHERE id = ?').get(id) as any;
    if (!existing) {
      res.status(404).json({ error: 'Không tìm thấy bản ghi công' });
      return;
    }

    const settings = getSettings();
    const {
      casual_name = existing.casual_name,
      casual_pay_info = existing.casual_pay_info,
      event_id = existing.event_id,
      work_type = existing.work_type,
      check_in = existing.check_in,
      check_out = existing.check_out,
      break_minutes = existing.break_minutes,
      applied_day_rate = existing.applied_day_rate,
      applied_night_rate = existing.applied_night_rate,
      multiplier = existing.multiplier,
      allowance = existing.allowance,
      expense_amount = existing.expense_amount,
      expense_note = existing.expense_note,
      advance_amount = existing.advance_amount,
      is_manual_override = existing.is_manual_override,
      day_hours: manualDayHours,
      night_hours: manualNightHours,
      manual_total_pay = null,
      payment_status = existing.payment_status,
      status = existing.status,
      note = existing.note,
    } = req.body;

    let dayHours = Number(existing.day_hours || 0);
    let nightHours = Number(existing.night_hours || 0);
    let totalHours = Number(existing.total_hours || 0);

    if (check_out) {
      if (is_manual_override && manualDayHours != null && manualNightHours != null) {
        dayHours = Number(manualDayHours);
        nightHours = Number(manualNightHours);
        totalHours = Math.round((dayHours + nightHours) * 100) / 100;
      } else {
        const split = calculateSplitHours(
          check_in,
          check_out,
          settings.day_start,
          settings.night_start,
          Number(break_minutes || 0)
        );
        dayHours = split.dayHours;
        nightHours = split.nightHours;
        totalHours = split.totalHours;
      }
    }

    const cleanExpense = Math.max(0, Math.round(Number(expense_amount || 0)));
    const cleanAdvance = Math.max(0, Math.round(Number(advance_amount || 0)));
    const cleanManualTotal =
      is_manual_override && manual_total_pay !== null && manual_total_pay !== ''
        ? Number(manual_total_pay)
        : null;

    const totalPay = check_out
      ? calculateTotalPay({
          dayHours,
          nightHours,
          appliedDayRate: Number(applied_day_rate),
          appliedNightRate: Number(applied_night_rate),
          multiplier: Number(multiplier || 1),
          allowance: Number(allowance || 0),
          expenseAmount: cleanExpense,
          manualTotalPay: cleanManualTotal,
        })
      : 0;

    const finalStatus = check_out && status === 'working' ? 'pending' : status;
    const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
    const nextPaidAt = payment_status === 'paid' ? existing.paid_at || nowLocal : null;

    db.prepare(`
      UPDATE attendance_logs
      SET casual_name = ?, casual_pay_info = ?, event_id = ?, work_type = ?,
          check_in = ?, check_out = ?, break_minutes = ?,
          day_hours = ?, night_hours = ?, total_hours = ?,
          applied_day_rate = ?, applied_night_rate = ?, multiplier = ?, allowance = ?,
          expense_amount = ?, expense_note = ?, advance_amount = ?,
          is_manual_override = ?, manual_total_pay = ?, total_pay = ?,
          payment_status = ?, paid_at = ?, status = ?, note = ?
      WHERE id = ?
    `).run(
      casual_name || '',
      casual_pay_info || '',
      event_id ? Number(event_id) : null,
      work_type,
      check_in,
      check_out || null,
      Number(break_minutes || 0),
      dayHours,
      nightHours,
      totalHours,
      Number(applied_day_rate),
      Number(applied_night_rate),
      Number(multiplier || 1),
      Number(allowance || 0),
      cleanExpense,
      String(expense_note || '').trim(),
      cleanAdvance,
      is_manual_override ? 1 : 0,
      cleanManualTotal,
      totalPay,
      payment_status || 'unpaid',
      nextPaidAt,
      finalStatus,
      note || '',
      id
    );

    res.json({ ok: true });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/attendance/approve-all', requireAdmin, (req, res) => {
  const { month } = req.body || {};
  if (month) {
    db.prepare(
      `UPDATE attendance_logs SET status = 'approved' WHERE status = 'pending' AND substr(check_in, 1, 7) = ?`
    ).run(month);
  } else {
    db.prepare(`UPDATE attendance_logs SET status = 'approved' WHERE status = 'pending'`).run();
  }
  res.json({ ok: true });
});

app.delete('/api/attendance/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM attendance_logs WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// -------------------- CHECKLIST TEMPLATES (COMBO MẪU) --------------------
app.get('/api/checklist-templates', requirePlanner, (_req, res) => {
  const tpls = db.prepare(`SELECT * FROM checklist_templates ORDER BY id ASC`).all() as any[];
  const itemQuery = db.prepare(`
    SELECT
      ti.*,
      CASE WHEN ti.is_custom = 1 THEN ti.custom_name ELSE i.name END AS item_name,
      CASE WHEN ti.is_custom = 1 THEN ti.custom_unit ELSE i.unit END AS unit
    FROM checklist_template_items ti
    LEFT JOIN inventory_items i ON i.id = ti.item_id
    WHERE ti.template_id = ?
    ORDER BY ti.section_name ASC, ti.id ASC
  `);

  const enriched = tpls.map((t) => {
    const items = itemQuery.all(t.id) as any[];
    return {
      ...t,
      item_count: items.length,
      items,
    };
  });
  res.json(enriched);
});

app.post('/api/events/:id/apply-template', requirePlanner, (req, res) => {
  try {
    const eventId = Number(req.params.id);
    const templateId = Number(req.body.template_id);
    const tplItems = db
      .prepare('SELECT * FROM checklist_template_items WHERE template_id = ?')
      .all(templateId) as any[];

    if (tplItems.length === 0) {
      res.status(400).json({ error: 'Mẫu Checklist này chưa có vật dụng nào!' });
      return;
    }

    db.exec('BEGIN TRANSACTION;');
    try {
      for (const ti of tplItems) {
        if (ti.is_custom === 1 || !ti.item_id) {
          const existsCustom = db
            .prepare(
              `SELECT id FROM event_items WHERE event_id = ? AND is_custom = 1 AND custom_name = ?`
            )
            .get(eventId, ti.custom_name);
          if (!existsCustom) {
            db.prepare(`
              INSERT INTO event_items (
                event_id, item_id, is_custom, section_name, custom_name, custom_unit, custom_location, planned_qty, status
              ) VALUES (?, NULL, 1, ?, ?, ?, 'Khu tập kết', ?, 'planned')
            `).run(
              eventId,
              ti.section_name || 'Sảnh đón & Cổng hoa',
              ti.custom_name,
              ti.custom_unit || 'Cái',
              ti.default_qty || 1
            );
          }
        } else {
          const existing = db
            .prepare(
              `SELECT id, status FROM event_items WHERE event_id = ? AND item_id = ? AND is_custom = 0`
            )
            .get(eventId, ti.item_id) as any;
          if (!existing) {
            db.prepare(`
              INSERT INTO event_items (
                event_id, item_id, is_custom, section_name, planned_qty, status
              ) VALUES (?, ?, 0, ?, ?, 'planned')
            `).run(
              eventId,
              ti.item_id,
              ti.section_name || 'Sân khấu & Backdrop',
              ti.default_qty || 1
            );
          }
        }
      }
      db.exec('COMMIT;');
    } catch (e) {
      db.exec('ROLLBACK;');
      throw e;
    }

    res.json({
      ok: true,
      items: getEventItemsWithConflicts(eventId, !isAdmin(req.user!.role)),
    });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/events/:id/save-as-template', requirePlanner, (req, res) => {
  try {
    const eventId = Number(req.params.id);
    const { name = '', description = '' } = req.body;
    if (!String(name).trim()) {
      res.status(400).json({ error: 'Vui lòng nhập tên Mẫu Checklist!' });
      return;
    }

    const ev = db.prepare('SELECT event_type FROM events WHERE id = ?').get(eventId) as any;
    const items = db.prepare('SELECT * FROM event_items WHERE event_id = ?').all(eventId) as any[];
    if (items.length === 0) {
      res.status(400).json({ error: 'Checklist hiện tại đang trống, chưa thể lưu thành mẫu!' });
      return;
    }

    db.exec('BEGIN TRANSACTION;');
    let tplId = 0;
    try {
      const info = db
        .prepare(
          `INSERT INTO checklist_templates (name, event_type, description) VALUES (?, ?, ?)`
        )
        .run(String(name).trim(), ev?.event_type || 'wedding', String(description || '').trim());
      tplId = Number(info.lastInsertRowid);

      const ins = db.prepare(`
        INSERT INTO checklist_template_items (
          template_id, item_id, is_custom, custom_name, custom_unit, section_name, default_qty
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const it of items) {
        ins.run(
          tplId,
          it.is_custom ? null : it.item_id,
          it.is_custom ? 1 : 0,
          it.custom_name || '',
          it.custom_unit || 'Cái',
          it.section_name || 'Sân khấu & Backdrop',
          it.planned_qty || 1
        );
      }
      db.exec('COMMIT;');
    } catch (e) {
      db.exec('ROLLBACK;');
      throw e;
    }

    res.json({ ok: true, id: tplId });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/checklist-templates/:id', requirePlanner, (req, res) => {
  db.prepare('DELETE FROM checklist_templates WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// -------------------- EVENTS & CHECKLIST WORKFLOW --------------------
app.get('/api/events', (req, res) => {
  const user = req.user!;

  if (isPlanner(user.role)) {
    const events = db.prepare(`
      SELECT
        e.*,
        COALESCE((SELECT COUNT(*) FROM event_assignments ea WHERE ea.event_id = e.id), 0) AS assigned_count,
        COALESCE((SELECT SUM(total_pay) FROM attendance_logs a WHERE a.event_id = e.id), 0) AS labor_cost,
        COALESCE((SELECT COUNT(*) FROM event_items ei WHERE ei.event_id = e.id), 0) AS item_count,
        COALESCE((SELECT COUNT(*) FROM event_items ei WHERE ei.event_id = e.id AND ei.is_picked = 1), 0) AS picked_count,
        COALESCE((SELECT COUNT(*) FROM event_items ei WHERE ei.event_id = e.id AND ei.teardown_checked = 1), 0) AS teardown_checked_count,
        COALESCE((SELECT SUM(rental_cost) FROM sub_rentals sr WHERE sr.event_id = e.id), 0) AS sub_rental_cost,
        COALESCE((
          SELECT SUM(
            CASE
              WHEN i.item_type = 'consumable' AND ei.status IN ('checked_out', 'returned')
                THEN (ei.exported_qty - ei.returned_good_qty) * i.unit_cost
              WHEN i.item_type = 'consumable' AND ei.status = 'planned'
                THEN ei.planned_qty * i.unit_cost
              ELSE 0
            END
          )
          FROM event_items ei
          LEFT JOIN inventory_items i ON i.id = ei.item_id
          WHERE ei.event_id = e.id
        ), 0) AS consumable_cost,
        COALESCE((
          SELECT SUM((ei.damaged_qty * 0.3 + ei.lost_qty) * COALESCE(i.unit_cost, 0))
          FROM event_items ei
          LEFT JOIN inventory_items i ON i.id = ei.item_id
          WHERE ei.event_id = e.id
        ), 0) AS damage_cost
      FROM events e
      ORDER BY
        CASE
          WHEN e.status = 'checked_out' THEN 0
          WHEN e.status = 'in_progress' THEN 1
          WHEN e.status = 'planned' THEN 2
          ELSE 3
        END ASC,
        e.setup_start ASC
    `).all() as any[];

    const hideCosts = !isAdmin(user.role);
    const enriched = events.map((ev) => {
      const items = getEventItemsWithConflicts(ev.id, hideCosts);
      const conflictCount = items.filter((i) => i.shortage_qty > 0).length;
      return {
        ...ev,
        contract_value: isDirector(user.role) ? ev.contract_value : 0,
        labor_cost: hideCosts ? 0 : ev.labor_cost,
        consumable_cost: hideCosts ? 0 : ev.consumable_cost,
        damage_cost: hideCosts ? 0 : ev.damage_cost,
        sub_rental_cost: hideCosts ? 0 : ev.sub_rental_cost,
        conflict_count: conflictCount,
      };
    });

    res.json(enriched);
    return;
  }

  const assignedEvents = db.prepare(`
    SELECT
      e.id, e.code, e.name, e.event_type, e.venue, e.setup_start, e.event_time, e.teardown_end,
      e.leader_name, e.status, e.rate_multiplier, e.show_allowance, e.notes,
      ea.assigned_task AS my_assigned_task,
      ea.shift_note AS my_shift_note,
      COALESCE((SELECT COUNT(*) FROM event_items ei WHERE ei.event_id = e.id), 0) AS item_count,
      COALESCE((SELECT COUNT(*) FROM event_items ei WHERE ei.event_id = e.id AND ei.is_picked = 1), 0) AS picked_count,
      COALESCE((SELECT COUNT(*) FROM event_items ei WHERE ei.event_id = e.id AND ei.teardown_checked = 1), 0) AS teardown_checked_count,
      COALESCE((SELECT COUNT(*) FROM event_assignments ea2 WHERE ea2.event_id = e.id), 0) AS assigned_count
    FROM events e
    JOIN event_assignments ea ON ea.event_id = e.id AND ea.employee_id = ?
    ORDER BY
      CASE
        WHEN e.status = 'checked_out' THEN 0
        WHEN e.status = 'in_progress' THEN 1
        WHEN e.status = 'planned' THEN 2
        ELSE 3
      END ASC,
      e.setup_start ASC
  `).all(user.id) as any[];

  res.json(
    assignedEvents.map((ev) => ({
      ...ev,
      client_name: '',
      contract_value: 0,
      labor_cost: 0,
      consumable_cost: 0,
      damage_cost: 0,
      sub_rental_cost: 0,
      conflict_count: 0,
    }))
  );
});

app.get('/api/events/:id', (req, res) => {
  const user = req.user!;
  const id = Number(req.params.id);

  if (!canViewEvent(user, id)) {
    res.status(403).json({ error: 'Bạn không được phân công vào Show/Tiệc này!' });
    return;
  }

  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(id) as any;
  if (!event) {
    res.status(404).json({ error: 'Không tìm thấy Show/Tiệc' });
    return;
  }

  const rawAssignments = db.prepare(`
    SELECT
      ea.*,
      emp.code AS employee_code,
      emp.name AS employee_name,
      emp.phone AS employee_phone,
      emp.role AS employee_role,
      emp.specialty AS employee_specialty
    FROM event_assignments ea
    JOIN employees emp ON emp.id = ea.employee_id
    WHERE ea.event_id = ?
    ORDER BY
      CASE WHEN emp.role = 'leader' THEN 0 ELSE 1 END ASC,
      emp.name ASC
  `).all(id) as any[];

  // Staff overlap detection across concurrent events!
  const staffConflictQuery = db.prepare(`
    SELECT e.name
    FROM event_assignments ea2
    JOIN events e ON e.id = ea2.event_id
    WHERE ea2.employee_id = ?
      AND ea2.event_id != ?
      AND e.status NOT IN ('completed', 'cancelled')
      AND e.setup_start < ?
      AND e.teardown_end > ?
    LIMIT 1
  `);

  const assignments = rawAssignments.map((asg) => {
    let conflictingEventName: string | null = null;
    if (event.status !== 'completed' && event.status !== 'cancelled') {
      const ov = staffConflictQuery.get(
        asg.employee_id,
        id,
        event.teardown_end,
        event.setup_start
      ) as { name: string } | undefined;
      if (ov) conflictingEventName = ov.name;
    }
    return {
      ...asg,
      conflicting_event_name: isPlanner(user.role) ? conflictingEventName : null,
    };
  });

  if (isPlanner(user.role)) {
    const hideCosts = !isAdmin(user.role);
    const items = getEventItemsWithConflicts(id, hideCosts);
    const attendance = isAdmin(user.role)
      ? db
          .prepare(`
          SELECT
            a.*,
            COALESCE(emp.name, a.casual_name) AS employee_name,
            CASE WHEN a.is_casual = 1 THEN 'VÃNG LAI' ELSE emp.code END AS employee_code,
            CASE WHEN a.is_casual = 1 THEN 'casual' ELSE emp.role END AS employee_role
          FROM attendance_logs a
          LEFT JOIN employees emp ON emp.id = a.employee_id
          WHERE a.event_id = ?
          ORDER BY a.check_in DESC
        `)
          .all(id)
      : [];

    const subRentals = db
      .prepare(`SELECT * FROM sub_rentals WHERE event_id = ? ORDER BY due_date ASC`)
      .all(id);

    res.json({
      event: {
        ...event,
        contract_value: isDirector(user.role) ? event.contract_value : 0,
      },
      items,
      assignments,
      attendance,
      subRentals: hideCosts
        ? subRentals.map((sr: any) => ({ ...sr, rental_cost: 0, deposit_amount: 0 }))
        : subRentals,
    });
    return;
  }

  const items = getEventItemsWithConflicts(id, true);
  const ownAttendance = db.prepare(`
    SELECT a.*, emp.name AS employee_name, emp.code AS employee_code, emp.role AS employee_role
    FROM attendance_logs a
    JOIN employees emp ON emp.id = a.employee_id
    WHERE a.event_id = ? AND a.employee_id = ?
    ORDER BY a.check_in DESC
  `).all(id, user.id);

  res.json({
    event: {
      ...event,
      client_name: '',
      contract_value: 0,
    },
    items,
    assignments,
    attendance: ownAttendance,
    subRentals: [],
  });
});

app.post('/api/events/:id/assignments', requirePlanner, (req, res) => {
  try {
    const eventId = Number(req.params.id);
    const { employee_id, assigned_task = 'setup', shift_note = '' } = req.body;
    db.prepare(`
      INSERT INTO event_assignments (event_id, employee_id, assigned_task, shift_note)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(event_id, employee_id) DO UPDATE SET
        assigned_task = excluded.assigned_task,
        shift_note = excluded.shift_note
    `).run(eventId, Number(employee_id), assigned_task, shift_note.trim());

    res.json({ ok: true });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/events/:eventId/assignments/:assignId', requirePlanner, (req, res) => {
  db.prepare('DELETE FROM event_assignments WHERE id = ? AND event_id = ?').run(
    Number(req.params.assignId),
    Number(req.params.eventId)
  );
  res.json({ ok: true });
});

// Part-time / Crew Pick & Tick (Supports both 1-tap toggle AND Partial Pick quantity!)
app.post('/api/events/:eventId/items/:allocId/toggle-pick', (req, res) => {
  const user = req.user!;
  const eventId = Number(req.params.eventId);
  const allocId = Number(req.params.allocId);

  if (!canViewEvent(user, eventId)) {
    res.status(403).json({ error: 'Bạn không được phân công vào tiệc này!' });
    return;
  }

  const row = db
    .prepare('SELECT is_picked, planned_qty, picked_qty FROM event_items WHERE id = ? AND event_id = ?')
    .get(allocId, eventId) as any;
  if (!row) {
    res.status(404).json({ error: 'Không tìm thấy hạng mục vật dụng' });
    return;
  }

  let nextPickedQty: number;
  if (req.body && req.body.picked_qty !== undefined) {
    nextPickedQty = Math.max(0, Number(req.body.picked_qty));
  } else {
    nextPickedQty = row.is_picked ? 0 : Number(row.planned_qty);
  }

  const nextIsPicked = nextPickedQty >= Number(row.planned_qty) ? 1 : 0;
  const pickedTime = nextPickedQty > 0 ? formatNowShortVN() : '';
  const pickedBy = nextPickedQty > 0 ? user.name : '';

  db.prepare(`
    UPDATE event_items
    SET is_picked = ?, picked_qty = ?, picked_by = ?, picked_at = ?
    WHERE id = ? AND event_id = ?
  `).run(nextIsPicked, nextPickedQty, pickedBy, pickedTime, allocId, eventId);

  res.json({
    ok: true,
    is_picked: nextIsPicked,
    picked_qty: nextPickedQty,
    picked_by: pickedBy,
    picked_at: pickedTime,
  });
});

// Picker Note (Inline modal/popover, no window.prompt)
app.post('/api/events/:eventId/items/:allocId/pick-note', (req, res) => {
  const user = req.user!;
  const eventId = Number(req.params.eventId);
  const allocId = Number(req.params.allocId);

  if (!canViewEvent(user, eventId)) {
    res.status(403).json({ error: 'Bạn không được phân công vào tiệc này!' });
    return;
  }

  const note = String(req.body.pick_note || '').trim();
  db.prepare(`
    UPDATE event_items
    SET pick_note = ?
    WHERE id = ? AND event_id = ?
  `).run(note ? `${note} (${user.name})` : '', allocId, eventId);

  res.json({ ok: true });
});

// Venue Teardown Check (Kiểm đếm đồ lúc Dọn tiệc ngoài sảnh trước khi lên xe về kho!)
app.post('/api/events/:eventId/items/:allocId/toggle-teardown', (req, res) => {
  const user = req.user!;
  const eventId = Number(req.params.eventId);
  const allocId = Number(req.params.allocId);

  if (!canViewEvent(user, eventId)) {
    res.status(403).json({ error: 'Bạn không được phân công vào tiệc này!' });
    return;
  }

  const row = db
    .prepare('SELECT teardown_checked FROM event_items WHERE id = ? AND event_id = ?')
    .get(allocId, eventId) as any;
  if (!row) {
    res.status(404).json({ error: 'Không tìm thấy hạng mục vật dụng' });
    return;
  }

  const nextChecked = row.teardown_checked ? 0 : 1;
  db.prepare(`
    UPDATE event_items
    SET teardown_checked = ?, teardown_by = ?
    WHERE id = ? AND event_id = ?
  `).run(nextChecked, nextChecked ? `${user.name} (${formatNowShortVN()})` : '', allocId, eventId);

  res.json({ ok: true, teardown_checked: nextChecked });
});

app.post('/api/events', requirePlanner, (req, res) => {
  try {
    const {
      code,
      name,
      event_type = 'wedding',
      venue = '',
      client_name = '',
      setup_start,
      event_time,
      teardown_end,
      leader_name = '',
      rate_multiplier = 1.0,
      show_allowance = 0,
      contract_value = 0,
      notes = '',
    } = req.body;

    const finalCode = (code || '').trim() || `SHOW-${String(Date.now()).slice(-5)}`;
    const info = db.prepare(`
      INSERT INTO events (
        code, name, event_type, venue, client_name, setup_start, event_time, teardown_end,
        leader_name, status, rate_multiplier, show_allowance, contract_value, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'planned', ?, ?, ?, ?)
    `).run(
      finalCode,
      name.trim(),
      event_type,
      venue.trim(),
      client_name.trim(),
      setup_start,
      event_time || setup_start,
      teardown_end,
      leader_name.trim(),
      Number(rate_multiplier || 1.0),
      Number(show_allowance || 0),
      isDirector(req.user!.role) ? Number(contract_value || 0) : 0,
      notes.trim()
    );

    res.json({ id: info.lastInsertRowid });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/events/:id', requirePlanner, (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT contract_value FROM events WHERE id = ?').get(id) as any;
    const {
      code,
      name,
      event_type,
      venue,
      client_name,
      setup_start,
      event_time,
      teardown_end,
      leader_name,
      status,
      rate_multiplier,
      show_allowance,
      contract_value,
      notes,
    } = req.body;

    const nextContractVal = isDirector(req.user!.role)
      ? Number(contract_value ?? existing?.contract_value ?? 0)
      : Number(existing?.contract_value ?? 0);

    db.prepare(`
      UPDATE events
      SET code = ?, name = ?, event_type = ?, venue = ?, client_name = ?,
          setup_start = ?, event_time = ?, teardown_end = ?, leader_name = ?,
          status = ?, rate_multiplier = ?, show_allowance = ?, contract_value = ?, notes = ?
      WHERE id = ?
    `).run(
      code.trim(),
      name.trim(),
      event_type,
      venue.trim(),
      client_name.trim(),
      setup_start,
      event_time,
      teardown_end,
      leader_name.trim(),
      status,
      Number(rate_multiplier || 1.0),
      Number(show_allowance || 0),
      nextContractVal,
      (notes || '').trim(),
      id
    );
    res.json({ ok: true });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/events/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  db.exec('BEGIN TRANSACTION;');
  try {
    const checkedOutConsumables = db.prepare(`
      SELECT ei.item_id, ei.exported_qty
      FROM event_items ei
      JOIN inventory_items i ON i.id = ei.item_id
      WHERE ei.event_id = ? AND ei.status = 'checked_out' AND i.item_type = 'consumable'
    `).all(id) as any[];

    for (const row of checkedOutConsumables) {
      db.prepare('UPDATE inventory_items SET total_quantity = total_quantity + ? WHERE id = ?').run(
        row.exported_qty,
        row.item_id
      );
    }

    db.prepare('DELETE FROM events WHERE id = ?').run(id);
    db.exec('COMMIT;');
    res.json({ ok: true });
  } catch (err: any) {
    db.exec('ROLLBACK;');
    res.status(400).json({ error: err.message });
  }
});

// Checklist Builder: Supports Section Name, Bulk Warehouse Items, AND Custom Ad-hoc Items!
app.post('/api/events/:id/items', requirePlanner, (req, res) => {
  try {
    const eventId = Number(req.params.id);
    const hideCosts = !isAdmin(req.user!.role);

    const upsertWarehouseItem = (itemId: number, qty: number, sectionName?: string) => {
      const existing = db
        .prepare(
          'SELECT id, status, section_name FROM event_items WHERE event_id = ? AND item_id = ? AND is_custom = 0'
        )
        .get(eventId, itemId) as any;

      const sec = sectionName || existing?.section_name || 'Sân khấu & Backdrop';

      if (existing) {
        if (existing.status === 'planned') {
          db.prepare('UPDATE event_items SET planned_qty = ?, section_name = ? WHERE id = ?').run(
            qty,
            sec,
            existing.id
          );
        }
      } else {
        db.prepare(`
          INSERT INTO event_items (event_id, item_id, is_custom, section_name, planned_qty, status)
          VALUES (?, ?, 0, ?, ?, 'planned')
        `).run(eventId, itemId, sec, qty);
      }
    };

    if (Array.isArray(req.body.items)) {
      const batchSection = req.body.section_name ? String(req.body.section_name).trim() : undefined;
      db.exec('BEGIN TRANSACTION;');
      try {
        for (const entry of req.body.items) {
          const qty = Number(entry.planned_qty || 0);
          if (entry.item_id && qty > 0) {
            upsertWarehouseItem(
              Number(entry.item_id),
              qty,
              entry.section_name || batchSection
            );
          }
        }
        db.exec('COMMIT;');
      } catch (e) {
        db.exec('ROLLBACK;');
        throw e;
      }
      res.json({ items: getEventItemsWithConflicts(eventId, hideCosts) });
      return;
    }

    if (req.body.is_custom) {
      const customName = String(req.body.custom_name || '').trim();
      if (!customName) {
        res.status(400).json({ error: 'Vui lòng nhập tên đồ cần mang đi!' });
        return;
      }
      const qty = Math.max(1, Number(req.body.planned_qty || 1));
      const unit = String(req.body.custom_unit || 'Cái').trim() || 'Cái';
      const loc = String(req.body.custom_location || 'Khu tập kết').trim() || 'Khu tập kết';
      const sec = String(req.body.section_name || 'Sảnh đón & Cổng hoa').trim();

      db.prepare(`
        INSERT INTO event_items (
          event_id, item_id, is_custom, section_name, custom_name, custom_unit, custom_location, planned_qty, status
        ) VALUES (?, NULL, 1, ?, ?, ?, ?, ?, 'planned')
      `).run(eventId, sec, customName, unit, loc, qty);

      res.json({ items: getEventItemsWithConflicts(eventId, hideCosts) });
      return;
    }

    const { item_id, planned_qty, section_name } = req.body;
    upsertWarehouseItem(Number(item_id), Math.max(1, Number(planned_qty || 1)), section_name);
    res.json({ items: getEventItemsWithConflicts(eventId, hideCosts) });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/events/:eventId/items/:allocId', requirePlanner, (req, res) => {
  const eventId = Number(req.params.eventId);
  const allocId = Number(req.params.allocId);
  const alloc = db.prepare(`
    SELECT ei.*, i.item_type
    FROM event_items ei
    LEFT JOIN inventory_items i ON i.id = ei.item_id
    WHERE ei.id = ? AND ei.event_id = ?
  `).get(allocId, eventId) as any;

  if (alloc && alloc.status === 'checked_out' && alloc.item_id && alloc.item_type === 'consumable') {
    db.prepare('UPDATE inventory_items SET total_quantity = total_quantity + ? WHERE id = ?').run(
      alloc.exported_qty,
      alloc.item_id
    );
  }

  db.prepare('DELETE FROM event_items WHERE id = ? AND event_id = ?').run(allocId, eventId);
  res.json({ items: getEventItemsWithConflicts(eventId, !isAdmin(req.user!.role)) });
});

app.post('/api/events/:id/checkout-all', (req, res) => {
  const user = req.user!;
  const eventId = Number(req.params.id);

  if (!isPlanner(user.role) && !(isLeader(user.role) && isAssignedToEvent(user.id, eventId))) {
    res.status(403).json({
      error: 'Chỉ Người điều phối kho hoặc Đội trưởng mới được xác nhận Xuất kho!',
    });
    return;
  }

  const plannedItems = db.prepare(`
    SELECT ei.*, i.item_type
    FROM event_items ei
    LEFT JOIN inventory_items i ON i.id = ei.item_id
    WHERE ei.event_id = ? AND ei.status = 'planned'
  `).all(eventId) as any[];

  db.exec('BEGIN TRANSACTION;');
  try {
    const nowTag = formatNowShortVN();
    for (const row of plannedItems) {
      const exportQty =
        Number(row.picked_qty || 0) > 0 ? Number(row.picked_qty) : Number(row.planned_qty);
      if (row.item_id && row.item_type === 'consumable') {
        db.prepare(`
          UPDATE inventory_items
          SET total_quantity = MAX(0, total_quantity - ?)
          WHERE id = ?
        `).run(exportQty, row.item_id);
      }
      db.prepare(`
        UPDATE event_items
        SET exported_qty = ?,
            picked_qty = ?,
            is_picked = 1,
            picked_by = CASE WHEN picked_by = '' THEN ? ELSE picked_by END,
            picked_at = CASE WHEN picked_at = '' THEN ? ELSE picked_at END,
            status = 'checked_out'
        WHERE id = ?
      `).run(exportQty, exportQty, user.name, nowTag, row.id);
    }

    db.prepare(`
      UPDATE events
      SET status = 'checked_out'
      WHERE id = ? AND status = 'planned'
    `).run(eventId);

    db.exec('COMMIT;');
    res.json({ ok: true, items: getEventItemsWithConflicts(eventId, !isAdmin(user.role)) });
  } catch (err: any) {
    db.exec('ROLLBACK;');
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/events/:id/return-items', (req, res) => {
  const user = req.user!;
  const eventId = Number(req.params.id);

  if (!isPlanner(user.role) && !(isLeader(user.role) && isAssignedToEvent(user.id, eventId))) {
    res.status(403).json({
      error: 'Chỉ Người điều phối kho hoặc Đội trưởng mới được xác nhận Thu hồi kho!',
    });
    return;
  }

  const { returns = [], mark_event_completed = true } = req.body;
  const quickFullReturn = Boolean(req.body.quick_full_return);

  const checkedOutRows = db.prepare(`
    SELECT ei.*, i.item_type
    FROM event_items ei
    LEFT JOIN inventory_items i ON i.id = ei.item_id
    WHERE ei.event_id = ? AND ei.status = 'checked_out'
  `).all(eventId) as any[];

  db.exec('BEGIN TRANSACTION;');
  try {
    for (const row of checkedOutRows) {
      const custom = Array.isArray(returns)
        ? returns.find((r: any) => Number(r.alloc_id) === Number(row.id))
        : null;

      if (!quickFullReturn && !custom) continue;

      const exported = Number(row.exported_qty);
      if (row.is_custom === 1 || !row.item_id) {
        db.prepare(`
          UPDATE event_items
          SET returned_good_qty = ?, teardown_checked = 1, status = 'returned'
          WHERE id = ?
        `).run(exported, row.id);
      } else if (row.item_type === 'reusable') {
        const damaged = quickFullReturn ? 0 : Math.max(0, Number(custom?.damaged_qty || 0));
        const lost = quickFullReturn ? 0 : Math.max(0, Number(custom?.lost_qty || 0));
        const good = quickFullReturn
          ? exported
          : custom?.returned_good_qty != null
          ? Math.max(0, Number(custom.returned_good_qty))
          : Math.max(0, exported - damaged - lost);
        const note = quickFullReturn ? '' : custom?.incident_note || '';

        if (damaged > 0 || lost > 0) {
          db.prepare(`
            UPDATE inventory_items
            SET broken_quantity = broken_quantity + ?,
                total_quantity = MAX(0, total_quantity - ?)
            WHERE id = ?
          `).run(damaged, lost, row.item_id);
        }

        db.prepare(`
          UPDATE event_items
          SET returned_good_qty = ?, damaged_qty = ?, lost_qty = ?, incident_note = ?, teardown_checked = 1, status = 'returned'
          WHERE id = ?
        `).run(good, damaged, lost, note, row.id);
      } else {
        const unusedReturned = quickFullReturn
          ? 0
          : Math.min(exported, Math.max(0, Number(custom?.returned_good_qty || 0)));
        const note = quickFullReturn ? '' : custom?.incident_note || '';

        if (unusedReturned > 0) {
          db.prepare(`
            UPDATE inventory_items
            SET total_quantity = total_quantity + ?
            WHERE id = ?
          `).run(unusedReturned, row.item_id);
        }

        db.prepare(`
          UPDATE event_items
          SET returned_good_qty = ?, damaged_qty = 0, lost_qty = 0, incident_note = ?, teardown_checked = 1, status = 'returned'
          WHERE id = ?
        `).run(unusedReturned, note, row.id);
      }
    }

    const remainingCheckedOut = (
      db
        .prepare(
          `SELECT COUNT(*) as c FROM event_items WHERE event_id = ? AND status = 'checked_out'`
        )
        .get(eventId) as any
    ).c;

    if (remainingCheckedOut === 0 && mark_event_completed) {
      db.prepare(`UPDATE events SET status = 'completed' WHERE id = ?`).run(eventId);
    }

    db.exec('COMMIT;');
    res.json({ ok: true, items: getEventItemsWithConflicts(eventId, !isAdmin(user.role)) });
  } catch (err: any) {
    db.exec('ROLLBACK;');
    res.status(400).json({ error: err.message });
  }
});

// -------------------- INVENTORY & SUB-RENTALS (PLANNER + ADMIN) --------------------
app.get('/api/inventory', requirePlanner, (req, res) => {
  const rows = getInventoryWithLiveStock();
  if (isAdmin(req.user!.role)) {
    res.json(rows);
  } else {
    res.json(rows.map((r) => ({ ...r, unit_cost: 0 })));
  }
});

app.post('/api/inventory', requirePlanner, (req, res) => {
  try {
    const {
      sku,
      name,
      item_type = 'reusable',
      category = 'Đạo cụ chung',
      unit = 'Cái',
      total_quantity = 0,
      broken_quantity = 0,
      min_stock = 2,
      unit_cost = 0,
      location = '',
      image_url = '',
      note = '',
    } = req.body;

    const finalSku = (sku || '').trim() || `DC-${String(Date.now()).slice(-4)}`;
    const info = db.prepare(`
      INSERT INTO inventory_items (
        sku, name, item_type, category, unit, total_quantity, broken_quantity, min_stock, unit_cost, location, image_url, note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      finalSku,
      name.trim(),
      item_type,
      category.trim(),
      unit.trim(),
      Number(total_quantity || 0),
      Number(broken_quantity || 0),
      Number(min_stock || 0),
      isAdmin(req.user!.role) ? Number(unit_cost || 0) : 0,
      location.trim(),
      String(image_url || ''),
      note.trim()
    );
    res.json({ id: info.lastInsertRowid });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/inventory/:id', requirePlanner, (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = db
      .prepare('SELECT unit_cost, image_url FROM inventory_items WHERE id = ?')
      .get(id) as any;
    const {
      sku,
      name,
      item_type,
      category,
      unit,
      total_quantity,
      broken_quantity,
      min_stock,
      unit_cost,
      location,
      image_url,
      note,
    } = req.body;

    db.prepare(`
      UPDATE inventory_items
      SET sku = ?, name = ?, item_type = ?, category = ?, unit = ?,
          total_quantity = ?, broken_quantity = ?, min_stock = ?, unit_cost = ?, location = ?, image_url = ?, note = ?
      WHERE id = ?
    `).run(
      sku.trim(),
      name.trim(),
      item_type,
      category.trim(),
      unit.trim(),
      Number(total_quantity || 0),
      Number(broken_quantity || 0),
      Number(min_stock || 0),
      isAdmin(req.user!.role)
        ? Number(unit_cost ?? existing?.unit_cost ?? 0)
        : Number(existing?.unit_cost ?? 0),
      location.trim(),
      image_url !== undefined ? String(image_url) : String(existing?.image_url || ''),
      (note || '').trim(),
      id
    );
    res.json({ ok: true });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/inventory/:id/restock', requirePlanner, (req, res) => {
  const id = Number(req.params.id);
  const addQty = Math.max(1, Number(req.body.add_quantity || 1));
  db.prepare('UPDATE inventory_items SET total_quantity = total_quantity + ? WHERE id = ?').run(
    addQty,
    id
  );
  res.json({ ok: true });
});

app.post('/api/inventory/:id/repair', requirePlanner, (req, res) => {
  const id = Number(req.params.id);
  const repairQty = Math.max(1, Number(req.body.repair_quantity || 1));
  db.prepare(`
    UPDATE inventory_items
    SET broken_quantity = MAX(0, broken_quantity - ?)
    WHERE id = ?
  `).run(repairQty, id);
  res.json({ ok: true });
});

app.delete('/api/inventory/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM inventory_items WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

app.get('/api/sub-rentals', requirePlanner, (_req, res) => {
  const rows = db.prepare(`
    SELECT sr.*, e.name AS event_name
    FROM sub_rentals sr
    LEFT JOIN events e ON e.id = sr.event_id
    ORDER BY
      CASE WHEN sr.status = 'returned' THEN 1 ELSE 0 END ASC,
      sr.due_date ASC
  `).all();
  res.json(rows);
});

app.post('/api/sub-rentals', requirePlanner, (req, res) => {
  try {
    const {
      event_id = null,
      item_name,
      vendor_name,
      vendor_phone = '',
      quantity = 1,
      unit = 'Cái',
      rental_cost = 0,
      deposit_amount = 0,
      pickup_date,
      due_date,
      status = 'booked',
      note = '',
    } = req.body;

    const info = db.prepare(`
      INSERT INTO sub_rentals (
        event_id, item_name, vendor_name, vendor_phone, quantity, unit,
        rental_cost, deposit_amount, pickup_date, due_date, returned_at, status, note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
    `).run(
      event_id ? Number(event_id) : null,
      item_name.trim(),
      vendor_name.trim(),
      vendor_phone.trim(),
      Number(quantity || 1),
      unit.trim(),
      Number(rental_cost || 0),
      Number(deposit_amount || 0),
      pickup_date,
      due_date,
      status,
      note.trim()
    );
    res.json({ id: info.lastInsertRowid });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/sub-rentals/:id', requirePlanner, (req, res) => {
  try {
    const id = Number(req.params.id);
    const {
      event_id = null,
      item_name,
      vendor_name,
      vendor_phone = '',
      quantity = 1,
      unit = 'Cái',
      rental_cost = 0,
      deposit_amount = 0,
      pickup_date,
      due_date,
      status,
      note = '',
    } = req.body;

    db.prepare(`
      UPDATE sub_rentals
      SET event_id = ?, item_name = ?, vendor_name = ?, vendor_phone = ?, quantity = ?, unit = ?,
          rental_cost = ?, deposit_amount = ?, pickup_date = ?, due_date = ?, status = ?, note = ?
      WHERE id = ?
    `).run(
      event_id ? Number(event_id) : null,
      item_name.trim(),
      vendor_name.trim(),
      vendor_phone.trim(),
      Number(quantity || 1),
      unit.trim(),
      Number(rental_cost || 0),
      Number(deposit_amount || 0),
      pickup_date,
      due_date,
      status,
      note.trim(),
      id
    );
    res.json({ ok: true });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sub-rentals/:id/mark-returned', requirePlanner, (req, res) => {
  const id = Number(req.params.id);
  const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
  db.prepare(`
    UPDATE sub_rentals
    SET status = 'returned', returned_at = ?
    WHERE id = ?
  `).run(nowLocal, id);
  res.json({ ok: true });
});

app.delete('/api/sub-rentals/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM sub_rentals WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// -------------------- STATIC FRONTEND IN PRODUCTION --------------------
const distPath = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath));
  app.get('{*splat}', (_req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

const PORT = Number(process.env.PORT || 3001);
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Kiến Gỗ API Server running at http://localhost:${PORT}`);
});
