const api = require('./api');
const { db } = require('./db');
const shop = require('./shop');
const terms = require('./terms');

db.exec('CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY, value TEXT)');
const busy = () => db.prepare("SELECT value FROM setting WHERE key='busy'").get()?.value === '1';
const setBusy = (on) => db.prepare("INSERT OR REPLACE INTO setting VALUES ('busy',?)").run(on ? '1' : '0');

const timers = new Map();
const ownerAt = new Map();
const used = new Map(); // batas biaya per tiket

const prompt = () => `Kamu asisten AI toko "${process.env.STORE_NAME || 'Store'}" di tiket Discord. Owner sedang belum bisa membalas.
Jawab singkat dan ramah dalam bahasa pembeli. Hanya pakai informasi di bawah. Kalau tidak tahu, katakan owner akan menjawab.
Kamu TIDAK bisa memverifikasi pembayaran, ACC pesanan, mengirim produk, memberi diskon, atau refund. Jangan pernah berjanji soal itu.
Arahkan pembeli ke tombol "Panggil Owner" bila perlu.

Produk:
${shop.catalogText()}

Pembayaran: ${process.env.PAYMENT_INFO || '-'}
Info toko: ${process.env.STORE_FAQ || '-'}

${terms.text('manual')}`;

async function answer(channel) {
  const t = shop.byChannel(channel.id);
  const count = used.get(channel.id) || 0;
  if (!t || count >= 20) return;
  used.set(channel.id, count + 1);
  await channel.sendTyping();
  const history = [...(await channel.messages.fetch({ limit: 12 })).values()].reverse()
    .filter((m) => m.content && (!m.author.bot || m.content.startsWith('🤖')))
    .map((m) => ({ role: m.author.id === t.user_id ? 'user' : 'assistant', content: m.content.slice(0, 1000) }));
  const res = await api.request('POST', '/ai/chat/completions', {
    raw: true, timeout: 90000,
    body: { model: process.env.AI_CHAT_MODEL, max_tokens: 500, messages: [{ role: 'system', content: prompt() }, ...history] },
  });
  const text = (res.choices || res.data.choices)[0].message.content;
  // Owner mungkin sudah membalas selagi AI berpikir
  if (Date.now() - (ownerAt.get(channel.id) || 0) < 95000 || !shop.byChannel(channel.id)) return;
  await channel.send({ content: `🤖 ${text}`.slice(0, 2000), allowedMentions: { parse: [] } });
}

function onMessage(message) {
  if (message.author.bot) return;
  const t = shop.byChannel(message.channelId);
  if (!t) return;
  clearTimeout(timers.get(t.channel_id));
  if (shop.isAdmin(message.author.id)) return void ownerAt.set(t.channel_id, Date.now());
  if (message.author.id !== t.user_id || !message.content) return;
  // Mode sibuk: balas cepat. Normal: tunggu owner dulu.
  const wait = busy() ? 3000 : Number(process.env.AI_WAIT_MINUTES || 5) * 60000;
  timers.set(t.channel_id, setTimeout(() => answer(message.channel).catch((e) => console.error('AI tiket:', e.message)), wait));
}

module.exports = { onMessage, setBusy, busy };
