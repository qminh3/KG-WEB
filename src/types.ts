export interface CompanySettings {
  company_name: string;
  day_start: string;
  night_start: string;
  default_day_rate: number;
  default_night_rate: number;
  show_demo_login?: number;
}

export type EmployeeRole =
  | 'director'
  | 'manager'
  | 'coordinator'
  | 'leader'
  | 'fulltime'
  | 'parttime'
  | 'freelancer';

export interface AuthUser {
  id: number;
  code: string;
  name: string;
  phone: string;
  role: EmployeeRole;
  specialty: string;
  effective_day_rate: number;
  effective_night_rate: number;
  access_expires_at?: string | null;
}

export interface DemoAccountHint {
  code: string;
  name: string;
  role: EmployeeRole;
  specialty: string;
  demo_pin: string;
}

export interface Employee {
  id: number;
  code: string;
  name: string;
  phone: string;
  bank_info?: string;
  role: EmployeeRole;
  specialty: string;
  use_custom_rate: number;
  custom_day_rate: number | null;
  custom_night_rate: number | null;
  active: number;
  access_expires_at?: string | null;
  note: string;
  effective_day_rate?: number;
  effective_night_rate?: number;
  new_pin?: string;
  temp_24h?: boolean;
}

export type EventType = 'wedding' | 'giatien' | 'corporate' | 'birthday' | 'other';
export type EventStatus = 'planned' | 'checked_out' | 'in_progress' | 'completed' | 'cancelled';

export interface DecorEvent {
  id: number;
  code: string;
  name: string;
  event_type: EventType;
  venue: string;
  client_name: string;
  setup_start: string;
  event_time: string;
  teardown_end: string;
  leader_name: string;
  status: EventStatus;
  rate_multiplier: number;
  show_allowance: number;
  contract_value: number;
  notes: string;
  my_assigned_task?: string;
  my_shift_note?: string;
  assigned_count?: number;
  labor_cost?: number;
  consumable_cost?: number;
  damage_cost?: number;
  sub_rental_cost?: number;
  item_count?: number;
  picked_count?: number;
  teardown_checked_count?: number;
  conflict_count?: number;
}

export interface EventAssignment {
  id: number;
  event_id: number;
  employee_id: number;
  employee_code: string;
  employee_name: string;
  employee_phone: string;
  employee_role: EmployeeRole;
  employee_specialty: string;
  assigned_task: WorkType;
  shift_note: string;
  conflicting_event_name?: string | null;
}

export type WorkType = 'workshop' | 'setup' | 'standby' | 'teardown' | 'other';
export type AttendanceStatus = 'working' | 'pending' | 'approved';
export type PaymentStatus = 'unpaid' | 'paid';

export interface AttendanceLog {
  id: number;
  employee_id: number | null;
  is_casual: number;
  casual_name: string;
  casual_pay_info: string;
  employee_name?: string;
  employee_code?: string;
  employee_role?: EmployeeRole | 'casual';
  event_id: number | null;
  event_name?: string | null;
  event_code?: string | null;
  work_type: WorkType;
  check_in: string;
  check_out: string | null;
  break_minutes: number;
  day_hours: number;
  night_hours: number;
  total_hours: number;
  applied_day_rate: number;
  applied_night_rate: number;
  multiplier: number;
  allowance: number;
  expense_amount: number;
  expense_note: string;
  advance_amount: number;
  is_manual_override: number;
  manual_total_pay: number | null;
  total_pay: number;
  payment_status: PaymentStatus;
  paid_at: string | null;
  gps_location: string;
  created_by: 'self' | 'leader' | 'manager';
  status: AttendanceStatus;
  note: string;
}

export interface SalaryAdvance {
  id: number;
  employee_id: number;
  employee_name?: string;
  employee_code?: string;
  amount: number;
  advance_date: string;
  note: string;
  is_settled: number;
}

export type InventoryItemType = 'reusable' | 'consumable';

export interface InventoryItem {
  id: number;
  sku: string;
  name: string;
  item_type: InventoryItemType;
  category: string;
  unit: string;
  total_quantity: number;
  broken_quantity: number;
  in_warehouse_quantity?: number;
  checked_out_quantity?: number;
  min_stock: number;
  unit_cost: number;
  location: string;
  image_url?: string;
  note: string;
}

export interface ConflictDetail {
  event_id: number;
  event_name: string;
  setup_start: string;
  teardown_end: string;
  qty: number;
}

export interface EventItemAllocation {
  id: number;
  event_id: number;
  item_id: number | null;
  is_custom?: number;
  section_name?: string;
  item_sku?: string;
  item_name?: string;
  item_type?: InventoryItemType | 'custom';
  category?: string;
  location?: string;
  image_url?: string;
  unit?: string;
  unit_cost?: number;
  total_quantity?: number;
  broken_quantity?: number;
  in_warehouse_quantity?: number;
  planned_qty: number;
  picked_qty?: number;
  exported_qty: number;
  returned_good_qty: number;
  damaged_qty: number;
  lost_qty: number;
  is_picked: number;
  picked_by: string;
  picked_at?: string;
  pick_note?: string;
  teardown_checked?: number;
  teardown_by?: string;
  status: 'planned' | 'checked_out' | 'returned';
  incident_note: string;
  available_for_window?: number;
  shortage_qty?: number;
  conflicting_events?: ConflictDetail[];
}

export interface ChecklistTemplateItem {
  id: number;
  template_id: number;
  item_id: number | null;
  is_custom: number;
  item_name: string;
  unit: string;
  section_name: string;
  default_qty: number;
}

export interface ChecklistTemplate {
  id: number;
  name: string;
  event_type: EventType;
  description: string;
  item_count: number;
  items?: ChecklistTemplateItem[];
}

export interface SubRental {
  id: number;
  event_id: number | null;
  event_name?: string | null;
  item_name: string;
  vendor_name: string;
  vendor_phone: string;
  quantity: number;
  unit: string;
  rental_cost: number;
  deposit_amount: number;
  pickup_date: string;
  due_date: string;
  returned_at: string | null;
  status: 'booked' | 'picked_up' | 'returned';
  note: string;
}

export interface DashboardSummary {
  activeWorkingCount: number;
  overtimeOpenShiftsCount?: number;
  pendingAttendanceCount: number;
  upcomingEventsCount: number;
  activeCheckedOutEventsCount: number;
  lowStockConsumablesCount: number;
  brokenPropsCount: number;
  overdueOrDueSoonRentals: SubRental[];
  totalPayrollThisMonth: number;
  unpaidPayrollThisMonth?: number;
  paidInstantThisMonth?: number;
  totalExpenseThisMonth?: number;
  totalHoursThisMonth: number;
  conflictAlerts: Array<{
    event_id: number;
    event_name: string;
    item_name: string;
    shortage_qty: number;
    unit: string;
  }>;
}
