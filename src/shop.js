const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
  EmbedBuilder, ChannelType, PermissionFlagsBits: P, MessageFlags,
} = require('discord.js');
const { db, balance, move, atomic } = require('./db');
const S = require('./store');
const terms = require('./terms');

db.exec(`
CREATE TABLE IF NOT EXISTS product (id INTEGER PRIMARY KEY, name TEXT, price INTEGER, info TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS item (id INTEGER PRIMARY KEY, product_id INTEGER, content TEXT);
CREATE TABLE IF NOT EXISTS ticket (
  id INTEGER PRIMARY KEY, channel_id TEXT, user_id TEXT, product_id INTEGER, name TEXT, price INTEGER,
  paid INTEGER DEFAULT 0, status TEXT DEFAULT 'open', delivered TEXT, at INTEGER);
`);

try { db.exec('ALTER TABLE product ADD COLUMN terms TEXT'); } catch {} // kolom sudah ada

const termsOf = (productId) => terms.text('manual', db.prepare('SELECT terms FROM product WHERE id=?').get(productId)?.terms);
const admins = () => (process.env.ADMIN_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
const isAdmin = (id) => admins().includes(id);
const EPH = { flags: MessageFlags.Ephemeral };
const embed = (title, desc) => new EmbedBuilder().setTitle(title.slice(0, 250)).setDescription(desc.slice(0, 4000)).setColor(0x2b6cff);
const btn = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const row = (...c) => new ActionRowBuilder().addComponents(...c);

const stockOf = (id) => db.prepare('SELECT COUNT(*) n FROM item WHERE product_id=?').get(id).n;
const catalog = () => db.prepare('SELECT * FROM product WHERE active=1 ORDER BY id LIMIT 25').all();
const catalogText = () => catalog()
  .map((p) => `#${p.id} ${p.name} • ${S.rp(p.price)} • ${stockOf(p.id) ? `stok ${stockOf(p.id)}` : 'diproses owner'}${p.info ? `\n${p.info}` : ''}`)
  .join('\n') || 'Belum ada produk.';
const byChannel = (id) => db.prepare("SELECT * FROM ticket WHERE channel_id=? AND status='open'").get(id);
const byId = (id) => db.prepare('SELECT * FROM ticket WHERE id=?').get(id);

// ---------- uang dan status (sinkron, aman dari klik dobel) ----------
function pay(id) {
  atomic(() => {
    const t = byId(id);
    if (t.status !== 'open' || !t.price) throw new Error('Tiket ini tidak bisa dibayar.');
    if (t.paid) throw new Error('Sudah dibayar.');
    if (!move(t.user_id, -t.price, `Tiket ${id}`)) throw new Error(`Saldo kurang (${S.rp(balance(t.user_id))}). Top up dulu.`);
    db.prepare('UPDATE ticket SET paid=? WHERE id=?').run(t.price, id);
  });
}
function cancel(id) {
  return atomic(() => {
    const t = byId(id);
    if (!t || t.status !== 'open') return 0;
    if (t.paid) move(t.user_id, t.paid, `Refund tiket ${id}`);
    db.prepare("UPDATE ticket SET status='canceled' WHERE id=?").run(id);
    return t.paid;
  });
}
function fulfil(id, manual) {
  return atomic(() => {
    const t = byId(id);
    if (!t || t.status !== 'open') throw new Error('Tiket sudah diproses.');
    let content = manual?.trim();
    if (!content) {
      const item = db.prepare('SELECT * FROM item WHERE product_id=? ORDER BY id LIMIT 1').get(t.product_id);
      if (!item) throw new Error('Stok kosong. Tekan ACC lagi dan isi produknya manual.');
      db.prepare('DELETE FROM item WHERE id=?').run(item.id);
      content = item.content;
    }
    db.prepare("UPDATE ticket SET status='done', delivered=? WHERE id=?").run(content, id);
    return content;
  });
}

// ---------- panel dan tiket ----------
const panel = () => ({
  embeds: [embed(`🛍️ ${process.env.STORE_NAME || 'Store'}`, `${catalogText()}\n\nPilih tombol di bawah.`)],
  components: [row(
    btn('shop:buy', '🛒 Beli', ButtonStyle.Success), btn('shop:ask', '🎫 Tanya Admin', ButtonStyle.Primary),
    btn('shop:saldo', '💰 Saldo'), btn('shop:topup', '➕ Top Up'), btn('shop:history', '📜 Riwayat'),
  )],
});

const opening = new Set();
async function openTicket(i, product) {
  const uid = i.user.id;
  const old = db.prepare("SELECT * FROM ticket WHERE user_id=? AND status='open'").get(uid);
  if (old && i.guild.channels.cache.has(old.channel_id)) throw new Error(`Kamu masih punya tiket: <#${old.channel_id}>`);
  if (old) cancel(old.id);
  if (opening.has(uid)) throw new Error('Tiket sedang dibuat.');
  opening.add(uid);
  try {
    const allow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks];
    const channel = await i.guild.channels.create({
      name: `tiket-${i.user.username}`.slice(0, 90),
      type: ChannelType.GuildText,
      parent: process.env.TICKET_CATEGORY_ID || null,
      permissionOverwrites: [
        { id: i.guild.roles.everyone.id, deny: [P.ViewChannel] },
        { id: uid, allow },
        { id: i.client.user.id, allow: [...allow, P.ManageChannels] },
        ...admins().map((id) => ({ id, type: 1, allow })),
      ],
    });
    const name = product?.name || 'Pertanyaan';
    const { lastInsertRowid } = db.prepare('INSERT INTO ticket (channel_id,user_id,product_id,name,price,at) VALUES (?,?,?,?,?,?)')
      .run(channel.id, uid, product?.id || null, name, product?.price || 0, Date.now());
    const id = Number(lastInsertRowid);
    const buttons = [];
    if (product) {
      buttons.push(btn(`shop:pay:${id}`, '💰 Bayar Saldo', ButtonStyle.Primary),
        btn(`shop:acc:${id}`, '✅ ACC & Kirim', ButtonStyle.Success), btn(`shop:reject:${id}`, '❌ Tolak', ButtonStyle.Danger));
    }
    buttons.push(btn(`shop:owner:${id}`, '🔔 Panggil Owner'), btn(`shop:close:${id}`, '🔒 Tutup'));
    const text = product
      ? `Produk: **${name}**\nHarga: **${S.rp(product.price)}**\n\nBayar dengan **Bayar Saldo**, atau transfer lalu kirim bukti di sini:\n${process.env.PAYMENT_INFO || '(owner akan memberi info pembayaran)'}\n\nOwner akan ACC setelah pembayaran dicek.`
      : 'Tulis pertanyaanmu di sini.';
    await channel.send({
      content: `<@${uid}>`, allowedMentions: { users: [uid] },
      embeds: [embed(`Tiket #${id}`, text), ...(product ? [embed('Syarat & Ketentuan', `${termsOf(product.id)}\n\nDengan membayar, kamu menyetujui S&K ini.`)] : [])], components: [row(...buttons)],
    });
    return i.editReply({ content: `Tiket dibuat: ${channel}`, components: [] });
  } finally { opening.delete(uid); }
}

async function interaction(i) {
  const [, action, arg] = i.customId.split(':');

  if (i.isModalSubmit()) {
    await i.deferReply(EPH);
    if (action === 'topupform') {
      const amount = Number(i.fields.getTextInputValue('nominal').replace(/\D/g, ''));
      if (amount < 1000 || amount > 10000000) throw new Error('Nominal Rp1.000 - Rp10.000.000.');
      const d = await S.deposit(i.user.id, amount, 'QRIS');
      const e = embed('Top Up QRIS', `Bayar tepat **${S.rp(d.pay_amount)}**\n${d.pay_url || ''}\nRef: \`${d.ref_id}\`\nSaldo masuk otomatis.`);
      if (d.qr_link) e.setImage(d.qr_link);
      return i.editReply({ embeds: [e] });
    }
    if (action === 'deliver') {
      if (!isAdmin(i.user.id)) throw new Error('Khusus owner.');
      const content = fulfil(Number(arg), i.fields.getTextInputValue('isi'));
      const t = byId(Number(arg));
      const message = { embeds: [embed(`✅ Pesanan #${t.id}: ${t.name}`, content), embed('Syarat & Ketentuan', termsOf(t.product_id))] };
      await i.channel.send({ content: `<@${t.user_id}>`, allowedMentions: { users: [t.user_id] }, ...message });
      const dm = await i.client.users.send(t.user_id, message).then(() => true, () => false);
      return i.editReply(`Produk terkirim${dm ? ' (juga lewat DM)' : ' di tiket (DM buyer tertutup)'}.`);
    }
    return;
  }

  // Modal harus jadi balasan pertama
  if (action === 'topup') {
    return i.showModal(new ModalBuilder().setCustomId('shop:topupform').setTitle('Top Up Saldo').addComponents(
      row(new TextInputBuilder().setCustomId('nominal').setLabel('Nominal (Rp)').setStyle(TextInputStyle.Short).setRequired(true))));
  }
  if (action === 'acc') {
    if (!isAdmin(i.user.id)) return i.reply({ content: 'Khusus owner.', ...EPH });
    const t = byId(Number(arg));
    if (t?.status !== 'open') return i.reply({ content: 'Tiket sudah diproses.', ...EPH });
    const title = t.paid ? 'ACC (lunas via saldo)' : 'ACC (cek transfer dulu!)';
    return i.showModal(new ModalBuilder().setCustomId(`shop:deliver:${t.id}`).setTitle(title).addComponents(
      row(new TextInputBuilder().setCustomId('isi').setLabel('Isi produk (kosong = ambil dari stok)')
        .setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(3900))));
  }

  await i.deferReply(EPH);
  if (action === 'buy') {
    if (!catalog().length) throw new Error('Belum ada produk.');
    const menu = new StringSelectMenuBuilder().setCustomId('shop:pick').setPlaceholder('Pilih produk')
      .addOptions(catalog().map((p) => ({ label: p.name.slice(0, 100), description: S.rp(p.price), value: String(p.id) })));
    return i.editReply({ components: [row(menu)] });
  }
  if (action === 'pick') {
    const p = db.prepare('SELECT * FROM product WHERE id=? AND active=1').get(Number(i.values[0]));
    if (!p) throw new Error('Produk sudah tidak ada.');
    return openTicket(i, p);
  }
  if (action === 'ask') return openTicket(i, null);
  if (action === 'saldo') return i.editReply(`Saldo kamu: **${S.rp(balance(i.user.id))}**`);
  if (action === 'history') {
    const rows = db.prepare('SELECT * FROM ticket WHERE user_id=? ORDER BY id DESC LIMIT 10').all(i.user.id);
    const text = rows.map((t) => `#${t.id} ${t.name} • ${t.status}${t.delivered ? `\n||${t.delivered.slice(0, 250)}||` : ''}`).join('\n');
    return i.editReply({ embeds: [embed('Riwayat tiket', text || 'Belum ada.')] });
  }

  const t = byId(Number(arg));
  if (!t) throw new Error('Tiket tidak ditemukan.');
  const owner = isAdmin(i.user.id);
  if (!owner && t.user_id !== i.user.id) throw new Error('Ini bukan tiketmu.');
  if (action === 'pay') {
    if (t.user_id !== i.user.id) throw new Error('Hanya buyer yang bisa membayar.');
    pay(t.id);
    await i.channel.send({ content: `${admins().map((a) => `<@${a}>`).join(' ')} Tiket #${t.id} sudah dibayar, menunggu ACC.`, allowedMentions: { users: admins() } });
    return i.editReply('Pembayaran berhasil. Tunggu ACC owner.');
  }
  if (action === 'owner') {
    if (Date.now() - (pinged.get(t.id) || 0) < 600000) throw new Error('Owner sudah dipanggil. Coba lagi 10 menit lagi.');
    pinged.set(t.id, Date.now());
    await i.channel.send({ content: `${admins().map((a) => `<@${a}>`).join(' ')} dipanggil di tiket #${t.id}.`, allowedMentions: { users: admins() } });
    return i.editReply('Owner sudah dipanggil.');
  }
  if (action === 'reject') {
    if (!owner) throw new Error('Khusus owner.');
    if (t.status !== 'open') throw new Error('Tiket sudah diproses.');
    const refund = cancel(t.id);
    await i.channel.send(`Pesanan #${t.id} ditolak.${refund ? ` ${S.rp(refund)} dikembalikan ke saldo.` : ''}`);
    return i.editReply('Ditolak.');
  }
  if (action === 'close') {
    if (!owner && t.status === 'open' && t.paid) throw new Error('Sudah dibayar. Hanya owner yang bisa menutup.');
    cancel(t.id);
    await i.editReply('Tiket ditutup dalam 5 detik.');
    setTimeout(() => i.channel.delete().catch(() => {}), 5000);
  }
}
const pinged = new Map();

// ---------- /admin ----------
async function admin(i, sub) {
  const o = i.options;
  if (sub === 'toko-panel') {
    await i.channel.send(panel());
    return i.editReply('Panel toko dipasang.');
  }
  if (sub === 'produk-tambah') {
    const r = db.prepare('INSERT INTO product (name,price,info) VALUES (?,?,?)').run(o.getString('nama'), o.getInteger('harga'), o.getString('info') || '');
    return i.editReply(`Produk #${r.lastInsertRowid} ditambahkan. Pasang ulang /admin toko-panel.`);
  }
  const id = o.getInteger('id');
  if (!db.prepare('SELECT 1 FROM product WHERE id=?').get(id)) throw new Error('ID produk tidak ada.');
  if (sub === 'produk-sk') {
    db.prepare('UPDATE product SET terms=? WHERE id=?').run(o.getString('isi'), id);
    return i.editReply({ content: 'S&K disimpan.', embeds: [embed('Pratinjau', termsOf(id))] });
  }
  if (sub === 'produk-hapus') {
    db.prepare('UPDATE product SET active=0 WHERE id=?').run(id);
    return i.editReply('Produk dinonaktifkan.');
  }
  const file = o.getAttachment('file');
  if (file && file.size > 200000) throw new Error('File maksimal 200 KB.');
  const raw = file ? await (await fetch(file.url)).text() : (o.getString('isi') || '').replaceAll(';;', '\n');
  const lines = raw.split('\n').map((s) => s.trim()).filter(Boolean);
  if (!lines.length) throw new Error('Isi teks (pisahkan dengan ;;) atau lampirkan file .txt.');
  atomic(() => lines.forEach((l) => db.prepare('INSERT INTO item (product_id,content) VALUES (?,?)').run(id, l.slice(0, 3900))));
  return i.editReply(`${lines.length} stok ditambahkan. Total: ${stockOf(id)}.`);
}

module.exports = { interaction, admin, isAdmin, admins, byChannel, catalogText, cancel, pay, fulfil };
