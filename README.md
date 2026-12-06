# Reforest AI - Intelligent Peatland & Burn Severity Restoration Platform

Reforest AI adalah platform pemantauan gambut dan burn severity (KHDTK Tumbang Nusa) dengan biaya mendekati Rp0. platform ini menggabungkan **Machine Learning Pipeline (Python)**, **Backend Rust (Axum 0.7)** dengan repositori PostgreSQL/PostGIS atau Mock, **Admin Panel**, dan **Frontend Next.js 16 App Router**.

---

## 🏗️ Arsitektur & Alur Data

```mermaid
graph TD
    A[Sentinel-2 Rasters / GEE Data] -->|ml_pipeline/train_rf.py| B[Random Forest Classifier & dNBR Fallback]
    B -->|Model Metrics & Field Plots| C[backend/data/model_metadata.json]
    B -->|Enriched Zones GeoJSON| D[backend/data/tumbang-nusa-zones.geojson]
    C -->|GET /api/model/metadata| E[Frontend Dashboard Next.js]
    D -->|GET /api/zones| E[Frontend Dashboard & Map]
    G[backend/data/contributions.json] -->|GET /api/contributions| E
    E -->|POST /api/scenarios| F[Simulation Digital Twin]
```

1. **`ml_pipeline`**: Memproses citra satelit multispectral Sentinel-2, menghitung indeks dNBR/NDVI, melatih model Random Forest (atau *fallback* ke ambang dNBR bila data belum cukup), dan mengekspor hasil ke `backend/data/`.
2. **`backend`**: Dibangun dengan **Rust (Axum 0.7)** untuk performa tinggi, keamanan memori, dan keandalan REST API. Mendukung mode otomatis (PostgreSQL / PostGIS atau *Mock fallback*).
3. **`frontend`**: Aplikasi web interaktif berbasis **Next.js 16 App Router (JavaScript/JSX), Tailwind CSS 4, dan Leaflet** yang menyajikan peta geospasial interaktif, analisis keparahan, rekomendasi restorasi, dan skenario *Digital Twin*.
4. **`admin`**: Panel operasional terpisah untuk verifikasi kontributor, manajemen program, dan audit pengamatan lapangan.

---

## 🚀 Perintah Menjalankan

### 1. Backend Rust (`backend/`)
```bash
cd backend
cargo test   # Menjalankan tes integrasi (memakai Mock)
cargo run    # Menjalankan server di :8080 (tanpa DATABASE_URL = Mock)
```

### 2. Frontend Next.js (`frontend/`)
```bash
cd frontend
npm ci
npm run dev  # Menjalankan development server di :3000
npm run lint # Oxlint
```

### 3. Panel Admin (`admin/`)
```bash
cd admin
npm ci
npm run dev  # Menjalankan admin panel di :3001
```

### 4. Docker Compose (Full Stack dengan Nginx Proxy)
```bash
docker compose up --build  # UI publik di http://localhost, Admin di http://localhost:3001
```

---

## ⚙️ Dukungan 2 Mode (Real-Time API & Static Fallback)
Platform ini mendukung 2 mode secara otomatis:
1. **Real-Time API**: Berjalan live saat backend dan PostGIS menyala.
2. **Static Fallback**: Bila backend mati, frontend otomatis melakukan fallback ke data statis yang telah diekspor (`--generate-static`), dengan banner peringatan offline di bar atas.
