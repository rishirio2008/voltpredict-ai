/* ==========================================================================
   js/qr.js — QR code encoder + canvas renderer
   Dependency-free implementation of ISO/IEC 18004 byte mode:
   Reed–Solomon error correction, all 40 versions, 4 EC levels, format and
   version information, and automatic mask selection by penalty score.
   Used by the Pay Bill section to show a scannable UPI QR with no external
   call and no image file.
   ========================================================================== */
(function () {
  "use strict";
  window.VP = window.VP || {};

  var LEVELS = { L: { bit: 1, index: 0 }, M: { bit: 0, index: 1 }, Q: { bit: 3, index: 2 }, H: { bit: 2, index: 3 } };

  /* Spec tables, indexed by version (1-40) × EC level order L, M, Q, H:
     block count per version/level, total EC codewords per version/level,
     total codewords per version, and alignment pattern centres. */
  var BLOCKS = [
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2,
    1, 2, 2, 4, 1, 2, 4, 4, 2, 4, 4, 4,
    2, 4, 6, 5, 2, 4, 6, 6, 2, 5, 8, 8,
    4, 5, 8, 8, 4, 5, 8, 11, 4, 8, 10, 11,
    4, 9, 12, 16, 4, 9, 16, 16, 6, 10, 12, 18,
    6, 10, 17, 16, 6, 11, 16, 19, 6, 13, 18, 21,
    7, 14, 21, 25, 8, 16, 20, 25, 8, 17, 23, 25,
    9, 17, 23, 34, 9, 18, 25, 30, 10, 20, 27, 32,
    12, 21, 29, 35, 12, 23, 34, 37, 12, 25, 34, 40,
    13, 26, 35, 42, 14, 28, 38, 45, 15, 29, 40, 48,
    16, 31, 43, 51, 17, 33, 45, 54, 18, 35, 48, 57,
    19, 37, 51, 60, 19, 38, 53, 63, 20, 40, 56, 66,
    21, 43, 59, 70, 22, 45, 62, 74, 24, 47, 65, 77,
    25, 49, 68, 81
  ];

  var EC_TOTAL = [
    7, 10, 13, 17, 10, 16, 22, 28, 15, 26, 36, 44,
    20, 36, 52, 64, 26, 48, 72, 88, 36, 64, 96, 112,
    40, 72, 108, 130, 48, 88, 132, 156, 60, 110, 160, 192,
    72, 130, 192, 224, 80, 150, 224, 264, 96, 176, 260, 308,
    104, 198, 288, 352, 120, 216, 320, 384, 132, 240, 360, 432,
    144, 280, 408, 480, 168, 308, 448, 532, 180, 338, 504, 588,
    196, 364, 546, 650, 224, 416, 600, 700, 224, 442, 644, 750,
    252, 476, 690, 816, 270, 504, 750, 900, 300, 560, 810, 960,
    312, 588, 870, 1050, 336, 644, 952, 1110, 360, 700, 1020, 1200,
    390, 728, 1050, 1260, 420, 784, 1140, 1350, 450, 812, 1200, 1440,
    480, 868, 1290, 1530, 510, 924, 1350, 1620, 540, 980, 1440, 1710,
    570, 1036, 1530, 1800, 570, 1064, 1590, 1890, 600, 1120, 1680, 1980,
    630, 1204, 1770, 2100, 660, 1260, 1860, 2220, 720, 1316, 1950, 2310,
    750, 1372, 2040, 2430
  ];

  var TOTAL_CODEWORDS = [
    0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346, 404,
    466, 532, 581, 655, 733, 815, 901, 991, 1085, 1156, 1258, 1364,
    1474, 1588, 1706, 1828, 1921, 2051, 2185, 2323, 2465, 2611, 2761, 2876,
    3034, 3196, 3362, 3532, 3706
  ];

  var ALIGN = [
    [],
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
    [6, 30, 54],
    [6, 32, 58],
    [6, 34, 62],
    [6, 26, 46, 66],
    [6, 26, 48, 70],
    [6, 26, 50, 74],
    [6, 30, 54, 78],
    [6, 30, 56, 82],
    [6, 30, 58, 86],
    [6, 34, 62, 90],
    [6, 28, 50, 72, 94],
    [6, 26, 50, 74, 98],
    [6, 30, 54, 78, 102],
    [6, 28, 54, 80, 106],
    [6, 32, 58, 84, 110],
    [6, 30, 58, 86, 114],
    [6, 34, 62, 90, 118],
    [6, 26, 50, 74, 98, 122],
    [6, 30, 54, 78, 102, 126],
    [6, 26, 52, 78, 104, 130],
    [6, 30, 56, 82, 108, 134],
    [6, 34, 60, 86, 112, 138],
    [6, 30, 58, 86, 114, 142],
    [6, 34, 62, 90, 118, 146],
    [6, 30, 54, 78, 102, 126, 150],
    [6, 24, 50, 76, 102, 128, 154],
    [6, 28, 54, 80, 106, 132, 158],
    [6, 32, 58, 84, 110, 136, 162],
    [6, 26, 54, 82, 110, 138, 166],
    [6, 30, 58, 86, 114, 142, 170]
  ];

  /* ------------------------------------------------------------- GF(256) */
  var EXP = new Array(512);
  var LOG = new Array(256);
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
  })();

  function gfMul(a, b) { return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]]; }

  function generatorPoly(ecLen) {
    var poly = [1];
    for (var i = 0; i < ecLen; i++) {
      var next = new Array(poly.length + 1).fill(0);
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    var gen = generatorPoly(ecLen);
    var rem = new Array(ecLen).fill(0);
    for (var i = 0; i < data.length; i++) {
      var factor = data[i] ^ rem[0];
      rem.shift();
      rem.push(0);
      if (factor !== 0) {
        for (var j = 1; j < gen.length; j++) rem[j - 1] ^= gfMul(gen[j], factor);
      }
    }
    return rem;
  }

  /* ------------------------------------------------------------- payload */
  function utf8Bytes(text) {
    var str = String(text);
    if (typeof TextEncoder !== "undefined") {
      return Array.prototype.slice.call(new TextEncoder().encode(str));
    }
    var encoded = encodeURIComponent(str);
    var out = [];
    for (var i = 0; i < encoded.length; i++) {
      if (encoded[i] === "%") {
        out.push(parseInt(encoded.substr(i + 1, 2), 16));
        i += 2;
      } else {
        out.push(encoded.charCodeAt(i));
      }
    }
    return out;
  }

  function charCountBits(version) { return version < 10 ? 8 : 16; }

  function dataCapacity(version, level) {
    var idx = (version - 1) * 4 + level.index;
    return TOTAL_CODEWORDS[version] - EC_TOTAL[idx];
  }

  function chooseVersion(byteLength, level) {
    for (var v = 1; v <= 40; v++) {
      if (4 + charCountBits(v) + byteLength * 8 <= dataCapacity(v, level) * 8) return v;
    }
    throw new Error("Payload is too long for a QR code (" + byteLength + " bytes).");
  }

  function codewordsFor(bytes, version, level) {
    var bits = [];
    var i, b;
    function put(value, len) {
      for (b = len - 1; b >= 0; b--) bits.push((value >>> b) & 1);
    }

    put(4, 4); /* byte mode */
    put(bytes.length, charCountBits(version));
    for (i = 0; i < bytes.length; i++) put(bytes[i], 8);

    var capacity = dataCapacity(version, level) * 8;
    for (i = 0; i < 4 && bits.length < capacity; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    var pad = 0xec;
    while (bits.length < capacity) {
      put(pad, 8);
      pad = pad === 0xec ? 0x11 : 0xec;
    }

    var words = [];
    for (i = 0; i < bits.length; i += 8) {
      var value = 0;
      for (b = 0; b < 8; b++) value = (value << 1) | bits[i + b];
      words.push(value);
    }
    return words;
  }

  /* Split into RS blocks, append EC codewords, interleave. */
  function interleave(dataWords, version, level) {
    var idx = (version - 1) * 4 + level.index;
    var blockCount = BLOCKS[idx];
    var total = TOTAL_CODEWORDS[version];
    var ecLen = EC_TOTAL[idx] / blockCount;
    var shortTotal = Math.floor(total / blockCount);
    var longCount = total % blockCount;
    var shortCount = blockCount - longCount;

    var blocks = [];
    var offset = 0;
    var i;

    for (i = 0; i < shortCount; i++) {
      var len1 = shortTotal - ecLen;
      var chunk1 = dataWords.slice(offset, offset + len1);
      offset += len1;
      blocks.push({ data: chunk1, ec: rsRemainder(chunk1, ecLen) });
    }
    for (i = 0; i < longCount; i++) {
      var len2 = shortTotal - ecLen + 1;
      var chunk2 = dataWords.slice(offset, offset + len2);
      offset += len2;
      blocks.push({ data: chunk2, ec: rsRemainder(chunk2, ecLen) });
    }

    var out = [];
    var maxData = 0;
    for (i = 0; i < blocks.length; i++) maxData = Math.max(maxData, blocks[i].data.length);
    for (i = 0; i < maxData; i++) {
      for (var b = 0; b < blocks.length; b++) {
        if (i < blocks[b].data.length) out.push(blocks[b].data[i]);
      }
    }
    for (i = 0; i < ecLen; i++) {
      for (var b2 = 0; b2 < blocks.length; b2++) out.push(blocks[b2].ec[i]);
    }
    return out;
  }

  /* -------------------------------------------------------------- matrix */
  function Matrix(version) {
    this.version = version;
    this.size = version * 4 + 17;
    this.modules = [];
    this.reserved = [];
    for (var r = 0; r < this.size; r++) {
      this.modules.push(new Array(this.size).fill(false));
      this.reserved.push(new Array(this.size).fill(false));
    }
  }

  Matrix.prototype.set = function (row, col, dark, reserve) {
    if (row < 0 || col < 0 || row >= this.size || col >= this.size) return;
    this.modules[row][col] = !!dark;
    if (reserve !== false) this.reserved[row][col] = true;
  };

  Matrix.prototype.drawFinder = function (row, col) {
    for (var r = -1; r <= 7; r++) {
      for (var c = -1; c <= 7; c++) {
        var dark =
          (r >= 0 && r <= 6 && (c === 0 || c === 6)) ||
          (c >= 0 && c <= 6 && (r === 0 || r === 6)) ||
          (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        this.set(row + r, col + c, dark);
      }
    }
  };

  Matrix.prototype.drawTiming = function () {
    for (var i = 8; i < this.size - 8; i++) {
      var dark = i % 2 === 0;
      this.set(6, i, dark);
      this.set(i, 6, dark);
    }
  };

  Matrix.prototype.drawAlignment = function () {
    var coords = ALIGN[this.version] || [];
    for (var i = 0; i < coords.length; i++) {
      for (var j = 0; j < coords.length; j++) {
        var row = coords[i];
        var col = coords[j];
        /* the three finder corners keep their finder patterns */
        if (row <= 8 && col <= 8) continue;
        if (row <= 8 && col >= this.size - 8) continue;
        if (row >= this.size - 8 && col <= 8) continue;

        for (var dr = -2; dr <= 2; dr++) {
          for (var dc = -2; dc <= 2; dc++) {
            this.set(row + dr, col + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
          }
        }
      }
    }
  };

  function bitLength(value) {
    var len = 0;
    while (value !== 0) { len++; value >>>= 1; }
    return len;
  }

  function bchFormat(data) {
    var G15 = 0x537;
    var MASK = 0x5412;
    var d = data << 10;
    while (bitLength(d) - bitLength(G15) >= 0) d ^= G15 << (bitLength(d) - bitLength(G15));
    return ((data << 10) | d) ^ MASK;
  }

  function bchVersion(version) {
    var G18 = 0x1f25;
    var d = version << 12;
    while (bitLength(d) - bitLength(G18) >= 0) d ^= G18 << (bitLength(d) - bitLength(G18));
    return (version << 12) | d;
  }

  Matrix.prototype.drawFormat = function (level, mask) {
    var bits = bchFormat((level.bit << 3) | mask);
    var size = this.size;

    for (var i = 0; i < 15; i++) {
      var dark = ((bits >> i) & 1) === 1;
      /* vertical strip next to the top-left finder */
      if (i < 6) this.set(i, 8, dark);
      else if (i < 8) this.set(i + 1, 8, dark);
      else this.set(size - 15 + i, 8, dark);

      /* horizontal strip: top-right, then bottom-left */
      if (i < 8) this.set(8, size - i - 1, dark);
      else if (i < 9) this.set(8, 15 - i, dark);
      else this.set(8, 15 - i - 1, dark);
    }
    this.set(size - 8, 8, true); /* dark module */
  };

  Matrix.prototype.drawVersion = function () {
    var bits = bchVersion(this.version);
    var size = this.size;
    for (var i = 0; i < 18; i++) {
      var dark = ((bits >> i) & 1) === 1;
      this.set(Math.floor(i / 3), (i % 3) + size - 11, dark);
      this.set((i % 3) + size - 11, Math.floor(i / 3), dark);
    }
  };

  function maskBit(pattern, row, col) {
    var product = row * col;
    switch (pattern) {
      case 0: return (row + col) % 2 === 0;
      case 1: return row % 2 === 0;
      case 2: return col % 3 === 0;
      case 3: return (row + col) % 3 === 0;
      case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
      case 5: return (product % 2) + (product % 3) === 0;
      case 6: return ((product % 2) + (product % 3)) % 2 === 0;
      case 7: return (((row + col) % 2) + (product % 3)) % 2 === 0;
      default: return false;
    }
  }

  Matrix.prototype.mapData = function (dataWords, mask) {
    var size = this.size;
    var inc = -1;
    var row = size - 1;
    var bitIndex = 7;
    var byteIndex = 0;

    for (var col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (;;) {
        for (var c = 0; c < 2; c++) {
          if (!this.reserved[row][col - c]) {
            var dark = false;
            if (byteIndex < dataWords.length) {
              dark = ((dataWords[byteIndex] >>> bitIndex) & 1) === 1;
            }
            if (maskBit(mask, row, col - c)) dark = !dark;
            this.modules[row][col - c] = dark;
            bitIndex--;
            if (bitIndex === -1) {
              byteIndex++;
              bitIndex = 7;
            }
          }
        }
        row += inc;
        if (row < 0 || row >= size) {
          row -= inc;
          inc = -inc;
          break;
        }
      }
    }
  };

  /* Penalty score (ISO rules 1-4) — used to pick the least noisy mask. */
  function penalty(m) {
    var size = m.size;
    var mods = m.modules;
    var score = 0;
    var r, c;

    for (r = 0; r < size; r++) {
      var run = 1;
      for (c = 1; c <= size; c++) {
        if (c < size && mods[r][c] === mods[r][c - 1]) run++;
        else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
    }
    for (c = 0; c < size; c++) {
      var vrun = 1;
      for (r = 1; r <= size; r++) {
        if (r < size && mods[r][c] === mods[r - 1][c]) vrun++;
        else {
          if (vrun >= 5) score += 3 + (vrun - 5);
          vrun = 1;
        }
      }
    }

    for (r = 0; r < size - 1; r++) {
      for (c = 0; c < size - 1; c++) {
        var v = mods[r][c];
        if (v === mods[r][c + 1] && v === mods[r + 1][c] && v === mods[r + 1][c + 1]) score += 3;
      }
    }

    var seq = [true, false, true, true, true, false, true, false, false, false, false];
    var rev = seq.slice().reverse();
    function scan(get, len) {
      for (var i = 0; i + seq.length <= len; i++) {
        var fwd = true, back = true;
        for (var k = 0; k < seq.length; k++) {
          if (get(i + k) !== seq[k]) fwd = false;
          if (get(i + k) !== rev[k]) back = false;
        }
        if (fwd) score += 40;
        if (back) score += 40;
      }
    }
    for (r = 0; r < size; r++) {
      (function (row) {
        scan(function (i) { return mods[row][i]; }, size);
      })(r);
    }
    for (c = 0; c < size; c++) {
      (function (col) {
        scan(function (i) { return mods[i][col]; }, size);
      })(c);
    }

    var darkCount = 0;
    for (r = 0; r < size; r++) for (c = 0; c < size; c++) if (mods[r][c]) darkCount++;
    score += Math.floor(Math.abs((darkCount * 100) / (size * size) - 50) / 5) * 10;

    return score;
  }

  function build(version, level, mask, words) {
    var m = new Matrix(version);
    m.drawFinder(0, 0);
    m.drawFinder(0, m.size - 7);
    m.drawFinder(m.size - 7, 0);
    m.drawTiming();
    m.drawAlignment();
    m.drawFormat(level, mask);
    if (version >= 7) m.drawVersion();
    m.mapData(words, mask);
    return m;
  }

  /**
   * encode(text, { ecLevel: 'M', version: 0, mask: null })
   * returns { size, modules, version, mask, ecLevel }
   */
  function encode(text, options) {
    var opts = options || {};
    var level = LEVELS[String(opts.ecLevel || "M").toUpperCase()] || LEVELS.M;
    var bytes = utf8Bytes(text);
    var version = opts.version ? Number(opts.version) : chooseVersion(bytes.length, level);
    if (version < 1 || version > 40) throw new Error("Unsupported QR version " + version);
    if (4 + charCountBits(version) + bytes.length * 8 > dataCapacity(version, level) * 8) {
      throw new Error("Payload does not fit QR version " + version + ".");
    }

    var words = interleave(codewordsFor(bytes, version, level), version, level);
    var matrix;

    if (opts.mask != null && opts.mask !== "") {
      matrix = build(version, level, Number(opts.mask), words);
    } else {
      var best = null;
      for (var mask = 0; mask < 8; mask++) {
        var candidate = build(version, level, mask, words);
        var score = penalty(candidate);
        if (!best || score < best.score) best = { matrix: candidate, score: score, mask: mask };
      }
      matrix = best.matrix;
      return {
        size: matrix.size,
        modules: matrix.modules,
        version: version,
        mask: best.mask,
        ecLevel: String(opts.ecLevel || "M").toUpperCase()
      };
    }

    return {
      size: matrix.size,
      modules: matrix.modules,
      version: version,
      mask: Number(opts.mask),
      ecLevel: String(opts.ecLevel || "M").toUpperCase()
    };
  }

  /* --------------------------------------------------------------- render */
  /**
   * draw(canvas, text, { size, quietZone, dark, light, ecLevel })
   * Renders crisp modules at device pixel ratio; returns the encode result.
   */
  function draw(canvas, text, options) {
    if (!canvas) return null;
    var opts = options || {};
    var qr = encode(text, { ecLevel: opts.ecLevel || "M" });

    var quiet = opts.quietZone == null ? 4 : opts.quietZone;
    var total = qr.size + quiet * 2;
    var cssSize = Number(opts.size) || Math.round(canvas.getBoundingClientRect().width) || 232;
    var dpr = Math.min(window.devicePixelRatio || 1, 3);

    canvas.width = Math.round(cssSize * dpr);
    canvas.height = Math.round(cssSize * dpr);
    canvas.style.width = cssSize + "px";
    canvas.style.height = cssSize + "px";

    var ctx = canvas.getContext("2d");
    if (!ctx) return qr;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = opts.light || "#ffffff";
    ctx.fillRect(0, 0, cssSize, cssSize);
    ctx.fillStyle = opts.dark || "#0f172a";

    var cell = cssSize / total;
    for (var row = 0; row < qr.size; row++) {
      for (var col = 0; col < qr.size; col++) {
        if (!qr.modules[row][col]) continue;
        var x = Math.floor((col + quiet) * cell);
        var y = Math.floor((row + quiet) * cell);
        var w = Math.ceil((col + quiet + 1) * cell) - x;
        var h = Math.ceil((row + quiet + 1) * cell) - y;
        ctx.fillRect(x, y, w, h);
      }
    }
    return qr;
  }

  window.VP.qr = {
    encode: encode,
    draw: draw,
    capacityInBytes: function (version, ecLevel) {
      return dataCapacity(version, LEVELS[String(ecLevel || "M").toUpperCase()] || LEVELS.M);
    }
  };
})();
