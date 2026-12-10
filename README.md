# Affiliate Decision Dashboard

Dashboard lokal untuk menggabungkan laporan komisi Shopee Affiliate, Meta Ads,
dan klik Shopee. Menghitung laba, ROAS, keputusan per tag, kebocoran klik,
dan riwayat harian per akun. Semua pemrosesan berada di browser. Riwayat harian
disimpan di browser, atau di database bersama Supabase bila dikonfigurasi
([SUPABASE.md](SUPABASE.md)).

## Pilih repo sesuai pekerjaan

Gunakan repo ini untuk analisis lokal, pemeriksaan CSV, laporan CSV/JSON/PDF,
serta riwayat harian dengan backup dan pemulihan per akun. Gunakan
[affiliate-harian](https://github.com/adrianleoh1992/affiliate-harian) bila
pekerjaan memerlukan workspace tim dan sinkronisasi Supabase opsional.
Keduanya memiliki penyimpanan harian dan deduplikasi; keberadaan fitur harian
bukan pembeda antarrepo.

Perbandingan berikut diperiksa pada `main` tanggal **2 Oktober 2026**:

| Kebutuhan | Repo ini: `affiliate-dashboard` | `affiliate-harian` |
|---|---|---|
| Impor Shopee Affiliate, Meta Ads, dan klik | Ada; validasi dan rincian baris bermasalah | Ada; agregasi harian dan analisis |
| Riwayat harian per akun | IndexedDB; fingerprint baris/file dan log unggahan | IndexedDB; fingerprint baris/file dan log unggahan |
| Cadangan harian | JSON lengkap dengan fingerprint, pratinjau, dan pemulihan akun | Ekspor JSON agregat/log; belum ada antarmuka pemulihan harian |
| Hasil analisis | CSV, JSON analisis, PDF, dan snapshot | CSV dan snapshot; analisis dari data tersimpan |
| Kolaborasi tim | Tidak ada backend atau sinkronisasi cloud | Workspace Supabase; push/pull manual, peran owner/editor/viewer |
| Dependensi saat halaman dibuka | Skrip dan font tersedia lokal di `vendor/` | Google Fonts, PapaParse, Chart.js dari CDN; SDK Supabase saat fitur cloud dipakai atau sesi dipulihkan |

Sumber perbandingan:
[dashboard `caa7be4`](https://github.com/adrianleoh1992/affiliate-dashboard/tree/caa7be44f27c332e37c6544063a1077041f4a110)
dan [harian `f0a6104`](https://github.com/adrianleoh1992/affiliate-harian/tree/f0a6104065ee963923abd1f3b7932228d4155e2b).
Keduanya tetap mempunyai tujuan berbeda. Format database dan JSON bukan kontrak
migrasi antarrepo; periksa sumber dan buat backup sebelum memindahkan data.

## Status `main` dan sumber utama

Sumber aplikasi ini adalah
[adrianleoh1992/affiliate-dashboard](https://github.com/adrianleoh1992/affiliate-dashboard),
dengan [`index.html`](index.html) sebagai titik masuk. Panduan ini berangkat dari
`main` pada commit `caa7be4`. Fitur harian, deduplikasi, snapshot, dan pemulihan
backup sudah ada pada commit tersebut.

[Draft PR #5](https://github.com/adrianleoh1992/affiliate-dashboard/pull/5)
masih merupakan usulan terpisah pada pemeriksaan 2 Oktober 2026
(`0bd9698`): antrean pencocokan iklan, pembacaan kesiapan keputusan, dan
penggantian periode harian. Panduan `main` ini tidak mengasumsikan usulan itu
sudah digabung.

Lanjutkan ke [cara menjalankan](#menjalankan), [contoh tugas](#contoh-tugas),
[hasil ekspor](#ekspor-analisis-dan-pdf), [pemulihan dan batas data](#data-revisi-dan-pemulihan),
atau [pengujian](#pengujian). Panduan kontributor ada di [AGENTS.md](AGENTS.md).

## Menjalankan

Buka `index.html` langsung, atau gunakan server lokal agar origin penyimpanan konsisten:

```bash
npm ci
npm start
# http://127.0.0.1:8899
```

Pustaka PapaParse, Chart.js, jsPDF, AutoTable, serta font Plus Jakarta Sans (OFL) tersedia di `vendor/`; halaman aplikasi tidak
meminta skrip, font, atau data dari pihak ketiga, kecuali `graph.facebook.com` saat Anda
sendiri menekan **Tarik dari Ads Manager**. `index-daily.html` mengarah ke
halaman utama yang sudah memuat fitur harian. `legacy-v1.html` disimpan sebagai
arsip pembanding dan tidak disertakan dalam build produksi. Pustaka dan font PDF
baru dimuat saat membuat PDF agar pembukaan dashboard tetap ringan.

## Contoh tugas

- "Bantu analisis CSV affiliate, Meta Ads per hari, dan klik untuk akun ini.
  Periksa penolakan baris, periode, PPN, serta mapping sebelum menilai tag."
- "Simpan riwayat harian, buka kembali setelah reload, lalu buat backup akun.
  Jelaskan perbedaan backup harian, snapshot, dan JSON analisis."
- "Buat PDF ringkas serta CSV keputusan dari periode pilihan. Jelaskan
  cakupan sumber dan tanggal yang tidak mempunyai data."
- "Periksa regresi deduplikasi dengan fixture sintetis melalui
  `npm run test:unit`; jangan gunakan laporan pelanggan."

Tugas yang meminta workspace bersama, schema Supabase, atau sinkronisasi tim
dimulai di [affiliate-harian](https://github.com/adrianleoh1992/affiliate-harian).

## Alur penggunaan

1. Pilih atau buat akun di bagian atas. CSV tidak menjamin identitas akun,
   sehingga konteks akun harus dipilih dengan benar.
2. Unggah CSV laporan komisi affiliate, laporan Meta Ads **per hari**, dan
   laporan klik. Baca hasil pemeriksaan per file. Jika hanya sebagian baris valid,
   perbaiki CSV atau pilih **Muat baris valid saja** secara eksplisit. Laporan
   affiliate diperlukan untuk analisis keputusan.
3. Periksa rentang tanggal, kelengkapan laporan, PPN sesuai tagihan, dan mapping.
   PPN awal di antarmuka adalah 0%; pilihan dan ambang disimpan per akun.
4. Tinjau rencana simpan, lalu tekan **Simpan** untuk memasukkan agregat ke
   riwayat harian. Unggahan saja belum menyimpan transaksi ke IndexedDB.
5. Gunakan **Simpan Snapshot** untuk menyimpan hasil analisis periode terpilih.
6. Setelah reload, buka **Data Tersimpan** untuk riwayat harian atau **Snapshot**
   untuk snapshot. Tidak perlu mengunggah CSV kembali untuk membuka keduanya.

File identik yang berganti nama dan baris identik dari beberapa file disaring.
File berbeda dengan nama dan ukuran sama tetap dapat dibaca. File CSV rusak
atau tidak dikenali ditolak. Menghapus file dari layar menghitung ulang dari
file yang tersisa; data harian yang telah disimpan dikelola terpisah.

CSV UTF-8 dan UTF-16 dengan BOM, pemisah koma/titik koma/tab, angka lokal, serta
teks berkutip lintas baris didukung. Ukuran maksimum 75 MiB per CSV; file Excel
harus diekspor sebagai CSV terlebih dahulu. Laporan Meta yang merangkum beberapa
hari dalam satu baris ditolak karena tidak dapat menghasilkan riwayat harian
yang benar. Kesalahan angka, tanggal, atau kolom ditampilkan dengan rincian
yang dapat diunduh. Tombol batal menghentikan batch yang sedang dibaca.

Kolom pengembalian dana kosong dan penanda `--` pada waktu selesai opsional
dikenali sebagai nilai yang belum tersedia pada ekspor Shopee; keduanya tidak
menolak pesanan yang valid. Komisi wajib, biaya iklan, dan tanggal utama tetap
harus valid. Catatan berulang diringkas per jenis/kolom dengan jumlah kejadian
dan contoh baris, sementara kesalahan selalu ditampilkan lebih dahulu.

Rentang tanggal pilihan sendiri dipertahankan saat menambah file; pilihan
semua tanggal mengikuti cakupan data terbaru. Pencarian tag dan filter keputusan
membantu mempersempit tabel. Tombol metrik menampilkan kolom tambahan.

## Koneksi Meta Ads Manager

Di kotak **Meta Ads**, tombol **Tarik dari Ads Manager** mengambil laporan harian
per iklan langsung dari Meta Marketing API (Graph API `v24.0`), tanpa ekspor CSV.
Hasilnya diubah ke kolom yang sama dengan ekspor Ads Manager (breakdown
Waktu → Hari) dan melewati pemeriksaan, pencocokan tag, serta alur **Simpan**
yang sama dengan file unggahan. Kolom yang terisi: tanggal, nama iklan/ad set/
kampanye, biaya, impresi, jangkauan, frekuensi, klik tautan, klik semua, CTR, CPM,
landing page view, status penayangan iklan saat ini, dan tiga peringkat kualitas.

Browser memanggil `graph.facebook.com` langsung. Tidak ada backend, jadi token
hanya dikirim ke Meta. Token disimpan di memori tab; jika **Ingat token di browser
ini** dicentang, token disimpan di localStorage perangkat itu per akun dashboard.
Jangan mencentangnya di komputer bersama. **Hapus token** menghapusnya.

### Yang perlu Anda siapkan sekali

Disarankan token **System User** karena dapat dibuat tanpa kedaluwarsa:

1. Di [developers.facebook.com](https://developers.facebook.com/apps), buat aplikasi
   tipe Bisnis dan hubungkan ke portofolio bisnis yang memiliki akun iklan. Tambahkan
   produk/kasus penggunaan Marketing API. Mode pengembangan sudah cukup untuk membaca
   akun iklan milik bisnis sendiri; App Review tidak diperlukan untuk itu.
2. Di Meta Business Suite → Pengaturan Bisnis → Pengguna → **Pengguna sistem**, buat
   pengguna sistem, lalu **Tetapkan aset**: akun iklan (cukup akses melihat performa)
   dan aplikasi tadi.
3. Pada pengguna sistem itu, pilih **Buat token**, pilih aplikasi, masa berlaku
   **Tidak pernah**, dan centang izin `ads_read` saja. Salin token, lalu tempel di
   dialog dashboard dan tekan **Muat akun iklan**.

Alternatif cepat untuk mencoba: token pengguna dari Graph API Explorer dengan izin
`ads_read`. Token ini kedaluwarsa dalam hitungan jam (token jangka panjang sekitar
60 hari), sehingga perlu ditempel ulang.

### Perilaku dan batasan

- Default rentang adalah 7 hari sampai kemarin menurut zona waktu akun iklan,
  karena angka hari berjalan masih berubah. Satu tarikan maksimum 400 hari dan
  dipecah per 14 hari.
- Iklan yang dihapus atau diarsipkan ikut diminta. Setiap tarikan juga
  membandingkan total biaya harian akun iklan dengan jumlah baris iklan. Bila
  ada selisih, data tetap dimuat, dialog tetap terbuka dengan peringatan, dan
  selisihnya masuk catatan kualitas ekspor, karena biaya yang hilang membuat
  ROAS terlihat lebih baik dari kenyataan.
- Menarik ulang dari akun iklan yang sama **mengganti** tanggal yang diminta saja.
  Hari lain dari tarikan sebelumnya tetap dipakai dan tidak ditarik ulang. Akun
  iklan lain pada tanggal yang sama ditambahkan, bukan ditolak.
- CSV Meta yang diunggah dan tarikan untuk tanggal yang sama ditolak di kedua
  arah agar biaya tidak terhitung dua kali, kecuali kolom `Ad ID` di CSV
  menunjukkan akun iklan yang berbeda. Ad ID yang sudah dibulatkan spreadsheet
  (notasi E+ atau berakhiran 000) tidak dipercaya; nama iklan yang menentukan.
  Hapus salah satunya terlebih dahulu, atau tarik akun iklan lain itu juga.
- Nama iklan, ad set dan kampanye, status penayangan, dan tiga peringkat adalah
  kondisi iklan saat ini (Meta melaporkan nama dan status terkini untuk tanggal
  lama juga), sama seperti kolom ekspor Ads Manager. Kolom-kolom itu tidak
  dihitung sebagai isi baris; Ad ID yang membedakan baris. Hari yang ditarik ulang
  dengan angka yang sama dikenali sebagai duplikat saat **Simpan**, walaupun
  iklannya sudah diganti nama atau statusnya berubah.
- Penggantian hanya berlaku untuk data di layar. Riwayat yang sudah **Disimpan**
  menambahkan setiap baris yang angkanya berbeda, jadi hari yang angkanya
  direvisi Meta sejak disimpan akan terhitung dua kali bila disimpan lagi.
  Dialog menyebut hari di rentang yang sudah tersimpan, dan panel Simpan
  menandai **Periode bertumpuk**. Untuk hari itu, analisis di layar saja, atau
  hapus tanggalnya di Data Tersimpan lalu simpan ulang.
- Menutup dialog (Esc, Tutup, atau klik di luar) membatalkan tarikan yang sedang
  berjalan. Berganti atau membuat akun dashboard juga membuang hasil tarikan dan
  token di memori.
- **Hapus token** menghapus token yang diingat untuk semua akun dashboard di
  browser itu.
- Hanya akun iklan bermata uang IDR yang diterima.
- Aplikasi dalam mode pengembangan memiliki batas permintaan yang lebih rendah.
  Jika muncul pesan batas permintaan, tunggu beberapa menit atau persempit rentang.
- Jika pengaturan aplikasi **Require App Secret** aktif, panggilan dari browser
  ditolak karena app secret tidak boleh berada di browser. Biarkan nonaktif.
- Nama iklan yang diawali `=`, `+`, `-`, atau `@` diberi awalan `'` oleh pengaman
  formula CSV, sehingga mapping manual untuk nama tersebut perlu ditulis ulang.
- Pengujian otomatis memakai respons Graph API tiruan. Bentuk datanya (format ID
  akun, mata uang, status iklan, peringkat, format biaya, dan `link_click` sebagai
  "Link clicks") sudah dicocokkan dengan akun iklan asli lewat konektor Meta
  read-only. Panggilan langsung dari browser ke `graph.facebook.com` dengan token
  asli, termasuk filter status iklan, belum diuji dari repositori ini.

## Ekspor analisis dan PDF

Klik **Ekspor data**, lalu pilih format dan isi laporan:

- **CSV:** keputusan tag, rincian iklan, kinerja harian, atau pencocokan nama.
  Untuk tag, pilih semua tag atau hasil pencarian/filter yang sedang terlihat.
  Ad ID ditulis sebagai `="…"` agar spreadsheet tidak membulatkannya ke 15 digit.
  Setiap baris menyertakan akun dan periode; angka mempertahankan presisinya,
  dan teks sumber yang dapat menjadi formula spreadsheet dinetralkan.
- **JSON:** seluruh hasil analisis, parameter, dan catatan kualitas data dalam
  format `affiliate-analysis` versi 1. JSON analisis bukan backup yang dapat
  dipulihkan ke penyimpanan harian.
- **PDF:** klik **PDF**, isi judul, lalu unduh Ringkas, Standar, atau Lengkap.
  Semua mode dimulai dengan halaman **Dashboard utama**: Komisi Total, Spend
  Iklan, Laba Bersih, ROAS Total, metrik klik, prioritas anggaran, serta kartu
  Scale/Pantau/Stop/Organik. Klik memakai tag dan jendela pembanding yang sama
  dengan dashboard; sumber yang tidak tersedia ditandai `-`.
  Halaman berikutnya berisi grafik tren, peta keputusan, diagram laba, dan
  perbandingan enam tag dengan biaya terbesar. Peluang organik serta konsentrasi
  anggaran dari dashboard juga disertakan. Ini tata letak PDF dengan teks dan
  grafik vektor, bukan tangkapan layar yang memotong dashboard panjang.
  Tag dengan biaya dan komisi sama-sama nol tidak disertakan dalam grafik,
  tabel, rincian iklan, maupun jumlah tag. Tag organik, tag dengan biaya tanpa
  komisi, dan komisi negatif tetap disertakan. Komisi tertunda yang bobotnya nol
  tetap dianggap komisi. Filter pencarian dashboard tidak mengurangi PDF.
  Standar menambahkan metrik tag, iklan, dan
  harian. Lengkap menambahkan alasan keputusan, pencocokan, status, produk,
  dan rincian lain yang tersedia pada hasil.

Grafik dan tabel harian memakai komisi efektif yang sama dengan ringkasan.
Tanggal tanpa baris sumber menjadi celah grafik dan tanda `-` pada tabel;
nilainya tidak diasumsikan nol. Catatan cakupan menjelaskan bahwa laba total
memakai seluruh data yang tersedia saat rentang sumber berbeda.

PDF dibuat lokal dengan grafik vektor yang tetap tajam saat diperbesar dan teks
yang dapat dipilih. Format A4 memakai header tabel berulang dan nomor halaman.
Tabel menampilkan nilai Rupiah hingga dua desimal; grafik memakai skala ribu/juta
sesuai nilai dan mencantumkan satuannya. Banyak halaman mengikuti
jumlah data. Produk/toko yang sudah dibatasi mesin analisis diberi keterangan
cakupan ringkasan. Font Noto Sans Latin disertakan lokal; karakter di luar
cakupannya, misalnya emoji atau sebagian aksara Asia, ditulis sebagai `[U+XXXX]`
dengan catatan agar identitas label tidak hilang. Data Unicode asli tetap ada
pada CSV/JSON. **Cetak lewat browser** tersedia sebagai alternatif.

## Arti angka dan keputusan

- **Komisi efektif:** komisi selesai ditambah komisi tertunda dikalikan bobot
  tertunda. Status dibatalkan dan belum dibayar dikecualikan. Kolom komisi per
  produk didahulukan bila ada; kolom alternatif digunakan bila diperlukan.
- **Biaya:** biaya Meta ditambah PPN satu kali. ROAS adalah komisi efektif
  dibagi biaya; ROAS berbayar memisahkan komisi tag organik.
- **Keputusan:** Scale, Pantau, Stop, Organik, atau Belum cukup data. Untuk tag
  berbayar, keputusan menggunakan biaya, komisi, dan hari produksi yang sudah
  matang menurut lag atribusi. Kolom utama tetap menunjukkan total periode;
  alasan keputusan menyebut dasar yang matang.
- **Lag dan order:** distribusi lag dan penyelesaian menghitung order unik,
  bukan jumlah baris produk. Rekomendasi H+0 tetap dapat bernilai nol.
- **Mapping:** urutannya mapping manual per Ad ID (baris `id:<Ad ID>`, untuk
  iklan yang namanya kembar), mapping manual nama iklan, segmen pipa yang sama
  persis dengan tag, nama iklan yang sama persis dengan sub_id di laporan
  komisi **atau** laporan klik, nama lama iklan yang sama di data yang dimuat,
  lalu tag yang pernah didapat Ad ID itu dari nama persisnya. "Sama persis"
  memperhatikan huruf besar-kecil; spasi dan tanda baca diabaikan. Mapping
  manual yang ditulis dengan huruf kapital hanya berlaku untuk ejaan itu; yang
  huruf kecil semua (termasuk mapping lama) berlaku untuk ejaan lain, kecuali
  ejaan yang punya sub_id sendiri. Nama yang hanya beda huruf, mirip, atau
  mengandung tag lain hanya menjadi saran (keyakinan di bawah 50%): biayanya
  tetap di nama iklan sampai sarannya diklik di tab Matching. Saran untuk iklan
  bernama kembar disimpan per Ad ID.
- **Unit iklan:** satu unit per Ad ID. Ekspor tanpa kolom Ad ID dikelompokkan
  per nama; baris tanpa ID ikut ke satu-satunya Ad ID yang memakai nama itu.
  Ad ID yang dibulatkan spreadsheet (notasi E+, atau lebih dari 15 digit dengan
  ekor nol) hanya ikut ke Ad ID utuh dengan nama yang sama dan nilai yang cocok
  dengan pembulatannya. Tag per Ad ID disimpan di browser per akun dashboard.
- **Laporan klik:** tanda "-" memisahkan lima slot sub_id. Bila ada tepat lima
  slot, slot pertama adalah tag. Bila lebih, tag itu sendiri memuat "-": bila
  empat slot terakhir kosong, seluruh nilai sebelumnya adalah tag; bila tidak,
  dipakai sub_id terpanjang dari laporan komisi yang menjadi awalannya.
- **Klik masuk rendah:** pemetaan ditandai bila klik Shopee pada tag kurang dari
  25% klik link Meta pada hari iklan berjalan dalam jendela laporan klik,
  setelah minimal 7 hari dan 300 klik Meta. Hari tanpa satu klik pun di laporan
  klik (file yang tidak dimuat) tidak dihitung.
- **Klik:** perbandingan Meta dan Shopee menggunakan cakupan tanggal laporan
  klik. Data klik yang belum lengkap membatasi diagnosis kebocoran.
- **Kandidat organik:** Maks Biaya/Order merupakan batas biaya per pesanan
  berdasarkan komisi efektif dan target ROI. Angka ini bukan batas CPC;
  CPC memerlukan estimasi konversi klik menjadi pesanan.
- **Perkembangan:** periode dengan tanggal awal berbeda tetap terpisah,
  meskipun tanggal akhirnya sama. Perubahan tag membandingkan dua snapshot
  periode terbaru.

## Data revisi dan pemulihan

Laporan komisi disimpan per pesanan (ID Pemesanan di-hash). Menyimpan laporan
yang direvisi, misalnya status Tertunda menjadi Selesai, **mengganti** angka
setiap pesanan yang ada di file itu; pesanan yang tidak ada di file tetap seperti
sebelumnya. Laporan Meta Ads yang membawa **Ad ID** (tarikan API atau ekspor
dengan kolom Ad ID) mengganti angka per tanggal dan Ad ID, sehingga iklan dengan
nama sama tetap terpisah. File yang hanya memuat sebagian baris produk dari
pesanan yang sudah tersimpan (misalnya setelah **Muat baris valid saja**) ditolak,
agar produk lain pesanan itu tidak terhapus. Kolom pelengkap yang tidak ada di
file (misalnya Results pada tarikan API) tidak mengubah angka tersimpannya. Simpan
laporan sesuai urutan waktu: laporan lama yang disimpan setelah laporan baru
mengembalikan status lama.

Ekspor CSV Meta tanpa Ad ID, laporan klik, dan baris komisi tanpa ID Pemesanan
masih dideduplikasi dengan seluruh isi baris: baris identik dilewati, baris yang
berubah ditambahkan. Satu tanggal tidak boleh berisi iklan tanpa Ad ID dan iklan
dengan Ad ID sekaligus, karena iklan yang sama, termasuk yang berganti nama,
akan terhitung dua kali; penyimpanan seperti itu ditolak.

Untuk **koreksi** laporan jenis itu, hapus file lama dari analisis. Pada
**Data Tersimpan**, hapus tanggal terdampak untuk jenis laporan yang
bersangkutan, lalu unggah dan simpan kembali laporan lengkap yang benar untuk
tanggal tersebut. Jangan menambahkan laporan koreksi ke total lama. Penghapusan per hari membersihkan
penanda deduplikasi yang diperlukan agar unggah ulang dapat memulihkan hari itu.

Database versi lama tetap dipertahankan. Agregat lama yang tidak memiliki
identitas order untuk penggabungan aman akan menolak tambahan yang bertumpang
tindih dan memberikan petunjuk hapus tanggal lalu impor ulang. Aplikasi tidak
mencoba merekonstruksi angka lama yang mungkin sudah salah.

Snapshot dapat diekspor dan diimpor dalam JSON. Di **Data Tersimpan**, gunakan
**Unduh backup** untuk mencadangkan agregat, fingerprint, identitas order yang
di-hash, dan log unggahan. **Pulihkan backup** memvalidasi isi dan menampilkan
akun asal, tujuan, serta cakupan sebelum tombol penggantian dapat dijalankan.
Pemulihan mengganti seluruh riwayat harian akun aktif dalam satu transaksi;
akun lain tidak berubah. Parameter backup hanya referensi, bukan pengganti
pengaturan analisis saat ini. Snapshot dan mapping mempunyai penyimpanan terpisah.

Backup baru memakai `affiliate-daily-backup` versi 1, maksimum 50 MiB. Backup
lama yang tidak lengkap ditolak dengan penjelasan, bukan dipulihkan sebagian.
Rincian tersedia di [DAILY-STORE.md](DAILY-STORE.md). Menghapus penyimpanan browser
tetap menghapus data lokal, sehingga simpan CSV sumber dan backup Anda.

## Pengujian

Node.js 22 atau lebih baru disarankan untuk pengembangan.

```bash
npm ci
npx playwright install chromium
npm test
npm run build
npm audit
```

`npm test` menjalankan mesin hitung, regresi penyimpanan menggunakan
fake-indexeddb, validasi impor/ekspor, pengujian alur browser Chromium dengan
server sementara, serta PDF dengan fixture hingga 100 tag.
Semua fixture sintetis; tidak membaca folder Downloads atau data klien.
Playwright memakai browser terpasangnya, atau Chrome lokal yang ditemukan.
Gunakan `CHROME_PATH` untuk menentukan executable khusus.

File uji lama (`browser.test.js`, `daily-agg.test.js`, `daily-store.test.js`,
`daily-ui.test.js`, `daily-parity.test.js`) mengarah ke suite regresi portabel.
Untuk memeriksa laporan Anda sendiri secara eksplisit:

```bash
node verify.js /path/affiliate.csv /path/ads.csv /path/clicks.csv
```

Verifikasi tersebut memakai pembaca CSV yang sama dengan dashboard dan berhenti
jika ada baris ditolak, sehingga pemeriksaan mesin tidak melewati validasi impor.

Pengujian sintetis membuktikan kasus yang dicakup; tidak menjamin semua variasi
format ekspor dan kondisi browser telah tercakup.

## Struktur dan deployment

| File | Fungsi |
|---|---|
| `engine.js` | Mesin hitung murni untuk browser dan Node |
| `cloud-store.js`, `cloud-panel.js` | Database bersama Supabase (opsional), lihat [SUPABASE.md](SUPABASE.md) |
| `supabase/migrations/` | Skema, RLS, dan fungsi database bersama |
| `import-pipeline.js` | Deteksi format, normalisasi, dan diagnostik CSV |
| `export-data.js` | CSV/JSON analisis dan sanitasi nama file |
| `meta-api.js` | Klien Marketing API dan konversi ke format ekspor Meta |
| `meta-connect.js` | Dialog Tarik dari Ads Manager |
| `pdf-export.js` | Susunan laporan visual PDF dan tabel multi halaman |
| `pdf-charts.js` | Grafik tren, perbandingan tag, dan peta keputusan vektor |
| `app.js`, `index.html`, `styles.css` | Antarmuka, impor, snapshot, grafik, ekspor |
| `daily-agg.js` | Deduplikasi dan agregasi harian |
| `daily-store.js` | Transaksi IndexedDB dan migrasi |
| `daily-layer.js` | Rencana simpan dan tampilan data harian |
| `*.regression.test.js`, `engine.test.js` | Pengujian sintetis otomatis |
| `scripts/build.js` | Menyalin aset aplikasi yang diizinkan ke `dist/` |
| `scripts/vendor.js` | Memperbarui aset lokal dari dependensi terkunci |

Build produksi hanya berisi aset aplikasi. Vercel menggunakan `npm run build`
dan direktori `dist/`; pengujian dan berkas pengembangan tidak ikut dipublikasikan.
Untuk memperbarui pustaka, ubah dependensi, jalankan `npm run vendor`, kemudian
jalankan seluruh pengujian dan commit `package-lock.json` beserta aset vendor.
Font PDF terkemas pada `vendor/pdf-font.js` (Noto Sans Regular/Bold), dengan
lisensi OFL pada `vendor/NotoSans-LICENSE.txt`; script vendor tidak mengganti font.

Laporan audit awal ada di [AUDIT.md](AUDIT.md), dan perbaikan alur/ekspor terbaru
beserta batasannya ada di [EXPERIENCE.md](EXPERIENCE.md).

CSV dan spreadsheet diabaikan Git. Tidak ada backend, analytics, pengiriman
laporan, atau sinkronisasi cloud.
