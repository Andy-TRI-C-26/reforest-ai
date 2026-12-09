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
var CS_THRESHOLD = 0.4; // Cloud Score+; lower threshold retains more potentially cloudy pixels
var SCALE = 20;         // resolusi ekspor utama (m)
var FOLDER = 'reforest_ai_data';
var DAY_MS = 86400000;
// Lapisan ekstra dapat dimatikan untuk mengurangi waktu ekspor dan ukuran data.
var EXPORT_S1 = true;
var EXPORT_DEM = true;
var EXPORT_CLIMATE = true;
var EXPORT_HOTSPOTS = true;
var EXPORT_SOIL = true;
var S1_ORBIT_PASS = 'ASCENDING';
var EXPORT_CRS = 'EPSG:4326';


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
    var burnDay = bd.toInt32().subtract(1).add(yearStartDays)
      .toInt32().rename('day');
    var burnYear = ee.Image.constant(t.get('year')).toInt16().rename('yr');
    return burnDay.addBands(burnYear).updateMask(bd.gt(0));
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
var postEnd   = postStart.advance(POST_DAYS - 1, 'day');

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

var s2SourceBands = ['B4', 'B5', 'B6', 'B7', 'B8', 'B8A', 'B11', 'B12'];
var allBands = ['B04', 'B05', 'B06', 'B07', 'B08', 'B8A', 'B11', 'B12'];
var rgbVisBands = ['B12', 'B08', 'B04'];

// filterDate sebelum map: divide() menghapus system:time_start
function getCol(start, end) {
  return ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')
    .filterBounds(aoi)
    .filterDate(start, ee.Date(end).advance(1, 'day'))
    .linkCollection(csPlus, ['cs_cdf'])
    .map(function(img) {
      var reflectance = img.select(s2SourceBands)
        .updateMask(img.select('cs_cdf').gte(CS_THRESHOLD))
        .divide(10000)
        .rename(allBands);
      var scl = img.select('SCL').toInt16();
      return reflectance.addBands(scl)
        .copyProperties(img, ['system:time_start']);
    });
}

var preCol  = getCol(preStart, preEnd);
var postCol = getCol(postStart, postEnd);
print('Jumlah citra Pre-Fire (S2):', preCol.size());
print('Jumlah citra Post-Fire (S2):', postCol.size());

[['Pre-Fire', preCol], ['Post-Fire', postCol]].forEach(function(p) {
  p[1].size().evaluate(function(n) {
    if (!n) print('PERINGATAN: ' + p[0] + ' kosong (data Sentinel-2 belum ada untuk jendela ini, ' +
                  'atau terlalu berawan). Perlebar PRE_DAYS/POST_DAYS atau turunkan CS_THRESHOLD.');
  });
});

var preImg = preCol.select(allBands).median()
  .addBands(preCol.select('SCL').mode().toInt16()).clip(aoi);
var postImg = postCol.select(allBands).median()
  .addBands(postCol.select('SCL').mode().toInt16()).clip(aoi);

function nbr(img) { return img.normalizedDifference(['B08', 'B12']); }
var dnbr = nbr(preImg).subtract(nbr(postImg)).rename('dnbr');

// Kelas USGS: 0 tidak terbakar/tumbuh kembali, 1 rendah, 2 sedang-rendah, 3 sedang-tinggi, 4 tinggi
var severity = ee.Image(0)
  .where(dnbr.gte(0.1), 1)
  .where(dnbr.gte(0.27), 2)
  .where(dnbr.gte(0.44), 3)
  .where(dnbr.gte(0.66), 4)
  .updateMask(dnbr.mask())
  .rename('severity');

var vis = {bands: rgbVisBands, min: 0.02, max: 0.4};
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
    crs: EXPORT_CRS,
    maxPixels: 1e10
  });
}

allBands.concat(['SCL']).forEach(function(b) {
  var preBand = preImg.select(b);
  var postBand = postImg.select(b);
  if (b === 'SCL') {
    preBand = preBand.toInt16();
    postBand = postBand.toInt16();
  }
  toDrive(preBand, 'pre_' + b, SCALE);
  toDrive(postBand, 'post_' + b, SCALE);
});
toDrive(dnbr, 'dnbr', SCALE);
toDrive(severity, 'burn_severity', SCALE);


// ==========================================
// 4B. SENTINEL-1 SAR (VV, VH -> penetrasi awan)
// ==========================================
function getS1Col(start, end) {
  return ee.ImageCollection('COPERNICUS/S1_GRD')
    .filterBounds(aoi)
    .filterDate(start, ee.Date(end).advance(1, 'day'))
    .filter(ee.Filter.eq('instrumentMode', 'IW'))
    .filter(ee.Filter.eq('orbitProperties_pass', S1_ORBIT_PASS))
    .filter(ee.Filter.listContains('transmitterReceiverPolarisation', 'VV'))
    .filter(ee.Filter.listContains('transmitterReceiverPolarisation', 'VH'))
    .select(['VV', 'VH']);
}

var s1PreCol  = getS1Col(preStart, preEnd);
var s1PostCol = getS1Col(postStart, postEnd);
print('Jumlah citra Pre-Fire (S1):', s1PreCol.size());
print('Jumlah citra Post-Fire (S1):', s1PostCol.size());
if (EXPORT_S1) {
  [['pre', s1PreCol], ['post', s1PostCol]].forEach(function(item) {
    item[1].size().evaluate(function(count) {
      if (count > 0) {
        var composite = item[1].median().toFloat().clip(aoi);
        toDrive(composite.select('VV'), 's1_' + item[0] + '_VV', SCALE);
        toDrive(composite.select('VH'), 's1_' + item[0] + '_VH', SCALE);
      }
    });
  });
}


// ==========================================
// 5. DEM & TOPOGRAFI
// ==========================================
var elevation = ee.Image('USGS/SRTMGL1_003').select('elevation')
  .toFloat().rename('elevation').clip(aoi);
var slope = ee.Terrain.slope(elevation).toFloat().rename('slope');
Map.addLayer(elevation, {min: 0, max: 50, palette: ['blue', 'green', 'yellow', 'brown']}, 'Elevasi (m)', false);
Map.addLayer(slope, {min: 0, max: 15, palette: ['white', 'orange', 'red']}, 'Kemiringan Lereng (deg)', false);
if (EXPORT_DEM) {
  toDrive(elevation.addBands(slope), 'dem', 30);
}


// ==========================================
// 6. IKLIM PASCA-KEBAKARAN (CHIRPS + ERA5-LAND)
// ==========================================
// Jika jendela post-fire melewati tanggal data terbaru CHIRPS/ERA5-Land, totalnya hanya sebagian.
var rain = ee.ImageCollection('UCSB-CHG/CHIRPS/DAILY')
  .filterDate(postStart, postEnd.advance(1, 'day'))
  .select('precipitation')
  .sum()
  .toFloat()
  .rename('rain_post_mm')
  .clip(aoi);
var era5Col = ee.ImageCollection('ECMWF/ERA5_LAND/DAILY_AGGR')
  .filterDate(postStart, postEnd.advance(1, 'day'))
  .select(['temperature_2m', 'total_precipitation_sum']);

var climateImg = ee.Image(ee.Algorithms.If(
  era5Col.size().gt(0),
  ee.Image.cat([
    rain,
    era5Col.select('temperature_2m').mean().subtract(273.15).toFloat().rename('temperature_2m').clip(aoi),
    era5Col.select('total_precipitation_sum').sum().multiply(1000).toFloat().rename('total_precipitation_sum').clip(aoi)
  ]),
  rain
));
if (EXPORT_CLIMATE) {
  toDrive(climateImg, 'climate', 5566);
}


// ==========================================
// 7. TITIK PANAS AKTIF (VIIRS) -> POSTGIS hotspots
// ==========================================
var hotspotPoints = ee.FeatureCollection([]);
if (EXPORT_HOTSPOTS) {
  var viirsCol = ee.ImageCollection('NASA/VIIRS/002/VNP14A1')
    .filterBounds(aoi)
    .filterDate(fireStart.advance(-3, 'day'), fireEnd.advance(4, 'day'));

  var firePixels = viirsCol.map(function(img) {
    var fireMask = img.select('FireMask');
    return img.select('MaxFRP').rename('frp')
      .addBands(fireMask.rename('confidence'))
      .updateMask(fireMask.gte(7));
  });
  hotspotPoints = firePixels.map(function(img) {
    var dStr = ee.Date(img.get('system:time_start')).format('YYYY-MM-dd');
    return img.sample({
      region: aoi,
      scale: 1000,
      geometries: true,
      dropNulls: true
    }).map(function(pt) {
      var coords = pt.geometry().coordinates();
      return pt.set({
        longitude: coords.get(0),
        latitude: coords.get(1),
        acq_date: dStr,
        acq_time: '',
        satellite: 'VIIRS/SNPP',
        instrument: 'VIIRS',
        daynight: '',
        source: 'GEE_VIIRS'
      });
    });
  }).flatten();

  print('Jumlah titik panas VIIRS:', hotspotPoints.size());
  Map.addLayer(hotspotPoints, {color: 'red'}, 'Hotspots (VIIRS)', false);
  Export.table.toDrive({
    collection: hotspotPoints,
    description: 'hotspots',
    folder: FOLDER,
    fileNamePrefix: 'hotspots',
    fileFormat: 'GeoJSON'
  });
  Export.table.toDrive({
    collection: hotspotPoints,
    description: 'hotspots_csv',
    folder: FOLDER,
    fileNamePrefix: 'hotspots',
    fileFormat: 'CSV',
    selectors: ['latitude', 'longitude', 'acq_date', 'acq_time', 'satellite', 'instrument', 'confidence', 'frp', 'daynight', 'source']
  });
}

// ==========================================
// 8. DATA JENIS & SIFAT TANAH (OpenLandMap 250m)
// ==========================================
if (EXPORT_SOIL) {
  var soilPh = ee.Image('OpenLandMap/SOL/SOL_PH-H2O_USDA-4C1A2A_M/v02').select('b0').multiply(0.1).rename('soil_ph');
  var soilSoc = ee.Image('OpenLandMap/SOL/SOL_ORGANIC-CARBON_USDA-6A1C_M/v02').select('b0').multiply(5).rename('soil_soc_g_kg');
  var soilClay = ee.Image('OpenLandMap/SOL/SOL_CLAY-WFRACTION_USDA-3A1A1A_M/v02').select('b0').rename('soil_clay_pct');
  var soilSand = ee.Image('OpenLandMap/SOL/SOL_SAND-WFRACTION_USDA-3A1A1A_M/v02').select('b0').rename('soil_sand_pct');
  var soilTex = ee.Image('OpenLandMap/SOL/SOL_TEXTURE-CLASS_USDA-TT_M/v02').select('b0').rename('soil_texture_class');
  var soilStack = soilPh.addBands([soilSoc, soilClay, soilSand, soilTex]).clip(aoi).toFloat();

  Map.addLayer(soilSoc, {min: 0, max: 300, palette: ['fef0d9', 'fdcc8a', 'fc8d59', 'd7301f']}, 'Soil Organic Carbon (g/kg)', false);
  Export.image.toDrive({
    image: soilStack,
    description: 'soil_properties_openlandmap',
    folder: FOLDER,
    fileNamePrefix: 'soil_openlandmap',
    region: aoi,
    scale: 250,
    crs: EXPORT_CRS,
    maxPixels: 1e9
  });
}

// Salin JSON ini ke manifest.json di folder unduhan GEE. image counts adalah jumlah
// citra yang masuk ke komposit, bukan jumlah file ekspor.
ee.Dictionary({
  aoi_coordinates: aoi.coordinates(),
  fire_start: fireStart.format('YYYY-MM-dd'),
  fire_end: fireEnd.format('YYYY-MM-dd'),
  pre_start: preStart.format('YYYY-MM-dd'),
  pre_end: preEnd.format('YYYY-MM-dd'),
  post_start: postStart.format('YYYY-MM-dd'),
  post_end: postEnd.format('YYYY-MM-dd'),
  s2_pre_count: preCol.size(),
  s2_post_count: postCol.size(),
  s1_pre_count: s1PreCol.size(),
  s1_post_count: s1PostCol.size(),
  sources: [
    'COPERNICUS/S2_SR_HARMONIZED',
    'GOOGLE/CLOUD_SCORE_PLUS/V1/S2_HARMONIZED',
    'COPERNICUS/S1_GRD',
    'USGS/SRTMGL1_003',
    'UCSB-CHG/CHIRPS/DAILY',
    'ECMWF/ERA5_LAND/DAILY_AGGR',
    'MODIS/061/MCD64A1',
    'NASA/VIIRS/002/VNP14A1',
    'OpenLandMap/SOL/SOL_ORGANIC-CARBON_USDA-6A1C_M/v02',
    'OpenLandMap/SOL/SOL_PH-H2O_USDA-4C1A2A_M/v02'
  ],
  crs: EXPORT_CRS,
  scale_m: SCALE,
  resolutions_m: {
    sentinel2: SCALE,
    sentinel1: SCALE,
    dem: 30,
    climate: 5566,
    hotspots: 1000,
    soil: 250,
    burned_area_ref: 500
  },
  options: {
    sentinel1: EXPORT_S1,
    dem: EXPORT_DEM,
    climate: EXPORT_CLIMATE,
    hotspots: EXPORT_HOTSPOTS,
    soil: EXPORT_SOIL
  }
}).evaluate(function(manifest) {
  print('Salin JSON berikut sebagai manifest.json:', JSON.stringify(manifest, null, 2));
});

print('Selesai! Buka tab "Tasks" dan klik "Run" untuk tiap file.');
