---
name: ventu-conditions
description: Query live surf, kitesurf, windsurf, bodyboard, and wing foil conditions, 0-10 scores, 48h forecasts, and Dawn Patrol summaries across 189 Portuguese spots from VenTu open JSON feeds.
---

# VenTu Conditions — Open Data Skill

VenTu (`https://ventu.surf`) publishes free, unauthenticated static JSON feeds covering **189 coastal and inland water-sports spots in Portugal** (mainland, Azores, and Madeira), updated approximately every 3 hours.

## 1. Discover spots

- **Lightweight list (fast):** `GET https://ventu.surf/data/spots-lite.json`
  Returns an array of 189 spots with `slug`, `name` (PT), `nameEn` (EN), `region`, `regionEn`, and `bestWindowToday` (`{ start, end, score, sport }` or `null`).
- **Full catalog with coordinates & difficulty:** `GET https://ventu.surf/data/spots-index.json`
  Returns `{ generatedAt, spots[] }` where each spot includes `id`, `slug`, `lat`, `lon`, `coastOrientation`, `difficulty`, `compatibleSports`, `conditions`, `allScores` (0–100), and `bestScore`.
- **Site search (Markdown):** `GET https://ventu.surf/.well-known/search?q=<query>`
  Returns Markdown search results for spot pages, regions, and guides on `ventu.surf`.

## 2. Read current conditions and scores

Fetch `GET https://ventu.surf/data/conditions.json` — a JSON object keyed by spot `slug` (for example `carcavelos`, `supertubos`, `guincho`, `nazare`, `ribeira-ilhas`, `moledo`, `arrifana`).

Key fields per spot:
- **Waves:** `waveHeight` (m), `wavePeriod` (s), `waveDirection` (°), `swellHeight` (m), `swellPeriod` (s), `swellDirection` (°), `windWaveHeight` (m), `wavePowerKw` (kW/m)
- **Wind:** `windSpeed` (m/s; multiply by `1.94384` for knots), `windDirection` (° meteorological), `windGust` (m/s)
- **Ocean & environment:** `waterTemp` (°C), `tideHeight` (m), `tideStatus` (`rising` / `falling`), `currentSpeed` (m/s), `currentDir` (°), `uvIndex`, `airQualityIndex`, `waterQuality` (APA bathing water status)
- **Live observations (when nearby station/buoy is fresh):** `observed` (IPMA/Ecowitt wind), `observedWave` (IH/Copernicus buoy), `tideObservedHeight`
- **Forecast confidence:** `confidence` (`alta` | `média` | `baixa`) and `updatedAt` (ISO-8601 UTC)
- **Current sport scores (`notaV6`):** integer `0–10` per modality (`surf`, `kite`, `windsurf`, `bodyboard`, `foil`) at local Europe/Lisbon hour `t`, with `f` factor tags and `seg`/`sg` wind safety flags.

### Score scale (0–10)

| `notaV6` (0–10) | Equivalent 0–100 | Label (PT / EN) |
|---|---|---|
| `9–10` (≥ 9) | `85–100` | Muito bom / Very good |
| `7–8` (≥ 7) | `65–84` | Bom / Good |
| `5–6` (≥ 5) | `45–64` | Dá / Fair |
| `3–4` (≥ 3) | `25–44` | Fraco / Poor |
| `0–2` (< 3) | `0–24` | Não dá / Unsurfable |
| `null` | `null` | Noite / Nighttime (no daylight score) |

## 3. Read forecasts and Dawn Patrol

- **7-day hourly forecast per spot (168 rows):**
  `GET https://ventu.surf/data/forecasts/{slug}.json`
  Hourly array with `time`, `waveHeight`, `wavePeriod`, `waveDirection`, `swellHeight`, `swellPeriod`, `swellDirection`, `windSpeed`, `windDirection`, `windGust`, `waterTemp`, `airTemp`, `uvIndex`, `cloudCover`, `tideHeight`, `currentSpeed`, `currentDir`.
- **48-hour all-spots timeline (3-hour steps, 16 frames):**
  `GET https://ventu.surf/data/map-hours.json`
  Contains `times`, `stepHours` (3), `sports`, `spots[slug][sport]` (0–100 scores, `null` at night), plus `hs`, `sst`, `wind`, `currents`, and regional `tides`.
- **Daily Dawn Patrol morning briefing (PT & EN):**
  `GET https://ventu.surf/data/dawn-patrol.json`
  Top morning spot (`topSpot`, `topSpotSlug`, `topScore`), bilingual briefings (`pt`, `en`: `headline`, `advice`, `bestTime`, `wetsuit`, `crowdTip`, `moonTideLine`), and per-spot `verdict` (`go`, `maybe`, `skip`).

## 4. Data sources and attribution

When citing VenTu data, attribute **VenTu (`https://ventu.surf`)** and its upstream public sources:
- **Open-Meteo** (CC BY 4.0) — marine, wave, weather, and air-quality models
- **Instituto Hidrográfico (IH)** — coastal wave buoys, tide gauges, and coastal navigation warnings
- **IPMA** — coastal weather stations and maritime weather warnings
- **APA** — official Portuguese bathing water quality classifications

Full sources & methodology: `https://ventu.surf/en/fontes/`
OpenAPI 3.1 specification: `https://ventu.surf/docs/openapi.json`
