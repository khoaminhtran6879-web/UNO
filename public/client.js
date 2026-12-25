(() => {
'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (n) => (n < 0 ? '?' : n); // số lá bị che (bịt mắt / Bài úp) hiện là "?"

// ---------- danh tính ----------
const randId = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
let pid = sessionStorage.getItem('lc_pid');
if (!pid) { pid = randId(); sessionStorage.setItem('lc_pid', pid); }
let myName = localStorage.getItem('lc_name') || 'Người chơi ' + Math.floor(100 + Math.random() * 900);
$('#nameInput').value = myName;

const params = new URLSearchParams(location.search);
let pendingJoin = (params.get('room') || '').toUpperCase();
let autoStart = false;

const socket = io();
// Lệnh bấm trong lúc chưa kết nối xong sẽ được xếp hàng, gửi sau khi server nhận diện xong
let ready = false;
const outbox = [];
const send = (...args) => (ready ? socket.emit(...args) : outbox.push(args));
let S = null;          // trạng thái phòng hiện tại
let prev = null;       // trạng thái trước
let deadline = 0;      // thời điểm hết lượt (performance.now)
let shownResultsRound = 0;
let modalKind = null, modalDismiss = true;
let lastChatSeen = 0, bubbledKey = null, bubbledCode = null;

// ---------- âm thanh ----------
let actx = null, muted = localStorage.getItem('lc_mute') === '1';
function beep(freqs, dur = 0.09, type = 'triangle', gap = 0.07, vol = 0.14) {
  if (muted) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const t0 = actx.currentTime;
    freqs.forEach((f, i) => {
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = type; o.frequency.value = f;
      g.gain.setValueAtTime(vol, t0 + i * gap);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * gap + dur);
      o.connect(g).connect(actx.destination);
      o.start(t0 + i * gap); o.stop(t0 + i * gap + dur + 0.03);
    });
  } catch {}
}
const SND = {
  play: () => beep([620, 880], 0.07, 'triangle', 0.04),
  draw: () => beep([300], 0.06, 'sine'),
  turn: () => beep([523, 784], 0.13, 'triangle', 0.1),
  last: () => beep([523, 659, 784, 1047], 0.1, 'square', 0.06, 0.07),
  caught: () => beep([220, 160], 0.2, 'sawtooth', 0.14, 0.09),
  win: () => beep([523, 659, 784, 1047, 1319], 0.18, 'triangle', 0.1),
  bad: () => beep([170], 0.12, 'square', 0, 0.05),
  pop: () => beep([900], 0.05, 'sine', 0, 0.08),
  swap: () => beep([392, 523, 392, 523, 659], 0.12, 'triangle', 0.13, 0.1),
};
const syncMute = () => { $('#muteBtn').textContent = muted ? '🔇' : '🔊'; };
syncMute();

// ---------- tiện ích hiển thị ----------
const COLOR_VI = { red: 'Đỏ', yellow: 'Vàng', green: 'Xanh lá', blue: 'Xanh dương' };
const COLOR_HEX = { red: '#e8434f', yellow: '#f5c225', green: '#20ad64', blue: '#2f7fe6' };
const AVA = ['#e8434f', '#2f7fe6', '#20ad64', '#e0a800', '#a35cf0', '#ff7b2e', '#14a9bd', '#f0559a'];
const BOT_EMO = { Mèo: '🐱', Cún: '🐶', Gấu: '🐻', Cáo: '🦊', Thỏ: '🐰', Hổ: '🐯', Cú: '🦉', Vịt: '🦆', Khỉ: '🐵' };
const SYM = { skip: '⊘', reverse: '⇄', draw2: '+2', wild4: '+4' };
const ORDER = { red: 0, yellow: 1, green: 2, blue: 3, wild: 4 };
const VORDER = (v) => (/^\d$/.test(v) ? +v : { skip: 10, reverse: 11, draw2: 12, wild: 13, wild4: 14 }[v]);
const sn = (name) => String(name ?? ''); // luôn hiện tên đầy đủ
const LABEL_OF = (c) => (/^\d$/.test(c.value) ? `số ${c.value}` : { skip: 'lá Cấm', reverse: 'lá Đảo chiều', draw2: 'lá +2', wild: 'lá Đổi màu', wild4: 'lá +4' }[c.value]);
const hash = (s) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0; return h; };

function cardHTML(c, cls = '') {
  if (c.color === 'wild') {
    const four = c.value === 'wild4';
    const corner = four ? '+4' : '★';
    return `<div class="card c-wild ${cls}" data-id="${c.id}"><span class="corner tl">${corner}</span><span class="wheel">${four ? '<b>+4</b>' : ''}</span><span class="corner br">${corner}</span></div>`;
  }
  const num = /^\d$/.test(c.value);
  const s = num ? c.value : SYM[c.value];
  const u = c.value === '6' || c.value === '9' ? ` num${c.value}` : '';
  return `<div class="card c-${c.color} ${cls}" data-id="${c.id}"><span class="corner tl${u}">${s}</span><span class="mid${num ? '' : ' sym'}${u}">${s}</span><span class="corner br${u}">${s}</span></div>`;
}
const backHTML = () => '<div class="card back"><span class="back-logo">LC</span></div>';

function avatarHTML(p, idx) {
  if (p.avatar) return `<div class="avatar has-img" style="background:${AVA[idx % AVA.length]}"><img src="${p.avatar}" alt=""></div>`;
  const emo = p.bot ? BOT_EMO[p.name.split(' ')[1]] : null;
  const letter = emo || esc((p.name.trim()[0] || '?').toUpperCase());
  return `<div class="avatar" style="background:${AVA[idx % AVA.length]}">${letter}</div>`;
}

// ---------- ảnh đại diện ----------
let myAvatar = localStorage.getItem('lc_avatar') || '';
function compressAvatar(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) return reject(new Error('Chọn một file ảnh'));
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const S = 96, side = Math.min(img.naturalWidth, img.naturalHeight);
      const c = document.createElement('canvas'); c.width = c.height = S;
      c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, S, S);
      URL.revokeObjectURL(url);
      let out = c.toDataURL('image/jpeg', 0.85);
      if (out.length > 100 * 1024 * 1.4) out = c.toDataURL('image/jpeg', 0.6);
      resolve(out);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Không đọc được ảnh này')); };
    img.src = url;
  });
}
function setMyAvatar(v) {
  myAvatar = v;
  if (v) localStorage.setItem('lc_avatar', v); else localStorage.removeItem('lc_avatar');
  renderHomeAvatar();
  send('setAvatar', v);
}
function renderHomeAvatar() {
  const b = $('#avatarBtn');
  b.innerHTML = myAvatar ? `<img src="${myAvatar}" alt="">` : '<span>＋</span>';
  b.title = myAvatar ? 'Bấm để đổi ảnh đại diện' : 'Thêm ảnh đại diện';
  $('#avatarClear').classList.toggle('hidden', !myAvatar);
}
function pickAvatar() { $('#avatarFile').click(); }
$('#avatarBtn').onclick = pickAvatar;
$('#avatarFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try { setMyAvatar(await compressAvatar(f)); toast('Đã đổi ảnh đại diện!'); }
  catch (err) { toast(err.message, 'error'); }
});
$('#avatarClear').onclick = () => { setMyAvatar(''); toast('Đã bỏ ảnh đại diện'); };
renderHomeAvatar();

function toast(text, type = '', ms = 2200) {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

function openModal(html, { dismiss = true, kind = null } = {}) {
  $('#modalBox').innerHTML = html;
  $('#modal').classList.remove('hidden');
  modalDismiss = dismiss; modalKind = kind;
  return $('#modalBox');
}
function closeModal() { $('#modal').classList.add('hidden'); modalKind = null; }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' && modalDismiss) closeModal(); });

const me = () => S && S.players.find((p) => p.id === S.you);
const isHost = () => S && S.hostId === S.you;
const myTurn = () => S && S.phase === 'playing' && S.turnId === S.you;
const pName = (id) => (S && S.players.find((p) => p.id === id)?.name) || '?';

// ---------- socket ----------
socket.on('connect', () => {
  $('#conn').classList.add('hidden');
  socket.emit('hello', { pid, name: myName });
});
socket.on('disconnect', () => { ready = false; $('#conn').classList.remove('hidden'); });
socket.on('welcome', (d) => {
  if (d.pid !== pid) { pid = d.pid; sessionStorage.setItem('lc_pid', pid); }
  ready = true;
  if (myAvatar) send('setAvatar', myAvatar); // server khởi động lại thì gửi lại ảnh đã lưu
  for (const a of outbox.splice(0)) socket.emit(...a);
});
socket.on('kicked', (msg) => {
  S = null; render();
  openModal(`<h2>Tạm ngắt kết nối</h2><p style="text-align:center">${esc(msg)}</p><div class="modal-actions"><button class="btn" id="reconnect">Dùng tab này</button></div>`, { dismiss: false });
  $('#reconnect').onclick = () => { closeModal(); socket.connect(); };
});
socket.on('toast', (t) => {
  toast(t.text, t.type); if (t.type === 'error') SND.bad();
  if (String(t.text).startsWith('Không tìm thấy phòng')) localStorage.removeItem('lc_room');
});
socket.on('rooms', renderRooms);
// Trong lúc animation đổi/chuyền bài, giữ cập nhật lại để số lá và tay bài chỉ đổi khi lá bay tới nơi
let holdUntil = 0, heldState, holdTimer = null;
const holdState = (ms) => { holdUntil = Math.max(holdUntil, performance.now() + ms); };
socket.on('state', (st) => {
  if (st) st.__rx = performance.now();
  if (st && S && performance.now() < holdUntil) {
    heldState = st;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => { const s = heldState; heldState = undefined; applyState(s); }, holdUntil - performance.now());
    return;
  }
  applyState(st);
});
function applyState(st) {
  prev = S; S = st;
  if (S) { deadline = S.__rx + S.timeLeft; pendingJoin = ''; localStorage.setItem('lc_room', S.code); }
  if (!S && pendingJoin) { send('joinRoom', pendingJoin); pendingJoin = ''; }
  if (S && autoStart && S.phase === 'lobby' && isHost()) { autoStart = false; send('start'); }
  const url = S ? `?room=${S.code}` : location.pathname;
  if (location.search !== (S ? url : '')) history.replaceState(null, '', url);
  if (S && prev && myTurn() && prev.turnId !== S.you) {
    SND.turn(); navigator.vibrate?.(60);
    setTimeout(() => { const h = $('#hand').getBoundingClientRect(); for (let i = 0; i < 3; i++) burst([h.left + h.width * (0.25 + i * 0.25), h.top + 20], ['#ffcf3f', '#fff', COLOR_HEX[S.color] || '#fff'], 14, { dist: 90, gravity: -20 }); }, 50);
    banner('LƯỢT CỦA BẠN!', S.pending ? `Đỡ bằng lá cộng hoặc bốc ${S.pending} lá` : 'Chọn một lá đang sáng để đánh', '👉', '#ffcf3f', 'myturn');
    if (document.hidden) document.title = '🔔 Tới lượt bạn! · LAST CARD';
  }
  render();
}
socket.on('fx', onFx);
document.addEventListener('visibilitychange', () => { if (!document.hidden) document.title = 'LAST CARD · Bài màu 8 người'; });

// ---------- render chung ----------
function show(id) { for (const s of ['home', 'lobby', 'game']) $('#' + s).classList.toggle('hidden', s !== id); }

function render() {
  if (!S) {
    show('home'); if (modalKind && modalKind !== 'join' && modalKind !== 'solo') closeModal(); listRooms();
    const saved = localStorage.getItem('lc_room');
    const rb = $('#rejoinBtn');
    rb.classList.toggle('hidden', !saved);
    if (saved) { rb.textContent = `↩️ Vào lại phòng ${saved}`; rb.onclick = () => send('joinRoom', saved); }
    return;
  }
  renderChat();
  renderChatMini();
  renderRules();
  $('#game').dataset.blind = S.blind ? S.blind : '';
  if (S.phase === 'lobby') { show('lobby'); if (['results', 'color', 'target'].includes(modalKind)) closeModal(); renderLobby(); }
  else { show('game'); renderGame(); }
}

// ---------- trang chủ ----------
let roomsTimer = null;
function listRooms() {
  send('listRooms');
  clearTimeout(roomsTimer);
  roomsTimer = setTimeout(() => { if (!S) listRooms(); }, 4000);
}
function renderRooms(list) {
  const el = $('#publicRooms');
  if (!list.length) { el.innerHTML = '<div class="empty">Chưa có phòng công khai nào — tạo một phòng đi!</div>'; return; }
  el.innerHTML = list.map((r) => `
    <div class="room-item">
      <span class="ri-name">${esc(r.name)}</span>
      <span class="ri-meta">${r.count}/${r.max} · ${r.phase === 'playing' ? 'Đang chơi' : 'Đang chờ'}</span>
      <button class="btn small" data-join="${r.code}" ${r.phase === 'playing' || r.count >= r.max ? 'disabled' : ''}>Vào</button>
    </div>`).join('');
}
$('#publicRooms').addEventListener('click', (e) => { const b = e.target.closest('[data-join]'); if (b) send('joinRoom', b.dataset.join); });
$('#refreshRooms').onclick = listRooms;

function saveName() {
  const v = $('#nameInput').value.replace(/\s+/g, ' ').trim().slice(0, 50);
  if (!v) { $('#nameInput').value = myName; return; }
  myName = v; localStorage.setItem('lc_name', v);
  send('setName', v);
}
$('#nameInput').addEventListener('change', saveName);
function renameModal() {
  openModal(`<h2>Đổi tên</h2><form id="renameForm"><input class="code-input name-edit" maxlength="50" autocomplete="off">
    <p class="pick-sub" style="margin-top:10px">Tối đa 50 ký tự · mọi người trong phòng thấy ngay</p>
    <div class="modal-actions"><button type="button" class="ghost" id="mCancel">Huỷ</button><button class="btn">Lưu tên</button></div></form>`, { kind: 'rename' });
  const inp = $('#renameForm input'); inp.value = myName; inp.focus(); inp.select();
  $('#mCancel').onclick = closeModal;
  $('#renameForm').onsubmit = (e) => {
    e.preventDefault();
    if (!inp.value.trim()) return;
    $('#nameInput').value = inp.value; saveName(); closeModal(); toast('Đã đổi tên!');
  };
}
$('#nameInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

$('#soloBtn').onclick = () => {
  saveName();
  let n = 3;
  const box = openModal(`<h2>Chơi với bao nhiêu bot?</h2>
    <div class="bots-pick">${[1, 2, 3, 4, 5, 6, 7].map((i) => `<button data-n="${i}" class="${i === n ? 'sel' : ''}">${i}</button>`).join('')}</div>
    <div class="modal-actions"><button class="ghost" id="mCancel">Huỷ</button><button class="btn" id="mGo">Chơi ngay</button></div>`, { kind: 'solo' });
  box.querySelector('.bots-pick').onclick = (e) => {
    const b = e.target.closest('[data-n]'); if (!b) return;
    n = +b.dataset.n; box.querySelectorAll('[data-n]').forEach((x) => x.classList.toggle('sel', x === b));
  };
  $('#mCancel').onclick = closeModal;
  $('#mGo').onclick = () => { closeModal(); autoStart = true; send('createRoom', { isPublic: false, bots: n }); };
};
$('#createBtn').onclick = () => { saveName(); send('createRoom', { isPublic: false, bots: 0 }); };
$('#joinBtn').onclick = () => {
  saveName();
  openModal(`<h2>Nhập mã phòng</h2>
    <form id="joinForm"><input class="code-input" maxlength="4" autocomplete="off" placeholder="ABCD">
    <div class="modal-actions"><button type="button" class="ghost" id="mCancel">Huỷ</button><button class="btn">Vào phòng</button></div></form>`, { kind: 'join' });
  const inp = $('#joinForm input'); inp.focus();
  inp.oninput = () => { inp.value = inp.value.toUpperCase().replace(/[^A-Z]/g, ''); };
  $('#mCancel').onclick = closeModal;
  $('#joinForm').onsubmit = (e) => { e.preventDefault(); if (inp.value.length === 4) { closeModal(); send('joinRoom', inp.value); } };
};

// ---------- phòng chờ ----------
$('#sStart').innerHTML = Array.from({ length: 13 }, (_, i) => `<option value="${i + 3}">${i + 3} lá</option>`).join('');

function renderLobby() {
  const host = isHost();
  if (!prev || prev.phase !== 'lobby' || prev.code !== S.code) loadInfo();
  renderInvite();
  $('#lCode').textContent = S.code;
  $('#lTitle').textContent = `${S.name} · ${S.players.length}/8 người`;
  $('#publicToggle').checked = S.isPublic;
  $('#publicToggle').disabled = !host;
  const slots = [];
  S.players.forEach((p, i) => {
    slots.push(`<div class="slot ${p.id === S.you ? 'me' : ''}">
      ${p.id === S.hostId ? '<span class="crown" title="Chủ phòng">👑</span>' : ''}
      ${host && p.id !== S.you ? `<button class="kick" data-kick="${esc(p.id)}" title="Mời ra">✕</button>` : ''}
      ${avatarHTML(p, i)}
      <span class="nm">${esc(p.name)}</span>
      ${p.id === S.you ? '<button class="rename" data-rename>✏️ Đổi tên</button> <button class="rename" data-avatar>🖼️ Đổi ảnh</button>' : ''}
      ${host && p.id !== S.you && !p.bot && p.connected ? `<button class="rename" data-transfer="${esc(p.id)}" title="Trao quyền chủ phòng">👑 Trao quyền</button>` : ''}
      <span class="tag">${p.bot ? 'Bot' : p.id === S.you ? 'Bạn' : p.connected ? `${p.score} điểm` : 'Mất kết nối…'}</span>
    </div>`);
  });
  for (let i = S.players.length; i < 8; i++) {
    slots.push(host
      ? `<button class="slot empty-slot" data-addbot>＋ Thêm bot</button>`
      : `<div class="slot empty-slot">Đang chờ…</div>`);
  }
  $('#slots').innerHTML = slots.join('');
  const s = S.settings;
  $('#sStart').value = s.startCards; $('#sTime').value = s.turnTime;
  $('#sStack').checked = s.stacking; $('#sDraw').checked = s.drawUntilPlay; $('#sJump').checked = s.jumpIn; $('#s70').checked = s.sevenZero; $('#s4').checked = s.fourSwap !== false; $('#sRand').checked = s.randomRules !== false;
  for (const id of ['sStart', 'sTime', 'sStack', 'sDraw', 'sJump', 's70', 's4', 'sRand']) $('#' + id).disabled = !host;
  $('#startBtn').classList.toggle('hidden', !host);
  $('#startBtn').disabled = S.players.length < 2;
  $('#lobbyHint').textContent = !host ? 'Đang chờ chủ phòng bắt đầu…'
    : S.players.length < 2 ? 'Gửi mã phòng cho bạn bè hoặc thêm bot để bắt đầu' : '';
}
$('#slots').addEventListener('click', (e) => {
  const k = e.target.closest('[data-kick]'); if (k) return send('kick', k.dataset.kick);
  const t = e.target.closest('[data-transfer]');
  if (t) {
    const p = S.players.find((x) => x.id === t.dataset.transfer);
    if (p && confirm(`Trao quyền chủ phòng cho ${p.name}?\nBạn sẽ không còn chỉnh luật, thêm bot hay bắt đầu ván được nữa.`)) send('transferHost', p.id);
    return;
  }
  if (e.target.closest('[data-addbot]')) send('addBot');
  if (e.target.closest('[data-rename]')) renameModal();
  if (e.target.closest('[data-avatar]')) pickAvatar();
});
const sendSettings = () => send('settings', {
  startCards: +$('#sStart').value, turnTime: +$('#sTime').value,
  stacking: $('#sStack').checked, drawUntilPlay: $('#sDraw').checked, jumpIn: $('#sJump').checked, sevenZero: $('#s70').checked, fourSwap: $('#s4').checked, randomRules: $('#sRand').checked,
});
for (const id of ['sStart', 'sTime', 'sStack', 'sDraw', 'sJump', 's70', 's4', 'sRand']) $('#' + id).addEventListener('change', sendSettings);
$('#publicToggle').onchange = (e) => send('setPublic', e.target.checked);
$('#startBtn').onclick = () => send('start');
$('#leaveLobby').onclick = () => { localStorage.removeItem('lc_room'); send('leaveRoom'); };
// ---------- link mời ----------
let netInfo = { publicUrl: '', lanUrl: '' };
const onThisMachine = () => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
async function loadInfo() {
  try { netInfo = await (await fetch('/info', { cache: 'no-store' })).json(); } catch {}
  if (S && S.phase === 'lobby') renderInvite();
}
setInterval(() => { if (S && S.phase === 'lobby') loadInfo(); }, 10000);
function inviteUrl() {
  const base = netInfo.publicUrl || (onThisMachine() && netInfo.lanUrl) || location.origin;
  return `${base}/?room=${S.code}`;
}
function renderInvite() {
  const url = inviteUrl();
  let hint;
  if (netInfo.publicUrl) hint = 'Link Internet — bạn bè ở đâu cũng vào được. Quét mã bằng camera điện thoại hoặc gửi link qua Zalo/Messenger.';
  else if (onThisMachine() && netInfo.lanUrl) hint = 'Bạn bè <b>dùng chung Wi-Fi</b> quét mã bằng camera điện thoại là vào thẳng phòng. Ai ở xa: tắt server rồi chạy <code>npm run share</code> để có link Internet.';
  else hint = `Quét mã hoặc gửi link cho bạn bè. Hoặc đọc mã phòng <b>${S.code}</b> để họ bấm "Vào phòng".`;
  $('#inviteHint').innerHTML = hint;
  if ($('#inviteLink').textContent === url) return;
  $('#inviteLink').textContent = url;
  try {
    const q = qrcode(0, 'M'); q.addData(url); q.make();
    $('#qr').innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  } catch { $('#qr').classList.add('hidden'); }
}
async function copyInvite() {
  const link = inviteUrl();
  try { await navigator.clipboard.writeText(link); toast('Đã sao chép link mời!'); }
  catch { prompt('Gửi link này cho bạn bè:', link); }
}
$('#copyLink').onclick = copyInvite;
$('#copyInvite').onclick = copyInvite;

// ---------- trò chuyện ----------
let rulesCollapsed = localStorage.getItem('lc_rules_collapsed') ? localStorage.getItem('lc_rules_collapsed') === '1' : (innerWidth < 1280 || innerHeight < 800);
function renderRules() {
  const el = $('#rulesBoard');
  const rules = S.phase === 'playing' ? (S.rules || []) : [];
  el.classList.toggle('hidden', !rules.length);
  el.innerHTML = `<div class="rb-title" data-rb>📋 Luật phòng <i>${rules.length}</i><span>${rulesCollapsed ? '▸' : '▾'}</span></div>`
    + (rulesCollapsed ? '' : rules.map((r) => `<div class="rb-item${r.twist ? ' twist' : ''}"><b>${r.icon}</b><span>${esc(r.text)}</span></div>`).join(''));
}
$('#rulesBoard').addEventListener('click', (e) => {
  if (!e.target.closest('[data-rb]')) return;
  rulesCollapsed = !rulesCollapsed; localStorage.setItem('lc_rules_collapsed', rulesCollapsed ? '1' : '0'); renderRules();
});
function renderChatMini() {
  const box = $('#chatMini');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  box.innerHTML = S.chat.slice(-8).map((m) => `<div class="msg"><b>${esc(m.name)}:</b> ${esc(m.text)}</div>`).join('');
  if (atBottom) box.scrollTop = box.scrollHeight;
}
const keyOf = (m) => (m ? m.t + '|' + m.pid + '|' + m.text : null);
function renderChat() {
  const html = S.chat.map((m) => `<div class="msg"><b>${esc(m.name)}:</b> ${esc(m.text)}</div>`).join('') || '<div class="sys">Chưa có tin nhắn nào</div>';
  for (const el of $$('[data-chat]')) {
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    el.innerHTML = html;
    if (atBottom) el.scrollTop = el.scrollHeight;
  }
  const last = S.chat[S.chat.length - 1];
  const drawerOpen = $('#gameChat').classList.contains('open');
  if (last && last.t > lastChatSeen) {
    if (!drawerOpen && S.phase !== 'lobby' && last.pid !== S.you) $('#unread').classList.remove('hidden');
    // Bong bóng chat: hiện cho mọi tin mới (kể cả của mình), không hiện lại tin cũ khi vào phòng
    if (S.phase !== 'lobby' && last && bubbledCode === S.code && keyOf(last) !== bubbledKey) bubble(last.pid, last.text.slice(0, 80));
    bubbledKey = keyOf(last); bubbledCode = S.code;
    if (drawerOpen || S.phase === 'lobby') lastChatSeen = last.t;
  }
}
for (const f of $$('[data-chatform]')) {
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = f.querySelector('input');
    if (inp.value.trim()) send('chat', inp.value);
    inp.value = '';
  });
}
$('#chatBtn').onclick = () => {
  $('#gameChat').classList.toggle('open');
  $('#unread').classList.add('hidden');
  if (S?.chat.length) lastChatSeen = S.chat[S.chat.length - 1].t;
  const l = $('#gameChat [data-chat]'); l.scrollTop = l.scrollHeight;
};
$('#closeChat').onclick = () => $('#gameChat').classList.remove('open');

// ---------- bàn chơi ----------
function seatPos(k, n) {
  const a = Math.PI / 2 + (k * 2 * Math.PI) / n;
  return { x: 50 + 43 * Math.cos(a), y: 51 + 39 * Math.sin(a) };
}

function renderGame() {
  const meP = me();
  const playing = S.phase === 'playing';
  const turnP = S.players.find((p) => p.id === S.turnId);
  const cur = COLOR_HEX[S.color] || '#ffffff';
  $('#game').style.setProperty('--cur', cur);
  if (prev && prev.color && S.color && prev.color !== S.color) setTimeout(() => waveFelt(cur), 350);
  const prevCount = {}; for (const p of (prev && prev.players) || []) prevCount[p.id] = p.count;
  if (!playing || !S.settings.turnTime) $('#turnBar').style.setProperty('--p', 0);

  // trạng thái
  let st;
  if (!playing) {
    const w = S.players.find((p) => p.id === S.winner);
    st = `🏆 ${esc(w ? w.name : 'Ai đó')} thắng ván ${S.round}! <button class="ghost small" id="showResults">Xem kết quả</button>`;
  } else if (myTurn()) {
    st = `<span class="you">👉 Lượt của bạn</span> <span id="tsec"></span>`;
  } else {
    const ti = S.players.indexOf(turnP);
    st = `<span class="mini-ava" style="background:${AVA[ti % AVA.length]}">${turnP?.bot ? BOT_EMO[turnP.name.split(' ')[1]] || '🤖' : esc((turnP?.name.trim()[0] || '?').toUpperCase())}</span>Lượt của <b title="${esc(turnP?.name || '')}">${esc(sn(turnP?.name || '', 22))}</b> <span id="tsec"></span>`;
  }
  $('#status').innerHTML = st;
  const sr = $('#showResults'); if (sr) sr.onclick = () => showResults(true);

  // ghế
  const n = S.players.length;
  const myIdx = Math.max(0, S.players.findIndex((p) => p.id === S.you));
  const seatsEl = $('#seats');
  const keep = new Set();
  const nextId = playing && turnP ? S.players[(S.players.indexOf(turnP) + S.dir + n) % n].id : null;
  S.players.forEach((p, i) => {
    keep.add(p.id);
    let seat = seatsEl.querySelector(`.seat[data-pid="${CSS.escape(p.id)}"]`);
    if (!seat) {
      seat = document.createElement('div');
      seat.className = 'seat'; seat.dataset.pid = p.id;
      seat.innerHTML = '<div class="seat-body"></div><div class="fxl"></div>';
      seatsEl.appendChild(seat);
    }
    const k = (i - myIdx + n) % n;
    const pos = seatPos(k, n);
    seat.style.left = pos.x + '%'; seat.style.top = pos.y + '%';
    seat.classList.toggle('turn', playing && p.id === S.turnId);
    seat.classList.toggle('next', playing && p.id === nextId && p.id !== S.turnId);
    seat.classList.toggle('me', p.id === S.you);
    seat.classList.toggle('off', !p.bot && !p.connected);
    const canCatch = playing && p.id !== S.you && (p.count === 1 || p.one) && !p.called;
    const fan = '<i></i>'.repeat(Math.max(0, Math.min(p.count, 8)));
    seat.querySelector('.seat-body').innerHTML = `
      <div style="position:relative">${playing && p.id === S.turnId && S.settings.turnTime ? '<div class="ring"></div>' : ''}${avatarHTML(p, i)}
        ${p.called && p.count <= 2 && playing ? '<span class="badge-last">LAST!</span>' : ''}</div>
      <span class="nm ${p.id !== S.you && Array.from(p.name).length > 14 ? 'long' : ''}" title="${esc(p.name)}">${p.id === S.you ? 'Bạn' : esc(p.name)}${!p.bot && !p.connected ? ' 📵' : ''}</span>
      <span class="meta">${k ? `<span class="fan">${fan}</span>` : ''}<span class="count ${p.count === 1 || p.one ? 'one' : ''} ${prev && prevCount[p.id] !== undefined && prevCount[p.id] !== p.count ? 'bump' : ''}">${num(p.count)}</span></span>
      ${canCatch ? `<button class="catch" data-catch="${esc(p.id)}">Bắt lỗi!</button>` : `<span class="score">${p.score} điểm</span>`}
      ${playing && p.id === S.turnId ? '<span class="chip">ĐANG ĐÁNH</span>' : playing && p.id === nextId ? '<span class="chip">TIẾP THEO</span>' : ''}`;
  });
  for (const s of [...seatsEl.children]) if (!keep.has(s.dataset.pid)) s.remove();

  // chồng bài
  const prevTop = prev && prev.pile && prev.pile[prev.pile.length - 1];
  const top = S.pile[S.pile.length - 1];
  $('#pile').innerHTML = S.pile.map((c, i) => {
    const r = (hash(c.id) % 22);
    const isTop = i === S.pile.length - 1;
    const land = isTop && prevTop && prevTop.id !== top.id ? 'land' : '';
    return cardHTML(c, land).replace('class="card', `style="--r:${r}deg;transform:rotate(${r}deg)" class="card`);
  }).join('');
  $('#deckCount').textContent = S.deckCount;
  $('#deck').classList.toggle('can', myTurn() && !S.drawn);
  $('#dirRing').classList.toggle('ccw', S.dir === -1);
  $('#dirRing').title = S.dir === 1 ? 'Đang đi theo chiều kim đồng hồ' : 'Đang đi ngược chiều kim đồng hồ';
  const pill = $('#colorPill');
  const pillHTML = S.color ? `<i></i>Màu: ${COLOR_VI[S.color]}` : '';
  if (pill.innerHTML !== pillHTML) { pill.innerHTML = pillHTML; pill.classList.remove('pop'); void pill.offsetWidth; pill.classList.add('pop'); }
  const pb = $('#pendingBadge');
  pb.classList.toggle('hidden', !S.pending);
  pb.textContent = `Phạt dồn +${S.pending}`;

  // tay bài
  const hand = [...S.hand].sort((a, b) => ORDER[a.color] - ORDER[b.color] || VORDER(a.value) - VORDER(b.value));
  const prevIds = new Set((prev && prev.hand || []).map((c) => c.id));
  const playable = new Set(S.playable);
  const handEl = $('#hand');
  handEl.classList.toggle('myturn', myTurn());
  if (!playable.has(selected)) selected = null;
  let newIdx = 0;
  const now = performance.now();
  for (const [id, t] of revealAt) if (t < now) revealAt.delete(id);
  const rv = nextReveal || { start: 950, gap: DRAW_GAP };
  handEl.innerHTML = hand.map((c) => {
    if (prev && !prevIds.has(c.id)) revealAt.set(c.id, now + rv.start + rv.gap * newIdx++);
    const pending = revealAt.has(c.id);
    const delay = pending ? `style="--d:${((revealAt.get(c.id) - now) / 1000).toFixed(2)}s"` : '';
    const cls = [playable.has(c.id) ? 'ok' : '', c.id === S.drawn ? 'drawn' : '', playable.has(c.id) && !myTurn() ? 'jump' : '', pending || (prev && !prevIds.has(c.id)) ? 'new' : '', c.id === selected ? 'sel' : ''].join(' ');
    return cardHTML(c, cls).replace('<div class="card', `<div ${delay} class="card`);
  }).join('');
  if (newIdx) nextReveal = null;
  layoutHand();
  $('#handArea').classList.toggle('mine', myTurn());
  renderHint(turnP, nextId);
  requestAnimationFrame(updatePointer);

  // nút
  const cnt = S.hand.length;
  const lb = $('#lastBtn');
  const canCall = playing && !!meP && !meP.called && cnt === 2 && (myTurn() || S.settings.jumpIn);
  lb.classList.toggle('hidden', !canCall && !(playing && meP?.called && cnt <= 2));
  lb.classList.toggle('done', !!meP?.called);
  lb.classList.toggle('hot', canCall);
  lb.textContent = meP?.called ? 'Đã hô ✓' : 'LAST CARD!';
  $('#passBtn').classList.toggle('hidden', !S.drawn);

  // nhật ký
  $('#log').innerHTML = S.log.slice(-6).map((l) => `<div>${esc(l.text)}</div>`).join('');

  // hộp thoại
  if (['color', 'target'].includes(modalKind) && (!playing || !S.playable.includes(pickingCard))) closeModal();
  if (!playing && S.results && shownResultsRound !== S.round) {
    shownResultsRound = S.round;
    setTimeout(() => showResults(false), 900);
  } else if (modalKind === 'results') showResults(true);
  if (playing && modalKind === 'results') closeModal();
}

function layoutHand() {
  const h = $('#hand');
  const cards = [...h.children];
  const n = cards.length; if (!n) return;
  const cw = cards[0].offsetWidth;
  const W = h.clientWidth - 24;
  const step = Math.min(cw + 8, n > 1 ? (W - cw) / (n - 1) : cw);
  cards.forEach((c, i) => { c.style.marginLeft = i ? `${step - cw}px` : '0'; c.style.zIndex = i + 1; });
}
window.addEventListener('resize', () => S && S.phase !== 'lobby' && layoutHand());

// đồng hồ lượt
setInterval(() => {
  if (!S || S.phase !== 'playing' || !S.settings.turnTime) return;
  const left = Math.max(0, deadline - performance.now());
  const ring = document.querySelector('.seat.turn .ring');
  if (ring) {
    ring.style.setProperty('--p', (left / ((S.turnTotal || S.settings.turnTime) * 1000)).toFixed(3));
    ring.style.filter = left < 5000 ? 'hue-rotate(-50deg) saturate(2)' : '';
  }
  const t = $('#tsec'); if (t) t.textContent = `· ${Math.ceil(left / 1000)}s`;
  const bar = $('#turnBar');
  bar.style.setProperty('--p', (left / ((S.turnTotal || S.settings.turnTime) * 1000)).toFixed(3));
  bar.classList.toggle('low', left < 5000);
}, 200);

// gợi ý ngay trên tay bài: lúc nào cũng nói rõ bạn cần làm gì
function renderHint(turnP, nextId) {
  const h = $('#handHint');
  h.className = 'hand-hint';
  if (S.phase !== 'playing') { h.textContent = ''; return; }
  let text;
  if (myTurn()) {
    h.classList.add(S.pending ? 'alert' : 'mine');
    if (S.pending) text = S.playable.length ? `Bị phạt +${S.pending}! Đỡ bằng lá cộng, hoặc bấm chồng bài nhận ${S.pending} lá` : `Bị phạt +${S.pending} — bấm chồng bài để nhận ${S.pending} lá`;
    else if (S.hand.length === 2 && !me()?.called && S.playable.length) { h.className = 'hand-hint alert'; text = '📣 Còn 2 lá — bấm LAST CARD! trước khi đánh, không sẽ bị bắt lỗi'; }
    else if (S.drawn) text = 'Lá vừa bốc đánh được! Bấm vào nó, hoặc bấm "Bỏ lượt"';
    else if (selected) text = 'Chạm lần nữa để đánh lá này';
    else if (S.playable.length) text = isTouch() ? 'Chạm vào lá đang sáng để chọn, chạm lần nữa để đánh' : 'Bấm vào một lá đang sáng để đánh';
    else text = 'Không có lá hợp lệ — bấm chồng bài để bốc';
  } else if (S.playable.length) {
    h.classList.add('mine');
    text = '⚡ Bạn có lá giống hệt — bấm vào để chặn ngang!';
  } else {
    text = `Đang chờ ${sn(turnP?.name || '', 20)}…${nextId === S.you ? ' Bạn là người tiếp theo' : ''}`;
  }
  h.textContent = text;
}

// mũi tên từ giữa bàn chỉ vào người đang đánh
let ptrAngle = null;
function updatePointer() {
  const ptr = $('#turnPtr');
  const seat = S && S.phase === 'playing' && S.turnId && seatEl(S.turnId);
  if (!seat) { ptr.classList.add('hidden'); return; }
  ptr.classList.remove('hidden');
  const t = $('#table').getBoundingClientRect();
  const s = seat.querySelector('.avatar').getBoundingClientRect();
  let a = (Math.atan2(s.top + s.height / 2 - (t.top + t.height / 2), s.left + s.width / 2 - (t.left + t.width / 2)) * 180) / Math.PI;
  if (ptrAngle !== null) a = ptrAngle + ((((a - ptrAngle) % 360) + 540) % 360) - 180;
  ptrAngle = a;
  ptr.style.setProperty('--r', $('#dirRing').offsetWidth * 0.42 + 'px');
  ptr.style.transform = `rotate(${a}deg)`;
  ptr.classList.toggle('mine', S.turnId === S.you);
}
window.addEventListener('resize', () => S && S.phase === 'playing' && updatePointer());

// ---------- thao tác ----------
let pickingCard = null;
const revealAt = new Map(); // id lá → lúc hiện ra (bốc từ từ từng lá)
let nextReveal = null; // sau đổi/chuyền bài: lá mới hiện nhanh hơn, ngay khi animation xong
let selected = null;
// Chạm bằng ngón tay: chạm 1 lần để chọn, chạm lần nữa để đánh (tránh bấm nhầm khi lá xếp chồng). Chuột: bấm là đánh.
let lastPointer = matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse';
$('#hand').addEventListener('pointerdown', (e) => { lastPointer = e.pointerType || 'mouse'; });
const isTouch = () => lastPointer === 'touch';
function whyNot(c) {
  const top = S.pile[S.pile.length - 1];
  if (S.drawn) return 'Bạn chỉ được đánh lá vừa bốc, hoặc bấm "Bỏ lượt"';
  if (S.pending) return `Đang bị phạt +${S.pending}: chỉ đỡ được bằng ${top.value === 'draw2' ? 'lá +2 hoặc +4' : 'lá +4'}`;
  return `Cần lá màu ${COLOR_VI[S.color]}${top.color !== 'wild' ? ` hoặc ${LABEL_OF(top)}` : ''}, hoặc lá Đổi màu`;
}
$('#hand').addEventListener('click', async (e) => {
  const el = e.target.closest('.card'); if (!el || !S || S.phase !== 'playing') return;
  const card = S.hand.find((c) => c.id === el.dataset.id); if (!card) return;
  if (!el.classList.contains('ok')) {
    if (myTurn()) { el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); toast(whyNot(card), 'error'); SND.bad(); }
    return;
  }
  if (isTouch() && selected !== card.id) {
    selected = card.id;
    $$('#hand .card').forEach((c) => c.classList.toggle('sel', c === el));
    renderHint(S.players.find((p) => p.id === S.turnId));
    SND.pop();
    return;
  }
  selected = null;
  pickingCard = card.id;
  let color, target;
  if (card.color === 'wild') { color = await pickColor(); if (!color) return; }
  if (S.settings.sevenZero && card.value === '7' && S.hand.length > 1) { target = await pickTarget(); if (!target) return; }
  send('play', { cardId: card.id, color, target });
});

function pickColor() {
  return new Promise((resolve) => {
    const counts = {}; for (const c of S.hand) if (c.color !== 'wild' && c.id !== pickingCard) counts[c.color] = (counts[c.color] || 0) + 1;
    const best = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
    const box = openModal(`<h2>Chọn màu tiếp theo</h2><p class="pick-sub">Cả bàn sẽ phải đánh theo màu bạn chọn</p><div class="color-pick">${Object.keys(COLOR_VI).map((c) =>
      `<button data-c="${c}" class="${c === best ? 'rec' : ''}" style="background:${COLOR_HEX[c]}">${COLOR_VI[c]}<small>Bạn có ${counts[c] || 0} lá</small></button>`).join('')}</div>
      <div class="modal-actions"><button class="ghost" id="mCancel">Huỷ</button></div>`, { kind: 'color' });
    box.querySelector('.color-pick').onclick = (e) => { const b = e.target.closest('[data-c]'); if (b) { closeModal(); resolve(b.dataset.c); } };
    $('#mCancel').onclick = () => { closeModal(); resolve(null); };
    $('#modal').addEventListener('click', function h(e) { if (e.target.id === 'modal') resolve(null); $('#modal').removeEventListener('click', h); });
  });
}
function pickTarget() {
  return new Promise((resolve) => {
    const others = S.players.map((p, i) => ({ p, i })).filter(({ p }) => p.id !== S.you).sort((a, b) => (a.p.count < 0 ? 99 : a.p.count) - (b.p.count < 0 ? 99 : b.p.count));
    const box = openModal(`<h2>Đổi bài với ai?</h2><p class="pick-sub">Bạn và người đó đổi toàn bộ bài cho nhau · ít lá nhất ở trên cùng</p><div class="target-pick">${others.map(({ p, i }) =>
      `<button data-t="${esc(p.id)}">${avatarHTML(p, i)}<span style="flex:1" title="${esc(p.name)}">${esc(p.name)}</span><b>${num(p.count)} lá</b></button>`).join('')}</div>
      <div class="modal-actions"><button class="ghost" id="mCancel">Huỷ</button></div>`, { kind: 'target' });
    box.querySelector('.target-pick').onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) { closeModal(); resolve(b.dataset.t); } };
    $('#mCancel').onclick = () => { closeModal(); resolve(null); };
  });
}

$('#deck').onclick = () => { if (myTurn() && !S.drawn) send('draw'); };
$('#passBtn').onclick = () => send('pass');
$('#lastBtn').onclick = () => send('callLast');
$('#seats').addEventListener('click', (e) => { const b = e.target.closest('[data-catch]'); if (b) send('catch', b.dataset.catch); });
$('#leaveGame').onclick = () => {
  if (S?.phase === 'playing' && !confirm('Rời khỏi ván đang chơi? Bài của bạn sẽ bị trả về chồng bài.')) return;
  localStorage.removeItem('lc_room');
  send('leaveRoom');
};
$('#muteBtn').onclick = () => { muted = !muted; localStorage.setItem('lc_mute', muted ? '1' : '0'); syncMute(); SND.pop(); };
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || !S || S.phase !== 'playing') return;
  if (e.key === ' ' || e.key === 'd') { e.preventDefault(); $('#deck').click(); }
  if (e.key === 'l') $('#lastBtn').click();
  if (e.key === 'p' && S.drawn) $('#passBtn').click();
});

const EMOTES = ['😂', '😡', '😎', '😭', '👍', '🔥', '🤡', '💀', '🤣', '🫠', '🙈', '😤', '🥶', '💅', '👀', '🎉'];
$('#emotes').innerHTML = EMOTES.map((e) => `<button data-e="${e}">${e}</button>`).join('');
$('#emotes').insertAdjacentHTML('beforeend', '<div class="meme-bar"><button id="memeUpBtn" type="button">＋ Tải GIF lên</button><input id="memeFile" type="file" accept="image/gif" class="hidden"></div><div id="memeList" class="meme-list"></div>');
$('#emoteBtn').onclick = () => { $('#emotes').classList.toggle('hidden'); if (!$('#emotes').classList.contains('hidden')) send('listMemes'); };
$('#memeUpBtn').onclick = () => $('#memeFile').click();
$('#memeFile').addEventListener('change', (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  if (f.type !== 'image/gif') return toast('Chỉ nhận file GIF', 'error');
  if (f.size > 600 * 1024) return toast('GIF quá lớn (tối đa 600KB)', 'error');
  const fr = new FileReader();
  fr.onload = () => { send('uploadMeme', fr.result); toast('Đã gửi GIF!'); };
  fr.readAsDataURL(f);
});
socket.on('memes', (ids) => {
  $('#memeList').innerHTML = ids.map((id) => `<button data-m="${id}"><img src="/meme/${id}.gif" alt="GIF"></button>`).join('') || '<span class="hint">Chưa có GIF nào — tải lên để dùng</span>';
});
let lastEmote = 0;
$('#emotes').onclick = (e) => {
  const b = e.target.closest('[data-e],[data-m]'); if (!b) return;
  $('#emotes').classList.add('hidden');
  if (Date.now() - lastEmote < 1200) return;
  lastEmote = Date.now(); send('emote', b.dataset.m ? 'meme:' + b.dataset.m : b.dataset.e);
};

function showResults(force) {
  if (!S || !S.results) return;
  if (!force && modalKind && modalKind !== 'results') return;
  const w = S.players.find((p) => p.id === S.winner);
  const host = isHost();
  const rows = S.results.map((r, i) => `<tr class="${r.id === S.winner ? 'win' : ''}"><td>${i + 1}</td><td>${esc(r.name)}${r.id === S.you ? ' (bạn)' : ''}</td><td class="r">${r.cards}</td><td class="r">${r.points}</td><td class="r"><b>${r.score}</b></td></tr>`).join('');
  openModal(`<p class="winner-title">🏆 ${esc(w ? (w.id === S.you ? 'Bạn' : w.name) : '')} thắng!</p>
    <p class="winner-sub">Người thắng nhận tổng điểm bài còn trên tay người khác</p>
    <table class="results"><tr><th>#</th><th>Người chơi</th><th class="r">Lá còn</th><th class="r">Điểm tay</th><th class="r">Tổng</th></tr>${rows}</table>
    <div class="modal-actions">${host
      ? '<button class="ghost" id="toLobby">Về phòng chờ</button><button class="btn" id="again">Ván tiếp</button>'
      : '<span class="hint">Đang chờ chủ phòng mở ván tiếp…</span>'}
      <button class="ghost" id="closeRes">Xem bàn</button></div>`, { kind: 'results' });
  const a = $('#again'); if (a) a.onclick = () => send('start');
  const l = $('#toLobby'); if (l) l.onclick = () => send('lobby');
  $('#closeRes').onclick = closeModal;
}

// ---------- hiệu ứng ----------
const DRAW_GAP = 380; // ms giữa mỗi lá khi bốc
const REDUCE = matchMedia('(prefers-reduced-motion: reduce)').matches;
const ALL = () => Object.values(COLOR_HEX);
const centerOf = (el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
const canFx = () => !document.hidden && !REDUCE;
function burst(el, colors, n = 22, { dist = 130, gravity = 50, scale = 1, dur = 1400 } = {}) {
  if (!el || !canFx()) return;
  const [cx, cy] = Array.isArray(el) ? el : centerOf(el);
  const layer = $('#fx');
  n = Math.min(Math.ceil(n * 0.5), 70 - layer.childElementCount);
  for (let i = 0; i < n; i++) {
    const p = document.createElement('i');
    const kind = Math.random();
    p.className = 'pt' + (kind < 0.3 ? ' star' : kind < 0.55 ? ' strip' : '');
    const s = (6 + Math.random() * 12) * scale;
    const col = colors[i % colors.length];
    p.style.cssText = `left:${cx}px;top:${cy}px;width:${s}px;height:${kind >= 0.3 && kind < 0.55 ? s * 0.4 : s}px;background:${col}`;
    layer.appendChild(p);
    const a = Math.random() * Math.PI * 2, d = dist * (0.35 + Math.random());
    const dx = Math.cos(a) * d, dy = Math.sin(a) * d;
    p.animate([
      { transform: 'translate(-50%,-50%) scale(1)', opacity: 1 },
      { transform: `translate(calc(-50% + ${dx * 0.8}px),calc(-50% + ${dy * 0.8}px)) scale(1) rotate(${Math.random() * 300}deg)`, opacity: 1, offset: 0.55 },
      { transform: `translate(calc(-50% + ${dx}px),calc(-50% + ${dy + gravity}px)) scale(.2) rotate(${Math.random() * 720}deg)`, opacity: 0 },
    ], { duration: dur * (0.7 + Math.random() * 0.6), easing: 'cubic-bezier(.12,.75,.3,1)' }).onfinish = () => p.remove();
  }
}
function shockwave(el, color, size = 260) {
  if (!el || !canFx()) return;
  const [cx, cy] = centerOf(el);
  const s = document.createElement('div');
  s.className = 'shock'; s.style.cssText = `left:${cx}px;top:${cy}px;--sc:${color};width:${size}px;height:${size}px`;
  $('#fx').appendChild(s);
  s.animate([{ transform: 'translate(-50%,-50%) scale(.15)', opacity: 1 }, { transform: 'translate(-50%,-50%) scale(1.2)', opacity: 0 }],
    { duration: 1000, easing: 'cubic-bezier(.2,.7,.3,1)' }).onfinish = () => s.remove();
}
function rainbow(el, size = 340) {
  if (!el || !canFx()) return;
  const [cx, cy] = centerOf(el);
  const r = document.createElement('div');
  r.className = 'rainbow'; r.style.cssText = `left:${cx}px;top:${cy}px;width:${size}px;height:${size}px`;
  $('#fx').appendChild(r);
  r.animate([{ transform: 'translate(-50%,-50%) scale(.2) rotate(0)', opacity: 0 }, { opacity: 0.9, offset: 0.3 }, { transform: 'translate(-50%,-50%) scale(1.3) rotate(540deg)', opacity: 0 }],
    { duration: 1700, easing: 'ease-out' }).onfinish = () => r.remove();
}
function flash(color, dur = 800) {
  if (!canFx()) return;
  const f = document.createElement('div');
  f.className = 'flash'; f.style.setProperty('--fc', color);
  $('#fx').appendChild(f);
  f.animate([{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 0 }], { duration: dur }).onfinish = () => f.remove();
}
function shake(el = $('#table'), px = 10) {
  if (!el || !canFx()) return;
  el.animate([0, 1, 2, 3, 4, 5].map((i) => ({ transform: `translate(${(i % 2 ? -1 : 1) * px * (1 - i / 6)}px,${(i % 3 - 1) * px * 0.5}px)` })).concat([{ transform: 'none' }]), { duration: 650 });
}
function bigText(text, color) {
  if (!canFx()) return;
  const t = document.createElement('div');
  t.className = 'big-text'; t.textContent = text; t.style.setProperty('--tc', color);
  $('#fx').appendChild(t);
  t.animate([{ transform: 'translate(-50%,-50%) scale(.3) rotate(-12deg)', opacity: 0 }, { transform: 'translate(-50%,-50%) scale(1.15) rotate(3deg)', opacity: 1, offset: 0.25 },
    { transform: 'translate(-50%,-50%) scale(1) rotate(0)', opacity: 1, offset: 0.7 }, { transform: 'translate(-50%,-60%) scale(1.05)', opacity: 0 }],
    { duration: 1800, easing: 'cubic-bezier(.2,1.2,.4,1)' }).onfinish = () => t.remove();
}
function fireworks(times = 7) {
  for (let i = 0; i < times; i++) {
    setTimeout(() => {
      const pt = [innerWidth * (0.15 + Math.random() * 0.7), innerHeight * (0.15 + Math.random() * 0.45)];
      const col = ALL()[i % 4];
      burst(pt, [col, '#fff', col], 34, { dist: 170, gravity: 90, dur: 1300 });
    }, i * 260);
  }
}
function waveFelt(color) {
  if (!canFx()) return;
  const w = document.createElement('div');
  w.className = 'wave'; w.style.setProperty('--wc', color);
  $('#felt').appendChild(w);
  setTimeout(() => w.remove(), 1700);
}
const bannerQ = [];
let bannerTimer = null, bannerKey = null;
function banner(title, sub = '', icon = '', color = '#ffcf3f', key = null, ms = 2300) {
  if (document.hidden) return;
  bannerQ.push({ title, sub, icon, color, key, ms });
  if (bannerQ.length > 3) bannerQ.shift();
  // thông báo "lượt của bạn" nhường chỗ ngay cho sự kiện mới
  if (bannerTimer && bannerKey === 'myturn' && key !== 'myturn') { clearTimeout(bannerTimer); nextBanner(); }
  else if (!bannerTimer) nextBanner();
}
function nextBanner() {
  const b = bannerQ.shift();
  const el = $('#banner');
  bannerKey = b ? b.key : null;
  if (!b) { bannerTimer = null; el.innerHTML = ''; return; }
  el.innerHTML = `<div class="banner-inner" style="--bc:${b.color};animation-duration:${b.ms}ms"><span class="b-icon">${b.icon}</span><div class="b-text"><b>${esc(b.title)}</b>${b.sub ? `<small>${esc(b.sub)}</small>` : ''}</div></div>`;
  bannerTimer = setTimeout(nextBanner, bannerQ.length ? Math.min(b.ms, 1700) : b.ms);
}
const who = (id) => (id === S.you ? 'Bạn' : sn(pName(id)));
function spotlight(ids, ms) {
  const g = $('#game');
  for (const s of $$('.seat')) s.classList.toggle('spot', ids.includes(s.dataset.pid));
  g.classList.add('spotlight');
  clearTimeout(spotlight.t);
  spotlight.t = setTimeout(() => { g.classList.remove('spotlight'); $$('.seat.spot').forEach((s) => s.classList.remove('spot')); }, ms);
}
function handFrom(text) {
  const el = $('#handFrom');
  el.textContent = text;
  el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  clearTimeout(handFrom.t);
  handFrom.t = setTimeout(() => el.classList.remove('show'), 6000);
}
function pulseSeat(id, cls, ms = 900) {
  const s = seatEl(id); if (!s) return;
  s.classList.remove(cls); void s.offsetWidth; s.classList.add(cls);
  setTimeout(() => s.classList.remove(cls), ms);
}
function seatEl(id) { return document.querySelector(`.seat[data-pid="${CSS.escape(id)}"]`); }
function bubble(id, text, big = false, ms = 2900) {
  const s = seatEl(id); if (!s) return;
  const b = document.createElement('div');
  b.className = 'bubble' + (big ? ' big' : '');
  if (String(text).startsWith('meme:')) b.innerHTML = `<img class="gif" src="/meme/${esc(text.slice(5))}.gif" alt="">`;
  else b.textContent = text;
  b.style.animationDuration = ms + 'ms';
  s.querySelector('.fxl').appendChild(b);
  setTimeout(() => b.remove(), ms + 100);
}
function fly(fromEl, toEl, html, delay = 0, spin = 0, duration = 750, bend = 0) {
  if (!fromEl || !toEl || document.hidden) return;
  const a = fromEl.getBoundingClientRect(), b = toEl.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'flyer'; el.innerHTML = html;
  document.body.appendChild(el);
  const c = el.firstElementChild;
  const w = c.offsetWidth, h = c.offsetHeight;
  const x0 = a.left + a.width / 2 - w / 2, y0 = a.top + a.height / 2 - h / 2;
  const x1 = b.left + b.width / 2 - w / 2, y1 = b.top + b.height / 2 - h / 2;
  const s1 = b.width / w || 1;
  const frames = [{ transform: `translate(${x0}px,${y0}px) scale(.6) rotate(${-spin}deg)`, opacity: 0.6 }];
  if (bend) { // điểm giữa lệch vuông góc → đường bay cong, dễ nhìn hướng đi
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy) || 1;
    frames.push({ transform: `translate(${(x0 + x1) / 2 - (dy / len) * bend}px,${(y0 + y1) / 2 + (dx / len) * bend}px) scale(1.1) rotate(0deg)`, opacity: 1, offset: 0.5 });
  }
  frames.push({ transform: `translate(${x1}px,${y1}px) scale(${Math.min(1.25, s1)}) rotate(${spin}deg)`, opacity: 1 });
  el.animate(frames, { duration, delay, easing: bend ? 'ease-in-out' : 'cubic-bezier(.2,.8,.25,1)', fill: 'both' }).onfinish = () => el.remove();
}
function confetti() {
  if (document.hidden) return;
  const cols = Object.values(COLOR_HEX);
  for (let i = 0; i < 90; i++) {
    const c = document.createElement('div');
    c.className = 'confetti';
    c.style.left = Math.random() * 100 + 'vw';
    c.style.background = cols[i % 4];
    c.style.animationDuration = 1.8 + Math.random() * 1.8 + 's';
    c.style.animationDelay = Math.random() * 0.6 + 's';
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 4500);
  }
}

function onFx(f) {
  if (!S) return;
  const from = (id) => (id === S.you ? $('#hand') : seatEl(id)?.querySelector('.avatar'));
  switch (f.type) {
    case 'start':
      if (modalKind === 'results') closeModal();
      ptrAngle = null;
      rainbow($('#pile'), 420);
      banner('CHIA BÀI!', `Ván ${f.round} bắt đầu`, '🃏', '#2f7fe6');
      if (f.twists && f.twists.length) banner('🎲 LUẬT MỚI CỦA VÁN', f.twists.map((t) => t.icon + ' ' + t.name).join('  ·  '), '🎲', '#a35cf0', 'rules', 3800);
      break;
    case 'play': {
      if (f.pid === S.you) {
        for (let i = bannerQ.length - 1; i >= 0; i--) if (bannerQ[i].key === 'myturn') bannerQ.splice(i, 1);
        if (bannerKey === 'myturn') { clearTimeout(bannerTimer); nextBanner(); }
      }
      const src = f.pid === S.you ? (document.querySelector(`#hand [data-id="${f.card.id}"]`) || $('#hand')) : from(f.pid);
      fly(src, $('#pile'), cardHTML(f.card), 0, 12, 750);
      SND.play();
      setTimeout(() => {
        const pile = $('#pile');
        const cols = f.card.color === 'wild' ? ALL() : [COLOR_HEX[f.card.color], '#ffffff', COLOR_HEX[f.card.color]];
        const strong = ['draw2', 'wild4'].includes(f.card.value);
        burst(pile, cols, strong ? 46 : f.card.color === 'wild' || !/^\d$/.test(f.card.value) ? 30 : 18, { dist: strong ? 210 : 140 });
        shockwave(pile, f.card.color === 'wild' ? COLOR_HEX[f.color] : COLOR_HEX[f.card.color], strong ? 380 : 260);
        if (f.card.color === 'wild') rainbow(pile);
        if (strong) {
          shake($('#table'), f.card.value === 'wild4' ? 14 : 9); flash('rgba(232,67,79,.55)');
          const total = (S.pending || 0) + (f.card.value === 'wild4' ? 4 : 2);
          bigText(S.pending ? `COMBO +${total}` : `+${total}`, S.pending ? '#ff7b2e' : '#e8434f');
        }
      }, 700);
      if (f.jump) banner(`${who(f.pid)} CHẶN NGANG!`, 'Đánh lá giống hệt khi chưa tới lượt', '⚡', '#a35cf0');
      if (f.card.value === 'draw2' || f.card.value === 'wild4') bubble(f.pid, f.card.value === 'wild4' ? '+4!' : '+2!', true);
      if (f.card.color === 'wild') banner(`ĐỔI MÀU → ${COLOR_VI[f.color].toUpperCase()}`, `${who(f.pid)} chọn màu ${COLOR_VI[f.color]}`, f.card.value === 'wild4' ? '+4' : '🎨', COLOR_HEX[f.color]);
      break;
    }
    case 'draw':
      for (let i = 0; i < Math.min(f.n, 8); i++) {
        fly($('#deck'), from(f.pid), backHTML(), i * DRAW_GAP, 10, 900, 30);
        setTimeout(SND.draw, i * DRAW_GAP);
      }
      break;
    case 'penalty':
      pulseSeat(f.pid, 'hit', 800);
      burst(seatEl(f.pid)?.querySelector('.avatar'), ['#e8434f', '#ff7b2e', '#fff'], 24 + f.n * 3, { dist: 120 });
      banner(`${who(f.pid)} +${f.n} LÁ`, f.skip ? 'Bốc phạt và mất lượt' : 'Bốc lá phạt', `+${f.n}`, '#e8434f');
      SND.caught();
      break;
    case 'last': {
      bubble(f.pid, '📣 LAST CARD!'); SND.last();
      const s = seatEl(f.pid)?.querySelector('.avatar');
      burst(s, ['#ffcf3f', '#fff', '#ff7b2e'], 30, { dist: 130 });
      shockwave(s, '#ffcf3f', 220);
      bigText('LAST CARD!', '#ffcf3f'); shake($('#table'), 5);
      break;
    }
    case 'caught':
      bubble(f.tid, '🚨 +2');
      pulseSeat(f.tid, 'hit', 800);
      burst(seatEl(f.tid)?.querySelector('.avatar'), ['#e8434f', '#fff'], 30, { dist: 120 });
      flash('rgba(232,67,79,.45)');
      banner(`${who(f.tid)} BỊ BẮT LỖI!`, `Quên hô LAST CARD — ${who(f.pid)} bắt được, phạt 2 lá`, '🚨', '#e8434f');
      SND.caught();
      break;
    case 'skip':
      pulseSeat(f.pid, 'skipped', 2000);
      shockwave(seatEl(f.pid)?.querySelector('.avatar'), '#e8434f', 180);
      banner(`${who(f.pid)} MẤT LƯỢT`, 'Bị lá Cấm chặn', '⊘', '#e8434f');
      break;
    case 'reverse': {
      const r = $('#dirRing');
      r.classList.remove('flip'); void r.offsetWidth; r.classList.add('flip');
      setTimeout(() => { burst($('#dirRing'), ALL(), 36, { dist: 220, gravity: 0 }); shockwave($('#dirRing'), COLOR_HEX[S.color] || '#fff', 420); }, 300);
      bigText('⇄', COLOR_HEX[S.color] || '#a35cf0');
      banner('ĐẢO CHIỀU!', f.dir === 1 ? 'Giờ đi theo chiều kim đồng hồ ↻' : 'Giờ đi ngược chiều kim đồng hồ ↺', '⇄', COLOR_HEX[S.color] || '#a35cf0');
      break;
    }
    case 'swap': {
      const mine = f.a === S.you || f.b === S.you;
      holdState(2300);
      spotlight([f.a, f.b], 2800);
      const a = from(f.a), b = from(f.b);
      for (let i = 0; i < (f.nb < 0 ? 4 : Math.min(f.nb, 7)); i++) fly(a, b, backHTML(), 350 + i * 150, 20, 1300, 80);
      for (let i = 0; i < (f.na < 0 ? 4 : Math.min(f.na, 7)); i++) fly(b, a, backHTML(), 425 + i * 150, -20, 1300, 80);
      pulseSeat(f.a, 'swapping', 1800); pulseSeat(f.b, 'swapping', 1800);
      bubble(f.a, `nhận ${num(f.na)} lá của ${who(f.b)}`, false, 3200);
      bubble(f.b, `nhận ${num(f.nb)} lá của ${who(f.a)}`, false, 3200);
      setTimeout(() => { burst(a, ['#a35cf0', '#f0559a', '#fff'], 30); burst(b, ['#a35cf0', '#f0559a', '#fff'], 30); }, 1700);
      const sub = f.a === S.you ? `Bạn nhận ${num(f.na)} lá từ ${who(f.b)}`
        : f.b === S.you ? `${who(f.a)} lấy bài của bạn · Bạn nhận ${num(f.nb)} lá từ ${who(f.a)}`
        : `${who(f.a)} nhận ${num(f.na)} lá · ${who(f.b)} nhận ${num(f.nb)} lá`;
      banner(`🔁 ${who(f.a)} ⇄ ${who(f.b)}`, sub, '7', '#a35cf0', 'swap', 3400);
      SND.swap();
      if (mine) { handFrom(`🔁 Bài mới của bạn — nhận từ ${who(f.a === S.you ? f.b : f.a)}`); nextReveal = { start: 150, gap: 110 }; }
      break;
    }
    case 'rotate': {
      holdState(2500);
      const n = S.players.length;
      spotlight(S.players.map((p) => p.id), 3000);
      S.players.forEach((p, i) => {
        const to = S.players[(i + f.dir + n) % n];
        const src = S.players[(i - f.dir + n) % n];
        for (let k = 0; k < 3; k++) fly(from(p.id), from(to.id), backHTML(), 350 + k * 200, 15 * f.dir, 1400, 45 * f.dir);
        pulseSeat(p.id, 'swapping', 1800);
        bubble(p.id, `← ${num(f.counts[p.id])} lá của ${who(src.id)}`, false, 3400);
      });
      setTimeout(() => S.players.forEach((p) => burst(from(p.id), ['#a35cf0', '#14a9bd', '#fff'], 14, { dist: 80 })), 1800);
      rainbow($('#pile'), 480);
      const myI = S.players.findIndex((p) => p.id === S.you);
      const srcMe = S.players[(myI - f.dir + n) % n];
      banner('🌀 CHUYỀN BÀI!', `Bạn nhận ${num(f.counts[S.you])} lá từ ${who(srcMe.id)} ${f.dir === 1 ? '↻' : '↺'}`, '0', '#a35cf0', 'swap', 3400);
      SND.swap();
      handFrom(`🌀 Bài mới của bạn — nhận từ ${who(srcMe.id)}`);
      nextReveal = { start: 150, gap: 110 };
      break;
    }
    case 'twist':
      bubble(f.pid, `${f.icon} ${f.text}`, false, 3400);
      burst(seatEl(f.pid)?.querySelector('.avatar'), ['#ffcf3f', '#fff', '#a35cf0'], 18, { dist: 90 });
      break;
    case 'fourswap':
      banner('SỐ 4! ĐỔI CHỖ', 'Bịt mắt 1 vòng — che tên và cả số lá của mọi người', '🙈', '#ff7b2e', 'four', 3200);
      burst([innerWidth / 2, innerHeight / 2], ['#ff7b2e', '#ffcf3f', '#fff'], 60, { dist: 260 });
      break;
    case 'emote': {
      bubble(f.pid, f.e, true);
      const s = seatEl(f.pid)?.querySelector('.avatar');
      if (s && canFx()) {
        const [cx, cy] = centerOf(s);
        for (let i = 0; i < 7; i++) {
          const gif = String(f.e).startsWith('meme:');
          const e = document.createElement(gif ? 'img' : 'span');
          e.className = 'emo';
          if (gif) { e.src = `/meme/${esc(f.e.slice(5))}.gif`; e.alt = ''; e.style.width = '90px'; }
          else e.textContent = f.e;
          e.style.cssText += `;left:${cx}px;top:${cy}px;${gif ? '' : `font-size:${22 + Math.random() * 22}px`}`;
          $('#fx').appendChild(e);
          e.animate([{ transform: 'translate(-50%,-50%) scale(.4)', opacity: 0 }, { opacity: 1, offset: 0.15 },
            { transform: `translate(calc(-50% + ${(Math.random() - 0.5) * 160}px),calc(-50% - ${120 + Math.random() * 140}px)) scale(1.2) rotate(${(Math.random() - 0.5) * 60}deg)`, opacity: 0 }],
            { duration: 1800 + Math.random() * 900, delay: i * 90, easing: 'ease-out', fill: 'both' }).onfinish = () => e.remove();
        }
      }
      break;
    }
    case 'win':
      bubble(f.pid, '🏆', true);
      banner(f.pid === S.you ? 'BẠN THẮNG!' : `${who(f.pid)} THẮNG!`, `+${f.points} điểm`, '🏆', '#ffcf3f');
      SND.win();
      if (f.pid === S.you) { confetti(); fireworks(9); bigText('THẮNG!', '#ffcf3f'); } else fireworks(4);
      break;
  }
}

if (pendingJoin) history.replaceState(null, '', location.pathname);
})();
