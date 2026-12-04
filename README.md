# KG Wedding & Event Decor — Phần Mềm Chấm Công & Quản Lý Kho Vật Dụng (Có Phân Quyền RBAC)

Ứng dụng Web (tối ưu cho cả **Điện thoại di động** và **Máy tính**) thiết kế riêng cho công ty **Trang trí Tiệc cưới & Sự kiện**.

## Phân quyền Bảo mật (RBAC) 4 cấp độ

1. **Giám đốc (`director`) — Tài khoản mẫu: `GD01` | Mã PIN: `9999`**
   - Toàn quyền hệ thống: Xem **Doanh thu Hợp đồng** & biên lợi nhuận từng Show, Tổng quỹ lương, Cấu hình khung giờ Ngày/Đêm & Đơn giá chuẩn, Cấp tài khoản/đổi PIN và Quản trị dữ liệu.
2. **Quản lý Điều phối / Kho (`manager`) — Tài khoản mẫu: `FT01` (hoặc `QL01`) | Mã PIN: `1234`**
   - Quản lý lịch Show/Tiệc, **Phân công nhân sự vào từng Tiệc**, lên Packing List, Xuất – Thu hồi kho, Quản lý Kho & Đồ thuê ngoài, Duyệt chấm công & Xuất bảng lương Excel *(ẩn doanh thu hợp đồng khách hàng)*.
3. **Đội trưởng (`leader`) — Tài khoản mẫu: `PT01` | Mã PIN: `1234`**
   - Chấm công cá nhân + **Chấm công nhóm** cho các Tiệc mình được phân công phụ trách; xem Checklist và bấm **Xuất kho / Thu hồi kho** cho tiệc được giao *(không xem được lương người khác hay kho tổng)*.
4. **Nhân viên Part-time / Thời vụ (`parttime`, `freelancer`) — Tài khoản mẫu: `PT03`, `PT02`, `PT04` | Mã PIN: `1234`**
   - **Chỉ được Chấm công Vào/Ra cho chính mình** và xem lịch sử giờ công/lương của riêng bản thân.
   - **Chỉ được xem các Tiệc mà Quản lý đã phân công tên mình vào** và bấm tick kiểm soạn **Checklist vật dụng của đúng tiệc đó** (ẩn hoàn toàn giá tiền, kho tổng, lương người khác và các tiệc không liên quan).

---

## Cách khởi chạy phần mềm

```bash
npm run dev
```

- **Trên máy tính:** http://localhost:5173
- **Trên điện thoại nhân viên (cùng mạng Wi-Fi):** Mở địa chỉ `Network: http://192.168.x.x:5173` hiện trên Terminal.
