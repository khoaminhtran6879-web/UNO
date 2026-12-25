const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const qrcode = require('qrcode-generator');
const { Server } = require('socket.io');
const { Room, GameError } = require('./game');

const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

// Địa chỉ để bạn bè vào: link công khai (npm run share) hoặc IP mạng LAN
let publicUrl = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '';
function lanUrl() {
  if (process.env.RENDER) return '';
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254')) return `http://${a.address}:${PORT}`;
    }
  }
  return '';
}
function terminalQR(text) {
  const q = qrcode(0, 'L'); q.addData(text); q.make();
  return q.createASCII(1, 1).split('\n').map((l) => '   ' + l).join('\n');
}
function setPublicUrl(url) {
  publicUrl = url || '';
  if (publicUrl) {
    console.log(`\n🌍 Link chơi qua Internet: ${publicUrl}\n   Gửi link này (hoặc cho quét mã) để bạn bè vào:\n`);
    console.log(terminalQR(publicUrl));
  }
}
const QR_LIB = path.join(path.dirname(require.resolve('qrcode-generator')), 'qrcode.js');

const server = http.createServer((req, res) => {
  let url;
  try { url = decodeURIComponent((req.url || '/').split('?')[0]); } catch { url = '/'; }
  if (url === '/info') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ publicUrl, lanUrl: lanUrl() }));
  }
  if (url.startsWith('/avatar/')) {
    const a = avatars.get((/^\/avatar\/([a-f0-9]{16})$/.exec(url) || [])[1]);
    if (!a) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': a.type, 'Cache-Control': 'public, max-age=86400' });
    return res.end(a.buf);
  }
  if (url.startsWith('/meme/')) {
    const m = /^\/meme\/([a-f0-9]{16})\.gif$/.exec(url);
    const meme = m && memes.get(m[1]);
    if (!meme) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/gif', 'Cache-Control': 'public, max-age=86400' });
    return res.end(meme);
  }
  if (url === '/vendor/qrcode.js') {
    return fs.readFile(QR_LIB, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': MIME['.js'] }); res.end(data);
    });
  }
  if (url === '/') url = '/index.html';
  const file = path.normalize(path.join(PUB, url));
  if (!file.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const io = new Server(server);
const rooms = new Map(); // code -> Room
// GIF meme do người chơi tải lên: giữ trong bộ nhớ, tối đa MEME_KEEP cái gần nhất
const memes = new Map(); // id -> Buffer
const memeOrder = [];
const MEME_KEEP = 40, MEME_MAX_BYTES = 600 * 1024;
// Ảnh đại diện: lưu riêng, trạng thái game chỉ mang đường dẫn ngắn (tránh gửi lại ảnh base64 mỗi lần cập nhật)
const avatars = new Map(); // id -> { buf, type }
function setUserAvatar(u, url) {
  if (u.avatarId) avatars.delete(u.avatarId);
  u.avatarId = url ? url.slice('/avatar/'.length) : null;
  u.avatar = url;
  const r = rooms.get(u.room), p = r && r.player(u.pid);
  if (p) { p.avatar = url; r.update(); }
}
const isMemeEmote = (e) => typeof e === 'string' && /^meme:[a-f0-9]{16}$/.test(e) && memes.has(e.slice(5));
const users = new Map(); // pid -> { pid, name, socket, room, leaveTimer }

const hooks = {
  update(room) {
    for (const p of room.players) {
      const u = users.get(p.id);
      if (u && u.socket && u.room === room.code) u.socket.emit('state', room.view(p.id));
    }
  },
  fx(room, f) { io.to(room.code).emit('fx', f); },
};

const AVATAR_MAX = 100 * 1024 * 1.4; // base64 ~ 4/3 kích thước file
const cleanName = (n) => String(n || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 50);

function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c;
  do { c = Array.from({ length: 4 }, () => A[crypto.randomInt(A.length)]).join(''); } while (rooms.has(c));
  return c;
}

function leaveRoom(user) {
  const room = rooms.get(user.room);
  user.room = null;
  clearTimeout(user.leaveTimer);
  if (user.socket) { user.socket.leave(room ? room.code : ''); user.socket.emit('state', null); }
  if (!room) return;
  room.removePlayer(user.pid);
  if (!room.humans().length) { room.destroy(); rooms.delete(room.code); }
}

io.on('connection', (socket) => {
  let user = null;
  const on = (ev, fn) => socket.on(ev, (...args) => {
    try {
      if (ev !== 'hello' && !user) throw new GameError('Đang kết nối lại…');
      fn(...args);
    } catch (e) {
      if (!(e instanceof GameError)) console.error(e);
      socket.emit('toast', { type: 'error', text: e instanceof GameError ? e.message : 'Có lỗi xảy ra' });
    }
  });
  const room = () => { const r = rooms.get(user.room); if (!r) throw new GameError('Bạn chưa ở trong phòng'); return r; };
  const hostRoom = () => { const r = room(); if (r.hostId !== user.pid) throw new GameError('Chỉ chủ phòng mới làm được'); return r; };

  on('hello', ({ pid, name } = {}) => {
    if (typeof pid !== 'string' || !/^[\w-]{8,64}$/.test(pid)) pid = crypto.randomUUID();
    user = users.get(pid);
    if (user) {
      if (user.socket && user.socket !== socket) { user.socket.emit('kicked', 'Bạn vừa mở game ở một tab khác'); user.socket.disconnect(true); }
    } else {
      user = { pid, name: '', avatar: '', socket: null, room: null, leaveTimer: null };
      users.set(pid, user);
    }
    user.socket = socket;
    user.name = cleanName(name) || user.name || 'Người chơi';
    clearTimeout(user.leaveTimer);
    socket.emit('welcome', { pid });
    const r = rooms.get(user.room);
    if (r && r.player(pid)) { socket.join(r.code); r.setConnected(pid, true); }
    else { user.room = null; socket.emit('state', null); }
  });

  on('setName', (name) => {
    const n = cleanName(name); if (!n) return;
    user.name = n;
    const r = rooms.get(user.room), p = r && r.player(user.pid);
    if (p) { p.name = n; r.update(); }
  });

  // Ảnh đại diện: client tự cắt vuông và nén nhỏ (96px JPEG/PNG/WebP), server chỉ nhận đúng định dạng đó
  on('setAvatar', (data) => {
    if (data === '') return setUserAvatar(user, '');
    const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(data || ''));
    if (!m || m[2].length > AVATAR_MAX) throw new GameError('Ảnh không hợp lệ hoặc quá lớn (tối đa 100KB)');
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > 100 * 1024) throw new GameError('Ảnh quá lớn (tối đa 100KB)');
    const id = crypto.randomBytes(8).toString('hex');
    avatars.set(id, { buf, type: 'image/' + m[1] });
    setUserAvatar(user, '/avatar/' + id);
  });

  on('listRooms', () => {
    socket.emit('rooms', [...rooms.values()].filter((r) => r.isPublic).map((r) => r.summary()).slice(0, 40));
  });

  on('createRoom', ({ isPublic, bots } = {}) => {
    if (user.room) leaveRoom(user);
    const code = newCode();
    const r = new Room({ code, name: `Phòng của ${user.name}`, hostId: user.pid, isPublic }, hooks);
    rooms.set(code, r);
    user.room = code; socket.join(code);
    r.addPlayer({ id: user.pid, name: user.name, avatar: user.avatar });
    const nb = Math.min(7, Math.max(0, parseInt(bots, 10) || 0));
    for (let i = 0; i < nb; i++) r.addBot();
  });

  on('joinRoom', (code) => {
    code = String(code || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    const r = rooms.get(code);
    if (!r) throw new GameError(`Không tìm thấy phòng ${code || ''}`);
    if (user.room && user.room !== code) leaveRoom(user);
    clearTimeout(user.leaveTimer);
    // Đã có chỗ trong phòng (vd. vừa rớt mạng rồi vào lại): nhận lại chỗ cũ, kể cả khi đang chơi
    if (r.player(user.pid)) { user.room = code; socket.join(code); r.setConnected(user.pid, true); return; }
    r.addPlayer({ id: user.pid, name: user.name, avatar: user.avatar });
    user.room = code; socket.join(code);
    r.update();
  });

  on('leaveRoom', () => leaveRoom(user));
  on('setPublic', (v) => { const r = hostRoom(); r.isPublic = !!v; r.update(); });
  on('addBot', () => hostRoom().addBot());
  on('kick', (pid) => {
    const r = hostRoom();
    if (pid === user.pid) return;
    const u = users.get(pid);
    if (u && u.room === r.code) { u.socket?.emit('toast', { type: 'error', text: 'Bạn đã bị mời ra khỏi phòng' }); leaveRoom(u); }
    else r.removePlayer(pid);
  });
  on('transferHost', (pid) => {
    const r = hostRoom();
    const p = r.player(pid);
    if (!p || p.bot || pid === user.pid) throw new GameError('Không thể chuyển quyền cho người này');
    const u = users.get(pid);
    if (!p.connected || !u || u.room !== r.code) throw new GameError(`${p.name} đang mất kết nối`);
    r.hostId = pid;
    r.addLog(`👑 ${user.name} đã chuyển quyền chủ phòng cho ${p.name}`);
    u.socket?.emit('toast', { type: 'info', text: '👑 Bạn vừa được trao quyền chủ phòng' });
    r.update();
  });
  on('settings', (s) => hostRoom().updateSettings(s));
  on('start', () => hostRoom().start());
  on('lobby', () => {
    const r = hostRoom();
    r.backToLobby();
    if (!r.humans().length) { r.destroy(); rooms.delete(r.code); }
  });

  on('play', ({ cardId, color, target } = {}) => room().play(user.pid, String(cardId), color, target));
  on('draw', () => room().draw(user.pid));
  on('pass', () => room().pass(user.pid));
  on('callLast', () => room().callLast(user.pid));
  on('catch', (tid) => room().catchPlayer(user.pid, tid));
  on('chat', (text) => room().addChat(user.pid, text));
  on('emote', (e) => {
    const r = room();
    if (typeof e === 'string' && (e.length <= 4 || isMemeEmote(e))) r.fx({ type: 'emote', pid: user.pid, e });
  });

  on('uploadMeme', (data) => {
    const prefix = 'data:image/gif;base64,';
    if (typeof data !== 'string' || !data.startsWith(prefix)) throw new GameError('Chỉ nhận file GIF');
    const buf = Buffer.from(data.slice(prefix.length), 'base64');
    if (!buf.length || buf.length > MEME_MAX_BYTES) throw new GameError('GIF quá lớn (tối đa 600KB)');
    if (buf.toString('latin1', 0, 4) !== 'GIF8') throw new GameError('File không phải GIF');
    const id = crypto.randomBytes(8).toString('hex');
    memes.set(id, buf); memeOrder.push(id);
    while (memeOrder.length > MEME_KEEP) memes.delete(memeOrder.shift());
    const r = rooms.get(user.room);
    if (r) r.fx({ type: 'emote', pid: user.pid, e: 'meme:' + id });
    socket.emit('memes', memeOrder.slice(-24).reverse());
  });
  on('listMemes', () => socket.emit('memes', memeOrder.slice(-24).reverse()));

  socket.on('disconnect', () => {
    if (!user || user.socket !== socket) return;
    user.socket = null;
    const r = rooms.get(user.room);
    if (!r) return;
    r.setConnected(user.pid, false);
    // Giữ chỗ để người chơi có thể tải lại trang / mất mạng tạm thời
    const grace = r.phase === 'playing' ? 180_000 : 45_000;
    const u = user;
    u.leaveTimer = setTimeout(() => {
      if (u.socket) return;
      const rr = rooms.get(u.room);
      if (rr && rr.phase === 'playing') rr.setAway(u.pid); // giữ chỗ, bot chơi thay
      else leaveRoom(u);
    }, grace);
  });
});

server.listen(PORT, () => {
  console.log(`\n🃏 LAST CARD đang chạy: http://localhost:${PORT}`);
  const lan = lanUrl();
  if (lan && !publicUrl && !process.env.LC_SHARE) {
    console.log(`📶 Bạn bè dùng chung Wi-Fi vào: ${lan}  (hoặc quét mã dưới đây)\n`);
    console.log(terminalQR(lan));
    console.log('\n💡 Muốn chơi với bạn ở xa qua Internet: chạy  npm run share\n');
  }
});

module.exports = { setPublicUrl, PORT };
