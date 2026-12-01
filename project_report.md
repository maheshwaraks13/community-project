# Rooftop Rainwater Harvesting Feasibility, Yield, and Summer Water-Stress Decision Support System

---

## 1. Introduction

Urban and peri-urban settlements in India face mounting water stress driven by rapid population growth, expanding impervious surfaces, erratic monsoon distribution, and accelerating groundwater depletion. While rooftop rainwater harvesting (RWH) is mandated or incentivized under numerous municipal building bylaws across India, homeowners and community planners frequently lack accessible, site-specific engineering tools to evaluate whether a proposed RWH system is hydrologically and economically viable.

Conventional sizing rules of thumb rely on static annual rainfall averages and ignore day-to-day storage dynamics, seasonal demand surges (such as higher summer consumption during March–May), and multi-year drought variability. Furthermore, static spreadsheets cannot warn users about imminent dry weeks or overflow events based on live weather forecasts.

To address these gaps, this project presents a browser-based, zero-backend **Rainwater Harvesting Feasibility System** (`rainwater.html`). The prototype integrates:
- **Live 20-year daily satellite-derived precipitation** from the **NASA POWER** daily point API (`PRECTOTCORR`, community `RE`) for any chosen latitude and longitude (with 9 Indian city presets and custom coordinate support).
- **Live 7-day precipitation forecasts** from **Open-Meteo** (`daily=precipitation_sum`) to project near-term tank levels and issue operational alerts.
- **Multi-factor feasibility scoring**, **IS 15797-aligned runoff yield modeling**, **20-year daily water-balance simulation**, **commercial tank auto-sizing**, **25 mm design-storm recharge pit sizing**, and **capital cost/payback analysis**.
- **Validation (Outcome 4)** via a strictly causal walk-forward summer severity back-test and an empirical household tank measurement comparison module.

---

## 2. Literature Review

Urban rainwater harvesting (RWH) has evolved from a supplementary conservation practice into a multi-objective urban water management strategy. **Campisano et al. [1]** provide a comprehensive global review of RWH research and implementation, demonstrating that system performance and technology selection depend heavily on local rainfall regimes, roof characteristics, storage sizing, and regulatory frameworks. They further highlight a persistent gap between theoretical modeling and real-world operational validation, calling for empirical household monitoring and multi-objective tools that link water supply reliability with stormwater attenuation.

In the Indian context, **Bureau of Indian Standards (BIS) IS 15797:2008 [2]** establishes the primary technical guidelines for rooftop rainwater harvesting. The standard defines the core physical components—catchment surface, conveyance gutters, first-flush diverter, sand-gravel filtration, and storage or groundwater recharge structures—and specifies runoff coefficients ($0.75$–$0.95$ depending on roof material and condition) along with first-flush and conveyance loss allowances. Complementing rooftop storage, the **Central Ground Water Board (CGWB) [3]** *Manual on Artificial Recharge of Ground Water* details design methodologies for subsurface recharge pits, trenches, and shafts tailored to Indian hydrogeological conditions, emphasizing soil infiltration rates and depth-to-water-table constraints.

Evaluating long-term RWH reliability requires continuous daily rainfall records rather than coarse monthly averages. The **NASA Prediction of Worldwide Energy Resource (POWER)** project, documented by **Stackhouse et al. [4]**, provides globally gridded, satellite- and reanalysis-derived daily meteorological parameters, including bias-corrected precipitation (`PRECTOTCORR`), accessible via a public REST API. For operational short-term tank management, **Zippenfenig [5]** developed the **Open-Meteo** weather API, which exposes numerical weather prediction forecasts (such as 7-day `precipitation_sum`) without requiring proprietary API keys.

Finally, assessing seasonal drought risk during India's pre-monsoon summer (March–May) requires standardized drought metrics. **McKee, Doesken, and Kleist [6]** introduced the **Standardized Precipitation Index (SPI)**, transforming precipitation totals across defined time scales into standardized $z$-scores relative to local climatology. Combining SPI with dry-spell duration and rainfall deficit enables consistent classification of summer water stress across diverse Indian climatic zones.

---

## 3. Methodology

### 3.1 Live Meteorological Data Acquisition & Caching
1. **Historical Daily Rainfall (20 Years):** For the selected coordinates $(\text{lat}, \text{lon})$, the system queries the NASA POWER daily point endpoint (`parameters=PRECTOTCORR`, `community=RE`) over a 20-year calendar window (e.g., `20060101`–`20251231`). Missing fill values (`< -900`) are sanitized and tracked, and leap years (366 days) are preserved via calendar-indexed arrays (`dailyRain`, `dailyMonth`, `dailyYearIdx`).
2. **Short-Term Forecast (7 Days):** The system queries Open-Meteo (`daily=precipitation_sum&timezone=auto&forecast_days=7`) for the same coordinates to pre-populate the 7-day operational tank projection.
3. **Client-Side Caching & Error Handling:** Responses are cached in `localStorage` (with an in-memory `Map` fallback) keyed by rounded coordinates (`lat.toFixed(3)`, `lon.toFixed(3)`) with a 24-hour TTL for NASA POWER and a 1-hour TTL for Open-Meteo. Network, HTTP, or payload errors surface explicit error banners with a retry action rather than silently substituting synthetic data.

### 3.2 Runoff Yield & Multi-Factor Feasibility Scoring
Harvestable rainwater volume $Q$ (litres) is computed using the runoff-coefficient method aligned with **IS 15797 [2]**:
$$Q = R \times A \times C \times 0.85$$
where $R$ is rainfall (mm), $A$ is roof area ($\text{m}^2$), $C$ is the roof runoff coefficient (`RCC`: $0.90$, `Metal`: $0.85$, `Mangalore`: $0.80$, `Thatch`: $0.60$), and $0.85$ accounts for first-flush diversion and conveyance losses.

Site feasibility is scored on a $0$–$100$ weighted scale across five factors:
- **Rainfall Adequacy (30%):** $\min(100, (R_{\text{annual}} / 600) \times 100)$
- **Roof Area per Person (20%):** $\min(100, (A / N_{\text{persons}} / 15) \times 100)$
- **Soil Recharge Suitability (20%):** `Sandy` ($100$), `Loamy` ($75$), `Clay` ($40$), `Rock` ($20$)
- **Groundwater Depth Benefit (15%):** $\le 5\text{ m}$ ($20$), $\le 10\text{ m}$ ($50$), $\le 20\text{ m}$ ($75$), $>20\text{ m}$ ($100$)
- **Demand Coverage (15%):** $\min(100, (Q_{\text{annual}} / D_{\text{annual}}) \times 100)$

Systems scoring $\ge 70$ are rated *Highly Feasible*, $40$–$69$ *Feasible with Conditions*, and $<40$ *Marginal*.

### 3.3 20-Year Daily Water-Balance Simulation & Auto-Sizing
Starting from a half-full tank ($0.5 \times \text{capacity}$), each day $i$ executes three sequential steps:
1. **Inflow:** $V_{\text{in}} = R_i \times A \times C \times 0.85$
2. **Cap & Overflow:** $\text{Overflow}_i = \max(0, L_i + V_{\text{in}} - L_{\max})$, routing excess to the recharge pit.
3. **Demand Subtraction:** Daily demand $D_i$ applies a $+20\%$ seasonal multiplier during summer months (March–May). Consumed volume is $\min(L_{\text{capped}}, D_i)$.

When Tank Size Override is `0`, `autoSizeTank()` sweeps 15 commercially available Indian tank sizes (`0.5` to `50` kL) and selects the smallest size achieving $\ge 90\%$ of the maximum achievable demand coverage.

### 3.4 Recharge Pit Sizing & Economics
Following **CGWB [3]** principles, a cylindrical recharge pit is sized for a $25\text{ mm}$ design storm:
$$V_{\text{pit}} = \max\!\left(0.25,\; \frac{25 \times A \times C \times 0.85}{1000}\right)\text{ m}^3$$
with depth $1.0\text{ m}$ (or $1.5\text{ m}$ if $V_{\text{pit}} > 4\text{ m}^3$), and drain-down time computed from soil infiltration rates (`Sandy`: $20$, `Loamy`: $10$, `Clay`: $2$, `Rock`: $0.5\text{ mm/hr}$). Capital cost sums tank, pit, and filter costs using editable unit rates, yielding simple payback period against water value ($\text{Rs/kL}$).

### 3.5 Summer Water-Stress Index & Validation (Outcome 4)
For each March–May season, a composite **Summer Stress Score** ($0$–$100$) combines:
- **30%** Rainfall deficit relative to climatological mean
- **25%** Longest dry spell (consecutive days $< 2.5\text{ mm/day}$, normalized by 92 days)
- **25%** Standardized Precipitation Index (**SPI [6]**): $\min(100, \max(0, -\text{SPI} \times 40))$
- **20%** Rain-day frequency deficit (days $\ge 2.5\text{ mm}$)

Scores map to four severity classes: **Mild** ($0$–$25$), **Moderate** ($26$–$50$), **Severe** ($51$–$75$), and **Extreme** ($>75$).

To validate the prototype (**Outcome 4**):
1. **Walk-Forward Summer Back-Test:** For each summer $y \ge 3$ (after a 3-year minimum warm-up), the model computes $\mu_{\text{train}}$ and $\sigma_{\text{train}}$ using **only earlier years** $\{0, \dots, y-1\}$, scores those earlier years causally, and predicts year $y$'s severity class. Predictions are compared against observed classes using exact-match accuracy, within-1-class accuracy, MAE, and a $4 \times 4$ confusion matrix.
2. **Household Tank Validation:** Users log real household measurements (roof area, roof type, period rainfall, and measured harvested volume in litres) and compare them against the model estimate $Q_{\text{model}} = R \times A \times C \times 0.85$, reporting **MAE**, **RMSE**, **MAPE**, and **Mean Bias**.

---

## 4. Implementation

The prototype is implemented as a self-contained single-file web application (`rainwater.html`) using semantic HTML5, responsive CSS3 with light/dark theme variables, inline SVG charting, and vanilla ES6+ JavaScript requiring zero external build tools or server dependencies.

Key architectural modules in `rainwater.html` include:
- **Coordinate & Cache Layer:** `onCityChange()`, `onCoordInput()`, `cacheGet()`, `cacheSet()` (24h NASA POWER TTL, 1h Open-Meteo TTL).
- **API Ingestion Layer:** `fetchNasaPowerRain()` and `parseNasaPowerSeries()` (NASA POWER `PRECTOTCORR`, community `RE`), and `fetchOpenMeteoForecast()` (`daily=precipitation_sum`), guarded by an `AbortController` and request sequence counter (`_calcSeq`) to prevent race conditions during rapid input edits.
- **Hydrological & Economic Engine:** `simulateBalance()`, `autoSizeTank()`, `recalcCosts()`, `computeSummerScoreForYear()`.
- **8-Tab Output Interface:**
  1. `🏆 Feasibility` (`renderFeasibility`)
  2. `💧 Yield` (`renderYield`, `calcDailyYield`)
  3. `🏗️ Tank & Pit` (`renderTank`)
  4. `📊 20-yr Sim` (`renderSim`)
  5. `📈 Charts` (`buildBarChart`, `buildTankChart`)
  6. `☀️ Summer` (`renderSummer`)
  7. `🔮 7-Day` (`renderForecast`, `initForecast`, `runForecast`, `buildForecastChart`)
  8. `✅ Validation` (`computeSummerBacktest`, `renderValidation`, `addHouseholdEntry`, `renderHouseholdValidationSection`, `buildHouseholdValidationChart`)

---

## 5. Results

- **Syntax & Logic Verification:** The complete JavaScript codebase in `rainwater.html` passed Node.js syntax compilation (`82,129` characters) and unit verification on a 20-year leap-year-aware daily dataset (`7,305` days across 2006–2025, including `-999` fill-value sanitization).
- **Live Data Integration:** Selecting any preset city or entering custom coordinates dynamically fetches 20 years of daily NASA POWER precipitation and 7 days of Open-Meteo forecasts, displaying cache/live status pills and explicit retryable error banners on network failure.
- **Walk-Forward Back-Test & Household Benchmarking:** Tab 8 (`✅ Validation`) reports exact-class and within-1-class accuracy, a $4 \times 4$ confusion matrix, a year-by-year back-test table, and persistent (`localStorage`) household comparison metrics (MAE, RMSE, MAPE, Mean Bias) alongside a comparative SVG bar chart.
- **Operational Decision Support:** Users receive an auto-sized commercial tank recommendation, a 25 mm storm recharge pit design with drain-down time warning, a worst-past-dry-spell tank survival test, and 7-day overflow/depletion alerts.

---

## 6. SDG 11 and SDG 13 Mapping

| Sustainable Development Goal | Target | Alignment with Prototype |
| :--- | :--- | :--- |
| **SDG 11: Sustainable Cities and Communities** | **11.5** (Reduce water-related disaster impacts) & **11.b** (Resource-efficient, resilient urban settlements) | Sizes rooftop storage and recharge pits for 25 mm design storms, reducing urban pluvial runoff while augmenting local groundwater tables in dense settlements. |
| **SDG 13: Climate Action** | **13.1** (Strengthen resilience and adaptive capacity to climate-related hazards) & **13.3** (Improve early warning and institutional/human capacity) | Quantifies 20-year summer drought risk using SPI and dry-spell duration, tests tank survival under worst historical dry spells, and integrates 7-day Open-Meteo forecasts for proactive household water management. |

---

## 7. Limitations

1. **Gridded Satellite Resolution:** NASA POWER `PRECTOTCORR` has a coarse spatial resolution ($\approx 0.5^\circ \times 0.625^\circ$), which may smooth localized convective cloudbursts or urban microclimates compared to point rain gauges.
2. **Stationary Demand & Constant Loss Factor:** The water-balance simulation assumes fixed per-capita daily demand (with a uniform $+20\%$ summer multiplier) and a constant $0.85$ efficiency factor rather than modeling dynamic first-flush volume by dry-spell length.
3. **Water Quality & Evaporation:** The model tracks volumetric quantity only and does not simulate microbial/chemical water quality, roof pollutant buildup, or open-tank evaporation losses.
4. **Client-Side Persistence & CORS:** Household validation entries and API caches reside in browser `localStorage`, so data is device-local; offline environments without cached data cannot fetch new coordinates.

---

## 8. Future Scope

1. **Higher-Resolution & Gauge-Blended Rainfall:** Integrate India Meteorological Department (IMD) gridded $0.25^\circ$ rainfall or local IoT tipping-bucket rain gauges for hyper-local calibration.
2. **Smart Tank IoT Integration:** Connect ultrasonic water-level sensors (via MQTT/WebSockets) to replace manual current-tank-level entry in the 7-day forecast tab.
3. **Dynamic First-Flush & Water Quality Module:** Model antecedent dry-weather pollutant accumulation to size automated first-flush diverters and recommend treatment stages (potable vs. non-potable).
4. **Community / Multi-Building Aggregation:** Extend the single-household simulator to apartment complexes and ward-level clusters with shared underground sumps and aquifer recharge networks.

---

## 9. References

[1] A. Campisano, D. Butler, S. Ward, M. J. Burns, E. Friedler, K. DeBusk, L. N. Fisher-Jeffes, E. Ghisi, A. Rahman, H. Furumai, and M. Han, "Urban rainwater harvesting systems: Research, implementation and future perspectives," *Water Research*, vol. 115, pp. 195–209, 2017. DOI: `10.1016/j.watres.2017.02.056`.

[2] Bureau of Indian Standards (BIS), *IS 15797:2008 — Roof Top Rainwater Harvesting — Guidelines*, New Delhi, India: Bureau of Indian Standards, 2008.

[3] Central Ground Water Board (CGWB), *Manual on Artificial Recharge of Ground Water*, New Delhi, India: Ministry of Water Resources, Government of India, 2007.

[4] P. W. Stackhouse Jr., T. Zhang, D. Westberg, A. J. Barnett, T. Bristow, et al., *POWER Release 8.0 (with GIS applications) Methodology (data parameters, sources, & validation)*, NASA Langley Research Center, 2018. Available: `https://power.larc.nasa.gov`.

[5] P. Zippenfenig, *Open-Meteo.com Weather API* (Computer software), Zenodo, 2023. DOI: `10.5281/zenodo.7970649`.

[6] T. B. McKee, N. J. Doesken, and J. Kleist, "The relationship of drought frequency and duration to time scales," in *Proceedings of the 8th Conference on Applied Climatology*, Anaheim, CA, Jan. 17–22, 1993, Boston: American Meteorological Society, pp. 179–184.
