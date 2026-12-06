import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import rasterio
from rasterio.crs import CRS
from rasterio.transform import from_origin

from ml_pipeline.train_rf import export_elevation_heatmaps, run_pipeline


class ElevationHeatmapTests(unittest.TestCase):
    def test_no_model_pixels_preserves_features_for_terrain_export(self):
        features = np.stack(
            (np.arange(4, dtype="float32").reshape(2, 2), np.full((2, 2), np.nan)),
            axis=-1,
        )
        grid = SimpleNamespace(crs=CRS.from_epsg(4326))
        with (
            patch("ml_pipeline.train_rf.resolve_manifest_path"),
            patch("ml_pipeline.train_rf.load_manifest", return_value=None),
            patch(
                "ml_pipeline.train_rf.build_dataset",
                return_value=(features, ["elevation_m", "climate"], [], grid, {}),
            ),
        ):
            result = run_pipeline(SimpleNamespace(), None, [])

        model, returned_features, valid, returned_grid, names, metadata = result
        self.assertIsNone(model)
        self.assertIs(returned_features, features)
        self.assertFalse(valid.any())
        self.assertIs(returned_grid, grid)
        self.assertEqual(names, ["elevation_m", "climate"])
        self.assertEqual(metadata["status"], "fallback_not_trained")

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

    def test_exports_dem_even_if_other_features_have_no_valid_pixels(self):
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
                features = np.stack((elevations, np.full((4, 4), np.nan)), axis=-1)
                grid = SimpleNamespace(
                    crs=CRS.from_epsg(4326),
                    transform=from_origin(114.0, -2.0, 0.01, 0.01),
                )

                count = export_elevation_heatmaps(
                    zones_path, features, grid, ["elevation_m", "climate"], root / "terrain"
                )

                self.assertEqual(count, 1)
                heatmap = json.loads((root / "terrain/elevation_ZONE-01.json").read_text(encoding="utf-8"))
                self.assertEqual(heatmap["values"], elevations.tolist())

    def test_writes_empty_manifest_when_elevation_is_unavailable(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            zones_path = root / "zones.geojson"
            zones_path.write_text('{"type":"FeatureCollection","features":[]}', encoding="utf-8")

            count = export_elevation_heatmaps(
                zones_path, None, None, [], root / "terrain"
            )

            self.assertEqual(count, 0)
            manifest = json.loads((root / "terrain/manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["zones"], {})


if __name__ == "__main__":
    unittest.main()
