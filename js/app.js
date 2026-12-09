/* ==========================================================================
   js/app.js — UI controller
   Wires authentication, navigation, every dashboard section, charts, forms,
   CSV import/export and per-user state.
   ========================================================================== */
(function () {
  "use strict";

  var D = window.VP.data;
  var M = window.VP.model;
  var CH = window.VP.charts;
  var A = window.VP.auth;

  var SECTIONS = {
    dashboard: "Dashboard",
    monitoring: "Meter Monitoring",
    prediction: "ML Prediction",
    dataset: "Dataset Upload & Train",
    evaluation: "Model Evaluation",
    analytics: "Interactive Analytics",
    calculator: "Bill Calculator",
    payment: "Pay Bill (UPI)",
    recommendations: "Smart Recommendations",
    reports: "Reports & Exports",
    profile: "User Profile"
  };

  var state = {
    user: null,
    data: { readings: [], predictions: [], payments: [] },
    rows: [],
    model: null,
    datasetLabel: "Embedded sample dataset",
    datasetKind: "sample",
    trend: "daily",
    section: "dashboard",
    lastPrediction: null
  };

  var sampleCache = null;
  var modelCache = { key: null, model: null };

  /* ------------------------------------------------------------- DOM utils */
  function $(id) { return document.getElementById(id); }
  function on(node, evt, fn) { if (node) node.addEventListener(evt, fn); }
  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function num(id, fallback) {
    var node = $(id);
    var v = node ? parseFloat(node.value) : NaN;
    return isFinite(v) ? v : fallback;
  }
  function int(id, fallback) {
    var v = num(id, NaN);
    return isFinite(v) ? Math.round(v) : fallback;
  }

  var toastTimer = null;
  function toast(message, kind) {
    var box = $("toastBox");
    if (!box) return;
    box.textContent = message;
    box.className = "toast" + (kind ? " is-" + kind : "");
    box.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.style.display = "none"; }, 3600);
  }

  /* Accounts are browser-local, so say so up front when the browser is not
     letting the page write them — otherwise a reload silently loses them. */
  function renderStorageWarning() {
    var node = $("authStorageWarn");
    if (!node) return;
    var blocked = !(window.VP.auth && window.VP.auth.isPersistent());
    node.classList.toggle("hidden", !blocked);
    node.textContent = blocked
      ? "This browser is not letting the page save accounts (private window or embedded preview). " +
        "You can sign in, but a new account disappears when the page reloads — open the app in a normal tab to keep it."
      : "";
  }

  function showMessage(text, isOk) {
    var node = $("authError");
    if (!node) return;
    node.textContent = text || "";
    node.className = "form-message" + (text ? " is-visible" : "") + (isOk ? " is-ok" : "");
  }

  function mean(list) {
    if (!list.length) return 0;
    var s = 0;
    for (var i = 0; i < list.length; i++) s += list[i];
    return s / list.length;
  }
  function sum(list) {
    var s = 0;
    for (var i = 0; i < list.length; i++) s += list[i];
    return s;
  }
  function stdDev(list) {
    if (list.length < 2) return 0;
    var m = mean(list), s = 0;
    for (var i = 0; i < list.length; i++) s += (list[i] - m) * (list[i] - m);
    return Math.sqrt(s / list.length);
  }
  function tariffKey() { return (state.user && state.user.tariff) || "domestic"; }

  /* ------------------------------------------------------------- statistics */
  function sortedRows() {
    return state.rows.slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
  }

  function datasetSummary() {
    var rows = sortedRows();
    var values = rows.map(function (r) { return r.actual_consumption; });
    var recent = rows.slice(-30);
    var recentValues = recent.map(function (r) { return r.actual_consumption; });
    var avgDaily = mean(recentValues) || mean(values);
    var peak = rows.reduce(function (best, r) {
      return !best || r.actual_consumption > best.actual_consumption ? r : best;
    }, null);

    return {
      rows: rows,
      values: values,
      count: rows.length,
      avg: mean(values),
      min: values.length ? Math.min.apply(null, values) : 0,
      max: values.length ? Math.max.apply(null, values) : 0,
      std: stdDev(values),
      total: sum(values),
      recent: recent,
      avgDaily: avgDaily,
      monthlyUnits: avgDaily * 30,
      peak: peak
    };
  }

  function dowAverages(rows) {
    return D.DAY_NAMES.map(function (name) {
      var subset = rows.filter(function (r) { return r.day_of_week === name; });
      return {
        day: name,
        value: subset.length ? mean(subset.map(function (r) { return r.actual_consumption; })) : 0
      };
    });
  }

  function weeklyTotals(rows, count) {
    var out = [], i;
    for (i = rows.length; i > 0 && out.length < count; i -= 7) {
      var chunk = rows.slice(Math.max(0, i - 7), i);
      out.unshift({
        label: D.shortDate(chunk[0].date),
        value: sum(chunk.map(function (r) { return r.actual_consumption; }))
      });
    }
    return out;
  }

  function monthlyTotals(rows, count) {
    var map = {};
    rows.forEach(function (r) {
      if (!r.date) return;
      var key = D.monthKey(r.date);
      map[key] = (map[key] || 0) + r.actual_consumption;
    });
    return Object.keys(map).sort().slice(-count).map(function (key) {
      return { key: key, label: D.monthLabel(key), value: map[key] };
    });
  }

  /* --------------------------------------------------------------- data boot */
  function loadSampleRows() {
    if (!sampleCache) sampleCache = D.buildSampleRows();
    return sampleCache.map(function (r) {
      var copy = {};
      for (var k in r) if (Object.prototype.hasOwnProperty.call(r, k)) copy[k] = r[k];
      return copy;
    });
  }

  function ensureModel() {
    if (!state.rows.length) state.rows = loadSampleRows();
    var key = state.datasetKind + ":" + state.rows.length + ":" + (state.rows[0] ? state.rows[0].date : "");
    if (modelCache.key === key && modelCache.model) {
      state.model = modelCache.model;
      return state.model;
    }
    state.model = M.trainModels(state.rows);
    modelCache = { key: key, model: state.model };
    return state.model;
  }

  /* --------------------------------------------------------------- chrome */
  function updateBadges() {
    if (!state.user) return;
    var badge = $("topUserBadge");
    if (badge) badge.textContent = state.user.name;
    var r2Badge = $("topR2Badge");
    var rf = state.model && state.model.metrics ? state.model.metrics.random_forest : null;
    if (r2Badge && rf) {
      var best = state.model.best_model === "Random Forest" ? rf : state.model.metrics.linear_regression;
      r2Badge.textContent = (state.model.best_model === "Random Forest" ? "RF" : "LR") + " R² " + best.r2.toFixed(4);
    }
    var side = $("sidebarModelBadge");
    if (side) side.textContent = state.model ? state.model.best_model + " active" : "Training…";
  }

  function showSection(name) {
    /* a UPI app that returned to ?payment=return&txn=… reopens Pay Bill */
    if (name !== "payment" && paymentReturnRef()) name = "payment";
    if (!SECTIONS[name]) name = "dashboard";
    state.section = name;

    Array.prototype.forEach.call(document.querySelectorAll(".nav-btn[data-sec]"), function (btn) {
      var active = btn.getAttribute("data-sec") === name;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-current", active ? "page" : "false");
    });
    Array.prototype.forEach.call(document.querySelectorAll(".section"), function (sec) {
      sec.classList.toggle("is-active", sec.id === "sec-" + name);
    });

    var title = $("pageTitle");
    if (title) title.textContent = SECTIONS[name];
    document.title = "VoltPredict AI — " + SECTIONS[name];

    renderSection(name);
    closeSidebar();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function renderSection(name) {
    switch (name) {
      case "dashboard": renderDashboard(); break;
      case "monitoring": renderMonitoring(); break;
      case "prediction": renderPrediction(); break;
      case "dataset": renderDataset(); break;
      case "evaluation": renderEvaluation(); break;
      case "analytics": renderAnalytics(); break;
      case "calculator": renderCalculator(); break;
      case "payment": renderPayment(); break;
      case "recommendations": renderRecommendations(); break;
      case "reports": renderReports(); break;
      case "profile": renderProfile(); break;
    }
  }

  function refreshAll() {
    updateBadges();
    renderSection(state.section);
  }

  /* ------------------------------------------------------------ dashboard */
  function renderDashboard() {
    if (!state.model) return;
    var summary = datasetSummary();
    var tariff = D.TARIFFS[tariffKey()];
    var bill = D.billBreakdown(summary.monthlyUnits, tariffKey());
    var rf = state.model.metrics.random_forest;

    var kpis = [
      { label: "Avg daily consumption", value: D.fmtNum(summary.avgDaily) + " kWh", meta: "Last 30 days", accent: "cyan" },
      { label: "Monthly estimate", value: D.fmtNum(summary.monthlyUnits, 0) + " kWh", meta: "Projected from the last 30 days", accent: "teal" },
      { label: "Estimated monthly bill", value: D.fmtINR(bill.total, 0), meta: tariff.label, accent: "violet" },
      { label: "Peak day", value: D.fmtNum(summary.peak ? summary.peak.actual_consumption : 0) + " kWh", meta: summary.peak ? D.shortDate(summary.peak.date) + " · " + summary.peak.day_of_week : "—", accent: "amber" },
      { label: "Best model accuracy", value: (rf.accuracy_pct || 0).toFixed(2) + "%", meta: "RF on the held-out test set · R² " + rf.r2.toFixed(4), accent: "rose" }
    ];

    var kpiHost = $("dashKpis");
    if (kpiHost) {
      kpiHost.innerHTML = kpis.map(function (k) {
        return '<div class="kpi">' +
          '<div class="kpi-label">' + esc(k.label) + "</div>" +
          '<div class="kpi-val ' + k.accent + '">' + esc(k.value) + "</div>" +
          '<div class="kpi-meta">' + esc(k.meta) + "</div>" +
          "</div>";
      }).join("");
    }

    /* trend */
    var rows = summary.rows;
    var trend = { labels: [], values: [] };
    if (state.trend === "daily") {
      var last = rows.slice(-60);
      trend.labels = last.map(function (r) { return D.shortDate(r.date); });
      trend.values = last.map(function (r) { return r.actual_consumption; });
    } else if (state.trend === "weekly") {
      var weeks = weeklyTotals(rows, 12);
      trend.labels = weeks.map(function (w) { return w.label; });
      trend.values = weeks.map(function (w) { return D.round2(w.value); });
    } else {
      var months = monthlyTotals(rows, 12);
      trend.labels = months.map(function (m) { return m.label; });
      trend.values = months.map(function (m) { return D.round2(m.value); });
    }

    CH.line($("cDashTrend"), {
      labels: trend.labels,
      series: [{ name: "Consumption", data: trend.values, color: CH.PALETTE.primary, fill: true }],
      yFormat: function (v) { return D.fmtNum(v, 0) + " kWh"; }
    });

    /* actual vs predicted (held-out window) */
    var test = state.model.testRows;
    var step = Math.max(1, Math.ceil(test.length / 40));
    var labels = [], actual = [], predicted = [], lrPred = [];
    test.forEach(function (r, i) {
      if (i % step !== 0 && i !== test.length - 1) return;
      labels.push(r.date ? D.shortDate(r.date) : "#" + (i + 1));
      actual.push(r.actual);
      predicted.push(r.rf);
      lrPred.push(r.lr);
    });

    CH.line($("cDashAvp"), {
      labels: labels,
      series: [
        { name: "Actual", data: actual, color: CH.PALETTE.primary, fill: true },
        { name: "Random Forest", data: predicted, color: CH.PALETTE.teal },
        { name: "Linear Regression", data: lrPred, color: CH.PALETTE.amber, dashed: true }
      ],
      yFormat: function (v) { return D.fmtNum(v, 0) + " kWh"; }
    });

    var testBadge = $("dashTestBadge");
    if (testBadge) testBadge.textContent = test.length + "-day test window";

    CH.donut($("cDashApp"), {
      items: D.APPLIANCES.map(function (a) { return { label: a.label, value: a.pct, color: a.color }; }),
      unit: "%",
      centerLabel: "100%",
      centerSub: "appliance mix"
    });

    var dow = dowAverages(rows);
    CH.bars($("cDashDow"), {
      labels: dow.map(function (d) { return d.day.slice(0, 3); }),
      series: [{ name: "Average kWh", data: dow.map(function (d) { return D.round2(d.value); }), color: CH.PALETTE.teal }],
      yFormat: function (v) { return D.fmtNum(v, 0); }
    });
  }

  /* ------------------------------------------------------------ monitoring */
  function renderMonitoring() {
    var body = $("monTableBody");
    if (!body) return;

    var filter = ($("monFilter") && $("monFilter").value || "").trim();
    var readings = state.data.readings.filter(function (r) {
      return !filter || String(r.date).indexOf(filter) === 0;
    }).sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : 0; });

    var count = $("monCount");
    if (count) count.textContent = state.data.readings.length;

    if (!readings.length) {
      body.innerHTML = '<tr><td colspan="7" class="table-empty">No readings yet — log your first smart meter reading on the left.</td></tr>';
      return;
    }

    body.innerHTML = readings.map(function (r) {
      return "<tr>" +
        "<td><span class=\"strong\">" + esc(r.date) + "</span></td>" +
        "<td>" + esc(D.dayName(r.date).slice(0, 3)) + "</td>" +
        '<td class="cell-num">' + D.fmtNum(r.temperature, 1) + "° / " + D.fmtNum(r.humidity, 0) + "%</td>" +
        '<td class="cell-num strong">' + D.fmtNum(r.kwh) + "</td>" +
        '<td class="cell-num">' + D.fmtNum(r.expected) + "</td>" +
        '<td class="cell-num">' + D.fmtINR(r.bill, 0) + "</td>" +
        '<td><button class="btn btn-ghost" type="button" data-del="' + esc(r.id) + '" aria-label="Delete reading ' + esc(r.date) + '">Remove</button></td>' +
        "</tr>";
    }).join("");
  }

  function addReading(evt) {
    evt.preventDefault();
    var date = $("m_date").value || D.todayIso();
    var kwh = num("m_kwh", NaN);
    var hrs = num("m_hrs", NaN);
    var temp = num("m_temp", NaN);
    var hum = num("m_hum", NaN);
    var occ = int("m_occ", NaN);

    if (!isFinite(kwh) || kwh <= 0) return toast("Enter the actual usage in kWh (greater than zero).", "error");
    if (!isFinite(hrs) || hrs <= 0 || hrs > 24) return toast("Usage hours must be between 0.5 and 24.", "error");
    if (!isFinite(temp)) return toast("Enter the recorded temperature.", "error");
    if (!isFinite(hum) || hum < 0 || hum > 100) return toast("Humidity must be between 0 and 100%.", "error");
    if (!isFinite(occ) || occ < 1) return toast("Occupants must be at least 1.", "error");
    if (date > D.todayIso()) return toast("The reading date cannot be in the future.", "error");

    var readings = state.data.readings.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    var previous = readings.length ? readings[readings.length - 1].kwh : kwh;
    var historyWindow = readings.slice(-7).map(function (r) { return r.kwh; });
    if (!historyWindow.length) historyWindow = [kwh];

    var features = {
      previous_consumption: previous,
      historical_usage: mean(historyWindow),
      temperature: temp,
      humidity: hum,
      occupants: occ,
      usage_hours: hrs,
      day_of_week: D.dayName(date)
    };
    var expected = state.model ? state.model.lr.predict(features) : M.publishedLinearRegression(features);
    var monthly = D.billBreakdown(kwh * 30, tariffKey());

    var reading = {
      id: "r_" + Date.now().toString(36) + Math.floor(Math.random() * 1000),
      date: date,
      kwh: D.round2(kwh),
      usage_hours: hrs,
      temperature: temp,
      humidity: hum,
      occupants: occ,
      expected: expected,
      bill: D.round2(monthly.total / 30),
      createdAt: new Date().toISOString()
    };

    state.data.readings.push(reading);
    A.saveUserData(state.data);
    refreshAll();
    toast("Reading saved for " + date + " — ML baseline " + D.fmtNum(expected) + " kWh.", "success");
  }

  function deleteReading(id) {
    state.data.readings = state.data.readings.filter(function (r) { return r.id !== id; });
    A.saveUserData(state.data);
    renderMonitoring();
    toast("Reading removed.", "success");
  }

  /* ------------------------------------------------------------ prediction */
  function prefillPredictionForm() {
    var rows = sortedRows();
    var last = rows[rows.length - 1] || null;
    var readings = state.data.readings.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    var lastReading = readings[readings.length - 1] || null;

    var prev = lastReading ? lastReading.kwh : (last ? last.actual_consumption : 26);
    var hist = readings.length >= 3
      ? mean(readings.slice(-7).map(function (r) { return r.kwh; }))
      : (last ? mean(rows.slice(-7).map(function (r) { return r.actual_consumption; })) : prev);

    var set = function (id, value) { var n = $(id); if (n && !n.value) n.value = value; };
    set("p_prev", D.fmtNum(prev));
    set("p_hist", D.fmtNum(hist));
    set("p_temp", last ? D.fmtNum(last.temperature, 1) : "30.0");
    set("p_hum", last ? D.fmtNum(last.humidity, 1) : "56.0");
    set("p_occ", state.user ? state.user.occupants : 4);
    set("p_hrs", last ? D.fmtNum(last.usage_hours, 1) : "11.5");
    var day = $("p_day");
    if (day && !day.dataset.touched) day.value = D.dayName(D.todayIso());
    var tariff = $("p_tariff");
    if (tariff) tariff.value = tariffKey();
  }

  function forecastSeries(base, days) {
    var out = { lr: [], rf: [], labels: [] };
    var start = new Date();
    for (var i = 0; i < days; i++) {
      var date = new Date(start.getTime() + i * 86400000);
      var iso = D.isoDate(date);
      var features = {
        previous_consumption: base.previous_consumption,
        historical_usage: base.historical_usage,
        temperature: base.temperature,
        humidity: base.humidity,
        occupants: base.occupants,
        usage_hours: base.usage_hours,
        day_of_week: D.dayName(iso)
      };
      out.labels.push(D.shortDate(iso));
      out.lr.push(state.model.lr.predict(features));
      out.rf.push(state.model.rf.predict(features));
    }
    return out;
  }

  function runPrediction(evt) {
    evt.preventDefault();
    var prev = num("p_prev", NaN);
    var hist = num("p_hist", NaN);
    var temp = num("p_temp", NaN);
    var hum = num("p_hum", NaN);
    var occ = int("p_occ", NaN);
    var hrs = num("p_hrs", NaN);

    if (![prev, hist, temp, hum, occ, hrs].every(isFinite)) {
      return toast("Fill in every prediction parameter first.", "error");
    }
    if (occ < 1) return toast("Occupants must be at least 1.", "error");
    if (hrs <= 0 || hrs > 24) return toast("Usage hours must be between 0.5 and 24.", "error");

    var features = {
      previous_consumption: prev,
      historical_usage: hist,
      temperature: temp,
      humidity: hum,
      occupants: occ,
      usage_hours: hrs,
      day_of_week: $("p_day").value
    };
    var tariff = $("p_tariff").value;

    var lrNext = state.model.lr.predict(features);
    var rfNext = state.model.rf.predict(features);
    var forecast = forecastSeries(features, 7);
    var lrWeekly = sum(forecast.lr);
    var rfWeekly = sum(forecast.rf);
    var lrMonthly = mean(forecast.lr) * 30;
    var rfMonthly = mean(forecast.rf) * 30;

    var best = state.model.best_model === "Random Forest" ? "rf" : "lr";
    var bestNext = best === "rf" ? rfNext : lrNext;
    var bestMonthly = best === "rf" ? rfMonthly : lrMonthly;
    var bestWeekly = best === "rf" ? rfWeekly : lrWeekly;
    var bestBill = D.billBreakdown(bestMonthly, tariff);

    var cards = $("predCards");
    if (cards) {
      cards.innerHTML = [
        { label: best === "rf" ? "Random Forest · next day" : "Linear Regression · next day", value: D.fmtNum(bestNext) + " kWh", note: "Best model" },
        { label: "Linear Regression", value: D.fmtNum(lrNext) + " kWh", note: "Next day" },
        { label: "Random Forest", value: D.fmtNum(rfNext) + " kWh", note: "Next day" }
      ].map(function (c) {
        return '<div class="stat-tile"><div class="kpi-label">' + esc(c.label) + "</div>" +
          '<div class="stat-value">' + esc(c.value) + "</div>" +
          '<div class="stat-note">' + esc(c.note) + "</div></div>";
      }).join("");
    }

    var badge = $("predBestBadge");
    if (badge) badge.textContent = state.model.best_model + " selected";

    var body = $("predCompBody");
    if (body) {
      body.innerHTML = [
        { name: "Linear Regression", next: lrNext, weekly: lrWeekly, monthly: lrMonthly },
        { name: "Random Forest", next: rfNext, weekly: rfWeekly, monthly: rfMonthly }
      ].map(function (row) {
        var bill = D.billBreakdown(row.monthly, tariff);
        return "<tr>" +
          "<td><span class=\"strong\">" + esc(row.name) + "</span>" +
          (state.model.best_model === row.name ? ' <span class="badge badge-green">best</span>' : "") + "</td>" +
          '<td class="cell-num">' + D.fmtNum(row.next) + " kWh</td>" +
          '<td class="cell-num">' + D.fmtNum(row.weekly) + " kWh</td>" +
          '<td class="cell-num">' + D.fmtNum(row.monthly) + " kWh</td>" +
          '<td class="cell-num">' + D.fmtINR(bill.total, 0) + "</td>" +
          "</tr>";
      }).join("");
    }

    CH.line($("cPred7"), {
      labels: forecast.labels,
      series: [
        { name: "Random Forest", data: forecast.rf, color: CH.PALETTE.teal, fill: true },
        { name: "Linear Regression", data: forecast.lr, color: CH.PALETTE.primary }
      ],
      yFormat: function (v) { return D.fmtNum(v, 0) + " kWh"; }
    });

    state.data.predictions.unshift({
      at: new Date().toISOString(),
      day: features.day_of_week,
      temperature: temp,
      humidity: hum,
      lr: lrNext,
      rf: rfNext,
      lrMonthly: D.round2(lrMonthly),
      rfMonthly: D.round2(rfMonthly),
      monthly: D.round2(bestMonthly),
      model: state.model.best_model,
      bill: bestBill.total,
      tariff: tariff
    });
    state.data.predictions = state.data.predictions.slice(0, 50);
    A.saveUserData(state.data);
    state.lastPrediction = { lrNext: lrNext, rfNext: rfNext, bestMonthly: bestMonthly };
    renderPredictionHistory();
    renderPredBillStrip();
    toast("Forecast ready — " + state.model.best_model + " next day " + D.fmtNum(bestNext) + " kWh. Bill on the Pay Bill page is now " + D.fmtINR(bestBill.total, 0) + ".", "success");
  }

  function renderPredictionHistory() {
    var body = $("predHistBody");
    if (!body) return;
    var list = state.data.predictions;
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="7" class="table-empty">No predictions yet — run a forecast above.</td></tr>';
      return;
    }
    body.innerHTML = list.map(function (p) {
      var when = new Date(p.at);
      return "<tr>" +
        "<td>" + esc(when.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })) + "</td>" +
        "<td>" + esc(p.day) + "</td>" +
        '<td class="cell-num">' + D.fmtNum(p.temperature, 1) + "° / " + D.fmtNum(p.humidity, 0) + "%</td>" +
        '<td class="cell-num">' + D.fmtNum(p.lr) + "</td>" +
        '<td class="cell-num strong">' + D.fmtNum(p.rf) + "</td>" +
        '<td class="cell-num">' + D.fmtNum(p.rfMonthly) + "</td>" +
        '<td class="cell-num">' + D.fmtINR(p.bill, 0) + "</td>" +
        "</tr>";
    }).join("");
  }

  /* The forecast is what the Pay Bill page charges, so show its amount here. */
  function renderPredBillStrip() {
    var strip = $("predBillStrip");
    if (!strip) return;
    var latest = state.data.predictions[0];
    var units = latest ? (latest.monthly || latest.rfMonthly) : 0;
    if (!units) {
      strip.innerHTML = '<div class="kpi-meta">Run a forecast to set the amount charged on the Pay Bill page.</div>';
      return;
    }
    var bill = D.billBreakdown(units, tariffKey());
    strip.innerHTML =
      '<div><div class="kpi-label">Bill for this forecast</div>' +
      '<div class="pred-bill-value">' + D.fmtINR(bill.total, 0) +
      ' <span class="kpi-meta">' + D.fmtNum(units, 0) + " kWh · " + esc(D.TARIFFS[tariffKey()].label) +
      " · " + esc(latest.model || "Random Forest") + "</span></div></div>" +
      '<button class="btn btn-primary btn-sm" type="button" data-pay-action="pay-forecast">Pay this bill</button>';
  }

  function renderPrediction() {
    prefillPredictionForm();
    renderPredictionHistory();
    renderPredBillStrip();
    if (!state.data.predictions.length && !state.lastPrediction) {
      var cards = $("predCards");
      if (cards) {
        cards.innerHTML = '<div class="stat-tile"><div class="kpi-label">Awaiting forecast</div>' +
          '<div class="stat-value">Run a prediction</div>' +
          '<div class="stat-note">Set the parameters and hit the button</div></div>';
      }
      var body = $("predCompBody");
      if (body) body.innerHTML = '<tr><td colspan="5" class="table-empty">No forecast yet.</td></tr>';
    }
  }

  /* --------------------------------------------------------------- dataset */
  function renderDataset() {
    var host = $("dsStatsCards");
    if (host && state.model) {
      var features = Object.keys(state.model.featureImportance || {}).length + 1;
      host.innerHTML = [
        { label: "Active records", value: D.fmtInt(state.rows.length), meta: state.datasetKind === "sample" ? "Embedded sample" : "Uploaded CSV" },
        { label: "Features", value: features + " + target", meta: "7 inputs · actual_consumption" },
        { label: "Train / test split", value: state.model.split.train + " / " + state.model.split.test, meta: "Chronological 80/20" },
        { label: "Dataset source", value: state.datasetKind === "sample" ? "Sample" : "Uploaded", meta: state.datasetLabel }
      ].map(function (k) {
        return '<div class="kpi"><div class="kpi-label">' + esc(k.label) + "</div>" +
          '<div class="kpi-val cyan">' + esc(k.value) + "</div>" +
          '<div class="kpi-meta">' + esc(k.meta) + "</div></div>";
      }).join("");
    }

    var table = $("dsPreviewTable");
    if (!table) return;
    var cols = [
      { key: "date", label: "Date" },
      { key: "day_of_week", label: "Day" },
      { key: "temperature", label: "Temp (°C)" },
      { key: "humidity", label: "Humidity (%)" },
      { key: "occupants", label: "Occupants" },
      { key: "usage_hours", label: "Hours" },
      { key: "previous_consumption", label: "Prev (kWh)" },
      { key: "historical_usage", label: "7d avg (kWh)" },
      { key: "actual_consumption", label: "Actual (kWh)" }
    ];
    var head = "<thead><tr>" + cols.map(function (c) { return "<th scope=\"col\">" + esc(c.label) + "</th>"; }).join("") + "</tr></thead>";
    var rows = state.rows.slice(0, 15).map(function (r) {
      return "<tr>" + cols.map(function (c) {
        var v = r[c.key];
        if (typeof v === "number") return '<td class="cell-num">' + D.fmtNum(v, c.key === "occupants" ? 0 : 2) + "</td>";
        return "<td>" + esc(v == null ? "—" : v) + "</td>";
      }).join("") + "</tr>";
    }).join("");
    table.innerHTML = head + "<tbody>" + rows + "</tbody>";
  }

  function handleCsvUpload(file) {
    if (!file) return;
    var report = $("csvUploadReport");

    /* a multi-megabyte file would stall the tab before it is ever parsed */
    if (file.size > 8 * 1024 * 1024) {
      if (report) {
        report.className = "notice is-error";
        report.textContent = "That file is " + (file.size / (1024 * 1024)).toFixed(1) + " MB. Upload a CSV under 8 MB.";
      }
      return toast("That CSV is too large (limit 8 MB).", "error");
    }

    var reader = new FileReader();

    reader.onload = function () {
      var parsed = D.parseCsv(reader.result);
      if (!parsed || parsed.error) {
        if (report) {
          report.className = "notice is-error";
          report.textContent = parsed && parsed.error ? parsed.error : "That file could not be parsed as CSV.";
        }
        toast("CSV import failed.", "error");
        return;
      }

      state.rows = parsed.rows;
      state.datasetLabel = file.name;
      state.datasetKind = "upload";
      ensureModel();
      updateBadges();

      if (report) {
        report.className = "notice is-ok";
        report.innerHTML = "<strong>Training complete.</strong> " + parsed.rows.length + " usable rows from <em>" +
          esc(file.name) + "</em>" + (parsed.skipped ? " · " + parsed.skipped + " incomplete rows skipped" : "") +
          (parsed.duplicatesRemoved ? " · " + parsed.duplicatesRemoved + " duplicates removed" : "") +
          " · train " + state.model.split.train + " / test " + state.model.split.test +
          " · RF R² " + state.model.metrics.random_forest.r2.toFixed(4) + ".";
      }
      refreshAll();
      toast("Retrained on " + parsed.rows.length + " rows.", "success");
    };

    reader.onerror = function () {
      toast("Could not read that file.", "error");
    };
    reader.readAsText(file);
  }

  function restoreSample() {
    state.rows = loadSampleRows();
    state.datasetKind = "sample";
    state.datasetLabel = "Embedded sample dataset";
    ensureModel();
    var input = $("csvUploadInput");
    if (input) input.value = "";
    var report = $("csvUploadReport");
    if (report) {
      report.className = "notice is-ok";
      report.textContent = "Sample dataset restored — 365 daily records, both models retrained.";
    }
    prefillPredictionForm();
    refreshAll();
    toast("Sample dataset restored.", "success");
  }

  /* ------------------------------------------------------------ evaluation */
  function renderEvaluation() {
    if (!state.model) return;
    var lr = state.model.metrics.linear_regression;
    var rf = state.model.metrics.random_forest;
    var best = state.model.best_model;

    var cards = $("evalCards");
    if (cards) {
      var tile = function (title, metrics, badge) {
        return '<div class="card"><div class="card-head"><h3 class="card-title">' + esc(title) + "</h3>" +
          '<span class="badge ' + (badge ? "badge-green" : "badge-grey") + '">' + esc(badge || "comparison") + "</span></div>" +
          '<div class="grid g-2">' +
          "<div class=\"stat-tile\"><div class=\"kpi-label\">R²</div><div class=\"stat-value\">" + metrics.r2.toFixed(4) + "</div><div class=\"stat-note\">Coefficient of determination</div></div>" +
          "<div class=\"stat-tile\"><div class=\"kpi-label\">RMSE</div><div class=\"stat-value\">" + D.fmtNum(metrics.rmse) + "</div><div class=\"stat-note\">kWh error</div></div>" +
          "<div class=\"stat-tile\"><div class=\"kpi-label\">MAE</div><div class=\"stat-value\">" + D.fmtNum(metrics.mae) + "</div><div class=\"stat-note\">kWh error</div></div>" +
          "<div class=\"stat-tile\"><div class=\"kpi-label\">Accuracy</div><div class=\"stat-value\">" + D.fmtNum(metrics.accuracy_pct) + "%</div><div class=\"stat-note\">100 − MAPE</div></div>" +
          "</div></div>";
      };
      cards.innerHTML = tile("Linear Regression", lr, best === "Linear Regression" ? "Best model" : "") +
        tile("Random Forest", rf, best === "Random Forest" ? "Best model" : "");
    }

    var badge = $("evalSourceBadge");
    if (badge) {
      badge.textContent = state.datasetKind === "sample" ? "Embedded sample dataset" : "Uploaded dataset";
    }

    var table = $("evalTable");
    if (table) {
      var metricRows = [
        ["MAE (kWh)", D.fmtNum(lr.mae), D.fmtNum(rf.mae)],
        ["MSE (kWh²)", D.fmtNum(lr.mse), D.fmtNum(rf.mse)],
        ["RMSE (kWh)", D.fmtNum(lr.rmse), D.fmtNum(rf.rmse)],
        ["R² (test)", lr.r2.toFixed(4), rf.r2.toFixed(4)],
        ["R² (train)", (lr.train_r2 || 0).toFixed(4), (rf.train_r2 || 0).toFixed(4)],
        ["MAPE (%)", D.fmtNum(lr.mape_pct), D.fmtNum(rf.mape_pct)],
        ["Accuracy (%)", D.fmtNum(lr.accuracy_pct), D.fmtNum(rf.accuracy_pct)]
      ];
      table.innerHTML =
        "<thead><tr><th scope=\"col\">Metric</th><th scope=\"col\">Linear Regression</th><th scope=\"col\">Random Forest</th></tr></thead>" +
        "<tbody>" + metricRows.map(function (r) {
          return "<tr><td>" + esc(r[0]) + '</td><td class="cell-num">' + esc(r[1]) + '</td><td class="cell-num strong">' + esc(r[2]) + "</td></tr>";
        }).join("") + "</tbody>";
    }

    CH.bars($("cEvalErr"), {
      labels: ["MAE", "RMSE"],
      series: [
        { name: "Linear Regression", data: [lr.mae, lr.rmse], color: CH.PALETTE.primary },
        { name: "Random Forest", data: [rf.mae, rf.rmse], color: CH.PALETTE.teal }
      ],
      yFormat: function (v) { return D.fmtNum(v, 1); }
    });

    var importance = state.model.featureImportance || {};
    var labels = Object.keys(importance).map(function (k) {
      var match = D.FEATURES.filter(function (f) { return f.key === k; })[0];
      return match ? match.label : k;
    });
    var values = Object.keys(importance).map(function (k) { return D.round2(importance[k]); });

    CH.bars($("cEvalImp"), {
      labels: labels,
      series: [{ name: "Importance", data: values, color: CH.PALETTE.violet }],
      horizontal: true,
      yFormat: function (v) { return D.fmtNum(v, 1) + "%"; }
    });

    var test = state.model.testRows;
    CH.line($("cEvalSeries"), {
      labels: test.map(function (r) { return r.date ? D.shortDate(r.date) : ""; }),
      series: [
        { name: "Actual", data: test.map(function (r) { return r.actual; }), color: CH.PALETTE.slate, fill: true },
        { name: "Random Forest", data: test.map(function (r) { return r.rf; }), color: CH.PALETTE.teal },
        { name: "Linear Regression", data: test.map(function (r) { return r.lr; }), color: CH.PALETTE.primary, dashed: true }
      ],
      yFormat: function (v) { return D.fmtNum(v, 0); }
    });
  }

  /* ------------------------------------------------------------- analytics */
  function renderAnalytics() {
    var rows = sortedRows();
    var last30 = rows.slice(-30);
    CH.line($("cAnaDaily"), {
      labels: last30.map(function (r) { return D.shortDate(r.date); }),
      series: [{ name: "Daily kWh", data: last30.map(function (r) { return r.actual_consumption; }), color: CH.PALETTE.primary, fill: true }],
      yFormat: function (v) { return D.fmtNum(v, 0); }
    });

    var weeks = weeklyTotals(rows, 12);
    CH.bars($("cAnaWeekly"), {
      labels: weeks.map(function (w) { return w.label; }),
      series: [{ name: "Weekly kWh", data: weeks.map(function (w) { return D.round2(w.value); }), color: CH.PALETTE.teal }],
      yFormat: function (v) { return D.fmtNum(v, 0); }
    });

    var months = monthlyTotals(rows, 12);
    CH.bars($("cAnaMonthly"), {
      labels: months.map(function (m) { return m.label; }),
      series: [{ name: "Monthly kWh", data: months.map(function (m) { return D.round2(m.value); }), color: CH.PALETTE.violet }],
      yFormat: function (v) { return D.fmtNum(v, 0); }
    });

    CH.bars($("cAnaBills"), {
      labels: months.map(function (m) { return m.label; }),
      series: [{
        name: "Estimated bill",
        data: months.map(function (m) { return D.billBreakdown(m.value, tariffKey()).total; }),
        color: CH.PALETTE.amber
      }],
      yFormat: function (v) { return "₹" + D.fmtNum(v, 0); }
    });
  }

  /* ------------------------------------------------------------ calculator */
  function renderCalculator() {
    var units = num("calcUnits", 420);
    var key = ($("calcTariff") && $("calcTariff").value) || tariffKey();
    var result = D.billBreakdown(Math.max(0, units), key);
    var host = $("calcResultCard");
    if (!host) return;

    host.innerHTML =
      '<div class="card-head"><h3 class="card-title">Bill breakdown</h3><span class="badge">' + esc(result.tariff.label) + "</span></div>" +
      result.lines.map(function (line) {
        return '<div class="calc-row"><span>' + esc(line.label) + " · " + D.fmtNum(line.units, 0) +
          " kWh × ₹" + D.fmtNum(line.rate, 2) + "</span><span>" + D.fmtINR(line.cost) + "</span></div>";
      }).join("") +
      '<div class="calc-row"><span>Fixed charge</span><span>' + D.fmtINR(result.fixed, 0) + "</span></div>" +
      '<div class="calc-row"><span>Electricity duty (' + result.tariff.taxPct + "%)</span><span>" + D.fmtINR(result.duty) + "</span></div>" +
      '<div class="calc-total"><div><div class="kpi-label">Estimated monthly bill</div>' +
      '<strong>' + D.fmtINR(result.total, 0) + "</strong></div>" +
      '<div class="kpi-meta">Avg ₹' + D.fmtNum(result.avgRate, 2) + " / kWh</div></div>" +
      '<p class="summary-note" style="margin-top:0.8rem">Slabs and duty are illustrative, mirroring common Indian LT tariff structures — adjust them in <code>js/data.js → TARIFFS</code>.</p>';
  }

  function applyApplianceEstimate() {
    var ac = num("apAc", 0), led = num("apLed", 0), fan = num("apFan", 0), base = num("apBase", 0);
    /* kWh/day: AC hours × 1.5 kW, lights × 12 W × 6 h, fans × 55 W × 10 h */
    var daily = ac * 1.5 + led * 0.012 * 6 + fan * 0.055 * 10 + base;
    var monthly = D.round2(daily * 30);
    var unitsInput = $("calcUnits");
    if (unitsInput) unitsInput.value = Math.round(monthly);
    renderCalculator();
    toast("Appliance load ≈ " + D.fmtNum(daily) + " kWh/day → " + D.fmtInt(monthly) + " kWh/month.", "success");
  }

  /* ---------------------------------------------------------------- payment */
  var payState = {
    method: "fam", step: "idle", attempt: null, message: "", link: "", qrRef: null,
    period: "monthly", day: isoDay()
  };

  function isoDay(date) {
    var d = date || new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  /* One transaction reference per bill, reused by the payment request and the
     receipt so both describe the same payment. */
  function qrRef() {
    if (!payState.qrRef) payState.qrRef = window.VP.payment.newTxnRef();
    return payState.qrRef;
  }

  /* Switching between the monthly bill and a single day starts a new payment
     reference, so the amount in the QR always matches this bill. */
  function setPayPeriod(period, day) {
    if (period) payState.period = period;
    if (day) payState.day = day;
    payState.qrRef = null;
    payState.link = "";
    payState.step = "idle";
    payState.message = "";
    renderPayment();
  }

  function consumerNumber() {
    if (state.user && state.user.consumerNumber) return state.user.consumerNumber;
    var digits = String((state.user && state.user.id) || "").replace(/\D/g, "").slice(-9);
    return "TN" + digits.padStart(9, "0");
  }

  /* What the bill is priced on, most personal source first:
     the newest forecast, then the consumer's own meter readings,
     and only then the sample dataset average. */
  function billBasis() {
    var preds = (state.data.predictions || []).slice().sort(function (a, b) {
      return new Date(b.at) - new Date(a.at);
    });
    for (var i = 0; i < preds.length; i++) {
      var p = preds[i];
      var units = p.monthly || p.rfMonthly || (p.lr ? p.lr * 30 : 0);
      if (units > 0) {
        return {
          kind: "prediction",
          units: units,
          label: "Latest forecast",
          note: (p.model || "Random Forest") + " · " +
            new Date(p.at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
        };
      }
    }

    var readings = (state.data.readings || []).slice().sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
    });
    if (readings.length) {
      var window30 = readings.slice(-30);
      return {
        kind: "monitoring",
        units: mean(window30.map(function (r) { return r.kwh; })) * 30,
        label: "Monitored meters",
        note: window30.length + (window30.length === 1 ? " reading" : " readings") +
          " · last " + D.shortDate(window30[window30.length - 1].date)
      };
    }

    return {
      kind: "dataset",
      units: datasetSummary().monthlyUnits,
      label: "Sample dataset",
      note: "Average of the last 30 days — monitor a meter or run a forecast to price your own usage"
    };
  }

  /* One day's usage for a chosen date: the meter reading logged for that date
     when there is one, otherwise the recent daily average. */
  function dailyUsage(dateStr) {
    var logged = (state.data.readings || []).filter(function (r) { return r.date === dateStr; });
    if (logged.length) {
      var kwh = logged[logged.length - 1].kwh;
      if (kwh > 0) {
        return { units: kwh, label: "Meter reading", note: "Your logged usage for " + D.shortDate(dateStr) };
      }
    }

    var last7 = (state.data.readings || []).slice(-7).map(function (r) { return r.kwh; });
    if (last7.length) {
      return {
        units: mean(last7),
        label: "Recent average",
        note: "Mean of your last " + last7.length + (last7.length === 1 ? " reading" : " readings") +
          " — log a reading for " + D.shortDate(dateStr) + " to use the exact day"
      };
    }

    var units = datasetSummary().avgDaily;
    if (!units) units = billBasis().units / 30;
    return {
      units: units,
      label: "Sample dataset",
      note: "Recent daily average — log a meter reading to price your own day"
    };
  }

  function paymentBill() {
    var now = new Date();

    if (payState.period === "daily") {
      var day = payState.day || isoDay(now);
      var usage = dailyUsage(day);
      var slab = D.billBreakdown(usage.units, tariffKey());
      /* the fixed charge is monthly, so a single day carries energy + duty only */
      var dayEnergy = slab.energy;
      var dayDuty = slab.duty;
      return {
        mode: "daily",
        day: day,
        units: usage.units,
        basis: { kind: "daily", label: usage.label, note: usage.note },
        bill: {
          tariff: slab.tariff,
          lines: slab.lines,
          energy: dayEnergy,
          fixed: 0,
          duty: dayDuty,
          total: D.round2(dayEnergy + dayDuty),
          units: slab.units,
          avgRate: slab.units > 0 ? D.round2((dayEnergy + dayDuty) / slab.units) : 0
        },
        period: D.shortDate(day) + " · daily usage",
        dueDate: D.shortDate(day)
      };
    }

    var basis = billBasis();
    var bill = D.billBreakdown(basis.units, tariffKey());
    var wrap = now.getMonth() === 11;
    return {
      mode: "monthly",
      units: basis.units,
      basis: basis,
      bill: bill,
      period: D.MONTH_SHORT[now.getMonth()] + " " + now.getFullYear(),
      dueDate: "5 " + D.MONTH_SHORT[wrap ? 0 : now.getMonth() + 1] + " " + (wrap ? now.getFullYear() + 1 : now.getFullYear())
    };
  }

  function payBadge(status) {
    if (status === "verified") return '<span class="badge badge-green">Verified</span>';
    if (status === "pending") return '<span class="badge badge-yellow">Pending</span>';
    if (status === "failed") return '<span class="badge badge-red">Failed</span>';
    if (status === "cancelled") return '<span class="badge badge-grey">Cancelled</span>';
    return '<span class="badge badge-grey">Initiated</span>';
  }

  function paySteps(active) {
    var steps = ["Choose app", "Pay in UPI app", "Bill copy"];
    return '<ol class="pay-steps">' + steps.map(function (s, i) {
      return '<li data-step="' + (i + 1) + '"' + (i < active ? ' class="is-done"' : "") + ">" + esc(s) + "</li>";
    }).join("") + "</ol>";
  }

  function payStatusHTML(bill, app) {
    var amount = D.fmtINR(bill.bill.total, 0);
    var attempt = payState.attempt;

    if (payState.step === "awaiting") {
      return '<div class="notice">' +
        "<div><strong>Waiting for approval in " + esc(app.name) + ".</strong>" +
        "<p>Approve " + amount + " in the UPI app. When the app sends you back to this page, the bill copy is generated automatically — there is nothing to type. If the app did not open, copy the link and pay from your phone.</p></div>" +
        '<div class="pay-link">' + esc(payState.link || "") + "</div>" +
        '<div class="row-actions">' +
        '<button class="btn btn-outline btn-sm" type="button" data-pay-action="open">Open the app again</button>' +
        "</div>" + paySteps(1) + "</div>";
    }
    if (payState.step === "verified" && attempt) {
      return '<div class="notice is-ok">' +
        "<div><strong>Payment verified.</strong><p>Receipt " + esc(attempt.receiptNo || "—") + " for " +
        D.fmtINR(attempt.amount, 0) + " issued on " + esc(new Date(attempt.verifiedAt).toLocaleString("en-IN")) + ".</p></div>" +
        '<div class="row-actions"><button class="btn btn-primary btn-sm" type="button" data-pay-action="view">View bill copy</button></div>' +
        paySteps(3) + "</div>";
    }
    if (payState.step === "pending" && attempt) {
      return '<div class="notice is-warn">' +
        "<div><strong>Bill copy generated — awaiting confirmation.</strong><p>" +
        esc(payState.message || "The payee confirms the credit in the wallet before the bill is settled.") + "</p></div>" +
        '<div class="row-actions"><button class="btn btn-primary btn-sm" type="button" data-pay-action="view">View bill copy</button></div>' +
        paySteps(2) + "</div>";
    }
    if (payState.step === "failed") {
      return '<div class="notice is-error">' +
        "<div><strong>Payment not completed.</strong><p>" + esc(payState.message || "The UPI app did not return here with a payment.") + "</p></div>" +
        '<div class="row-actions"><button class="btn btn-outline btn-sm" type="button" data-pay-action="retry">Try again</button></div>' +
        paySteps(1) + "</div>";
    }
    return '<div class="notice"><p>Pay in two steps: open the UPI app, approve the payment, and come back — the bill copy is generated the moment you return.</p>' + paySteps(0) + "</div>";
  }

  function renderPayment() {
    if (!state.user) return;
    var P = window.VP.payment;
    if (!P) return;
    var bill = paymentBill();
    var app = P.appById(payState.method);

    /* the UPI app sent the payer back here — issue the bill copy now */
    var returnedTxn = paymentReturnRef();
    if (returnedTxn && payState.returnHandled !== returnedTxn) {
      payState.returnHandled = returnedTxn;
      clearPaymentReturn();
      completeReturnedPayment(returnedTxn);
      /* fall through: even an unknown reference must leave the panel drawn */
    }

    var modeBadge = $("payModeBadge");
    if (modeBadge) {
      modeBadge.textContent = "FamPay UPI · " + P.CONFIG.payeeName;
      modeBadge.className = "badge badge-green";
    }

    var modeGroup = $("payMode");
    if (modeGroup) {
      Array.prototype.forEach.call(modeGroup.querySelectorAll("[data-paymode]"), function (btn) {
        btn.classList.toggle("is-active", btn.getAttribute("data-paymode") === payState.period);
      });
    }
    var dayField = $("payDayField");
    if (dayField) dayField.classList.toggle("hidden", payState.period !== "daily");
    var dayInput = $("payDay");
    if (dayInput) {
      if (dayInput.value !== payState.day) dayInput.value = payState.day;
      dayInput.max = isoDay();
    }

    var summary = $("payBillSummary");
    if (summary) {
      var kv = function (label, value) {
        return '<div class="summary-cell"><dt>' + esc(label) + "</dt><dd>" + esc(value) + "</dd></div>";
      };
      summary.innerHTML =
        '<div class="pay-amount">' +
        '<div class="kpi-label">' + (bill.mode === "daily" ? "Amount for this day" : "Amount payable") + "</div>" +
        '<div class="pay-amount-value">' + D.fmtINR(bill.bill.total, 2) + "</div>" +
        '<div class="kpi-meta">' + D.fmtNum(bill.units, bill.mode === "daily" ? 1 : 0) + " kWh" +
        (bill.mode === "daily"
          ? " on " + esc(D.shortDate(bill.day)) + " · energy + duty"
          : " · " + esc(bill.period) + " · due " + esc(bill.dueDate)) + "</div>" +
        "</div>" +
        '<div class="summary-grid">' +
        kv("Consumer", state.user.name) +
        kv("Consumer number", consumerNumber()) +
        kv("Tariff", D.TARIFFS[tariffKey()].label) +
        kv("Energy / fixed / duty", D.fmtINR(bill.bill.energy, 0) + " / " + D.fmtINR(bill.bill.fixed, 0) + " / " + D.fmtINR(bill.bill.duty, 0)) +
        "</div>" +
        '<p class="pay-basis" id="payBasis">Units ' + D.fmtNum(bill.units, bill.mode === "daily" ? 1 : 0) + " kWh from <strong>" +
        esc(bill.basis.label) + "</strong> — " + esc(bill.basis.note) +
        (bill.mode === "daily" || bill.basis.kind === "prediction" ? "" : ' <button class="btn-link" type="button" data-pay-action="forecast">Run a forecast</button>') +
        "</p>";
    }

    var appsHost = $("payApps");
    if (appsHost) {
      appsHost.innerHTML = P.APPS.map(function (a) {
        var selected = a.id === payState.method;
        return '<button type="button" class="pay-app' + (selected ? " is-selected" : "") + '" role="radio" aria-checked="' +
          selected + '" data-app="' + esc(a.id) + '">' +
          '<span class="pay-icon" style="background:' + esc(a.tint) + '" aria-hidden="true">' + esc(a.icon) + "</span>" +
          "<span>" + esc(a.name) + "</span></button>";
      }).join("");
    }

    var start = $("payStartBtn");
    if (start) {
      start.textContent = bill.mode === "daily"
        ? "Pay " + D.fmtINR(bill.bill.total, 2) + " for " + D.shortDate(bill.day)
        : "Pay " + D.fmtINR(bill.bill.total, 0) + " with " + app.name;
      start.disabled = payState.step === "verifying";
    }

    var hint = $("payHint");
    if (hint) {
      hint.textContent = payState.step === "awaiting"
        ? "Approve the payment in " + app.name + "; the bill copy is generated when you come back to this page."
        : "Opens your UPI app with " + D.fmtINR(bill.bill.total, 2) + " to " + P.CONFIG.payeeName +
          " already filled in (" + P.CONFIG.payeeVpa + ").";
    }

    var qrCanvas = $("payQr");
    var qrBlock = $("payQrBlock");
    /* the QR quotes this bill's exact amount to the payee's wallet */
    var qrLink = P.buildUpiLink({
      amount: bill.bill.total,
      note: "TNEB " + (bill.mode === "daily" ? D.shortDate(bill.day) : bill.period) + " " + consumerNumber(),
      txnRef: qrRef(),
      returnUrl: location.origin + location.pathname + "?payment=return&txn=" + encodeURIComponent(qrRef())
    });
    if (qrCanvas && window.VP.qr) {
      try {
        window.VP.qr.draw(qrCanvas, qrLink, {
          ecLevel: "M", size: 232, quietZone: 4, dark: "#0f172a", light: "#ffffff"
        });
      } catch (err) {
        if (qrBlock) qrBlock.classList.add("hidden");
      }
    }
    var qrLinkHost = $("payQrLink");
    if (qrLinkHost) {
      qrLinkHost.textContent = "upi://pay?pa=" + P.CONFIG.payeeVpa + " · " + D.fmtINR(bill.bill.total, 2) +
        " · ref " + qrRef();
      qrLinkHost.title = qrLink;
    }
    var qrAmountHost = $("payQrAmount");
    if (qrAmountHost) qrAmountHost.textContent = D.fmtINR(bill.bill.total, 2);

    var statusHost = $("payStatus");
    if (statusHost) statusHost.innerHTML = payStatusHTML(bill, app);

    var payments = (state.data.payments || []).slice().sort(function (a, b) {
      return (b.createdAt || "") < (a.createdAt || "") ? -1 : 1;
    });
    var countBadge = $("payCountBadge");
    if (countBadge) countBadge.textContent = payments.length + (payments.length === 1 ? " payment" : " payments");

    var body = $("payTableBody");
    if (body) {
      if (!payments.length) {
        body.innerHTML = '<tr><td colspan="5" class="table-empty">No payments yet.</td></tr>';
      } else {
        body.innerHTML = payments.map(function (p) {
          var when = new Date(p.verifiedAt || p.createdAt);
          return "<tr>" +
            "<td>" + esc(when.toLocaleDateString("en-IN")) + "</td>" +
            '<td class="cell-num strong">' + D.fmtINR(p.amount, 0) + "</td>" +
            "<td>" + esc(p.appName || p.app || "—") + "</td>" +
            "<td>" + payBadge(p.status) + "</td>" +
            "<td>" + ((p.status === "verified" || p.status === "pending")
              ? '<button class="btn btn-ghost" type="button" data-receipt="' + esc(p.id) + '">View</button>'
              : '<span class="summary-note">—</span>') + "</td>" +
            "</tr>";
        }).join("");
      }
    }

    var note = $("payIntegrationNote");
    if (note) {
      note.className = "notice is-ok";
      note.innerHTML = "<strong>Amount locked in the QR.</strong> The code and the pay button carry " +
        "<code>" + esc(P.CONFIG.payeeVpa) + "</code> (" + esc(P.CONFIG.payeeName) + ") with this bill's amount, " +
        "a bill note and a transaction reference, so the payer approves exactly that figure. " +
        "A transfer to a personal wallet is only visible in that wallet, so a recorded UTR stays " +
        "<strong>awaiting confirmation</strong> and is never marked verified here.";
    }
  }

  function startPayment(options) {
    var P = window.VP.payment;
    var opts = options || {};
    if (!P) return;
    var bill = paymentBill();
    var app = P.appById(payState.method);

    /* an earlier attempt that never came back from the app is not a bill */
    (state.data.payments || []).forEach(function (p) {
      if (p.status === "initiated") {
        p.status = "cancelled";
        p.cancelledAt = new Date().toISOString();
      }
    });

    var attempt = {
      id: "pay_" + Date.now().toString(36) + Math.floor(Math.random() * 1000),
      /* the same reference the QR and the link already quote */
      txnRef: qrRef(),
      amount: D.round2(bill.bill.total),
      units: D.round2(bill.units),
      app: payState.method,
      appName: app.name,
      period: bill.period,
      consumerNumber: consumerNumber(),
      tariff: tariffKey(),
      breakdown: {
        energy: bill.bill.energy,
        fixed: bill.bill.fixed,
        duty: bill.bill.duty,
        lines: bill.bill.lines.map(function (l) {
          return { label: l.label, units: l.units, rate: l.rate, cost: l.cost };
        })
      },
      status: "initiated",
      mode: "upi",
      createdAt: new Date().toISOString(),
      utr: "",
      verifiedAt: null,
      receiptNo: null
    };

    state.data.payments = state.data.payments || [];
    state.data.payments.unshift(attempt);
    A.saveUserData(state.data);

    payState.attempt = attempt;
    payState.message = "";
    /* the QR and the pay button must quote the same UPI intent */
    payState.qrRef = attempt.txnRef;
    payState.link = P.buildUpiLink({
      amount: attempt.amount,
      note: "TNEB " + String(attempt.period).replace(" · daily usage", "") + " " + attempt.consumerNumber,
      txnRef: attempt.txnRef,
      returnUrl: location.origin + location.pathname + "?payment=return&txn=" + encodeURIComponent(attempt.txnRef)
    });

    payState.step = "awaiting";
    renderPayment();
    if (!P.openApp(payState.link)) {
      toast("A UPI app could not be launched here — scan the QR code or copy the link instead.", "error");
    }
  }

  /* ---------------------------------------------- returning from the UPI app */
  function paymentReturnRef() {
    try {
      var params = new URLSearchParams(location.search);
      return params.get("payment") === "return" ? (params.get("txn") || "") : "";
    } catch (e) {
      return "";
    }
  }

  function clearPaymentReturn() {
    try {
      var url = new URL(location.href);
      url.searchParams.delete("payment");
      url.searchParams.delete("txn");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    } catch (e) { /* the query string is only a cue here */ }
  }

  /* The UPI app hands control back here — through the `url=` parameter, or by
     bringing the tab to the front again. The bill copy is issued at that point,
     never before, and stays stamped as awaiting the payee's confirmation. */
  function completeReturnedPayment(txnRef) {
    var P = window.VP.payment;
    if (!P || !state.data) return;
    var attempt = payState.attempt;
    var payments = state.data.payments || [];
    if (txnRef) {
      for (var i = 0; i < payments.length; i++) {
        if (payments[i].txnRef === txnRef) { attempt = payments[i]; break; }
      }
    }
    if (!attempt) return;

    if (attempt.status !== "verified" && attempt.status !== "pending") {
      attempt.status = "pending";
      attempt.returnedAt = new Date().toISOString();
      attempt.receiptNo = attempt.receiptNo || P.receiptNumber(attempt);
      A.saveUserData(state.data);
    }

    payState.attempt = attempt;
    payState.step = "pending";
    payState.qrRef = null;
    payState.message = "Returned from " + (attempt.appName || "the UPI app") + ". Bill copy " +
      (attempt.receiptNo || "") + " generated — " + P.CONFIG.payeeName + " confirms the credit in " +
      P.CONFIG.payeeVpa + " before the bill is settled.";
    renderPayment();
    renderReceipt(attempt);
    toast("Back from the UPI app — bill copy generated.", "success");
  }

  function renderReceipt(attempt) {
    var P = window.VP.payment;
    var host = $("receiptSheet");
    if (!host || !attempt) return;
    host.innerHTML = P.receiptHTML(attempt, state.user, D.TARIFFS[attempt.tariff] || D.TARIFFS.domestic);
    var card = $("receiptCard");
    if (card) {
      card.classList.remove("hidden");
      if (typeof card.scrollIntoView === "function") {
        card.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  }

  function printReceipt() {
    var host = $("receiptSheet");
    if (!host || !host.innerHTML) return toast("Generate a receipt first.", "error");
    document.body.classList.add("receipt-print");
    window.print();
    setTimeout(function () { document.body.classList.remove("receipt-print"); }, 800);
  }

  function downloadReceipt() {
    var host = $("receiptSheet");
    if (!host || !host.innerHTML) return toast("Generate a receipt first.", "error");
    var doc = "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>VoltPredict bill copy</title>" +
      "<style>body{font-family:'Segoe UI',Arial,sans-serif;margin:0;padding:28px;color:#0f172a;background:#fff}" +
      ".receipt{max-width:760px;margin:0 auto;border:1px solid #cfdaea;border-radius:12px;padding:24px}" +
      ".receipt-head{display:flex;justify-content:space-between;border-bottom:2px solid #0f172a;padding-bottom:10px}" +
      ".receipt-brand{font-weight:800;font-size:17px}.receipt-sub{color:#475569;font-size:12px}" +
      ".receipt-stamp{border:2px solid #047857;color:#047857;border-radius:6px;padding:4px 10px;font-weight:800;font-size:12px;height:fit-content}" +
      ".receipt-demo{margin-top:10px;border:1px dashed #f59e0b;background:#fff7e8;color:#92400e;font-size:11px;font-weight:700;text-align:center;padding:5px;border-radius:6px}" +
      ".receipt-title{font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#64748b;margin:14px 0 6px}" +
      ".receipt-meta,.receipt-pay{display:grid;grid-template-columns:1fr 1fr;gap:3px 18px;font-size:12px}" +
      ".receipt-meta div,.receipt-pay div{display:flex;justify-content:space-between;border-bottom:1px dotted #e2e8f0;padding-bottom:3px}" +
      ".receipt-meta span:first-child,.receipt-pay span:first-child{color:#64748b}" +
      ".receipt-table{width:100%;border-collapse:collapse;margin:12px 0;font-size:12px}" +
      ".receipt-table th{background:#f1f5f9;text-align:left;padding:6px;border-bottom:1px solid #cbd5e1;font-size:10px;text-transform:uppercase}" +
      ".receipt-table td{padding:6px;border-bottom:1px solid #eef2f7}.receipt-table .r{text-align:right}" +
      ".receipt-table tr.total td{border-top:2px solid #0f172a;font-weight:800;font-size:14px}" +
      ".receipt-foot{margin-top:14px;border-top:1px dashed #cbd5e1;padding-top:10px;font-size:11px;color:#475569}" +
      ".receipt-sign{margin-top:6px;color:#94a3b8;font-size:10px}</style></head><body>" +
      host.innerHTML + "</body></html>";
    download("voltpredict-bill-copy.html", doc, "text/html;charset=utf-8");
    toast("Bill copy downloaded.", "success");
  }

  function copyUpiLink() {
    var P = window.VP.payment;
    var bill = paymentBill();
    var link = payState.link || P.buildUpiLink({
      amount: bill.bill.total,
      note: "TNEB " + (bill.mode === "daily" ? D.shortDate(bill.day) : bill.period) + " " + consumerNumber(),
      txnRef: qrRef(),
      returnUrl: location.origin + location.pathname + "?payment=return&txn=" + encodeURIComponent(qrRef())
    });
    var done = function () { toast("UPI link copied — it already carries this bill's amount.", "success"); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(done).catch(function () { toast("Copy failed: " + link, "error"); });
    } else {
      toast(link);
    }
  }

  /* --------------------------------------------------------- recommendations */
  function buildRecommendations() {
    var summary = datasetSummary();
    var bill = D.billBreakdown(summary.monthlyUnits, tariffKey());
    var recs = [];
    var acShare = D.APPLIANCES[0].pct;

    recs.push({
      severity: "high",
      title: "Trim air-conditioning load",
      body: "Cooling is about " + acShare + "% of the modelled appliance mix, and temperature is the strongest feature in the trained model. Raising the setpoint by 2 °C typically cuts cooling energy by 8–12% with no comfort loss.",
      saving: bill.total * 0.06
    });

    if (tariffKey() === "domestic" && summary.monthlyUnits > 200) {
      recs.push({
        severity: "high",
        title: "Stay inside the 200 kWh slab",
        body: "You project " + D.fmtInt(summary.monthlyUnits) + " kWh this month, which puts the top units into the ₹" +
          D.fmtNum(D.TARIFFS.domestic.slabs[3].rate, 2) + "/kWh slab. Shaving " +
          D.fmtInt(Math.max(1, summary.monthlyUnits - 195)) + " kWh keeps the whole bill in the cheaper band.",
        saving: bill.total * 0.09
      });
    }

    if (summary.peak) {
      var gapPct = summary.avgDaily > 0 ? ((summary.peak.actual_consumption - summary.avgDaily) / summary.avgDaily) * 100 : 0;
      recs.push({
        severity: gapPct > 25 ? "medium" : "low",
        title: "Investigate the peak day",
        body: "Peak usage was " + D.fmtNum(summary.peak.actual_consumption) + " kWh on " +
          D.shortDate(summary.peak.date) + " (" + summary.peak.day_of_week + "), " + D.fmtNum(gapPct, 0) +
          "% above the 30-day average. Check for long water-heater or AC runs on that weekday.",
        saving: bill.total * 0.02
      });
    }

    var dow = dowAverages(summary.rows.slice(-56));
    var weekend = dow.filter(function (d) { return d.day === "Saturday" || d.day === "Sunday"; });
    var weekday = dow.filter(function (d) { return d.day !== "Saturday" && d.day !== "Sunday"; });
    var weekendAvg = mean(weekend.map(function (d) { return d.value; }));
    var weekdayAvg = mean(weekday.map(function (d) { return d.value; }));
    if (weekdayAvg > 0 && weekendAvg > weekdayAvg * 1.05) {
      recs.push({
        severity: "low",
        title: "Weekend usage is higher",
        body: "Weekends average " + D.fmtNum(weekendAvg) + " kWh against " + D.fmtNum(weekdayAvg) +
          " kWh on weekdays (+" + D.fmtNum(((weekendAvg / weekdayAvg) - 1) * 100, 0) +
          "%). Schedule laundry and water heating for mornings to avoid stacking loads.",
        saving: bill.total * 0.015
      });
    }

    recs.push({
      severity: "medium",
      title: "Shift flexible loads off-peak",
      body: "Standby and refrigeration draw is steady around the clock. Moving dishwasher, washing machine and water heating to early morning or late night reduces peak demand charges and, on ToU tariffs, the energy rate.",
      saving: bill.total * 0.03
    });

    return recs;
  }

  function renderRecommendations() {
    var summary = datasetSummary();
    var recent = summary.rows.slice(-90);
    var values = recent.map(function (r) { return r.actual_consumption; });
    var threshold = mean(values) + 2 * stdDev(values);

    var list = $("recList");
    if (list) {
      var recs = buildRecommendations();
      list.innerHTML = '<div class="rec-list">' + recs.map(function (r) {
        return '<div class="rec-item ' + r.severity + '">' +
          '<div class="rec-head"><span class="rec-title">' + esc(r.title) + "</span>" +
          '<span class="badge ' + (r.severity === "high" ? "badge-red" : r.severity === "medium" ? "badge-yellow" : "badge-green") + '">' + esc(r.severity) + "</span></div>" +
          '<p class="rec-body">' + esc(r.body) + "</p>" +
          '<p class="rec-save">Potential saving ≈ ' + D.fmtINR(r.saving, 0) + " / month</p>" +
          "</div>";
      }).join("") + "</div>";
    }

    var badge = $("anomThreshBadge");
    if (badge) badge.textContent = "Above " + D.fmtNum(threshold) + " kWh";

    var table = $("anomTable");
    if (table) {
      var hits = recent.filter(function (r) { return r.actual_consumption > threshold; })
        .sort(function (a, b) { return b.actual_consumption - a.actual_consumption; });

      table.innerHTML =
        "<thead><tr><th scope=\"col\">Date</th><th scope=\"col\">Day</th><th scope=\"col\">Usage</th><th scope=\"col\">Over threshold</th></tr></thead>" +
        "<tbody>" + (hits.length ? hits.map(function (r) {
          return "<tr><td>" + esc(D.shortDate(r.date)) + "</td><td>" + esc(r.day_of_week) + "</td>" +
            '<td class="cell-num strong">' + D.fmtNum(r.actual_consumption) + " kWh</td>" +
            '<td class="cell-num">+' + D.fmtNum(r.actual_consumption - threshold) + " kWh</td></tr>";
        }).join("") : '<tr><td colspan="4" class="table-empty">No anomalies in the last 90 days.</td></tr>') +
        "</tbody>";
    }
  }

  /* --------------------------------------------------------------- reports */
  function renderReports() {
    var host = $("execSummary");
    if (!host || !state.model) return;

    var summary = datasetSummary();
    var bill = D.billBreakdown(summary.monthlyUnits, tariffKey());
    var rf = state.model.metrics.random_forest;
    var lr = state.model.metrics.linear_regression;
    var recs = buildRecommendations().slice(0, 3);
    var rawReport = D.REFERENCE;

    host.innerHTML =
      '<div class="summary-block">' +
      "<h4>Account</h4>" +
      '<div class="summary-grid">' +
      '<div class="summary-cell"><dt>Consumer</dt><dd>' + esc(state.user.name) + "</dd></div>" +
      '<div class="summary-cell"><dt>City</dt><dd>' + esc(state.user.city) + "</dd></div>" +
      '<div class="summary-cell"><dt>Tariff</dt><dd>' + esc(D.TARIFFS[tariffKey()].label) + "</dd></div>" +
      '<div class="summary-cell"><dt>Logged readings</dt><dd>' + state.data.readings.length + "</dd></div>" +
      "</div></div>" +

      '<div class="summary-block"><h4>Consumption</h4>' +
      '<div class="summary-grid">' +
      '<div class="summary-cell"><dt>Average daily</dt><dd>' + D.fmtNum(summary.avgDaily) + " kWh</dd></div>" +
      '<div class="summary-cell"><dt>Monthly projection</dt><dd>' + D.fmtInt(summary.monthlyUnits) + " kWh</dd></div>" +
      '<div class="summary-cell"><dt>Estimated bill</dt><dd>' + D.fmtINR(bill.total, 0) + "</dd></div>" +
      '<div class="summary-cell"><dt>Dataset total</dt><dd>' + D.fmtNum(summary.total, 0) + " kWh</dd></div>" +
      "</div></div>" +

      '<div class="summary-block"><h4>Models</h4>' +
      '<div class="summary-grid">' +
      '<div class="summary-cell"><dt>Random Forest R²</dt><dd>' + rf.r2.toFixed(4) + "</dd></div>" +
      '<div class="summary-cell"><dt>Random Forest RMSE</dt><dd>' + D.fmtNum(rf.rmse) + " kWh</dd></div>" +
      '<div class="summary-cell"><dt>Linear Regression R²</dt><dd>' + lr.r2.toFixed(4) + "</dd></div>" +
      '<div class="summary-cell"><dt>Selected model</dt><dd>' + esc(state.model.best_model) + "</dd></div>" +
      "</div>" +
      '<p class="summary-note" style="margin-top:0.7rem">Reference training run (' + esc(rawReport.trained_at) + ", " +
      esc(rawReport.dataset_name) + "): LR R² " + rawReport.models.linear_regression.r2 + " · RF R² " +
      rawReport.models.random_forest.r2 + ". Live figures above come from the model retrained in this browser.</p>" +
      "</div>" +

      '<div class="summary-block"><h4>Priority actions</h4><ul class="plain">' +
      recs.map(function (r) { return "<li>" + esc(r.title) + " — potential " + D.fmtINR(r.saving, 0) + "/month</li>"; }).join("") +
      "</ul></div>";
  }

  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime || "text/csv;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  /* --------------------------------------------------------------- profile */
  function renderProfile() {
    if (!state.user) return;
    var set = function (id, value) { var n = $(id); if (n) n.value = value == null ? "" : value; };
    set("prof_name", state.user.name);
    set("prof_email", state.user.email);
    set("prof_city", state.user.city);
    set("prof_occ", state.user.occupants);
    set("prof_tariff", state.user.tariff);

    var panel = $("accountPanel");
    if (!panel) return;
    var created = state.user.createdAt ? new Date(state.user.createdAt) : null;
    var last = state.user.lastLoginAt ? new Date(state.user.lastLoginAt) : null;

    panel.innerHTML =
      '<div class="meta-list">' +
      "<div><span>Email</span><span>" + esc(state.user.email) + "</span></div>" +
      "<div><span>Member since</span><span>" + (created ? created.toLocaleDateString("en-IN") : "—") + "</span></div>" +
      "<div><span>Last sign-in</span><span>" + (last ? last.toLocaleString("en-IN") : "—") + "</span></div>" +
      "<div><span>Accounts on this browser</span><span>" + A.countUsers() + "</span></div>" +
      "<div><span>Meter readings</span><span>" + state.data.readings.length + "</span></div>" +
      "<div><span>Saved predictions</span><span>" + state.data.predictions.length + "</span></div>" +
      "</div>" +
      '<p class="summary-note" style="margin-top:0.9rem">Your data is private to this account: readings and predictions are stored under a key derived from your account id, and your password is kept as a PBKDF2 hash — never in plain text.</p>' +
      (A.isPersistent() ? "" : '<p class="notice is-warn" style="margin-top:0.8rem">This browser blocked local storage, so the account lives only for this tab session.</p>');
  }

  /* ------------------------------------------------------------ auth views */
  function switchAuthTab(which) {
    var login = $("loginForm"), register = $("registerForm");
    var tabLogin = $("tabLogin"), tabRegister = $("tabRegister");
    var isLogin = which === "login";
    if (login) login.classList.toggle("hidden", !isLogin);
    if (register) register.classList.toggle("hidden", isLogin);
    if (tabLogin) {
      tabLogin.classList.toggle("is-active", isLogin);
      tabLogin.setAttribute("aria-selected", String(isLogin));
    }
    if (tabRegister) {
      tabRegister.classList.toggle("is-active", !isLogin);
      tabRegister.setAttribute("aria-selected", String(!isLogin));
    }
    showMessage("");
  }

  function setBusy(form, busy) {
    if (!form) return;
    Array.prototype.forEach.call(form.querySelectorAll("button[type=submit]"), function (btn) {
      btn.disabled = busy;
      btn.style.opacity = busy ? "0.7" : "";
    });
  }

  async function enterApp(user) {
    state.user = user;
    var data = await A.getUserData();
    state.data = data || { readings: [], predictions: [], payments: [] };
    if (!Array.isArray(state.data.payments)) state.data.payments = [];
    if (!state.rows.length) {
      state.rows = loadSampleRows();
      state.datasetKind = "sample";
    }
    ensureModel();

    var authView = $("authView"), shell = $("appShell");
    if (authView) authView.classList.add("hidden");
    if (shell) shell.classList.remove("hidden");

    var dateInput = $("m_date");
    if (dateInput) {
      dateInput.max = D.todayIso();
      if (!dateInput.value) dateInput.value = D.todayIso();
    }
    var occInput = $("m_occ");
    if (occInput) occInput.value = user.occupants || 4;

    updateBadges();
    showSection("dashboard");
    renderReports();
    toast("Signed in as " + user.name + ".", "success");
  }

  function signOut() {
    A.logout();
    state.user = null;
    state.data = { readings: [], predictions: [], payments: [] };
    state.lastPrediction = null;
    payState = {
      method: "fam", step: "idle", attempt: null, message: "", link: "", qrRef: null,
      period: "monthly", day: isoDay()
    };
    var receiptCard = $("receiptCard"), receiptSheet = $("receiptSheet");
    if (receiptCard) receiptCard.classList.add("hidden");
    if (receiptSheet) receiptSheet.innerHTML = "";
    var shell = $("appShell"), authView = $("authView");
    if (shell) shell.classList.add("hidden");
    if (authView) authView.classList.remove("hidden");
    var pass = $("l_pass");
    if (pass) pass.value = "";
    switchAuthTab("login");
    showMessage("");
    renderStorageWarning();
    closeSidebar();
    document.title = "VoltPredict AI — Smart Electricity Consumption Prediction Using ML";
  }

  /* ---------------------------------------------------------------- sidebar */
  function openSidebar() {
    var sidebar = $("sidebar"), scrim = $("scrim"), btn = $("menuBtn");
    if (sidebar) sidebar.classList.add("is-open");
    if (scrim) scrim.hidden = false;
    if (btn) btn.setAttribute("aria-expanded", "true");
  }
  function closeSidebar() {
    var sidebar = $("sidebar"), scrim = $("scrim"), btn = $("menuBtn");
    if (sidebar) sidebar.classList.remove("is-open");
    if (scrim) scrim.hidden = true;
    if (btn) btn.setAttribute("aria-expanded", "false");
  }

  /* ------------------------------------------------------------------ wiring */
  function wire() {
    on($("tabLogin"), "click", function () { switchAuthTab("login"); });
    on($("tabRegister"), "click", function () { switchAuthTab("register"); });

    on($("loginForm"), "submit", function (evt) {
      evt.preventDefault();
      showMessage("");
      var email = $("l_email").value.trim();
      var password = $("l_pass").value;
      if (!email || !password) return showMessage("Enter your email and password.");
      setBusy(evt.target, true);
      A.login(email, password)
        .then(function (user) { enterApp(user); if (paymentReturnRef()) showSection("payment"); })
        .catch(function (err) { showMessage(err.message); })
        .then(function () { setBusy(evt.target, false); });
    });

    on($("registerForm"), "submit", function (evt) {
      evt.preventDefault();
      showMessage("");
      setBusy(evt.target, true);
      A.register({
        name: $("r_name").value,
        email: $("r_email").value,
        city: $("r_city").value,
        occupants: $("r_occ").value,
        tariff: $("r_tariff").value,
        password: $("r_pass").value
      })
        .then(function (user) {
          evt.target.reset();
          enterApp(user);
          toast("Account created — welcome, " + user.name + ".", "success");
        })
        .catch(function (err) { showMessage(err.message); })
        .then(function () { setBusy(evt.target, false); });
    });

    on($("quickDemoBtn"), "click", function () {
      showMessage("");
      A.loginDemo()
        .then(function (user) { enterApp(user); if (paymentReturnRef()) showSection("payment"); })
        .catch(function (err) { showMessage(err.message); });
    });

    on($("logoutBtn"), "click", signOut);

    Array.prototype.forEach.call(document.querySelectorAll(".nav-btn[data-sec]"), function (btn) {
      btn.addEventListener("click", function () { showSection(btn.getAttribute("data-sec")); });
    });

    on($("menuBtn"), "click", function () {
      var sidebar = $("sidebar");
      if (sidebar && sidebar.classList.contains("is-open")) closeSidebar();
      else openSidebar();
    });
    on($("scrim"), "click", closeSidebar);
    document.addEventListener("keydown", function (evt) {
      if (evt.key === "Escape") closeSidebar();
    });

    Array.prototype.forEach.call(document.querySelectorAll("[data-trend]"), function (btn) {
      btn.addEventListener("click", function () {
        state.trend = btn.getAttribute("data-trend");
        Array.prototype.forEach.call(document.querySelectorAll("[data-trend]"), function (b) {
          b.classList.toggle("is-active", b === btn);
        });
        renderDashboard();
      });
    });

    on($("monForm"), "submit", addReading);
    on($("monFilter"), "input", renderMonitoring);
    on($("monTableBody"), "click", function (evt) {
      var btn = evt.target.closest("[data-del]");
      if (btn) deleteReading(btn.getAttribute("data-del"));
    });

    on($("predForm"), "submit", runPrediction);
    on($("clearPredHist"), "click", function () {
      if (!state.data.predictions.length) return toast("There is no prediction history to clear.");
      state.data.predictions = [];
      A.saveUserData(state.data);
      renderPredictionHistory();
      toast("Prediction history cleared.", "success");
    });

    on($("csvUploadInput"), "change", function (evt) {
      handleCsvUpload(evt.target.files && evt.target.files[0]);
    });
    on($("restoreSampleBtn"), "click", restoreSample);

    on($("btnCalcBill"), "click", function () {
      renderCalculator();
      toast("Bill recalculated.", "success");
    });
    on($("calcUnits"), "input", renderCalculator);
    on($("calcTariff"), "change", renderCalculator);
    on($("btnEstApp"), "click", applyApplianceEstimate);

    /* ---- UPI payment ---- */
    on($("payApps"), "click", function (evt) {
      var btn = evt.target.closest("[data-app]");
      if (!btn) return;
      payState.method = btn.getAttribute("data-app");
      payState.link = "";
      renderPayment();
    });

    /* Monthly bill vs. paying one day's usage. */
    on($("payMode"), "click", function (evt) {
      var btn = evt.target.closest("[data-paymode]");
      if (!btn) return;
      var next = btn.getAttribute("data-paymode");
      if (next === payState.period) return;
      setPayPeriod(next);
    });

    on($("payDay"), "change", function () {
      var input = $("payDay");
      if (!input || !input.value) return;
      if (input.value > isoDay()) input.value = isoDay();
      setPayPeriod("daily", input.value);
    });

    on($("payStartBtn"), "click", function () { startPayment(); });
    on($("predBillStrip"), "click", function (evt) {
      if (!evt.target.closest("[data-pay-action='pay-forecast']")) return;
      showSection("payment");
    });
    on($("payCopyLink"), "click", copyUpiLink);
    on($("payStatus"), "click", function (evt) {
      var btn = evt.target.closest("[data-pay-action]");
      if (!btn) return;
      var action = btn.getAttribute("data-pay-action");
      if (action === "open" && payState.link) {
        window.VP.payment.openApp(payState.link);
      } else if (action === "retry") {
        payState.step = "idle";
        payState.message = "";
        payState.attempt = null;
        payState.qrRef = null;
        renderPayment();
      } else if (action === "forecast") {
        showSection("prediction");
      } else if (action === "view" && payState.attempt) {
        renderReceipt(payState.attempt);
      }
    });

    on($("payTableBody"), "click", function (evt) {
      var btn = evt.target.closest("[data-receipt]");
      if (!btn) return;
      var id = btn.getAttribute("data-receipt");
      var payment = (state.data.payments || []).filter(function (p) { return p.id === id; })[0];
      if (!payment) return;
      if (payment.status !== "verified" && payment.status !== "pending") {
        return toast("A bill copy is issued once a UPI reference is recorded.", "error");
      }
      payState.attempt = payment;
      renderReceipt(payment);
    });

    on($("receiptPrint"), "click", printReceipt);
    on($("receiptDownload"), "click", downloadReceipt);

    /* Coming back from the UPI app is the cue to issue the bill copy. */
    document.addEventListener("visibilitychange", function () {
      if (document.hidden || payState.step !== "awaiting" || state.section !== "payment") return;
      var txnRef = payState.attempt ? payState.attempt.txnRef : "";
      setTimeout(function () {
        if (payState.step === "awaiting") completeReturnedPayment(txnRef);
      }, 800);
    });

    on($("dlSampleCsv"), "click", function () {
      download("voltpredict-consumption.csv", D.rowsToCsv(state.rows));
      toast("Consumption CSV downloaded.", "success");
    });
    on($("dlPredCsv"), "click", function () {
      if (!state.data.predictions.length) return toast("Run a prediction first.", "error");
      var lines = ["timestamp,day,temperature,humidity,lr_next_day,rf_next_day,rf_monthly,bill_inr"];
      state.data.predictions.forEach(function (p) {
        lines.push([p.at, p.day, p.temperature, p.humidity, p.lr, p.rf, p.rfMonthly, p.bill].join(","));
      });
      download("voltpredict-predictions.csv", lines.join("\n"));
      toast("Prediction history downloaded.", "success");
    });
    on($("dlEvalCsv"), "click", function () {
      var m = state.model.metrics;
      var lines = ["model,mae,mse,rmse,r2,mape_pct,accuracy_pct"];
      ["linear_regression", "random_forest"].forEach(function (key) {
        var row = m[key];
        lines.push([key, row.mae, row.mse, row.rmse, row.r2, row.mape_pct, row.accuracy_pct].join(","));
      });
      download("voltpredict-model-metrics.csv", lines.join("\n"));
      toast("Model metrics downloaded.", "success");
    });
    on($("btnPrint"), "click", function () {
      showSection("reports");
      setTimeout(function () { window.print(); }, 120);
    });

    on($("profileForm"), "submit", function (evt) {
      evt.preventDefault();
      A.updateUser({
        name: $("prof_name").value,
        city: $("prof_city").value,
        occupants: $("prof_occ").value,
        tariff: $("prof_tariff").value
      })
        .then(function (user) {
          state.user = user;
          updateBadges();
          renderProfile();
          renderCalculator();
          toast("Preferences saved.", "success");
        })
        .catch(function (err) { toast(err.message, "error"); });
    });

    var resizeTimer = null;
    window.addEventListener("resize", function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (state.user) renderSection(state.section);
      }, 180);
    });
  }

  /* -------------------------------------------------------------------- boot */
  function boot() {
    wire();
    switchAuthTab("login");
    renderStorageWarning();

    A.ensureDemoAccount()
      .catch(function () { /* seeding is best-effort */ })
      .then(function () { return A.init(); })
      .then(function (user) {
        if (user) {
          enterApp(user);
          if (paymentReturnRef()) showSection("payment");
        }
        else {
          var authView = $("authView"), shell = $("appShell");
          if (authView) authView.classList.remove("hidden");
          if (shell) shell.classList.add("hidden");
        }
      })
      .catch(function (err) {
        showMessage("The app could not start: " + (err && err.message ? err.message : "unknown error"));
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
