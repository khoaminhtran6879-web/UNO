#!/usr/bin/env bash
# Bấm đúp (hoặc chạy trong terminal) để mở server LAST CARD: localhost + link Internet
cd "$(dirname "$0")" || exit 1
if pgrep -f "^node share.js$" >/dev/null; then
  echo "Server đang chạy rồi. Xem link trong terminal đang mở, hoặc tắt nó trước (Ctrl+C)."
  read -r -p "Nhấn Enter để đóng..." _
  exit 0
fi
npm run share
read -r -p "Server đã dừng. Nhấn Enter để đóng..." _
