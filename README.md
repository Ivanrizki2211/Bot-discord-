# Bot Discord Store (API DITOPUP v1.1)

## Siapkan
1. DITOPUP: aktifkan reseller, buat API key + callback secret, whitelist IP server, isi saldo.
2. Discord Developer Portal: buat aplikasi + bot, salin token dan Client ID, undang dengan scope `bot` dan `applications.commands`.
3. Server Node.js 22.13 ke atas dengan IP tetap (VPS).

## Jalankan
    cp .env.example .env   # lalu isi
    npm install
    npm run deploy         # daftarkan slash command
    npm start

Callback URL (wajib https): https://domainkamu/callback, diteruskan (Nginx/Caddy) ke CALLBACK_PORT.
Tanpa callback bot tetap jalan lewat pengecekan berkala.

## Command
/topup /saldo /kategori /produk /cek /order /status /riwayat /aksescode
/esim beli|cek, /imei beli|cek, /otp beli|cek|batal|selesai|ulang, /ai chat|gambar|video|cek|model
/admin saldo|ubahsaldo|riwayat|supply-*

## Stok real time
- `/stok` cek stok satu produk, `/admin stok-panel` pasang panel yang memperbarui sendiri.
- Isi STOCK_CHANNEL_ID untuk notifikasi restock/habis.
- Panel diperbarui tiap 2 menit (data produk DITOPUP di-cache 2 menit).

## Toko tiket + AI
1. Developer Portal > Bot: aktifkan **Message Content Intent** (wajib, tanpa ini bot gagal login).
2. Beri bot izin Manage Channels, Manage Roles, Send Messages, Embed Links, Read Message History.
3. `/admin produk-tambah`, lalu `/admin produk-isi` (opsional), lalu `/admin toko-panel`.
4. Buyer tekan Beli, tiket dibuat, bayar, owner tekan ACC & Kirim.
5. AI membalas bila owner diam AI_WAIT_MINUTES, atau langsung saat `/admin sibuk aktif:True`.
   Biaya AI dipotong dari saldo DITOPUP toko (maks 20 balasan per tiket).

## Cara uang mengalir
Pelanggan /topup -> QRIS masuk ke saldo DITOPUP kamu -> bot mencatat saldo pelanggan.
Saat order, saldo pelanggan dipotong (harga + MARGIN_PERCENT). Gagal = refund otomatis.
Backup file store.db secara rutin: di situ saldo pelanggan.
