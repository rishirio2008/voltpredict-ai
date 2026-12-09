/* ==========================================================================
   js/charts.js — dependency-free canvas charts (line / bars / donut)
   Theme-aware, DPI-correct, with hover tooltips on the shared #chartTooltip.
   ========================================================================== */
(function () {
  "use strict";
  window.VP = window.VP || {};

  var PALETTE = {
    primary: "#2563eb",
    teal: "#0d9488",
    violet: "#7c3aed",
    amber: "#d97706",
    rose: "#e11d48",
    slate: "#94a3b8",
    grid: "#eef2f8",
    axis: "#94a3b8",
    text: "#475569",
    muted: "#8494ab",
    font: '12px "Segoe UI", -apple-system, Roboto, sans-serif'
  };

  var SERIES_COLORS = [PALETTE.primary, PALETTE.teal, PALETTE.violet, PALETTE.amber, PALETTE.rose, PALETTE.slate];

  var STORE = new WeakMap();
  var tooltipEl = null;

  function tip() {
    if (!tooltipEl) tooltipEl = document.getElementById("chartTooltip");
    return tooltipEl;
  }

  function showTip(evt, lines) {
    var el = tip();
    if (!el || !lines || !lines.length) { hideTip(); return; }
    el.innerHTML = lines.map(function (l, i) {
      return i === 0
        ? '<div style="font-weight:700;margin-bottom:2px">' + l + "</div>"
        : '<div style="display:flex;justify-content:space-between;gap:12px"><span>' + l[0] + "</span><span>" + l[1] + "</span></div>";
    }).join("");
    el.style.display = "block";
    var pad = 14;
    var x = evt.clientX + pad, y = evt.clientY + pad;
    var box = el.getBoundingClientRect();
    if (x + box.width > window.innerWidth - 8) x = evt.clientX - box.width - pad;
    if (y + box.height > window.innerHeight - 8) y = evt.clientY - box.height - pad;
    el.style.left = x + "px";
    el.style.top = y + "px";
  }

  function hideTip() {
    var el = tip();
    if (el) el.style.display = "none";
  }

  function setup(canvas) {
    var rect = canvas.getBoundingClientRect();
    var dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    var w = Math.max(rect.width, 120);
    var h = Math.max(rect.height, 100);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.font = PALETTE.font;
    return { ctx: ctx, w: w, h: h };
  }

  function niceBounds(min, max, beginAtZero) {
    if (beginAtZero) min = Math.min(0, min);
    if (min === max) { min -= 1; max += 1; }
    var span = max - min;
    min -= span * 0.08;
    max += span * 0.08;
    if (beginAtZero && min > 0) min = 0;
    return [min, max];
  }

  function ticks(min, max, count) {
    var out = [], step = (max - min) / count, i;
    for (i = 0; i <= count; i++) out.push(min + step * i);
    return out;
  }

  function fmtTick(v, format) {
    if (format) return format(v);
    if (Math.abs(v) >= 1000) return (v / 1000).toFixed(v % 1000 === 0 ? 0 : 1) + "k";
    if (Math.abs(v) >= 100) return Math.round(v).toString();
    if (Math.abs(v) >= 10) return (Math.round(v * 10) / 10).toString();
    return (Math.round(v * 100) / 100).toString();
  }

  function attachHover(canvas, config) {
    STORE.set(canvas, config);
    if (canvas.dataset.vpHover === "1") return;
    canvas.dataset.vpHover = "1";

    canvas.addEventListener("mousemove", function (evt) {
      var cfg = STORE.get(canvas);
      if (!cfg || !cfg.hitTest) return;
      var rect = canvas.getBoundingClientRect();
      var res = cfg.hitTest(evt.clientX - rect.left, evt.clientY - rect.top);
      if (!res) { hideTip(); return; }
      showTip(evt, res);
    });
    canvas.addEventListener("mouseleave", hideTip);
  }

  /* ------------------------------------------------------------------ line */
  /**
   * line(canvas, { labels, series: [{name, data, color, fill, dashed}],
   *                yFormat, beginAtZero })
   */
  function line(canvas, cfg) {
    if (!canvas) return;
    var env = setup(canvas);
    var ctx = env.ctx, w = env.w, h = env.h;
    var pad = { l: 50, r: 14, t: 16, b: 30 };
    var plotW = w - pad.l - pad.r, plotH = h - pad.t - pad.b;
    var labels = cfg.labels || [];
    var series = (cfg.series || []).filter(function (s) { return s.data && s.data.length; });
    if (!labels.length || !series.length) { empty(ctx, w, h); return; }

    var all = [];
    series.forEach(function (s) { s.data.forEach(function (v) { if (isFinite(v)) all.push(v); }); });
    var bounds = niceBounds(Math.min.apply(null, all), Math.max.apply(null, all), cfg.beginAtZero !== false);
    var yMin = bounds[0], yMax = bounds[1];

    var xAt = function (i) {
      return pad.l + (labels.length === 1 ? plotW / 2 : (plotW * i) / (labels.length - 1));
    };
    var yAt = function (v) { return pad.t + plotH - ((v - yMin) / (yMax - yMin)) * plotH; };

    /* grid + y labels */
    var yTicks = ticks(yMin, yMax, 4);
    ctx.strokeStyle = PALETTE.grid;
    ctx.fillStyle = PALETTE.muted;
    ctx.lineWidth = 1;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    yTicks.forEach(function (t) {
      var y = Math.round(yAt(t)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pad.l, y);
      ctx.lineTo(w - pad.r, y);
      ctx.stroke();
      ctx.fillText(fmtTick(t, cfg.yFormat), pad.l - 8, y);
    });

    /* x labels (thinned) */
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    var maxLabels = Math.max(3, Math.floor(plotW / 66));
    var step = Math.ceil(labels.length / maxLabels);
    labels.forEach(function (lab, i) {
      if (i % step !== 0 && i !== labels.length - 1) return;
      ctx.fillText(lab, xAt(i), h - pad.b + 8);
    });

    /* series */
    series.forEach(function (s, si) {
      var color = s.color || SERIES_COLORS[si % SERIES_COLORS.length];

      if (s.fill) {
        var grad = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
        grad.addColorStop(0, hexToRgba(color, 0.22));
        grad.addColorStop(1, hexToRgba(color, 0.01));
        ctx.beginPath();
        ctx.moveTo(xAt(0), yAt(s.data[0]));
        s.data.forEach(function (v, i) { if (i) ctx.lineTo(xAt(i), yAt(v)); });
        ctx.lineTo(xAt(s.data.length - 1), h - pad.b);
        ctx.lineTo(xAt(0), h - pad.b);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
      }

      ctx.beginPath();
      s.data.forEach(function (v, i) {
        var x = xAt(i), y = yAt(v);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      if (s.dashed) ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      if (s.data.length <= 40) {
        s.data.forEach(function (v, i) {
          ctx.beginPath();
          ctx.arc(xAt(i), yAt(v), 2.6, 0, Math.PI * 2);
          ctx.fillStyle = "#fff";
          ctx.fill();
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.8;
          ctx.stroke();
        });
      }
    });

    attachHover(canvas, {
      hitTest: function (mx) {
        var i = Math.round(((mx - pad.l) / plotW) * (labels.length - 1));
        i = Math.max(0, Math.min(labels.length - 1, i));
        if (mx < pad.l - 16 || mx > w - pad.r + 16) return null;
        var rows = [labels[i]];
        series.forEach(function (s, si) {
          var color = s.color || SERIES_COLORS[si % SERIES_COLORS.length];
          rows.push([dot(color) + " " + (s.name || "Series " + (si + 1)),
            (cfg.yFormat ? cfg.yFormat(s.data[i]) : fmtTick(s.data[i]))]);
        });
        return rows;
      }
    });
  }

  /* ------------------------------------------------------------------ bars */
  /**
   * bars(canvas, { labels, series, yFormat, horizontal, stacked })
   */
  function bars(canvas, cfg) {
    if (!canvas) return;
    var env = setup(canvas);
    var ctx = env.ctx, w = env.w, h = env.h;
    var labels = cfg.labels || [];
    var series = cfg.series || [];
    if (!labels.length || !series.length) { empty(ctx, w, h); return; }

    var horizontal = !!cfg.horizontal;
    var pad = horizontal
      ? { l: Math.min(150, Math.max(96, w * 0.28)), r: 44, t: 12, b: 24 }
      : { l: 50, r: 14, t: 16, b: 32 };
    var plotW = w - pad.l - pad.r, plotH = h - pad.t - pad.b;

    var all = [];
    series.forEach(function (s) { s.data.forEach(function (v) { if (isFinite(v)) all.push(v); }); });
    var maxV = Math.max.apply(null, all.concat([0]));
    var bounds = niceBounds(0, maxV, true);
    var maxY = bounds[1];

    var groups = labels.length;
    var groupSpan = (horizontal ? plotH : plotW) / groups;
    var barW = Math.max(4, Math.min(46, (groupSpan * 0.68) / series.length));
    var gap = 4;

    /* grid + value labels */
    var axisTicks = ticks(0, maxY, 4);
    ctx.strokeStyle = PALETTE.grid;
    ctx.lineWidth = 1;
    ctx.fillStyle = PALETTE.muted;
    axisTicks.forEach(function (t) {
      if (horizontal) {
        var x = Math.round(pad.l + (t / maxY) * plotW) + 0.5;
        ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, h - pad.b); ctx.stroke();
        ctx.textAlign = "center"; ctx.textBaseline = "top";
        ctx.fillText(fmtTick(t, cfg.yFormat), x, h - pad.b + 7);
      } else {
        var y = Math.round(pad.t + plotH - (t / maxY) * plotH) + 0.5;
        ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
        ctx.textAlign = "right"; ctx.textBaseline = "middle";
        ctx.fillText(fmtTick(t, cfg.yFormat), pad.l - 8, y);
      }
    });

    /* bars */
    var geometry = [];
    labels.forEach(function (lab, gi) {
      var groupStart = gi * groupSpan;

      if (horizontal) {
        var yBase = h - pad.b;
        var rowH = Math.min(26, groupSpan * 0.7);
        var yTop = pad.t + groupStart + (groupSpan - rowH * series.length) / 2;
        series.forEach(function (s, si) {
          var v = s.data[gi] || 0;
          var len = (v / maxY) * plotW;
          var y = yTop + si * rowH;
          ctx.fillStyle = s.color || SERIES_COLORS[si % SERIES_COLORS.length];
          roundRect(ctx, pad.l, y + 1, Math.max(0, len), rowH - gap, 4);
          ctx.fill();
          geometry.push({ x: pad.l + len, y: y + rowH / 2, w: len, h: rowH, gi: gi, si: si });
          if (series.length === 1) {
            ctx.fillStyle = PALETTE.text;
            ctx.textAlign = "left"; ctx.textBaseline = "middle";
            ctx.fillText((cfg.yFormat ? cfg.yFormat(v) : fmtTick(v)), pad.l + len + 6, y + (rowH - gap) / 2);
          }
        });
        ctx.fillStyle = PALETTE.muted;
        ctx.textAlign = "right"; ctx.textBaseline = "middle";
        var shortLab = lab.length > 20 ? lab.slice(0, 19) + "…" : lab;
        ctx.fillText(shortLab, pad.l - 8, pad.t + groupStart + groupSpan / 2);
      } else {
        var xBase = pad.l + groupStart + (groupSpan - barW * series.length - gap * (series.length - 1)) / 2;
        series.forEach(function (s, si) {
          var v = s.data[gi] || 0;
          var bh = (v / maxY) * plotH;
          var x = xBase + si * (barW + gap);
          ctx.fillStyle = s.color || SERIES_COLORS[si % SERIES_COLORS.length];
          roundRect(ctx, x, h - pad.b - bh, barW, bh, 4);
          ctx.fill();
          geometry.push({ x: x + barW / 2, y: h - pad.b - bh, w: barW, h: bh, gi: gi, si: si });
        });
        ctx.fillStyle = PALETTE.muted;
        ctx.textAlign = "center"; ctx.textBaseline = "top";
        ctx.fillText(lab, pad.l + groupStart + groupSpan / 2, h - pad.b + 8);
      }
    });

    attachHover(canvas, {
      hitTest: function (mx, my) {
        var best = null;
        geometry.forEach(function (g) {
          var dx = Math.abs(g.x - mx), dy = Math.abs(g.y - my);
          var within = horizontal ? (my > g.y - 12 && my < g.y + 12) : (mx > g.x - g.w && mx < g.x + g.w + 4);
          if (!within) return;
          var dist = horizontal ? dy : dx;
          if (!best || dist < best.dist) best = { dist: dist, g: g };
        });
        if (!best) return null;
        var g = best.g;
        var rows = [labels[g.gi]];
        series.forEach(function (s, si) {
          rows.push([dot(s.color || SERIES_COLORS[si % SERIES_COLORS.length]) + " " + (s.name || "Value"),
            (cfg.yFormat ? cfg.yFormat(s.data[g.gi]) : fmtTick(s.data[g.gi]))]);
        });
        return rows;
      }
    });
  }

  /* ----------------------------------------------------------------- donut */
  /** donut(canvas, { items: [{label, value, color}], unit }) */
  function donut(canvas, cfg) {
    if (!canvas) return;
    var env = setup(canvas);
    var ctx = env.ctx, w = env.w, h = env.h;
    var items = cfg.items || [];
    if (!items.length) { empty(ctx, w, h); return; }

    var total = items.reduce(function (s, i) { return s + i.value; }, 0) || 1;
    var cx = Math.min(w * 0.32, 140);
    var cy = h / 2;
    var radius = Math.min(cx * 0.86, h * 0.4);
    var inner = radius * 0.62;
    var start = -Math.PI / 2;
    var geometry = [];

    items.forEach(function (item, idx) {
      var angle = (item.value / total) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, start, start + angle - 0.02);
      ctx.arc(cx, cy, inner, start + angle - 0.02, start, true);
      ctx.closePath();
      ctx.fillStyle = item.color || SERIES_COLORS[idx % SERIES_COLORS.length];
      ctx.fill();
      geometry.push({ from: start, to: start + angle, item: item });
      start += angle;
    });

    ctx.fillStyle = PALETTE.text;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = '700 16px "Segoe UI", -apple-system, Roboto, sans-serif';
    ctx.fillText((cfg.centerLabel || fmtTick(total)) , cx, cy - 7);
    ctx.font = PALETTE.font;
    ctx.fillStyle = PALETTE.muted;
    ctx.fillText(cfg.centerSub || "total", cx, cy + 12);
    ctx.font = PALETTE.font;

    /* legend */
    var lx = cx + radius + 20;
    var lh = 20;
    var ly = cy - (items.length * lh) / 2 + lh / 2;
    items.forEach(function (item, idx) {
      var y = ly + idx * lh;
      if (y > h - 8) return;
      ctx.beginPath();
      ctx.arc(lx + 3, y, 4, 0, Math.PI * 2);
      ctx.fillStyle = item.color || SERIES_COLORS[idx % SERIES_COLORS.length];
      ctx.fill();

      ctx.fillStyle = PALETTE.text;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.font = '12px "Segoe UI", -apple-system, Roboto, sans-serif';
      var label = item.label.length > 17 ? item.label.slice(0, 16) + "…" : item.label;
      ctx.fillText(label, lx + 13, y);

      ctx.fillStyle = PALETTE.muted;
      ctx.textAlign = "right";
      ctx.fillText(item.value + (cfg.unit || "%"), w - 6, y);
    });

    attachHover(canvas, {
      hitTest: function (mx, my) {
        var dx = mx - cx, dy = my - cy;
        var dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < inner || dist > radius) return null;
        var angle = Math.atan2(dy, dx);
        var norm = angle < -Math.PI / 2 ? angle + Math.PI * 2 : angle;
        for (var i = 0; i < geometry.length; i++) {
          var g = geometry[i];
          var a = g.from, b = g.to;
          var n = (norm + Math.PI / 2 + Math.PI * 4) % (Math.PI * 2);
          var s = (a + Math.PI / 2 + Math.PI * 4) % (Math.PI * 2);
          var e = (b + Math.PI / 2 + Math.PI * 4) % (Math.PI * 2);
          var inside = s <= e ? (n >= s && n <= e) : (n >= s || n <= e);
          if (inside) {
            return [
              g.item.label,
              [dot(g.item.color), g.item.value + (cfg.unit || "%")]
            ];
          }
        }
        return null;
      }
    });
  }

  function empty(ctx, w, h) {
    ctx.fillStyle = PALETTE.muted;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = PALETTE.font;
    ctx.fillText("No data to plot yet", w / 2, h / 2);
  }

  function roundRect(ctx, x, y, w, h, r) {
    var radius = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function hexToRgba(hex, alpha) {
    var h = hex.replace("#", "");
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + alpha + ")";
  }

  function dot(color) {
    return '<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:' + color + '"></span>';
  }

  window.VP.charts = {
    PALETTE: PALETTE,
    SERIES_COLORS: SERIES_COLORS,
    line: line,
    bars: bars,
    donut: donut
  };
})();
