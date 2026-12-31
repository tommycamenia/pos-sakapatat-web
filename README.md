# Sakapatat POS · Semarang

MVP untuk operasional dine-in Sakapatat Beer Garden, Jl. Diponegoro No. 24, Semarang. Antarmuka berbahasa Indonesia, nominal dalam rupiah, dan waktu memakai zona Asia/Jakarta. Denah dan kapasitas meja adalah data demo.

## Produksi

Branch `production` menerbitkan Worker ke GPT Site privat dengan database D1 khusus produksi. Katalog, meja, dan transaksi dimulai kosong. Pemilik Site menjadi admin awal melalui `POS_OWNER_EMAIL` yang dikonfigurasi sebagai secret Sites. Identitas staf ditangani oleh login ChatGPT.

1. Tambahkan email staf dan perannya di **Panel Admin → Staf**. Berikan akses Site kepada email yang sama lewat pengaturan berbagi GPT Sites. Kedua izin dibutuhkan.
2. Masukkan menu, harga, dan meja yang sudah disahkan di panel admin. Shift pertama memerlukan setidaknya satu meja dan satu menu aktif.
3. Gunakan **Panel Admin → Audit** untuk melihat 100 aktivitas terakhir. Database mencatat perubahan staf, master data, dan aksi operasional yang berhasil. Penonaktifan akun menghentikan akses aplikasi pada permintaan berikutnya.
4. Kasir mencatat QRIS dan kartu setelah memverifikasi perangkat merchant. Pengaturan pajak, service charge, refund, dan integrasi printer outlet masih perlu diselesaikan sebelum memakai POS untuk transaksi nyata.

## Menjalankan demo lokal

Gunakan Node.js 24 atau lebih baru. Aplikasi memakai modul bawaan Node.js dan tidak memerlukan instalasi paket.

```sh
node server.js
```

Buka [http://127.0.0.1:3000](http://127.0.0.1:3000). SQLite menyimpan transaksi di `data/pos.sqlite`. Gunakan `PORT` atau `POS_DB` untuk mengubah port atau lokasi database. Untuk demo sementara, jalankan `POS_DB=:memory: node server.js`.

## Simulasi satu shift

1. Buka shift dengan nama kasir dan modal tunai Rp100.000.
2. Buka meja G01. Tambahkan satu Belgian Fries Regular dengan pilihan saus dan satu Ice Tea, lalu kirim pesanan. Total demo Rp57.000.
3. Pada **Layar Dapur** dan **Layar Bar**, mulai proses masing-masing tiket, lalu tandai siap. Tambahan pesanan menghasilkan tiket tersendiri.
4. Catat pembayaran Rp30.000 tunai, lalu Rp27.000 QRIS dengan referensi demo. Di **Kas & Shift**, buka struk dari transaksi lunas dan cetak bila diperlukan.
5. Tutup shift dengan kas fisik Rp130.000. Jika nilainya berbeda, isi alasan selisih. Shift hanya dapat ditutup setelah semua meja dan tiket diselesaikan.

Layar membaca pembaruan dari server setiap beberapa detik. Pesanan di draft berada di tab yang digunakan sampai dikirim. Tanggal operasional mengikuti tanggal pembukaan shift sehingga transaksi sesudah tengah malam tetap masuk shift yang sama.

## Ruang lingkup demo

Pada demo lokal, katalog adalah pilihan produk dari [menu restoran](https://online.fliphtml5.com/brgzy/byca/), [menu bar](https://online.fliphtml5.com/ixeum/posy/), dan [menu wine](https://online.fliphtml5.com/ixeum/hgqt/). Harga, denah, dan struk dipakai untuk simulasi. Total tagihan demo memakai harga item dengan pembulatan rupiah. PBJT dan service charge belum diterapkan.

Server Node.js lokal terikat ke localhost dan menjalankan demo tanpa autentikasi. Pengujian Worker produksi menggunakan database SQLite sementara dengan antarmuka D1. Integrasi pembayaran, inventaris, refund, dan mode offline belum tersedia.

Logo outlet bersumber dari [profil resmi Sakapatat Semarang](https://linktr.ee/sakapatatsemarang).

## Verifikasi

```sh
node --test
```

Pengujian mencakup perutean dapur dan bar, pengiriman ulang, konflik perubahan, pembayaran gabungan, tutup shift, serta data setelah server dimulai ulang.
