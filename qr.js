/**
 * =========================================================================
 * LOKALER QR-CODE-GENERATOR (ISO/IEC 18004, Byte-Mode, ECC Level M)
 * Reines Vanilla JavaScript (ES6+) – 100 % Offline & ohne externe APIs
 * Unterstützt QR-Versionen 1 bis 10 (bis 213 UTF-8-Bytes, ideal für URLs)
 * =========================================================================
 */

(() => {
  'use strict';

  // GF(256) Tabellen mit primitivem Polynom 0x11D (x^8 + x^4 + x^3 + x^2 + 1)
  const EXP_TABLE = new Uint8Array(512);
  const LOG_TABLE = new Uint8Array(256);
  {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP_TABLE[i] = x;
      LOG_TABLE[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      EXP_TABLE[i] = EXP_TABLE[i - 255];
    }
  }

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP_TABLE[LOG_TABLE[a] + LOG_TABLE[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP_TABLE[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeRemainder(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const rem = new Uint8Array(ecCount);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      rem.copyWithin(0, 1);
      rem[ecCount - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecCount; j++) {
          rem[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return rem;
  }

  // Tabellen für Error Correction Level M (Versionen 1 bis 10)
  // Format: [version, totalCodewords, ecPerBlock, blocksGroup1, dataPerBlockG1, blocksGroup2, dataPerBlockG2, alignCoords]
  const VERSION_SPECS_M = [
    null,
    { v: 1, total: 26, ec: 10, g1: 1, d1: 16, g2: 0, d2: 0, align: [] },
    { v: 2, total: 44, ec: 16, g1: 1, d1: 28, g2: 0, d2: 0, align: [6, 18] },
    { v: 3, total: 70, ec: 26, g1: 1, d1: 44, g2: 0, d2: 0, align: [6, 22] },
    { v: 4, total: 100, ec: 18, g1: 2, d1: 32, g2: 0, d2: 0, align: [6, 26] },
    { v: 5, total: 134, ec: 24, g1: 2, d1: 43, g2: 0, d2: 0, align: [6, 30] },
    { v: 6, total: 172, ec: 16, g1: 4, d1: 27, g2: 0, d2: 0, align: [6, 34] },
    { v: 7, total: 196, ec: 18, g1: 4, d1: 31, g2: 0, d2: 0, align: [6, 22, 38] },
    { v: 8, total: 242, ec: 22, g1: 2, d1: 38, g2: 2, d2: 39, align: [6, 24, 42] },
    { v: 9, total: 292, ec: 22, g1: 3, d1: 36, g2: 2, d2: 37, align: [6, 26, 46] },
    { v: 10, total: 346, ec: 26, g1: 4, d1: 43, g2: 1, d2: 44, align: [6, 28, 50] }
  ];

  // 18-Bit Versions-Informationen für Versionen 7 bis 10 (ISO/IEC 18004 Annex D)
  const VERSION_INFO_BITS = {
    7: 0x07c94,
    8: 0x085bc,
    9: 0x09a99,
    10: 0x0a4d3
  };

  // 15-Bit Format-Informationen für EC-Level M (00) und Masken 0..7 (bereits XOR mit 0x5412)
  const FORMAT_INFO_M = [
    0x5412,
    0x5125,
    0x5e7c,
    0x5b4b,
    0x45f9,
    0x40ce,
    0x4f97,
    0x4aa0
  ];

  function utf8ToBytes(str) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.from(new TextEncoder().encode(str));
    }
    const bytes = [];
    const encoded = unescape(encodeURIComponent(str));
    for (let i = 0; i < encoded.length; i++) {
      bytes.push(encoded.charCodeAt(i));
    }
    return bytes;
  }

  function selectVersion(byteLength) {
    for (let v = 1; v < VERSION_SPECS_M.length; v++) {
      const spec = VERSION_SPECS_M[v];
      const totalDataCodewords = spec.g1 * spec.d1 + spec.g2 * spec.d2;
      const charCountBits = v <= 9 ? 8 : 16;
      const requiredBits = 4 + charCountBits + byteLength * 8;
      if (requiredBits <= totalDataCodewords * 8) {
        return spec;
      }
    }
    throw new Error('URL ist zu lang für QR-Code-Versionen 1–10 (max. 213 Bytes).');
  }

  function encodeDataCodewords(bytes, spec) {
    const totalDataCodewords = spec.g1 * spec.d1 + spec.g2 * spec.d2;
    const totalDataBits = totalDataCodewords * 8;
    const bits = [];

    const pushBits = (value, length) => {
      for (let i = length - 1; i >= 0; i--) {
        bits.push((value >>> i) & 1);
      }
    };

    // Byte-Mode Indicator: 0100
    pushBits(0b0100, 4);
    // Zeichenanzahl (8 Bit für V1-9, 16 Bit für V10)
    pushBits(bytes.length, spec.v <= 9 ? 8 : 16);
    // Nutzdaten-Bytes
    for (const b of bytes) {
      pushBits(b, 8);
    }

    // Terminator (bis zu 4 Null-Bits)
    const remaining = totalDataBits - bits.length;
    pushBits(0, Math.min(4, remaining));

    // Auf volle Byte-Grenze auffüllen
    while (bits.length % 8 !== 0) {
      bits.push(0);
    }

    // In Bytes umwandeln
    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) {
        byte = (byte << 1) | bits[i + j];
      }
      codewords.push(byte);
    }

    // Mit abwechselnden Pad-Bytes (0xEC, 0x11) auffüllen
    let padToggle = true;
    while (codewords.length < totalDataCodewords) {
      codewords.push(padToggle ? 0xec : 0x11);
      padToggle = !padToggle;
    }

    return codewords;
  }

  function interleaveBlocks(dataCodewords, spec) {
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;

    for (let i = 0; i < spec.g1; i++) {
      const block = dataCodewords.slice(offset, offset + spec.d1);
      offset += spec.d1;
      dataBlocks.push(block);
      ecBlocks.push(rsComputeRemainder(block, spec.ec));
    }
    for (let i = 0; i < spec.g2; i++) {
      const block = dataCodewords.slice(offset, offset + spec.d2);
      offset += spec.d2;
      dataBlocks.push(block);
      ecBlocks.push(rsComputeRemainder(block, spec.ec));
    }

    const result = [];
    const maxDataLen = Math.max(spec.d1, spec.d2);
    for (let col = 0; col < maxDataLen; col++) {
      for (let b = 0; b < dataBlocks.length; b++) {
        if (col < dataBlocks[b].length) {
          result.push(dataBlocks[b][col]);
        }
      }
    }
    for (let col = 0; col < spec.ec; col++) {
      for (let b = 0; b < ecBlocks.length; b++) {
        result.push(ecBlocks[b][col]);
      }
    }

    return result;
  }

  function createMatrix(size) {
    return {
      size,
      modules: Array.from({ length: size }, () => new Uint8Array(size)),
      isFunction: Array.from({ length: size }, () => new Uint8Array(size))
    };
  }

  function setFunctionModule(mat, row, col, isDark) {
    if (row < 0 || col < 0 || row >= mat.size || col >= mat.size) return;
    mat.modules[row][col] = isDark ? 1 : 0;
    mat.isFunction[row][col] = 1;
  }

  function drawFinderPattern(mat, topRow, leftCol) {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = topRow + r;
        const cc = leftCol + c;
        if (rr < 0 || cc < 0 || rr >= mat.size || cc >= mat.size) continue;
        const isDark =
          r >= 0 && r <= 6 && c >= 0 && c <= 6 &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setFunctionModule(mat, rr, cc, isDark);
      }
    }
  }

  function drawAlignmentPattern(mat, centerRow, centerCol) {
    for (let r = -2; r <= 2; r++) {
      for (let c = -2; c <= 2; c++) {
        const dist = Math.max(Math.abs(r), Math.abs(c));
        setFunctionModule(mat, centerRow + r, centerCol + c, dist !== 1);
      }
    }
  }

  function drawFunctionPatterns(mat, spec) {
    const size = mat.size;

    // 1. Timing Patterns (Zeile 6 und Spalte 6)
    for (let i = 0; i < size; i++) {
      setFunctionModule(mat, 6, i, i % 2 === 0);
      setFunctionModule(mat, i, 6, i % 2 === 0);
    }

    // 2. Drei Finder Patterns (+ Separator)
    drawFinderPattern(mat, 0, 0);
    drawFinderPattern(mat, 0, size - 7);
    drawFinderPattern(mat, size - 7, 0);

    // 3. Alignment Patterns
    const coords = spec.align;
    for (let i = 0; i < coords.length; i++) {
      for (let j = 0; j < coords.length; j++) {
        const r = coords[i];
        const c = coords[j];
        // Finder-Bereiche auslassen
        if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8)) {
          continue;
        }
        drawAlignmentPattern(mat, r, c);
      }
    }

    // 4. Format-Info-Plätze reservieren (+ Dark Module)
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        setFunctionModule(mat, 8, i, false);
        setFunctionModule(mat, i, 8, false);
      }
    }
    for (let i = 0; i < 8; i++) {
      setFunctionModule(mat, 8, size - 1 - i, false);
      setFunctionModule(mat, size - 1 - i, 8, false);
    }
    // Immer dunkles Modul bei (4*V + 9, 8) = (size - 8, 8)
    setFunctionModule(mat, size - 8, 8, true);

    // 5. Versions-Informationen für Version >= 7
    if (spec.v >= 7 && VERSION_INFO_BITS[spec.v] !== undefined) {
      const bits = VERSION_INFO_BITS[spec.v];
      for (let i = 0; i < 18; i++) {
        const bit = ((bits >>> i) & 1) === 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFunctionModule(mat, a, b, bit);
        setFunctionModule(mat, b, a, bit);
      }
    }
  }

  function drawFormatBits(mat, maskPattern) {
    const size = mat.size;
    const bits = FORMAT_INFO_M[maskPattern];

    // Links oben (Spalte 8, Zeilen 0..8 ohne 6) und (Zeile 8, Spalten 7..0 ohne 6)
    for (let i = 0; i <= 5; i++) {
      mat.modules[i][8] = (bits >>> i) & 1;
    }
    mat.modules[7][8] = (bits >>> 6) & 1;
    mat.modules[8][8] = (bits >>> 7) & 1;
    mat.modules[8][7] = (bits >>> 8) & 1;
    for (let i = 9; i < 15; i++) {
      mat.modules[8][14 - i] = (bits >>> i) & 1;
    }

    // Rechts oben (Zeile 8) & Links unten (Spalte 8)
    for (let i = 0; i < 8; i++) {
      mat.modules[8][size - 1 - i] = (bits >>> i) & 1;
    }
    for (let i = 8; i < 15; i++) {
      mat.modules[size - 15 + i][8] = (bits >>> i) & 1;
    }
    mat.modules[size - 8][8] = 1; // Dark module
  }

  function placeDataBits(mat, codewords) {
    const size = mat.size;
    let bitIndex = 0;
    const totalBits = codewords.length * 8;
    let upward = true;

    for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
      if (rightCol === 6) rightCol = 5; // Vertikale Timing-Spalte überspringen

      for (let step = 0; step < size; step++) {
        const row = upward ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const col = rightCol - dx;
          if (!mat.isFunction[row][col]) {
            let bit = 0;
            if (bitIndex < totalBits) {
              const cw = codewords[bitIndex >>> 3];
              bit = (cw >>> (7 - (bitIndex & 7))) & 1;
              bitIndex++;
            }
            mat.modules[row][col] = bit;
          }
        }
      }
      upward = !upward;
    }
  }

  function maskCondition(maskPattern, r, c) {
    switch (maskPattern) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function applyMask(mat, maskPattern) {
    const size = mat.size;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!mat.isFunction[r][c] && maskCondition(maskPattern, r, c)) {
          mat.modules[r][c] ^= 1;
        }
      }
    }
  }

  function computePenaltyScore(mat) {
    const size = mat.size;
    const m = mat.modules;
    let penalty = 0;

    // Regel 1: 5+ gleiche Module in Reihe (Zeilen & Spalten)
    for (let r = 0; r < size; r++) {
      let runColor = m[r][0];
      let runLen = 1;
      for (let c = 1; c < size; c++) {
        if (m[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = m[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }

    for (let c = 0; c < size; c++) {
      let runColor = m[0][c];
      let runLen = 1;
      for (let r = 1; r < size; r++) {
        if (m[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) penalty += 3 + (runLen - 5);
          runColor = m[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) penalty += 3 + (runLen - 5);
    }

    // Regel 2: 2x2 gleichfarbige Blöcke
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const val = m[r][c];
        if (val === m[r][c + 1] && val === m[r + 1][c] && val === m[r + 1][c + 1]) {
          penalty += 3;
        }
      }
    }

    // Regel 4: Verhältnis dunkler Module zu 50 %
    let darkCount = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (m[r][c]) darkCount++;
      }
    }
    const total = size * size;
    const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total);
    penalty += k * 10;

    return penalty;
  }

  /**
   * Erzeugt die QR-Code-Matrix (2D-Array von 0/1) für einen beliebigen Text/URL
   */
  function generateMatrix(text) {
    const bytes = utf8ToBytes(String(text || ''));
    const spec = selectVersion(bytes.length);
    const dataCodewords = encodeDataCodewords(bytes, spec);
    const fullCodewords = interleaveBlocks(dataCodewords, spec);

    const size = spec.v * 4 + 17;
    const baseMat = createMatrix(size);
    drawFunctionPatterns(baseMat, spec);
    placeDataBits(baseMat, fullCodewords);

    let bestMask = 0;
    let bestScore = Infinity;

    for (let mask = 0; mask < 8; mask++) {
      applyMask(baseMat, mask);
      drawFormatBits(baseMat, mask);
      const score = computePenaltyScore(baseMat);
      if (score < bestScore) {
        bestScore = score;
        bestMask = mask;
      }
      applyMask(baseMat, mask); // Rückgängig machen
    }

    applyMask(baseMat, bestMask);
    drawFormatBits(baseMat, bestMask);

    return {
      version: spec.v,
      size,
      modules: baseMat.modules
    };
  }

  /**
   * Rendert einen QR-Code als scharfes, skalierbares Inline-SVG (inkl. Quiet-Zone)
   */
  function generateSVG(text, options = {}) {
    const {
      quietZone = 4,
      darkColor = '#102821',
      lightColor = '#ffffff',
      ariaLabel = 'QR-Code zur App-Adresse'
    } = options;

    const qr = generateMatrix(text);
    const totalSize = qr.size + quietZone * 2;
    const pathParts = [];

    for (let r = 0; r < qr.size; r++) {
      for (let c = 0; c < qr.size; c++) {
        if (qr.modules[r][c]) {
          pathParts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
        }
      }
    }

    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalSize} ${totalSize}" role="img" aria-label="${ariaLabel.replace(/"/g, '&quot;')}" shape-rendering="crispEdges">`,
      `<rect width="${totalSize}" height="${totalSize}" fill="${lightColor}" rx="2"/>`,
      `<path d="${pathParts.join('')}" fill="${darkColor}"/>`,
      `</svg>`
    ].join('');
  }

  // Global bereitstellen (Browser + optional Node.js für Tests)
  const api = { generateMatrix, generateSVG };
  if (typeof window !== 'undefined') {
    window.LocalQRCode = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();

