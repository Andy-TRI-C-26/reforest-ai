import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import rasterio
from rasterio.crs import CRS
from rasterio.transform import from_origin

from ml_pipeline.train_rf import export_elevation_heatmaps


class ElevationHeatmapTests(unittest.TestCase):
    def test_exports_pixel_values_and_zone_manifest(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            zones_path = root / "zones.geojson"
            zones_path.write_text(
                json.dumps(
                    {
                        "type": "FeatureCollection",
                        "features": [
                            {
                                "type": "Feature",
                                "properties": {"id": "ZONE-01"},
                                "geometry": {
                                    "type": "Polygon",
                                    "coordinates": [[
                                        [114.0, -2.04],
                                        [114.04, -2.04],
                                        [114.04, -2.0],
                                        [114.0, -2.0],
                                        [114.0, -2.04],
                                    ]],
                                },
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            elevations = np.arange(16, dtype="float32").reshape(4, 4)
            features = elevations[..., np.newaxis]
            grid = SimpleNamespace(
                crs=CRS.from_epsg(4326),
                transform=from_origin(114.0, -2.0, 0.01, 0.01),
            )

            count = export_elevation_heatmaps(
                zones_path,
                features,
                np.ones((4, 4), dtype=bool),
                grid,
                ["elevation_m"],
                root / "terrain",
            )

            self.assertEqual(count, 1)
            manifest = json.loads((root / "terrain/manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["zones"]["ZONE-01"], "elevation_ZONE-01.json")
            heatmap = json.loads((root / "terrain/elevation_ZONE-01.json").read_text(encoding="utf-8"))
            self.assertEqual(heatmap["width"], 4)
            self.assertEqual(heatmap["height"], 4)
            self.assertEqual(heatmap["values"], elevations.tolist())
            self.assertAlmostEqual(heatmap["min_elevation_m"], 0)
            self.assertAlmostEqual(heatmap["max_elevation_m"], 15)
            self.assertEqual(manifest["rasters"]["ZONE-01"], "elevation_ZONE-01.tif")
            with rasterio.open(root / "terrain/elevation_ZONE-01.tif") as raster:
                self.assertEqual(raster.crs, CRS.from_epsg(4326))
                np.testing.assert_array_equal(raster.read(1), elevations)

    def test_writes_empty_manifest_when_elevation_is_unavailable(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            zones_path = root / "zones.geojson"
            zones_path.write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")

            count = export_elevation_heatmaps(
                zones_path, None, None, None, [], root / "terrain"
            )

            self.assertEqual(count, 0)
            manifest = json.loads((root / "terrain/manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["zones"], {})


if __name__ == "__main__":
    unittest.main()
