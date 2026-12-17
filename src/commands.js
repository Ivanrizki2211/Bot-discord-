const { SlashCommandBuilder: C, REST, Routes } = require('discord.js');

const str = (name, desc, required = true, auto = false) => (o) =>
  o.addStringOption((s) => s.setName(name).setDescription(desc).setRequired(required).setAutocomplete(auto));
const int = (name, desc, required = true, min = 1) => (o) =>
  o.addIntegerOption((s) => s.setName(name).setDescription(desc).setRequired(required).setMinValue(min));
const cmd = (name, desc, ...opts) => opts.reduce((c, f) => f(c), new C().setName(name).setDescription(desc));
const sub = (name, desc, ...opts) => (c) =>
  c.addSubcommand((s) => opts.reduce((x, f) => f(x), s.setName(name).setDescription(desc)));
const ref = str('ref', 'ID transaksi', true, true);
const target = [str('produk', 'Cari produk', true, true), str('target', 'ID / nomor / link tujuan'), str('zone', 'Server / Zone ID', false)];
const otpRef = ['cek', 'batal', 'selesai', 'ulang'].map((n) => sub(n, `OTP: ${n}`, ref));

const commands = [
  cmd('saldo', 'Cek saldo kamu'),
  cmd('sk', 'Syarat dan ketentuan', (c) => c.addStringOption((o) => o.setName('jenis').setDescription('Jenis produk').setRequired(true)
    .addChoices(...Object.entries(require('./terms').TERMS).map(([value, [name]]) => ({ name, value }))))),
  cmd('topup', 'Isi saldo (QRIS dll)', int('nominal', 'Nominal Rupiah', true, 1000), str('metode', 'Metode bayar', false, true)),
  cmd('kategori', 'Daftar kategori produk'),
  cmd('produk', 'Cari produk dan harga', str('cari', 'Kata kunci', false), str('kategori', 'Kategori', false, true)),
  cmd('stok', 'Cek stok terbaru satu produk', str('produk', 'Cari produk', true, true)),
  cmd('cek', 'Cek nama akun tujuan', ...target),
  cmd('order', 'Beli produk (game, pulsa, premium, SMM, dll)', ...target, int('qty', 'Jumlah (SMM: jumlah paket)', false)),
  cmd('status', 'Cek status transaksi', ref),
  cmd('riwayat', 'Riwayat transaksi kamu'),
  cmd('aksescode', 'Ambil kode login akun premium', ref, str('email', 'Email akun', false)),
  cmd('esim', 'eSIM travel',
    sub('beli', 'Beli eSIM', str('negara', 'Negara/region', true, true), str('paket', 'Paket', true, true)),
    sub('cek', 'Lihat QR dan status', ref)),
  cmd('imei', 'Cek & daftar IMEI',
    sub('beli', 'Pesan layanan IMEI', str('paket', 'Paket', true, true), str('nomor', 'IMEI/serial, pisahkan koma (maks 10)'),
      str('jenis', 'imei / serial / iccid / imsi', false), (s) => s.addBooleanOption((b) => b.setName('setuju').setDescription('Setuju syarat paket'))),
    sub('cek', 'Lihat hasil', ref)),
  cmd('otp', 'Nomor OTP sementara',
    sub('beli', 'Beli nomor', str('negara', 'Negara', true, true), str('layanan', 'Layanan', true, true), str('operator', 'Operator', true, true)),
    ...otpRef),
  cmd('ai', 'DITOPUP AI',
    sub('chat', 'Tanya AI', str('pesan', 'Pertanyaan')),
    sub('gambar', 'Buat gambar', str('prompt', 'Deskripsi'), str('rasio', 'mis. 1:1 atau 16:9', false)),
    sub('video', 'Buat video', str('prompt', 'Deskripsi')),
    sub('cek', 'Cek hasil gambar/video', ref),
    sub('model', 'Daftar model dan harga')),
  cmd('admin', 'Khusus admin toko',
    sub('saldo', 'Saldo DITOPUP toko'),
    sub('ubahsaldo', 'Tambah/kurangi saldo user', (s) => s.addUserOption((u) => u.setName('user').setDescription('User').setRequired(true)),
      (s) => s.addIntegerOption((i) => i.setName('jumlah').setDescription('Boleh negatif').setRequired(true))),
    sub('riwayat', 'Riwayat dari DITOPUP', (s) => s.addStringOption((o) => o.setName('jenis').setDescription('Jenis').setRequired(true)
      .addChoices(...['orders', 'deposits', 'esim', 'imei', 'sms'].map((v) => ({ name: v, value: v }))))),
    sub('stok-panel', 'Pasang panel stok live di channel ini', str('filter', 'Kategori atau nama produk', false)),
    sub('toko-panel', 'Pasang panel toko bertombol'),
    sub('produk-tambah', 'Tambah produk toko', str('nama', 'Nama produk'), int('harga', 'Harga jual'), str('info', 'Keterangan', false)),
    sub('produk-isi', 'Isi stok produk', int('id', 'ID produk'), str('isi', 'Pisahkan dengan ;;', false),
      (s) => s.addAttachmentOption((a) => a.setName('file').setDescription('File .txt, 1 stok per baris'))),
    sub('produk-sk', 'Atur S&K khusus produk toko', int('id', 'ID produk'), str('isi', 'Pisahkan aturan dengan ;;')),
    sub('produk-hapus', 'Nonaktifkan produk', int('id', 'ID produk')),
    sub('sibuk', 'AI langsung balas tiket', (s) => s.addBooleanOption((b) => b.setName('aktif').setDescription('Mode sibuk').setRequired(true))),
    sub('supply-tambah', 'Setor nomor Telegram', str('negara', 'mis. Indonesia'), str('nomor', '628xxx, pisahkan koma')),
    sub('supply-list', 'Daftar nomor disetor'),
    sub('supply-hapus', 'Tarik nomor', str('nomor', '628xxx')),
    sub('supply-sms', 'Teruskan SMS Telegram', str('nomor', '628xxx'), str('pesan', 'Isi SMS')),
    sub('supply-pendapatan', 'Stok dan bagi hasil')),
].map((c) => c.toJSON());

module.exports = commands;

if (require.main === module) {
  const { CLIENT_ID, GUILD_ID, DISCORD_TOKEN } = process.env;
  new REST().setToken(DISCORD_TOKEN)
    .put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands })
    .then(() => console.log(`${commands.length} command terdaftar.`));
}
