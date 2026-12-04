import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { calculateSplitHours, calculateTotalPay } from './payroll.ts';
import { hashPin } from './auth.ts';

const dataDir = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

export const dbPath = path.join(dataDir, 'decor_erp.db');
export const db = new DatabaseSync(dbPath);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

function getTableInfo(table: string): Array<{ name: string; notnull: number }> {
  return db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
    notnull: number;
  }>;
}

function hasColumn(table: string, col: string): boolean {
  return getTableInfo(table).some((c) => c.name === col);
}

export function expireOutdatedTempAccounts() {
  const nowIso = new Date().toISOString();
  const expiredRows = db
    .prepare(
      `SELECT id FROM employees
       WHERE active = 1 AND access_expires_at IS NOT NULL AND access_expires_at != '' AND access_expires_at < ?`
    )
    .all(nowIso) as Array<{ id: number }>;

  if (expiredRows.length > 0) {
    const disableEmp = db.prepare(`UPDATE employees SET active = 0 WHERE id = ?`);
    const dropSession = db.prepare(`DELETE FROM auth_sessions WHERE employee_id = ?`);
    for (const r of expiredRows) {
      disableEmp.run(r.id);
      dropSession.run(r.id);
    }
  }
}

export function seedDefaultChecklistTemplates() {
  const tplCount = (
    db.prepare('SELECT COUNT(*) as c FROM checklist_templates').get() as { c: number }
  ).c;
  if (tplCount > 0) return;

  const findSkuId = (sku: string): number | null => {
    const row = db
      .prepare('SELECT id FROM inventory_items WHERE sku = ?')
      .get(sku) as { id: number } | undefined;
    return row ? row.id : null;
  };

  const insTpl = db.prepare(`
    INSERT INTO checklist_templates (name, event_type, description)
    VALUES (?, ?, ?)
  `);
  const insItem = db.prepare(`
    INSERT INTO checklist_template_items (
      template_id, item_id, is_custom, custom_name, custom_unit, section_name, default_qty
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  // Template 1: Gói Cưới Nhà Hàng (Backdrop + Gallery)
  const t1 = Number(
    insTpl.run(
      'Combo Tiệc Cưới Sảnh Nhà Hàng (Backdrop + Gallery)',
      'wedding',
      'Bộ khung vòm backdrop, bàn gallery, đèn pha và vật tư thi công tiêu chuẩn'
    ).lastInsertRowid
  );
  if (findSkuId('KH-01'))
    insItem.run(t1, findSkuId('KH-01'), 0, '', 'Bộ', 'Sân khấu & Backdrop', 2);
  if (findSkuId('DN-01'))
    insItem.run(t1, findSkuId('DN-01'), 0, '', 'Cái', 'Lối đi & Bàn tiệc', 6);
  if (findSkuId('HL-01'))
    insItem.run(t1, findSkuId('HL-01'), 0, '', 'Thùng', 'Sảnh đón & Cổng hoa', 4);
  if (findSkuId('PK-01'))
    insItem.run(t1, findSkuId('PK-01'), 0, '', 'Thùng', 'Bàn Gallery', 2);
  if (findSkuId('AS-01'))
    insItem.run(t1, findSkuId('AS-01'), 0, '', 'Cái', 'Ánh sáng & Điện', 6);
  if (findSkuId('VT-01'))
    insItem.run(t1, findSkuId('VT-01'), 0, '', 'Thùng', 'Đồ nghề & Vật tư chung', 2);
  if (findSkuId('VT-02'))
    insItem.run(t1, findSkuId('VT-02'), 0, '', 'Bịch', 'Đồ nghề & Vật tư chung', 2);
  if (findSkuId('VT-03'))
    insItem.run(t1, findSkuId('VT-03'), 0, '', 'Cuộn', 'Đồ nghề & Vật tư chung', 2);
  insItem.run(
    t1,
    null,
    1,
    'Bảng Welcome In Fomex Tên Cô Dâu - Chú Rể',
    'Tấm',
    'Sảnh đón & Cổng hoa',
    1
  );

  // Template 2: Gói Lễ Gia Tiên
  const t2 = Number(
    insTpl.run(
      'Combo Lễ Gia Tiên Tư Gia Tiêu Chuẩn',
      'giatien',
      'Bộ bàn ghế gia tiên, đôn hoa hai bên, xốp cắm hoa và chữ Hỷ'
    ).lastInsertRowid
  );
  if (findSkuId('BG-01'))
    insItem.run(t2, findSkuId('BG-01'), 0, '', 'Bộ', 'Lễ Gia Tiên', 1);
  if (findSkuId('DN-01'))
    insItem.run(t2, findSkuId('DN-01'), 0, '', 'Cái', 'Lễ Gia Tiên', 2);
  if (findSkuId('VT-01'))
    insItem.run(t2, findSkuId('VT-01'), 0, '', 'Thùng', 'Đồ nghề & Vật tư chung', 1);
  if (findSkuId('VT-02'))
    insItem.run(t2, findSkuId('VT-02'), 0, '', 'Bịch', 'Đồ nghề & Vật tư chung', 1);
  insItem.run(t2, null, 1, 'Bộ Chữ Hỷ & Bảng Tên Gia Tiên Cắt CNC', 'Bộ', 'Lễ Gia Tiên', 1);

  // Template 3: Thùng Đồ Nghề Kỹ Thuật Bắt Buộc
  const t3 = Number(
    insTpl.run(
      'Thùng Đồ Nghề & Vật Tư Kỹ Thuật Đi Tiệc (Chống quên)',
      'other',
      'Luôn thêm vào mọi tiệc để tránh thiếu ổ điện, dây rút, băng keo, đồ nghề ngoài sảnh'
    ).lastInsertRowid
  );
  if (findSkuId('VT-02'))
    insItem.run(t3, findSkuId('VT-02'), 0, '', 'Bịch', 'Đồ nghề & Vật tư chung', 2);
  if (findSkuId('VT-03'))
    insItem.run(t3, findSkuId('VT-03'), 0, '', 'Cuộn', 'Đồ nghề & Vật tư chung', 2);
  if (findSkuId('VT-04'))
    insItem.run(t3, findSkuId('VT-04'), 0, '', 'Bình', 'Đồ nghề & Vật tư chung', 1);
  insItem.run(
    t3,
    null,
    1,
    'Thùng Đồ Nghề Thi Công (Kìm, kéo cắt kẽm, búa, súng bắn keo, ổ điện 15m)',
    'Thùng',
    'Đồ nghề & Vật tư chung',
    1
  );
}

export function initSchema() {
  db.exec(`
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
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
      rate_multiplier REAL NOT NULL DEFAULT 1.0,
      show_allowance INTEGER NOT NULL DEFAULT 0,
      contract_value INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS event_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      assigned_task TEXT NOT NULL DEFAULT 'setup',
      shift_note TEXT NOT NULL DEFAULT '',
      UNIQUE(event_id, employee_id)
    );

    CREATE TABLE IF NOT EXISTS attendance_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
      is_casual INTEGER NOT NULL DEFAULT 0,
      casual_name TEXT NOT NULL DEFAULT '',
      casual_pay_info TEXT NOT NULL DEFAULT '',
      event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
      work_type TEXT NOT NULL DEFAULT 'workshop',
      check_in TEXT NOT NULL,
      check_out TEXT,
      break_minutes INTEGER NOT NULL DEFAULT 0,
      day_hours REAL NOT NULL DEFAULT 0,
      night_hours REAL NOT NULL DEFAULT 0,
      total_hours REAL NOT NULL DEFAULT 0,
      applied_day_rate INTEGER NOT NULL DEFAULT 35000,
      applied_night_rate INTEGER NOT NULL DEFAULT 50000,
      multiplier REAL NOT NULL DEFAULT 1.0,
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
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      amount INTEGER NOT NULL DEFAULT 0,
      advance_date TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      is_settled INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS inventory_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      event_type TEXT NOT NULL DEFAULT 'wedding',
      description TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS checklist_template_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_id INTEGER NOT NULL REFERENCES checklist_templates(id) ON DELETE CASCADE,
      item_id INTEGER REFERENCES inventory_items(id) ON DELETE CASCADE,
      is_custom INTEGER NOT NULL DEFAULT 0,
      custom_name TEXT NOT NULL DEFAULT '',
      custom_unit TEXT NOT NULL DEFAULT 'Cái',
      section_name TEXT NOT NULL DEFAULT 'Sân khấu & Backdrop',
      default_qty INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS sub_rentals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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

  if (!hasColumn('company_settings', 'show_demo_login')) {
    db.exec(`ALTER TABLE company_settings ADD COLUMN show_demo_login INTEGER NOT NULL DEFAULT 1;`);
  }
  if (!hasColumn('employees', 'pin_hash')) {
    db.exec(`ALTER TABLE employees ADD COLUMN pin_hash TEXT NOT NULL DEFAULT '';`);
  }
  if (!hasColumn('employees', 'access_expires_at')) {
    db.exec(`ALTER TABLE employees ADD COLUMN access_expires_at TEXT;`);
  }
  if (!hasColumn('employees', 'bank_info')) {
    db.exec(`ALTER TABLE employees ADD COLUMN bank_info TEXT NOT NULL DEFAULT '';`);
  }
  if (!hasColumn('inventory_items', 'image_url')) {
    db.exec(`ALTER TABLE inventory_items ADD COLUMN image_url TEXT NOT NULL DEFAULT '';`);
  }

  // Upgrade attendance_logs columns safely
  if (!hasColumn('attendance_logs', 'expense_amount')) {
    db.exec(`ALTER TABLE attendance_logs ADD COLUMN expense_amount INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!hasColumn('attendance_logs', 'expense_note')) {
    db.exec(`ALTER TABLE attendance_logs ADD COLUMN expense_note TEXT NOT NULL DEFAULT '';`);
  }
  if (!hasColumn('attendance_logs', 'advance_amount')) {
    db.exec(`ALTER TABLE attendance_logs ADD COLUMN advance_amount INTEGER NOT NULL DEFAULT 0;`);
  }

  // Upgrade event_items columns safely
  if (!hasColumn('event_items', 'section_name')) {
    db.exec(
      `ALTER TABLE event_items ADD COLUMN section_name TEXT NOT NULL DEFAULT 'Sân khấu & Backdrop';`
    );
  }
  if (!hasColumn('event_items', 'picked_qty')) {
    db.exec(`ALTER TABLE event_items ADD COLUMN picked_qty INTEGER NOT NULL DEFAULT 0;`);
    db.exec(`UPDATE event_items SET picked_qty = planned_qty WHERE is_picked = 1 AND picked_qty = 0;`);
  }
  if (!hasColumn('event_items', 'teardown_checked')) {
    db.exec(`ALTER TABLE event_items ADD COLUMN teardown_checked INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!hasColumn('event_items', 'teardown_by')) {
    db.exec(`ALTER TABLE event_items ADD COLUMN teardown_by TEXT NOT NULL DEFAULT '';`);
  }

  const row = db
    .prepare('SELECT id, company_name FROM company_settings WHERE id = 1')
    .get() as { id: number; company_name: string } | undefined;
  if (!row) {
    db.prepare(`
      INSERT INTO company_settings (id, company_name, day_start, night_start, default_day_rate, default_night_rate, show_demo_login)
      VALUES (1, 'Kiến Gỗ', '06:00', '22:00', 35000, 50000, 1)
    `).run();
  } else if (row.company_name === 'KG Wedding & Event Decor') {
    db.prepare(`UPDATE company_settings SET company_name = 'Kiến Gỗ' WHERE id = 1`).run();
  }

  const defaultStaffPin = hashPin('1234');
  const missingPins = db
    .prepare(`SELECT id FROM employees WHERE pin_hash = '' OR pin_hash IS NULL`)
    .all() as Array<{ id: number }>;
  for (const emp of missingPins) {
    db.prepare(`UPDATE employees SET pin_hash = ? WHERE id = ?`).run(defaultStaffPin, emp.id);
  }

  const empCount = (db.prepare('SELECT COUNT(*) as c FROM employees').get() as { c: number }).c;
  if (empCount > 0) {
    const coordExists = db
      .prepare(`SELECT id FROM employees WHERE role = 'coordinator'`)
      .get();
    if (!coordExists) {
      db.prepare(`
        INSERT OR IGNORE INTO employees (code, name, phone, bank_info, role, specialty, use_custom_rate, custom_day_rate, custom_night_rate, pin_hash, active, note)
        VALUES ('CK01', 'Lê Minh Châu', '0919888777', '1903445566 - Techcombank', 'coordinator', 'Lên Checklist đồ Tiệc & Điều phối Kho', 1, 45000, 65000, ?, 1, 'Chuyên trách lên danh sách vật dụng mang đi từng Tiệc để Part-time pick đồ')
      `).run(defaultStaffPin);
    }

    const oncallExists = db
      .prepare(`SELECT id FROM employees WHERE code = 'VL01'`)
      .get();
    if (!oncallExists) {
      db.prepare(`
        INSERT OR IGNORE INTO employees (code, name, phone, bank_info, role, specialty, use_custom_rate, custom_day_rate, custom_night_rate, pin_hash, active, note)
        VALUES ('VL01', 'Đỗ Thanh Sơn', '0937112233', '0937112233 - MB Bank', 'freelancer', 'Bốc xếp khung sắt & Tháo dỡ đêm (Kêu thêm)', 1, 40000, 60000, ?, 1, 'Nhân sự vãng lai: Rảnh tối T6-CN, thiếu người gọi trước 3 tiếng')
      `).run(defaultStaffPin);

      db.prepare(`
        INSERT OR IGNORE INTO employees (code, name, phone, bank_info, role, specialty, use_custom_rate, custom_day_rate, custom_night_rate, pin_hash, active, note)
        VALUES ('VL02', 'Huỳnh Mỹ Linh', '0945667788', '1029384756 - Vietcombank', 'freelancer', 'Thợ cắm hoa tươi thời vụ (Kêu thêm)', 1, 45000, 65000, ?, 1, 'Nhân sự vãng lai: Chuyên chạy phụ cắm hoa khi kẹt nhiều tiệc cưới cùng ngày')
      `).run(defaultStaffPin);
    }

    seedDefaultChecklistTemplates();
  }

  expireOutdatedTempAccounts();
}

function seedDefaultAssignmentsForExistingEvents() {
  const getEmpId = (code: string) =>
    (db.prepare('SELECT id FROM employees WHERE code = ?').get(code) as { id: number } | undefined)?.id;
  const getEvId = (code: string) =>
    (db.prepare('SELECT id FROM events WHERE code = ?').get(code) as { id: number } | undefined)?.id;

  const ins = db.prepare(`
    INSERT OR IGNORE INTO event_assignments (event_id, employee_id, assigned_task, shift_note)
    VALUES (?, ?, ?, ?)
  `);

  const pt01 = getEmpId('PT01');
  const pt02 = getEmpId('PT02');
  const pt03 = getEmpId('PT03');
  const pt04 = getEmpId('PT04');
  const pt05 = getEmpId('PT05');

  const ev1 = getEvId('SHOW-2612-01');
  const ev2 = getEvId('SHOW-2612-02');
  const ev3 = getEvId('SHOW-2612-03');
  const ev4 = getEvId('SHOW-2612-04');

  if (ev2 && pt02) ins.run(ev2, pt02, 'setup', 'Phụ trách cắm hoa tươi & bàn gia tiên');
  if (ev2 && pt04) ins.run(ev2, pt04, 'teardown', 'Phụ xếp nến & chiều mai thu hồi đồ');

  if (ev3 && pt01) ins.run(ev3, pt01, 'setup', 'Đội trưởng lắp khung backdrop & đèn');
  if (ev3 && pt03) ins.run(ev3, pt03, 'workshop', 'Pick đủ checklist kho & đi lắp đặt tối T7');
  if (ev3 && pt04) ins.run(ev3, pt04, 'standby', 'Pick thùng phụ kiện Gallery & trực tiệc trưa CN');

  if (ev4 && pt05) ins.run(ev4, pt05, 'setup', 'Thi công ca đêm GEM Center');
  if (ev4 && pt02) ins.run(ev4, pt02, 'setup', 'Cắm hoa sảnh chính Castor');

  if (ev1 && pt01) ins.run(ev1, pt01, 'setup', 'Lắp đặt Gala');
  if (ev1 && pt03) ins.run(ev1, pt03, 'setup', 'Phụ thi công');
  if (ev1 && pt05) ins.run(ev1, pt05, 'teardown', 'Tháo dỡ đêm');
}

export function seedDemoData(forceReset = false) {
  const empCount = (db.prepare('SELECT COUNT(*) as c FROM employees').get() as { c: number }).c;
  if (empCount > 0 && !forceReset) return;

  db.exec('BEGIN TRANSACTION;');
  try {
    db.exec(`
      DELETE FROM auth_sessions;
      DELETE FROM salary_advances;
      DELETE FROM attendance_logs;
      DELETE FROM event_assignments;
      DELETE FROM checklist_template_items;
      DELETE FROM checklist_templates;
      DELETE FROM event_items;
      DELETE FROM sub_rentals;
      DELETE FROM events;
      DELETE FROM inventory_items;
      DELETE FROM employees;
      DELETE FROM sqlite_sequence;
    `);

    db.prepare(`
      UPDATE company_settings
      SET company_name = 'Kiến Gỗ',
          day_start = '06:00',
          night_start = '22:00',
          default_day_rate = 35000,
          default_night_rate = 50000,
          show_demo_login = 1
      WHERE id = 1
    `).run();

    const pinDirector = hashPin('9999');
    const pinStaff = hashPin('1234');

    const insertEmp = db.prepare(`
      INSERT INTO employees (code, name, phone, bank_info, role, specialty, use_custom_rate, custom_day_rate, custom_night_rate, pin_hash, active, access_expires_at, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?)
    `);

    insertEmp.run('GD01', 'Giám Đốc Điều Hành', '0901112222', '', 'director', 'Ban Giám Đốc', 0, null, null, pinDirector, 'Toàn quyền xem tài chính, hợp đồng, bảng lương & cấu hình hệ thống');
    insertEmp.run('QL01', 'Đặng Thu Hà', '0909998877', '1902888999 - Techcombank', 'manager', 'Quản lý Điều phối & Duyệt công', 1, 50000, 70000, pinStaff, 'Quản lý chung, duyệt lương & phân công nhân sự');
    insertEmp.run('CK01', 'Lê Minh Châu', '0919888777', '1903445566 - Techcombank', 'coordinator', 'Người lên Checklist đồ Tiệc & Kho', 1, 45000, 65000, pinStaff, 'Chuyên lên danh sách đồ mang đi từng Tiệc & kiểm tra Part-time pick đồ');
    insertEmp.run('PT01', 'Nguyễn Minh Tuấn', '0908123456', '007100123456 - VCB', 'leader', 'Đội trưởng Khung sắt & Ánh sáng', 1, 55000, 75000, pinStaff, 'Đội trưởng hiện trường');
    insertEmp.run('PT02', 'Trần Thảo Vy', '0912345678', '1012345678 - VCB', 'parttime', 'Part-time cắm hoa & Pick phụ kiện', 1, 45000, 65000, pinStaff, 'Chuyên cổng hoa & bàn Gallery cưới');
    insertEmp.run('PT03', 'Lê Hoàng Nam', '0933445566', '0933445566 - MB Bank', 'parttime', 'Part-time kho (Pick đồ) & Chạy tiệc', 0, null, null, pinStaff, 'Làm được ca đêm cuối tuần');
    insertEmp.run('PT04', 'Phạm Gia Hân', '0977889900', '0977889900 - Momo/TPBank', 'parttime', 'Part-time Pick đồ Gallery & Phụ hoa', 0, null, null, pinStaff, 'Sinh viên mỹ thuật, rảnh chiều & tối');

    // On-call Casual Pool
    insertEmp.run('PT05', 'Võ Quốc Bảo', '0966554433', '0966554433 - ACB', 'freelancer', 'Tháo dỡ đêm & Bốc xếp (Kêu thêm)', 1, 40000, 60000, pinStaff, 'Chỉ kêu khi có tiệc lớn tháo dỡ rạng sáng');
    insertEmp.run('VL01', 'Đỗ Thanh Sơn', '0937112233', '0937112233 - MB Bank', 'freelancer', 'Bốc xếp khung sắt (Kêu thêm)', 1, 40000, 60000, pinStaff, 'Rảnh tối T6-CN, thiếu người gọi trước 3 tiếng');
    insertEmp.run('VL02', 'Huỳnh Mỹ Linh', '0945667788', '1029384756 - Vietcombank', 'freelancer', 'Thợ cắm hoa tươi thời vụ (Kêu thêm)', 1, 45000, 65000, pinStaff, 'Gọi tăng cường khi trùng nhiều tiệc cưới');

    const insertEvent = db.prepare(`
      INSERT INTO events (code, name, event_type, venue, client_name, setup_start, event_time, teardown_end, leader_name, status, rate_multiplier, show_allowance, contract_value, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertEvent.run('SHOW-2612-01', 'Gala Dinner Kỷ Niệm 10 Năm NovaTech', 'corporate', 'Sheraton Saigon - Grand Ballroom', 'Công ty NovaTech', '2026-12-02T20:00', '2026-12-03T18:30', '2026-12-03T23:45', 'Nguyễn Minh Tuấn', 'completed', 1.0, 50000, 95000000, 'Setup xuyên đêm từ 20h vì sảnh vướng hội nghị chiều');
    insertEvent.run('SHOW-2612-02', 'Lễ Gia Tiên Minh Đức & Lan Anh', 'giatien', 'Biệt thự Khu Him Lam, Quận 7', 'Gia đình chú Hải', '2026-12-04T07:30', '2026-12-05T08:30', '2026-12-05T14:30', 'Trần Thảo Vy', 'checked_out', 1.0, 0, 28000000, 'Tone Đỏ Rượu - Vàng Đồng, chiều mai 14h30 qua tháo dỡ thu hồi đồ');
    insertEvent.run('SHOW-2612-03', 'Wedding Minh Khôi & Bảo Ngọc', 'wedding', 'White Palace Hoàng Văn Thụ - Sảnh A', 'Minh Khôi', '2026-12-05T21:30', '2026-12-06T11:00', '2026-12-06T16:00', 'Nguyễn Minh Tuấn', 'planned', 1.0, 50000, 88000000, 'Concept Vườn Địa Đàng Trắng - Xanh lá, cần pick đủ đèn pha và đôn mica trước 19h tối T7');
    insertEvent.run('SHOW-2612-04', 'Wedding Quốc Anh & Thanh Trúc (VIP)', 'wedding', 'GEM Center - Sảnh Castor', 'Thanh Trúc', '2026-12-05T22:30', '2026-12-06T18:00', '2026-12-06T23:30', 'Võ Quốc Bảo', 'planned', 1.2, 80000, 135000000, 'Show VIP cuối tuần, nhân hệ số lương x1.2 + phụ cấp ăn đêm 80k/người');

    const insertItem = db.prepare(`
      INSERT INTO inventory_items (sku, name, item_type, category, unit, total_quantity, broken_quantity, min_stock, unit_cost, location, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertItem.run('KH-01', 'Khung Backdrop Vòm Sắt Luxury 4m x 3m', 'reusable', 'Khung & Sân khấu', 'Bộ', 3, 0, 1, 4500000, 'Khu A - Khung sắt', 'Tháo lắp 4 khớp nối');
    insertItem.run('DN-01', 'Đôn Hoa Mica Trong Suốt Cao 1m', 'reusable', 'Bàn ghế & Đôn', 'Cái', 10, 1, 4, 850000, 'Kệ B1 - Đôn & Bục', '1 cái đang nứt chân chờ dán keo UV');
    insertItem.run('AS-01', 'Đèn Pha COB Vàng Nắng 100W Chiếu Backdrop', 'reusable', 'Ánh sáng & Điện', 'Cái', 16, 0, 4, 650000, 'Tủ Điện C1', 'Kèm dây nguồn nối dài 10m');
    insertItem.run('PK-01', 'Thùng Chân Nến Pha Lê Bàn Gallery (Set 10 cái)', 'reusable', 'Phụ kiện Gallery', 'Thùng', 5, 1, 2, 1200000, 'Kệ D2 - Đồ dễ vỡ', 'Bọc mút xốp kỹ khi vận chuyển');
    insertItem.run('HL-01', 'Thùng Hoa Lụa Cẩm Tú Cầu & Hồng Kem Cao Cấp', 'reusable', 'Hoa lụa & Cây', 'Thùng', 12, 0, 3, 1500000, 'Kệ Hoa E1', 'Mỗi thùng đủ phủ 2m dài lối đi');
    insertItem.run('BG-01', 'Bộ Bàn Ghế Lễ Gia Tiên Trắng Gold (1 bàn + 6 ghế)', 'reusable', 'Bàn ghế & Đôn', 'Bộ', 3, 0, 1, 6000000, 'Khu B - Gia tiên', 'Bao gồm nệm ghế bọc nhung');

    insertItem.run('VT-01', 'Xốp Cắm Hoa Tươi Oasis Xanh (Thùng 20 viên)', 'consumable', 'Vật tư tiêu hao', 'Thùng', 4, 0, 6, 240000, 'Kho Vật Tư K1', 'Đang dưới định mức tối thiểu');
    insertItem.run('VT-02', 'Dây Rút Nhựa Trắng 25cm (Bịch 500 sợi)', 'consumable', 'Vật tư tiêu hao', 'Bịch', 14, 0, 5, 45000, 'Kho Vật Tư K1', 'Dùng buộc lưới hoa & khung');
    insertItem.run('VT-03', 'Băng Keo Vải Đen Dán Thảm Sân Khấu', 'consumable', 'Vật tư tiêu hao', 'Cuộn', 5, 0, 8, 38000, 'Kho Vật Tư K2', 'Sắp hết kho, cần nhập gấp');
    insertItem.run('VT-04', 'Sơn Xịt Vàng Gold / Trắng ATM', 'consumable', 'Vật tư tiêu hao', 'Bình', 16, 0, 6, 35000, 'Kho Vật Tư K2', 'Dặm khung trầy tại công trình');

    seedDefaultChecklistTemplates();

    const insertAlloc = db.prepare(`
      INSERT INTO event_items (
        event_id, item_id, is_custom, section_name, custom_name, custom_unit, custom_location,
        planned_qty, picked_qty, exported_qty, returned_good_qty, damaged_qty, lost_qty,
        is_picked, picked_by, picked_at, pick_note, teardown_checked, teardown_by, status, incident_note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertAlloc.run(1, 1, 0, 'Sân khấu & Backdrop', '', 'Cái', '', 2, 2, 2, 2, 0, 0, 1, 'Lê Hoàng Nam', '02/12 18:10', '', 1, 'Nguyễn Minh Tuấn', 'returned', '');
    insertAlloc.run(1, 4, 0, 'Bàn Gallery', '', 'Cái', '', 3, 3, 3, 2, 1, 0, 1, 'Lê Hoàng Nam', '02/12 18:20', '', 1, 'Nguyễn Minh Tuấn', 'returned', 'Mẻ 2 đế chân nến trong thùng số 3 lúc tháo dỡ');
    insertAlloc.run(1, 7, 0, 'Đồ nghề & Vật tư chung', '', 'Cái', '', 2, 2, 2, 0, 0, 0, 1, 'Lê Hoàng Nam', '02/12 18:25', '', 1, 'Nguyễn Minh Tuấn', 'returned', 'Dùng hết 2 thùng xốp Oasis');

    insertAlloc.run(2, 6, 0, 'Lễ Gia Tiên', '', 'Cái', '', 1, 1, 1, 0, 0, 0, 1, 'Phạm Gia Hân', '04/12 06:45', '', 0, '', 'checked_out', '');
    insertAlloc.run(2, 2, 0, 'Lễ Gia Tiên', '', 'Cái', '', 2, 2, 2, 0, 0, 0, 1, 'Phạm Gia Hân', '04/12 06:50', '', 0, '', 'checked_out', '');
    insertAlloc.run(2, 8, 0, 'Đồ nghề & Vật tư chung', '', 'Cái', '', 1, 1, 1, 0, 0, 0, 1, 'Phạm Gia Hân', '04/12 06:55', '', 0, '', 'checked_out', '');

    // Event 3 Checklist (Demonstrating sectioned checklist + partial pick!)
    insertAlloc.run(3, 1, 0, 'Sân khấu & Backdrop', '', 'Cái', '', 2, 2, 0, 0, 0, 0, 1, 'Lê Hoàng Nam', '04/12 14:20', '', 0, '', 'planned', '');
    insertAlloc.run(3, 2, 0, 'Lối đi & Bàn tiệc', '', 'Cái', '', 6, 4, 0, 0, 0, 0, 0, 'Lê Hoàng Nam', '04/12 14:30', 'Trên kệ B1 mới lấy được 4 cái, còn thiếu 2 cái', 0, '', 'planned', '');
    insertAlloc.run(3, 3, 0, 'Ánh sáng & Điện', '', 'Cái', '', 8, 0, 0, 0, 0, 0, 0, '', '', '', 0, '', 'planned', '');
    insertAlloc.run(3, 7, 0, 'Đồ nghề & Vật tư chung', '', 'Cái', '', 2, 2, 0, 0, 0, 0, 1, 'Lê Hoàng Nam', '04/12 14:35', '', 0, '', 'planned', '');
    insertAlloc.run(3, null, 1, 'Sảnh đón & Cổng hoa', 'Bảng Welcome In Fomex Tên Cô Dâu Chú Rể Minh Khôi - Bảo Ngọc', 'Tấm', 'Phòng Thiết kế / In ấn', 1, 0, 0, 0, 0, 0, 0, '', '', '', 0, '', 'planned', '');

    insertAlloc.run(4, 1, 0, 'Sân khấu & Backdrop', '', 'Cái', '', 2, 0, 0, 0, 0, 0, 0, '', '', '', 0, '', 'planned', '');
    insertAlloc.run(4, 2, 0, 'Lối đi & Bàn tiệc', '', 'Cái', '', 6, 0, 0, 0, 0, 0, 0, '', '', '', 0, '', 'planned', '');
    insertAlloc.run(4, 5, 0, 'Sảnh đón & Cổng hoa', '', 'Cái', '', 8, 0, 0, 0, 0, 0, 0, '', '', '', 0, '', 'planned', '');
    insertAlloc.run(4, 7, 0, 'Đồ nghề & Vật tư chung', '', 'Cái', '', 3, 0, 0, 0, 0, 0, 0, '', '', '', 0, '', 'planned', '');

    seedDefaultAssignmentsForExistingEvents();

    const insertRental = db.prepare(`
      INSERT INTO sub_rentals (event_id, item_name, vendor_name, vendor_phone, quantity, unit, rental_cost, deposit_amount, pickup_date, due_date, returned_at, status, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertRental.run(1, 'Đèn Follow Spotlight Sân Khấu 2500W', 'Ánh Sáng Hoàng Gia', '0903112233', 2, 'Bộ', 1800000, 3000000, '2026-12-02T16:00', '2026-12-04T17:00', null, 'picked_up', 'Phải chở trả kho Hoàng Gia trước 17h chiều nay để lấy lại cọc 3 triệu!');
    insertRental.run(4, 'Ghế Tiffany Vàng Champagne Kèm Nơ Voan', 'Kho Sự Kiện Minh Phát', '0918776655', 120, 'Cái', 4200000, 5000000, '2026-12-05T18:00', '2026-12-07T11:00', null, 'booked', 'Nhà cung cấp giao thẳng tới sảnh GEM Center lúc 18h tối T7');

    const insertAtt = db.prepare(`
      INSERT INTO attendance_logs (
        employee_id, is_casual, casual_name, casual_pay_info, event_id, work_type,
        check_in, check_out, break_minutes, day_hours, night_hours, total_hours,
        applied_day_rate, applied_night_rate, multiplier, allowance,
        expense_amount, expense_note, advance_amount,
        is_manual_override, manual_total_pay, total_pay, payment_status, paid_at,
        gps_location, created_by, status, note
      ) VALUES (?, 0, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, ?, 'unpaid', NULL, ?, ?, ?, ?)
    `);

    const addCompletedShift = (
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
      const empRow = db.prepare('SELECT id FROM employees WHERE code = ?').get(empCode) as { id: number };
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
      insertAtt.run(
        empRow.id, eventId, workType, checkIn, checkOut, breakMin,
        split.dayHours, split.nightHours, split.totalHours,
        dayRate, nightRate, mult, allowance, expenseAmount, expenseNote, totalPay,
        gps, createdBy, status, note
      );
    };

    addCompletedShift('PT03', null, 'workshop', '2026-12-02T10:00', '2026-12-02T16:30', 0, 35000, 50000, 1.0, 0, 485000, 'bịch rác 200k + tiền cơm 285k', 'Kho Kiến Gỗ', 'manager', 'approved', 'Lên kho chuẩn bị vật dụng tiệc');
    addCompletedShift('PT01', 1, 'setup', '2026-12-02T20:00', '2026-12-03T02:30', 0, 55000, 75000, 1.0, 50000, 0, '', 'Sheraton Saigon Q1 (GPS)', 'self', 'approved', 'Lắp khung backdrop & dàn đèn Gala NovaTech xuyên đêm');
    addCompletedShift('PT05', 1, 'teardown', '2026-12-03T21:30', '2026-12-04T00:30', 0, 40000, 60000, 1.0, 50000, 0, '', 'Sheraton Saigon Q1 (GPS)', 'leader', 'pending', 'Kêu thêm tháo dỡ Gala Dinner đưa đồ về kho lúc nửa đêm');
    addCompletedShift('PT02', 2, 'setup', '2026-12-04T07:30', '2026-12-04T11:30', 0, 45000, 65000, 1.0, 0, 0, '', 'Khu Him Lam Q7 (GPS)', 'self', 'pending', 'Cắm hoa tươi bàn họ & cổng gia tiên chú Hải');

    db.prepare(`
      INSERT INTO attendance_logs (
        employee_id, is_casual, casual_name, casual_pay_info, event_id, work_type,
        check_in, check_out, break_minutes, day_hours, night_hours, total_hours,
        applied_day_rate, applied_night_rate, multiplier, allowance,
        expense_amount, expense_note, advance_amount,
        is_manual_override, manual_total_pay, total_pay, payment_status, paid_at,
        gps_location, created_by, status, note
      ) VALUES (
        NULL, 1, 'Trần Văn Hùng (Kêu thêm ngoài)', '0938556677 - VCB', 1, 'teardown',
        '2026-12-03T21:30', '2026-12-04T01:30', 0, 0.5, 3.5, 4.0,
        35000, 50000, 1.0, 0, 0, '', 0,
        0, NULL, 192500, 'paid', '2026-12-04T01:40',
        'Sheraton Saigon Q1', 'manager', 'approved', 'Thiếu người kêu thêm phụ khiêng khung sắt đêm tháo dỡ - Đã CK nóng sau ca'
      )
    `).run();

    const pt04 = db.prepare('SELECT id FROM employees WHERE code = ?').get('PT04') as { id: number };
    insertAtt.run(
      pt04.id, null, 'workshop', '2026-12-04T13:00', null, 0,
      0, 0, 0, 35000, 50000, 1.0, 0, 0, '', 0,
      'Xưởng Kiến Gỗ (GPS)', 'self', 'working',
      'Đang cắm hoa lụa & pick thùng phụ kiện cho tiệc cưới ngày mai'
    );

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function clearTransactionalData(keepCurrentUserId: number) {
  db.exec('BEGIN TRANSACTION;');
  try {
    db.exec(`
      DELETE FROM salary_advances;
      DELETE FROM attendance_logs;
      DELETE FROM event_assignments;
      DELETE FROM event_items;
      DELETE FROM sub_rentals;
      DELETE FROM events;
      DELETE FROM inventory_items;
    `);
    db.prepare(`DELETE FROM employees WHERE id != ?`).run(keepCurrentUserId);
    db.prepare(`DELETE FROM auth_sessions WHERE employee_id != ?`).run(keepCurrentUserId);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}
