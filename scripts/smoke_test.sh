#!/usr/bin/env bash
set -euo pipefail

for c in reforest-postgres reforest-backend reforest-frontend reforest-proxy; do
  if [ "$(docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null || echo false)" != "true" ]; then
    echo "FAIL: container $c is not running" >&2
    exit 1
  fi
done
echo "OK: all 4 core containers running"

for path in "/" "/geospatial" "/eco-recommend" "/green-monitor" "/forest-digital-twin" "/contribution" "/api/zones"; do
  code=$(curl -s -o /dev/null -w "%{http_code}" "http://localhost${path}")
  if [ "$code" -ne 200 ]; then
    echo "FAIL: http://localhost${path} returned HTTP $code" >&2
    exit 1
  fi
done
echo "OK: all 6 routes + /api/zones returned HTTP 200"

python3 - <<'PY'
import json
import subprocess
import urllib.request

data = json.loads(urllib.request.urlopen("http://localhost/api/zones").read())
features = data.get("features") or []
assert len(features) > 0, "No zones returned"
props = features[0]["properties"]
assert props.get("soil_ph") is not None, "soil_ph is missing in first zone"
zone_id = props["id"]

node_script = """
const zoneId = process.argv[1];
(async () => {
  const out = {};
  for (const scn of ['rewetting', 'no_intervention']) {
    const res = await fetch('http://backend:8080/api/scenarios', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ zone_id: zoneId, year: 5, scenario: scn }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${scn}`);
    out[scn] = await res.json();
  }
  console.log(JSON.stringify(out));
})().catch((e) => { console.error(e); process.exit(1); });
"""
raw = subprocess.check_output(
    ["docker", "exec", "reforest-frontend", "node", "-e", node_script, zone_id],
    text=True,
)
results = json.loads(raw)
assert results["rewetting"]["canopy_recovery_percent"] > results["no_intervention"]["canopy_recovery_percent"]
assert results["no_intervention"]["restored_tree_count"] == 0
print(
    f"PASS: {len(features)} zones (soil_ph={props['soil_ph']}), "
    f"scenarios rewetting={results['rewetting']['canopy_recovery_percent']}% "
    f"vs no_intervention={results['no_intervention']['canopy_recovery_percent']}%"
)
PY
