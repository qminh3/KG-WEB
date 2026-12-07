import 'dotenv/config';
import pg, { Pool, PoolClient } from 'pg';
import { calculateSplitHours, calculateTotalPay } from './payroll.ts';
import { hashPin } from './auth.ts';

// Parse PostgreSQL int8 (COUNT, SUM of ints) and numeric as JS numbers
pg.types.setTypeParser(20, (val: string) => Number(val));
pg.types.setTypeParser(1700, (val: string) => Number(val));

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error(
    'Thiếu biến môi trường DATABASE_URL! Vui lòng tạo file .env và điền chuỗi kết nối PostgreSQL từ Supabase.'
  );
}

const isLocalDb =
  connectionString?.includes('localhost') || connectionString?.includes('127.0.0.1');

export const pool = new Pool({
  connectionString: connectionString || undefined,
  ssl: isLocalDb ? false : { rejectUnauthorized: false },
  max: 10,
});

export type QueryExecutor = Pool | PoolClient;

export async function queryAll<T = any>(
  sql: string,
  params: any[] = [],
  executor: QueryExecutor = pool
): Promise<T[]> {
  const result = await executor.query(sql, params);
  return result.rows as T[];
}

export async function queryOne<T = any>(
  sql: string,
  params: any[] = [],
  executor: QueryExecutor = pool
): Promise<T | undefined> {
  const result = await executor.query(sql, params);
  return result.rows[0] as T | undefined;
}

export async function execSql(
  sql: string,
  params: any[] = [],
  executor: QueryExecutor = pool
): Promise<void> {
  await executor.query(sql, params);
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function expireOutdatedTempAccounts(): Promise<void> {
  const nowIso = new Date().toISOString();
  const expiredRows = await queryAll<{ id: number }>(
    `SELECT id FROM employees
     WHERE active = 1 AND access_expires_at IS NOT NULL AND access_expires_at != '' AND access_expires_at < $1`,
    [nowIso]
  );

  if (expiredRows.length > 0) {
    for (const r of expiredRows) {
      await execSql(`UPDATE employees SET active = 0 WHERE id = $1`, [r.id]);
      await execSql(`DELETE FROM auth_sessions WHERE employee_id = $1`, [r.id]);
    }
  }
}

export async function seedDefaultChecklistTemplates(executor: QueryExecutor = pool): Promise<void> {
  const tplCountRow = await queryOne<{ c: number }>(
    'SELECT COUNT(*)::int AS c FROM checklist_templates',
    [],
    executor
  );
  if ((tplCountRow?.c || 0) > 0) return;

  const findSkuId = async (sku: string): Promise<number | null> => {
    const row = await queryOne<{ id: number }>(
      'SELECT id FROM inventory_items WHERE sku = $1',
      [sku],
      executor
    );
    return row ? row.id : null;
  };

  const insertTemplate = async (name: string, eventType: string, description: string) => {
    const row = await queryOne<{ id: number }>(
      `INSERT INTO checklist_templates (name, event_type, description)
       VALUES ($1, $2, $3) RETURNING id`,
      [name, eventType, description],
      executor
    );
    return row!.id;
  };

  const insertTplItem = async (
    templateId: number,
    itemId: number | null,
    isCustom: number,
    customName: string,
    customUnit: string,
    sectionName: string,
    defaultQty: number
  ) => {
    await execSql(
      `INSERT INTO checklist_template_items (
        template_id, item_id, is_custom, custom_name, custom_unit, section_name, default_qty
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [templateId, itemId, isCustom, customName, customUnit, sectionName, defaultQty],
      executor
    );
  };

  // Template 1: Gói Cưới Nhà Hàng (Backdrop + Gallery)
  const t1 = await insertTemplate(
    'Combo Tiệc Cưới Sảnh Nhà Hàng (Backdrop + Gallery)',
    'wedding',
    'Bộ khung vòm backdrop, bàn gallery, đèn pha và vật tư thi công tiêu chuẩn'
  );
  const kh01 = await findSkuId('KH-01');
  const dn01 = await findSkuId('DN-01');
  const hl01 = await findSkuId('HL-01');
  const pk01 = await findSkuId('PK-01');
  const as01 = await findSkuId('AS-01');
  const vt01 = await findSkuId('VT-01');
  const vt02 = await findSkuId('VT-02');
  const vt03 = await findSkuId('VT-03');
  const bg01 = await findSkuId('BG-01');
  const vt04 = await findSkuId('VT-04');

  if (kh01) await insertTplItem(t1, kh01, 0, '', 'Bộ', 'Sân khấu & Backdrop', 2);
  if (dn01) await insertTplItem(t1, dn01, 0, '', 'Cái', 'Lối đi & Bàn tiệc', 6);
  if (hl01) await insertTplItem(t1, hl01, 0, '', 'Thùng', 'Sảnh đón & Cổng hoa', 4);
  if (pk01) await insertTplItem(t1, pk01, 0, '', 'Thùng', 'Bàn Gallery', 2);
  if (as01) await insertTplItem(t1, as01, 0, '', 'Cái', 'Ánh sáng & Điện', 6);
  if (vt01) await insertTplItem(t1, vt01, 0, '', 'Thùng', 'Đồ nghề & Vật tư chung', 2);
  if (vt02) await insertTplItem(t1, vt02, 0, '', 'Bịch', 'Đồ nghề & Vật tư chung', 2);
  if (vt03) await insertTplItem(t1, vt03, 0, '', 'Cuộn', 'Đồ nghề & Vật tư chung', 2);
  await insertTplItem(
    t1,
    null,
    1,
    'Bảng Welcome In Fomex Tên Cô Dâu - Chú Rể',
    'Tấm',
    'Sảnh đón & Cổng hoa',
    1
  );

  // Template 2: Gói Lễ Gia Tiên
  const t2 = await insertTemplate(
    'Combo Lễ Gia Tiên Tư Gia Tiêu Chuẩn',
    'giatien',
    'Bộ bàn ghế gia tiên, đôn hoa hai bên, xốp cắm hoa và chữ Hỷ'
  );
  if (bg01) await insertTplItem(t2, bg01, 0, '', 'Bộ', 'Lễ Gia Tiên', 1);
  if (dn01) await insertTplItem(t2, dn01, 0, '', 'Cái', 'Lễ Gia Tiên', 2);
  if (vt01) await insertTplItem(t2, vt01, 0, '', 'Thùng', 'Đồ nghề & Vật tư chung', 1);
  if (vt02) await insertTplItem(t2, vt02, 0, '', 'Bịch', 'Đồ nghề & Vật tư chung', 1);
  await insertTplItem(t2, null, 1, 'Bộ Chữ Hỷ & Bảng Tên Gia Tiên Cắt CNC', 'Bộ', 'Lễ Gia Tiên', 1);

  // Template 3: Thùng Đồ Nghề Kỹ Thuật Bắt Buộc
  const t3 = await insertTemplate(
    'Thùng Đồ Nghề & Vật Tư Kỹ Thuật Đi Tiệc (Chống quên)',
    'other',
    'Luôn thêm vào mọi tiệc để tránh thiếu ổ điện, dây rút, băng keo, đồ nghề ngoài sảnh'
  );
  if (vt02) await insertTplItem(t3, vt02, 0, '', 'Bịch', 'Đồ nghề & Vật tư chung', 2);
  if (vt03) await insertTplItem(t3, vt03, 0, '', 'Cuộn', 'Đồ nghề & Vật tư chung', 2);
  if (vt04) await insertTplItem(t3, vt04, 0, '', 'Bình', 'Đồ nghề & Vật tư chung', 1);
  await insertTplItem(
    t3,
    null,
    1,
    'Thùng Đồ Nghề Thi Công (Kìm, kéo cắt kẽm, búa, súng bắn keo, ổ điện 15m)',
    'Thùng',
    'Đồ nghề & Vật tư chung',
    1
  );
}

export async function initSchema(): Promise<void> {
  await execSql(`
    CREATE TABLE IF NOT EXISTS company_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      company_name TEXT NOT NULL DEFAULT 'Kiến Gỗ',
      day_start TEXT NOT NULL DEFAULT '06:00',
      night_start TEXT NOT NULL DEFAULT '22:00',
      default_day_rate INTEGER NOT NULL DEFAULT 35000,
      default_night_rate INTEGER NOT NULL DEFAULT 50000,
      show_demo_login INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS employees (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      bank_info TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'parttime',
      specialty TEXT NOT NULL DEFAULT '',
      use_custom_rate INTEGER NOT NULL DEFAULT 0,
      custom_day_rate INTEGER,
      custom_night_rate INTEGER,
      pin_hash TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      access_expires_at TEXT,
      note TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS auth_sessions (
      token TEXT PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS events (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      event_type TEXT NOT NULL DEFAULT 'wedding',
      venue TEXT NOT NULL DEFAULT '',
      client_name TEXT NOT NULL DEFAULT '',
      setup_start TEXT NOT NULL,
      event_time TEXT NOT NULL,
      teardown_end TEXT NOT NULL,
      leader_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'planned',
      rate_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.0,
      show_allowance INTEGER NOT NULL DEFAULT 0,
      contract_value INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS event_assignments (
      id SERIAL PRIMARY KEY,
      event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      assigned_task TEXT NOT NULL DEFAULT 'setup',
      shift_note TEXT NOT NULL DEFAULT '',
      UNIQUE(event_id, employee_id)
    );

    CREATE TABLE IF NOT EXISTS attendance_logs (
      id SERIAL PRIMARY KEY,
      employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
      is_casual INTEGER NOT NULL DEFAULT 0,
      casual_name TEXT NOT NULL DEFAULT '',
      casual_pay_info TEXT NOT NULL DEFAULT '',
      event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
      work_type TEXT NOT NULL DEFAULT 'workshop',
      check_in TEXT NOT NULL,
      check_out TEXT,
      break_minutes INTEGER NOT NULL DEFAULT 0,
      day_hours DOUBLE PRECISION NOT NULL DEFAULT 0,
      night_hours DOUBLE PRECISION NOT NULL DEFAULT 0,
      total_hours DOUBLE PRECISION NOT NULL DEFAULT 0,
      applied_day_rate INTEGER NOT NULL DEFAULT 35000,
      applied_night_rate INTEGER NOT NULL DEFAULT 50000,
      multiplier DOUBLE PRECISION NOT NULL DEFAULT 1.0,
      allowance INTEGER NOT NULL DEFAULT 0,
      expense_amount INTEGER NOT NULL DEFAULT 0,
      expense_note TEXT NOT NULL DEFAULT '',
      advance_amount INTEGER NOT NULL DEFAULT 0,
      is_manual_override INTEGER NOT NULL DEFAULT 0,
      manual_total_pay INTEGER,
      total_pay INTEGER NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      paid_at TEXT,
      gps_location TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'self',
      status TEXT NOT NULL DEFAULT 'working',
      note TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS salary_advances (
      id SERIAL PRIMARY KEY,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      amount INTEGER NOT NULL DEFAULT 0,
      advance_date TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      is_settled INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS inventory_items (
      id SERIAL PRIMARY KEY,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      item_type TEXT NOT NULL DEFAULT 'reusable',
      category TEXT NOT NULL DEFAULT 'Đạo cụ chung',
      unit TEXT NOT NULL DEFAULT 'Cái',
      total_quantity INTEGER NOT NULL DEFAULT 0,
      broken_quantity INTEGER NOT NULL DEFAULT 0,
      min_stock INTEGER NOT NULL DEFAULT 2,
      unit_cost INTEGER NOT NULL DEFAULT 0,
      location TEXT NOT NULL DEFAULT '',
      image_url TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS event_items (
      id SERIAL PRIMARY KEY,
      event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      item_id INTEGER REFERENCES inventory_items(id) ON DELETE CASCADE,
      is_custom INTEGER NOT NULL DEFAULT 0,
      section_name TEXT NOT NULL DEFAULT 'Sân khấu & Backdrop',
      custom_name TEXT NOT NULL DEFAULT '',
      custom_unit TEXT NOT NULL DEFAULT 'Cái',
      custom_location TEXT NOT NULL DEFAULT 'Khu tập kết',
      planned_qty INTEGER NOT NULL DEFAULT 1,
      picked_qty INTEGER NOT NULL DEFAULT 0,
      exported_qty INTEGER NOT NULL DEFAULT 0,
      returned_good_qty INTEGER NOT NULL DEFAULT 0,
      damaged_qty INTEGER NOT NULL DEFAULT 0,
      lost_qty INTEGER NOT NULL DEFAULT 0,
      is_picked INTEGER NOT NULL DEFAULT 0,
      picked_by TEXT NOT NULL DEFAULT '',
      picked_at TEXT NOT NULL DEFAULT '',
      pick_note TEXT NOT NULL DEFAULT '',
      teardown_checked INTEGER NOT NULL DEFAULT 0,
      teardown_by TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'planned',
      incident_note TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS checklist_templates (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      event_type TEXT NOT NULL DEFAULT 'wedding',
      description TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS checklist_template_items (
      id SERIAL PRIMARY KEY,
      template_id INTEGER NOT NULL REFERENCES checklist_templates(id) ON DELETE CASCADE,
      item_id INTEGER REFERENCES inventory_items(id) ON DELETE CASCADE,
      is_custom INTEGER NOT NULL DEFAULT 0,
      custom_name TEXT NOT NULL DEFAULT '',
      custom_unit TEXT NOT NULL DEFAULT 'Cái',
      section_name TEXT NOT NULL DEFAULT 'Sân khấu & Backdrop',
      default_qty INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS sub_rentals (
      id SERIAL PRIMARY KEY,
      event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
      item_name TEXT NOT NULL,
      vendor_name TEXT NOT NULL,
      vendor_phone TEXT NOT NULL DEFAULT '',
      quantity INTEGER NOT NULL DEFAULT 1,
      unit TEXT NOT NULL DEFAULT 'Cái',
      rental_cost INTEGER NOT NULL DEFAULT 0,
      deposit_amount INTEGER NOT NULL DEFAULT 0,
      pickup_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      returned_at TEXT,
      status TEXT NOT NULL DEFAULT 'booked',
      note TEXT NOT NULL DEFAULT ''
    );
  `);

  // Safe schema upgrades
  await execSql(`
    ALTER TABLE company_settings ADD COLUMN IF NOT EXISTS show_demo_login INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE employees ADD COLUMN IF NOT EXISTS pin_hash TEXT NOT NULL DEFAULT '';
    ALTER TABLE employees ADD COLUMN IF NOT EXISTS access_expires_at TEXT;
    ALTER TABLE employees ADD COLUMN IF NOT EXISTS bank_info TEXT NOT NULL DEFAULT '';
    ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS image_url TEXT NOT NULL DEFAULT '';
    ALTER TABLE attendance_logs ADD COLUMN IF NOT EXISTS expense_amount INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE attendance_logs ADD COLUMN IF NOT EXISTS expense_note TEXT NOT NULL DEFAULT '';
    ALTER TABLE attendance_logs ADD COLUMN IF NOT EXISTS advance_amount INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE event_items ADD COLUMN IF NOT EXISTS section_name TEXT NOT NULL DEFAULT 'Sân khấu & Backdrop';
    ALTER TABLE event_items ADD COLUMN IF NOT EXISTS picked_qty INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE event_items ADD COLUMN IF NOT EXISTS teardown_checked INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE event_items ADD COLUMN IF NOT EXISTS teardown_by TEXT NOT NULL DEFAULT '';
  `);
  await execSql(
    `UPDATE event_items SET picked_qty = planned_qty WHERE is_picked = 1 AND picked_qty = 0;`
  );

  const row = await queryOne<{ id: number; company_name: string }>(
    'SELECT id, company_name FROM company_settings WHERE id = 1'
  );
  if (!row) {
    await execSql(`
      INSERT INTO company_settings (id, company_name, day_start, night_start, default_day_rate, default_night_rate, show_demo_login)
      VALUES (1, 'Kiến Gỗ', '06:00', '22:00', 35000, 50000, 1)
    `);
  } else if (row.company_name === 'KG Wedding & Event Decor') {
    await execSql(`UPDATE company_settings SET company_name = 'Kiến Gỗ' WHERE id = 1`);
  }

  const defaultStaffPin = hashPin('1234');
  await execSql(
    `UPDATE employees SET pin_hash = $1 WHERE pin_hash = '' OR pin_hash IS NULL`,
    [defaultStaffPin]
  );

  const empCountRow = await queryOne<{ c: number }>('SELECT COUNT(*)::int AS c FROM employees');
  if ((empCountRow?.c || 0) > 0) {
    const coordExists = await queryOne(`SELECT id FROM employees WHERE role = 'coordinator'`);
    if (!coordExists) {
      await execSql(
        `INSERT INTO employees (code, name, phone, bank_info, role, specialty, use_custom_rate, custom_day_rate, custom_night_rate, pin_hash, active, note)
         VALUES ('CK01', 'Lê Minh Châu', '0919888777', '1903445566 - Techcombank', 'coordinator', 'Lên Checklist đồ Tiệc & Điều phối Kho', 1, 45000, 65000, $1, 1, 'Chuyên trách lên danh sách vật dụng mang đi từng Tiệc để Part-time pick đồ')
         ON CONFLICT (code) DO NOTHING`,
        [defaultStaffPin]
      );
    }

    const oncallExists = await queryOne(`SELECT id FROM employees WHERE code = 'VL01'`);
    if (!oncallExists) {
      await execSql(
        `INSERT INTO employees (code, name, phone, bank_info, role, specialty, use_custom_rate, custom_day_rate, custom_night_rate, pin_hash, active, note)
         VALUES ('VL01', 'Đỗ Thanh Sơn', '0937112233', '0937112233 - MB Bank', 'freelancer', 'Bốc xếp khung sắt & Tháo dỡ đêm (Kêu thêm)', 1, 40000, 60000, $1, 1, 'Nhân sự vãng lai: Rảnh tối T6-CN, thiếu người gọi trước 3 tiếng')
         ON CONFLICT (code) DO NOTHING`,
        [defaultStaffPin]
      );

      await execSql(
        `INSERT INTO employees (code, name, phone, bank_info, role, specialty, use_custom_rate, custom_day_rate, custom_night_rate, pin_hash, active, note)
         VALUES ('VL02', 'Huỳnh Mỹ Linh', '0945667788', '1029384756 - Vietcombank', 'freelancer', 'Thợ cắm hoa tươi thời vụ (Kêu thêm)', 1, 45000, 65000, $1, 1, 'Nhân sự vãng lai: Chuyên chạy phụ cắm hoa khi kẹt nhiều tiệc cưới cùng ngày')
         ON CONFLICT (code) DO NOTHING`,
        [defaultStaffPin]
      );
    }

    await seedDefaultChecklistTemplates();
  }

  await expireOutdatedTempAccounts();
}

async function seedDefaultAssignmentsForExistingEvents(executor: QueryExecutor): Promise<void> {
  const getEmpId = async (code: string) =>
    (await queryOne<{ id: number }>('SELECT id FROM employees WHERE code = $1', [code], executor))
      ?.id;
  const getEvId = async (code: string) =>
    (await queryOne<{ id: number }>('SELECT id FROM events WHERE code = $1', [code], executor))?.id;

  const ins = async (eventId: number, empId: number, task: string, note: string) => {
    await execSql(
      `INSERT INTO event_assignments (event_id, employee_id, assigned_task, shift_note)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (event_id, employee_id) DO NOTHING`,
      [eventId, empId, task, note],
      executor
    );
  };

  const pt01 = await getEmpId('PT01');
  const pt02 = await getEmpId('PT02');
  const pt03 = await getEmpId('PT03');
  const pt04 = await getEmpId('PT04');
  const pt05 = await getEmpId('PT05');

  const ev1 = await getEvId('SHOW-2612-01');
  const ev2 = await getEvId('SHOW-2612-02');
  const ev3 = await getEvId('SHOW-2612-03');
  const ev4 = await getEvId('SHOW-2612-04');

  if (ev2 && pt02) await ins(ev2, pt02, 'setup', 'Phụ trách cắm hoa tươi & bàn gia tiên');
  if (ev2 && pt04) await ins(ev2, pt04, 'teardown', 'Phụ xếp nến & chiều mai thu hồi đồ');

  if (ev3 && pt01) await ins(ev3, pt01, 'setup', 'Đội trưởng lắp khung backdrop & đèn');
  if (ev3 && pt03) await ins(ev3, pt03, 'workshop', 'Pick đủ checklist kho & đi lắp đặt tối T7');
  if (ev3 && pt04)
    await ins(ev3, pt04, 'standby', 'Pick thùng phụ kiện Gallery & trực tiệc trưa CN');

  if (ev4 && pt05) await ins(ev4, pt05, 'setup', 'Thi công ca đêm GEM Center');
  if (ev4 && pt02) await ins(ev4, pt02, 'setup', 'Cắm hoa sảnh chính Castor');

  if (ev1 && pt01) await ins(ev1, pt01, 'setup', 'Lắp đặt Gala');
  if (ev1 && pt03) await ins(ev1, pt03, 'setup', 'Phụ thi công');
  if (ev1 && pt05) await ins(ev1, pt05, 'teardown', 'Tháo dỡ đêm');
}

export async function seedDemoData(forceReset = false): Promise<void> {
  const empCountRow = await queryOne<{ c: number }>('SELECT COUNT(*)::int AS c FROM employees');
  if ((empCountRow?.c || 0) > 0 && !forceReset) return;

  await withTransaction(async (client) => {
    await execSql(
      `TRUNCATE TABLE
        auth_sessions,
        salary_advances,
        attendance_logs,
        event_assignments,
        checklist_template_items,
        checklist_templates,
        event_items,
        sub_rentals,
        events,
        inventory_items,
        employees
      RESTART IDENTITY CASCADE`,
      [],
      client
    );

    await execSql(
      `UPDATE company_settings
       SET company_name = 'Kiến Gỗ',
           day_start = '06:00',
           night_start = '22:00',
           default_day_rate = 35000,
           default_night_rate = 50000,
           show_demo_login = 1
       WHERE id = 1`,
      [],
      client
    );

    const pinDirector = hashPin('9999');
    const pinStaff = hashPin('1234');

    const insertEmp = async (
      code: string,
      name: string,
      phone: string,
      bankInfo: string,
      role: string,
      specialty: string,
      useCustomRate: number,
      customDayRate: number | null,
      customNightRate: number | null,
      pinHash: string,
      note: string
    ) => {
      const row = await queryOne<{ id: number }>(
        `INSERT INTO employees (code, name, phone, bank_info, role, specialty, use_custom_rate, custom_day_rate, custom_night_rate, pin_hash, active, access_expires_at, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, NULL, $11)
         RETURNING id`,
        [
          code,
          name,
          phone,
          bankInfo,
          role,
          specialty,
          useCustomRate,
          customDayRate,
          customNightRate,
          pinHash,
          note,
        ],
        client
      );
      return row!.id;
    };

    const empIds: Record<string, number> = {};
    empIds['GD01'] = await insertEmp(
      'GD01',
      'Giám Đốc Điều Hành',
      '0901112222',
      '',
      'director',
      'Ban Giám Đốc',
      0,
      null,
      null,
      pinDirector,
      'Toàn quyền xem tài chính, hợp đồng, bảng lương & cấu hình hệ thống'
    );
    empIds['QL01'] = await insertEmp(
      'QL01',
      'Đặng Thu Hà',
      '0909998877',
      '1902888999 - Techcombank',
      'manager',
      'Quản lý Điều phối & Duyệt công',
      1,
      50000,
      70000,
      pinStaff,
      'Quản lý chung, duyệt lương & phân công nhân sự'
    );
    empIds['CK01'] = await insertEmp(
      'CK01',
      'Lê Minh Châu',
      '0919888777',
      '1903445566 - Techcombank',
      'coordinator',
      'Người lên Checklist đồ Tiệc & Kho',
      1,
      45000,
      65000,
      pinStaff,
      'Chuyên lên danh sách đồ mang đi từng Tiệc & kiểm tra Part-time pick đồ'
    );
    empIds['PT01'] = await insertEmp(
      'PT01',
      'Nguyễn Minh Tuấn',
      '0908123456',
      '007100123456 - VCB',
      'leader',
      'Đội trưởng Khung sắt & Ánh sáng',
      1,
      55000,
      75000,
      pinStaff,
      'Đội trưởng hiện trường'
    );
    empIds['PT02'] = await insertEmp(
      'PT02',
      'Trần Thảo Vy',
      '0912345678',
      '1012345678 - VCB',
      'parttime',
      'Part-time cắm hoa & Pick phụ kiện',
      1,
      45000,
      65000,
      pinStaff,
      'Chuyên cổng hoa & bàn Gallery cưới'
    );
    empIds['PT03'] = await insertEmp(
      'PT03',
      'Lê Hoàng Nam',
      '0933445566',
      '0933445566 - MB Bank',
      'parttime',
      'Part-time kho (Pick đồ) & Chạy tiệc',
      0,
      null,
      null,
      pinStaff,
      'Làm được ca đêm cuối tuần'
    );
    empIds['PT04'] = await insertEmp(
      'PT04',
      'Phạm Gia Hân',
      '0977889900',
      '0977889900 - Momo/TPBank',
      'parttime',
      'Part-time Pick đồ Gallery & Phụ hoa',
      0,
      null,
      null,
      pinStaff,
      'Sinh viên mỹ thuật, rảnh chiều & tối'
    );
    empIds['PT05'] = await insertEmp(
      'PT05',
      'Võ Quốc Bảo',
      '0966554433',
      '0966554433 - ACB',
      'freelancer',
      'Tháo dỡ đêm & Bốc xếp (Kêu thêm)',
      1,
      40000,
      60000,
      pinStaff,
      'Chỉ kêu khi có tiệc lớn tháo dỡ rạng sáng'
    );
    empIds['VL01'] = await insertEmp(
      'VL01',
      'Đỗ Thanh Sơn',
      '0937112233',
      '0937112233 - MB Bank',
      'freelancer',
      'Bốc xếp khung sắt (Kêu thêm)',
      1,
      40000,
      60000,
      pinStaff,
      'Rảnh tối T6-CN, thiếu người gọi trước 3 tiếng'
    );
    empIds['VL02'] = await insertEmp(
      'VL02',
      'Huỳnh Mỹ Linh',
      '0945667788',
      '1029384756 - Vietcombank',
      'freelancer',
      'Thợ cắm hoa tươi thời vụ (Kêu thêm)',
      1,
      45000,
      65000,
      pinStaff,
      'Gọi tăng cường khi trùng nhiều tiệc cưới'
    );

    const insertEvent = async (
      code: string,
      name: string,
      eventType: string,
      venue: string,
      clientName: string,
      setupStart: string,
      eventTime: string,
      teardownEnd: string,
      leaderName: string,
      status: string,
      rateMultiplier: number,
      showAllowance: number,
      contractValue: number,
      notes: string
    ) => {
      const row = await queryOne<{ id: number }>(
        `INSERT INTO events (code, name, event_type, venue, client_name, setup_start, event_time, teardown_end, leader_name, status, rate_multiplier, show_allowance, contract_value, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING id`,
        [
          code,
          name,
          eventType,
          venue,
          clientName,
          setupStart,
          eventTime,
          teardownEnd,
          leaderName,
          status,
          rateMultiplier,
          showAllowance,
          contractValue,
          notes,
        ],
        client
      );
      return row!.id;
    };

    const ev1 = await insertEvent(
      'SHOW-2612-01',
      'Gala Dinner Kỷ Niệm 10 Năm NovaTech',
      'corporate',
      'Sheraton Saigon - Grand Ballroom',
      'Công ty NovaTech',
      '2026-12-02T20:00',
      '2026-12-03T18:30',
      '2026-12-03T23:45',
      'Nguyễn Minh Tuấn',
      'completed',
      1.0,
      50000,
      95000000,
      'Setup xuyên đêm từ 20h vì sảnh vướng hội nghị chiều'
    );
    const ev2 = await insertEvent(
      'SHOW-2612-02',
      'Lễ Gia Tiên Minh Đức & Lan Anh',
      'giatien',
      'Biệt thự Khu Him Lam, Quận 7',
      'Gia đình chú Hải',
      '2026-12-04T07:30',
      '2026-12-05T08:30',
      '2026-12-05T14:30',
      'Trần Thảo Vy',
      'checked_out',
      1.0,
      0,
      28000000,
      'Tone Đỏ Rượu - Vàng Đồng, chiều mai 14h30 qua tháo dỡ thu hồi đồ'
    );
    const ev3 = await insertEvent(
      'SHOW-2612-03',
      'Wedding Minh Khôi & Bảo Ngọc',
      'wedding',
      'White Palace Hoàng Văn Thụ - Sảnh A',
      'Minh Khôi',
      '2026-12-05T21:30',
      '2026-12-06T11:00',
      '2026-12-06T16:00',
      'Nguyễn Minh Tuấn',
      'planned',
      1.0,
      50000,
      88000000,
      'Concept Vườn Địa Đàng Trắng - Xanh lá, cần pick đủ đèn pha và đôn mica trước 19h tối T7'
    );
    const ev4 = await insertEvent(
      'SHOW-2612-04',
      'Wedding Quốc Anh & Thanh Trúc (VIP)',
      'wedding',
      'GEM Center - Sảnh Castor',
      'Thanh Trúc',
      '2026-12-05T22:30',
      '2026-12-06T18:00',
      '2026-12-06T23:30',
      'Võ Quốc Bảo',
      'planned',
      1.2,
      80000,
      135000000,
      'Show VIP cuối tuần, nhân hệ số lương x1.2 + phụ cấp ăn đêm 80k/người'
    );

    const insertItem = async (
      sku: string,
      name: string,
      itemType: string,
      category: string,
      unit: string,
      totalQuantity: number,
      brokenQuantity: number,
      minStock: number,
      unitCost: number,
      location: string,
      note: string
    ) => {
      const row = await queryOne<{ id: number }>(
        `INSERT INTO inventory_items (sku, name, item_type, category, unit, total_quantity, broken_quantity, min_stock, unit_cost, location, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id`,
        [sku, name, itemType, category, unit, totalQuantity, brokenQuantity, minStock, unitCost, location, note],
        client
      );
      return row!.id;
    };

    const invIds: Record<string, number> = {};
    invIds['KH-01'] = await insertItem('KH-01', 'Khung Backdrop Vòm Sắt Luxury 4m x 3m', 'reusable', 'Khung & Sân khấu', 'Bộ', 3, 0, 1, 4500000, 'Khu A - Khung sắt', 'Tháo lắp 4 khớp nối');
    invIds['DN-01'] = await insertItem('DN-01', 'Đôn Hoa Mica Trong Suốt Cao 1m', 'reusable', 'Bàn ghế & Đôn', 'Cái', 10, 1, 4, 850000, 'Kệ B1 - Đôn & Bục', '1 cái đang nứt chân chờ dán keo UV');
    invIds['AS-01'] = await insertItem('AS-01', 'Đèn Pha COB Vàng Nắng 100W Chiếu Backdrop', 'reusable', 'Ánh sáng & Điện', 'Cái', 16, 0, 4, 650000, 'Tủ Điện C1', 'Kèm dây nguồn nối dài 10m');
    invIds['PK-01'] = await insertItem('PK-01', 'Thùng Chân Nến Pha Lê Bàn Gallery (Set 10 cái)', 'reusable', 'Phụ kiện Gallery', 'Thùng', 5, 1, 2, 1200000, 'Kệ D2 - Đồ dễ vỡ', 'Bọc mút xốp kỹ khi vận chuyển');
    invIds['HL-01'] = await insertItem('HL-01', 'Thùng Hoa Lụa Cẩm Tú Cầu & Hồng Kem Cao Cấp', 'reusable', 'Hoa lụa & Cây', 'Thùng', 12, 0, 3, 1500000, 'Kệ Hoa E1', 'Mỗi thùng đủ phủ 2m dài lối đi');
    invIds['BG-01'] = await insertItem('BG-01', 'Bộ Bàn Ghế Lễ Gia Tiên Trắng Gold (1 bàn + 6 ghế)', 'reusable', 'Bàn ghế & Đôn', 'Bộ', 3, 0, 1, 6000000, 'Khu B - Gia tiên', 'Bao gồm nệm ghế bọc nhung');

    invIds['VT-01'] = await insertItem('VT-01', 'Xốp Cắm Hoa Tươi Oasis Xanh (Thùng 20 viên)', 'consumable', 'Vật tư tiêu hao', 'Thùng', 4, 0, 6, 240000, 'Kho Vật Tư K1', 'Đang dưới định mức tối thiểu');
    invIds['VT-02'] = await insertItem('VT-02', 'Dây Rút Nhựa Trắng 25cm (Bịch 500 sợi)', 'consumable', 'Vật tư tiêu hao', 'Bịch', 14, 0, 5, 45000, 'Kho Vật Tư K1', 'Dùng buộc lưới hoa & khung');
    invIds['VT-03'] = await insertItem('VT-03', 'Băng Keo Vải Đen Dán Thảm Sân Khấu', 'consumable', 'Vật tư tiêu hao', 'Cuộn', 5, 0, 8, 38000, 'Kho Vật Tư K2', 'Sắp hết kho, cần nhập gấp');
    invIds['VT-04'] = await insertItem('VT-04', 'Sơn Xịt Vàng Gold / Trắng ATM', 'consumable', 'Vật tư tiêu hao', 'Bình', 16, 0, 6, 35000, 'Kho Vật Tư K2', 'Dặm khung trầy tại công trình');

    await seedDefaultChecklistTemplates(client);

    const insertAlloc = async (...args: any[]) => {
      await execSql(
        `INSERT INTO event_items (
          event_id, item_id, is_custom, section_name, custom_name, custom_unit, custom_location,
          planned_qty, picked_qty, exported_qty, returned_good_qty, damaged_qty, lost_qty,
          is_picked, picked_by, picked_at, pick_note, teardown_checked, teardown_by, status, incident_note
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
        args,
        client
      );
    };

    await insertAlloc(ev1, invIds['KH-01'], 0, 'Sân khấu & Backdrop', '', 'Cái', '', 2, 2, 2, 2, 0, 0, 1, 'Lê Hoàng Nam', '02/12 18:10', '', 1, 'Nguyễn Minh Tuấn', 'returned', '');
    await insertAlloc(ev1, invIds['PK-01'], 0, 'Bàn Gallery', '', 'Cái', '', 3, 3, 3, 2, 1, 0, 1, 'Lê Hoàng Nam', '02/12 18:20', '', 1, 'Nguyễn Minh Tuấn', 'returned', 'Mẻ 2 đế chân nến trong thùng số 3 lúc tháo dỡ');
    await insertAlloc(ev1, invIds['VT-01'], 0, 'Đồ nghề & Vật tư chung', '', 'Cái', '', 2, 2, 2, 0, 0, 0, 1, 'Lê Hoàng Nam', '02/12 18:25', '', 1, 'Nguyễn Minh Tuấn', 'returned', 'Dùng hết 2 thùng xốp Oasis');

    await insertAlloc(ev2, invIds['BG-01'], 0, 'Lễ Gia Tiên', '', 'Cái', '', 1, 1, 1, 0, 0, 0, 1, 'Phạm Gia Hân', '04/12 06:45', '', 0, '', 'checked_out', '');
    await insertAlloc(ev2, invIds['DN-01'], 0, 'Lễ Gia Tiên', '', 'Cái', '', 2, 2, 2, 0, 0, 0, 1, 'Phạm Gia Hân', '04/12 06:50', '', 0, '', 'checked_out', '');
    await insertAlloc(ev2, invIds['VT-02'], 0, 'Đồ nghề & Vật tư chung', '', 'Cái', '', 1, 1, 1, 0, 0, 0, 1, 'Phạm Gia Hân', '04/12 06:55', '', 0, '', 'checked_out', '');

    // Event 3 Checklist
    await insertAlloc(ev3, invIds['KH-01'], 0, 'Sân khấu & Backdrop', '', 'Cái', '', 2, 2, 0, 0, 0, 0, 1, 'Lê Hoàng Nam', '04/12 14:20', '', 0, '', 'planned', '');
    await insertAlloc(ev3, invIds['DN-01'], 0, 'Lối đi & Bàn tiệc', '', 'Cái', '', 6, 4, 0, 0, 0, 0, 0, 'Lê Hoàng Nam', '04/12 14:30', 'Trên kệ B1 mới lấy được 4 cái, còn thiếu 2 cái', 0, '', 'planned', '');
    await insertAlloc(ev3, invIds['AS-01'], 0, 'Ánh sáng & Điện', '', 'Cái', '', 8, 0, 0, 0, 0, 0, 0, '', '', '', 0, '', 'planned', '');
    await insertAlloc(ev3, invIds['VT-01'], 0, 'Đồ nghề & Vật tư chung', '', 'Cái', '', 2, 2, 0, 0, 0, 0, 1, 'Lê Hoàng Nam', '04/12 14:35', '', 0, '', 'planned', '');
    await insertAlloc(ev3, null, 1, 'Sảnh đón & Cổng hoa', 'Bảng Welcome In Fomex Tên Cô Dâu Chú Rể Minh Khôi - Bảo Ngọc', 'Tấm', 'Phòng Thiết kế / In ấn', 1, 0, 0, 0, 0, 0, 0, '', '', '', 0, '', 'planned', '');

    await insertAlloc(ev4, invIds['KH-01'], 0, 'Sân khấu & Backdrop', '', 'Cái', '', 2, 0, 0, 0, 0, 0, 0, '', '', '', 0, '', 'planned', '');
    await insertAlloc(ev4, invIds['DN-01'], 0, 'Lối đi & Bàn tiệc', '', 'Cái', '', 6, 0, 0, 0, 0, 0, 0, '', '', '', 0, '', 'planned', '');
    await insertAlloc(ev4, invIds['HL-01'], 0, 'Sảnh đón & Cổng hoa', '', 'Cái', '', 8, 0, 0, 0, 0, 0, 0, '', '', '', 0, '', 'planned', '');
    await insertAlloc(ev4, invIds['VT-01'], 0, 'Đồ nghề & Vật tư chung', '', 'Cái', '', 3, 0, 0, 0, 0, 0, 0, '', '', '', 0, '', 'planned', '');

    await seedDefaultAssignmentsForExistingEvents(client);

    const insertRental = async (...args: any[]) => {
      await execSql(
        `INSERT INTO sub_rentals (event_id, item_name, vendor_name, vendor_phone, quantity, unit, rental_cost, deposit_amount, pickup_date, due_date, returned_at, status, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        args,
        client
      );
    };

    await insertRental(ev1, 'Đèn Follow Spotlight Sân Khấu 2500W', 'Ánh Sáng Hoàng Gia', '0903112233', 2, 'Bộ', 1800000, 3000000, '2026-12-02T16:00', '2026-12-04T17:00', null, 'picked_up', 'Phải chở trả kho Hoàng Gia trước 17h chiều nay để lấy lại cọc 3 triệu!');
    await insertRental(ev4, 'Ghế Tiffany Vàng Champagne Kèm Nơ Voan', 'Kho Sự Kiện Minh Phát', '0918776655', 120, 'Cái', 4200000, 5000000, '2026-12-05T18:00', '2026-12-07T11:00', null, 'booked', 'Nhà cung cấp giao thẳng tới sảnh GEM Center lúc 18h tối T7');

    const insertAtt = async (...args: any[]) => {
      await execSql(
        `INSERT INTO attendance_logs (
          employee_id, is_casual, casual_name, casual_pay_info, event_id, work_type,
          check_in, check_out, break_minutes, day_hours, night_hours, total_hours,
          applied_day_rate, applied_night_rate, multiplier, allowance,
          expense_amount, expense_note, advance_amount,
          is_manual_override, manual_total_pay, total_pay, payment_status, paid_at,
          gps_location, created_by, status, note
        ) VALUES ($1, 0, '', '', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 0, 0, NULL, $16, 'unpaid', NULL, $17, $18, $19, $20)`,
        args,
        client
      );
    };

    const addCompletedShift = async (
      empCode: string,
      eventId: number | null,
      workType: string,
      checkIn: string,
      checkOut: string,
      breakMin: number,
      dayRate: number,
      nightRate: number,
      mult: number,
      allowance: number,
      expenseAmount: number,
      expenseNote: string,
      gps: string,
      createdBy: string,
      status: string,
      note: string
    ) => {
      const empId = empIds[empCode];
      const split = calculateSplitHours(checkIn, checkOut, '06:00', '22:00', breakMin);
      const totalPay = calculateTotalPay({
        dayHours: split.dayHours,
        nightHours: split.nightHours,
        appliedDayRate: dayRate,
        appliedNightRate: nightRate,
        multiplier: mult,
        allowance,
        expenseAmount,
      });
      await insertAtt(
        empId, eventId, workType, checkIn, checkOut, breakMin,
        split.dayHours, split.nightHours, split.totalHours,
        dayRate, nightRate, mult, allowance, expenseAmount, expenseNote, totalPay,
        gps, createdBy, status, note
      );
    };

    await addCompletedShift('PT03', null, 'workshop', '2026-12-02T10:00', '2026-12-02T16:30', 0, 35000, 50000, 1.0, 0, 485000, 'bịch rác 200k + tiền cơm 285k', 'Kho Kiến Gỗ', 'manager', 'approved', 'Lên kho chuẩn bị vật dụng tiệc');
    await addCompletedShift('PT01', ev1, 'setup', '2026-12-02T20:00', '2026-12-03T02:30', 0, 55000, 75000, 1.0, 50000, 0, '', 'Sheraton Saigon Q1 (GPS)', 'self', 'approved', 'Lắp khung backdrop & dàn đèn Gala NovaTech xuyên đêm');
    await addCompletedShift('PT05', ev1, 'teardown', '2026-12-03T21:30', '2026-12-04T00:30', 0, 40000, 60000, 1.0, 50000, 0, '', 'Sheraton Saigon Q1 (GPS)', 'leader', 'pending', 'Kêu thêm tháo dỡ Gala Dinner đưa đồ về kho lúc nửa đêm');
    await addCompletedShift('PT02', ev2, 'setup', '2026-12-04T07:30', '2026-12-04T11:30', 0, 45000, 65000, 1.0, 0, 0, '', 'Khu Him Lam Q7 (GPS)', 'self', 'pending', 'Cắm hoa tươi bàn họ & cổng gia tiên chú Hải');

    await execSql(
      `INSERT INTO attendance_logs (
        employee_id, is_casual, casual_name, casual_pay_info, event_id, work_type,
        check_in, check_out, break_minutes, day_hours, night_hours, total_hours,
        applied_day_rate, applied_night_rate, multiplier, allowance,
        expense_amount, expense_note, advance_amount,
        is_manual_override, manual_total_pay, total_pay, payment_status, paid_at,
        gps_location, created_by, status, note
      ) VALUES (
        NULL, 1, 'Trần Văn Hùng (Kêu thêm ngoài)', '0938556677 - VCB', $1, 'teardown',
        '2026-12-03T21:30', '2026-12-04T01:30', 0, 0.5, 3.5, 4.0,
        35000, 50000, 1.0, 0, 0, '', 0,
        0, NULL, 192500, 'paid', '2026-12-04T01:40',
        'Sheraton Saigon Q1', 'manager', 'approved', 'Thiếu người kêu thêm phụ khiêng khung sắt đêm tháo dỡ - Đã CK nóng sau ca'
      )`,
      [ev1],
      client
    );

    await insertAtt(
      empIds['PT04'], null, 'workshop', '2026-12-04T13:00', null, 0,
      0, 0, 0, 35000, 50000, 1.0, 0, 0, '', 0,
      'Xưởng Kiến Gỗ (GPS)', 'self', 'working',
      'Đang cắm hoa lụa & pick thùng phụ kiện cho tiệc cưới ngày mai'
    );
  });
}

export async function clearTransactionalData(keepCurrentUserId: number): Promise<void> {
  await withTransaction(async (client) => {
    await execSql(
      `DELETE FROM salary_advances;
       DELETE FROM attendance_logs;
       DELETE FROM event_assignments;
       DELETE FROM event_items;
       DELETE FROM sub_rentals;
       DELETE FROM events;
       DELETE FROM inventory_items;`,
      [],
      client
    );
    await execSql(`DELETE FROM employees WHERE id != $1`, [keepCurrentUserId], client);
    await execSql(`DELETE FROM auth_sessions WHERE employee_id != $1`, [keepCurrentUserId], client);
  });
}
