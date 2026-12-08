# ARCHITECTURE: Reforest AI

Dokumen ini menjelaskan arsitektur Reforest AI: platform pemantauan lahan gambut dan klasifikasi tingkat keparahan kebakaran (KHDTK Tumbang Nusa, Kalimantan Tengah).

> **Status dokumen** (diperbarui 2 Desember 2026)
> - Bagian 1 sampai 7 menjelaskan sistem yang **sudah ada dan diimplementasikan** di kode, termasuk mode real-time API dan mode static fallback.
> - Setiap pembuatan kode atau logika baru **wajib mendukung 2 mode** (real-time API vs static fallback).
> - Perbarui dokumen ini setiap kali rute, env, atau alur data berubah.

---

## 1. Gambaran Umum

Empat bagian utama yang berjalan di Docker Compose:

| Komponen | Teknologi | Peran |
|---|---|---|
| `ml_pipeline` | Python 3.11, GDAL, Random Forest | Mengolah citra Sentinel-2 (dNBR, NDVI, NBR), melatih model, menulis `backend/data/*.json` |
| `backend` | Rust, axum 0.7, sqlx | REST API di port 8080: zona, monitoring, rekomendasi, skenario, kontribusi |
| `postgres` | PostGIS 16 | Penyimpanan zona dan kejadian kebakaran (opsional, lihat bagian 3.3) |
| `frontend` | Next.js 16 (App Router), React 19, Tailwind 4, Leaflet, Three.js, Recharts | UI peta, rekomendasi, monitoring, Digital Twin |
| `proxy` | nginx | Pintu masuk publik di port 80, membatasi rute `/api` |

```mermaid
graph TD
    S2[Raster Sentinel-2 B04 B08 B12] --> ML[ml_pipeline/train_rf.py]
    ML -->|tulis| D[(backend/data: zones.geojson, model_metadata.json, contributions.json)]
    D -->|Mock repo: include_str!| BE
    PG[(PostgreSQL / PostGIS)] -->|Postgres repo: sqlx| BE[backend Rust :8080]
    Browser -->|HTTP :80| NX[proxy nginx]
    NX -->|/| FE[frontend Next.js :3000]
    NX -->|/api/zones, /api/burn-events, /api/model/metadata, /api/contributions| BE
    FE -->|Server Action, http://backend:8080| BE
```

Browser **tidak pernah** memanggil backend langsung untuk data aplikasi. Komponen client memanggil Server Action Next.js, dan Server Action itulah yang memanggil `http://backend:8080` di jaringan Docker (lihat bagian 4).

---

## 2. Struktur Repositori

```text
backend/            Rust API (src/, migrations/, data/, tests/, PRD/)
frontend/           Next.js (src/app, src/components, src/hooks, src/lib)
ml_pipeline/        Pipeline ML dan pengambilan data (Python, GEE script)
proxy/nginx.conf    Konfigurasi reverse proxy
design/             Desain referensi (HTML) dan sistem desain
docker-compose.yml  Orkestrasi full stack
GEMINI.md           Aturan untuk agent (graphify)
```

---

## 3. Backend (Rust)

### 3.1 Lapisan

```text
routes/  ->  services/  ->  repository/ (trait ZoneRepository)  ->  data (Postgres | Mock)
HTTP         logika murni       akses data
```

- `src/routes/*`: handler axum (parsing request, memanggil repository/service, membentuk respons).
- `src/services/*`: logika domain tanpa I/O (`severity.rs`: ambang dNBR, `recommendations.rs`: rekomendasi restorasi).
- `src/repository/mod.rs`: trait `ZoneRepository` dan fungsi parsing zona bersama.
- `src/models/*`: tipe domain (`Zone`, `Severity`, `RestorationPriority`, `ZoneFilter`, `BurnEvent*`, ...).
- `src/error.rs`: `AppError`, dibalas sebagai `{ "error": { "code", "message" } }`.
- `src/config.rs`: konfigurasi dari env.

### 3.2 Rute API

Semua rute ada di bawah `/api`, kecuali `/health`.

| Metode | Path | Keterangan | Dipakai frontend |
|---|---|---|---|
| GET | `/health` | Health check | tidak (healthcheck Docker) |
| GET | `/api/zones` | FeatureCollection GeoJSON. Query: `limit, offset, bbox, event_id, origin, year, simplify` | ya (tanpa query) |
| GET | `/api/zones/:zone_id` | Satu zona | tidak |
| GET | `/api/zones/:zone_id/monitoring` | Deret waktu NDVI/NBR per zona | ya |
| GET | `/api/zones/:zone_id/recommendation` | Rekomendasi restorasi | ya |
| POST | `/api/scenarios` | Simulasi Digital Twin. Body `{ zone_id, year }`, `year` 0 sampai 10. Deterministik | ya |
| GET | `/api/model/metadata` | Metrik model Random Forest | ya |
| GET | `/api/layers/:layer_id` | Metadata layer (`rgb`, `dnbr`, `priority`) | tidak |
| GET | `/api/contributions` | Data mitra kontribusi | ya |
| GET | `/api/burn-events` dan `/:event_id`, `/:event_id/zones` | Kejadian kebakaran | tidak (di zip ini) |
| POST | `/api/burn-events/import` | Impor GeoJSON (multipart), tugas admin | tidak |
| GET | `/api/import-batches/:batch_id` | Status batch impor | tidak |

### 3.3 Repository: dua implementasi

| Implementasi | Dipilih bila | Sumber data |
|---|---|---|
| `PostgresZoneRepository` | `DATABASE_URL` terisi | PostgreSQL/PostGIS (migrasi `backend/migrations/001..004`) |
| `MockZoneRepository` | `DATABASE_URL` kosong | `backend/data/*.json` yang ditanam saat compile (`include_str!`) |

Konsekuensi: backend bisa berjalan **tanpa database**, hanya dengan file di `backend/data/` (termasuk `burn_events.json` opsional).

### 3.4 Konfigurasi (env)

| Variabel | Default | Keterangan |
|---|---|---|
| `HOST`, `PORT` | `0.0.0.0`, `8080` | Alamat dengar |
| `DATABASE_URL` | kosong | Kosong berarti Mock repository |
| `CORS_ORIGINS` | `http://localhost:5173` | Daftar origin dipisah koma |
| `STATIC_DIR` | kosong | Bila diisi, backend menyajikan berkas statis UI dari folder ini (fallback ke `index.html`). **Tidak terkait** dengan ekspor data statis di bagian 7 |
| `RUST_LOG` | `reforest_backend=debug,tower_http=debug` | Filter log |

### 3.5 Tes

`backend/tests/api.rs` memakai `MockZoneRepository` dan `tower::ServiceExt::oneshot`. Jalankan dengan `cargo test` di `backend/`.

---

## 4. Frontend (Next.js)

### 4.1 Halaman

| Route | Fitur |
|---|---|
| `/` | Redirect ke `/geospatial` |
| `/geospatial` | Peta zona (Leaflet), panel layer, inspector zona |
| `/eco-recommend` | Rekomendasi restorasi per zona |
| `/green-monitor` | Tren NDVI/NBR (Recharts) |
| `/forest-digital-twin` | Simulasi 3D (Three.js) tahun 0 sampai 10 |
| `/contribution` | Mitra dan kontribusi |

### 4.2 Alur data

```mermaid
sequenceDiagram
    participant C as Komponen client
    participant H as hooks/useApi.js, lib/api.js
    participant A as Server Action (app/actions/api.js)
    participant B as Backend (BACKEND_URL)
    C->>H: apiGet('/zones/ZONA-TN-01/monitoring')
    H->>A: fetchApiAction(path)
    A->>B: GET {BACKEND_URL}/api{path} (no-store)
    B-->>A: JSON
    A-->>H: { data, error }
    H-->>C: data / error
```

- **Titik tunggal ke backend**: `src/app/actions/api.js` (`"use server"`) berisi `fetchApiAction` dan `postApiAction`. Hasilnya selalu `{ data, error }`.
- `BACKEND_URL` hanya ada di server (default `http://backend:8080`, juga diset di `frontend/Dockerfile`). Tidak ada variabel `NEXT_PUBLIC_*` untuk backend.
- `src/lib/api.js`: pembungkus `apiGet` / `apiPost` yang melempar `Error` bila `error` terisi.
- `src/hooks/useApi.js`: `useApi(path)` dan `useApiAll(keys, pathFor)`. `path = null` berarti request dilewati.
- `src/components/ZonesProvider.jsx`: memuat `/zones` sekali, menyimpan zona terpilih, dan menahan konten lewat `ZonesGate` sampai data siap. State `source` (`'api'` atau `'local'`) menentukan apakah komponen mengambil monitoring, rekomendasi, dan metadata.
- `src/lib/zones.js`: normalisasi GeoJSON ke model UI. Label keparahan dan ambang dNBR harus sama dengan `backend/src/services/severity.rs`.

### 4.3 Build

`next.config.mjs` memakai `output: 'standalone'` (untuk image Docker kecil). Karena Server Action butuh runtime server, aplikasi ini **tidak bisa** diekspor sebagai situs statis murni (`output: 'export'`).

---

## 5. ML Pipeline

`ml_pipeline/train_rf.py` membaca raster pra dan pasca kebakaran (baik folder `pre/` & `post/` maupun ekspor GEE datar via `--gee-dir` berisi `pre_B*.tif`, `post_B*.tif`, `dem.tif`, `rain_post.tif`, serta `--burn-events` `kebakaran_poligon.geojson` / `kebakaran_terdeteksi.csv`), menghitung dNBR/NDVI/NBR dan fitur topografi/iklim (`elevation_m`, `slope_deg`, `rain_post_mm`), melatih Random Forest, menyinkronkan tabel `burn_events`, `zones`, dan `zone_predictions` di PostGIS (kecuali `--no-db`), lalu menulis:

- `backend/data/tumbang-nusa-zones.geojson` (zona yang diperkaya)
- `backend/data/model_metadata.json` (metrik dan feature importance)

Di Docker Compose, service `ml-pipeline` berjalan sekali (`restart: "no"`) dan **backend menunggu pipeline selesai sukses** (`service_completed_successfully`). Pipeline yang gagal akan memblokir backend.

---

## 6. Deployment Docker Compose

Urutan start: `postgres` (healthy) dan `ml-pipeline` (selesai) -> `backend` (healthy lewat `/health`) -> `frontend` -> `proxy`. Dashboard admin berjalan terpisah sebagai service `admin` pada `http://localhost:3001` dan hanya di-bind ke loopback host.

`admin/` adalah app Next.js mandiri untuk UI operasional admin. Saat ini dashboard memakai data contoh dan state browser; autentikasi serta penyimpanan melalui endpoint backend belum diimplementasikan. Jangan mengekspos port admin ke jaringan atau memasukkan data pribadi/produksi sampai autentikasi dan endpoint terproteksi tersedia.

nginx hanya meneruskan rute publik berikut ke backend; rute `/api/*` lain dijawab `403`:

```text
/health
/api/zones            (juga mencakup /api/zones/:id/monitoring dan /recommendation)
/api/burn-events
/api/model/metadata
/api/contributions
```

`POST /api/scenarios`, `/api/layers/*`, dan `/api/import-batches/*` **tidak** bisa diakses dari luar lewat nginx. `/api/scenarios` tetap berfungsi karena dipanggil frontend langsung ke `http://backend:8080` lewat Server Action.

---

## 7. Mode Statis & Dukungan 2 Mode (Diimplementasikan)

### 7.1 Latar belakang & Invarian 2 Mode

Hosting gratis untuk backend Rust dan Postgres sulit ditemukan, sedangkan hosting frontend Next.js banyak. Sistem ini menerapkan arsitektur **Dual-Mode** yang wajib didukung oleh setiap fitur atau logika baru:
1. **Real-time API**: Berjalan secara live saat backend, nginx, dan PostGIS menyala.
2. **Static Fallback**: Bila ketiganya mati dan hanya frontend yang hidup, sistem otomatis melakukan fallback ke data statis (seperti yang telah diterapkan di `frontend/src/app/actions/api.js` dan `backend/src/services/static_export.rs`).

### 7.2 Arsitektur Dual-Mode

```mermaid
graph LR
    subgraph Build/CI
      GEN[reforest-backend --generate-static] --> OUT[static-export/ + manifest.json]
    end
    OUT -->|publish| CDN[(CDN / build Next.js)]
    subgraph Hosting frontend gratis, runtime server
      SA[Server Action api.js]
    end
    SA -->|1. coba BACKEND_URL, timeout ~2.5 dtk| BE[backend, opsional]
    SA -->|2. gagal atau DATA_MODE=static| CDN
```

### 7.3 Backend: `--generate-static`

- Opsi: `--generate-static`, `--static-out <dir>` (default `./static-export`), `--static-format tree|bundle` (default `tree`).
- Server HTTP tidak dijalankan; program mengekspor lalu exit. Tanpa flag, perilaku lama tidak berubah.
- Memakai `ZoneRepository` yang sama. `DATABASE_URL` kosong berarti Mock, sehingga CI tidak perlu Postgres.
- Logika handler (pembentukan GeoJSON, monitoring, rekomendasi, skenario) diekstrak menjadi fungsi murni yang dipakai handler **dan** exporter, supaya data statis identik dengan respons API.
- Allowlist ekspor eksplisit. Tidak diekspor: `POST /burn-events/import`, `/import-batches/*`.
- Skenario dihitung di muka untuk setiap zona dan setiap tahun 0 sampai 10 (5 zona x 11 tahun = 55 berkas kecil).
- Menghasilkan `manifest.json` (versi skema, `generated_at`, repository yang dipakai, path, ukuran, SHA-256).

### 7.4 Pemetaan route ke berkas (format `tree`)

| Request | Berkas statis |
|---|---|
| `GET /api/zones` | `api/zones.json` |
| `GET /api/zones/:id` | `api/zones/<id>.json` |
| `GET /api/zones/:id/monitoring` | `api/zones/<id>/monitoring.json` |
| `GET /api/zones/:id/recommendation` | `api/zones/<id>/recommendation.json` |
| `GET /api/model/metadata` | `api/model/metadata.json` |
| `GET /api/contributions` | `api/contributions.json` |
| `GET /api/burn-events`, `/:id`, `/:id/zones` | `api/burn-events.json`, `api/burn-events/<id>.json`, `api/burn-events/<id>/zones.json` |
| `POST /api/scenarios {zone_id, year}` | `api/scenarios/<zone_id>/<year>.json` |

Format `bundle` menaruh semuanya dalam satu `data.json` berkunci path API. Data proyek ini kecil (di bawah 100 KB), jadi keduanya layak; `tree` dipilih karena pemetaannya 1:1.

### 7.5 Frontend: fallback di titik tunggal

Hanya `src/app/actions/api.js` (dan berkas pendukung di `src/lib/`) yang berubah; hook dan komponen tetap.

| Env (server-only) | Default | Arti |
|---|---|---|
| `BACKEND_URL` | `http://backend:8080` | Alamat backend |
| `STATIC_BASE_URL` | kosong | Lokasi berkas statis |
| `DATA_MODE` | `auto` | `auto`: coba backend lalu fallback. `static`: langsung statis (untuk hosting publik). `api`: tanpa fallback (perilaku lama) |

Aturan:
- Fallback hanya untuk kegagalan jaringan, DNS, timeout, dan 5xx. Respons 4xx dari backend dipertahankan.
- POST `/scenarios` di mode statis diterjemahkan ke GET berkas skenario. Mutasi lain ditolak dengan pesan jelas.
- Hasil membawa `origin: 'live' | 'static'`. Banner "Mode offline: data per `<generated_at>`" memakai state terpisah (mis. `dataOrigin`). **Jangan** mengubah `source` di `ZonesProvider` menjadi `'local'`, karena itu mematikan pengambilan monitoring, rekomendasi, dan metadata.
- Query string (`limit`, `bbox`, dan sebagainya) diabaikan di mode statis.

### 7.6 Pipeline publish

GitHub Actions menjalankan generator, lalu mempublikasikan `static-export/` ke salah satu: CDN (raw GitHub, jsDelivr, Cloudflare Pages) atau disalin ke build Next.js (mis. `frontend/public/data`). Opsi kedua menghilangkan dependensi eksternal, dengan konsekuensi perlu redeploy tiap data berubah. Frontend dideploy ke Vercel, Netlify, atau Cloudflare dengan `DATA_MODE=static`. GitHub Pages **tidak** cocok (tanpa runtime server).

### 7.7 Keterbatasan mode statis

- Hanya baca. Impor dan fitur tulis tidak tersedia.
- Data hanya sesegar `generated_at`; tidak realtime.
- Filter query `/zones` tidak berlaku.
- Data Mock tidak memuat kejadian kebakaran hasil impor di Postgres. Tentukan sumber kebenaran sebelum publish.

### 7.8 Aturan Pengembangan Kode & Logika Baru

Setiap penambahan fitur, endpoint, atau logika baru **wajib mendukung 2 mode** secara bersamaan:
1. **Mode Real-Time (API)**: Berfungsi normal saat `backend`, `nginx`, dan `postgres` (PostGIS) berjalan.
2. **Mode Static Fallback**: Bila ketiganya mati dan hanya `frontend` yang hidup, aplikasi tetap berjalan dengan otomatis melakukan fallback ke data statis:
   - **Backend**: Ekstrak logika ke fungsi murni dan perbarui exporter di `backend/src/services/static_export.rs` bila ada endpoint read-only baru.
   - **Frontend**: Pastikan rute baru dipanggil lewat `fetchApiAction` / `postApiAction` dan dipetakan di `mapPathToStaticFile` (atau logika fallback POST) di `frontend/src/app/actions/api.js`.

---

## 8. Keputusan Desain

| Keputusan | Alasan |
|---|---|
| Browser memanggil Server Action, bukan backend | Alamat `http://backend:8080` tidak perlu diekspos; tidak ada CORS; kredensial tetap di server |
| Repository berbentuk trait dengan implementasi Mock | Backend bisa jalan dan dites tanpa database; migrasi ke PostGIS tanpa mengubah API |
| nginx membatasi rute publik | Rute admin dan tulis tidak terbuka ke internet |
| Skenario Digital Twin deterministik | Memungkinkan pra-komputasi untuk mode statis |
| `output: 'standalone'` | Image Docker kecil |

## 9. Ketidakkonsistenan yang Diketahui

- Komentar di `frontend/src/lib/api.js` menyebut route handler `src/app/api/[...path]/route.js` yang tidak ada; yang dipakai adalah Server Action.
- `README.md` utama menyebut frontend memakai Vite dan port 5173, padahal kode memakai Next.js (port 3000 di balik nginx port 80).
- `ZonesGate` merujuk halaman `/admin` dan skrip `admin:hash`, tetapi keduanya tidak ada di salinan repo ini.
- Ada dua hal bernama "static": `STATIC_DIR` (backend menyajikan UI) dan ekspor data statis (bagian 7). Gunakan nama yang berbeda untuk env baru agar tidak tertukar.
erdtfgyhu