// Luật chơi & trạng thái của một phòng. Không phụ thuộc socket — server gắn hooks vào.
const crypto = require('crypto');

const COLORS = ['red', 'yellow', 'green', 'blue'];
const MAX_PLAYERS = 8;
const BOT_NAMES = ['Bot Mèo', 'Bot Cún', 'Bot Gấu', 'Bot Cáo', 'Bot Thỏ', 'Bot Hổ', 'Bot Cú', 'Bot Vịt', 'Bot Khỉ'];
const TURN_TIMES = [0, 15, 20, 30, 45, 60];

const DEFAULT_SETTINGS = {
  startCards: 7,
  turnTime: 30,
  stacking: true,      // cộng dồn +2 / +4
  drawUntilPlay: false,// bốc tới khi có lá đánh được
  jumpIn: false,       // chặn ngang bằng lá giống hệt
  sevenZero: false,    // 7 = đổi bài với 1 người, 0 = xoay vòng bài
  fourSwap: true,      // số 4 = đổi chỗ ngồi ngẫu nhiên và bịt mắt (ẩn tên + số lá) 1 vòng
  randomRules: true,   // mỗi ván bốc ngẫu nhiên vài "luật lạ" mới
};

let cardSeq = 0;
const mkCard = (color, value) => ({ id: 'c' + (++cardSeq).toString(36), color, value });

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildDeck() {
  const d = [];
  for (const c of COLORS) {
    d.push(mkCard(c, '0'));
    for (let n = 1; n <= 9; n++) d.push(mkCard(c, String(n)), mkCard(c, String(n)));
    for (const v of ['skip', 'reverse', 'draw2']) d.push(mkCard(c, v), mkCard(c, v));
  }
  for (let i = 0; i < 4; i++) d.push(mkCard('wild', 'wild'), mkCard('wild', 'wild4'));
  return shuffle(d); // 108 lá
}

const isNumber = (v) => /^\d$/.test(v);
const cardPoints = (c) => (isNumber(c.value) ? +c.value : c.color === 'wild' ? 50 : 20);
const handPoints = (h) => h.reduce((s, c) => s + cardPoints(c), 0);
const LABEL = { skip: 'Cấm', reverse: 'Đảo chiều', draw2: '+2', wild: 'Đổi màu', wild4: '+4' };
const COLOR_VI = { red: 'Đỏ', yellow: 'Vàng', green: 'Xanh lá', blue: 'Xanh dương', wild: '' };

// Kho "luật lạ": mỗi ván bốc ngẫu nhiên TWISTS_PER_ROUND luật. text có thể là hàm để chèn dữ liệu của ván.
const TWISTS_PER_ROUND = 3;
const TWISTS = [
  { id: 'nine', icon: '🎁', name: 'Số 9 tặng quà', text: 'Đánh 9 → tặng 1 lá ngẫu nhiên cho người kế tiếp' },
  { id: 'five', icon: '🕵️', name: 'Số 5 rút trộm', text: 'Đánh 5 → rút trộm 1 lá của người kế tiếp' },
  { id: 'three', icon: '🪞', name: 'Số 3 gương', text: 'Đánh 3 → đảo chiều' },
  { id: 'eight', icon: '💣', name: 'Số 8 bom', text: 'Đánh 8 → mọi người khác bốc 1 lá' },
  { id: 'one', icon: '🌈', name: 'Số 1 đổi màu', text: 'Đánh 1 → màu bàn đổi ngẫu nhiên' },
  { id: 'six', icon: '🔁', name: 'Số 6 đánh tiếp', text: 'Đánh 6 → được đánh thêm 1 lượt' },
  { id: 'two', icon: '🧊', name: 'Số 2 đóng băng', text: 'Đánh 2 → người kế tiếp mất lượt' },
  { id: 'zero', icon: '🕳️', name: 'Số 0 hố đen', text: 'Đánh 0 → xả thêm 1 lá ngẫu nhiên' },
  { id: 'lucky', icon: '🍀', name: 'Màu may mắn', text: (r) => `Đánh số màu ${COLOR_VI[r.luckyColor]} → xả thêm 1 lá` },
  { id: 'wildtax', icon: '💸', name: 'Thuế lá đen', text: 'Đánh lá đổi màu → tự bốc 1 lá' },
  { id: 'heavy', icon: '🏋️', name: 'Phạt nặng', text: '+2 thành +3, +4 thành +5' },
  { id: 'fast', icon: '⚡', name: 'Ván nhanh', text: 'Chỉ phát 5 lá đầu' },
  { id: 'rush', icon: '⏱️', name: 'Tốc độ', text: 'Thời gian mỗi lượt giảm nửa' },
  { id: 'hidden', icon: '🙈', name: 'Bài úp', text: 'Không thấy số lá của người khác' },
];
const cardName = (c) => `${LABEL[c.value] || c.value}${c.color !== 'wild' ? ' ' + COLOR_VI[c.color] : ''}`;

class GameError extends Error {}
const fail = (m) => { throw new GameError(m); };

class Room {
  constructor({ code, name, hostId, isPublic }, hooks) {
    Object.assign(this, { code, name, hostId, isPublic: !!isPublic, hooks });
    this.players = [];
    this.settings = { ...DEFAULT_SETTINGS };
    this.phase = 'lobby'; // lobby | playing | ended
    this.deck = []; this.discard = [];
    this.color = null; this.turn = 0; this.dir = 1; this.pending = 0; this.drawn = null;
    this.turnEndsAt = 0; this.round = 0; this.winner = null; this.results = null;
    this.twists = []; this.luckyColor = 'red'; this.blindLeft = 0; this.turnTotal = 0;
    this.log = []; this.chat = [];
    this.timer = this.botTimer = this.catchTimer = null;
    this.createdAt = Date.now();
  }

  // ---------- tiện ích ----------
  get top() { return this.discard[this.discard.length - 1]; }
  player(pid) { return this.players.find((p) => p.id === pid); }
  current() { return this.players[this.turn]; }
  humans() { return this.players.filter((p) => !p.bot); }
  update() { this.hooks.update(this); }
  fx(f) { this.hooks.fx(this, f); }
  safe(fn) { try { fn(); } catch (e) { if (!(e instanceof GameError)) console.error(e); } }
  addLog(text) { this.log.push({ t: Date.now(), text }); if (this.log.length > 60) this.log.shift(); }
  addChat(pid, text) {
    const p = this.player(pid); if (!p) return;
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!text) return;
    this.chat.push({ t: Date.now(), pid, name: p.name, text });
    if (this.chat.length > 80) this.chat.shift();
    this.update();
  }
  clearTimers() { clearTimeout(this.timer); clearTimeout(this.botTimer); clearTimeout(this.catchTimer); }
  destroy() { this.clearTimers(); }

  // ---------- phòng chờ ----------
  addPlayer({ id, name, bot, avatar }) {
    if (this.player(id)) return;
    if (this.phase === 'playing') fail('Phòng đang chơi, đợi ván sau nhé');
    if (this.players.length >= MAX_PLAYERS) fail('Phòng đã đủ 8 người');
    this.players.push({ id, name, bot: !!bot, avatar: avatar || '', connected: true, hand: [], called: false, score: 0 });
    this.addLog(`${name} đã vào phòng`);
    this.update();
  }

  addBot() {
    if (this.phase === 'playing') fail('Không thể thêm bot khi đang chơi');
    const used = new Set(this.players.map((p) => p.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || 'Bot ' + (this.players.length + 1);
    this.addPlayer({ id: 'bot-' + crypto.randomUUID().slice(0, 8), name, bot: true });
  }

  removePlayer(pid) {
    const idx = this.players.findIndex((p) => p.id === pid);
    if (idx < 0) return;
    const [p] = this.players.splice(idx, 1);
    if (this.hostId === pid) this.hostId = this.humans()[0]?.id || null;
    this.addLog(`${p.name} đã rời phòng`);
    if (this.phase === 'playing') {
      this.deck.unshift(...p.hand);
      if (this.players.length < 2) {
        if (this.players.length === 1) return this.endRound(this.players[0]);
        this.clearTimers(); this.phase = 'lobby'; return this.update();
      }
      if (idx < this.turn) this.turn--;
      else if (idx === this.turn) {
        if (this.dir === -1) this.turn--;
        this.turn = (this.turn + this.players.length) % this.players.length;
        return this.startTurn();
      }
      this.turn %= this.players.length;
    }
    this.update();
  }

  setConnected(pid, v) {
    const p = this.player(pid); if (!p) return;
    p.connected = v;
    if (v) p.away = false;
    if (this.phase === 'playing' && this.current() === p) this.scheduleBot();
    this.update();
  }

  updateSettings(s = {}) {
    if (this.phase === 'playing') fail('Không thể đổi luật khi đang chơi');
    const n = parseInt(s.startCards, 10);
    if (Number.isFinite(n)) this.settings.startCards = Math.min(15, Math.max(3, n));
    const t = parseInt(s.turnTime, 10);
    if (TURN_TIMES.includes(t)) this.settings.turnTime = t;
    for (const k of ['stacking', 'drawUntilPlay', 'jumpIn', 'sevenZero', 'fourSwap', 'randomRules']) if (typeof s[k] === 'boolean') this.settings[k] = s[k];
    this.update();
  }

  // ---------- ván chơi ----------
  start() {
    if (this.phase === 'playing') fail('Ván đang diễn ra');
    if (this.players.length < 2) fail('Cần ít nhất 2 người chơi (có thể thêm bot)');
    this.clearTimers();
    // Xáo lại chỗ ngồi mỗi ván: vị trí ghế theo thứ tự trong mảng players
    this.players = shuffle(this.players);
    this.blindLeft = 0;
    this.twists = this.settings.randomRules ? shuffle([...TWISTS]).slice(0, TWISTS_PER_ROUND) : [];
    this.luckyColor = COLORS[crypto.randomInt(COLORS.length)];
    this.deck = buildDeck(); this.discard = [];
    for (const p of this.players) { p.hand = []; p.called = false; }
    const startN = this.hasTwist('fast') ? Math.min(5, this.settings.startCards) : this.settings.startCards;
    for (let i = 0; i < startN; i++) for (const p of this.players) p.hand.push(this.drawOne());
    let first = this.drawOne();
    while (!isNumber(first.value)) { this.deck.unshift(first); first = this.drawOne(); }
    this.discard.push(first);
    this.color = first.color; this.dir = 1; this.pending = 0; this.drawn = null;
    this.turn = crypto.randomInt(this.players.length);
    this.phase = 'playing'; this.winner = null; this.results = null; this.round++;
    this.log = []; this.addLog(`Ván ${this.round} bắt đầu! ${this.current().name} đi trước`);
    if (this.twists.length) this.addLog('🎲 Luật ván này: ' + this.twists.map((t) => t.icon + ' ' + t.name).join(' · '));
    this.fx({ type: 'start', round: this.round, twists: this.twists.map((t) => ({ icon: t.icon, name: t.name })) });
    this.startTurn();
  }

  drawOne() {
    if (!this.deck.length && this.discard.length > 1) {
      const top = this.discard.pop();
      this.deck = shuffle(this.discard);
      this.discard = [top];
      this.addLog('Đã xào lại chồng bài');
    }
    return this.deck.pop() || null;
  }

  give(p, n) {
    let got = 0;
    for (let i = 0; i < n; i++) { const c = this.drawOne(); if (!c) break; p.hand.push(c); got++; }
    if (p.hand.length > 1) p.called = false;
    if (got) this.fx({ type: 'draw', pid: p.id, n: got });
    return got;
  }

  isPlayable(card) {
    const top = this.top;
    if (this.pending > 0) {
      if (!this.settings.stacking) return false;
      if (card.value === 'wild4') return true;
      return card.value === 'draw2' && top.value === 'draw2';
    }
    if (card.color === 'wild') return true;
    return card.color === this.color || card.value === top.value;
  }

  canJumpIn(card) {
    const top = this.top;
    return this.settings.jumpIn && this.pending === 0 && card.color !== 'wild' &&
      card.color === top.color && card.value === top.value;
  }

  advance(steps = 1) {
    const n = this.players.length;
    if (this.blindLeft > 0) this.blindLeft = Math.max(0, this.blindLeft - steps);
    this.turn = (((this.turn + this.dir * steps) % n) + n) % n;
  }

  startTurn() {
    clearTimeout(this.timer);
    this.drawn = null;
    if (this.phase !== 'playing') return this.update();
    let tt = this.settings.turnTime;
    if (this.hasTwist('rush')) tt = tt ? Math.max(8, Math.round(tt / 2)) : 15;
    this.turnTotal = tt;
    this.turnEndsAt = tt ? Date.now() + tt * 1000 : 0;
    if (tt) this.timer = setTimeout(() => this.safe(() => this.onTimeout()), tt * 1000);
    this.scheduleBot();
    this.update();
  }

  scheduleBot(delay) {
    clearTimeout(this.botTimer);
    const p = this.current();
    if (!p || this.phase !== 'playing' || !(p.bot || !p.connected)) return;
    const d = (delay ?? (p.bot ? 1900 + Math.random() * 1200 : 2200)) + (this.pauseNext || 0);
    this.pauseNext = 0;
    this.botTimer = setTimeout(() => this.safe(() => this.botMove()), d);
  }

  onTimeout() {
    const p = this.current(); if (!p || this.phase !== 'playing') return;
    this.addLog(`${p.name} hết giờ`);
    if (this.pending) return this.draw(p.id);
    if (this.drawn) return this.pass(p.id);
    this.draw(p.id);
    if (this.drawn && this.current() === p) this.pass(p.id);
  }

  play(pid, cardId, chosenColor, targetId) {
    if (this.phase !== 'playing') fail('Ván chưa bắt đầu');
    const p = this.player(pid); if (!p) fail('Bạn không ở trong ván này');
    const idx = this.players.indexOf(p);
    const card = p.hand.find((c) => c.id === cardId); if (!card) fail('Bạn không có lá này');
    let jump = false;
    if (idx !== this.turn) {
      if (!this.canJumpIn(card)) fail('Chưa đến lượt bạn');
      jump = true;
    } else {
      if (this.drawn && this.drawn !== cardId) fail('Bạn chỉ được đánh lá vừa bốc hoặc bỏ lượt');
      if (!this.isPlayable(card)) fail(this.pending ? `Phải đánh lá cộng hoặc bốc ${this.pending}` : 'Lá này không hợp lệ');
    }
    if (card.color === 'wild' && !COLORS.includes(chosenColor)) fail('Hãy chọn màu');
    let target = null;
    if (this.settings.sevenZero && card.value === '7' && p.hand.length > 1) {
      target = this.player(targetId);
      if (!target || target === p) fail('Hãy chọn người để đổi bài');
    }

    // --- đánh ---
    if (jump) this.turn = idx;
    this.drawn = null;
    p.hand.splice(p.hand.indexOf(card), 1);
    this.discard.push(card);
    this.color = card.color === 'wild' ? chosenColor : card.color;
    if (p.hand.length > 1) p.called = false;
    this.fx({ type: 'play', pid, card, color: this.color, jump });
    this.addLog(`${jump ? '⚡ ' + p.name + ' chặn ngang' : p.name + ' đánh'} ${cardName(card)}${card.color === 'wild' ? ' → ' + COLOR_VI[this.color] : ''}`);

    if (p.hand.length === 0) return this.endRound(p);

    let skip = false;
    switch (card.value) {
      case 'skip': skip = true; break;
      case 'reverse':
        if (this.players.length === 2) skip = true; else this.dir *= -1;
        this.fx({ type: 'reverse', dir: this.dir });
        break;
      case 'draw2': this.pending += this.hasTwist('heavy') ? 3 : 2; break;
      case 'wild4': this.pending += this.hasTwist('heavy') ? 5 : 4; break;
      case '7':
        if (target) {
          [p.hand, target.hand] = [target.hand, p.hand];
          this.afterHandsMoved();
          this.fx({ type: 'swap', a: p.id, b: target.id, na: this.cnt(p.hand.length), nb: this.cnt(target.hand.length) });
          this.pauseNext = 2500; // chờ người chơi xem xong animation đổi bài
          this.addLog(`🔁 ${p.name} đổi bài với ${target.name}`);
        }
        break;
      case '0':
        if (this.settings.sevenZero) {
          const hands = this.players.map((x) => x.hand);
          const n = this.players.length;
          this.players.forEach((x, i) => { x.hand = hands[(((i - this.dir) % n) + n) % n]; });
          this.afterHandsMoved();
          this.fx({ type: 'rotate', dir: this.dir, counts: Object.fromEntries(this.players.map((x) => [x.id, this.cnt(x.hand.length)])) });
          this.pauseNext = 2800;
          this.addLog('🌀 Mọi người chuyền bài theo chiều chơi');
        }
        break;
    }

    const tw = this.applyTwists(p, card);
    if (tw.skip) skip = true;

    if (skip) {
      const victim = this.players[(((this.turn + this.dir) % this.players.length) + this.players.length) % this.players.length];
      this.fx({ type: 'skip', pid: victim.id });
    }
    this.advance(tw.extra && !skip ? 0 : skip ? 2 : 1);

    if (this.pending > 0 && !this.settings.stacking) {
      const v = this.current();
      this.addLog(`${v.name} bốc ${this.pending} và mất lượt`);
      this.fx({ type: 'penalty', pid: v.id, n: this.pending, skip: true });
      this.give(v, this.pending);
      this.pending = 0;
      this.advance(1);
    }
    if (card.value === '4' && this.settings.fourSwap) this.shuffleSeats();
    this.scheduleCatch();
    this.startTurn();
  }

  // Luật số 4: xáo chỗ ngồi, giữ nguyên lượt của người kế tiếp, bịt tên và số lá người khác 1 vòng
  shuffleSeats() {
    const next = this.current();
    shuffle(this.players);
    if (next) this.turn = Math.max(0, this.players.indexOf(next));
    this.blindLeft = this.players.length;
    this.fx({ type: 'fourswap' });
    this.addLog('🔀 Số 4! Đổi chỗ ngồi — 1 vòng không ai biết ai ngồi đâu, số lá cũng bị che');
  }

  afterHandsMoved() {
    // ai đang cầm đúng 1 lá sau khi đổi được tính là đã hô, cho công bằng
    for (const x of this.players) x.called = x.hand.length === 1;
  }

  draw(pid) {
    if (this.phase !== 'playing') fail('Ván chưa bắt đầu');
    const p = this.current();
    if (!p || p.id !== pid) fail('Chưa đến lượt bạn');
    if (this.drawn) fail('Bạn đã bốc rồi — đánh lá vừa bốc hoặc bỏ lượt');
    if (this.pending > 0) {
      const n = this.pending; this.pending = 0;
      this.fx({ type: 'penalty', pid: p.id, n });
      this.give(p, n);
      this.addLog(`${p.name} bốc ${n} lá phạt`);
      this.advance(1);
      return this.startTurn();
    }
    let got = 0, c = null;
    do {
      c = this.drawOne();
      if (!c) break;
      p.hand.push(c); got++;
    } while (this.settings.drawUntilPlay && !this.isPlayable(c) && got < 30);
    if (p.hand.length > 1) p.called = false;
    if (got) this.fx({ type: 'draw', pid: p.id, n: got });
    this.addLog(`${p.name} bốc ${got} lá`);
    if (c && this.isPlayable(c)) {
      this.drawn = c.id;
      if (p.bot || !p.connected) this.scheduleBot(1300 + Math.random() * 600);
      return this.update();
    }
    this.advance(1);
    this.startTurn();
  }

  pass(pid) {
    const p = this.current();
    if (this.phase !== 'playing' || !p || p.id !== pid) fail('Chưa đến lượt bạn');
    if (!this.drawn) fail('Bạn phải bốc bài trước khi bỏ lượt');
    this.addLog(`${p.name} bỏ lượt`);
    this.advance(1);
    this.startTurn();
  }

  callLast(pid) {
    const p = this.player(pid);
    if (!p || this.phase !== 'playing') return;
    if (p.called) return;
    if (p.hand.length !== 2) fail('Chỉ được hô LAST CARD khi còn đúng 2 lá');
    // Chỉ hô khi tới lượt mình (trước khi đánh lá áp chót). Bật "chặn ngang" thì được hô bất cứ lúc nào còn 2 lá,
    // vì người chặn ngang không có lượt để hô trước.
    if (this.current() !== p && !this.settings.jumpIn) fail('Chỉ được hô khi tới lượt bạn');
    p.called = true;
    this.fx({ type: 'last', pid });
    this.addLog(`📣 ${p.name}: LAST CARD!`);
    this.update();
  }

  catchPlayer(pid, targetId) {
    const p = this.player(pid), t = this.player(targetId);
    if (!p || !t || p === t || this.phase !== 'playing') return;
    if (t.hand.length !== 1 || t.called) fail('Không bắt được rồi!');
    this.give(t, 2);
    this.fx({ type: 'caught', pid, tid: t.id });
    this.addLog(`🚨 ${p.name} bắt lỗi ${t.name} quên hô — phạt 2 lá`);
    this.update();
  }

  scheduleCatch() {
    clearTimeout(this.catchTimer);
    const bots = this.players.filter((p) => p.bot);
    if (!bots.length || !this.players.some((p) => p.hand.length === 1 && !p.called)) return;
    this.catchTimer = setTimeout(() => this.safe(() => {
      for (const t of this.players) {
        if (this.phase !== 'playing' || t.hand.length !== 1 || t.called) continue;
        const catcher = this.players.find((b) => b.bot && b !== t);
        if (catcher && Math.random() < 0.8) this.catchPlayer(catcher.id, t.id);
      }
    }), 3200 + Math.random() * 3000);
  }

  botMove() {
    const p = this.current();
    if (!p || this.phase !== 'playing' || !(p.bot || !p.connected)) return;
    const options = p.hand.filter((c) => (this.drawn ? c.id === this.drawn : this.isPlayable(c)));
    if (!options.length) {
      if (this.drawn) return this.pass(p.id);
      return this.draw(p.id);
    }
    const n = this.players.length;
    const next = this.players[(((this.turn + this.dir) % n) + n) % n];
    const danger = next.hand.length <= 3;
    const score = (c) => {
      if (c.value === 'wild4') return danger ? 60 : 5;
      if (c.value === 'wild') return 10;
      if (['skip', 'draw2', 'reverse'].includes(c.value)) return danger ? 80 : 40;
      return 20 + (+c.value || 0) + (c.color === this.color ? 5 : 0);
    };
    options.sort((a, b) => score(b) - score(a));
    const card = options[0];
    const rest = p.hand.filter((c) => c !== card && c.color !== 'wild');
    const counts = {}; for (const c of rest) counts[c.color] = (counts[c.color] || 0) + 1;
    const color = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || COLORS[crypto.randomInt(4)];
    const target = this.players.filter((x) => x !== p).sort((a, b) => a.hand.length - b.hand.length)[0];
    if (p.hand.length === 2 && (Math.random() < 0.85 || !p.bot)) this.callLast(p.id);
    this.play(p.id, card.id, color, target?.id);
  }

  endRound(w) {
    this.clearTimers();
    this.phase = 'ended';
    const pts = this.players.reduce((s, p) => s + (p === w ? 0 : handPoints(p.hand)), 0);
    w.score += pts;
    this.winner = w.id;
    this.results = this.players
      .map((p) => ({ id: p.id, name: p.name, cards: p.hand.length, points: handPoints(p.hand), score: p.score }))
      .sort((a, b) => a.points - b.points);
    this.addLog(`🏆 ${w.name} thắng ván ${this.round} (+${pts} điểm)`);
    this.fx({ type: 'win', pid: w.id, points: pts });
    this.update();
  }

  // Người rớt mạng quá lâu trong ván: bot chơi thay, giữ chỗ tới khi ván kết thúc
  setAway(pid) {
    const p = this.player(pid); if (!p) return;
    p.away = true;
    this.addLog(`${p.name} mất kết nối — bot chơi thay`);
    this.update();
  }

  backToLobby() {
    if (this.phase === 'playing') fail('Ván đang diễn ra');
    this.phase = 'lobby'; this.results = null; this.winner = null;
    this.players = this.players.filter((p) => !p.away);
    if (!this.player(this.hostId)) this.hostId = this.humans()[0]?.id || null;
    this.update();
  }

  // ---------- dữ liệu gửi cho từng người ----------
  hasTwist(id) { return this.twists.some((t) => t.id === id); }
  maskCounts() { return this.blindLeft > 0 || this.hasTwist('hidden'); }
  cnt(x) { return this.maskCounts() ? -1 : x; }

  // Hiệu ứng của các "luật lạ" khi đánh một lá. Trả về { skip, extra } cho play().
  applyTwists(p, card) {
    const res = { skip: false, extra: false };
    if (!this.twists.length) return res;
    const n = this.players.length;
    const nextP = this.players[(((this.turn + this.dir) % n) + n) % n];
    const say = (t, text) => { this.fx({ type: 'twist', pid: p.id, icon: t.icon, text }); this.addLog(`${t.icon} ${p.name}: ${text}`); };
    const take = (x) => x.hand.splice(crypto.randomInt(x.hand.length), 1)[0];
    const v = card.value;
    for (const t of this.twists) {
      switch (t.id) {
        case 'nine':
          if (v === '9' && nextP !== p && p.hand.length >= 2) { nextP.hand.push(take(p)); this.afterHandsMoved(); say(t, `tặng 1 lá cho ${nextP.name}`); }
          break;
        case 'five':
          if (v === '5' && nextP !== p && nextP.hand.length >= 2) { p.hand.push(take(nextP)); this.afterHandsMoved(); say(t, `rút trộm 1 lá của ${nextP.name}`); }
          break;
        case 'three':
          if (v === '3') {
            if (n === 2) res.skip = true; else this.dir *= -1;
            this.fx({ type: 'reverse', dir: this.dir });
            say(t, 'đảo chiều!');
          }
          break;
        case 'eight':
          if (v === '8') { for (const x of this.players) if (x !== p) this.give(x, 1); say(t, 'mọi người khác bốc 1 lá'); }
          break;
        case 'one':
          if (v === '1') {
            const cs = COLORS.filter((c) => c !== this.color);
            this.color = cs[crypto.randomInt(cs.length)];
            say(t, `đổi màu bàn → ${COLOR_VI[this.color]}`);
          }
          break;
        case 'six':
          if (v === '6') { res.extra = true; say(t, 'được đánh thêm 1 lượt'); }
          break;
        case 'two':
          if (v === '2') { res.skip = true; say(t, 'người kế tiếp bị đóng băng, mất lượt'); }
          break;
        case 'zero':
          if (v === '0' && p.hand.length >= 2) { this.shed(p); say(t, 'xả thêm 1 lá'); }
          break;
        case 'lucky':
          if (isNumber(v) && card.color === this.luckyColor && p.hand.length >= 2) { this.shed(p); say(t, 'màu may mắn — xả thêm 1 lá'); }
          break;
        case 'wildtax':
          if (card.color === 'wild') { this.give(p, 1); say(t, 'nộp thuế lá đen, bốc 1 lá'); }
          break;
      }
    }
    return res;
  }

  // Xả 1 lá ngẫu nhiên xuống DƯỚI lá trên cùng (không đổi màu/số đang chơi)
  shed(p) {
    const c = p.hand.splice(crypto.randomInt(p.hand.length), 1)[0];
    this.discard.splice(this.discard.length - 1, 0, c);
    this.afterHandsMoved();
  }

  // Bảng ghi chú luật đang áp dụng trong phòng (ngắn gọn)
  rulesList() {
    const st = this.settings, out = [];
    if (st.stacking) out.push({ icon: '➕', text: 'Cộng dồn +2 / +4' });
    if (st.drawUntilPlay) out.push({ icon: '📥', text: 'Bốc tới khi đánh được' });
    if (st.jumpIn) out.push({ icon: '⚡', text: 'Chặn ngang bằng lá giống hệt' });
    if (st.sevenZero) out.push({ icon: '🔁', text: '7 đổi bài · 0 chuyền bài' });
    if (st.fourSwap) out.push({ icon: '🔀', text: 'Đánh 4 → đổi chỗ, che tên + số lá 1 vòng' });
    for (const t of this.twists) out.push({ icon: t.icon, text: typeof t.text === 'function' ? t.text(this) : t.text, twist: true });
    return out;
  }

  view(pid) {
    const v = this.viewRaw(pid);
    if (this.phase !== 'playing') return v;
    v.rules = this.rulesList();
    v.turnTotal = this.turnTotal || this.settings.turnTime;
    if (this.blindLeft > 0) {
      // Bịt mắt: ẩn tên/ảnh người khác và tên trong nhật ký
      const names = this.players.filter((p) => p.id !== pid).map((p) => p.name).sort((a, b) => b.length - a.length);
      const mask = (t) => names.reduce((x, nm) => x.split(nm).join('???'), String(t));
      v.players = v.players.map((p) => (p.id === pid ? p : { ...p, name: '???', avatar: '', bot: false }));
      v.log = v.log.map((l) => ({ ...l, text: mask(l.text) }));
      v.blind = this.blindLeft;
    }
    // Che số lá người khác (bịt mắt hoặc luật "Bài úp"); giữ cờ `one` để vẫn bắt lỗi LAST CARD được
    if (this.maskCounts()) v.players = v.players.map((p) => (p.id === pid ? p : { ...p, one: p.count === 1, count: -1 }));
    return v;
  }

  viewRaw(pid) {

    const me = this.player(pid);
    const playing = this.phase === 'playing';
    const cur = playing ? this.current() : null;
    let playable = [];
    if (me && playing) {
      playable = me.hand.filter((c) => (cur === me
        ? (this.drawn ? c.id === this.drawn : this.isPlayable(c))
        : this.canJumpIn(c))).map((c) => c.id);
    }
    return {
      you: pid, code: this.code, name: this.name, isPublic: this.isPublic, hostId: this.hostId,
      phase: this.phase, round: this.round, settings: this.settings,
      players: this.players.map((p) => ({ id: p.id, name: p.name, bot: p.bot, avatar: p.avatar, connected: p.connected, count: p.hand.length, called: p.called, score: p.score })),
      hand: me ? me.hand : [], playable,
      pile: this.discard.slice(-4), color: this.color, dir: this.dir, pending: this.pending,
      turnId: cur ? cur.id : null, drawn: cur === me ? this.drawn : null,
      deckCount: this.deck.length,
      timeLeft: playing && this.turnEndsAt ? Math.max(0, this.turnEndsAt - Date.now()) : 0,
      winner: this.winner, results: this.results,
      log: this.log.slice(-25), chat: this.chat.slice(-60),
    };
  }

  summary() {
    const host = this.player(this.hostId);
    return { code: this.code, name: this.name, host: host ? host.name : '', count: this.players.length, max: MAX_PLAYERS, phase: this.phase };
  }
}

module.exports = { Room, GameError, buildDeck, MAX_PLAYERS };
