# LAST CARD — game bài màu online cho 8 người

## Cách mời mọi người vào chơi

Cài lần đầu: `npm install`

### 1. Chung Wi-Fi (nhanh nhất)
```bash
npm start
```
Tạo phòng → trong phòng chờ có **mã QR**. Bạn bè mở camera điện thoại quét là vào thẳng phòng.
(Terminal cũng in sẵn link + mã QR.) Nếu máy khác không vào được, mở cổng 3000 trên tường lửa.

### 2. Bạn bè ở xa, qua Internet (một lệnh, không cần tài khoản)
```bash
npm run share
```
Đợi vài giây sẽ có link dạng `https://xxxx.lhr.life` kèm mã QR. Mã QR và nút "Sao chép link" trong phòng chờ
cũng tự đổi sang link này. Dùng dịch vụ miễn phí localhost.run qua `ssh` (có sẵn trên Windows 10+, macOS, Linux).
Link miễn phí có thể đổi sau một thời gian; khi đó script tự nối lại và in link mới.

### 3. Link cố định 24/7
Đưa thư mục lên GitHub rồi deploy lên Render / Railway / Fly.io (Web Service, build `npm install`, start `npm start`).

## Tính năng
- Tạo phòng (mã 4 chữ, link mời), vào phòng bằng mã, danh sách phòng công khai
- Tối đa 8 người, chủ phòng thêm/xoá bot, mời người ra
- Chơi với bot (1–7 bot)
- Luật tuỳ chỉnh: số lá ban đầu, thời gian mỗi lượt, cộng dồn +2/+4, bốc tới khi đánh được, chặn ngang, luật 7-0
- Hô **LAST CARD!** khi còn 1–2 lá; quên hô thì người khác bấm **Bắt lỗi!** → phạt 2 lá
- Tải lại trang / rớt mạng vẫn vào lại đúng ván (bot đánh hộ trong lúc mất kết nối)
- Chat, biểu cảm, âm thanh, tính điểm qua nhiều ván
- Phím tắt: `Space`/`D` bốc bài, `L` hô, `P` bỏ lượt

## Cấu trúc
- `server.js` — HTTP + Socket.io, quản lý phòng và người chơi
- `game.js` — toàn bộ luật chơi và bot
- `public/` — giao diện (HTML/CSS/JS thuần)
