const { EmbedBuilder } = require('discord.js');
const api = require('./api');
const { db } = require('./db');
const { rp, sell } = require('./store');

db.exec('CREATE TABLE IF NOT EXISTS panel (channel_id TEXT PRIMARY KEY, message_id TEXT, filter TEXT)');

const ready = (p) => p.status === 'available' && p.stock !== 0;
const label = (p) => !ready(p) ? '🔴 Habis' : p.stock === null || p.stock === undefined ? '🟢 Tersedia' : `${p.stock <= 5 ? '🟡' : '🟢'} ${p.stock}`;
const line = (p) => `${label(p)} | \`${p.code}\` ${`${p.product} - ${p.name}`.slice(0, 60)} • **${rp(sell(p.price))}**`;

function panelEmbed(all, filter) {
  const q = (filter || '').toLowerCase();
  // Tanpa filter: hanya produk berstok terbatas
  const rows = all.filter((p) => q ? `${p.category} ${p.product} ${p.name}`.toLowerCase().includes(q) : typeof p.stock === 'number');
  let text = '';
  let shown = 0;
  for (const p of rows) {
    const next = `${line(p)}\n`;
    if (text.length + next.length > 3900) break;
    text += next;
    shown++;
  }
  if (rows.length > shown) text += `...dan ${rows.length - shown} produk lain. Pakai /stok.`;
  return new EmbedBuilder().setTitle(`📦 Stok Live${filter ? `: ${filter}` : ''}`.slice(0, 250))
    .setDescription(text || 'Tidak ada produk.').setColor(0x2b6cff)
    .setFooter({ text: 'Diperbarui tiap 2 menit' }).setTimestamp();
}

async function createPanel(channel, filter) {
  const msg = await channel.send({ embeds: [panelEmbed(await api.products(), filter)] });
  db.prepare('INSERT OR REPLACE INTO panel VALUES (?,?,?)').run(channel.id, msg.id, filter || '');
}

let last = null;
function changes(all) {
  const now = new Map(all.map((p) => [p.code, ready(p)]));
  const out = last ? all.filter((p) => last.has(p.code) && last.get(p.code) !== ready(p)) : [];
  last = now;
  return out;
}

let busy = false;
async function update(client) {
  if (busy) return;
  busy = true;
  try {
    const all = await api.refreshProducts();
    const changed = changes(all);
    for (const row of db.prepare('SELECT * FROM panel').all()) {
      try {
        const channel = await client.channels.fetch(row.channel_id);
        await channel.messages.edit(row.message_id, { embeds: [panelEmbed(all, row.filter)] });
      } catch (e) {
        if ([10003, 10008].includes(e.code)) db.prepare('DELETE FROM panel WHERE channel_id=?').run(row.channel_id); // sudah dihapus
        else console.error('Panel stok:', e.message);
      }
    }
    if (changed.length && process.env.STOCK_CHANNEL_ID) {
      const channel = await client.channels.fetch(process.env.STOCK_CHANNEL_ID);
      const rows = changed.slice(0, 15).map((p) => `${ready(p) ? '✅ Restock' : '❌ Habis'}: ${line(p)}`);
      if (changed.length > 15) rows.push(`...dan ${changed.length - 15} perubahan lain.`);
      await channel.send({ embeds: [new EmbedBuilder().setTitle('Perubahan stok').setDescription(rows.join('\n')).setColor(0xf5a623)] });
    }
  } finally { busy = false; }
}

module.exports = { ready, label, line, createPanel, update, changes, panelEmbed };
