// Disusun dari Syarat & Ketentuan DITOPUP dan dokumentasi API-nya. Sesuaikan dengan aturan tokomu.
const GENERAL = [
  'Data yang salah dari pembeli (ID, server, nomor, link) bukan tanggung jawab toko.',
  'Harga berlaku saat pesanan dibuat dan bisa berubah sewaktu-waktu.',
  'Dilarang memakai layanan untuk penipuan atau aktivitas melanggar hukum.',
];
const REFUND = 'Pesanan yang gagal di sistem dikembalikan otomatis ke saldo.';

const TERMS = {
  game: ['Game', ['Cek User ID, Server/Zone, dan nama akun sebelum membeli.', 'Top up yang sudah masuk tidak bisa dibatalkan.', REFUND]],
  premium: ['Aplikasi Premium', ['Ikuti aturan akun sharing/private di deskripsi produk.', 'Mengubah password/profil atau login di luar ketentuan menggugurkan garansi.', 'Lama garansi mengikuti nama produk. Jaga kerahasiaan data akun.']],
  pulsa: ['Pulsa, Data, E-Wallet & Tagihan', ['Pastikan nomor tujuan/ID pelanggan benar.', 'Transaksi sukses ke nomor yang salah tidak bisa dibatalkan.', REFUND]],
  voucher: ['Voucher & Gift Card', ['Cek region dan platform sebelum membeli.', 'Jangan bagikan kode voucher. Kode yang sudah ditukar tidak bisa dikembalikan.', REFUND]],
  smm: ['Sosial Media', ['Akun/postingan tidak boleh privat selama proses.', 'Lama pengerjaan mengikuti vendor. Pesanan tidak bisa dibatalkan atau di-refill.', 'Pesanan sebagian: sisanya dikembalikan ke saldo.', 'Risiko sanksi dari platform sosial media ditanggung pembeli.']],
  esim: ['eSIM', ['Pastikan HP mendukung eSIM dan tidak terkunci operator.', 'QR hanya untuk satu perangkat. Jangan bagikan ke siapa pun.', 'Refund otomatis hanya bila eSIM gagal dibuat.']],
  imei: ['IMEI', ['Pastikan IMEI/serial benar. Satu IMEI diproses satu per satu.', 'Item yang tidak bisa diproses dikembalikan ke saldo.', 'Waktu proses mengikuti estimasi paket.']],
  sms: ['Nomor OTP', ['Nomor bersifat sementara, jangan dipakai untuk akun penting.', 'Bisa dibatalkan setelah 2 menit bila belum ada SMS. Setelah kode masuk tidak bisa direfund.', 'Waktu habis tanpa SMS: saldo kembali otomatis.']],
  ai: ['Layanan AI', ['Hasil AI bisa keliru. Periksa sebelum dipakai.', 'Tautan gambar/video bisa kedaluwarsa, segera simpan.', 'Tugas gagal dikembalikan ke saldo.']],
  saldo: ['Saldo', ['Saldo hanya untuk transaksi di toko ini dan tidak berbunga.', 'Bayar tepat sesuai nominal sebelum waktu habis.']],
  manual: ['Produk Toko', ['Produk dikirim setelah owner memverifikasi pembayaran dan menekan ACC.', 'Simpan data produk dan jangan dibagikan.', 'Pesanan yang ditolak: saldo dikembalikan.']],
};

function keyOf(category = '') {
  if (/game/i.test(category)) return 'game';
  if (/premium|langganan/i.test(category)) return 'premium';
  if (/voucher|gift/i.test(category)) return 'voucher';
  if (/sosial|social/i.test(category)) return 'smm';
  return 'pulsa';
}

function text(key, custom) {
  const [name, rules] = TERMS[key] || TERMS.manual;
  const list = custom ? custom.split(/;;|\n/).map((s) => s.trim()).filter(Boolean) : rules;
  return `**S&K ${name}**\n${[...list, ...GENERAL].map((r) => `• ${r}`).join('\n')}`.slice(0, 1000);
}

module.exports = { TERMS, keyOf, text };
