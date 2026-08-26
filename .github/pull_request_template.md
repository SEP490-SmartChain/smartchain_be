## Làm gì

<!-- Mô tả ngắn thay đổi. Tiêu đề PR bắt buộc theo `type(scope): mô tả`. -->

## Vì sao

<!-- Vấn đề đang giải quyết hoặc issue liên quan. -->

## Tự soát

- [ ] Tên nhánh đúng `<type>/<ticket>-<slug>` hoặc `<type>/<slug>`
- [ ] Tiêu đề PR theo `type(scope): mô tả`, ví dụ `fix(api): validate webhook signature`
- [ ] Đã chạy `npm run check:local`
- [ ] Có sửa Prisma schema thì đã generate client và kiểm tra migration
- [ ] Có thêm biến môi trường thì đã cập nhật `.env.example`
- [ ] Không commit secret hoặc file `.env`

## Ảnh hưởng deploy

- [ ] Không có gì đặc biệt
- [ ] Có thay đổi cần thao tác thủ công (mô tả bên dưới)
