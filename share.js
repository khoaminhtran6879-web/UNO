// npm run share — chạy game + mở link công khai miễn phí qua localhost.run (chỉ cần có lệnh ssh, không cần tài khoản).
process.env.LC_SHARE = '1';
const { spawn } = require('child_process');
const { setPublicUrl, PORT } = require('./server');

let attempt = 0;
let current = null;
process.on('exit', () => current && current.kill());
function openTunnel() {
  attempt++;
  console.log(attempt === 1 ? '\n⏳ Đang mở link Internet…' : '\n🔄 Đang kết nối lại link Internet…');
  const ssh = spawn('ssh', [
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'PubkeyAuthentication=no',
    '-R', `80:localhost:${PORT}`,
    'nokey@localhost.run',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  current = ssh;

  let found = false, lastUrl = '';
  // localhost.run có thể đổi tên miền ngay trên kết nối đang mở → luôn nhận link mới nhất
  const onData = (buf) => {
    const m = String(buf).match(/https:\/\/[a-z0-9.-]+\.lhr\.life/i);
    if (m && m[0] !== lastUrl) {
      if (lastUrl) console.log('\n🔁 Link Internet vừa đổi! Gửi link mới cho mọi người:');
      found = true; attempt = 0; lastUrl = m[0]; setPublicUrl(m[0]);
    }
  };
  ssh.stdout.on('data', onData);
  ssh.stderr.on('data', onData);

  ssh.on('error', (e) => {
    console.error('\n❌ Không chạy được lệnh ssh:', e.message);
    console.error('   Máy cần có OpenSSH (Windows 10+, macOS, Linux đều có sẵn).');
  });
  ssh.on('exit', () => {
    setPublicUrl('');
    if (attempt >= 5) {
      console.error('\n❌ Không mở được link Internet. Kiểm tra mạng rồi thử lại; trong lúc đó bạn bè chung Wi-Fi vẫn chơi được.');
      return;
    }
    setTimeout(openTunnel, found ? 1000 : 4000);
  });
}

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
openTunnel();
