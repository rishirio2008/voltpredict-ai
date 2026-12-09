/* ==========================================================================
   js/data.js — reference metrics, embedded sample dataset, tariffs, helpers
   Attaches everything to window.VP (classic script so the file works from
   file:// as well as from a server).
   ========================================================================== */
(function () {
  "use strict";
  window.VP = window.VP || {};

  /* ------------------------------------------------------------ utilities */
  var DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  var MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function round2(n) { return Math.round(n * 100) / 100; }
  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }
  function isNum(n) { return typeof n === "number" && isFinite(n); }

  function fmtNum(n, digits) {
    if (!isNum(n)) return "—";
    return n.toLocaleString("en-IN", {
      minimumFractionDigits: digits == null ? 2 : digits,
      maximumFractionDigits: digits == null ? 2 : digits
    });
  }
  function fmtInt(n) { return isNum(n) ? Math.round(n).toLocaleString("en-IN") : "—"; }
  function fmtINR(n, digits) { return "₹" + fmtNum(n, digits); }

  /* ISO date helpers (UTC-anchored so no DST drift) */
  function isoDate(date) { return date.toISOString().slice(0, 10); }
  function parseIso(iso) {
    var p = String(iso == null ? "" : iso).split("-");
    var y = +p[0], m = +p[1], d = +p[2];
    if (!y || !m || !d) return new Date(Date.UTC(1970, 0, 1));
    return new Date(Date.UTC(y, m - 1, d));
  }
  function addDays(iso, days) {
    var d = parseIso(iso);
    d.setUTCDate(d.getUTCDate() + days);
    return isoDate(d);
  }
  function dayName(iso) { return DAY_NAMES[parseIso(iso).getUTCDay()]; }
  function shortDate(iso) {
    var d = parseIso(iso);
    return d.getUTCDate() + " " + MONTH_SHORT[d.getUTCMonth()];
  }
  function todayIso() { return isoDate(new Date()); }

  /* Deterministic PRNG so the embedded sample dataset is identical on reload */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gauss(rnd) {
    var u = 1 - rnd(), v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /* ------------------------------------------------- reference metrics
     These are the results of the original trained run that shipped with the
     source project. They are shown in Model Evaluation as the reference
     training run; live inference and retraining happen in model.js.        */
  var REFERENCE = {
    trained_at: "2026-12-07 19:23:22",
    dataset_name: "Sample Smart Home Electricity Dataset (365 Days)",
    dataset_path: "dataset/electricity_consumption_sample.csv",
    preprocessing: {
      raw_rows: 368,
      clean_rows: 365,
      missing_values_detected: 4,
      duplicates_removed: 3,
      train_records: 292,
      test_records: 73,
      split_method: "Chronological 80/20 split (time ordered)",
      target_column: "actual_consumption",
      selected_features: [
        "previous_consumption", "temperature", "humidity",
        "occupants", "usage_hours", "historical_usage", "day_of_week"
      ]
    },
    dataset_stats: { avg_kwh: 27.38, min_kwh: 15.97, max_kwh: 41.96, std_kwh: 6.35, total_kwh: 9992.13 },
    feature_correlations: {
      previous_consumption: 0.8622, temperature: 0.8786, humidity: 0.6176,
      occupants: 0.247, usage_hours: 0.2523, historical_usage: 0.8845
    },
    feature_importances_pct: {
      temperature: 75.38, usage_hours: 7.62, historical_usage: 7.03,
      previous_consumption: 6.02, occupants: 2.61, humidity: 0.7, day_of_week: 0.64
    },
    models: {
      linear_regression: { mae: 1.1206, mse: 1.8385, rmse: 1.3559, r2: 0.8147, mape_pct: 4.97, accuracy_pct: 95.03, train_r2: 0.9653 },
      random_forest: { mae: 0.9534, mse: 1.3322, rmse: 1.1542, r2: 0.8657, mape_pct: 4.14, accuracy_pct: 95.86, train_r2: 0.9919 }
    },
    best_model: "Random Forest"
  };

  /* Published Linear-Regression weights — real inference for the live model */
  var LR_PUBLISHED = {
    intercept: 28.397054,
    scaler_mean: [28.352671, 28.968151, 52.20274, 3.856164, 11.109932, 28.202123],
    scaler_scale: [6.585918, 7.415768, 9.957488, 1.075822, 2.00149, 6.164169],
    num_coefs: [1.866089, 2.736743, 0.257495, 1.186567, 0.845778, 1.540764],
    day_coefs: {
      Monday: -0.583412, Tuesday: -0.610888, Wednesday: -0.383341, Thursday: -0.425598,
      Friday: -0.426649, Saturday: 1.442487, Sunday: 0.987401
    },
    numeric_order: ["previous_consumption", "temperature", "humidity", "occupants", "usage_hours", "historical_usage"]
  };

  /* Held-out test window from the reference run (73 days) */
  var TEST = {
    start: "2026-09-26",
    actual: [30.11, 26.74, 26.69, 27.51, 25.38, 22.52, 22.06, 22.94, 27.19, 25.81, 27.78, 29.67, 20.82, 25.66, 28.12, 27.96, 25.03, 24.25, 22.24, 23.78, 21.25, 29.87, 27.11, 24.2, 24.45, 22.06, 21.18, 21.33, 30.2, 28.87, 21.22, 20.75, 17.98, 20.96, 18.81, 23.26, 25.94, 21.33, 20.4, 22.95, 20.39, 21.43, 25.28, 26.45, 21.04, 22.17, 21.35, 18.92, 17.64, 22.41, 26.71, 23.29, 22.01, 20.64, 22.85, 21.39, 25.09, 25.42, 23.03, 18.06, 18.8, 21.51, 20.54, 25.74, 23.98, 21.08, 19.4, 19.21, 21.29, 19.85, 23.86, 25.02, 20.39],
    linear_regression: [30.78, 29.21, 28.01, 27.64, 26.54, 23.32, 24.83, 26.0, 28.06, 27.03, 27.41, 28.14, 23.64, 26.47, 30.12, 30.82, 26.54, 26.28, 22.95, 24.38, 22.37, 29.52, 29.21, 25.23, 24.79, 23.48, 23.2, 21.69, 30.11, 29.01, 22.37, 22.23, 20.56, 21.1, 20.78, 23.83, 25.53, 21.84, 22.05, 24.18, 21.72, 22.23, 27.35, 25.43, 21.65, 22.91, 22.87, 19.99, 20.12, 23.2, 25.26, 22.28, 21.96, 22.34, 21.33, 21.49, 26.34, 26.13, 23.23, 19.59, 18.36, 20.52, 19.74, 26.57, 23.77, 20.96, 18.34, 17.35, 19.95, 20.76, 23.76, 24.71, 19.91],
    random_forest: [28.71, 26.2, 26.3, 28.42, 27.87, 24.0, 23.19, 25.7, 26.93, 25.5, 25.8, 28.02, 23.0, 25.2, 28.2, 28.22, 24.87, 23.92, 23.65, 23.17, 23.73, 28.78, 27.0, 26.69, 22.81, 22.52, 22.73, 21.65, 28.73, 26.78, 22.5, 21.38, 18.15, 21.76, 20.65, 24.42, 24.4, 21.18, 21.04, 24.26, 21.47, 21.04, 25.72, 25.88, 22.44, 21.7, 21.83, 20.35, 18.21, 21.53, 24.9, 22.27, 21.7, 21.31, 22.12, 22.29, 25.56, 24.37, 22.65, 19.2, 18.1, 20.82, 21.08, 25.4, 24.03, 21.97, 20.11, 19.97, 21.49, 20.86, 25.29, 23.81, 21.26]
  };

  function testLabels() {
    var out = [], start = TEST.start, n = TEST.actual.length, i;
    for (i = 0; i < n; i++) out.push(addDays(start, i));
    return out;
  }

  /* ------------------------------------------------------- sample dataset
     365 daily records generated deterministically, with the same feature
     relationships the original dataset carried (temperature driven usage,
     a weekly weekend bump and lagged features).                            */
  var FEATURES = [
    { key: "previous_consumption", label: "Previous consumption", unit: "kWh" },
    { key: "temperature", label: "Temperature", unit: "°C" },
    { key: "humidity", label: "Humidity", unit: "%" },
    { key: "occupants", label: "Occupants", unit: "" },
    { key: "usage_hours", label: "Usage hours", unit: "h" },
    { key: "historical_usage", label: "7-day historical avg", unit: "kWh" },
    { key: "day_of_week", label: "Day of week", unit: "" }
  ];

  var DAY_ADJ = { Monday: -0.4, Tuesday: -0.35, Wednesday: -0.2, Thursday: -0.2, Friday: -0.25, Saturday: 1.4, Sunday: 1.0 };

  function buildSampleRows() {
    var rnd = mulberry32(20261207);
    var days = 365;
    var end = "2026-12-07";
    var start = addDays(end, -(days - 1));
    var rows = [];
    var history = [];
    var prevActual = 26.5;
    var i;

    for (i = 0; i < days; i++) {
      var iso = addDays(start, i);
      var d = parseIso(iso);
      var doy = Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000);
      var name = DAY_NAMES[d.getUTCDay()];

      /* Seasonal cycle peaking around late April, Bengaluru-like band */
      var temp = 24.4 + 4.6 * Math.sin((2 * Math.PI * (doy - 100)) / 365) + gauss(rnd) * 1.7;
      var humidity = clamp(52 + 11 * Math.cos((2 * Math.PI * (doy - 200)) / 365) + gauss(rnd) * 5, 26, 92);
      var occupants = clamp(Math.round(4 + gauss(rnd) * 0.9), 2, 7);
      var usageHours = clamp(11 + ((name === "Saturday" || name === "Sunday") ? 1.6 : 0) + gauss(rnd) * 1.6, 5, 19);
      var hist = history.length ? avg(history.slice(-7)) : 26.5;

      /* Cooling load ramps up to ~28 °C and then saturates — a piecewise
         response a tree ensemble can capture and a straight line cannot. */
      var tDev = temp - 24.4;
      var tempEffect = tDev <= 3.6 ? 0.9 * tDev : 0.9 * 3.6 + 0.35 * (tDev - 3.6);
      /* interaction: on hot weekend days the AC runs longer — a response an
         additive model cannot represent but a tree can. */
      var weekendBump = (name === "Saturday" || name === "Sunday") ? 0.5 * Math.max(0, temp - 27) : 0;

      var actual = 18.9
        + 0.3 * hist
        + tempEffect
        + 0.04 * (humidity - 52)
        + 0.45 * (occupants - 4)
        + 1.0 * (usageHours - 11)
        + weekendBump
        + (DAY_ADJ[name] || 0)
        + gauss(rnd) * 0.75;

      actual = round2(clamp(actual, 12, 45));

      rows.push({
        date: iso,
        day_of_week: name,
        temperature: round2(temp),
        humidity: round2(humidity),
        occupants: occupants,
        usage_hours: round2(usageHours),
        previous_consumption: round2(prevActual),
        historical_usage: round2(hist),
        actual_consumption: actual
      });

      history.push(actual);
      prevActual = actual;
    }
    return rows;
  }

  function avg(list) {
    if (!list.length) return 0;
    var s = 0;
    for (var i = 0; i < list.length; i++) s += list[i];
    return s / list.length;
  }

  /* ------------------------------------------------------------ CSV I/O */
  var CSV_COLUMNS = [
    "date", "day_of_week", "temperature", "humidity", "occupants",
    "usage_hours", "previous_consumption", "historical_usage", "actual_consumption"
  ];

  function rowsToCsv(rows) {
    var head = CSV_COLUMNS.join(",");
    var body = rows.map(function (r) {
      return CSV_COLUMNS.map(function (c) {
        var v = r[c];
        return v == null ? "" : String(v);
      }).join(",");
    });
    return head + "\n" + body.join("\n");
  }

  function splitCsvLine(line) {
    var out = [], cur = "", quoted = false, i;
    for (i = 0; i < line.length; i++) {
      var ch = line[i];
      if (quoted) {
        if (ch === '"') {
          if (line[i + 1] === '"') { cur += '"'; i++; } else { quoted = false; }
        } else cur += ch;
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === ",") {
        out.push(cur); cur = "";
      } else cur += ch;
    }
    out.push(cur);
    return out;
  }

  /* Parses an uploaded CSV into typed rows. Returns null when unusable. */
  function parseCsv(text) {
    var lines = String(text).replace(/\r/g, "").split("\n").filter(function (l) { return l.trim() !== ""; });
    if (lines.length < 2) return null;
    if (lines.length > 20001) {
      return { error: "That CSV has " + (lines.length - 1) + " rows; the limit is 20,000. Split it into smaller files." };
    }

    var header = splitCsvLine(lines[0]).map(function (h) {
      return h.trim().toLowerCase().replace(/^\uFEFF/, "").replace(/\s+/g, "_");
    });
    var idx = {};
    header.forEach(function (h, i) { idx[h] = i; });

    var required = ["actual_consumption", "temperature", "humidity", "occupants", "usage_hours", "day_of_week"];
    var missing = required.filter(function (k) { return idx[k] == null; });
    if (missing.length) return { error: "Missing required column(s): " + missing.join(", ") };

    var rows = [], skipped = 0;
    for (var i = 1; i < lines.length; i++) {
      var cells = splitCsvLine(lines[i]);
      var row = {};
      CSV_COLUMNS.forEach(function (c) {
        if (idx[c] == null) return;
        var raw = (cells[idx[c]] || "").trim();
        row[c] = raw;
      });

      var actual = parseFloat(row.actual_consumption);
      var temp = parseFloat(row.temperature);
      var hum = parseFloat(row.humidity);
      var occ = parseFloat(row.occupants);
      var hrs = parseFloat(row.usage_hours);
      if (!isFinite(actual) || !isFinite(temp) || !isFinite(hum) || !isFinite(occ) || !isFinite(hrs)) {
        skipped++;
        continue;
      }

      var dow = (row.day_of_week || "").trim();
      if (!DAY_NAMES.some(function (n) { return n.toLowerCase() === dow.toLowerCase(); })) {
        dow = row.date ? dayName(row.date) : "Monday";
      } else {
        dow = dow.charAt(0).toUpperCase() + dow.slice(1).toLowerCase();
      }

      rows.push({
        date: row.date || null,
        day_of_week: dow,
        temperature: temp,
        humidity: hum,
        occupants: occ,
        usage_hours: hrs,
        previous_consumption: parseFloat(row.previous_consumption) || actual,
        historical_usage: parseFloat(row.historical_usage) || actual,
        actual_consumption: round2(actual)
      });
    }

    if (rows.length < 20) {
      return { error: "Only " + rows.length + " usable rows found — at least 20 are needed to train." };
    }
    /* remove duplicates, chronological order */
    var seen = {}, clean = [];
    rows.forEach(function (r) {
      var key = [r.date, r.temperature, r.humidity, r.occupants, r.usage_hours, r.actual_consumption].join("|");
      if (seen[key]) return;
      seen[key] = true;
      clean.push(r);
    });
    clean.sort(function (a, b) {
      if (!a.date || !b.date) return 0;
      return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
    });

    return { rows: clean, skipped: skipped, duplicatesRemoved: rows.length - clean.length, columns: header };
  }

  /* ---------------------------------------------------------- tariffs
     Illustrative slab structure (domestic LT-1 / commercial LT-2 /
     industrial LT-3) with a fixed charge and electricity duty.  */
  var TARIFFS = {
    domestic: {
      label: "Domestic / Residential (LT-1)",
      fixed: 120, taxPct: 9,
      slabs: [
        { upto: 50, rate: 4.15 },
        { upto: 100, rate: 5.6 },
        { upto: 200, rate: 7.1 },
        { upto: Infinity, rate: 8.2 }
      ]
    },
    commercial: {
      label: "Commercial / Office (LT-2)",
      fixed: 300, taxPct: 9,
      slabs: [
        { upto: 100, rate: 8.5 },
        { upto: 200, rate: 9.8 },
        { upto: Infinity, rate: 11.0 }
      ]
    },
    industrial: {
      label: "Industrial (LT-3)",
      fixed: 750, taxPct: 9,
      slabs: [
        { upto: 100, rate: 7.2 },
        { upto: 500, rate: 8.1 },
        { upto: Infinity, rate: 9.3 }
      ]
    }
  };

  /* Computes slab-by-slab energy charges + fixed charge + duty. */
  function billBreakdown(units, tariffKey) {
    var tariff = TARIFFS[tariffKey] || TARIFFS.domestic;
    var remaining = Math.max(0, units);
    var from = 0, lines = [], energy = 0;

    tariff.slabs.forEach(function (slab) {
      if (remaining <= 0) return;
      var span = slab.upto === Infinity ? remaining : Math.min(remaining, slab.upto - from);
      if (span > 0) {
        var cost = span * slab.rate;
        lines.push({
          from: from, to: from + span, units: span, rate: slab.rate, cost: round2(cost),
          label: slab.upto === Infinity
            ? "Above " + from + " kWh"
            : from + " – " + slab.upto + " kWh"
        });
        energy += cost;
        remaining -= span;
        from = slab.upto;
      }
    });

    var duty = energy * tariff.taxPct / 100;
    return {
      tariff: tariff,
      lines: lines,
      energy: round2(energy),
      fixed: tariff.fixed,
      duty: round2(duty),
      total: round2(energy + tariff.fixed + duty),
      units: units,
      avgRate: units > 0 ? round2((energy + tariff.fixed + duty) / units) : 0
    };
  }

  /* ------------------------------------------------------- appliance mix */
  var APPLIANCES = [
    { label: "Air conditioning", pct: 38, color: "#2563eb" },
    { label: "Refrigeration", pct: 16, color: "#0ea5e9" },
    { label: "Water heating", pct: 14, color: "#0d9488" },
    { label: "Kitchen appliances", pct: 12, color: "#7c3aed" },
    { label: "Lighting", pct: 9, color: "#f59e0b" },
    { label: "Fans & cooling", pct: 7, color: "#e11d48" },
    { label: "Standby loads", pct: 4, color: "#94a3b8" }
  ];

  /* first day of a YYYY-MM key */
  function monthKey(iso) { return String(iso).slice(0, 7); }
  function monthLabel(key) {
    var p = key.split("-");
    return MONTH_SHORT[+p[1] - 1] + " " + String(p[0]).slice(2);
  }

  window.VP.data = {
    DAY_NAMES: DAY_NAMES,
    MONTH_SHORT: MONTH_SHORT,
    FEATURES: FEATURES,
    CSV_COLUMNS: CSV_COLUMNS,
    REFERENCE: REFERENCE,
    LR_PUBLISHED: LR_PUBLISHED,
    TEST: TEST,
    TEST_LABELS: testLabels(),
    TARIFFS: TARIFFS,
    APPLIANCES: APPLIANCES,
    buildSampleRows: buildSampleRows,
    parseCsv: parseCsv,
    rowsToCsv: rowsToCsv,
    billBreakdown: billBreakdown,
    round2: round2,
    clamp: clamp,
    isNum: isNum,
    fmtNum: fmtNum,
    fmtInt: fmtInt,
    fmtINR: fmtINR,
    avg: avg,
    isoDate: isoDate,
    parseIso: parseIso,
    addDays: addDays,
    dayName: dayName,
    shortDate: shortDate,
    todayIso: todayIso,
    monthKey: monthKey,
    monthLabel: monthLabel
  };
})();
