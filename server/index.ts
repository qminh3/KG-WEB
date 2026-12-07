import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import {
  pool,
  QueryExecutor,
  queryAll,
  queryOne,
  execSql,
  withTransaction,
  initSchema,
  seedDemoData,
  clearTransactionalData,
  expireOutdatedTempAccounts,
} from './db.ts';
import { calculateSplitHours, calculateTotalPay } from './payroll.ts';
import { generateSessionToken, hashPin, verifyPin } from './auth.ts';

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<any>) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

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

async function getSettings(executor: QueryExecutor = pool) {
  const row = await queryOne<{
    company_name: string;
    day_start: string;
    night_start: string;
    default_day_rate: number;
    default_night_rate: number;
    show_demo_login: number;
  }>('SELECT * FROM company_settings WHERE id = 1', [], executor);

  return (
    row || {
      company_name: 'Kiến Gỗ',
      day_start: '06:00',
      night_start: '22:00',
      default_day_rate: 35000,
      default_night_rate: 50000,
      show_demo_login: 1,
    }
  );
}

async function getEmployeeRates(
  employeeId: number | null,
  executor: QueryExecutor = pool
) {
  const settings = await getSettings(executor);
  if (!employeeId) {
    return { dayRate: settings.default_day_rate, nightRate: settings.default_night_rate };
  }
  const emp = await queryOne<any>(
    'SELECT * FROM employees WHERE id = $1',
    [employeeId],
    executor
  );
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

async function getEventPayModifiers(
  eventId: number | null | undefined,
  executor: QueryExecutor = pool
) {
  if (!eventId) return { multiplier: 1.0, allowance: 0 };
  const ev = await queryOne<any>(
    'SELECT rate_multiplier, show_allowance FROM events WHERE id = $1',
    [eventId],
    executor
  );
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

async function isAssignedToEvent(employeeId: number, eventId: number): Promise<boolean> {
  const row = await queryOne(
    'SELECT 1 FROM event_assignments WHERE event_id = $1 AND employee_id = $2',
    [eventId, employeeId]
  );
  return Boolean(row);
}

async function canViewEvent(user: AuthUserRow, eventId: number): Promise<boolean> {
  if (isPlanner(user.role)) return true;
  return isAssignedToEvent(user.id, eventId);
}

function formatNowShortVN(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(now.getDate())}/${pad(now.getMonth() + 1)} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

const requireAuth = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  await expireOutdatedTempAccounts();

  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Vui lòng đăng nhập để tiếp tục!' });
    return;
  }

  const session = await queryOne<any>(
    `SELECT s.token, s.expires_at, e.*
     FROM auth_sessions s
     JOIN employees e ON e.id = s.employee_id
     WHERE s.token = $1 AND e.active = 1`,
    [token]
  );

  if (!session || new Date(session.expires_at).getTime() < Date.now()) {
    res.status(401).json({ error: 'Tài khoản đã hết hạn truy cập hoặc bị khóa!' });
    return;
  }

  const rates = await getEmployeeRates(session.id);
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
});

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

async function getInventoryWithLiveStock() {
  const rows = await queryAll<any>(`
    SELECT
      i.*,
      COALESCE(SUM(CASE WHEN ei.status = 'checked_out' THEN ei.exported_qty ELSE 0 END), 0)::int AS checked_out_quantity
    FROM inventory_items i
    LEFT JOIN event_items ei ON ei.item_id = i.id
    GROUP BY i.id
    ORDER BY i.item_type ASC, i.category ASC, i.name ASC
  `);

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

async function getEventItemsWithConflicts(eventId: number, hideFinancials = false) {
  const targetEvent = await queryOne<any>('SELECT * FROM events WHERE id = $1', [eventId]);
  if (!targetEvent) return [];

  const allocs = await queryAll<any>(
    `SELECT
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
      ), 0)::int AS global_checked_out
    FROM event_items ei
    LEFT JOIN inventory_items i ON i.id = ei.item_id
    WHERE ei.event_id = $1
    ORDER BY ei.section_name ASC, ei.is_picked ASC, resolved_location ASC, resolved_name ASC`,
    [eventId]
  );

  const overlapSql = `
    SELECT
      e.id AS event_id,
      e.name AS event_name,
      e.setup_start,
      e.teardown_end,
      CASE WHEN ei.status = 'checked_out' THEN ei.exported_qty ELSE ei.planned_qty END AS qty
    FROM event_items ei
    JOIN events e ON e.id = ei.event_id
    WHERE ei.item_id = $1
      AND ei.event_id != $2
      AND ei.status != 'returned'
      AND e.status NOT IN ('completed', 'cancelled')
      AND e.setup_start < $3
      AND e.teardown_end > $4
  `;

  return Promise.all(
    allocs.map(async (a) => {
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
        const conflicts = await queryAll<any>(overlapSql, [
          a.item_id,
          eventId,
          targetEvent.teardown_end,
          targetEvent.setup_start,
        ]);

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
    })
  );
}

// -------------------- PUBLIC AUTH ROUTES --------------------
app.get(
  '/api/auth/public-info',
  asyncHandler(async (_req, res) => {
    await expireOutdatedTempAccounts();
    const settings = await getSettings();
    let demo_accounts: any[] = [];
    if (settings.show_demo_login) {
      const rows = await queryAll<any>(
        `SELECT code, name, role, specialty FROM employees WHERE active = 1 AND access_expires_at IS NULL ORDER BY
          CASE role
            WHEN 'director' THEN 0
            WHEN 'manager' THEN 1
            WHEN 'coordinator' THEN 2
            WHEN 'leader' THEN 3
            WHEN 'parttime' THEN 4
            ELSE 5
          END ASC, code ASC`
      );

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
  })
);

app.post(
  '/api/auth/login',
  asyncHandler(async (req, res) => {
    await expireOutdatedTempAccounts();
    const { identifier = '', pin = '' } = req.body || {};
    const cleanId = String(identifier).trim();
    const cleanPin = String(pin).trim();

    if (!cleanId || !cleanPin) {
      res.status(400).json({ error: 'Vui lòng nhập Mã nhân viên (hoặc SĐT) và Mã PIN!' });
      return;
    }

    const emp = await queryOne<any>(
      `SELECT * FROM employees
       WHERE (UPPER(code) = UPPER($1) OR (phone != '' AND phone = $2))`,
      [cleanId, cleanId]
    );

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

    await execSql(
      `INSERT INTO auth_sessions (token, employee_id, created_at, expires_at) VALUES ($1, $2, $3, $4)`,
      [token, emp.id, now.toISOString(), sessionExpires.toISOString()]
    );

    const rates = await getEmployeeRates(emp.id);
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
  })
);

app.post(
  '/api/auth/logout',
  asyncHandler(async (req, res) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (token) {
      await execSql('DELETE FROM auth_sessions WHERE token = $1', [token]);
    }
    res.json({ ok: true });
  })
);

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.post(
  '/api/auth/change-pin',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { current_pin = '', new_pin = '' } = req.body || {};
    if (String(new_pin).trim().length < 4) {
      res.status(400).json({ error: 'Mã PIN mới cần ít nhất 4 ký tự!' });
      return;
    }
    const emp = await queryOne<any>('SELECT pin_hash FROM employees WHERE id = $1', [req.user!.id]);
    if (!emp || !verifyPin(String(current_pin).trim(), emp.pin_hash)) {
      res.status(400).json({ error: 'Mã PIN hiện tại không đúng!' });
      return;
    }
    await execSql('UPDATE employees SET pin_hash = $1 WHERE id = $2', [
      hashPin(String(new_pin).trim()),
      req.user!.id,
    ]);
    res.json({ ok: true });
  })
);

// -------------------- ALL ROUTES BELOW REQUIRE AUTH --------------------
app.use('/api', requireAuth);

// -------------------- SETTINGS & SYSTEM --------------------
app.get(
  '/api/settings',
  asyncHandler(async (req, res) => {
    const s = await getSettings();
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
  })
);

app.put(
  '/api/settings',
  requireDirector,
  asyncHandler(async (req, res) => {
    const cur = await getSettings();
    const {
      company_name = cur.company_name,
      day_start = cur.day_start,
      night_start = cur.night_start,
      default_day_rate = cur.default_day_rate,
      default_night_rate = cur.default_night_rate,
      show_demo_login = cur.show_demo_login,
    } = req.body;

    await execSql(
      `UPDATE company_settings
       SET company_name = $1, day_start = $2, night_start = $3, default_day_rate = $4, default_night_rate = $5, show_demo_login = $6
       WHERE id = 1`,
      [
        company_name,
        day_start,
        night_start,
        Number(default_day_rate),
        Number(default_night_rate),
        show_demo_login ? 1 : 0,
      ]
    );
    res.json(await getSettings());
  })
);

app.post(
  '/api/system/reset-demo',
  requireDirector,
  asyncHandler(async (_req, res) => {
    await seedDemoData(true);
    res.json({ ok: true });
  })
);

app.post(
  '/api/system/clear-all',
  requireDirector,
  asyncHandler(async (req, res) => {
    await clearTransactionalData(req.user!.id);
    res.json({ ok: true });
  })
);

// 1-Click Database Backup Download (.json)
app.get(
  '/api/system/backup',
  requireDirector,
  asyncHandler(async (_req, res) => {
    const dateTag = new Date().toISOString().slice(0, 10);
    const [
      company_settings,
      employees,
      events,
      event_assignments,
      attendance_logs,
      salary_advances,
      inventory_items,
      event_items,
      checklist_templates,
      checklist_template_items,
      sub_rentals,
    ] = await Promise.all([
      queryAll('SELECT * FROM company_settings ORDER BY id ASC'),
      queryAll(
        'SELECT id, code, name, phone, bank_info, role, specialty, use_custom_rate, custom_day_rate, custom_night_rate, active, access_expires_at, note FROM employees ORDER BY id ASC'
      ),
      queryAll('SELECT * FROM events ORDER BY id ASC'),
      queryAll('SELECT * FROM event_assignments ORDER BY id ASC'),
      queryAll('SELECT * FROM attendance_logs ORDER BY id ASC'),
      queryAll('SELECT * FROM salary_advances ORDER BY id ASC'),
      queryAll('SELECT * FROM inventory_items ORDER BY id ASC'),
      queryAll('SELECT * FROM event_items ORDER BY id ASC'),
      queryAll('SELECT * FROM checklist_templates ORDER BY id ASC'),
      queryAll('SELECT * FROM checklist_template_items ORDER BY id ASC'),
      queryAll('SELECT * FROM sub_rentals ORDER BY id ASC'),
    ]);

    const payload = JSON.stringify(
      {
        exported_at: new Date().toISOString(),
        company_settings,
        employees,
        events,
        event_assignments,
        attendance_logs,
        salary_advances,
        inventory_items,
        event_items,
        checklist_templates,
        checklist_template_items,
        sub_rentals,
      },
      null,
      2
    );

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="KienGo_Backup_${dateTag}.json"`
    );
    res.send(payload);
  })
);

// -------------------- DASHBOARD (ADMIN ONLY) --------------------
app.get(
  '/api/dashboard',
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const workingRows = await queryAll<{ check_in: string }>(
      `SELECT check_in FROM attendance_logs WHERE status = 'working'`
    );
    const activeWorkingCount = workingRows.length;
    const nowMs = Date.now();
    const overtimeOpenShiftsCount = workingRows.filter((r) => {
      const t = new Date(r.check_in).getTime();
      return !isNaN(t) && (nowMs - t) / 3600000 > 14;
    }).length;

    const pendingAttendanceCount =
      (
        await queryOne<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM attendance_logs WHERE status = 'pending'`
        )
      )?.c || 0;
    const upcomingEventsCount =
      (
        await queryOne<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM events WHERE status IN ('planned', 'in_progress')`
        )
      )?.c || 0;
    const activeCheckedOutEventsCount =
      (
        await queryOne<{ c: number }>(
          `SELECT COUNT(*)::int AS c FROM events WHERE status = 'checked_out'`
        )
      )?.c || 0;

    const inv = await getInventoryWithLiveStock();
    const lowStockConsumablesCount = inv.filter(
      (i) => i.item_type === 'consumable' && i.in_warehouse_quantity <= i.min_stock
    ).length;
    const brokenPropsCount = inv.reduce((sum, i) => sum + Number(i.broken_quantity || 0), 0);

    const allStats = await queryOne<any>(`
      SELECT
        COALESCE(SUM(total_pay), 0) AS "totalPayroll",
        COALESCE(SUM(expense_amount), 0) AS "totalExpense",
        COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_pay ELSE advance_amount END), 0) AS "paidInstant",
        COALESCE(SUM(CASE WHEN payment_status != 'paid' THEN GREATEST(0, total_pay - advance_amount) ELSE 0 END), 0) AS "unpaidPayroll",
        COALESCE(SUM(total_hours), 0) AS "totalHours"
      FROM attendance_logs
      WHERE status != 'working'
    `);

    const unsettledAdvances =
      (
        await queryOne<{ s: number }>(
          `SELECT COALESCE(SUM(amount), 0) AS s FROM salary_advances WHERE is_settled = 0`
        )
      )?.s || 0;

    const overdueOrDueSoonRentals = await queryAll<any>(`
      SELECT sr.*, e.name AS event_name
      FROM sub_rentals sr
      LEFT JOIN events e ON e.id = sr.event_id
      WHERE sr.status != 'returned'
      ORDER BY sr.due_date ASC
    `);

    const activeEvents = await queryAll<any>(`
      SELECT id, name FROM events WHERE status NOT IN ('completed', 'cancelled')
    `);

    const conflictAlerts: any[] = [];
    for (const ev of activeEvents) {
      const items = await getEventItemsWithConflicts(ev.id, false);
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
      totalPayrollThisMonth: Number(allStats?.totalPayroll || 0),
      totalExpenseThisMonth: Number(allStats?.totalExpense || 0),
      paidInstantThisMonth: Number(allStats?.paidInstant || 0) + Number(unsettledAdvances || 0),
      unpaidPayrollThisMonth: Math.max(
        0,
        Number(allStats?.unpaidPayroll || 0) - Number(unsettledAdvances || 0)
      ),
      totalHoursThisMonth: Math.round(Number(allStats?.totalHours || 0) * 100) / 100,
      conflictAlerts,
    });
  })
);

// -------------------- EMPLOYEES --------------------
app.get(
  '/api/employees',
  asyncHandler(async (req, res) => {
    await expireOutdatedTempAccounts();
    const user = req.user!;
    const settings = await getSettings();

    if (isAdmin(user.role)) {
      const rows = await queryAll<any>(
        `SELECT id, code, name, phone, bank_info, role, specialty, use_custom_rate, custom_day_rate, custom_night_rate, active, access_expires_at, note
         FROM employees
         ORDER BY active DESC, code ASC`
      );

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
      const rows = await queryAll<any>(
        `SELECT id, code, name, phone, role, specialty, active
         FROM employees
         WHERE active = 1 AND role NOT IN ('director', 'manager')
         ORDER BY
           CASE WHEN role = 'parttime' THEN 0 WHEN role = 'leader' THEN 1 ELSE 2 END ASC,
           code ASC`
      );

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
  })
);

app.post(
  '/api/employees',
  requireAdmin,
  asyncHandler(async (req, res) => {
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

      const row = await queryOne<{ id: number }>(
        `INSERT INTO employees (code, name, phone, bank_info, role, specialty, use_custom_rate, custom_day_rate, custom_night_rate, pin_hash, active, access_expires_at, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, $11, $12)
         RETURNING id`,
        [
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
          note.trim(),
        ]
      );
      res.json({ id: row!.id });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.put(
  '/api/employees/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    try {
      const id = Number(req.params.id);
      const target = await queryOne<any>(
        'SELECT role, access_expires_at FROM employees WHERE id = $1',
        [id]
      );
      if (!target) {
        res.status(404).json({ error: 'Không tìm thấy nhân sự' });
        return;
      }

      if (
        (target.role === 'director' || req.body.role === 'director') &&
        !isDirector(req.user!.role)
      ) {
        res
          .status(403)
          .json({ error: 'Chỉ Giám đốc mới được chỉnh sửa tài khoản cấp Giám đốc!' });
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

      await execSql(
        `UPDATE employees
         SET code = $1, name = $2, phone = $3, bank_info = $4, role = $5, specialty = $6,
             use_custom_rate = $7, custom_day_rate = $8, custom_night_rate = $9,
             active = $10, access_expires_at = $11, note = $12
         WHERE id = $13`,
        [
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
          id,
        ]
      );

      if (!finalActive) {
        await execSql('DELETE FROM auth_sessions WHERE employee_id = $1', [id]);
      }

      if (new_pin && String(new_pin).trim().length >= 4) {
        await execSql('UPDATE employees SET pin_hash = $1 WHERE id = $2', [
          hashPin(String(new_pin).trim()),
          id,
        ]);
      }

      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.delete(
  '/api/employees/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (id === req.user!.id) {
      res.status(400).json({ error: 'Không thể tự xóa tài khoản đang đăng nhập!' });
      return;
    }
    const target = await queryOne<any>('SELECT role FROM employees WHERE id = $1', [id]);
    if (target?.role === 'director' && !isDirector(req.user!.role)) {
      res.status(403).json({ error: 'Chỉ Giám đốc mới được xóa tài khoản Giám đốc!' });
      return;
    }
    await execSql('DELETE FROM employees WHERE id = $1', [id]);
    res.json({ ok: true });
  })
);

// -------------------- SALARY ADVANCES (TẠM ỨNG LƯƠNG) --------------------
app.get(
  '/api/salary-advances',
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const rows = await queryAll(`
      SELECT sa.*, e.name AS employee_name, e.code AS employee_code
      FROM salary_advances sa
      JOIN employees e ON e.id = sa.employee_id
      ORDER BY sa.is_settled ASC, sa.advance_date DESC, sa.id DESC
    `);
    res.json(rows);
  })
);

app.post(
  '/api/salary-advances',
  requireAdmin,
  asyncHandler(async (req, res) => {
    try {
      const { employee_id, amount, advance_date, note = '' } = req.body;
      const cleanAmt = Math.max(0, Math.round(Number(amount || 0)));
      if (!employee_id || cleanAmt <= 0) {
        res.status(400).json({ error: 'Vui lòng chọn nhân sự và nhập số tiền tạm ứng hợp lệ!' });
        return;
      }
      const dt = advance_date || new Date().toISOString().slice(0, 10);
      const row = await queryOne<{ id: number }>(
        `INSERT INTO salary_advances (employee_id, amount, advance_date, note, is_settled)
         VALUES ($1, $2, $3, $4, 0)
         RETURNING id`,
        [Number(employee_id), cleanAmt, dt, String(note || '').trim()]
      );
      res.json({ id: row!.id });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.post(
  '/api/salary-advances/:id/toggle-settled',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const row = await queryOne<any>('SELECT is_settled FROM salary_advances WHERE id = $1', [id]);
    if (!row) {
      res.status(404).json({ error: 'Không tìm thấy khoản tạm ứng' });
      return;
    }
    const next = row.is_settled ? 0 : 1;
    await execSql('UPDATE salary_advances SET is_settled = $1 WHERE id = $2', [next, id]);
    res.json({ ok: true, is_settled: next });
  })
);

app.delete(
  '/api/salary-advances/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    await execSql('DELETE FROM salary_advances WHERE id = $1', [Number(req.params.id)]);
    res.json({ ok: true });
  })
);

// -------------------- ATTENDANCE & PAYROLL --------------------
app.get(
  '/api/attendance',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const { month, employee_id, event_id, status } = req.query;
    const conditions: string[] = [];
    const params: any[] = [];

    if (!isAdmin(user.role)) {
      params.push(user.id);
      conditions.push(`a.employee_id = $${params.length}`);
    } else if (employee_id === 'casual') {
      conditions.push('a.is_casual = 1');
    } else if (employee_id) {
      params.push(Number(employee_id));
      conditions.push(`a.employee_id = $${params.length}`);
    }

    if (month && typeof month === 'string') {
      params.push(month);
      conditions.push(`substr(a.check_in, 1, 7) = $${params.length}`);
    }
    if (event_id === 'workshop') {
      conditions.push('a.event_id IS NULL');
    } else if (event_id) {
      params.push(Number(event_id));
      conditions.push(`a.event_id = $${params.length}`);
    }
    if (status && typeof status === 'string' && status !== 'all') {
      params.push(status);
      conditions.push(`a.status = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = await queryAll(
      `SELECT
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
        a.check_in DESC`,
      params
    );

    res.json(rows);
  })
);

app.post(
  '/api/attendance/preview',
  asyncHandler(async (req, res) => {
    const settings = await getSettings();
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

    const rates = await getEmployeeRates(targetEmpId);
    const mods = await getEventPayModifiers(event_id ? Number(event_id) : null);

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
      appliedDayRate:
        isAdmin(user.role) || targetEmpId === user.id || isCasual ? appliedDayRate : 0,
      appliedNightRate:
        isAdmin(user.role) || targetEmpId === user.id || isCasual ? appliedNightRate : 0,
      multiplier,
      allowance,
      expenseAmount: cleanExpense,
      totalPay: isAdmin(user.role) || targetEmpId === user.id || isCasual ? totalPay : 0,
    });
  })
);

// Batch Import Rows (from Manual Timesheet CSV / Note or Quick Single-Line Entry!)
app.post(
  '/api/attendance/import-rows',
  asyncHandler(async (req, res) => {
    try {
      const user = req.user!;
      if (!isAdmin(user.role) && !isLeader(user.role)) {
        res.status(403).json({
          error: 'Chỉ Quản lý hoặc Đội trưởng mới có quyền nhập bảng công nhanh / CSV!',
        });
        return;
      }

      const settings = await getSettings();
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

      const rates = await getEmployeeRates(linkedEmpId);
      const finalStatus = isAdmin(user.role) && approve_immediately ? 'approved' : 'pending';

      const insertedCount = await withTransaction(async (client) => {
        let count = 0;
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

          const mods = await getEventPayModifiers(rowEvId, client);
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

          await execSql(
            `INSERT INTO attendance_logs (
              employee_id, is_casual, casual_name, casual_pay_info,
              event_id, work_type, check_in, check_out, break_minutes,
              day_hours, night_hours, total_hours, applied_day_rate, applied_night_rate,
              multiplier, allowance, expense_amount, expense_note, advance_amount,
              is_manual_override, manual_total_pay, total_pay,
              payment_status, paid_at, gps_location, created_by, status, note
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, 0, NULL, $20, 'unpaid', NULL, $21, $22, $23, $24
            )`,
            [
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
              String(r.note || '').trim(),
            ],
            client
          );
          count++;
        }
        return count;
      });

      res.json({ ok: true, count: insertedCount });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.post(
  '/api/attendance/casual',
  asyncHandler(async (req, res) => {
    try {
      const user = req.user!;
      if (!isAdmin(user.role) && !isLeader(user.role)) {
        res.status(403).json({
          error: 'Chỉ Quản lý hoặc Đội trưởng mới có quyền ghi nhận công nhân sự vãng lai!',
        });
        return;
      }

      const settings = await getSettings();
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

      const linkedEmpId = employee_id ? Number(employee_id) : null;

      if (!linkedEmpId && !String(casual_name).trim()) {
        res.status(400).json({ error: 'Vui lòng chọn hoặc nhập họ tên người làm vãng lai!' });
        return;
      }

      if (isLeader(user.role)) {
        if (!event_id || !(await isAssignedToEvent(user.id, Number(event_id)))) {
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

      const empRates = await getEmployeeRates(linkedEmpId);
      const mods = await getEventPayModifiers(event_id ? Number(event_id) : null);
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

      const row = await queryOne<{ id: number }>(
        `INSERT INTO attendance_logs (
          employee_id, is_casual, casual_name, casual_pay_info,
          event_id, work_type, check_in, check_out, break_minutes,
          day_hours, night_hours, total_hours, applied_day_rate, applied_night_rate,
          multiplier, allowance, expense_amount, expense_note, advance_amount,
          is_manual_override, manual_total_pay, total_pay,
          payment_status, paid_at, gps_location, created_by, status, note
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28
        ) RETURNING id`,
        [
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
          String(note || '').trim(),
        ]
      );

      res.json({ id: row!.id, ...split, totalPay });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.post(
  '/api/attendance/:id/toggle-payment',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const row = await queryOne<any>(
      'SELECT payment_status, status FROM attendance_logs WHERE id = $1',
      [id]
    );
    if (!row) {
      res.status(404).json({ error: 'Không tìm thấy bản ghi công' });
      return;
    }

    const nextPayment = row.payment_status === 'paid' ? 'unpaid' : 'paid';
    const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
    const nextStatus =
      nextPayment === 'paid' && row.status === 'pending' ? 'approved' : row.status;

    await execSql(
      `UPDATE attendance_logs
       SET payment_status = $1, paid_at = $2, status = $3
       WHERE id = $4`,
      [nextPayment, nextPayment === 'paid' ? nowLocal : null, nextStatus, id]
    );

    res.json({ ok: true, payment_status: nextPayment });
  })
);

app.post(
  '/api/attendance/check-in',
  asyncHandler(async (req, res) => {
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

      if (
        event_id &&
        !isPlanner(user.role) &&
        !(await isAssignedToEvent(targetEmpId, Number(event_id)))
      ) {
        res.status(403).json({ error: 'Bạn chỉ được chấm công vào các Show/Tiệc đã được phân công!' });
        return;
      }

      const existing = await queryOne<any>(
        `SELECT id FROM attendance_logs WHERE employee_id = $1 AND status = 'working'`,
        [targetEmpId]
      );
      if (existing) {
        res.status(400).json({ error: 'Đang có ca làm việc chưa bấm Kết thúc ca (Check-out)!' });
        return;
      }

      const rates = await getEmployeeRates(targetEmpId);
      const mods = await getEventPayModifiers(event_id ? Number(event_id) : null);
      const nowLocal =
        check_in ||
        new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);

      const row = await queryOne<{ id: number }>(
        `INSERT INTO attendance_logs (
          employee_id, is_casual, casual_name, casual_pay_info,
          event_id, work_type, check_in, check_out, break_minutes,
          day_hours, night_hours, total_hours, applied_day_rate, applied_night_rate,
          multiplier, allowance, expense_amount, expense_note, advance_amount,
          is_manual_override, manual_total_pay, total_pay,
          payment_status, paid_at, gps_location, created_by, status, note
        ) VALUES ($1, 0, '', '', $2, $3, $4, NULL, 0, 0, 0, 0, $5, $6, $7, $8, 0, '', 0, 0, NULL, 0, 'unpaid', NULL, $9, $10, 'working', $11)
        RETURNING id`,
        [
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
          note,
        ]
      );

      res.json({ id: row!.id });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.post(
  '/api/attendance/:id/check-out',
  asyncHandler(async (req, res) => {
    try {
      const user = req.user!;
      const id = Number(req.params.id);
      const log = await queryOne<any>('SELECT * FROM attendance_logs WHERE id = $1', [id]);
      if (!log) {
        res.status(404).json({ error: 'Không tìm thấy ca làm việc' });
        return;
      }

      if (!isAdmin(user.role) && log.employee_id !== user.id) {
        res.status(403).json({ error: 'Bạn không có quyền kết thúc ca của người khác!' });
        return;
      }

      const settings = await getSettings();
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

      await execSql(
        `UPDATE attendance_logs
         SET check_out = $1, break_minutes = $2, day_hours = $3, night_hours = $4, total_hours = $5,
             expense_amount = $6, expense_note = $7, total_pay = $8, status = 'pending', note = $9
         WHERE id = $10`,
        [
          checkOutTime,
          breakMinutes,
          split.dayHours,
          split.nightHours,
          split.totalHours,
          expenseAmount,
          expenseNote,
          totalPay,
          nextNote,
          id,
        ]
      );

      res.json({ ok: true, ...split, expenseAmount, totalPay });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.post(
  '/api/attendance/bulk',
  asyncHandler(async (req, res) => {
    try {
      const user = req.user!;
      if (!isAdmin(user.role) && !isLeader(user.role)) {
        res.status(403).json({ error: 'Chỉ Quản lý hoặc Đội trưởng mới có quyền chấm công nhóm!' });
        return;
      }

      const settings = await getSettings();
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
        if (!event_id || !(await isAssignedToEvent(user.id, Number(event_id)))) {
          res.status(403).json({
            error:
              'Đội trưởng chỉ được chấm công nhóm cho các Show/Tiệc mình được phân công phụ trách!',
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

      const mods = await getEventPayModifiers(event_id ? Number(event_id) : null);
      const multiplier =
        isAdmin(user.role) && custom_multiplier != null && custom_multiplier !== ''
          ? Number(custom_multiplier)
          : mods.multiplier;
      const allowance =
        isAdmin(user.role) && custom_allowance != null && custom_allowance !== ''
          ? Number(custom_allowance)
          : mods.allowance;

      await withTransaction(async (client) => {
        for (const empId of employee_ids) {
          const rates = await getEmployeeRates(Number(empId), client);
          const totalPay = calculateTotalPay({
            dayHours: split.dayHours,
            nightHours: split.nightHours,
            appliedDayRate: rates.dayRate,
            appliedNightRate: rates.nightRate,
            multiplier,
            allowance,
          });

          await execSql(
            `INSERT INTO attendance_logs (
              employee_id, is_casual, casual_name, casual_pay_info,
              event_id, work_type, check_in, check_out, break_minutes,
              day_hours, night_hours, total_hours, applied_day_rate, applied_night_rate,
              multiplier, allowance, expense_amount, expense_note, advance_amount,
              is_manual_override, manual_total_pay, total_pay,
              payment_status, paid_at, gps_location, created_by, status, note
            ) VALUES ($1, 0, '', '', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 0, '', 0, 0, NULL, $14, 'unpaid', NULL, $15, $16, 'pending', $17)`,
            [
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
              note,
            ],
            client
          );
        }
      });

      res.json({ ok: true, count: employee_ids.length });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.put(
  '/api/attendance/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    try {
      const id = Number(req.params.id);
      const existing = await queryOne<any>('SELECT * FROM attendance_logs WHERE id = $1', [id]);
      if (!existing) {
        res.status(404).json({ error: 'Không tìm thấy bản ghi công' });
        return;
      }

      const settings = await getSettings();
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

      await execSql(
        `UPDATE attendance_logs
         SET casual_name = $1, casual_pay_info = $2, event_id = $3, work_type = $4,
             check_in = $5, check_out = $6, break_minutes = $7,
             day_hours = $8, night_hours = $9, total_hours = $10,
             applied_day_rate = $11, applied_night_rate = $12, multiplier = $13, allowance = $14,
             expense_amount = $15, expense_note = $16, advance_amount = $17,
             is_manual_override = $18, manual_total_pay = $19, total_pay = $20,
             payment_status = $21, paid_at = $22, status = $23, note = $24
         WHERE id = $25`,
        [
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
          id,
        ]
      );

      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.post(
  '/api/attendance/approve-all',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { month } = req.body || {};
    if (month) {
      await execSql(
        `UPDATE attendance_logs SET status = 'approved' WHERE status = 'pending' AND substr(check_in, 1, 7) = $1`,
        [month]
      );
    } else {
      await execSql(`UPDATE attendance_logs SET status = 'approved' WHERE status = 'pending'`);
    }
    res.json({ ok: true });
  })
);

app.delete(
  '/api/attendance/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    await execSql('DELETE FROM attendance_logs WHERE id = $1', [Number(req.params.id)]);
    res.json({ ok: true });
  })
);

// -------------------- CHECKLIST TEMPLATES (COMBO MẪU) --------------------
app.get(
  '/api/checklist-templates',
  requirePlanner,
  asyncHandler(async (_req, res) => {
    const tpls = await queryAll<any>(`SELECT * FROM checklist_templates ORDER BY id ASC`);
    const itemSql = `
      SELECT
        ti.*,
        CASE WHEN ti.is_custom = 1 THEN ti.custom_name ELSE i.name END AS item_name,
        CASE WHEN ti.is_custom = 1 THEN ti.custom_unit ELSE i.unit END AS unit
      FROM checklist_template_items ti
      LEFT JOIN inventory_items i ON i.id = ti.item_id
      WHERE ti.template_id = $1
      ORDER BY ti.section_name ASC, ti.id ASC
    `;

    const enriched = await Promise.all(
      tpls.map(async (t) => {
        const items = await queryAll<any>(itemSql, [t.id]);
        return {
          ...t,
          item_count: items.length,
          items,
        };
      })
    );
    res.json(enriched);
  })
);

app.post(
  '/api/events/:id/apply-template',
  requirePlanner,
  asyncHandler(async (req, res) => {
    try {
      const eventId = Number(req.params.id);
      const templateId = Number(req.body.template_id);
      const tplItems = await queryAll<any>(
        'SELECT * FROM checklist_template_items WHERE template_id = $1',
        [templateId]
      );

      if (tplItems.length === 0) {
        res.status(400).json({ error: 'Mẫu Checklist này chưa có vật dụng nào!' });
        return;
      }

      await withTransaction(async (client) => {
        for (const ti of tplItems) {
          if (ti.is_custom === 1 || !ti.item_id) {
            const existsCustom = await queryOne(
              `SELECT id FROM event_items WHERE event_id = $1 AND is_custom = 1 AND custom_name = $2`,
              [eventId, ti.custom_name],
              client
            );
            if (!existsCustom) {
              await execSql(
                `INSERT INTO event_items (
                  event_id, item_id, is_custom, section_name, custom_name, custom_unit, custom_location, planned_qty, status
                ) VALUES ($1, NULL, 1, $2, $3, $4, 'Khu tập kết', $5, 'planned')`,
                [
                  eventId,
                  ti.section_name || 'Sảnh đón & Cổng hoa',
                  ti.custom_name,
                  ti.custom_unit || 'Cái',
                  ti.default_qty || 1,
                ],
                client
              );
            }
          } else {
            const existing = await queryOne<any>(
              `SELECT id, status FROM event_items WHERE event_id = $1 AND item_id = $2 AND is_custom = 0`,
              [eventId, ti.item_id],
              client
            );
            if (!existing) {
              await execSql(
                `INSERT INTO event_items (
                  event_id, item_id, is_custom, section_name, planned_qty, status
                ) VALUES ($1, $2, 0, $3, $4, 'planned')`,
                [
                  eventId,
                  ti.item_id,
                  ti.section_name || 'Sân khấu & Backdrop',
                  ti.default_qty || 1,
                ],
                client
              );
            }
          }
        }
      });

      res.json({
        ok: true,
        items: await getEventItemsWithConflicts(eventId, !isAdmin(req.user!.role)),
      });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.post(
  '/api/events/:id/save-as-template',
  requirePlanner,
  asyncHandler(async (req, res) => {
    try {
      const eventId = Number(req.params.id);
      const { name = '', description = '' } = req.body;
      if (!String(name).trim()) {
        res.status(400).json({ error: 'Vui lòng nhập tên Mẫu Checklist!' });
        return;
      }

      const ev = await queryOne<any>('SELECT event_type FROM events WHERE id = $1', [eventId]);
      const items = await queryAll<any>('SELECT * FROM event_items WHERE event_id = $1', [eventId]);
      if (items.length === 0) {
        res.status(400).json({ error: 'Checklist hiện tại đang trống, chưa thể lưu thành mẫu!' });
        return;
      }

      const tplId = await withTransaction(async (client) => {
        const row = await queryOne<{ id: number }>(
          `INSERT INTO checklist_templates (name, event_type, description) VALUES ($1, $2, $3) RETURNING id`,
          [String(name).trim(), ev?.event_type || 'wedding', String(description || '').trim()],
          client
        );
        const createdId = row!.id;

        for (const it of items) {
          await execSql(
            `INSERT INTO checklist_template_items (
              template_id, item_id, is_custom, custom_name, custom_unit, section_name, default_qty
            ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              createdId,
              it.is_custom ? null : it.item_id,
              it.is_custom ? 1 : 0,
              it.custom_name || '',
              it.custom_unit || 'Cái',
              it.section_name || 'Sân khấu & Backdrop',
              it.planned_qty || 1,
            ],
            client
          );
        }
        return createdId;
      });

      res.json({ ok: true, id: tplId });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.delete(
  '/api/checklist-templates/:id',
  requirePlanner,
  asyncHandler(async (req, res) => {
    await execSql('DELETE FROM checklist_templates WHERE id = $1', [Number(req.params.id)]);
    res.json({ ok: true });
  })
);

// -------------------- EVENTS & CHECKLIST WORKFLOW --------------------
app.get(
  '/api/events',
  asyncHandler(async (req, res) => {
    const user = req.user!;

    if (isPlanner(user.role)) {
      const events = await queryAll<any>(`
        SELECT
          e.*,
          COALESCE((SELECT COUNT(*) FROM event_assignments ea WHERE ea.event_id = e.id), 0)::int AS assigned_count,
          COALESCE((SELECT SUM(total_pay) FROM attendance_logs a WHERE a.event_id = e.id), 0) AS labor_cost,
          COALESCE((SELECT COUNT(*) FROM event_items ei WHERE ei.event_id = e.id), 0)::int AS item_count,
          COALESCE((SELECT COUNT(*) FROM event_items ei WHERE ei.event_id = e.id AND ei.is_picked = 1), 0)::int AS picked_count,
          COALESCE((SELECT COUNT(*) FROM event_items ei WHERE ei.event_id = e.id AND ei.teardown_checked = 1), 0)::int AS teardown_checked_count,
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
      `);

      const hideCosts = !isAdmin(user.role);
      const enriched = await Promise.all(
        events.map(async (ev) => {
          const items = await getEventItemsWithConflicts(ev.id, hideCosts);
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
        })
      );

      res.json(enriched);
      return;
    }

    const assignedEvents = await queryAll<any>(
      `SELECT
        e.id, e.code, e.name, e.event_type, e.venue, e.setup_start, e.event_time, e.teardown_end,
        e.leader_name, e.status, e.rate_multiplier, e.show_allowance, e.notes,
        ea.assigned_task AS my_assigned_task,
        ea.shift_note AS my_shift_note,
        COALESCE((SELECT COUNT(*) FROM event_items ei WHERE ei.event_id = e.id), 0)::int AS item_count,
        COALESCE((SELECT COUNT(*) FROM event_items ei WHERE ei.event_id = e.id AND ei.is_picked = 1), 0)::int AS picked_count,
        COALESCE((SELECT COUNT(*) FROM event_items ei WHERE ei.event_id = e.id AND ei.teardown_checked = 1), 0)::int AS teardown_checked_count,
        COALESCE((SELECT COUNT(*) FROM event_assignments ea2 WHERE ea2.event_id = e.id), 0)::int AS assigned_count
      FROM events e
      JOIN event_assignments ea ON ea.event_id = e.id AND ea.employee_id = $1
      ORDER BY
        CASE
          WHEN e.status = 'checked_out' THEN 0
          WHEN e.status = 'in_progress' THEN 1
          WHEN e.status = 'planned' THEN 2
          ELSE 3
        END ASC,
        e.setup_start ASC`,
      [user.id]
    );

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
  })
);

app.get(
  '/api/events/:id',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const id = Number(req.params.id);

    if (!(await canViewEvent(user, id))) {
      res.status(403).json({ error: 'Bạn không được phân công vào Show/Tiệc này!' });
      return;
    }

    const event = await queryOne<any>('SELECT * FROM events WHERE id = $1', [id]);
    if (!event) {
      res.status(404).json({ error: 'Không tìm thấy Show/Tiệc' });
      return;
    }

    const rawAssignments = await queryAll<any>(
      `SELECT
        ea.*,
        emp.code AS employee_code,
        emp.name AS employee_name,
        emp.phone AS employee_phone,
        emp.role AS employee_role,
        emp.specialty AS employee_specialty
      FROM event_assignments ea
      JOIN employees emp ON emp.id = ea.employee_id
      WHERE ea.event_id = $1
      ORDER BY
        CASE WHEN emp.role = 'leader' THEN 0 ELSE 1 END ASC,
        emp.name ASC`,
      [id]
    );

    const staffConflictSql = `
      SELECT e.name
      FROM event_assignments ea2
      JOIN events e ON e.id = ea2.event_id
      WHERE ea2.employee_id = $1
        AND ea2.event_id != $2
        AND e.status NOT IN ('completed', 'cancelled')
        AND e.setup_start < $3
        AND e.teardown_end > $4
      LIMIT 1
    `;

    const assignments = await Promise.all(
      rawAssignments.map(async (asg) => {
        let conflictingEventName: string | null = null;
        if (event.status !== 'completed' && event.status !== 'cancelled') {
          const ov = await queryOne<{ name: string }>(staffConflictSql, [
            asg.employee_id,
            id,
            event.teardown_end,
            event.setup_start,
          ]);
          if (ov) conflictingEventName = ov.name;
        }
        return {
          ...asg,
          conflicting_event_name: isPlanner(user.role) ? conflictingEventName : null,
        };
      })
    );

    if (isPlanner(user.role)) {
      const hideCosts = !isAdmin(user.role);
      const items = await getEventItemsWithConflicts(id, hideCosts);
      const attendance = isAdmin(user.role)
        ? await queryAll<any>(
            `SELECT
              a.*,
              COALESCE(emp.name, a.casual_name) AS employee_name,
              CASE WHEN a.is_casual = 1 THEN 'VÃNG LAI' ELSE emp.code END AS employee_code,
              CASE WHEN a.is_casual = 1 THEN 'casual' ELSE emp.role END AS employee_role
            FROM attendance_logs a
            LEFT JOIN employees emp ON emp.id = a.employee_id
            WHERE a.event_id = $1
            ORDER BY a.check_in DESC`,
            [id]
          )
        : [];

      const subRentals = await queryAll<any>(
        `SELECT * FROM sub_rentals WHERE event_id = $1 ORDER BY due_date ASC`,
        [id]
      );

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

    const items = await getEventItemsWithConflicts(id, true);
    const ownAttendance = await queryAll<any>(
      `SELECT a.*, emp.name AS employee_name, emp.code AS employee_code, emp.role AS employee_role
       FROM attendance_logs a
       JOIN employees emp ON emp.id = a.employee_id
       WHERE a.event_id = $1 AND a.employee_id = $2
       ORDER BY a.check_in DESC`,
      [id, user.id]
    );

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
  })
);

app.post(
  '/api/events/:id/assignments',
  requirePlanner,
  asyncHandler(async (req, res) => {
    try {
      const eventId = Number(req.params.id);
      const { employee_id, assigned_task = 'setup', shift_note = '' } = req.body;
      await execSql(
        `INSERT INTO event_assignments (event_id, employee_id, assigned_task, shift_note)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT(event_id, employee_id) DO UPDATE SET
           assigned_task = excluded.assigned_task,
           shift_note = excluded.shift_note`,
        [eventId, Number(employee_id), assigned_task, shift_note.trim()]
      );

      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.delete(
  '/api/events/:eventId/assignments/:assignId',
  requirePlanner,
  asyncHandler(async (req, res) => {
    await execSql('DELETE FROM event_assignments WHERE id = $1 AND event_id = $2', [
      Number(req.params.assignId),
      Number(req.params.eventId),
    ]);
    res.json({ ok: true });
  })
);

// Part-time / Crew Pick & Tick (Supports both 1-tap toggle AND Partial Pick quantity!)
app.post(
  '/api/events/:eventId/items/:allocId/toggle-pick',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const eventId = Number(req.params.eventId);
    const allocId = Number(req.params.allocId);

    if (!(await canViewEvent(user, eventId))) {
      res.status(403).json({ error: 'Bạn không được phân công vào tiệc này!' });
      return;
    }

    const row = await queryOne<any>(
      'SELECT is_picked, planned_qty, picked_qty FROM event_items WHERE id = $1 AND event_id = $2',
      [allocId, eventId]
    );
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

    await execSql(
      `UPDATE event_items
       SET is_picked = $1, picked_qty = $2, picked_by = $3, picked_at = $4
       WHERE id = $5 AND event_id = $6`,
      [nextIsPicked, nextPickedQty, pickedBy, pickedTime, allocId, eventId]
    );

    res.json({
      ok: true,
      is_picked: nextIsPicked,
      picked_qty: nextPickedQty,
      picked_by: pickedBy,
      picked_at: pickedTime,
    });
  })
);

// Picker Note (Inline modal/popover, no window.prompt)
app.post(
  '/api/events/:eventId/items/:allocId/pick-note',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const eventId = Number(req.params.eventId);
    const allocId = Number(req.params.allocId);

    if (!(await canViewEvent(user, eventId))) {
      res.status(403).json({ error: 'Bạn không được phân công vào tiệc này!' });
      return;
    }

    const note = String(req.body.pick_note || '').trim();
    await execSql(
      `UPDATE event_items
       SET pick_note = $1
       WHERE id = $2 AND event_id = $3`,
      [note ? `${note} (${user.name})` : '', allocId, eventId]
    );

    res.json({ ok: true });
  })
);

// Venue Teardown Check (Kiểm đếm đồ lúc Dọn tiệc ngoài sảnh trước khi lên xe về kho!)
app.post(
  '/api/events/:eventId/items/:allocId/toggle-teardown',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const eventId = Number(req.params.eventId);
    const allocId = Number(req.params.allocId);

    if (!(await canViewEvent(user, eventId))) {
      res.status(403).json({ error: 'Bạn không được phân công vào tiệc này!' });
      return;
    }

    const row = await queryOne<any>(
      'SELECT teardown_checked FROM event_items WHERE id = $1 AND event_id = $2',
      [allocId, eventId]
    );
    if (!row) {
      res.status(404).json({ error: 'Không tìm thấy hạng mục vật dụng' });
      return;
    }

    const nextChecked = row.teardown_checked ? 0 : 1;
    await execSql(
      `UPDATE event_items
       SET teardown_checked = $1, teardown_by = $2
       WHERE id = $3 AND event_id = $4`,
      [nextChecked, nextChecked ? `${user.name} (${formatNowShortVN()})` : '', allocId, eventId]
    );

    res.json({ ok: true, teardown_checked: nextChecked });
  })
);

app.post(
  '/api/events',
  requirePlanner,
  asyncHandler(async (req, res) => {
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
      const row = await queryOne<{ id: number }>(
        `INSERT INTO events (
          code, name, event_type, venue, client_name, setup_start, event_time, teardown_end,
          leader_name, status, rate_multiplier, show_allowance, contract_value, notes
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'planned', $10, $11, $12, $13)
        RETURNING id`,
        [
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
          notes.trim(),
        ]
      );

      res.json({ id: row!.id });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.put(
  '/api/events/:id',
  requirePlanner,
  asyncHandler(async (req, res) => {
    try {
      const id = Number(req.params.id);
      const existing = await queryOne<any>('SELECT contract_value FROM events WHERE id = $1', [id]);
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

      await execSql(
        `UPDATE events
         SET code = $1, name = $2, event_type = $3, venue = $4, client_name = $5,
             setup_start = $6, event_time = $7, teardown_end = $8, leader_name = $9,
             status = $10, rate_multiplier = $11, show_allowance = $12, contract_value = $13, notes = $14
         WHERE id = $15`,
        [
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
          id,
        ]
      );
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.delete(
  '/api/events/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    try {
      await withTransaction(async (client) => {
        const checkedOutConsumables = await queryAll<any>(
          `SELECT ei.item_id, ei.exported_qty
           FROM event_items ei
           JOIN inventory_items i ON i.id = ei.item_id
           WHERE ei.event_id = $1 AND ei.status = 'checked_out' AND i.item_type = 'consumable'`,
          [id],
          client
        );

        for (const row of checkedOutConsumables) {
          await execSql(
            'UPDATE inventory_items SET total_quantity = total_quantity + $1 WHERE id = $2',
            [row.exported_qty, row.item_id],
            client
          );
        }

        await execSql('DELETE FROM events WHERE id = $1', [id], client);
      });
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

// Checklist Builder: Supports Section Name, Bulk Warehouse Items, AND Custom Ad-hoc Items!
app.post(
  '/api/events/:id/items',
  requirePlanner,
  asyncHandler(async (req, res) => {
    try {
      const eventId = Number(req.params.id);
      const hideCosts = !isAdmin(req.user!.role);

      const upsertWarehouseItem = async (
        itemId: number,
        qty: number,
        sectionName?: string,
        executor: QueryExecutor = pool
      ) => {
        const existing = await queryOne<any>(
          'SELECT id, status, section_name FROM event_items WHERE event_id = $1 AND item_id = $2 AND is_custom = 0',
          [eventId, itemId],
          executor
        );

        const sec = sectionName || existing?.section_name || 'Sân khấu & Backdrop';

        if (existing) {
          if (existing.status === 'planned') {
            await execSql(
              'UPDATE event_items SET planned_qty = $1, section_name = $2 WHERE id = $3',
              [qty, sec, existing.id],
              executor
            );
          }
        } else {
          await execSql(
            `INSERT INTO event_items (event_id, item_id, is_custom, section_name, planned_qty, status)
             VALUES ($1, $2, 0, $3, $4, 'planned')`,
            [eventId, itemId, sec, qty],
            executor
          );
        }
      };

      if (Array.isArray(req.body.items)) {
        const batchSection = req.body.section_name
          ? String(req.body.section_name).trim()
          : undefined;
        await withTransaction(async (client) => {
          for (const entry of req.body.items) {
            const qty = Number(entry.planned_qty || 0);
            if (entry.item_id && qty > 0) {
              await upsertWarehouseItem(
                Number(entry.item_id),
                qty,
                entry.section_name || batchSection,
                client
              );
            }
          }
        });
        res.json({ items: await getEventItemsWithConflicts(eventId, hideCosts) });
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

        await execSql(
          `INSERT INTO event_items (
            event_id, item_id, is_custom, section_name, custom_name, custom_unit, custom_location, planned_qty, status
          ) VALUES ($1, NULL, 1, $2, $3, $4, $5, $6, 'planned')`,
          [eventId, sec, customName, unit, loc, qty]
        );

        res.json({ items: await getEventItemsWithConflicts(eventId, hideCosts) });
        return;
      }

      const { item_id, planned_qty, section_name } = req.body;
      await upsertWarehouseItem(
        Number(item_id),
        Math.max(1, Number(planned_qty || 1)),
        section_name
      );
      res.json({ items: await getEventItemsWithConflicts(eventId, hideCosts) });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.delete(
  '/api/events/:eventId/items/:allocId',
  requirePlanner,
  asyncHandler(async (req, res) => {
    const eventId = Number(req.params.eventId);
    const allocId = Number(req.params.allocId);
    const alloc = await queryOne<any>(
      `SELECT ei.*, i.item_type
       FROM event_items ei
       LEFT JOIN inventory_items i ON i.id = ei.item_id
       WHERE ei.id = $1 AND ei.event_id = $2`,
      [allocId, eventId]
    );

    if (
      alloc &&
      alloc.status === 'checked_out' &&
      alloc.item_id &&
      alloc.item_type === 'consumable'
    ) {
      await execSql('UPDATE inventory_items SET total_quantity = total_quantity + $1 WHERE id = $2', [
        alloc.exported_qty,
        alloc.item_id,
      ]);
    }

    await execSql('DELETE FROM event_items WHERE id = $1 AND event_id = $2', [allocId, eventId]);
    res.json({ items: await getEventItemsWithConflicts(eventId, !isAdmin(req.user!.role)) });
  })
);

app.post(
  '/api/events/:id/checkout-all',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const eventId = Number(req.params.id);

    if (!isPlanner(user.role) && !(isLeader(user.role) && (await isAssignedToEvent(user.id, eventId)))) {
      res.status(403).json({
        error: 'Chỉ Người điều phối kho hoặc Đội trưởng mới được xác nhận Xuất kho!',
      });
      return;
    }

    try {
      await withTransaction(async (client) => {
        const plannedItems = await queryAll<any>(
          `SELECT ei.*, i.item_type
           FROM event_items ei
           LEFT JOIN inventory_items i ON i.id = ei.item_id
           WHERE ei.event_id = $1 AND ei.status = 'planned'`,
          [eventId],
          client
        );

        const nowTag = formatNowShortVN();
        for (const row of plannedItems) {
          const exportQty =
            Number(row.picked_qty || 0) > 0 ? Number(row.picked_qty) : Number(row.planned_qty);
          if (row.item_id && row.item_type === 'consumable') {
            await execSql(
              `UPDATE inventory_items
               SET total_quantity = GREATEST(0, total_quantity - $1)
               WHERE id = $2`,
              [exportQty, row.item_id],
              client
            );
          }
          await execSql(
            `UPDATE event_items
             SET exported_qty = $1,
                 picked_qty = $2,
                 is_picked = 1,
                 picked_by = CASE WHEN picked_by = '' THEN $3 ELSE picked_by END,
                 picked_at = CASE WHEN picked_at = '' THEN $4 ELSE picked_at END,
                 status = 'checked_out'
             WHERE id = $5`,
            [exportQty, exportQty, user.name, nowTag, row.id],
            client
          );
        }

        await execSql(
          `UPDATE events
           SET status = 'checked_out'
           WHERE id = $1 AND status = 'planned'`,
          [eventId],
          client
        );
      });

      res.json({ ok: true, items: await getEventItemsWithConflicts(eventId, !isAdmin(user.role)) });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.post(
  '/api/events/:id/return-items',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    const eventId = Number(req.params.id);

    if (!isPlanner(user.role) && !(isLeader(user.role) && (await isAssignedToEvent(user.id, eventId)))) {
      res.status(403).json({
        error: 'Chỉ Người điều phối kho hoặc Đội trưởng mới được xác nhận Thu hồi kho!',
      });
      return;
    }

    const { returns = [], mark_event_completed = true } = req.body;
    const quickFullReturn = Boolean(req.body.quick_full_return);

    try {
      await withTransaction(async (client) => {
        const checkedOutRows = await queryAll<any>(
          `SELECT ei.*, i.item_type
           FROM event_items ei
           LEFT JOIN inventory_items i ON i.id = ei.item_id
           WHERE ei.event_id = $1 AND ei.status = 'checked_out'`,
          [eventId],
          client
        );

        for (const row of checkedOutRows) {
          const custom = Array.isArray(returns)
            ? returns.find((r: any) => Number(r.alloc_id) === Number(row.id))
            : null;

          if (!quickFullReturn && !custom) continue;

          const exported = Number(row.exported_qty);
          if (row.is_custom === 1 || !row.item_id) {
            await execSql(
              `UPDATE event_items
               SET returned_good_qty = $1, teardown_checked = 1, status = 'returned'
               WHERE id = $2`,
              [exported, row.id],
              client
            );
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
              await execSql(
                `UPDATE inventory_items
                 SET broken_quantity = broken_quantity + $1,
                     total_quantity = GREATEST(0, total_quantity - $2)
                 WHERE id = $3`,
                [damaged, lost, row.item_id],
                client
              );
            }

            await execSql(
              `UPDATE event_items
               SET returned_good_qty = $1, damaged_qty = $2, lost_qty = $3, incident_note = $4, teardown_checked = 1, status = 'returned'
               WHERE id = $5`,
              [good, damaged, lost, note, row.id],
              client
            );
          } else {
            const unusedReturned = quickFullReturn
              ? 0
              : Math.min(exported, Math.max(0, Number(custom?.returned_good_qty || 0)));
            const note = quickFullReturn ? '' : custom?.incident_note || '';

            if (unusedReturned > 0) {
              await execSql(
                `UPDATE inventory_items
                 SET total_quantity = total_quantity + $1
                 WHERE id = $2`,
                [unusedReturned, row.item_id],
                client
              );
            }

            await execSql(
              `UPDATE event_items
               SET returned_good_qty = $1, damaged_qty = 0, lost_qty = 0, incident_note = $2, teardown_checked = 1, status = 'returned'
               WHERE id = $3`,
              [unusedReturned, note, row.id],
              client
            );
          }
        }

        const remainingCheckedOut =
          (
            await queryOne<{ c: number }>(
              `SELECT COUNT(*)::int AS c FROM event_items WHERE event_id = $1 AND status = 'checked_out'`,
              [eventId],
              client
            )
          )?.c || 0;

        if (remainingCheckedOut === 0 && mark_event_completed) {
          await execSql(`UPDATE events SET status = 'completed' WHERE id = $1`, [eventId], client);
        }
      });

      res.json({ ok: true, items: await getEventItemsWithConflicts(eventId, !isAdmin(user.role)) });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

// -------------------- INVENTORY & SUB-RENTALS (PLANNER + ADMIN) --------------------
app.get(
  '/api/inventory',
  requirePlanner,
  asyncHandler(async (req, res) => {
    const rows = await getInventoryWithLiveStock();
    if (isAdmin(req.user!.role)) {
      res.json(rows);
    } else {
      res.json(rows.map((r) => ({ ...r, unit_cost: 0 })));
    }
  })
);

app.post(
  '/api/inventory',
  requirePlanner,
  asyncHandler(async (req, res) => {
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
      const row = await queryOne<{ id: number }>(
        `INSERT INTO inventory_items (
          sku, name, item_type, category, unit, total_quantity, broken_quantity, min_stock, unit_cost, location, image_url, note
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        RETURNING id`,
        [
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
          note.trim(),
        ]
      );
      res.json({ id: row!.id });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.put(
  '/api/inventory/:id',
  requirePlanner,
  asyncHandler(async (req, res) => {
    try {
      const id = Number(req.params.id);
      const existing = await queryOne<any>(
        'SELECT unit_cost, image_url FROM inventory_items WHERE id = $1',
        [id]
      );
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

      await execSql(
        `UPDATE inventory_items
         SET sku = $1, name = $2, item_type = $3, category = $4, unit = $5,
             total_quantity = $6, broken_quantity = $7, min_stock = $8, unit_cost = $9, location = $10, image_url = $11, note = $12
         WHERE id = $13`,
        [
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
          id,
        ]
      );
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.post(
  '/api/inventory/:id/restock',
  requirePlanner,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const addQty = Math.max(1, Number(req.body.add_quantity || 1));
    await execSql('UPDATE inventory_items SET total_quantity = total_quantity + $1 WHERE id = $2', [
      addQty,
      id,
    ]);
    res.json({ ok: true });
  })
);

app.post(
  '/api/inventory/:id/repair',
  requirePlanner,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const repairQty = Math.max(1, Number(req.body.repair_quantity || 1));
    await execSql(
      `UPDATE inventory_items
       SET broken_quantity = GREATEST(0, broken_quantity - $1)
       WHERE id = $2`,
      [repairQty, id]
    );
    res.json({ ok: true });
  })
);

app.delete(
  '/api/inventory/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    await execSql('DELETE FROM inventory_items WHERE id = $1', [Number(req.params.id)]);
    res.json({ ok: true });
  })
);

app.get(
  '/api/sub-rentals',
  requirePlanner,
  asyncHandler(async (_req, res) => {
    const rows = await queryAll(`
      SELECT sr.*, e.name AS event_name
      FROM sub_rentals sr
      LEFT JOIN events e ON e.id = sr.event_id
      ORDER BY
        CASE WHEN sr.status = 'returned' THEN 1 ELSE 0 END ASC,
        sr.due_date ASC
    `);
    res.json(rows);
  })
);

app.post(
  '/api/sub-rentals',
  requirePlanner,
  asyncHandler(async (req, res) => {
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

      const row = await queryOne<{ id: number }>(
        `INSERT INTO sub_rentals (
          event_id, item_name, vendor_name, vendor_phone, quantity, unit,
          rental_cost, deposit_amount, pickup_date, due_date, returned_at, status, note
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL, $11, $12)
        RETURNING id`,
        [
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
        ]
      );
      res.json({ id: row!.id });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.put(
  '/api/sub-rentals/:id',
  requirePlanner,
  asyncHandler(async (req, res) => {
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

      await execSql(
        `UPDATE sub_rentals
         SET event_id = $1, item_name = $2, vendor_name = $3, vendor_phone = $4, quantity = $5, unit = $6,
             rental_cost = $7, deposit_amount = $8, pickup_date = $9, due_date = $10, status = $11, note = $12
         WHERE id = $13`,
        [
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
          id,
        ]
      );
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  })
);

app.post(
  '/api/sub-rentals/:id/mark-returned',
  requirePlanner,
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
    await execSql(
      `UPDATE sub_rentals
       SET status = 'returned', returned_at = $1
       WHERE id = $2`,
      [nowLocal, id]
    );
    res.json({ ok: true });
  })
);

app.delete(
  '/api/sub-rentals/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    await execSql('DELETE FROM sub_rentals WHERE id = $1', [Number(req.params.id)]);
    res.json({ ok: true });
  })
);

// -------------------- ERROR HANDLER --------------------
app.use('/api', (err: any, _req: Request, res: Response, _next: NextFunction) => {
  console.error('API Error:', err);
  res.status(500).json({ error: err?.message || 'Lỗi kết nối cơ sở dữ liệu' });
});

// -------------------- STATIC FRONTEND IN PRODUCTION --------------------
const distPath = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath));
  app.get('{*splat}', (_req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

async function startServer() {
  await initSchema();
  await seedDemoData(false);

  const PORT = Number(process.env.PORT || 3001);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Kiến Gỗ API Server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Không thể khởi động server:', err);
  process.exit(1);
});
