# Grid Globe

**Every US power plant in EIA-860M, and the ones that are in the wrong place.**

A real-time WebGL globe of all 16,547 operating and planned US power plants in the federal government's monthly generator inventory, with an audit of 46 records whose coordinates land more than 20 km outside the county they are listed in. One of them, a 250 MW solar project, is plotted in the Pacific Ocean.

**Live:** https://aakashpathak.github.io/grid-globe/

![Grid Globe in audit mode](assets/screenshot.jpg)

## Features

- **Every plant, at 60 fps.** 16,547 plants drawn as glowing columns, colored by fuel and sized by nameplate capacity, in one instanced draw call plus one additive point-sprite pass.
- **Filters with live stats.** Toggle fuels (shift-click to solo), operating vs planned capacity, and a log-scale minimum size slider. The HUD recomputes visible GW and plant counts by fuel on every change.
- **Hover and tap.** Screen-space picking over all plants gives name, capacity, fuel and state; click for the full record.
- **Audit mode.** The 46 flagged records light up, with animated great-circle arcs from the EIA pin to the best estimate of where each plant actually is, distance labels with collision culling, and a sortable side panel with click-to-fly.
- **"The plant in the Pacific."** A five-step guided story that flies to plant 70178 (Cobalt, 250 MW), shows its pin in open water off Los Angeles, then animates the 310.5 km correction east to the construction site in the Chuckwalla Valley.
- **Search** any plant by name, **day/night earth**, **mobile-friendly** touch controls and bottom-sheet panels. Deep links: `#story` and `#audit`.

![The Cobalt correction](assets/cobalt.jpg)

## Tech notes

- **No build step.** Vanilla ES modules, with [three.js](https://threejs.org) r160 vendored in `vendor/` and wired through an import map. Serve the folder with any static server.
- **Instancing.** One `InstancedBufferGeometry` (a unit box) with per-instance attributes for surface direction, color, height, width and visibility. The vertex shader builds a tangent frame from the surface normal and extrudes each column outward, so there are no per-plant matrices on the CPU. Filtering only rewrites two `Float32Array`s.
- **Shaders.** Custom earth shader that blends Blue Marble and night-lights textures with a fresnel rim; a back-face fresnel atmosphere shell; additive point-sprite halos sized in world units; arc tubes whose fragment shader reveals the arc by progress and runs a flowing pulse along it; pulsing ring markers.
- **Picking.** A tight CPU loop projects visible plants to screen space once per animation frame on mouse move, after a horizon test (a point on the unit sphere is visible when `dot(p, camera) > 1`). That is cheaper and more forgiving than raycasting thin columns.
- **Camera.** Flights slerp the camera direction with an altitude "hop" for long moves, and can retarget the orbit pivot from the globe's center to a surface point for tilted close-ups.
- **Data pipeline.** `scripts/build_data.py` reads the EIA-860M workbook (Operating, Planned and the Puerto Rico sheets), rolls generators up to one record per plant (operating and planned MW kept separately; primary fuel is the fuel with the most MW), and writes columnar JSON. Census county polygons give county centroids, distances are WGS84 geodesic (Vincenty), and border lines from us-atlas and world-atlas are packed as Int16 segments. Total data shipped: about 1.9 MB before gzip.

## Run locally

```bash
git clone https://github.com/aakashpathak/grid-globe.git
cd grid-globe
python3 -m http.server 8000
# open http://localhost:8000
```

Rebuild the data (optional):

```bash
pip install openpyxl pyshp
python3 scripts/build_data.py \
  --xlsx eia860m_nov2026.xlsx \
  --audit eia860m_nov2026_location_audit_final.csv \
  --counties cb_2023_us_county_500k.shp \
  --counties-fallback cb_2020_us_county_500k.shp
```

## Data and audit methodology

- **Source:** U.S. Energy Information Administration, [Form EIA-860M](https://www.eia.gov/electricity/data/eia860m/) Preliminary Monthly Electric Generator Inventory, November 2026 release. Operating and planned generators, including Puerto Rico. Retired and cancelled units are excluded.
- **Audit:** every plant in the Operating and Planned sheets was tested against 2023 Census 1:500k county polygons (most also against the 2020 vintage). 44 plants sit more than 20 km outside the county EIA lists, and 2 more list a county that does not exist in their state: 46 records, 6.34 GW. Each was then checked by hand against permits, interconnection queues, developer pages, USPVDB polygons or satellite imagery to decide whether the **pin** or the **county label** is wrong. Offshore wind was excluded.
- **Arcs:** for a wrong pin, the arc ends at a site coordinate from a public record where one exists (Cobalt: the Sentinel-2 array centroid, 33.5673, -114.8346), otherwise at the centroid of the listed county, which is only an approximation. For a wrong county label, the pin looks right and the arc points to the county EIA claims. One record (Delta Solar, "Bolivar, LA") has no matching county and shows no arc.
- **Cobalt (plant 70178):** EIA pin 33.571, -118.1789, about 17 km off the LA County coast; built site 310.5 km east, confirmed by Sentinel-2 imagery and Regional Water Board order R7-2024-0042. The same coordinates appear in every monthly release since the plant first appeared in June 2026.

Earth textures are NASA Blue Marble and Earth at Night (public domain), via the three-globe examples. Borders from [us-atlas](https://github.com/topojson/us-atlas) and [world-atlas](https://github.com/topojson/world-atlas) (Natural Earth, public domain).

## License

MIT. See [LICENSE](LICENSE). three.js is MIT licensed (`vendor/LICENSE-three.txt`).

Data: U.S. EIA Form 860M (Nov 2026 release). Built by Aakash Pathak.
