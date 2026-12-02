/**
 * REFOREST AI - GEE Data Export Script (versi perbaikan)
 * Jalankan di https://code.earthengine.google.com/
 */

// ==========================================
// 1. KONFIGURASI AREA DAN TANGGAL
// ==========================================
var aoi = ee.Geometry.Rectangle([113.95, -2.52, 114.15, -2.35]);

var preStart  = '2026-05-01';
var preEnd    = '2026-07-15';
var postStart = '2026-10-01';
var postEnd   = '2026-11-30'; // diperlebar agar citra cukup (awan tropis)

var FOLDER = 'reforest_ai_data';

Map.centerObject(aoi, 11);
Map.addLayer(aoi, {color: 'red'}, 'AOI', false);


// ==========================================
// 2. SENTINEL-2 (VEGETASI / KEBAKARAN)
// ==========================================
function maskS2clouds(image) {
  var qa = image.select('QA60');
  var cloudBitMask = 1 << 10;
  var cirrusBitMask = 1 << 11;
  var mask = qa.bitwiseAnd(cloudBitMask).eq(0)
      .and(qa.bitwiseAnd(cirrusBitMask).eq(0));
  // copyProperties: divide() menghapus system:time_start, yang dipakai filterDate
  return image.updateMask(mask).divide(10000)
      .copyProperties(image, ['system:time_start']);
}

// Filter tanggal DULU, baru masker
var s2Base = ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')
  .filterBounds(aoi)
  .filter(ee.Filter.lt('CLOUDY_PIXEL_PERCENTAGE', 80));

var preCol  = s2Base.filterDate(preStart, preEnd).map(maskS2clouds);
var postCol = s2Base.filterDate(postStart, postEnd).map(maskS2clouds);

print('Jumlah citra Pre-Fire:', preCol.size());
print('Jumlah citra Post-Fire:', postCol.size());

var bands = ['B4', 'B8', 'B12'];
var preImg  = preCol.median().select(bands).clip(aoi);
var postImg = postCol.median().select(bands).clip(aoi);

var vis = {bands: ['B12', 'B8', 'B4'], min: 0.02, max: 0.4};
Map.addLayer(preImg, vis, 'Pre-Fire S2');
Map.addLayer(postImg, vis, 'Post-Fire S2');

bands.forEach(function(b) {
  Export.image.toDrive({
    image: preImg.select(b),
    description: 'pre_' + b,
    folder: FOLDER,
    fileNamePrefix: 'pre_' + b,
    region: aoi,
    scale: 20,
    crs: 'EPSG:4326',
    maxPixels: 1e9
  });

  Export.image.toDrive({
    image: postImg.select(b),
    description: 'post_' + b,
    folder: FOLDER,
    fileNamePrefix: 'post_' + b,
    region: aoi,
    scale: 20,
    crs: 'EPSG:4326',
    maxPixels: 1e9
  });
});


// ==========================================
// 3. DEM & TOPOGRAFI
// ==========================================
var elevation = ee.Image('USGS/SRTMGL1_003').select('elevation')
  .toFloat().rename('elevation').clip(aoi);
var slope = ee.Terrain.slope(elevation).toFloat().rename('slope');
var terrain = elevation.addBands(slope);

Map.addLayer(elevation, {min: 0, max: 50}, 'Elevation (DEM)', false);

Export.image.toDrive({
  image: terrain,
  description: 'dem_terrain',
  folder: FOLDER,
  fileNamePrefix: 'dem',
  region: aoi,
  scale: 30,
  crs: 'EPSG:4326',
  maxPixels: 1e9
});


// ==========================================
// 4. IKLIM (ERA5-LAND, DAILY_AGGR agar ringan)
// ==========================================
var climate = ee.ImageCollection('ECMWF/ERA5_LAND/DAILY_AGGR')
  .filterBounds(aoi)
  .filterDate(preStart, preEnd)
  .select(['temperature_2m', 'total_precipitation_sum'])
  .mean()
  .clip(aoi);

Export.image.toDrive({
  image: climate,
  description: 'climate_era5',
  folder: FOLDER,
  fileNamePrefix: 'climate',
  region: aoi,
  scale: 11132,
  crs: 'EPSG:4326',
  maxPixels: 1e9
});

print('Selesai! Buka tab "Tasks" di panel kanan dan klik "Run" untuk tiap file.');