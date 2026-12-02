/**
 * REFOREST AI - GEE otomatis
 * Input cukup: area scan + rentang tanggal scan.
 * Alur: scan kebakaran (MCD64A1) -> daftar koordinat & tanggal -> pilih satu kejadian
 *       -> AOI dan tanggal pre/post otomatis -> dNBR -> ekspor.
 */

// ==========================================
// 1. INPUT (hanya ini yang perlu diubah)
// ==========================================
var SCAN_AREA  = ee.Geometry.Rectangle([113.7, -2.8, 114.3, -2.0]); // area yang discan (boleh luas)
var SCAN_START = '2026-01-01';
var SCAN_END   = '2026-12-01';
var EVENT_RANK = 0;     // kejadian mana yang dianalisis: 0 = terluas, 1 = terluas ke-2, dst.
var MIN_HA     = 50;    // abaikan bercak terbakar lebih kecil dari ini

// Pengaturan lanjutan (biasanya tidak perlu diubah)
var BUFFER_M = 2000;    // jarak tambahan di sekeliling kejadian untuk AOI
var PRE_DAYS = 90, POST_GAP = 30, POST_DAYS = 90;
var CS_THRESHOLD = 0.6; // Cloud Score+
var SCALE = 20;         // resolusi ekspor Sentinel-2 (m)
var FOLDER = 'reforest_ai_data';
var DAY_MS = 86400000;


// ==========================================
// 2. SCAN KEBAKARAN: koordinat + tanggal
// ==========================================
var startDays = ee.Date(SCAN_START).millis().divide(DAY_MS);
var endDays   = ee.Date(SCAN_END).millis().divide(DAY_MS);

// MCD64A1: citra bulanan, BurnDate = hari ke-n dalam tahun. Diubah ke hari sejak 1970 agar
// bisa dibandingkan lintas bulan/tahun.
var burnCol = ee.ImageCollection('MODIS/061/MCD64A1')
  .filterDate(ee.Date(SCAN_START).advance(-31, 'day'), SCAN_END)
  .map(function(img) {
    var t = ee.Date(img.get('system:time_start'));
    var yearStartDays = ee.Date.fromYMD(t.get('year'), 1, 1).millis().divide(DAY_MS);
    var bd = img.select('BurnDate');
    return ee.Image.cat([
        bd.subtract(1).add(yearStartDays).rename('day'),
        ee.Image.constant(t.get('year')).rename('yr')
      ]).updateMask(bd.gt(0));
  });
print('Citra MCD64A1 pada rentang scan (0 = data belum rilis):', burnCol.size());

var scanImg = burnCol.min();
var day = scanImg.select('day');
scanImg = scanImg.updateMask(day.gte(startDays).and(day.lte(endDays)));

// Bercak terbakar yang bersambung dijadikan satu poligon (dipisah per tahun)
var polys = scanImg.select('yr').toInt().reduceToVectors({
  geometry: SCAN_AREA,
  scale: 500,
  geometryType: 'polygon',
  eightConnected: true,
  labelProperty: 'yr',
  maxPixels: 1e9
});

var stats = scanImg.select('day').reduceRegions({
  collection: polys,
  reducer: ee.Reducer.minMax(),
  scale: 500
});

var events = stats.map(function(f) {
  var c = f.geometry().centroid(100).coordinates();
  return f.set({
    area_ha: f.geometry().area(100).divide(10000),
    tgl_awal: ee.Date(ee.Number(f.get('min')).multiply(DAY_MS)).format('YYYY-MM-dd'),
    tgl_akhir: ee.Date(ee.Number(f.get('max')).multiply(DAY_MS)).format('YYYY-MM-dd'),
    lon: c.get(0),
    lat: c.get(1)
  });
}).filter(ee.Filter.gte('area_ha', MIN_HA)).sort('area_ha', false);

var cols = ['yr', 'area_ha', 'tgl_awal', 'tgl_akhir', 'lon', 'lat'];
print('Kebakaran terdeteksi (urut dari yang terluas):', events.select(cols, null, false));

events.size().evaluate(function(n) {
  if (!n) print('PERINGATAN: tidak ada kebakaran >= ' + MIN_HA + ' ha pada area dan rentang ini. ' +
                'Perluas SCAN_AREA / rentang tanggal, atau turunkan MIN_HA.');
});

Map.addLayer(SCAN_AREA, {color: 'red'}, 'Area scan', false);
Map.addLayer(events, {color: 'orange'}, 'Area terbakar (MCD64A1)');

// Daftar kejadian ke Drive: CSV (koordinat + tanggal) dan GeoJSON (poligon)
Export.table.toDrive({
  collection: events.select(cols, null, false),
  description: 'kebakaran_terdeteksi_csv',
  folder: FOLDER, fileNamePrefix: 'kebakaran_terdeteksi', fileFormat: 'CSV'
});
Export.table.toDrive({
  collection: events.select(cols),
  description: 'kebakaran_terdeteksi_poligon',
  folder: FOLDER, fileNamePrefix: 'kebakaran_poligon', fileFormat: 'GeoJSON'
});


// ==========================================
// 3. KEJADIAN TERPILIH -> AOI DAN TANGGAL OTOMATIS
// ==========================================
var ev = ee.Feature(events.toList(1, EVENT_RANK).get(0));
var aoi = ev.geometry().bounds().buffer(BUFFER_M).bounds();

var fireStart = ee.Date(ee.Number(ev.get('min')).multiply(DAY_MS));
var fireEnd   = ee.Date(ee.Number(ev.get('max')).multiply(DAY_MS));
var preStart  = fireStart.advance(-PRE_DAYS, 'day');
var preEnd    = fireStart.advance(-1, 'day');
var postStart = fireEnd.advance(POST_GAP, 'day');
var postEnd   = postStart.advance(POST_DAYS, 'day');

print('Kejadian dipilih:', ev.toDictionary(cols));
print('Luas AOI (km2):', aoi.area(100).divide(1e6));
print('Pre-fire:', preStart.format('YYYY-MM-dd'), 's/d', preEnd.format('YYYY-MM-dd'));
print('Post-fire:', postStart.format('YYYY-MM-dd'), 's/d', postEnd.format('YYYY-MM-dd'));

Map.centerObject(aoi, 11);
Map.addLayer(aoi, {color: 'yellow'}, 'AOI (otomatis)', false);


// ==========================================
// 4. SENTINEL-2 + CLOUD SCORE+ -> dNBR
// ==========================================
var csPlus = ee.ImageCollection('GOOGLE/CLOUD_SCORE_PLUS/V1/S2_HARMONIZED');

// filterDate sebelum map: divide() menghapus system:time_start
function getCol(start, end) {
  return ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')
    .filterBounds(aoi)
    .filterDate(start, end)
    .linkCollection(csPlus, ['cs_cdf'])
    .map(function(img) {
      return img.select(['B4', 'B8', 'B12'])
        .updateMask(img.select('cs_cdf').gte(CS_THRESHOLD))
        .divide(10000)
        .copyProperties(img, ['system:time_start']);
    });
}

var preCol  = getCol(preStart, preEnd);
var postCol = getCol(postStart, postEnd);
print('Jumlah citra Pre-Fire:', preCol.size());
print('Jumlah citra Post-Fire:', postCol.size());

[['Pre-Fire', preCol], ['Post-Fire', postCol]].forEach(function(p) {
  p[1].size().evaluate(function(n) {
    if (!n) print('PERINGATAN: ' + p[0] + ' kosong (data Sentinel-2 belum ada untuk jendela ini, ' +
                  'atau terlalu berawan). Perlebar PRE_DAYS/POST_DAYS atau turunkan CS_THRESHOLD.');
  });
});

var bands = ['B4', 'B8', 'B12'];
var preImg  = preCol.median().select(bands).clip(aoi);
var postImg = postCol.median().select(bands).clip(aoi);

function nbr(img) { return img.normalizedDifference(['B8', 'B12']); }
var dnbr = nbr(preImg).subtract(nbr(postImg)).rename('dnbr');

// Kelas USGS: 0 tidak terbakar/tumbuh kembali, 1 rendah, 2 sedang-rendah, 3 sedang-tinggi, 4 tinggi
var severity = ee.Image(0)
  .where(dnbr.gte(0.1), 1)
  .where(dnbr.gte(0.27), 2)
  .where(dnbr.gte(0.44), 3)
  .where(dnbr.gte(0.66), 4)
  .updateMask(dnbr.mask())
  .rename('severity');

var vis = {bands: ['B12', 'B8', 'B4'], min: 0.02, max: 0.4};
Map.addLayer(preImg, vis, 'Pre-Fire S2', false);
Map.addLayer(postImg, vis, 'Post-Fire S2', false);
Map.addLayer(dnbr, {min: -0.2, max: 1, palette: ['green', 'yellow', 'orange', 'red', 'black']}, 'dNBR');

function toDrive(image, name, scale) {
  Export.image.toDrive({
    image: image,
    description: name,
    folder: FOLDER,
    fileNamePrefix: name,
    region: aoi,
    scale: scale,
    crs: 'EPSG:4326',
    maxPixels: 1e10
  });
}

bands.forEach(function(b) {
  toDrive(preImg.select(b), 'pre_' + b, SCALE);
  toDrive(postImg.select(b), 'post_' + b, SCALE);
});
toDrive(dnbr, 'dnbr', SCALE);
toDrive(severity, 'burn_severity', SCALE);


// ==========================================
// 5. DEM & TOPOGRAFI
// ==========================================
var elevation = ee.Image('USGS/SRTMGL1_003').select('elevation')
  .toFloat().rename('elevation').clip(aoi);
var slope = ee.Terrain.slope(elevation).toFloat().rename('slope');
toDrive(elevation.addBands(slope), 'dem', 30);


// ==========================================
// 6. CURAH HUJAN PASCA-KEBAKARAN (CHIRPS)
// ==========================================
// Jika jendela post-fire melewati tanggal data terbaru CHIRPS, totalnya hanya sebagian.
var rain = ee.ImageCollection('UCSB-CHG/CHIRPS/DAILY')
  .filterDate(postStart, postEnd)
  .select('precipitation')
  .sum()
  .rename('rain_post_mm')
  .clip(aoi);
toDrive(rain, 'rain_post', 5566);

print('Selesai! Buka tab "Tasks" dan klik "Run" untuk tiap file.');
