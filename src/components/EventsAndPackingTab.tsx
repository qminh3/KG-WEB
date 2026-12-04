import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BookmarkPlus,
  Calendar,
  CheckCircle2,
  CheckSquare,
  ClipboardList,
  Edit3,
  Layers,
  MapPin,
  MessageSquare,
  PackageCheck,
  PackagePlus,
  Phone,
  Plus,
  Printer,
  Search,
  Square,
  Trash2,
  Truck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  AttendanceLog,
  AuthUser,
  ChecklistTemplate,
  DecorEvent,
  Employee,
  EventAssignment,
  EventItemAllocation,
  EventStatus,
  EventType,
  InventoryItem,
  SubRental,
  WorkType,
} from '../types';
import { apiFetch } from '../api';
import {
  CHECKLIST_SECTIONS,
  EVENT_STATUS_LABELS,
  EVENT_TYPE_LABELS,
  formatDateTime,
  formatShortDateTime,
  formatVND,
  ROLE_LABELS,
  WORK_TYPE_LABELS,
} from '../utils/format';

interface Props {
  currentUser: AuthUser;
  events: DecorEvent[];
  inventory: InventoryItem[];
  employees: Employee[];
  initialSelectedEventId?: number | null;
  onClearInitialEvent?: () => void;
  onRefresh: () => void;
}

export const EventsAndPackingTab: React.FC<Props> = ({
  currentUser,
  events,
  inventory,
  employees,
  initialSelectedEventId,
  onClearInitialEvent,
  onRefresh,
}) => {
  const isAdminUser = currentUser.role === 'director' || currentUser.role === 'manager';
  const isPlannerUser = isAdminUser || currentUser.role === 'coordinator';
  const isDirectorUser = currentUser.role === 'director';
  const canCheckoutOrReturn = isPlannerUser || currentUser.role === 'leader';

  const [selectedEventId, setSelectedEventId] = useState<number | null>(
    initialSelectedEventId || null
  );
  const [detailData, setDetailData] = useState<{
    event: DecorEvent;
    items: EventItemAllocation[];
    assignments: EventAssignment[];
    attendance: AttendanceLog[];
    subRentals: SubRental[];
  } | null>(null);

  // Event List Filter
  const [eventListFilter, setEventListFilter] = useState<
    'active' | 'all' | 'checked_out' | 'completed'
  >('active');
  const [eventSearch, setEventSearch] = useState('');

  // Picker filter
  const [pickFilter, setPickFilter] = useState<'all' | 'unpicked' | 'picked'>('all');

  // Inline note editor (replaces browser prompt!)
  const [editingNoteAllocId, setEditingNoteAllocId] = useState<number | null>(null);
  const [noteDraftText, setNoteDraftText] = useState<string>('');

  // Printable Packing Slip Mode
  const [printMode, setPrintMode] = useState<boolean>(false);

  // Bulk Checklist Builder Modal State
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [bulkSearch, setBulkSearch] = useState('');
  const [bulkCat, setBulkCat] = useState('all');
  const [bulkTargetSection, setBulkTargetSection] = useState<string>(CHECKLIST_SECTIONS[2]);
  const [bulkDraftQtys, setBulkDraftQtys] = useState<Record<number, number>>({});

  // Checklist Templates Modal State
  const [templatesModalOpen, setTemplatesModalOpen] = useState(false);
  const [templates, setTemplates] = useState<ChecklistTemplate[]>([]);
  const [saveTplOpen, setSaveTplOpen] = useState(false);
  const [newTplName, setNewTplName] = useState('');
  const [newTplDesc, setNewTplDesc] = useState('');

  // Quick Custom Ad-hoc Item form
  const [customSection, setCustomSection] = useState<string>(CHECKLIST_SECTIONS[0]);
  const [customName, setCustomName] = useState('');
  const [customQty, setCustomQty] = useState<number>(1);
  const [customUnit, setCustomUnit] = useState('Cái');
  const [customLocation, setCustomLocation] = useState('Phòng Thiết kế / Khu tập kết');

  // Crew Assignment form
  const regularStaff = employees.filter(
    (e) => e.active && !['director', 'freelancer'].includes(e.role)
  );
  const onCallStaff = employees.filter((e) => e.active && e.role === 'freelancer');
  const assignableStaff = [...regularStaff, ...onCallStaff];

  const [assignEmpId, setAssignEmpId] = useState<number>(assignableStaff[0]?.id || 0);
  const [assignTask, setAssignTask] = useState<WorkType>('workshop');
  const [assignNote, setAssignNote] = useState<string>('');

  // Detailed return state
  const [detailReturnMode, setDetailReturnMode] = useState(false);
  const [returnDrafts, setReturnDrafts] = useState<
    Record<
      number,
      {
        returned_good_qty: number;
        damaged_qty: number;
        lost_qty: number;
        incident_note: string;
      }
    >
  >({});

  // Event Add/Edit Modal
  const [eventModalOpen, setEventModalOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<Partial<DecorEvent> | null>(null);

  useEffect(() => {
    if (initialSelectedEventId) {
      setSelectedEventId(initialSelectedEventId);
      onClearInitialEvent?.();
    }
  }, [initialSelectedEventId]);

  useEffect(() => {
    if (!assignEmpId && assignableStaff.length > 0) {
      setAssignEmpId(assignableStaff[0].id);
    }
  }, [assignableStaff.length]);

  const loadEventDetail = useCallback(
    async (id: number, updateReturnDrafts = true) => {
      try {
        const res = await apiFetch<any>(`/api/events/${id}`);
        setDetailData(res);

        if (updateReturnDrafts && !detailReturnMode) {
          const drafts: any = {};
          for (const it of res.items as EventItemAllocation[]) {
            if (it.status === 'checked_out') {
              drafts[it.id] = {
                returned_good_qty:
                  it.item_type === 'reusable' || it.item_type === 'custom'
                    ? it.exported_qty
                    : 0,
                damaged_qty: 0,
                lost_qty: 0,
                incident_note: '',
              };
            }
          }
          setReturnDrafts(drafts);
        }
      } catch {
        setSelectedEventId(null);
      }
    },
    [detailReturnMode]
  );

  useEffect(() => {
    if (selectedEventId) {
      loadEventDetail(selectedEventId, true);
    } else {
      setDetailData(null);
    }
  }, [selectedEventId, events]);

  // Real-time auto-sync every 6 seconds when viewing/picking an event checklist!
  useEffect(() => {
    if (!selectedEventId || detailReturnMode || bulkModalOpen || printMode) return;
    const timer = setInterval(() => {
      loadEventDetail(selectedEventId, false);
    }, 6000);
    return () => clearInterval(timer);
  }, [selectedEventId, detailReturnMode, bulkModalOpen, printMode, loadEventDetail]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    inventory.forEach((i) => set.add(i.category));
    return Array.from(set);
  }, [inventory]);

  const loadTemplates = async () => {
    if (!isPlannerUser) return;
    const list = await apiFetch<ChecklistTemplate[]>('/api/checklist-templates');
    setTemplates(list);
  };

  const openTemplatesModal = async () => {
    await loadTemplates();
    setTemplatesModalOpen(true);
  };

  const handleApplyTemplate = async (tplId: number) => {
    if (!selectedEventId) return;
    await apiFetch(`/api/events/${selectedEventId}/apply-template`, {
      method: 'POST',
      body: JSON.stringify({ template_id: tplId }),
    });
    setTemplatesModalOpen(false);
    await loadEventDetail(selectedEventId);
    onRefresh();
  };

  const handleDeleteTemplate = async (tplId: number) => {
    await apiFetch(`/api/checklist-templates/${tplId}`, { method: 'DELETE' });
    await loadTemplates();
  };

  const handleSaveAsTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId || !newTplName.trim()) return;
    await apiFetch(`/api/events/${selectedEventId}/save-as-template`, {
      method: 'POST',
      body: JSON.stringify({ name: newTplName, description: newTplDesc }),
    });
    setNewTplName('');
    setNewTplDesc('');
    setSaveTplOpen(false);
  };

  const openBulkChecklistBuilder = () => {
    if (!detailData) return;
    const map: Record<number, number> = {};
    for (const it of detailData.items) {
      if (it.item_id && !it.is_custom && it.status === 'planned') {
        map[it.item_id] = it.planned_qty;
      }
    }
    setBulkDraftQtys(map);
    setBulkSearch('');
    setBulkCat('all');
    setBulkModalOpen(true);
  };

  const handleSaveBulkChecklist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId) return;
    const payload = Object.entries(bulkDraftQtys)
      .filter(([, q]) => Number(q) > 0)
      .map(([itemId, q]) => ({
        item_id: Number(itemId),
        planned_qty: Number(q),
        section_name: bulkTargetSection,
      }));

    if (payload.length > 0) {
      await apiFetch(`/api/events/${selectedEventId}/items`, {
        method: 'POST',
        body: JSON.stringify({ items: payload, section_name: bulkTargetSection }),
      });
    }
    setBulkModalOpen(false);
    await loadEventDetail(selectedEventId);
    onRefresh();
  };

  const handleAddCustomChecklistItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId || !customName.trim()) return;
    await apiFetch(`/api/events/${selectedEventId}/items`, {
      method: 'POST',
      body: JSON.stringify({
        is_custom: true,
        section_name: customSection,
        custom_name: customName,
        planned_qty: customQty,
        custom_unit: customUnit,
        custom_location: customLocation,
      }),
    });
    setCustomName('');
    setCustomQty(1);
    await loadEventDetail(selectedEventId);
    onRefresh();
  };

  const openCreateEvent = () => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const dStr = tomorrow.toISOString().slice(0, 10);
    setEditingEvent({
      code: '',
      name: '',
      event_type: 'wedding',
      venue: '',
      client_name: '',
      setup_start: `${dStr}T21:00`,
      event_time: `${dStr}T11:00`,
      teardown_end: `${dStr}T23:00`,
      leader_name: regularStaff[0]?.name || '',
      status: 'planned',
      rate_multiplier: 1.0,
      show_allowance: 0,
      contract_value: 0,
      notes: '',
    });
    setEventModalOpen(true);
  };

  const handleSaveEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEvent?.name) return;
    if (editingEvent.id) {
      await apiFetch(`/api/events/${editingEvent.id}`, {
        method: 'PUT',
        body: JSON.stringify(editingEvent),
      });
      if (selectedEventId === editingEvent.id) {
        await loadEventDetail(editingEvent.id);
      }
    } else {
      const res = await apiFetch<{ id: number }>('/api/events', {
        method: 'POST',
        body: JSON.stringify(editingEvent),
      });
      setSelectedEventId(res.id);
    }
    setEventModalOpen(false);
    setEditingEvent(null);
    onRefresh();
  };

  const handleAssignCrew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId || !assignEmpId) return;
    await apiFetch(`/api/events/${selectedEventId}/assignments`, {
      method: 'POST',
      body: JSON.stringify({
        employee_id: assignEmpId,
        assigned_task: assignTask,
        shift_note: assignNote,
      }),
    });
    setAssignNote('');
    await loadEventDetail(selectedEventId);
    onRefresh();
  };

  const handleRemoveAssignment = async (assignId: number) => {
    if (!selectedEventId) return;
    await apiFetch(`/api/events/${selectedEventId}/assignments/${assignId}`, {
      method: 'DELETE',
    });
    await loadEventDetail(selectedEventId);
    onRefresh();
  };

  const handleUpdatePickQty = async (allocId: number, pickedQty?: number) => {
    if (!selectedEventId) return;
    await apiFetch(`/api/events/${selectedEventId}/items/${allocId}/toggle-pick`, {
      method: 'POST',
      body: JSON.stringify(pickedQty !== undefined ? { picked_qty: pickedQty } : {}),
    });
    await loadEventDetail(selectedEventId, false);
    onRefresh();
  };

  const handleToggleTeardownCheck = async (allocId: number) => {
    if (!selectedEventId) return;
    await apiFetch(`/api/events/${selectedEventId}/items/${allocId}/toggle-teardown`, {
      method: 'POST',
    });
    await loadEventDetail(selectedEventId, false);
    onRefresh();
  };

  const openInlineNoteEditor = (item: EventItemAllocation) => {
    setEditingNoteAllocId(item.id);
    setNoteDraftText(item.pick_note ? item.pick_note.replace(/\s*\([^)]*\)$/, '') : '');
  };

  const handleSavePickNote = async (allocId: number) => {
    if (!selectedEventId) return;
    await apiFetch(`/api/events/${selectedEventId}/items/${allocId}/pick-note`, {
      method: 'POST',
      body: JSON.stringify({ pick_note: noteDraftText }),
    });
    setEditingNoteAllocId(null);
    setNoteDraftText('');
    await loadEventDetail(selectedEventId, false);
  };

  const handleRemovePackingItem = async (allocId: number) => {
    if (!selectedEventId) return;
    await apiFetch(`/api/events/${selectedEventId}/items/${allocId}`, {
      method: 'DELETE',
    });
    await loadEventDetail(selectedEventId);
    onRefresh();
  };

  const handleCheckoutAll = async () => {
    if (!selectedEventId) return;
    await apiFetch(`/api/events/${selectedEventId}/checkout-all`, {
      method: 'POST',
    });
    await loadEventDetail(selectedEventId);
    onRefresh();
  };

  const handleQuickFullReturn = async () => {
    if (!selectedEventId) return;
    await apiFetch(`/api/events/${selectedEventId}/return-items`, {
      method: 'POST',
      body: JSON.stringify({
        quick_full_return: true,
        mark_event_completed: true,
      }),
    });
    setDetailReturnMode(false);
    await loadEventDetail(selectedEventId);
    onRefresh();
  };

  const handleDetailedReturnSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEventId) return;
    const returnsPayload = Object.entries(returnDrafts).map(([allocId, val]) => ({
      alloc_id: Number(allocId),
      ...val,
    }));
    await apiFetch(`/api/events/${selectedEventId}/return-items`, {
      method: 'POST',
      body: JSON.stringify({
        quick_full_return: false,
        returns: returnsPayload,
        mark_event_completed: true,
      }),
    });
    setDetailReturnMode(false);
    await loadEventDetail(selectedEventId);
    onRefresh();
  };

  const renderEventFormModal = () => {
    if (!isPlannerUser || !eventModalOpen || !editingEvent) return null;
    return (
      <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
        <form
          onSubmit={handleSaveEvent}
          className="bg-white rounded-md border border-slate-200 max-w-xl w-full p-5 space-y-4 max-h-[90vh] overflow-y-auto shadow-lg"
        >
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h3 className="text-base font-semibold text-slate-900">
              {editingEvent.id ? 'Cập nhật thông tin Tiệc' : 'Tạo Show / Tiệc mới'}
            </h3>
            <button
              type="button"
              onClick={() => setEventModalOpen(false)}
              className="text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Tên Show / Tiệc *
              </label>
              <input
                type="text"
                required
                value={editingEvent.name || ''}
                onChange={(e) => setEditingEvent({ ...editingEvent, name: e.target.value })}
                className="w-full rounded border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#267396]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Loại tiệc</label>
              <select
                value={editingEvent.event_type || 'wedding'}
                onChange={(e) =>
                  setEditingEvent({ ...editingEvent, event_type: e.target.value as EventType })
                }
                className="w-full rounded border border-slate-300 px-3 py-2 text-sm bg-white focus:outline-none focus:border-[#267396]"
              >
                {Object.entries(EVENT_TYPE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Địa điểm / Sảnh tiệc *
              </label>
              <input
                type="text"
                required
                value={editingEvent.venue || ''}
                onChange={(e) => setEditingEvent({ ...editingEvent, venue: e.target.value })}
                className="w-full rounded border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#267396]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Đội trưởng phụ trách
              </label>
              <input
                type="text"
                value={editingEvent.leader_name || ''}
                onChange={(e) =>
                  setEditingEvent({ ...editingEvent, leader_name: e.target.value })
                }
                className="w-full rounded border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-[#267396]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 p-3.5 rounded border border-slate-200">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Xuất kho / Setup *
              </label>
              <input
                type="datetime-local"
                required
                value={(editingEvent.setup_start || '').slice(0, 16)}
                onChange={(e) =>
                  setEditingEvent({ ...editingEvent, setup_start: e.target.value })
                }
                className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Giờ diễn ra tiệc
              </label>
              <input
                type="datetime-local"
                value={(editingEvent.event_time || '').slice(0, 16)}
                onChange={(e) =>
                  setEditingEvent({ ...editingEvent, event_time: e.target.value })
                }
                className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Dọn tiệc & Về kho *
              </label>
              <input
                type="datetime-local"
                required
                value={(editingEvent.teardown_end || '').slice(0, 16)}
                onChange={(e) =>
                  setEditingEvent({ ...editingEvent, teardown_end: e.target.value })
                }
                className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              />
            </div>
          </div>

          {editingEvent.id && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Trạng thái Tiệc
              </label>
              <select
                value={editingEvent.status || 'planned'}
                onChange={(e) =>
                  setEditingEvent({
                    ...editingEvent,
                    status: e.target.value as EventStatus,
                  })
                }
                className="w-full rounded border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {Object.entries(EVENT_STATUS_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {isAdminUser && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 p-3.5 rounded border border-slate-200">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Hệ số nhân lương
                </label>
                <input
                  type="number"
                  step="0.1"
                  min="0.5"
                  value={editingEvent.rate_multiplier ?? 1}
                  onChange={(e) =>
                    setEditingEvent({
                      ...editingEvent,
                      rate_multiplier: Number(e.target.value),
                    })
                  }
                  className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Phụ cấp ca (VNĐ)
                </label>
                <input
                  type="number"
                  step={10000}
                  value={editingEvent.show_allowance ?? 0}
                  onChange={(e) =>
                    setEditingEvent({
                      ...editingEvent,
                      show_allowance: Number(e.target.value),
                    })
                  }
                  className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm"
                />
              </div>
              {isDirectorUser && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Giá trị HĐ (Giám đốc)
                  </label>
                  <input
                    type="number"
                    step={1000000}
                    value={editingEvent.contract_value ?? 0}
                    onChange={(e) =>
                      setEditingEvent({
                        ...editingEvent,
                        contract_value: Number(e.target.value),
                      })
                    }
                    className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold"
                  />
                </div>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Ghi chú / Dặn dò
            </label>
            <input
              type="text"
              value={editingEvent.notes || ''}
              onChange={(e) => setEditingEvent({ ...editingEvent, notes: e.target.value })}
              className="w-full rounded border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setEventModalOpen(false)}
              className="px-4 py-2 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
            >
              Hủy
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold cursor-pointer"
            >
              Lưu thông tin
            </button>
          </div>
        </form>
      </div>
    );
  };

  // ---------------- VIEW 1: SINGLE EVENT CHECKLIST, PICKING, TEARDOWN & PRINT ----------------
  if (selectedEventId && detailData) {
    const { event, items, assignments, attendance, subRentals } = detailData;
    const totalItems = items.length;
    const pickedCount = items.filter((i) => i.is_picked === 1).length;
    const partialCount = items.filter(
      (i) => (i.picked_qty || 0) > 0 && (i.picked_qty || 0) < i.planned_qty
    ).length;
    const unpickedCount = totalItems - pickedCount;
    const pickPercent = totalItems > 0 ? Math.round((pickedCount / totalItems) * 100) : 0;

    const plannedCount = items.filter((i) => i.status === 'planned').length;
    const checkedOutItems = items.filter((i) => i.status === 'checked_out');
    const teardownCheckedCount = checkedOutItems.filter((i) => i.teardown_checked === 1).length;
    const conflicts = items.filter((i) => (i.shortage_qty || 0) > 0);
    const totalLabor = attendance.reduce((s, a) => s + Number(a.total_pay || 0), 0);

    const visibleChecklistItems = items.filter((it) => {
      if (pickFilter === 'unpicked') return it.is_picked === 0;
      if (pickFilter === 'picked') return it.is_picked === 1;
      return true;
    });

    // Group visible items by section_name
    const groupedBySection = visibleChecklistItems.reduce((acc, it) => {
      const sec = it.section_name || 'Khu vực chung';
      if (!acc[sec]) acc[sec] = [];
      acc[sec].push(it);
      return acc;
    }, {} as Record<string, EventItemAllocation[]>);

    // PRINTABLE PACKING / DELIVERY SHEET OVERLAY
    if (printMode) {
      return (
        <div className="bg-white p-6 rounded-md border border-slate-200 space-y-6">
          <div className="flex items-center justify-between print:hidden border-b border-slate-200 pb-4">
            <button
              onClick={() => setPrintMode(false)}
              className="px-3 py-1.5 rounded border border-slate-300 text-xs font-medium text-slate-700 flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Quay lại màn hình thao tác
            </button>
            <button
              onClick={() => window.print()}
              className="px-4 py-2 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              Bấm In Phiếu (A4)
            </button>
          </div>

          <div className="flex items-start justify-between border-b border-slate-300 pb-4">
            <div className="flex items-center gap-3">
              <img src="/logo-header.png" alt="Kiến Gỗ" className="h-10 w-auto object-contain" />
              <div>
                <div className="text-base font-bold text-slate-900">
                  PHIẾU CHECKLIST XUẤT KHO & KIỂM ĐỒ DỌN TIỆC
                </div>
                <div className="text-xs text-slate-600">
                  Mã Show: {event.code} • Phụ trách: {event.leader_name || '—'}
                </div>
              </div>
            </div>
            <div className="text-right text-xs text-slate-700 space-y-0.5">
              <div className="font-semibold text-slate-900">{event.name}</div>
              <div>Địa điểm: {event.venue}</div>
              <div>
                Setup: {formatDateTime(event.setup_start)} | Dọn: {formatDateTime(event.teardown_end)}
              </div>
            </div>
          </div>

          <table className="w-full text-xs border-collapse border border-slate-300">
            <thead>
              <tr className="bg-slate-100 text-slate-800">
                <th className="border border-slate-300 py-2 px-2 text-center w-10">STT</th>
                <th className="border border-slate-300 py-2 px-2.5 text-left">Khu vực</th>
                <th className="border border-slate-300 py-2 px-2.5 text-left">Tên vật dụng</th>
                <th className="border border-slate-300 py-2 px-2.5 text-left">Vị trí kệ</th>
                <th className="border border-slate-300 py-2 px-2 text-center w-20">SL Cần</th>
                <th className="border border-slate-300 py-2 px-2 text-center w-20">Đã Pick</th>
                <th className="border border-slate-300 py-2 px-2 text-center w-24">Kiểm Dọn Tiệc</th>
              </tr>
            </thead>
            <tbody>
              {items.map((it, idx) => (
                <tr key={it.id}>
                  <td className="border border-slate-300 py-1.5 px-2 text-center">{idx + 1}</td>
                  <td className="border border-slate-300 py-1.5 px-2.5 text-slate-700">
                    {it.section_name}
                  </td>
                  <td className="border border-slate-300 py-1.5 px-2.5 font-medium text-slate-900">
                    {it.item_name}
                    {it.pick_note && (
                      <div className="text-[10px] text-slate-500">Ghi chú: {it.pick_note}</div>
                    )}
                  </td>
                  <td className="border border-slate-300 py-1.5 px-2.5 text-slate-600">
                    {it.location || 'Kho'}
                  </td>
                  <td className="border border-slate-300 py-1.5 px-2 text-center font-semibold">
                    {it.planned_qty} {it.unit}
                  </td>
                  <td className="border border-slate-300 py-1.5 px-2 text-center">
                    {it.picked_qty || 0}/{it.planned_qty}
                  </td>
                  <td className="border border-slate-300 py-1.5 px-2 text-center">
                    {it.teardown_checked ? 'Đã gom' : '☐'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="grid grid-cols-3 gap-6 pt-6 text-center text-xs text-slate-700">
            <div>
              <div className="font-semibold">Người lên Checklist / Kho</div>
              <div className="text-slate-400 mt-12">(Ký & ghi rõ họ tên)</div>
            </div>
            <div>
              <div className="font-semibold">Người Pick & Giao lên xe</div>
              <div className="text-slate-400 mt-12">(Ký & ghi rõ họ tên)</div>
            </div>
            <div>
              <div className="font-semibold">Đội trưởng Kiểm đồ Dọn tiệc</div>
              <div className="text-slate-400 mt-12">(Ký & ghi rõ họ tên)</div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-5">
        {/* Top Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            onClick={() => {
              setSelectedEventId(null);
              setDetailReturnMode(false);
            }}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded bg-white border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {isPlannerUser ? 'Danh sách Tiệc' : 'Tiệc được giao'}
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {totalItems > 0 && (
              <button
                onClick={() => setPrintMode(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5 text-[#267396]" />
                In Phiếu Giao Xe / Checklist
              </button>
            )}

            {isPlannerUser && (
              <button
                onClick={() => {
                  setEditingEvent({ ...event });
                  setEventModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Sửa Tiệc
              </button>
            )}
          </div>
        </div>

        {/* Event Header Card */}
        <div className="bg-white rounded-md border border-slate-200 p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                  {event.code}
                </span>
                <span className="text-xs font-medium px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                  {EVENT_TYPE_LABELS[event.event_type]}
                </span>
                <span
                  className={`text-xs font-semibold px-2 py-0.5 rounded border ${
                    EVENT_STATUS_LABELS[event.status].badge
                  }`}
                >
                  {EVENT_STATUS_LABELS[event.status].label}
                </span>
                <span className="text-[11px] text-slate-400">• Tự động đồng bộ 6s</span>
              </div>
              <h2 className="text-lg font-semibold text-slate-900">{event.name}</h2>
              <p className="text-xs text-slate-600 flex flex-wrap items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#267396] shrink-0" />
                <span>{event.venue}</span>
                {event.leader_name && (
                  <span className="text-slate-400">• Phụ trách: {event.leader_name}</span>
                )}
              </p>
              {event.notes && (
                <p className="text-xs text-slate-500 pt-0.5">Ghi chú: {event.notes}</p>
              )}
            </div>

            <div className="bg-slate-50 rounded p-3 border border-slate-200 text-xs text-slate-700 space-y-1 min-w-[240px]">
              <div className="flex justify-between gap-4">
                <span className="text-slate-500">Đi tiệc / Setup:</span>
                <span className="font-medium text-slate-900">
                  {formatDateTime(event.setup_start)}
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-500">Giờ tiệc:</span>
                <span className="font-medium text-slate-900">
                  {formatDateTime(event.event_time)}
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-500">Dọn tiệc / Về kho:</span>
                <span className="font-medium text-slate-900">
                  {formatDateTime(event.teardown_end)}
                </span>
              </div>
              {isDirectorUser && event.contract_value > 0 && (
                <div className="pt-1.5 mt-1 border-t border-slate-200 flex justify-between gap-4">
                  <span className="text-slate-500">Giá trị HĐ (Giám đốc):</span>
                  <span className="font-semibold text-[#267396]">
                    {formatVND(event.contract_value)}
                  </span>
                </div>
              )}
            </div>
          </div>

          {isPlannerUser && conflicts.length > 0 && (
            <div className="rounded bg-slate-50 border-l-2 border-l-red-600 border border-slate-200 p-3.5 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <div className="text-xs text-slate-800 space-y-1">
                <div className="font-semibold text-red-700">
                  Cảnh báo thiếu / trùng lịch vật dụng trong kho ({conflicts.length} hạng mục)
                </div>
                <ul className="list-disc list-inside space-y-0.5 text-slate-600">
                  {conflicts.map((c) => (
                    <li key={c.id}>
                      <strong className="text-slate-900">{c.item_name}</strong>: Thiếu{' '}
                      <strong>
                        {c.shortage_qty} {c.unit}
                      </strong>{' '}
                      {c.conflicting_events && c.conflicting_events.length > 0
                        ? `(trùng lịch với: ${c.conflicting_events
                            .map((ce) => `${ce.event_name} [${ce.qty} ${c.unit}]`)
                            .join(', ')})`
                        : '(kho hiện không đủ)'}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>

        {/* STEP A: SECTIONED CHECKLIST, COMBO TEMPLATES, PARTIAL PICK & TEARDOWN CHECK */}
        <div className="bg-white rounded-md border border-slate-200 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <ClipboardList className="w-4 h-4 text-[#267396]" />
                Checklist Vật Dụng Theo Khu Vực Trang Trí
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {checkedOutItems.length > 0
                  ? 'Đồ đang ở ngoài sảnh tiệc — Khi Dọn tiệc hãy bấm tích [Đã gom lên xe] từng món để không bỏ quên ở nhà hàng'
                  : isPlannerUser
                  ? 'Áp dụng Mẫu Combo hoặc chọn đồ từ Kho theo khu vực -> Phân công Part-time đi pick và kiểm số lượng thực lấy'
                  : 'Lấy đồ theo từng khu vực, nhập đúng số lượng thực lấy trên kệ rồi bấm Tích Đã Pick'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isPlannerUser && event.status !== 'completed' && event.status !== 'cancelled' && (
                <>
                  <button
                    onClick={openTemplatesModal}
                    className="px-3 py-1.5 rounded border border-[#267396] bg-[#f0f7fa] hover:bg-[#e1eff5] text-[#267396] font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Layers className="w-3.5 h-3.5" />
                    Áp dụng Mẫu Combo
                  </button>

                  {totalItems > 0 && (
                    <button
                      onClick={() => setSaveTplOpen(!saveTplOpen)}
                      className="px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-medium text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <BookmarkPlus className="w-3.5 h-3.5" />
                      Lưu thành Mẫu
                    </button>
                  )}

                  <button
                    onClick={openBulkChecklistBuilder}
                    className="px-3.5 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <PackagePlus className="w-3.5 h-3.5" />
                    Chọn đồ từ Kho
                  </button>
                </>
              )}

              {canCheckoutOrReturn && plannedCount > 0 && (
                <button
                  onClick={handleCheckoutAll}
                  className="px-3.5 py-1.5 rounded bg-slate-800 hover:bg-slate-900 text-white font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <Truck className="w-3.5 h-3.5" />
                  Xuất Kho lên xe ({plannedCount})
                </button>
              )}

              {canCheckoutOrReturn && checkedOutItems.length > 0 && !detailReturnMode && (
                <>
                  <button
                    onClick={handleQuickFullReturn}
                    className="px-3.5 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Thu hồi về kho đủ 1 chạm
                  </button>
                  <button
                    onClick={() => setDetailReturnMode(true)}
                    className="px-3 py-1.5 rounded bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 font-medium text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <PackageCheck className="w-3.5 h-3.5" />
                    Báo hỏng / mất khi về kho
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Save Current Checklist as Reusable Template Form */}
          {saveTplOpen && (
            <form
              onSubmit={handleSaveAsTemplate}
              className="p-3.5 rounded bg-[#f0f7fa] border border-[#267396]/30 flex flex-wrap items-end gap-2.5"
            >
              <div className="flex-1 min-w-[200px]">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Tên Mẫu Checklist mới *
                </label>
                <input
                  type="text"
                  required
                  placeholder="VD: Gói Cưới Sảnh White Palace 30 bàn"
                  value={newTplName}
                  onChange={(e) => setNewTplName(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="flex-1 min-w-[200px]">
                <label className="block text-xs font-medium text-slate-700 mb-1">Mô tả ngắn</label>
                <input
                  type="text"
                  placeholder="Gồm cổng hoa, backdrop, gallery..."
                  value={newTplDesc}
                  onChange={(e) => setNewTplDesc(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
              <button
                type="submit"
                className="px-3.5 py-1.5 rounded bg-[#267396] text-white text-xs font-semibold cursor-pointer"
              >
                Lưu Mẫu ({totalItems} món)
              </button>
              <button
                type="button"
                onClick={() => setSaveTplOpen(false)}
                className="px-3 py-1.5 rounded border border-slate-300 bg-white text-xs text-slate-600 cursor-pointer"
              >
                Đóng
              </button>
            </form>
          )}

          {/* LIVE PICKING OR TEARDOWN PROGRESS BAR */}
          {totalItems > 0 && (
            <div className="p-3.5 rounded bg-slate-50 border border-slate-200 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {checkedOutItems.length > 0 ? (
                  <div className="text-xs font-medium text-slate-700">
                    Tiến độ kiểm gom đồ lúc Dọn tiệc ngoài sảnh:{' '}
                    <span className="font-semibold text-[#267396]">
                      Đã gom {teardownCheckedCount} / {checkedOutItems.length} hạng mục lên xe về kho
                    </span>
                  </div>
                ) : (
                  <div className="text-xs font-medium text-slate-700">
                    Tiến độ Pick đồ tại Kho:{' '}
                    <span className="font-semibold text-[#267396]">
                      Đã đủ {pickedCount} / {totalItems} hạng mục ({pickPercent}%)
                    </span>
                    {partialCount > 0 && (
                      <span className="ml-2 text-red-700 font-semibold">
                        • {partialCount} món đang lấy thiếu trên kệ
                      </span>
                    )}
                  </div>
                )}

                {checkedOutItems.length === 0 && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setPickFilter('all')}
                      className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                        pickFilter === 'all'
                          ? 'bg-[#267396] text-white'
                          : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      Tất cả ({totalItems})
                    </button>
                    <button
                      type="button"
                      onClick={() => setPickFilter('unpicked')}
                      className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                        pickFilter === 'unpicked'
                          ? 'bg-[#267396] text-white'
                          : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      Chưa đủ ({unpickedCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setPickFilter('picked')}
                      className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
                        pickFilter === 'picked'
                          ? 'bg-[#267396] text-white'
                          : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      Đã Pick đủ ({pickedCount})
                    </button>
                  </div>
                )}
              </div>

              <div className="w-full h-2 rounded bg-slate-200 overflow-hidden">
                <div
                  className="h-full bg-[#267396] transition-all duration-300"
                  style={{
                    width: `${
                      checkedOutItems.length > 0
                        ? Math.round((teardownCheckedCount / checkedOutItems.length) * 100)
                        : pickPercent
                    }%`,
                  }}
                />
              </div>
            </div>
          )}

          {/* Quick Add Custom Ad-hoc Item with Section Selector */}
          {isPlannerUser && event.status !== 'completed' && event.status !== 'cancelled' && (
            <form
              onSubmit={handleAddCustomChecklistItem}
              className="p-3.5 rounded bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end"
            >
              <div className="sm:col-span-3">
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Khu vực trang trí
                </label>
                <select
                  value={customSection}
                  onChange={(e) => setCustomSection(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  {CHECKLIST_SECTIONS.map((sec) => (
                    <option key={sec} value={sec}>
                      {sec}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-4">
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Đồ lẻ / Hoa tươi / Bảng in riêng (ngoài kho)
                </label>
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="VD: Bảng Welcome in fomex, 5 bó hồng trắng..."
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="sm:col-span-1">
                <label className="block text-[11px] font-medium text-slate-600 mb-1">SL</label>
                <input
                  type="number"
                  min={1}
                  value={customQty}
                  onChange={(e) => setCustomQty(Number(e.target.value))}
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs font-semibold"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Nơi lấy đồ
                </label>
                <input
                  type="text"
                  value={customLocation}
                  onChange={(e) => setCustomLocation(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={!customName.trim()}
                  className="w-full py-1.5 px-3 rounded bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
                >
                  + Thêm món lẻ
                </button>
              </div>
            </form>
          )}

          {/* Detailed Return Inspection Form */}
          {canCheckoutOrReturn && detailReturnMode && checkedOutItems.length > 0 && (
            <form
              onSubmit={handleDetailedReturnSubmit}
              className="rounded border border-slate-300 bg-slate-50 p-4 space-y-3"
            >
              <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                <h4 className="font-semibold text-sm text-slate-900">
                  Biên bản kiểm đếm nhập kho sau khi Dọn tiệc
                </h4>
              </div>
              <div className="space-y-2.5">
                {checkedOutItems.map((it) => {
                  const draft = returnDrafts[it.id] || {
                    returned_good_qty: it.item_type === 'reusable' ? it.exported_qty : 0,
                    damaged_qty: 0,
                    lost_qty: 0,
                    incident_note: '',
                  };

                  return (
                    <div
                      key={it.id}
                      className="bg-white rounded p-3.5 border border-slate-200 grid grid-cols-1 md:grid-cols-12 gap-3 items-center"
                    >
                      <div className="md:col-span-4">
                        <div className="font-semibold text-sm text-slate-900">{it.item_name}</div>
                        <div className="text-xs text-slate-500">
                          Đã xuất đi: <strong>{it.exported_qty} {it.unit}</strong>
                        </div>
                      </div>

                      {it.item_type === 'reusable' ? (
                        <>
                          <div className="md:col-span-2">
                            <label className="block text-[11px] font-medium text-slate-600 mb-0.5">
                              Thu về tốt
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={it.exported_qty}
                              value={draft.returned_good_qty}
                              onChange={(e) =>
                                setReturnDrafts({
                                  ...returnDrafts,
                                  [it.id]: {
                                    ...draft,
                                    returned_good_qty: Number(e.target.value),
                                  },
                                })
                              }
                              className="w-full rounded border border-slate-300 px-2.5 py-1 text-sm font-semibold text-slate-900"
                            />
                          </div>
                          <div className="md:col-span-2">
                            <label className="block text-[11px] font-medium text-slate-600 mb-0.5">
                              Hỏng (cần sửa)
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={it.exported_qty}
                              value={draft.damaged_qty}
                              onChange={(e) => {
                                const dmg = Number(e.target.value);
                                const good = Math.max(0, it.exported_qty - dmg - draft.lost_qty);
                                setReturnDrafts({
                                  ...returnDrafts,
                                  [it.id]: {
                                    ...draft,
                                    damaged_qty: dmg,
                                    returned_good_qty: good,
                                  },
                                });
                              }}
                              className="w-full rounded border border-slate-300 px-2.5 py-1 text-sm font-semibold text-slate-900"
                            />
                          </div>
                          <div className="md:col-span-2">
                            <label className="block text-[11px] font-medium text-slate-600 mb-0.5">
                              Mất / Vỡ bỏ
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={it.exported_qty}
                              value={draft.lost_qty}
                              onChange={(e) => {
                                const lost = Number(e.target.value);
                                const good = Math.max(0, it.exported_qty - draft.damaged_qty - lost);
                                setReturnDrafts({
                                  ...returnDrafts,
                                  [it.id]: {
                                    ...draft,
                                    lost_qty: lost,
                                    returned_good_qty: good,
                                  },
                                });
                              }}
                              className="w-full rounded border border-slate-300 px-2.5 py-1 text-sm font-semibold text-red-700"
                            />
                          </div>
                        </>
                      ) : (
                        <div className="md:col-span-6">
                          <label className="block text-[11px] font-medium text-slate-600 mb-0.5">
                            {it.item_type === 'custom'
                              ? 'Đồ đặt riêng theo tiệc'
                              : 'Còn dư nguyên trả lại Kho'}
                          </label>
                          {it.item_type !== 'custom' && (
                            <input
                              type="number"
                              min={0}
                              max={it.exported_qty}
                              value={draft.returned_good_qty}
                              onChange={(e) =>
                                setReturnDrafts({
                                  ...returnDrafts,
                                  [it.id]: {
                                    ...draft,
                                    returned_good_qty: Number(e.target.value),
                                  },
                                })
                              }
                              className="w-36 rounded border border-slate-300 px-2.5 py-1 text-sm font-semibold"
                            />
                          )}
                        </div>
                      )}

                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-medium text-slate-600 mb-0.5">
                          Ghi chú sự cố
                        </label>
                        <input
                          type="text"
                          placeholder="Ghi chú..."
                          value={draft.incident_note}
                          onChange={(e) =>
                            setReturnDrafts({
                              ...returnDrafts,
                              [it.id]: { ...draft, incident_note: e.target.value },
                            })
                          }
                          className="w-full rounded border border-slate-300 px-2.5 py-1 text-xs"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDetailReturnMode(false)}
                  className="px-3.5 py-1.5 rounded bg-white border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold cursor-pointer"
                >
                  Hoàn tất nhập kho
                </button>
              </div>
            </form>
          )}

          {/* SECTIONED INTERACTIVE PICK & TEARDOWN LIST */}
          {Object.keys(groupedBySection).length === 0 ? (
            <div className="py-10 text-center text-slate-400 text-sm border border-slate-200 rounded">
              {totalItems === 0
                ? 'Chưa có vật dụng nào trong Checklist — Bấm [Áp dụng Mẫu Combo] hoặc [Chọn đồ từ Kho] để bắt đầu.'
                : 'Không có hạng mục nào trong bộ lọc này.'}
            </div>
          ) : (
            <div className="space-y-4">
              {Object.entries(groupedBySection).map(([sectionTitle, secItems]) => {
                const secDone = secItems.filter((x) => x.is_picked === 1).length;
                return (
                  <div
                    key={sectionTitle}
                    className="border border-slate-200 rounded overflow-hidden"
                  >
                    <div className="bg-slate-50 px-3.5 py-2 border-b border-slate-200 flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-800">{sectionTitle}</span>
                      <span className="text-slate-500 font-medium">
                        Đã đủ {secDone}/{secItems.length} món
                      </span>
                    </div>

                    <div className="divide-y divide-slate-200">
                      {secItems.map((it) => {
                        const actualPicked = Number(it.picked_qty ?? (it.is_picked ? it.planned_qty : 0));
                        const isPartial = actualPicked > 0 && actualPicked < it.planned_qty;
                        const canTogglePick = it.status === 'planned';
                        const isTeardownPhase = it.status === 'checked_out';

                        return (
                          <div
                            key={it.id}
                            className={`p-3.5 space-y-2.5 transition ${
                              it.is_picked && canTogglePick
                                ? 'bg-[#f0f7fa]/50'
                                : isTeardownPhase && it.teardown_checked
                                ? 'bg-[#f0f7fa]/50'
                                : 'bg-white'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              {/* Left: Thumbnail + Item Info */}
                              <div className="flex items-start gap-3 flex-1 min-w-[230px]">
                                {it.image_url ? (
                                  <img
                                    src={it.image_url}
                                    alt={it.item_name}
                                    className="w-11 h-11 rounded border border-slate-200 object-cover shrink-0 bg-slate-50"
                                  />
                                ) : (
                                  <div className="w-11 h-11 rounded border border-slate-200 bg-slate-50 flex items-center justify-center text-[10px] font-mono font-semibold text-slate-400 shrink-0">
                                    {(it.item_sku || 'ĐỒ').slice(0, 5)}
                                  </div>
                                )}

                                <div className="space-y-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="px-2 py-0.5 rounded bg-slate-800 text-white text-xs font-semibold">
                                      Cần: {it.status === 'planned' ? it.planned_qty : it.exported_qty} {it.unit}
                                    </span>
                                    <span className="font-semibold text-sm text-slate-900">
                                      {it.item_name}
                                    </span>
                                    {it.is_custom === 1 && (
                                      <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                                        Đồ riêng tiệc
                                      </span>
                                    )}
                                  </div>

                                  <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2">
                                    <span className="font-medium text-[#267396]">
                                      Kệ: {it.location || 'Kho chung'}
                                    </span>
                                    <span>•</span>
                                    <span className="font-mono text-[11px]">{it.item_sku}</span>
                                  </div>

                                  {isPartial && canTogglePick && (
                                    <div className="text-xs font-semibold text-red-700">
                                      Mới lấy {actualPicked}/{it.planned_qty} {it.unit} (Còn thiếu{' '}
                                      {it.planned_qty - actualPicked} {it.unit} trên kệ)
                                    </div>
                                  )}

                                  {it.picked_by && actualPicked > 0 && (
                                    <div className="text-xs text-[#267396]">
                                      Pick bởi <strong>{it.picked_by}</strong>
                                      {it.picked_at && ` (${it.picked_at})`}
                                    </div>
                                  )}

                                  {isTeardownPhase && it.teardown_checked === 1 && it.teardown_by && (
                                    <div className="text-xs font-medium text-[#267396]">
                                      Đã kiểm gom tại sảnh: {it.teardown_by}
                                    </div>
                                  )}

                                  {it.pick_note && editingNoteAllocId !== it.id && (
                                    <div className="text-xs text-slate-700 bg-slate-100 border border-slate-200 px-2.5 py-1 rounded inline-block">
                                      Ghi chú: {it.pick_note}
                                    </div>
                                  )}

                                  {isPlannerUser && (it.shortage_qty || 0) > 0 && (
                                    <div className="text-xs text-red-700 font-medium flex items-center gap-1">
                                      <AlertTriangle className="w-3.5 h-3.5" />
                                      Kho thiếu {it.shortage_qty} {it.unit} do trùng lịch tiệc khác
                                    </div>
                                  )}
                                </div>
                              </div>

                              {/* Right: Partial Pick Stepper + 1-Tap Tick OR Teardown Check */}
                              <div className="flex flex-wrap items-center gap-2 ml-auto">
                                <button
                                  type="button"
                                  onClick={() =>
                                    editingNoteAllocId === it.id
                                      ? setEditingNoteAllocId(null)
                                      : openInlineNoteEditor(it)
                                  }
                                  title="Ghi chú kệ thiếu / tình trạng đồ"
                                  className="p-2 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer"
                                >
                                  <MessageSquare className="w-3.5 h-3.5" />
                                </button>

                                {canTogglePick ? (
                                  <>
                                    {/* Partial Quantity Stepper */}
                                    <div className="inline-flex items-center rounded border border-slate-300 bg-white">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleUpdatePickQty(it.id, Math.max(0, actualPicked - 1))
                                        }
                                        className="px-2 py-1 text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                                      >
                                        -
                                      </button>
                                      <span className="px-2 py-1 text-xs font-mono font-semibold text-slate-800 border-x border-slate-200">
                                        {actualPicked}/{it.planned_qty}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleUpdatePickQty(it.id, actualPicked + 1)
                                        }
                                        className="px-2 py-1 text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                                      >
                                        +
                                      </button>
                                    </div>

                                    <button
                                      type="button"
                                      onClick={() => handleUpdatePickQty(it.id)}
                                      className={`px-3 py-1.5 rounded font-semibold text-xs flex items-center gap-1.5 transition cursor-pointer ${
                                        it.is_picked
                                          ? 'bg-[#267396] hover:bg-[#1e5c79] text-white'
                                          : 'bg-white hover:bg-[#f0f7fa] text-[#267396] border border-[#267396]'
                                      }`}
                                    >
                                      {it.is_picked ? (
                                        <>
                                          <CheckSquare className="w-3.5 h-3.5" />
                                          <span>Đã Pick đủ</span>
                                        </>
                                      ) : (
                                        <>
                                          <Square className="w-3.5 h-3.5" />
                                          <span>Tích Đủ</span>
                                        </>
                                      )}
                                    </button>
                                  </>
                                ) : isTeardownPhase ? (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleTeardownCheck(it.id)}
                                    className={`px-3.5 py-1.5 rounded font-semibold text-xs flex items-center gap-1.5 transition cursor-pointer ${
                                      it.teardown_checked
                                        ? 'bg-[#267396] hover:bg-[#1e5c79] text-white'
                                        : 'bg-white hover:bg-[#f0f7fa] text-[#267396] border border-[#267396]'
                                    }`}
                                  >
                                    {it.teardown_checked ? (
                                      <>
                                        <CheckSquare className="w-3.5 h-3.5" />
                                        <span>Đã gom lên xe</span>
                                      </>
                                    ) : (
                                      <>
                                        <Square className="w-3.5 h-3.5" />
                                        <span>Kiểm gom dọn tiệc</span>
                                      </>
                                    )}
                                  </button>
                                ) : (
                                  <span className="px-2.5 py-1 rounded text-xs font-medium bg-slate-100 text-slate-600 border border-slate-200">
                                    Đã thu hồi kho
                                  </span>
                                )}

                                {isPlannerUser && it.status !== 'returned' && (
                                  <button
                                    onClick={() => handleRemovePackingItem(it.id)}
                                    title="Xóa khỏi Checklist"
                                    className="p-2 rounded border border-transparent hover:border-slate-200 hover:bg-slate-50 text-slate-400 hover:text-red-600 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>

                            {/* Clean Inline Note Editor (Zero browser prompt!) */}
                            {editingNoteAllocId === it.id && (
                              <div className="pt-2 border-t border-slate-100 flex items-center gap-2">
                                <input
                                  type="text"
                                  autoFocus
                                  placeholder="Nhập ghi chú (VD: Trên kệ thiếu 2 cái, đã thay bằng mẫu tương đương...)"
                                  value={noteDraftText}
                                  onChange={(e) => setNoteDraftText(e.target.value)}
                                  className="flex-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:outline-none focus:border-[#267396]"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleSavePickNote(it.id)}
                                  className="px-3 py-1.5 rounded bg-[#267396] text-white text-xs font-semibold cursor-pointer"
                                >
                                  Lưu ghi chú
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingNoteAllocId(null)}
                                  className="px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs text-slate-600 cursor-pointer"
                                >
                                  Hủy
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* STEP B: CREW ASSIGNMENT PANEL WITH OVERLAP DETECTION */}
        <div className="bg-white rounded-md border border-slate-200 p-5 space-y-4">
          <div className="border-b border-slate-200 pb-3">
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-[#267396]" />
              {isPlannerUser
                ? `Phân Công Part-time & Nhân Sự Vãng Lai (${assignments.length} người)`
                : `Đội Ngũ Phụ Trách Tiệc (${assignments.length} người)`}
            </h3>
            {isPlannerUser && (
              <p className="text-xs text-slate-500 mt-0.5">
                Hệ thống tự động cảnh báo nếu nhân sự đang bị trùng lịch chạy một Tiệc khác cùng khung giờ.
              </p>
            )}
          </div>

          {isPlannerUser && (
            <form
              onSubmit={handleAssignCrew}
              className="p-3.5 rounded bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
            >
              <div className="sm:col-span-5">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Nhân sự Part-time / Vãng lai kêu thêm
                </label>
                <select
                  value={assignEmpId}
                  onChange={(e) => setAssignEmpId(Number(e.target.value))}
                  className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium"
                >
                  <optgroup label="Nhân sự Part-time & Cố định">
                    {regularStaff.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        [{emp.code}] {emp.name} — {ROLE_LABELS[emp.role]}
                      </option>
                    ))}
                  </optgroup>
                  {onCallStaff.length > 0 && (
                    <optgroup label="Sổ Vãng lai (Kêu thêm khi thiếu người)">
                      {onCallStaff.map((emp) => (
                        <option key={emp.id} value={emp.id}>
                          [Vãng lai - {emp.code}] {emp.name} ({emp.phone || emp.specialty})
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Nhiệm vụ</label>
                <select
                  value={assignTask}
                  onChange={(e) => setAssignTask(e.target.value as WorkType)}
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="workshop">Lên kho Pick đồ</option>
                  <option value="setup">Đi tiệc (Setup)</option>
                  <option value="standby">Trực tiệc</option>
                  <option value="teardown">Dọn tiệc (Tháo dỡ)</option>
                </select>
              </div>
              <div className="sm:col-span-3">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Ghi chú giao việc
                </label>
                <input
                  type="text"
                  placeholder="VD: Pick xong trước 17h..."
                  value={assignNote}
                  onChange={(e) => setAssignNote(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="submit"
                  className="w-full py-1.5 px-3 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Giao việc
                </button>
              </div>
            </form>
          )}

          {assignments.length === 0 ? (
            <p className="text-xs text-slate-400 py-2">
              Chưa có nhân sự nào được phân công vào tiệc này.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {assignments.map((asg) => (
                <div
                  key={asg.id}
                  className="p-3 rounded border border-slate-200 bg-white flex items-start justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <span>{asg.employee_name}</span>
                      {asg.employee_role === 'freelancer' && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-300 text-[10px] font-medium">
                          Kêu thêm
                        </span>
                      )}
                    </div>
                    <div className="text-[#267396] font-medium mt-0.5">
                      {WORK_TYPE_LABELS[asg.assigned_task]}
                    </div>
                    {asg.shift_note && (
                      <div className="text-slate-500 mt-0.5">{asg.shift_note}</div>
                    )}
                    {asg.conflicting_event_name && (
                      <div className="mt-1 text-[11px] text-red-700 font-medium flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>Trùng giờ: {asg.conflicting_event_name}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {asg.employee_phone && (
                      <a
                        href={`tel:${asg.employee_phone}`}
                        title={`Gọi ${asg.employee_phone}`}
                        className="p-1.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600"
                      >
                        <Phone className="w-3.5 h-3.5" />
                      </a>
                    )}
                    {isPlannerUser && (
                      <button
                        onClick={() => handleRemoveAssignment(asg.id)}
                        title="Gỡ phân công"
                        className="p-1.5 rounded hover:bg-slate-100 text-slate-400 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Admin-only Payroll & Sub-Rentals Summary */}
        {isAdminUser && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white rounded-md border border-slate-200 p-5 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
                <h4 className="font-semibold text-sm text-slate-900">
                  Bảng công nhân sự của Show ({attendance.length} ca)
                </h4>
                <span className="text-xs font-semibold text-[#267396]">
                  Tổng cộng: {formatVND(totalLabor)}
                </span>
              </div>
              {attendance.length === 0 ? (
                <p className="text-xs text-slate-400">Chưa có ca chấm công nào.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {attendance.map((a) => (
                    <div key={a.id} className="py-2 flex items-center justify-between">
                      <div>
                        <div className="font-medium text-slate-900">
                          {a.employee_name} • {WORK_TYPE_LABELS[a.work_type]}
                        </div>
                        <div className="text-slate-500">
                          Ngày: {a.day_hours}h | Đêm: {a.night_hours}h
                          {a.expense_amount > 0 && ` | Chi hộ +${formatVND(a.expense_amount)}`}
                        </div>
                      </div>
                      <div className="font-semibold text-slate-900">{formatVND(a.total_pay)}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white rounded-md border border-slate-200 p-5 space-y-3">
              <div className="border-b border-slate-200 pb-2.5">
                <h4 className="font-semibold text-sm text-slate-900">
                  Đồ thuê ngoài của Show ({subRentals.length})
                </h4>
              </div>
              {subRentals.length === 0 ? (
                <p className="text-xs text-slate-400">Show này không có đồ thuê ngoài.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {subRentals.map((sr) => (
                    <div key={sr.id} className="py-2 flex items-center justify-between">
                      <div>
                        <div className="font-medium text-slate-900">
                          {sr.item_name} ({sr.quantity} {sr.unit})
                        </div>
                        <div className="text-slate-500">
                          NCC: {sr.vendor_name} • Hạn trả: {formatShortDateTime(sr.due_date)}
                        </div>
                      </div>
                      <div className="font-semibold text-slate-900">
                        {formatVND(sr.rental_cost)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* MODAL: COMBO TEMPLATES */}
        {templatesModalOpen && (
          <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
            <div className="bg-white rounded-md border border-slate-200 max-w-2xl w-full p-5 space-y-4 max-h-[85vh] flex flex-col shadow-lg">
              <div className="flex items-start justify-between border-b border-slate-200 pb-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    Áp dụng Mẫu Checklist / Combo Gói Trang Trí
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Chọn 1 gói mẫu để nạp nhanh toàn bộ đạo cụ và thùng đồ nghề kỹ thuật vào Tiệc
                  </p>
                </div>
                <button
                  onClick={() => setTemplatesModalOpen(false)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto space-y-3">
                {templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="p-4 rounded border border-slate-200 hover:border-[#267396] space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-sm text-slate-900">{tpl.name}</div>
                        <div className="text-xs text-slate-500">{tpl.description}</div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => handleApplyTemplate(tpl.id)}
                          className="px-3 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold cursor-pointer"
                        >
                          Áp dụng ({tpl.item_count} món)
                        </button>
                        <button
                          onClick={() => handleDeleteTemplate(tpl.id)}
                          className="p-1.5 rounded text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {tpl.items && tpl.items.length > 0 && (
                      <div className="text-[11px] text-slate-600 bg-slate-50 p-2.5 rounded border border-slate-100">
                        {tpl.items
                          .map((x) => `${x.item_name} (${x.default_qty} ${x.unit})`)
                          .join(' • ')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* MODAL: BULK CHECKLIST BUILDER FROM WAREHOUSE */}
        {bulkModalOpen && (
          <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
            <form
              onSubmit={handleSaveBulkChecklist}
              className="bg-white rounded-md border border-slate-200 max-w-3xl w-full p-5 space-y-4 max-h-[90vh] flex flex-col shadow-lg"
            >
              <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    Chọn vật dụng từ Kho đưa vào Checklist — {event.name}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Chọn khu vực trang trí rồi nhập số lượng cần mang đi cho các đạo cụ
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setBulkModalOpen(false)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Đưa vào Khu vực trong tiệc
                  </label>
                  <select
                    value={bulkTargetSection}
                    onChange={(e) => setBulkTargetSection(e.target.value)}
                    className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-[#267396]"
                  >
                    {CHECKLIST_SECTIONS.map((sec) => (
                      <option key={sec} value={sec}>
                        {sec}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Tìm tên / mã SKU
                  </label>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                    <input
                      type="text"
                      placeholder="Tìm khung, đèn, nến..."
                      value={bulkSearch}
                      onChange={(e) => setBulkSearch(e.target.value)}
                      className="w-full pl-8 pr-3 py-1.5 rounded border border-slate-300 text-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Lọc kệ kho
                  </label>
                  <select
                    value={bulkCat}
                    onChange={(e) => setBulkCat(e.target.value)}
                    className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="all">Tất cả nhóm kệ</option>
                    {categories.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-slate-200 border border-slate-200 rounded">
                {inventory
                  .filter((inv) => {
                    if (bulkCat !== 'all' && inv.category !== bulkCat) return false;
                    if (
                      bulkSearch &&
                      !inv.name.toLowerCase().includes(bulkSearch.toLowerCase()) &&
                      !inv.sku.toLowerCase().includes(bulkSearch.toLowerCase())
                    )
                      return false;
                    return true;
                  })
                  .map((inv) => {
                    const q = bulkDraftQtys[inv.id] || 0;
                    return (
                      <div
                        key={inv.id}
                        className={`p-3 flex items-center justify-between gap-3 text-xs ${
                          q > 0 ? 'bg-[#f0f7fa]/60' : 'bg-white'
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          {inv.image_url ? (
                            <img
                              src={inv.image_url}
                              alt={inv.name}
                              className="w-9 h-9 rounded border border-slate-200 object-cover shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded border border-slate-200 bg-slate-50 flex items-center justify-center text-[10px] font-mono text-slate-400 shrink-0">
                              {inv.sku.slice(0, 5)}
                            </div>
                          )}
                          <div>
                            <div className="font-semibold text-slate-900">{inv.name}</div>
                            <div className="text-slate-500 mt-0.5">
                              <span className="font-mono">{inv.sku}</span> • Kệ:{' '}
                              {inv.location || 'Kho'} • Tồn sẵn:{' '}
                              <strong className="text-slate-800">
                                {inv.in_warehouse_quantity} {inv.unit}
                              </strong>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setBulkDraftQtys({
                                ...bulkDraftQtys,
                                [inv.id]: Math.max(0, q - 1),
                              })
                            }
                            className="w-7 h-7 rounded border border-slate-300 bg-white hover:bg-slate-50 font-semibold cursor-pointer"
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min={0}
                            value={q}
                            onChange={(e) =>
                              setBulkDraftQtys({
                                ...bulkDraftQtys,
                                [inv.id]: Math.max(0, Number(e.target.value)),
                              })
                            }
                            className="w-14 text-center rounded border border-slate-300 py-1 font-semibold text-xs bg-white"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setBulkDraftQtys({
                                ...bulkDraftQtys,
                                [inv.id]: q + 1,
                              })
                            }
                            className="w-7 h-7 rounded bg-[#267396] hover:bg-[#1e5c79] text-white font-semibold cursor-pointer"
                          >
                            +
                          </button>
                          <span className="w-10 text-slate-500 pl-1">{inv.unit}</span>
                        </div>
                      </div>
                    );
                  })}
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-slate-200">
                <span className="text-xs font-medium text-[#267396]">
                  Đã chọn {Object.values(bulkDraftQtys).filter((x) => x > 0).length} hạng mục
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setBulkModalOpen(false)}
                    className="px-4 py-1.5 rounded border border-slate-300 bg-white text-xs font-medium text-slate-700 cursor-pointer"
                  >
                    Đóng
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold cursor-pointer"
                  >
                    Lưu vào Checklist Tiệc
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}

        {renderEventFormModal()}
      </div>
    );
  }

  // ---------------- VIEW 2: EVENTS LIST WITH FILTERS & SEARCH ----------------
  const filteredEvents = events.filter((ev) => {
    if (eventListFilter === 'active' && (ev.status === 'completed' || ev.status === 'cancelled')) {
      return false;
    }
    if (eventListFilter === 'checked_out' && ev.status !== 'checked_out') return false;
    if (eventListFilter === 'completed' && ev.status !== 'completed') return false;
    if (
      eventSearch &&
      !ev.name.toLowerCase().includes(eventSearch.toLowerCase()) &&
      !ev.venue.toLowerCase().includes(eventSearch.toLowerCase()) &&
      !ev.code.toLowerCase().includes(eventSearch.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex flex-wrap gap-5 text-sm">
          <button
            onClick={() => setEventListFilter('active')}
            className={`pb-1 font-medium border-b-2 cursor-pointer ${
              eventListFilter === 'active'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Đang & Sắp chạy (
            {events.filter((e) => e.status !== 'completed' && e.status !== 'cancelled').length})
          </button>
          <button
            onClick={() => setEventListFilter('checked_out')}
            className={`pb-1 font-medium border-b-2 cursor-pointer ${
              eventListFilter === 'checked_out'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Đang ở ngoài sảnh ({events.filter((e) => e.status === 'checked_out').length})
          </button>
          <button
            onClick={() => setEventListFilter('completed')}
            className={`pb-1 font-medium border-b-2 cursor-pointer ${
              eventListFilter === 'completed'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Đã hoàn thành ({events.filter((e) => e.status === 'completed').length})
          </button>
          <button
            onClick={() => setEventListFilter('all')}
            className={`pb-1 font-medium border-b-2 cursor-pointer ${
              eventListFilter === 'all'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Tất cả ({events.length})
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
            <input
              type="text"
              placeholder="Tìm tên tiệc, sảnh..."
              value={eventSearch}
              onChange={(e) => setEventSearch(e.target.value)}
              className="pl-8 pr-3 py-1.5 rounded border border-slate-300 bg-white text-xs w-44 sm:w-52"
            />
          </div>

          {isPlannerUser && (
            <button
              onClick={openCreateEvent}
              className="px-3.5 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Tạo Tiệc mới
            </button>
          )}
        </div>
      </div>

      {filteredEvents.length === 0 ? (
        <div className="bg-white rounded-md border border-slate-200 p-10 text-center text-slate-500 text-sm">
          Không có Tiệc nào trong mục này.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredEvents.map((ev) => {
            const totalDirectCost =
              Number(ev.labor_cost || 0) +
              Number(ev.consumable_cost || 0) +
              Number(ev.sub_rental_cost || 0) +
              Number(ev.damage_cost || 0);
            const pct =
              (ev.item_count || 0) > 0
                ? Math.round(((ev.picked_count || 0) / (ev.item_count || 1)) * 100)
                : 0;

            return (
              <div
                key={ev.id}
                onClick={() => setSelectedEventId(ev.id)}
                className="bg-white rounded-md border border-slate-200 hover:border-[#267396] p-4 transition cursor-pointer flex flex-col justify-between space-y-3.5"
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-mono text-slate-500">
                      {ev.code} • {EVENT_TYPE_LABELS[ev.event_type]}
                    </span>
                    <span
                      className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                        EVENT_STATUS_LABELS[ev.status].badge
                      }`}
                    >
                      {EVENT_STATUS_LABELS[ev.status].label}
                    </span>
                  </div>

                  <h3 className="text-sm font-semibold text-slate-900">{ev.name}</h3>

                  <div className="text-xs text-slate-600 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-[#267396] shrink-0" />
                      <span>{ev.venue}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>
                        Đi tiệc: <strong className="font-medium">{formatShortDateTime(ev.setup_start)}</strong> — Dọn:{' '}
                        <strong className="font-medium">{formatShortDateTime(ev.teardown_end)}</strong>
                      </span>
                    </div>
                  </div>

                  {/* Picking / Teardown Progress Bar on Card */}
                  <div className="space-y-1 pt-1">
                    <div className="flex justify-between text-[11px] font-medium">
                      <span className="text-slate-600">
                        {ev.status === 'checked_out'
                          ? `Kiểm đồ Dọn tiệc: ${ev.teardown_checked_count || 0}/${
                              ev.item_count || 0
                            } món`
                          : `Pick Checklist: ${ev.picked_count || 0}/${ev.item_count || 0} món`}
                      </span>
                      <span className="text-[#267396] font-semibold">{pct}%</span>
                    </div>
                    <div className="w-full h-1.5 rounded bg-slate-100 overflow-hidden">
                      <div className="h-full bg-[#267396]" style={{ width: `${pct}%` }} />
                    </div>
                  </div>

                  {!isPlannerUser && ev.my_assigned_task && (
                    <div className="p-2.5 rounded bg-[#f0f7fa] border border-[#267396]/25 text-xs text-slate-800">
                      <span className="font-semibold text-[#267396]">Nhiệm vụ:</span>{' '}
                      {WORK_TYPE_LABELS[ev.my_assigned_task as WorkType] || ev.my_assigned_task}
                      {ev.my_shift_note && ` — ${ev.my_shift_note}`}
                    </div>
                  )}

                  {isPlannerUser && (ev.conflict_count || 0) > 0 && (
                    <div className="p-2 rounded bg-slate-50 border-l-2 border-l-red-600 border border-slate-200 text-xs font-medium text-red-700 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      Đang thiếu / trùng lịch {ev.conflict_count} vật dụng
                    </div>
                  )}
                </div>

                <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="text-slate-500">
                    Nhân sự: <strong className="text-slate-800">{ev.assigned_count || 0} người</strong>
                  </div>

                  {isAdminUser ? (
                    <div className="font-medium text-slate-700">
                      Chi phí: <strong className="text-slate-900">{formatVND(totalDirectCost)}</strong>
                      {isDirectorUser && ev.contract_value > 0 && (
                        <span className="text-[#267396] ml-1.5">
                          (HĐ: {formatVND(ev.contract_value)})
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="font-semibold text-[#267396]">
                      {isPlannerUser ? 'Mở Checklist →' : 'Mở Pick đồ →'}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {renderEventFormModal()}
    </div>
  );
};
