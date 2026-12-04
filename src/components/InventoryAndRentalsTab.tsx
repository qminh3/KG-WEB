import React, { useState } from 'react';
import { Edit3, ImagePlus, Plus, Search, Trash2, X } from 'lucide-react';
import { DecorEvent, InventoryItem, InventoryItemType, SubRental } from '../types';
import { apiFetch } from '../api';
import {
  compressImageFileToDataUrl,
  formatShortDateTime,
  formatVND,
} from '../utils/format';

interface Props {
  inventory: InventoryItem[];
  subRentals: SubRental[];
  events: DecorEvent[];
  initialSubTab?: 'reusable' | 'consumable' | 'broken' | 'rentals';
  onRefresh: () => void;
}

export const InventoryAndRentalsTab: React.FC<Props> = ({
  inventory,
  subRentals,
  events,
  initialSubTab = 'reusable',
  onRefresh,
}) => {
  const [subTab, setSubTab] = useState<'reusable' | 'consumable' | 'broken' | 'rentals'>(
    initialSubTab
  );
  const [search, setSearch] = useState('');

  const [invModalOpen, setInvModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<Partial<InventoryItem> | null>(null);

  // Clean inline quantity modal (replaces window.prompt!)
  const [qtyActionModal, setQtyActionModal] = useState<{
    item: InventoryItem;
    mode: 'restock' | 'repair';
    qty: number;
  } | null>(null);

  const [rentalModalOpen, setRentalModalOpen] = useState(false);
  const [editingRental, setEditingRental] = useState<Partial<SubRental> | null>(null);

  const reusableItems = inventory.filter(
    (i) =>
      i.item_type === 'reusable' &&
      (i.name.toLowerCase().includes(search.toLowerCase()) ||
        i.sku.toLowerCase().includes(search.toLowerCase()) ||
        i.category.toLowerCase().includes(search.toLowerCase()))
  );

  const consumableItems = inventory.filter(
    (i) =>
      i.item_type === 'consumable' &&
      (i.name.toLowerCase().includes(search.toLowerCase()) ||
        i.sku.toLowerCase().includes(search.toLowerCase()))
  );

  const brokenItems = inventory.filter((i) => i.broken_quantity > 0);
  const unreturnedRentalsCount = subRentals.filter((r) => r.status !== 'returned').length;
  const lowStockCount = inventory.filter(
    (i) => i.item_type === 'consumable' && (i.in_warehouse_quantity ?? 0) <= i.min_stock
  ).length;

  const openNewItem = (type: InventoryItemType) => {
    setEditingItem({
      sku: '',
      name: '',
      item_type: type,
      category: type === 'reusable' ? 'Khung & Sân khấu' : 'Vật tư tiêu hao',
      unit: type === 'reusable' ? 'Cái' : 'Thùng',
      total_quantity: 10,
      broken_quantity: 0,
      min_stock: 2,
      unit_cost: 0,
      location: '',
      image_url: '',
      note: '',
    });
    setInvModalOpen(true);
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem?.name) return;
    if (editingItem.id) {
      await apiFetch(`/api/inventory/${editingItem.id}`, {
        method: 'PUT',
        body: JSON.stringify(editingItem),
      });
    } else {
      await apiFetch('/api/inventory', {
        method: 'POST',
        body: JSON.stringify(editingItem),
      });
    }
    setInvModalOpen(false);
    setEditingItem(null);
    onRefresh();
  };

  const handleImageFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !editingItem) return;
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 220);
      setEditingItem({ ...editingItem, image_url: dataUrl });
    } catch {
      // ignore
    }
    e.target.value = '';
  };

  const handleSubmitQtyAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qtyActionModal || qtyActionModal.qty <= 0) return;
    if (qtyActionModal.mode === 'restock') {
      await apiFetch(`/api/inventory/${qtyActionModal.item.id}/restock`, {
        method: 'POST',
        body: JSON.stringify({ add_quantity: qtyActionModal.qty }),
      });
    } else {
      await apiFetch(`/api/inventory/${qtyActionModal.item.id}/repair`, {
        method: 'POST',
        body: JSON.stringify({ repair_quantity: qtyActionModal.qty }),
      });
    }
    setQtyActionModal(null);
    onRefresh();
  };

  const handleDeleteItem = async (id: number) => {
    await apiFetch(`/api/inventory/${id}`, { method: 'DELETE' });
    onRefresh();
  };

  const openNewRental = () => {
    const today = new Date().toISOString().slice(0, 10);
    setEditingRental({
      event_id: events[0]?.id || null,
      item_name: '',
      vendor_name: '',
      vendor_phone: '',
      quantity: 1,
      unit: 'Cái',
      rental_cost: 0,
      deposit_amount: 0,
      pickup_date: `${today}T14:00`,
      due_date: `${today}T17:00`,
      status: 'booked',
      note: '',
    });
    setRentalModalOpen(true);
  };

  const handleSaveRental = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRental?.item_name || !editingRental?.vendor_name) return;
    if (editingRental.id) {
      await apiFetch(`/api/sub-rentals/${editingRental.id}`, {
        method: 'PUT',
        body: JSON.stringify(editingRental),
      });
    } else {
      await apiFetch('/api/sub-rentals', {
        method: 'POST',
        body: JSON.stringify(editingRental),
      });
    }
    setRentalModalOpen(false);
    setEditingRental(null);
    onRefresh();
  };

  const handleMarkRentalReturned = async (id: number) => {
    await apiFetch(`/api/sub-rentals/${id}/mark-returned`, { method: 'POST' });
    onRefresh();
  };

  return (
    <div className="space-y-5">
      {/* Minimalist Underline Sub-tabs */}
      <div className="border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-6 text-sm">
          <button
            onClick={() => setSubTab('reusable')}
            className={`pb-2.5 font-medium border-b-2 -mb-px cursor-pointer ${
              subTab === 'reusable'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Đạo cụ tái sử dụng ({inventory.filter((i) => i.item_type === 'reusable').length})
          </button>

          <button
            onClick={() => setSubTab('consumable')}
            className={`pb-2.5 font-medium border-b-2 -mb-px cursor-pointer ${
              subTab === 'consumable'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Vật tư tiêu hao {lowStockCount > 0 && `(${lowStockCount} sắp hết)`}
          </button>

          <button
            onClick={() => setSubTab('broken')}
            className={`pb-2.5 font-medium border-b-2 -mb-px cursor-pointer ${
              subTab === 'broken'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Đồ hỏng chờ sửa ({brokenItems.reduce((s, x) => s + x.broken_quantity, 0)})
          </button>

          <button
            onClick={() => setSubTab('rentals')}
            className={`pb-2.5 font-medium border-b-2 -mb-px cursor-pointer ${
              subTab === 'rentals'
                ? 'border-[#267396] text-[#267396]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Đồ thuê ngoài ({unreturnedRentalsCount})
          </button>
        </div>

        {(subTab === 'reusable' || subTab === 'consumable') && (
          <div className="mb-2 flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              <input
                type="text"
                placeholder="Tìm mã, tên đồ..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8 pr-3 py-1.5 rounded border border-slate-300 bg-white text-xs w-44 sm:w-56"
              />
            </div>
            <button
              onClick={() => openNewItem(subTab === 'reusable' ? 'reusable' : 'consumable')}
              className="px-3 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Thêm mới
            </button>
          </div>
        )}

        {subTab === 'rentals' && (
          <button
            onClick={openNewRental}
            className="mb-2 px-3.5 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Ghi nhận đồ thuê ngoài
          </button>
        )}
      </div>

      {/* TAB 1: REUSABLE PROPS */}
      {subTab === 'reusable' && (
        <div className="bg-white rounded-md border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2.5 px-3 font-medium">Ảnh / Mã</th>
                  <th className="py-2.5 px-3 font-medium">Tên đạo cụ & Kệ kho</th>
                  <th className="py-2.5 px-3 font-medium text-center">Tổng SL</th>
                  <th className="py-2.5 px-3 font-medium text-center">Sẵn trong kho</th>
                  <th className="py-2.5 px-3 font-medium text-center">Đang đi tiệc</th>
                  <th className="py-2.5 px-3 font-medium text-center">Hỏng</th>
                  <th className="py-2.5 px-3 font-medium text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {reusableItems.map((it) => (
                  <tr key={it.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-2">
                        {it.image_url ? (
                          <img
                            src={it.image_url}
                            alt={it.name}
                            className="w-9 h-9 rounded border border-slate-200 object-cover bg-slate-50 shrink-0"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded border border-slate-200 bg-slate-50 flex items-center justify-center text-[10px] font-mono text-slate-400 shrink-0">
                            Ảnh
                          </div>
                        )}
                        <span className="font-mono font-semibold text-slate-700">{it.sku}</span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{it.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {it.category} • Kệ: <span className="text-[#267396]">{it.location || '—'}</span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      {it.total_quantity} {it.unit}
                    </td>
                    <td className="py-2.5 px-3 text-center font-semibold text-[#267396]">
                      {it.in_warehouse_quantity} {it.unit}
                    </td>
                    <td className="py-2.5 px-3 text-center text-slate-600">
                      {it.checked_out_quantity || 0}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      {it.broken_quantity > 0 ? (
                        <span className="font-semibold text-red-700">{it.broken_quantity}</span>
                      ) : (
                        <span className="text-slate-300">0</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          onClick={() => {
                            setEditingItem({ ...it });
                            setInvModalOpen(true);
                          }}
                          className="p-1.5 rounded hover:bg-slate-100 text-slate-600 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleDeleteItem(it.id)}
                          className="p-1.5 rounded hover:bg-slate-100 text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: CONSUMABLES */}
      {subTab === 'consumable' && (
        <div className="bg-white rounded-md border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2.5 px-3 font-medium">Ảnh / Mã</th>
                  <th className="py-2.5 px-3 font-medium">Vật tư tiêu hao</th>
                  <th className="py-2.5 px-3 font-medium text-center">Tồn hiện tại</th>
                  <th className="py-2.5 px-3 font-medium text-center">Mức báo động</th>
                  <th className="py-2.5 px-3 font-medium text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {consumableItems.map((it) => {
                  const isLow = (it.in_warehouse_quantity ?? 0) <= it.min_stock;
                  return (
                    <tr key={it.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-2">
                          {it.image_url ? (
                            <img
                              src={it.image_url}
                              alt={it.name}
                              className="w-9 h-9 rounded border border-slate-200 object-cover bg-slate-50 shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded border border-slate-200 bg-slate-50 flex items-center justify-center text-[10px] font-mono text-slate-400 shrink-0">
                              Ảnh
                            </div>
                          )}
                          <span className="font-mono font-semibold text-slate-700">{it.sku}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-900">{it.name}</div>
                        <div className="text-[11px] text-slate-500">Kệ: {it.location || '—'}</div>
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <span
                          className={`font-semibold ${
                            isLow ? 'text-red-700' : 'text-slate-900'
                          }`}
                        >
                          {it.in_warehouse_quantity} {it.unit}
                        </span>
                        {isLow && (
                          <span className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-100 border border-red-300 text-red-700 text-[10px]">
                            Sắp hết
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center text-slate-500">
                        {it.min_stock} {it.unit}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() =>
                              setQtyActionModal({ item: it, mode: 'restock', qty: 5 })
                            }
                            className="px-2.5 py-1 rounded bg-[#f0f7fa] hover:bg-[#e1eff5] text-[#267396] font-semibold cursor-pointer"
                          >
                            + Nhập thêm
                          </button>
                          <button
                            onClick={() => {
                              setEditingItem({ ...it });
                              setInvModalOpen(true);
                            }}
                            className="p-1.5 rounded hover:bg-slate-100 text-slate-600 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: BROKEN PROPS */}
      {subTab === 'broken' && (
        <div className="bg-white rounded-md border border-slate-200 overflow-hidden">
          {brokenItems.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              Không có đạo cụ nào đang hỏng chờ sửa.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {brokenItems.map((it) => (
                <div
                  key={it.id}
                  className="p-4 flex flex-wrap items-center justify-between gap-3"
                >
                  <div>
                    <div className="font-semibold text-slate-900">
                      [{it.sku}] {it.name}
                    </div>
                    <div className="text-slate-500 mt-0.5">
                      Đang hỏng chờ sửa:{' '}
                      <strong className="text-red-700">
                        {it.broken_quantity} {it.unit}
                      </strong>{' '}
                      • Ghi chú: {it.note || '—'}
                    </div>
                  </div>
                  <button
                    onClick={() =>
                      setQtyActionModal({
                        item: it,
                        mode: 'repair',
                        qty: it.broken_quantity,
                      })
                    }
                    className="px-3 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white font-semibold cursor-pointer"
                  >
                    Xác nhận đã sửa xong
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: SUB-RENTALS */}
      {subTab === 'rentals' && (
        <div className="bg-white rounded-md border border-slate-200 overflow-hidden">
          {subRentals.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              Chưa có mục thuê ngoài nào.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Đồ thuê & Show</th>
                    <th className="py-2.5 px-3 font-medium">Nhà cung cấp</th>
                    <th className="py-2.5 px-3 font-medium">Hạn trả đồ</th>
                    <th className="py-2.5 px-3 font-medium text-right">Phí thuê / Tiền cọc</th>
                    <th className="py-2.5 px-3 font-medium text-right">Trạng thái</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {subRentals.map((sr) => (
                    <tr key={sr.id}>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-900">
                          {sr.item_name} ({sr.quantity} {sr.unit})
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {sr.event_name || 'Thuê chung'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-slate-800">{sr.vendor_name}</div>
                        <div className="text-[11px] text-[#267396]">{sr.vendor_phone}</div>
                      </td>
                      <td className="py-2.5 px-3 text-slate-700">
                        {formatShortDateTime(sr.due_date)}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="font-semibold">{formatVND(sr.rental_cost)}</div>
                        <div className="text-[11px] text-slate-500">
                          Cọc: {formatVND(sr.deposit_amount)}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        {sr.status === 'returned' ? (
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-500 border border-slate-200">
                            Đã trả NCC
                          </span>
                        ) : (
                          <button
                            onClick={() => handleMarkRentalReturned(sr.id)}
                            className="px-2.5 py-1 rounded bg-[#267396] text-white font-semibold cursor-pointer"
                          >
                            Đánh dấu Đã trả
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* CLEAN QUANTITY MODAL (RESTOCK / REPAIR — NO BROWSER PROMPT!) */}
      {qtyActionModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitQtyAction}
            className="bg-white rounded-md border border-slate-200 max-w-sm w-full p-5 space-y-4 shadow-lg"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h3 className="text-sm font-semibold text-slate-900">
                {qtyActionModal.mode === 'restock'
                  ? 'Nhập thêm vật tư vào kho'
                  : 'Xác nhận đạo cụ đã sửa xong'}
              </h3>
              <button
                type="button"
                onClick={() => setQtyActionModal(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs text-slate-600">
              Vật dụng: <strong className="text-slate-900">{qtyActionModal.item.name}</strong>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Số lượng ({qtyActionModal.item.unit})
              </label>
              <input
                type="number"
                min={1}
                max={
                  qtyActionModal.mode === 'repair'
                    ? qtyActionModal.item.broken_quantity
                    : undefined
                }
                autoFocus
                value={qtyActionModal.qty}
                onChange={(e) =>
                  setQtyActionModal({ ...qtyActionModal, qty: Number(e.target.value) })
                }
                className="w-full rounded border border-slate-300 px-3 py-2 text-sm font-semibold focus:outline-none focus:border-[#267396]"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setQtyActionModal(null)}
                className="px-3.5 py-1.5 rounded border border-slate-300 text-xs font-medium cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold cursor-pointer"
              >
                Xác nhận
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL ADD / EDIT INVENTORY ITEM WITH PHOTO UPLOAD */}
      {invModalOpen && editingItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveItem}
            className="bg-white rounded-md border border-slate-200 max-w-lg w-full p-5 space-y-4 shadow-lg max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">
                {editingItem.id ? 'Cập nhật vật dụng Kho' : 'Thêm vật dụng mới vào Kho'}
              </h3>
              <button
                type="button"
                onClick={() => setInvModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Thumbnail Photo Uploader for Easy Picking */}
            <div className="flex items-center gap-3 p-3 rounded bg-slate-50 border border-slate-200">
              {editingItem.image_url ? (
                <img
                  src={editingItem.image_url}
                  alt="Preview"
                  className="w-14 h-14 rounded border border-slate-300 object-cover bg-white shrink-0"
                />
              ) : (
                <div className="w-14 h-14 rounded border border-dashed border-slate-300 bg-white flex items-center justify-center text-[11px] text-slate-400 shrink-0">
                  Chưa có ảnh
                </div>
              )}

              <div className="space-y-1.5 flex-1">
                <div className="text-xs font-medium text-slate-700">
                  Ảnh nhận diện đạo cụ (giúp Part-time không pick nhầm)
                </div>
                <div className="flex items-center gap-2">
                  <label className="px-2.5 py-1 rounded border border-[#267396] bg-white hover:bg-[#f0f7fa] text-[#267396] text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer">
                    <ImagePlus className="w-3.5 h-3.5" />
                    <span>Chọn / Chụp ảnh</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleImageFileSelect}
                      className="hidden"
                    />
                  </label>
                  {editingItem.image_url && (
                    <button
                      type="button"
                      onClick={() => setEditingItem({ ...editingItem, image_url: '' })}
                      className="text-xs text-slate-500 hover:text-red-600 cursor-pointer"
                    >
                      Xóa ảnh
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Mã SKU</label>
                <input
                  type="text"
                  placeholder="Tự tạo nếu trống"
                  value={editingItem.sku || ''}
                  onChange={(e) => setEditingItem({ ...editingItem, sku: e.target.value })}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs font-mono"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Tên vật dụng *
                </label>
                <input
                  type="text"
                  required
                  value={editingItem.name || ''}
                  onChange={(e) => setEditingItem({ ...editingItem, name: e.target.value })}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nhóm kệ</label>
                <input
                  type="text"
                  value={editingItem.category || ''}
                  onChange={(e) => setEditingItem({ ...editingItem, category: e.target.value })}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">ĐVT</label>
                <input
                  type="text"
                  value={editingItem.unit || 'Cái'}
                  onChange={(e) => setEditingItem({ ...editingItem, unit: e.target.value })}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Vị trí kệ kho
                </label>
                <input
                  type="text"
                  placeholder="VD: Kệ B2"
                  value={editingItem.location || ''}
                  onChange={(e) => setEditingItem({ ...editingItem, location: e.target.value })}
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Tổng SL</label>
                <input
                  type="number"
                  min={0}
                  value={editingItem.total_quantity ?? 0}
                  onChange={(e) =>
                    setEditingItem({ ...editingItem, total_quantity: Number(e.target.value) })
                  }
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs font-semibold"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Mức báo hết
                </label>
                <input
                  type="number"
                  min={0}
                  value={editingItem.min_stock ?? 2}
                  onChange={(e) =>
                    setEditingItem({ ...editingItem, min_stock: Number(e.target.value) })
                  }
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Giá vốn (VNĐ)
                </label>
                <input
                  type="number"
                  step={10000}
                  value={editingItem.unit_cost ?? 0}
                  onChange={(e) =>
                    setEditingItem({ ...editingItem, unit_cost: Number(e.target.value) })
                  }
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setInvModalOpen(false)}
                className="px-3.5 py-1.5 rounded border border-slate-300 text-xs font-medium cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold cursor-pointer"
              >
                Lưu vật dụng
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL SUB-RENTAL */}
      {rentalModalOpen && editingRental && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveRental}
            className="bg-white rounded-md border border-slate-200 max-w-lg w-full p-5 space-y-4 shadow-lg"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-semibold text-slate-900">Ghi nhận đồ thuê ngoài</h3>
              <button
                type="button"
                onClick={() => setRentalModalOpen(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Tên đồ thuê *
                </label>
                <input
                  type="text"
                  required
                  value={editingRental.item_name || ''}
                  onChange={(e) =>
                    setEditingRental({ ...editingRental, item_name: e.target.value })
                  }
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Phục vụ Tiệc
                </label>
                <select
                  value={editingRental.event_id || ''}
                  onChange={(e) =>
                    setEditingRental({
                      ...editingRental,
                      event_id: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-xs"
                >
                  <option value="">-- Không gắn tiệc --</option>
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Nhà cung cấp *
                </label>
                <input
                  type="text"
                  required
                  value={editingRental.vendor_name || ''}
                  onChange={(e) =>
                    setEditingRental({ ...editingRental, vendor_name: e.target.value })
                  }
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">SĐT NCC</label>
                <input
                  type="text"
                  value={editingRental.vendor_phone || ''}
                  onChange={(e) =>
                    setEditingRental({ ...editingRental, vendor_phone: e.target.value })
                  }
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Số lượng</label>
                <input
                  type="number"
                  min={1}
                  value={editingRental.quantity ?? 1}
                  onChange={(e) =>
                    setEditingRental({ ...editingRental, quantity: Number(e.target.value) })
                  }
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Phí thuê</label>
                <input
                  type="number"
                  step={50000}
                  value={editingRental.rental_cost ?? 0}
                  onChange={(e) =>
                    setEditingRental({ ...editingRental, rental_cost: Number(e.target.value) })
                  }
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Tiền cọc</label>
                <input
                  type="number"
                  step={100000}
                  value={editingRental.deposit_amount ?? 0}
                  onChange={(e) =>
                    setEditingRental({ ...editingRental, deposit_amount: Number(e.target.value) })
                  }
                  className="w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Ngày lấy</label>
                <input
                  type="datetime-local"
                  value={(editingRental.pickup_date || '').slice(0, 16)}
                  onChange={(e) =>
                    setEditingRental({ ...editingRental, pickup_date: e.target.value })
                  }
                  className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Hạn trả *</label>
                <input
                  type="datetime-local"
                  required
                  value={(editingRental.due_date || '').slice(0, 16)}
                  onChange={(e) =>
                    setEditingRental({ ...editingRental, due_date: e.target.value })
                  }
                  className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setRentalModalOpen(false)}
                className="px-3.5 py-1.5 rounded border border-slate-300 text-xs font-medium cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded bg-[#267396] hover:bg-[#1e5c79] text-white text-xs font-semibold cursor-pointer"
              >
                Lưu đồ thuê
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
