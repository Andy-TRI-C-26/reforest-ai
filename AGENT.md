# AGENT.md: Panduan untuk AI Coding Agent

Dokumen ini untuk AI coding agent (Claude Code, Gemini CLI, Cursor, Copilot, dan sejenisnya) yang bekerja di repositori **Reforest AI**. Baca juga [`ARCHITECTURE.md`](./ARCHITECTURE.md) untuk gambaran sistem lengkap dan [`GEMINI.md`](./GEMINI.md) untuk aturan graphify.

## 1. Proyek dalam 5 baris

- Platform pemantauan gambut dan burn severity (KHDTK Tumbang Nusa). Proyek siswa, **biaya harus mendekati Rp0**.
- `backend/`: Rust (axum 0.7), repository `Postgres` atau `Mock` (otomatis Mock bila `DATABASE_URL` kosong).
- `frontend/`: Next.js 16 App Router, **JavaScript/JSX** (bukan TypeScript), Tailwind 4, alias `@/` ke `src/`.
- `ml_pipeline/`: Python, menulis `backend/data/*.json`.
- Frontend **tidak** memanggil backend dari browser; semua lewat Server Action `frontend/src/app/actions/api.js`.

## 2. Perintah

```bash
# Backend (dari backend/)
cargo test                 # tes integrasi (tests/api.rs, memakai Mock)
cargo run                  # server di :8080 (tanpa DATABASE_URL = Mock)
cargo fmt && cargo clippy --all-targets

# Frontend (dari frontend/)
npm ci
npm run dev                # :3000 (set BACKEND_URL bila backend tidak di http://backend:8080)
npm run lint               # oxlint
npm run build

# Full stack
docker compose up --build  # UI di http://localhost (nginx :80)
```

Contoh menjalankan frontend lokal terhadap backend lokal:

```bash
BACKEND_URL=http://localhost:8080 npm run dev
```

Jalankan `cargo test` dan `npm run lint` sebelum menyatakan pekerjaan selesai. Bila perintah tidak bisa dijalankan di lingkunganmu, katakan dengan jelas; jangan mengklaim sudah lulus.

## 3. Peta kode: ke mana mengubah apa

| Tugas | Lokasi |
|---|---|
| Tambah/ubah endpoint | `backend/src/routes/*.rs`, daftarkan di `routes/mod.rs` |
| Logika domain (severity, rekomendasi) | `backend/src/services/*.rs` (fungsi murni, tanpa I/O) |
| Akses data | `backend/src/repository/` (trait `ZoneRepository`; **ubah Mock dan Postgres bersamaan**) |
| Tipe domain | `backend/src/models/*.rs` |
| Skema DB | `backend/migrations/` (tambah file baru, jangan edit migrasi lama) |
| Panggilan API frontend | `frontend/src/app/actions/api.js` (satu-satunya tempat `fetch` ke backend) |
| State zona global | `frontend/src/components/ZonesProvider.jsx` |
| Normalisasi data zona | `frontend/src/lib/zones.js` |
| Halaman | `frontend/src/app/<route>/page.jsx`, UI di `src/components/<fitur>/` |
| Gaya visual | `design/reforest_ai_design_system.md` dan token di `globals.css` |

## 4. Aturan umum

1. **Perubahan sekecil dan sebersih mungkin.** Ikuti gaya kode di sekitarnya. Jangan refactor di luar tugas.
2. **Bahasa**: teks UI, pesan error ke pengguna, dan komentar memakai Bahasa Indonesia, mengikuti kode yang ada. Identifier memakai bahasa Inggris.
3. **Jangan menambah dependensi** (crate atau paket npm) tanpa alasan kuat. Jelaskan alasannya di ringkasan.
4. **Jangan mengubah perilaku Docker Compose saat ini.** Fitur baru harus aman bila env baru tidak diset.
5. **Jangan commit rahasia.** `.env` sudah di-ignore; kredensial di `docker-compose.yml` hanya untuk pengembangan lokal.
6. Bila ada keputusan ambigu, sebutkan asumsimu secara eksplisit.

## 5. Aturan backend (Rust)

- Handler tipis: parse request, panggil repository atau service, kembalikan `Json`. Logika dihitung di fungsi murni agar bisa dipakai ulang (mis. oleh exporter statis).
- Setiap method baru di `ZoneRepository` harus diimplementasikan di `MockZoneRepository` **dan** `PostgresZoneRepository`.
- Error lewat `AppError`; respons error berbentuk `{ "error": { "code", "message" } }`.
- Label keparahan dan ambang dNBR harus tetap sinkron dengan `frontend/src/lib/zones.js`. Ubah keduanya sekaligus.
- Tambahkan tes di `backend/tests/api.rs` memakai pola `test_app()` + `oneshot`.
- Endpoint tulis dan admin (`/burn-events/import`, `/import-batches/*`) tidak boleh terekspos publik.

## 6. Aturan frontend (Next.js)

- **Semua** request ke backend lewat `fetchApiAction` / `postApiAction`. Jangan menulis `fetch('http://backend...')` di komponen atau di tempat lain.
- **Jangan** membuat variabel `NEXT_PUBLIC_*` untuk alamat backend dan jangan mengekspos `http://backend:8080` ke browser.
- Komponen yang memakai hook, state, atau Leaflet/Three.js harus `'use client'`. Leaflet dan Three tidak boleh dirender di server.
- Hasil API selalu `{ data, error }`; tangani `loading` dan `error` di setiap tampilan baru.
- Jangan mengubah `output: 'standalone'` di `next.config.mjs`.
- Pertahankan makna `source` di `ZonesProvider`: komponen hanya mengambil monitoring, rekomendasi, dan metadata bila `source === 'api'`.

## 7. Mode statis (rencana, baca sebelum menyentuh data layer)

Fitur "static fallback" **belum diimplementasikan**. Rancangan lengkap ada di `ARCHITECTURE.md` bagian 7. Bila kamu ditugaskan mengerjakannya, patuhi invarian ini:

1. Backend: flag `--generate-static`, `--static-out`, `--static-format tree|bundle`. Tanpa flag, perilaku server **tidak berubah**.
2. Exporter memakai ulang logika yang sama dengan handler (ekstrak ke fungsi murni). Dilarang menulis ulang query atau rumus. Tambahkan tes bahwa isi berkas statis sama dengan respons router asli.
3. Allowlist ekspor eksplisit. **Dilarang** mengekspor endpoint tulis/admin dan data sensitif.
4. `POST /api/scenarios` dihitung di muka (zona x tahun 0..=10) dan dipetakan ke `api/scenarios/<zone_id>/<year>.json`.
5. Output deterministik, ditulis atomik (temp dir lalu rename), dengan `manifest.json` (versi skema, `generated_at`, path, ukuran, SHA-256).
6. Frontend: fallback hanya di `src/app/actions/api.js` (dan berkas pendukung di `src/lib/`). Env server-only: `BACKEND_URL`, `STATIC_BASE_URL`, `DATA_MODE=auto|api|static` (default `auto`).
7. Fallback hanya untuk error jaringan/DNS/timeout/5xx. Respons 4xx dipertahankan. Timeout pendek (sekitar 2,5 detik).
8. Jangan menyetel `source` ke `'local'` saat fallback. Gunakan state terpisah (mis. `dataOrigin`) untuk banner "Mode offline: data per `<generated_at>`".
9. Fitur tulis dan admin dinonaktifkan di mode statis dengan pesan yang jelas.
10. Jangan memakai `output: 'export'` atau menargetkan GitHub Pages: Server Action butuh runtime server (Vercel, Netlify, Cloudflare).

Hati-hati dengan nama: env `STATIC_DIR` di backend sudah ada dan artinya **menyajikan berkas UI**, bukan ekspor data. Beri nama berbeda untuk env baru.

## 8. Jebakan yang sudah diketahui

- `backend` menunggu `ml-pipeline` selesai sukses (`depends_on`). Bila pipeline gagal (mis. raster `.tif` tidak ada; `*.tif` di-gitignore), backend tidak akan start.
- `ml_pipeline` **menimpa** `backend/data/tumbang-nusa-zones.geojson` dan `model_metadata.json`. Jangan mengedit file itu manual tanpa memberi tahu.
- nginx hanya meneruskan `/api/zones*`, `/api/burn-events*`, `/api/model/metadata`, `/api/contributions`. Rute lain di `/api` dijawab 403 dari luar, tetapi tetap bisa dipanggil frontend lewat Server Action.
- Data Mock dan data seed Postgres bisa berbeda. Pastikan mana yang menjadi sumber kebenaran sebelum mengekspor atau menulis tes.
- `README.md` utama masih menyebut Vite dan port 5173; kode sebenarnya Next.js. Percayai kode dan `ARCHITECTURE.md`.
- Komentar di `frontend/src/lib/api.js` tentang route handler `[...path]/route.js` sudah usang.
- `ZonesGate` merujuk `/admin` dan skrip `admin:hash` yang tidak ada di salinan repo ini. Jangan menganggap halaman admin ada tanpa memeriksa.

## 9. Graphify

Bila `graphify-out/graph.json` ada, ikuti `GEMINI.md`: jalankan `graphify query "<pertanyaan>"` sebelum grep atau membaca berkas sumber untuk pertanyaan tentang kode, dan jalankan `graphify update .` setelah mengubah kode. Bila folder itu tidak ada, abaikan aturan ini.

## 10. Checklist sebelum selesai

- [ ] Perubahan minimal dan sesuai tugas; tidak ada refactor liar.
- [ ] `cargo test` lulus dan `npm run lint` bersih (atau sebutkan alasan tidak bisa dijalankan).
- [ ] Mock dan Postgres repository sama-sama diperbarui bila trait berubah.
- [ ] Tidak ada `fetch` langsung ke backend di luar `actions/api.js`; tidak ada `NEXT_PUBLIC_*` untuk backend.
- [ ] Perilaku Docker Compose lama tidak berubah saat env baru tidak diset.
- [ ] `ARCHITECTURE.md` diperbarui bila rute, env, atau alur data berubah.
- [ ] Ringkasan akhir menyebut asumsi, file yang berubah, dan cara menguji.
