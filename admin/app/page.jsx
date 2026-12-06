'use client'

import { useMemo, useState } from 'react'
import {
  Check,
  ChevronDown,
  ExternalLink,
  FilePlus2,
  Filter,
  Leaf,
  LockKeyhole,
  LogOut,
  Plus,
  Search,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react'

const initialPrograms = [
  { id: 'PRG-01', name: 'Reboisasi Blok Kanal Timur', partner: 'BPSILHK KHDTK Tumbang Nusa', zones: 'TN-04', types: 'Relawan · Bibit', status: 'Terbuka' },
  { id: 'PRG-02', name: 'Sekat Kanal & Pipa TMAT', partner: 'Tim Hidrologi Pulang Pisau', zones: 'TN-04 · TN-07', types: 'Peralatan · Dana', status: 'Terbuka' },
  { id: 'PRG-03', name: 'Patroli & Pompa Api Gambut', partner: 'MPA Desa Tumbang Nusa', zones: 'TN-05', types: 'Peralatan · Dana', status: 'Terbuka' },
]

const initialContributions = [
  { id: 1, contributor: 'Relawan (contoh)', program: 'PRG-01 · TN-04', type: 'Relawan', detail: 'Penanaman · 3 hari', status: 'Menunggu' },
  { id: 2, contributor: 'Mitra bibit (contoh)', program: 'PRG-01 · TN-04', type: 'Bibit Pohon', detail: 'Bibit balangeran · 500 pohon', status: 'Menunggu' },
  { id: 3, contributor: 'Komunitas (contoh)', program: 'PRG-03 · TN-05', type: 'Peralatan', detail: 'Pompa dan selang', status: 'Terverifikasi' },
  { id: 4, contributor: 'Donatur (contoh)', program: 'PRG-02 · TN-04', type: 'Dana', detail: 'Dukungan kegiatan restorasi', status: 'Terverifikasi' },
]

const initialObservations = [
  { id: 1, date: '2024-11-20', zone: 'TN-02 · Sektor Tengah', source: 'Lapangan', ndvi: '0.64', nbr: '0.48', survival: '89%', height: '168 cm', tmat: '-26 cm', reference: 'Plot-02' },
  { id: 2, date: '2024-11-18', zone: 'TN-04 · Blok Kanal Timur', source: 'Satelit', ndvi: '0.28', nbr: '0.14', survival: '—', height: '—', tmat: '—', reference: 'Sentinel-2 L2A' },
  { id: 3, date: '2024-11-12', zone: 'TN-07 · Kubah Selatan', source: 'Impor', ndvi: '0.44', nbr: '0.29', survival: '78%', height: '122 cm', tmat: '-42 cm', reference: 'UPR Q4 2024' },
]

const maintenanceLogs = [
  { date: '2024-11-19', zone: 'TN-02 · Sektor Tengah', activity: 'Penyiangan Gulma Pakis (ANR) — 14 Ha', team: 'Koperasi Tani Hutan Gambut Lestari' },
  { date: '2024-11-10', zone: 'TN-04 · Blok Kanal Timur', activity: 'Penguatan 2 Unit Sekat Kanal Kayu Ulin', team: 'Tim Hidrologi Gambut Pulang Pisau' },
]

const zones = [
  { id: 'TN-04', label: 'TN-04 · Blok Kanal Timur' },
  { id: 'TN-07', label: 'TN-07 · Kubah Selatan' },
  { id: 'TN-02', label: 'TN-02 · Sektor Tengah' },
  { id: 'TN-05', label: 'TN-05 · Koridor Eks-PLG' },
]

function parseCsvLine(line) {
  const cells = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]
    if (character === '"' && quoted && line[index + 1] === '"') {
      cell += '"'
      index += 1
    } else if (character === '"') {
      quoted = !quoted
    } else if (character === ',' && !quoted) {
      cells.push(cell.trim())
      cell = ''
    } else {
      cell += character
    }
  }
  cells.push(cell.trim())
  return cells
}

function parseCsv(text, filename) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim())
  if (lines.length < 2) throw new Error('CSV harus berisi header dan minimal satu baris data.')

  const headers = parseCsvLine(lines[0]).map((header) => header.trim().toLowerCase())
  const zoneIndex = headers.indexOf('zone')
  const dateIndex = headers.indexOf('date')
  if (zoneIndex < 0 || dateIndex < 0) throw new Error('CSV wajib memiliki kolom zone dan date.')

  const read = (cells, key) => {
    const index = headers.indexOf(key)
    return index < 0 ? '' : (cells[index] ?? '').trim()
  }
  const isValidNumber = (value, min, max = Infinity) => {
    if (!value) return true
    const number = Number(value)
    return Number.isFinite(number) && number >= min && number <= max
  }
  const validRows = []
  let rejected = 0

  for (const line of lines.slice(1)) {
    const cells = parseCsvLine(line)
    const zoneId = read(cells, 'zone').toUpperCase()
    const date = read(cells, 'date')
    const parsedDate = new Date(`${date}T00:00:00Z`)
    const dateIsValid = /^\d{4}-\d{2}-\d{2}$/.test(date)
      && !Number.isNaN(parsedDate.getTime())
      && parsedDate.toISOString().slice(0, 10) === date
    const metricsAreValid = isValidNumber(read(cells, 'ndvi'), -1, 1)
      && isValidNumber(read(cells, 'nbr'), -1, 1)
      && isValidNumber(read(cells, 'survival'), 0, 100)
      && isValidNumber(read(cells, 'height_cm'), 0)
      && isValidNumber(read(cells, 'tmat_cm'), -Infinity)
    if (!zones.some((zone) => zone.id === zoneId) || !dateIsValid || !metricsAreValid) {
      rejected += 1
      continue
    }
    validRows.push({
      zoneId,
      date,
      ndvi: read(cells, 'ndvi'),
      nbr: read(cells, 'nbr'),
      survival: read(cells, 'survival'),
      height: read(cells, 'height_cm'),
      tmat: read(cells, 'tmat_cm'),
      reference: read(cells, 'reference') || filename,
    })
  }
  if (!validRows.length) throw new Error('Tidak ada baris valid. Periksa kolom zone dan date.')
  return { rows: validRows, rejected }
}

function Field({ label, children }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  )
}

function SectionTitle({ title, description, action }) {
  return (
    <header className="section-title">
      <div>
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action}
    </header>
  )
}

function dash(value, suffix = '') {
  const trimmed = String(value ?? '').trim()
  return trimmed ? `${trimmed}${suffix}` : '—'
}

export default function AdminDashboard() {
  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('reforest_admin_auth') === 'true'
    }
    return false
  })
  const [loginError, setLoginError] = useState('')
  const [programs, setPrograms] = useState(initialPrograms)
  const [contributions, setContributions] = useState(initialContributions)
  const [observations, setObservations] = useState(initialObservations)
  const [corrections, setCorrections] = useState([])
  const [activeFilter, setActiveFilter] = useState('Semua')
  const [search, setSearch] = useState('')
  const [source, setSource] = useState('Lapangan')
  const [notice, setNotice] = useState('')
  const [showProgramForm, setShowProgramForm] = useState(false)
  const [csv, setCsv] = useState(null)
  const [csvError, setCsvError] = useState('')
  const [correctionFor, setCorrectionFor] = useState(null)

  const activePrograms = programs.filter((item) => item.status === 'Terbuka').length
  const filteredContributions = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('id')
    return contributions.filter((item) => {
      const matchesFilter = activeFilter === 'Semua' || item.type === activeFilter
      const matchesSearch = !query || `${item.contributor} ${item.program} ${item.detail}`.toLocaleLowerCase('id').includes(query)
      return matchesFilter && matchesSearch
    })
  }, [activeFilter, contributions, search])

  function verifyContribution(id) {
    setContributions((current) => current.map((item) => item.id === id ? { ...item, status: 'Terverifikasi' } : item))
    setNotice('Status diperbarui pada pratinjau ini. Perubahan belum disimpan ke server.')
  }

  function toggleProgram(id) {
    setPrograms((current) => current.map((program) => program.id === id
      ? { ...program, status: program.status === 'Terbuka' ? 'Ditutup' : 'Terbuka' }
      : program))
    setNotice('Status program berubah pada pratinjau ini. Perubahan belum disimpan ke server.')
  }

  function addProgram(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const newProgram = {
      id: `PRG-${String(programs.length + 1).padStart(2, '0')}`,
      name: String(form.get('name')).trim(),
      partner: String(form.get('partner')).trim(),
      zones: String(form.get('zone')),
      types: String(form.get('types')).trim(),
      status: 'Terbuka',
    }
    setPrograms((current) => [...current, newProgram])
    setShowProgramForm(false)
    event.currentTarget.reset()
    setNotice('Program ditambahkan pada pratinjau ini. Perubahan belum disimpan ke server.')
  }

  async function loadCsv(event) {
    const file = event.target.files?.[0]
    if (!file) return
    if (file.size > 2_000_000) {
      setCsv(null)
      setCsvError('Ukuran CSV maksimal 2 MB untuk pratinjau lokal.')
      return
    }
    try {
      setCsv({ ...parseCsv(await file.text(), file.name), filename: file.name })
      setCsvError('')
    } catch (error) {
      setCsv(null)
      setCsvError(error.message)
    }
  }

  function addObservation(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const reference = String(form.get('reference')).trim()
    if (source === 'Impor') {
      if (!csv?.rows.length) {
        setCsvError('Pilih CSV yang valid sebelum menambahkan entri.')
        return
      }
      const imported = csv.rows.map((row, index) => {
        const zone = zones.find((item) => item.id === row.zoneId)
        return {
          id: `${Date.now()}-${index}`,
          date: row.date,
          zone: zone?.label ?? row.zoneId,
          source: 'Impor',
          ndvi: dash(row.ndvi),
          nbr: dash(row.nbr),
          survival: dash(row.survival, '%'),
          height: dash(row.height, ' cm'),
          tmat: dash(row.tmat, ' cm'),
          reference: row.reference,
        }
      })
      setObservations((current) => [...imported.reverse(), ...current])
      setNotice(`${imported.length} baris CSV ditambahkan pada pratinjau. Data belum tersimpan ke server.`)
      setCsv(null)
      setCsvError('')
      event.currentTarget.reset()
      setSource('Lapangan')
      return
    }

    const zone = zones.find((item) => item.id === form.get('zone'))
    const observation = {
      id: Date.now(),
      date: String(form.get('date')),
      zone: zone?.label ?? String(form.get('zone')),
      source,
      ndvi: dash(form.get('ndvi')),
      nbr: dash(form.get('nbr')),
      survival: dash(form.get('survival'), '%'),
      height: dash(form.get('height'), ' cm'),
      tmat: dash(form.get('tmat'), ' cm'),
      reference,
    }
    setObservations((current) => [observation, ...current])
    setNotice('Pengamatan ditambahkan pada pratinjau ini. Data belum tersimpan ke server.')
    event.currentTarget.reset()
    setSource('Lapangan')
  }

  function submitCorrection(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setCorrections((current) => [...current, {
      observationId: correctionFor.id,
      oldValue: correctionFor.oldValue,
      newValue: String(form.get('newValue')).trim(),
      reason: String(form.get('reason')).trim(),
      createdAt: new Date().toLocaleString('id-ID'),
    }])
    setCorrectionFor(null)
    setNotice('Koreksi audit ditambahkan pada pratinjau ini. Perubahan belum disimpan ke server.')
    event.currentTarget.reset()
  }

  function handleLogin(event) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const username = String(form.get('username')).trim()
    const password = String(form.get('password')).trim()
    if (username === 'admin' && password === 'tumbang2026') {
      setIsAuthenticated(true)
      localStorage.setItem('reforest_admin_auth', 'true')
      setLoginError('')
      setNotice('Berhasil masuk sebagai Admin Operasional.')
    } else {
      setLoginError('Username atau password salah. Gunakan admin / tumbang2026.')
    }
  }

  function handleLogout() {
    setIsAuthenticated(false)
    localStorage.removeItem('reforest_admin_auth')
    setNotice('Sesi admin diakhiri.')
  }

  if (!isAuthenticated) {
    return (
      <div className="login-container">
        <div className="login-card">
          <div className="login-brand">
            <span className="brand-mark"><ShieldCheck size={22} /></span>
            <div>
              <h2 className="login-title">REFOREST AI · ADMIN</h2>
              <small style={{ color: 'var(--muted)', fontSize: '11px' }}>KHDTK Tumbang Nusa</small>
            </div>
          </div>
          <p className="login-subtitle">Masuk ke Panel Operasional untuk verifikasi kontribusi, manajemen program, dan audit pengamatan lapangan.</p>
          <form className="login-form" onSubmit={handleLogin}>
            {loginError && <p className="login-error" role="alert">{loginError}</p>}
            <Field label="Username Admin">
              <input name="username" defaultValue="admin" required placeholder="admin" />
            </Field>
            <Field label="Password">
              <input name="password" type="password" defaultValue="tumbang2026" required placeholder="••••••••" />
            </Field>
            <button className="button button-primary" type="submit" style={{ width: '100%', marginTop: '4px' }}>
              Masuk Dashboard
            </button>
          </form>
          <div className="login-hint">
            Kredensial Demo: <code>admin</code> / <code>tumbang2026</code>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="admin-shell">
      <header className="admin-header">
        <a className="brand" href="#top">
          <span className="brand-mark"><ShieldCheck size={20} /></span>
          <span><strong>REFOREST AI · ADMIN</strong><small>KHDTK Tumbang Nusa</small></span>
        </a>

        <nav className="admin-nav" aria-label="Menu Admin REFOREST AI">
          <a className="nav-tab active" href="#top"><Check size={17} /> Operasional &amp; Kontributor</a>
          <span className="nav-tab nav-tab-disabled" aria-disabled="true" title="Modul ingesti belum tersedia"><Upload size={17} /> Ingesti Area &amp; GeoTIFF</span>
        </nav>

        <div className="header-actions">
          <a className="public-link" href="http://localhost/">
            <ExternalLink size={15} /> <span>Lihat situs publik</span>
          </a>
          <div className="admin-identity"><span className="identity-icon">AD</span><span>Admin Operasional</span></div>
          <button className="logout-button" type="button" onClick={handleLogout} title="Keluar dari sesi admin" style={{ cursor: 'pointer', opacity: 1 }}>
            <LogOut size={15} /><span>Keluar</span>
          </button>
        </div>
      </header>

      <main className="content" id="top">
        <section className="page-heading">
          <div>
            <span className="role-badge"><ShieldCheck size={14} /> Admin Operasional Lapangan</span>
            <h1>Data Kontributor &amp; Kemajuan Perawatan Hutan</h1>
            <p>Kelola pendaftar kontribusi masyarakat serta catat laporan berkala perkembangan vegetasi dan hidrologi pascaperawatan di KHDTK Tumbang Nusa.</p>
          </div>
          <a className="button button-secondary" href="http://localhost/green-monitor"><Leaf size={17} /> Lihat Grafik Green Monitor</a>
        </section>

        {notice && <div className="toast" role="status"><Check size={16} />{notice}<button type="button" aria-label="Tutup notifikasi" onClick={() => setNotice('')}><X size={15} /></button></div>}

        <section className="panel program-panel" id="program" aria-label="Pengelolaan Program dan Mitra Kontribusi">
          <SectionTitle
            title="Pengelolaan Program &amp; Mitra Kontribusi"
            description="Buka atau tutup penerimaan kontribusi per program mitra; data pendaftar ditautkan ke program aktif."
            action={<div className="program-actions"><span className="active-count">{activePrograms} Program Aktif</span><button className="button button-primary button-small" type="button" onClick={() => setShowProgramForm((open) => !open)}><Plus size={15} /> Program baru</button></div>}
          />
          {showProgramForm && (
            <form className="program-form" onSubmit={addProgram}>
              <Field label="Nama program"><input name="name" required maxLength={100} placeholder="Contoh: Reboisasi Blok Timur" /></Field>
              <Field label="Mitra pembuka"><input name="partner" required maxLength={100} placeholder="Nama komunitas atau perusahaan" /></Field>
              <Field label="Zona"><select name="zone" defaultValue="TN-04">{zones.map((zone) => <option key={zone.id} value={zone.id}>{zone.label}</option>)}</select></Field>
              <Field label="Jenis dukungan"><input name="types" required maxLength={80} placeholder="Relawan · Bibit · Dana" /></Field>
              <div className="form-actions"><button className="button button-secondary" type="button" onClick={() => setShowProgramForm(false)}>Batal</button><button className="button button-primary" type="submit"><Check size={15} /> Tambahkan</button></div>
            </form>
          )}
          <div className="program-grid">
            {programs.map((program) => (
              <article className="program-card" key={program.id}>
                <div className="program-main">
                  <div><span className="program-id">{program.id} · {program.zones}</span><h3>{program.name}</h3><p>Mitra: {program.partner}</p></div>
                  <span className={`status-pill ${program.status === 'Terbuka' ? 'status-open' : 'status-closed'}`}>{program.status}</span>
                </div>
                <div className="program-footer"><span>{program.types}</span><button type="button" onClick={() => toggleProgram(program.id)}>{program.status === 'Terbuka' ? 'Tutup Program' : 'Buka Program'}</button></div>
              </article>
            ))}
          </div>
        </section>

        <section className="workspace-grid">
          <section className="panel contributors-panel" id="contributors">
            <SectionTitle
              title="Pendaftar Kontribusi Masuk"
              description="Verifikasi kesediaan relawan, bibit, peralatan, dan dukungan dana."
              action={<span className="private-badge"><LockKeyhole size={13} /> Privat Admin</span>}
            />
            <div className="table-toolbar">
              <div className="search-field"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Cari kontributor" placeholder="Cari kontributor" /></div>
              <label className="filter-field"><Filter size={14} /><select value={activeFilter} onChange={(event) => setActiveFilter(event.target.value)} aria-label="Saring jenis kontribusi">{['Semua', 'Relawan', 'Bibit Pohon', 'Peralatan', 'Dana'].map((item) => <option key={item}>{item}</option>)}</select><ChevronDown size={13} /></label>
            </div>
            <div className="table-wrap">
              <table className="contribution-table">
                <thead><tr><th>Kontributor (Privat)</th><th>Program Tujuan</th><th>Jenis &amp; Detail</th><th>Status</th><th className="align-right">Aksi</th></tr></thead>
                <tbody>
                  {filteredContributions.map((item) => (
                    <tr key={item.id}>
                      <td><strong>{item.contributor}</strong><small>Kontak hanya terlihat oleh admin</small></td>
                      <td><strong className="program-ref">{item.program}</strong></td>
                      <td><span className="type-tag">{item.type}</span><small>{item.detail}</small></td>
                      <td><span className={`status-pill ${item.status === 'Menunggu' ? 'status-pending' : 'status-open'}`}>{item.status}</span></td>
                      <td className="align-right">{item.status === 'Menunggu' ? <button className="text-button" type="button" onClick={() => verifyContribution(item.id)}>Verifikasi</button> : <span className="muted-text">Tercatat</span>}</td>
                    </tr>
                  ))}
                  {filteredContributions.length === 0 && <tr><td className="empty-row" colSpan="5">Tidak ada pendaftar yang cocok dengan filter.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel monitoring-panel" id="monitoring">
            <SectionTitle
              title="Input Pemantauan Vegetasi"
              description="Setiap pengamatan menambah entri tanpa menimpa histori lama."
              action={<span className="append-badge">Entri Baru · Append-only</span>}
            />
            <form className="monitoring-form" onSubmit={addObservation}>
              <div className="form-row">
                <Field label="Zona Pengamatan"><select name="zone" defaultValue="TN-04">{zones.map((zone) => <option key={zone.id} value={zone.id}>{zone.label}</option>)}</select></Field>
                <Field label="Tanggal Pengamatan"><input name="date" type="date" required defaultValue="2026-12-05" /></Field>
              </div>
              <div className="form-row">
                <Field label="Sumber Pengamatan">
                  <select name="source" value={source} onChange={(event) => { setSource(event.target.value); setCsvError('') }}>
                    <option value="Lapangan">Lapangan (Survei Plot)</option>
                    <option value="Satelit">Satelit (Sentinel-2)</option>
                    <option value="Impor">Impor (Unggah CSV)</option>
                  </select>
                </Field>
                <Field label="Pengamat / Referensi Data"><input name="reference" required maxLength={120} placeholder={source === 'Satelit' ? 'ID citra atau produk satelit' : source === 'Impor' ? 'Nama batch / berkas sumber' : 'Nama petugas atau ID plot'} /></Field>
              </div>

              {source === 'Impor' && (
                <div className="csv-panel">
                  <div className="csv-heading"><label htmlFor="csv-file">Unggah Berkas CSV Pengamatan</label>{csv && <span className="csv-valid">{csv.rows.length} valid · {csv.rejected} ditolak</span>}</div>
                  <input id="csv-file" type="file" accept=".csv,text/csv" onChange={loadCsv} />
                  <small className="csv-help">Header wajib: <code>zone,date</code>. Opsional: <code>ndvi,nbr,survival,height_cm,tmat_cm,reference</code>.</small>
                  {csvError && <p className="csv-error" role="alert">{csvError}</p>}
                  {csv?.rows.length > 0 && <div className="csv-preview"><table><thead><tr><th>Zona</th><th>NDVI</th><th>TMAT</th><th>Validasi</th></tr></thead><tbody>{csv.rows.slice(0, 3).map((row, index) => <tr key={`${row.zoneId}-${row.date}-${index}`}><td>{row.zoneId}</td><td>{dash(row.ndvi)}</td><td>{dash(row.tmat, ' cm')}</td><td className="valid-cell">OK</td></tr>)}</tbody></table>{csv.rows.length > 3 && <small>dan {csv.rows.length - 3} baris valid lainnya</small>}</div>}
                </div>
              )}

              <div className="form-row metrics-row">
                <Field label="NDVI (Opsional)"><input name="ndvi" type="number" step="0.01" min="-1" max="1" placeholder="0.46" /></Field>
                <Field label="NBR (Opsional)"><input name="nbr" type="number" step="0.01" min="-1" max="1" placeholder="0.31" /></Field>
              </div>
              <div className={`field-metrics ${source === 'Satelit' ? 'field-metrics-muted' : ''}`}>
                <span>Pengukuran Lapangan (Opsional / Kondisional)</span>
                <div className="form-row three-cols">
                  <Field label="Hidup (%)"><input name="survival" type="number" min="0" max="100" placeholder="—" /></Field>
                  <Field label="Tinggi (cm)"><input name="height" type="number" min="0" step="0.1" placeholder="—" /></Field>
                  <Field label="TMAT (cm)"><input name="tmat" type="number" step="0.1" placeholder="—" /></Field>
                </div>
              </div>
              <button className="button button-primary submit-observation" type="submit"><FilePlus2 size={16} /> Tambah Entri Pemantauan</button>
            </form>
          </section>
        </section>

        <section className="panel history-panel" id="history">
          <SectionTitle
            title="Histori Pemantauan Vegetasi (Sumber Hybrid)"
            description="Histori bersifat append-only; koreksi dicatat terpisah dengan jejak audit."
            action={<span className="history-count">{observations.length} Entri Tercatat</span>}
          />
          {correctionFor && (
            <form className="correction-form" onSubmit={submitCorrection}>
              <Field label="Nilai Lama (Tercatat)"><input value={correctionFor.oldValue} readOnly /></Field>
              <Field label="Nilai Koreksi Baru"><input name="newValue" required maxLength={120} placeholder="Nilai yang benar" /></Field>
              <Field label="Alasan Koreksi (Audit)"><input name="reason" required maxLength={240} placeholder="Contoh: Salah ketik angka lapangan" /></Field>
              <div className="correction-actions"><button className="button button-primary button-small" type="submit">Simpan Koreksi</button><button className="button button-secondary button-small" type="button" onClick={() => setCorrectionFor(null)}>Batal</button></div>
            </form>
          )}
          <div className="table-wrap">
            <table className="history-table">
              <thead><tr><th>Tanggal</th><th>Zona</th><th>Sumber</th><th>NDVI / NBR</th><th>Hidup · Tinggi · TMAT</th><th>Pengamat / Referensi</th><th className="align-right">Audit</th></tr></thead>
              <tbody>
                {observations.map((item) => {
                  const correction = [...corrections].reverse().find((entry) => entry.observationId === item.id)
                  return (
                    <tr key={item.id}>
                      <td className="date-cell">{item.date}</td>
                      <td><strong>{item.zone}</strong></td>
                      <td><span className={`source-pill source-${item.source === 'Lapangan' ? 'field' : item.source === 'Satelit' ? 'satellite' : 'import'}`}>{item.source}</span></td>
                      <td className="mono-cell">{item.ndvi} / {item.nbr}</td>
                      <td className="mono-cell">{item.survival} · {item.height} · {item.tmat}</td>
                      <td className="reference-cell">{item.reference}</td>
                      <td className="align-right">{correction ? <span className="corrected-badge" title={`${correction.oldValue} → ${correction.newValue}; ${correction.reason}`}>Dikoreksi</span> : <button className="text-button" type="button" onClick={() => setCorrectionFor({ id: item.id, oldValue: `${item.ndvi} / ${item.nbr} · ${item.survival}` })}>Koreksi</button>}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel maintenance-panel">
          <SectionTitle
            title="Log Kegiatan Perawatan Lapangan"
            description="Catatan operasional pemeliharaan fisik terpisah dari histori pemantauan vegetasi."
            action={<span className="preview-label">Mockup UI · Siap Integrasi API Next.js</span>}
          />
          <div className="table-wrap">
            <table className="maintenance-table">
              <thead><tr><th>Tanggal</th><th>Zona</th><th>Kegiatan Perawatan</th><th>Pelaksana Lapangan</th></tr></thead>
              <tbody>{maintenanceLogs.map((log) => <tr key={`${log.date}-${log.zone}`}><td className="date-cell">{log.date}</td><td><strong>{log.zone}</strong></td><td>{log.activity}</td><td>{log.team}</td></tr>)}</tbody>
            </table>
          </div>
        </section>

        <footer className="page-footer"><span>REFOREST AI · Panel operasional</span><span>Pratinjau UI · Belum terhubung ke API</span></footer>
      </main>
    </div>
  )
}
