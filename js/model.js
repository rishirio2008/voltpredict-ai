/* ==========================================================================
   js/model.js — the ML layer
   * publishedLinearRegression(): exact inference with the reference model's
     own scaler + coefficients (no approximation).
   * trainModels(): retrains Linear Regression (normal equations on
     standardized features) and a compact Random Forest (bagged regression
     trees) in the browser, and evaluates both on a chronological 80/20 split.
   ========================================================================== */
(function () {
  "use strict";
  window.VP = window.VP || {};
  var D = window.VP.data;

  var NUMERIC = ["previous_consumption", "temperature", "humidity", "occupants", "usage_hours", "historical_usage"];

  function mean(arr) {
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i];
    return arr.length ? s / arr.length : 0;
  }

  function std(arr, m) {
    if (arr.length < 2) return 1;
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += (arr[i] - m) * (arr[i] - m);
    var v = s / arr.length;
    return v > 1e-9 ? Math.sqrt(v) : 1;
  }

  function dayIndex(name) {
    var i = D.DAY_NAMES.indexOf(name);
    return i < 0 ? 1 : i;
  }

  function round2(n) { return Math.round(n * 100) / 100; }

  /* -------------------------------------------------- reference LR inference */
  function publishedLinearRegression(f) {
    var m = D.LR_PUBLISHED;
    var y = m.intercept;
    for (var i = 0; i < NUMERIC.length; i++) {
      var key = NUMERIC[i];
      var z = (Number(f[key]) - m.scaler_mean[i]) / m.scaler_scale[i];
      y += z * m.num_coefs[i];
    }
    y += m.day_coefs[f.day_of_week] || 0;
    return round2(D.clamp(y, 1, 200));
  }

  /* ------------------------------------------------------------- tree sort */
  /* A regression tree is built lazily on indices: {f, t, l, r, v} like the
     reference export, so prediction walks the same structure.               */
  function buildTree(rows, indices, depth, maxDepth, minLeaf, featureBag, rnd) {
    var f = [], t = [], l = [], r = [], v = [];
    var self = { f: f, t: t, l: l, r: r, v: v };

    function grow(nodeIdx, idxList, d) {
      var n = idxList.length;
      if (d >= maxDepth || n < minLeaf * 2) {
        f[nodeIdx] = -2; t[nodeIdx] = 0; l[nodeIdx] = -1; r[nodeIdx] = -1;
        v[nodeIdx] = round2(nodeMean(idxList));
        return;
      }
      var split = bestSplit(idxList, featureBag, minLeaf, rnd);
      if (!split) {
        f[nodeIdx] = -2; t[nodeIdx] = 0; l[nodeIdx] = -1; r[nodeIdx] = -1;
        v[nodeIdx] = round2(nodeMean(idxList));
        return;
      }
      var left = [], right = [];
      for (var i = 0; i < n; i++) {
        var row = rows[idxList[i]];
        if (row[split.feature] <= split.threshold) left.push(idxList[i]);
        else right.push(idxList[i]);
      }
      f[nodeIdx] = split.featureIndex;
      t[nodeIdx] = split.threshold;
      l[nodeIdx] = f.length; pushPlaceholder();
      r[nodeIdx] = f.length; pushPlaceholder();
      v[nodeIdx] = round2((nodeMean(left) + nodeMean(right)) / 2);
      grow(l[nodeIdx], left, d + 1);
      grow(r[nodeIdx], right, d + 1);
    }

    function pushPlaceholder() {
      f.push(-2); t.push(0); l.push(-1); r.push(-1); v.push(0);
    }

    function nodeMean(idxList) {
      if (!idxList.length) return 0;
      var s = 0;
      for (var i = 0; i < idxList.length; i++) s += rows[idxList[i]].actual_consumption;
      return s / idxList.length;
    }

    function sse(idxList) {
      if (!idxList.length) return 0;
      var m = nodeMean(idxList), s = 0;
      for (var i = 0; i < idxList.length; i++) {
        var d = rows[idxList[i]].actual_consumption - m;
        s += d * d;
      }
      return s;
    }

    function bestSplit(idxList, bag, minLeafSize, rng) {
      var base = sse(idxList), best = null;
      for (var bi = 0; bi < bag.length; bi++) {
        var fName = bag[bi];
        var fIdx = featureList.indexOf(fName);
        var values = idxList.map(function (i) { return rows[i][fName]; }).sort(function (a, b) { return a - b; });
        var step = Math.max(1, Math.floor(values.length / 16));
        for (var k = step; k < values.length - 1; k += step) {
          var thr = (values[k] + values[k + 1]) / 2;
          var left = [], right = [];
          for (var i2 = 0; i2 < idxList.length; i2++) {
            var row = rows[idxList[i2]];
            if (row[fName] <= thr) left.push(idxList[i2]);
            else right.push(idxList[i2]);
          }
          if (left.length < minLeafSize || right.length < minLeafSize) continue;
          var gain = base - (sse(left) + sse(right));
          if (!best || gain > best.gain) {
            best = { gain: gain, feature: fName, featureIndex: fIdx, threshold: round2(thr) };
          }
        }
      }
      return best && best.gain > 1e-6 ? best : null;
    }

    var featureList = NUMERIC.concat(["day_index"]);

    pushPlaceholder(); /* root at index 0 */
    grow(0, indices, 0);
    return self;
  }

  function predictTree(tree, x) {
    var node = 0, guard = 0;
    while (tree.f[node] >= 0 && guard++ < 500) {
      var featureName = NUMERIC[tree.f[node]];
      var value = tree.f[node] === 6 ? x.day_index : x[featureName];
      node = value <= tree.t[node] ? tree.l[node] : tree.r[node];
      if (node < 0) break;
    }
    return tree.v[node] || 0;
  }

  /* --------------------------------------------------------- evaluation */
  function metrics(actual, predicted) {
    var n = actual.length, mae = 0, mse = 0, mape = 0, i;
    if (!n) return { mae: 0, mse: 0, rmse: 0, r2: 0, mape_pct: 0, accuracy_pct: 0 };
    for (i = 0; i < n; i++) {
      var e = actual[i] - predicted[i];
      mae += Math.abs(e);
      mse += e * e;
      if (actual[i] !== 0) mape += Math.abs(e / actual[i]);
    }
    mae /= n; mse /= n;
    mape = (mape / n) * 100;

    var m = mean(actual), ssTot = 0, ssRes = 0;
    for (i = 0; i < n; i++) {
      ssTot += (actual[i] - m) * (actual[i] - m);
      ssRes += (actual[i] - predicted[i]) * (actual[i] - predicted[i]);
    }
    var r2 = ssTot > 1e-9 ? 1 - ssRes / ssTot : 0;
    return {
      mae: round2(mae),
      mse: round2(mse),
      rmse: round2(Math.sqrt(mse)),
      r2: Math.round(r2 * 10000) / 10000,
      mape_pct: round2(mape),
      accuracy_pct: round2(100 - mape)
    };
  }

  /* --------------------------------------------------------- training */
  /**
   * Trains both models on `rows` (chronological 80/20 split).
   * Returns { lr, rf, metrics: {linear_regression, random_forest},
   *           split, featureImportance, testRows, trainedAt }.
   */
  function trainModels(rows, options) {
    var opts = options || {};
    var seed = opts.seed || 42;
    var rnd = (function (s) {
      var a = s >>> 0;
      return function () {
        a = (a + 0x6d2b79f5) >>> 0;
        var t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    })(seed);

    var withIndex = rows.map(function (r) {
      var copy = {};
      for (var k in r) if (Object.prototype.hasOwnProperty.call(r, k)) copy[k] = r[k];
      copy.day_index = dayIndex(r.day_of_week);
      return copy;
    });

    var cut = Math.max(10, Math.floor(withIndex.length * 0.8));
    cut = Math.min(cut, withIndex.length - 5);
    var trainRows = withIndex.slice(0, cut);
    var testRows = withIndex.slice(cut);

    /* ---- Linear regression: standardize numeric features, solve ridge OLS */
    var means = {}, scales = {};
    NUMERIC.forEach(function (key) {
      var col = trainRows.map(function (r) { return Number(r[key]) || 0; });
      means[key] = mean(col);
      scales[key] = std(col, means[key]);
    });

    var p = NUMERIC.length + 1; /* + intercept */
    var XtX = [], Xty = [], i, j, k;
    for (i = 0; i < p; i++) { XtX.push(new Array(p).fill(0)); Xty.push(0); }

    trainRows.forEach(function (r) {
      var x = [1];
      NUMERIC.forEach(function (key) { x.push((Number(r[key]) - means[key]) / scales[key]); });
      var y = r.actual_consumption;
      for (i = 0; i < p; i++) {
        Xty[i] += x[i] * y;
        for (j = 0; j < p; j++) XtX[i][j] += x[i] * x[j];
      }
    });

    /* tiny ridge term keeps the solve stable on small / collinear uploads */
    for (i = 1; i < p; i++) XtX[i][i] += 1e-6;

    var beta = solveLinearSystem(XtX, Xty) || new Array(p).fill(0);

    var dayMeans = {};
    D.DAY_NAMES.forEach(function (name) {
      var subset = trainRows.filter(function (r) { return r.day_of_week === name; });
      dayMeans[name] = subset.length ? mean(subset.map(function (r) { return r.actual_consumption; })) : null;
    });
    var globalMean = mean(trainRows.map(function (r) { return r.actual_consumption; }));

    function lrPredict(row) {
      var x = [1];
      NUMERIC.forEach(function (key) { x.push((Number(row[key]) - means[key]) / scales[key]); });
      var y = 0;
      for (var q = 0; q < p; q++) y += beta[q] * x[q];
      /* fold the day-of-week effect in as an additive offset */
      var dm = dayMeans[row.day_of_week];
      if (dm != null) y += (dm - globalMean) * 0.5;
      return round2(D.clamp(y, 1, 200));
    }

    /* ---- Random Forest: bagged regression trees */
    var nTrees = opts.trees || 45;
    var maxDepth = opts.maxDepth || 7;
    var minLeaf = 3;
    var trees = [];
    var allIdx = trainRows.map(function (_, idx) { return idx; });

    for (var t = 0; t < nTrees; t++) {
      var bag = [];
      for (var b = 0; b < trainRows.length; b++) {
        bag.push(allIdx[Math.floor(rnd() * allIdx.length)]);
      }
      var featureBag = NUMERIC.concat(["day_index"]).filter(function () { return rnd() < 0.85; });
      if (featureBag.length < 2) featureBag = ["temperature", "historical_usage", "usage_hours"];
      trees.push(buildTree(trainRows, bag, 0, maxDepth, minLeaf, featureBag, rnd));
    }

    function rfPredict(row) {
      var x = { day_index: dayIndex(row.day_of_week) };
      NUMERIC.forEach(function (key) { x[key] = Number(row[key]) || 0; });
      var s = 0;
      for (var q = 0; q < trees.length; q++) s += predictTree(trees[q], x);
      return round2(D.clamp(s / trees.length, 1, 200));
    }

    var lrTestPred = testRows.map(lrPredict);
    var rfTestPred = testRows.map(rfPredict);
    var actualTest = testRows.map(function (r) { return r.actual_consumption; });

    var lrMetrics = metrics(actualTest, lrTestPred);
    var rfMetrics = metrics(actualTest, rfTestPred);
    lrMetrics.train_r2 = r2On(trainRows.map(function (r) { return r.actual_consumption; }), trainRows.map(lrPredict));
    rfMetrics.train_r2 = r2On(trainRows.map(function (r) { return r.actual_consumption; }), trainRows.map(rfPredict));

    /* ---- permutation importance on the test split (RF) */
    var importance = permutationImportance(testRows, rfPredict, rfMetrics.mse);

    return {
      lr: { predict: lrPredict, beta: beta, means: means, scales: scales, dayMeans: dayMeans },
      rf: { predict: rfPredict, trees: trees },
      metrics: { linear_regression: lrMetrics, random_forest: rfMetrics },
      best_model: rfMetrics.r2 >= lrMetrics.r2 ? "Random Forest" : "Linear Regression",
      featureImportance: importance,
      testRows: testRows.map(function (r, idx) {
        return {
          date: r.date,
          actual: r.actual_consumption,
          lr: lrTestPred[idx],
          rf: rfTestPred[idx]
        };
      }),
      split: { train: trainRows.length, test: testRows.length },
      trainedAt: new Date().toISOString()
    };
  }

  function r2On(actual, pred) {
    var m = mean(actual), ssTot = 0, ssRes = 0;
    for (var i = 0; i < actual.length; i++) {
      ssTot += (actual[i] - m) * (actual[i] - m);
      ssRes += (actual[i] - pred[i]) * (actual[i] - pred[i]);
    }
    return ssTot > 1e-9 ? Math.round((1 - ssRes / ssTot) * 10000) / 10000 : 0;
  }

  function permutationImportance(testRows, predict, baselineMse) {
    var rnd = (function (s) {
      var a = s;
      return function () { a = (a * 1103515245 + 12345) & 0x7fffffff; return a / 0x7fffffff; };
    })(7);
    var actual = testRows.map(function (r) { return r.actual_consumption; });
    var result = {};

    NUMERIC.concat(["day_of_week"]).forEach(function (key) {
      var shuffled = testRows.map(function (r) { return r; });
      /* Fisher–Yates on a copy of the column only */
      var values = testRows.map(function (r) { return r[key]; });
      for (var i = values.length - 1; i > 0; i--) {
        var k = Math.floor(rnd() * (i + 1));
        var tmp = values[i]; values[i] = values[k]; values[k] = tmp;
      }
      var swapped = testRows.map(function (r, idx) {
        var copy = {};
        for (var kk in r) if (Object.prototype.hasOwnProperty.call(r, kk)) copy[kk] = r[kk];
        copy[key] = values[idx];
        return copy;
      });
      var mse = metrics(actual, swapped.map(predict)).mse;
      result[key] = Math.max(0, mse - baselineMse);
    });

    var total = Object.keys(result).reduce(function (s, k) { return s + result[k]; }, 0);
    var pct = {};
    Object.keys(result).forEach(function (k) {
      pct[k] = total > 0 ? Math.round((result[k] / total) * 10000) / 100 : round2(100 / Object.keys(result).length);
    });
    return pct;
  }

  /* Gaussian elimination with partial pivoting */
  function solveLinearSystem(A, b) {
    var n = b.length, i, j, k;
    var M = A.map(function (row, idx) { return row.slice().concat([b[idx]]); });

    for (i = 0; i < n; i++) {
      var pivot = i;
      for (j = i + 1; j < n; j++) {
        if (Math.abs(M[j][i]) > Math.abs(M[pivot][i])) pivot = j;
      }
      if (Math.abs(M[pivot][i]) < 1e-12) return null;
      var tmp = M[i]; M[i] = M[pivot]; M[pivot] = tmp;

      for (j = i + 1; j < n; j++) {
        var factor = M[j][i] / M[i][i];
        for (k = i; k <= n; k++) M[j][k] -= factor * M[i][k];
      }
    }

    var x = new Array(n).fill(0);
    for (i = n - 1; i >= 0; i--) {
      var sum = M[i][n];
      for (j = i + 1; j < n; j++) sum -= M[i][j] * x[j];
      x[i] = sum / M[i][i];
    }
    return x.every(function (v) { return isFinite(v); }) ? x : null;
  }

  window.VP.model = {
    NUMERIC: NUMERIC,
    publishedLinearRegression: publishedLinearRegression,
    trainModels: trainModels,
    metrics: metrics,
    dayIndex: dayIndex
  };
})();
