const crypto = require('node:crypto');
const express = require('express');
const {
  Client, GatewayIntentBits, Events, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, AttachmentBuilder,
} = require('discord.js');
const api = require('./api');
const S = require('./store');
const stock = require('./stock');
const shop = require('./shop');
const terms = require('./terms');
const assistant = require('./assistant');
const { db, balance, move, atomic } = require('./db');

const env = process.env;
const admins = new Set((env.ADMIN_IDS || '').split(',').map((s) => s.trim()));
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });
const EPHEMERAL = { flags: MessageFlags.Ephemeral };
const cut = (s, n = 100) => String(s ?? '').slice(0, n) || '-';
const embed = (title, desc) => new EmbedBuilder().setTitle(cut(title, 250)).setDescription(cut(desc, 4000)).setColor(0x2b6cff)
  .setFooter({ text: env.STORE_NAME || 'Store' });

// ---------- tampilan hasil ----------
function view(tx) {
  const d = JSON.parse(tx.result || '{}');
  const lines = [`Ref: \`${tx.ref}\``, `Status: **${tx.status}**`];
  if (tx.paid) lines.push(`Harga: ${S.rp(tx.paid)}`);
  if (tx.refunded) lines.push(`Refund: ${S.rp(tx.refunded)}`);
  if (tx.kind === 'deposit') {
    if (d.pay_amount && tx.status === 'pending') lines.push(`Bayar tepat: **${S.rp(d.pay_amount)}**`);
    if (d.pay_url && tx.status === 'pending') lines.push(`[Halaman bayar](${d.pay_url})`);
    if (d.expired_at && tx.status === 'pending') lines.push(`Berlaku sampai <t:${Math.floor(Date.parse(d.expired_at) / 1000)}:R>`);
  }
  if (d.message && tx.kind !== 'sms') lines.push(d.message);
  if (d.sn) lines.push(`SN: \`${d.sn}\``);
  const extra = Array.isArray(d.data) ? d.data : [];
  if (extra.length) lines.push('```json\n' + cut(JSON.stringify(extra, null, 1), 1500) + '\n```');
  if (d.note) lines.push(d.note);
  if (d.smm) lines.push(`SMM: ${d.smm.status}, awal ${d.smm.start_count ?? '-'}, terkirim ${d.smm.delivered ?? '-'}`);
  if (d.esim) {
    const e = d.esim;
    lines.push(`Kode aktivasi: \`${e.activation_code}\``, `[Pasang iOS](${e.ios_url}) • [Android](${e.android_url})`);
    if (e.total_bytes) lines.push(`Terpakai ${(e.used_bytes / 1e9).toFixed(2)} / ${(e.total_bytes / 1e9).toFixed(2)} GB`);
  }
  for (const it of d.items || []) {
    lines.push(`**${it.value}**: ${it.status}${it.return_reason ? ` (${it.return_reason})` : ''}`);
    if (Array.isArray(it.result)) lines.push(...it.result.map((r) => `• ${r.label}: ${r.value}`));
  }
  if (tx.kind === 'sms') {
    if (d.phone) lines.push(`Nomor: \`${d.phone}\``);
    if (d.otp) lines.push(`OTP: **${d.otp}**`, d.message || '');
  }
  if (tx.kind === 'ai' && tx.status === 'completed') lines.push(...(d.data || []).map((x) => x.url));
  const out = embed(tx.title || tx.ref, lines.join('\n'));
  const img = (tx.kind === 'deposit' && tx.status === 'pending' && d.qr_link) || d.esim?.qr_url;
  if (img) out.setImage(img);
  if (['success', 'ready', 'done', 'otp_received', 'completed'].includes(tx.status) || (tx.kind === 'deposit' && tx.status === 'pending')) {
    const key = tx.sk || { deposit: 'saldo', order: 'pulsa', esim: 'esim', imei: 'imei', sms: 'sms', ai: 'ai' }[tx.kind];
    out.addFields({ name: 'Syarat & Ketentuan', value: terms.text(key) });
  }
  return out;
}

S.onNotify(async (tx) => {
  const user = await client.users.fetch(tx.user_id);
  await user.send({ embeds: [view(tx)] });
});

// ---------- konfirmasi beli ----------
const pending = new Map();
function confirm(i, title, price, detail, run, sk) {
  const id = crypto.randomUUID();
  pending.set(id, { user: i.user.id, run });
  setTimeout(() => pending.delete(id), 120000).unref();
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ok:${id}`).setLabel(`Setuju & Beli ${S.rp(price)}`).setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`no:${id}`).setLabel('Batal').setStyle(ButtonStyle.Secondary),
  );
  return i.editReply({ embeds: [embed(title, `${detail}\n\nHarga: **${S.rp(price)}**\nSaldo: ${S.rp(balance(i.user.id))}`), embed('Syarat & Ketentuan', terms.text(sk))], components: [row] });
}
const buy = async (i, sk, ...args) => {
  const { tx } = await S.purchase(i.user.id, ...args);
  db.prepare('UPDATE tx SET sk=? WHERE ref=?').run(sk, tx.ref);
  tx.sk = sk;
  return i.editReply({ embeds: [view(tx)], components: [] });
};

// ---------- katalog ----------
const list = (path, query) => api.cached(path + JSON.stringify(query || {}), 60000, () => api.get(path, query));
async function smsCatalog(countryId, platformId) {
  const rows = await list('/sms/products', { country_id: countryId, platform_id: platformId });
  return rows.filter((r) => r.stock > 0);
}

// ---------- AI ----------
async function ai(i, sub) {
  const uid = i.user.id;
  if (sub === 'model') {
    const res = await list('/ai/models');
    const models = Array.isArray(res) ? res : res.data || res.models || [];
    return i.editReply({ files: [new AttachmentBuilder(Buffer.from(JSON.stringify(models, null, 2)), { name: 'model-ai.json' })] });
  }
  if (sub === 'cek') {
    const tx = S.ownTx(i.options.getString('ref'), uid, 'ai');
    return i.editReply({ embeds: [view(tx.final ? tx : await S.refresh(tx))] });
  }
  if (sub === 'chat') {
    const hold = Number(env.AI_CHAT_PRICE_HOLD || 500);
    if (!move(uid, -hold, 'AI chat (hold)')) throw new Error(`Butuh saldo minimal ${S.rp(hold)}.`);
    let charge = 0;
    try {
      const res = await api.request('POST', '/ai/chat/completions', {
        raw: true, timeout: 120000,
        body: { model: env.AI_CHAT_MODEL, max_tokens: 800, messages: [{ role: 'user', content: i.options.getString('pesan') }] },
      });
      const r = res.choices ? res : res.data;
      charge = Math.min(hold, Math.ceil((r.usage?.cost_idr || 0) * (1 + Number(env.MARGIN_PERCENT || 10) / 100)));
      return await i.editReply({ embeds: [embed('AI', r.choices[0].message.content).setFooter({ text: `Biaya ${S.rp(charge)}` })] });
    } finally {
      if (hold > charge) move(uid, hold - charge, 'AI chat (sisa hold)');
    }
  }
  const video = sub === 'video';
  const model = video ? env.AI_VIDEO_MODEL : env.AI_IMAGE_MODEL;
  const price = Number(video ? env.AI_VIDEO_PRICE : env.AI_IMAGE_PRICE);
  if (!model || !(price > 0)) throw new Error('Layanan ini belum diaktifkan admin.');
  const body = { model, prompt: i.options.getString('prompt') };
  if (!video && i.options.getString('rasio')) body.size = i.options.getString('rasio');
  return confirm(i, video ? 'Buat video AI' : 'Buat gambar AI', price, body.prompt, async (b) => {
    const ref = S.newRef('AI');
    atomic(() => {
      if (!move(uid, -price, `AI ${ref}`)) throw new Error('Saldo kurang. Pakai /topup.');
      S.insert(ref, uid, 'ai', video ? 'Video AI' : 'Gambar AI', price, {});
    });
    try {
      const res = await api.request('POST', `/ai/${video ? 'videos' : 'images'}/generations`, { body, raw: true, timeout: 120000 });
      const d = res.data && !Array.isArray(res.data) ? res.data : res;
      if (d.data?.[0]?.url) S.apply(ref, { status: 'completed', data: d.data }, true);
      else if (d.id) db.prepare("UPDATE tx SET body=?, status='processing' WHERE ref=?").run(JSON.stringify({ task: d.id }), ref);
      else throw new Error('Respons AI tidak dikenali.');
    } catch (e) {
      S.apply(ref, { status: 'failed', message: e.message }, true);
    }
    return b.editReply({ embeds: [view(S.getTx(ref))], components: [] });
  }, 'ai');
}

// ---------- admin ----------
async function admin(i, sub) {
  if (!admins.has(i.user.id)) throw new Error('Khusus admin.');
  const opt = (n) => i.options.getString(n);
  const show = (title, data) => i.editReply({
    embeds: [embed(title, '```json\n' + cut(JSON.stringify(data, null, 1), 3900) + '\n```')],
  });
  switch (sub) {
    case 'toko-panel': case 'produk-sk': case 'produk-tambah': case 'produk-isi': case 'produk-hapus': return shop.admin(i, sub);
    case 'sibuk': {
      const on = i.options.getBoolean('aktif');
      assistant.setBusy(on);
      return i.editReply(on ? 'Mode sibuk aktif, AI langsung membalas tiket.' : 'Mode sibuk mati.');
    }
    case 'stok-panel':
      await stock.createPanel(i.channel, opt('filter'));
      return i.editReply('Panel stok dipasang.');
    case 'saldo': return show('Saldo DITOPUP', await api.get('/balance'));
    case 'ubahsaldo': {
      const user = i.options.getUser('user');
      if (!move(user.id, i.options.getInteger('jumlah'), `Admin ${i.user.id}`)) throw new Error('Saldo user tidak boleh minus.');
      return i.editReply(`Saldo ${user} sekarang ${S.rp(balance(user.id))}.`);
    }
    case 'riwayat': {
      const k = opt('jenis');
      const data = await api.get({ orders: '/orders', deposits: '/deposits' }[k] || `/${k}/orders`, { per_page: 50 });
      return i.editReply({ files: [new AttachmentBuilder(Buffer.from(JSON.stringify(data, null, 2)), { name: `${k}.json` })] });
    }
    case 'supply-tambah': return show('Setor nomor', await api.post('/supply/numbers', { country: opt('negara'), phones: opt('nomor').split(',').map((s) => s.trim()) }));
    case 'supply-list': return show('Nomor disetor', await api.get('/supply/numbers'));
    case 'supply-hapus': return show('Tarik nomor', await api.post('/supply/numbers/remove', { phone: opt('nomor') }));
    case 'supply-sms': return show('Teruskan SMS', await api.post('/supply/sms', { phone: opt('nomor'), message: opt('pesan') }));
    case 'supply-pendapatan': return show('Pendapatan', await api.get('/supply/earnings'));
  }
}

// ---------- command ----------
async function handle(i) {
  const uid = i.user.id;
  const opt = (n) => i.options.getString(n);
  const sub = i.options.getSubcommand(false);
  const name = i.commandName;

  if (name === 'admin') return admin(i, sub);
  if (name === 'ai') return ai(i, sub);

  if (name === 'sk') return i.editReply({ embeds: [embed('Syarat & Ketentuan', terms.text(opt('jenis')))] });

  if (name === 'saldo') return i.editReply({ embeds: [embed('Saldo kamu', `**${S.rp(balance(uid))}**`)] });

  if (name === 'topup') {
    const amount = i.options.getInteger('nominal');
    const channels = await list('/deposit/channels');
    const ch = channels.find((c) => c.code === (opt('metode') || 'QRIS'));
    if (!ch) throw new Error('Metode tidak tersedia.');
    if (amount < ch.min || amount > ch.max) throw new Error(`Nominal ${ch.name}: ${S.rp(ch.min)} - ${S.rp(ch.max)}.`);
    const data = await S.deposit(uid, amount, ch.code);
    return i.editReply({ embeds: [view(S.getTx(data.ref_id))] });
  }

  if (name === 'kategori') {
    const res = await list('/categories');
    return i.editReply({ embeds: [embed('Kategori', res.map((c) => `• ${c.name || c.category || c}`).join('\n'))] });
  }

  if (name === 'produk') {
    const q = (opt('cari') || '').toLowerCase();
    const cat = opt('kategori');
    const found = (await api.products()).filter((p) => (!cat || p.category === cat) && `${p.product} ${p.name}`.toLowerCase().includes(q));
    const rows = found.slice(0, 20).map((p) => `\`${p.code}\` ${cut(`${p.product} - ${p.name}`, 80)} [${stock.label(p)}] • **${S.rp(S.sell(p.price))}**${p.promo ? ' 🔥' : ''}`);
    return i.editReply({ embeds: [embed(`Produk (${found.length})`, rows.join('\n') || 'Tidak ditemukan.')] });
  }

  if (name === 'stok') {
    const p = await api.product(opt('produk'));
    if (!p) throw new Error('Produk tidak tersedia.');
    return i.editReply({ embeds: [embed('Stok terbaru', stock.line(p))] });
  }

  if (name === 'cek' && !sub) {
    const res = await api.post('/validate', { product: opt('produk'), target: opt('target'), zone: opt('zone') || undefined });
    return i.editReply({ embeds: [embed('Akun ditemukan', `Nama: **${res.name}**`)] });
  }

  if (name === 'order') {
    const p = await api.product(opt('produk'));
    if (!p || !stock.ready(p)) throw new Error('Produk tidak tersedia.');
    const qty = i.options.getInteger('qty') || 1;
    if (p.max_qty && qty > p.max_qty) throw new Error(`Maksimal qty ${p.max_qty}.`);
    if (typeof p.stock === 'number' && qty > p.stock) throw new Error(`Stok tinggal ${p.stock}.`);
    const target = opt('target');
    const zone = opt('zone') || undefined;
    const need = (p.fields || []).find((f) => f.required && f.key === 'zone' && !zone && p.category !== 'Sosial Media');
    if (need) throw new Error(`${need.label} wajib diisi (opsi zone).`);
    let account = '';
    if (p.validate) {
      try { account = `\nNama akun: **${(await api.post('/validate', { product: p.code, target, zone })).name}**`; }
      catch (e) { if (e.code === 'target_not_found') throw e; }
    }
    const total = S.sell(p.price) * qty;
    return confirm(i, `${p.product} - ${p.name}`, total, `Tujuan: ${target} ${zone || ''}\nQty: ${qty}${account}`, async (b) => {
      const now = await api.product(p.code);
      if (!now || !stock.ready(now) || (typeof now.stock === 'number' && qty > now.stock) || S.sell(now.price) * qty > total) throw new Error('Harga/stok berubah, ulangi /order.');
      return buy(b, terms.keyOf(p.category), 'order', `${p.product} - ${p.name}`, total, { product: p.code, target, zone, qty }, 'INV');
    }, terms.keyOf(p.category));
  }

  if (name === 'status') {
    const tx = S.ownTx(opt('ref'), uid);
    return i.editReply({ embeds: [view(tx.final && tx.kind !== 'esim' ? tx : await S.refresh(tx))] });
  }

  if (name === 'riwayat') {
    const rows = db.prepare('SELECT * FROM tx WHERE user_id=? ORDER BY created_at DESC LIMIT 15').all(uid)
      .map((t) => `\`${t.ref}\` ${cut(t.title, 45)} • ${t.status}`);
    return i.editReply({ embeds: [embed('Riwayat', rows.join('\n') || 'Belum ada transaksi.')] });
  }

  if (name === 'aksescode') {
    const tx = S.ownTx(opt('ref'), uid, 'order');
    const res = await api.get(`/akses-kode/${tx.ref}`, { email: opt('email') });
    const rows = (res.items || []).map((x) => x.hidden ? `${x.subject}: (disembunyikan)` : `**${x.code || ''}** ${x.link || ''}\n${x.subject} • ${x.ago} dtk lalu`);
    return i.editReply({ embeds: [embed('Kode akses', rows.join('\n\n') || 'Belum ada kode. Tekan "kirim kode" di aplikasi, lalu coba lagi.')] });
  }

  // eSIM, IMEI, OTP
  const kind = { esim: 'esim', imei: 'imei', otp: 'sms' }[name];
  if (sub !== 'beli') {
    let tx = S.ownTx(opt('ref'), uid, kind);
    if (sub !== 'cek') {
      const action = { batal: 'cancel', selesai: 'finish', ulang: 'resend' }[sub];
      const res = await api.post(`/sms/order/${tx.ref}/${action}`);
      if (res.status) S.apply(tx.ref, res, true);
    }
    tx = await S.refresh(S.getTx(tx.ref));
    return i.editReply({ embeds: [view(tx)] });
  }

  if (name === 'esim') {
    const packs = await list('/esim/packages', { destination: opt('negara') });
    const p = packs.find((x) => x.package_code === opt('paket'));
    if (!p) throw new Error('Paket tidak ditemukan.');
    const price = S.sell(p.price);
    return confirm(i, p.name, price, `${p.data} • ${p.days} hari • ${p.speed || ''}`,
      (b) => buy(b, 'esim', 'esim', p.name, price, { package_code: p.package_code }, 'ESIM'), 'esim');
  }

  if (name === 'imei') {
    const p = (await list('/imei/packages')).find((x) => String(x.package_id) === opt('paket'));
    if (!p) throw new Error('Paket tidak ditemukan.');
    const values = [...new Set(opt('nomor').split(',').map((s) => s.trim()).filter(Boolean))];
    if (!values.length || values.length > (p.max_identifiers || 10)) throw new Error(`Isi 1-${p.max_identifiers || 10} nomor.`);
    if (p.needs_terms && !i.options.getBoolean('setuju')) throw new Error('Paket ini perlu persetujuan syarat: isi setuju = True.');
    const identifiers = values.map((value) => ({ kind: opt('jenis') || 'imei', value }));
    const price = S.sell(p.price) * values.length;
    return confirm(i, p.name, price, `${values.join(', ')}\nEstimasi: ${p.estimate || '-'}`,
      (b) => buy(b, 'imei', 'imei', p.name, price, { package_id: p.package_id, identifiers, terms_accepted: !!i.options.getBoolean('setuju') }, 'IMEI'), 'imei');
  }

  const [country, platform, productId] = ['negara', 'layanan', 'operator'].map((n) => Number(opt(n)));
  const p = (await smsCatalog(country, platform)).find((x) => x.product_id === productId);
  if (!p) throw new Error('Stok habis.');
  const price = S.sell(p.price);
  return confirm(i, 'Nomor OTP', price, `Operator: ${p.operator}\nKode dikirim lewat DM. Bisa dibatalkan setelah 2 menit bila belum ada SMS.`,
    (b) => buy(b, 'sms', 'sms', 'Nomor OTP', price, { country_id: country, platform_id: platform, product_id: productId }, 'OTP'), 'sms');
}

// ---------- autocomplete ----------
async function autocomplete(i) {
  const f = i.options.getFocused(true);
  const q = f.value.toLowerCase();
  let rows = [];
  if (f.name === 'ref') {
    rows = db.prepare('SELECT ref,title,status,kind FROM tx WHERE user_id=? ORDER BY created_at DESC LIMIT 100').all(i.user.id)
      .filter((t) => ({ esim: 'esim', imei: 'imei', otp: 'sms', ai: 'ai', aksescode: 'order' }[i.commandName] ?? t.kind) === t.kind)
      .map((t) => [`${t.title} • ${t.status} • ${t.ref}`, t.ref]);
  } else if (f.name === 'produk') {
    rows = (await api.products()).map((p) => [`${stock.label(p)} | ${p.product} - ${p.name} (${S.rp(S.sell(p.price))})`, p.code]);
  } else if (f.name === 'kategori') {
    rows = [...new Set((await api.products()).map((p) => p.category))].map((c) => [c, c]);
  } else if (f.name === 'metode') {
    rows = (await list('/deposit/channels')).map((c) => [c.name, c.code]);
  } else if (f.name === 'negara' && i.commandName === 'esim') {
    rows = (await list('/esim/destinations')).map((d) => [`${d.name} (mulai ${S.rp(S.sell(d.from_price))})`, d.code]);
  } else if (f.name === 'negara') {
    rows = (await list('/sms/countries')).map((c) => [`${c.name} ${c.dial_code}`, String(c.country_id)]);
  } else if (f.name === 'paket' && i.commandName === 'esim') {
    const destination = i.options.getString('negara');
    if (destination) rows = (await list('/esim/packages', { destination })).map((p) => [`${p.name} (${S.rp(S.sell(p.price))})`, p.package_code]);
  } else if (f.name === 'paket') {
    rows = (await list('/imei/packages')).map((p) => [`${p.name} (${S.rp(S.sell(p.price))})`, String(p.package_id)]);
  } else {
    const country_id = i.options.getString('negara');
    const platform = i.options.getString('layanan');
    if (f.name === 'layanan' && country_id) rows = (await list('/sms/services', { country_id })).map((s) => [s.name, String(s.platform_id)]);
    if (f.name === 'operator' && country_id && platform) {
      rows = (await smsCatalog(country_id, platform)).map((p) => [`${p.operator} • stok ${p.stock} • ${S.rp(S.sell(p.price))}`, String(p.product_id)]);
    }
  }
  await i.respond(rows.filter(([n, v]) => `${n} ${v}`.toLowerCase().includes(q)).slice(0, 25).map(([n, value]) => ({ name: cut(n), value })));
}

client.on(Events.InteractionCreate, async (i) => {
  try {
    if (i.isAutocomplete()) return await autocomplete(i);
    if (i.customId?.startsWith('shop:')) return await shop.interaction(i);
    if (i.isButton()) {
      const [action, id] = i.customId.split(':');
      const job = pending.get(id);
      if (!job || job.user !== i.user.id) return await i.reply({ content: 'Konfirmasi sudah kedaluwarsa.', ...EPHEMERAL });
      pending.delete(id); // cegah klik dobel
      if (action === 'no') return await i.update({ content: 'Dibatalkan.', embeds: [], components: [] });
      await i.deferUpdate();
      await i.editReply({ components: [] });
      return await job.run(i);
    }
    if (i.isChatInputCommand()) {
      await i.deferReply(EPHEMERAL); // semua balasan privat
      await handle(i);
    }
  } catch (e) {
    console.error(e.message);
    if (i.deferred || i.replied) await i.editReply({ content: `❌ ${cut(e.message, 500)}`, embeds: [], components: [] }).catch(() => {});
  }
});

// ---------- webhook ----------
const app = express();
app.post('/callback', express.raw({ type: '*/*' }), (req, res) => {
  const sig = crypto.createHmac('sha256', env.DITOPUP_CALLBACK_SECRET || '').update(req.body).digest('hex');
  const got = Buffer.from(req.get('X-Signature') || '');
  if (!env.DITOPUP_CALLBACK_SECRET || got.length !== sig.length || !crypto.timingSafeEqual(got, Buffer.from(sig))) {
    return res.status(401).send('invalid signature');
  }
  try {
    const event = JSON.parse(req.body);
    if (event.data?.ref_id) S.apply(event.data.ref_id, event.data);
    res.send('OK');
  } catch (e) {
    console.error(e);
    res.status(500).send('error');
  }
});

client.on(Events.MessageCreate, assistant.onMessage);
client.on(Events.ChannelDelete, (channel) => {
  const t = shop.byChannel(channel.id);
  if (t) shop.cancel(t.id); // tiket dihapus manual: refund bila sudah bayar
});

client.once(Events.ClientReady, () => {
  console.log(`Online: ${client.user.tag}`);
  setInterval(() => S.poll().catch(console.error), 10000);
  const tick = () => stock.update(client).catch((e) => console.error('Stok:', e.message));
  tick();
  setInterval(tick, 120000);
});
app.listen(Number(env.CALLBACK_PORT || 3000));
client.login(env.DISCORD_TOKEN);
