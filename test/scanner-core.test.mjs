import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { ensureImageData } from './helpers/mock-dom.mjs';
import {
  ALL_SCANNER_GRADERS,
  CARD_LADDER_CSV_HEADERS,
  buildCardLadderCertCsv,
  escapeCsvCell,
  parseScannerBarcode,
  sanitizeCsvTextCell,
} from '../src/scanner/graders.js';
import {
  LIVE_TARGET_ROI,
  buildMultiSlabWorkerScript,
  createMultiSlabScanner,
  createMultiSlabWorkerBridge,
  detectCandidateLabels,
  estimateSlabBox,
  gammaContrast,
  getLiveTargetRoi,
  measureHorizSharpness,
  padWhite,
} from '../src/scanner/multi-slab.js';
import {
  buildAvcCodec,
  buildHevcCodec,
  computeLuckyWindowPlan,
  createLuckyFrameSelector,
  decodeVideoWithWebCodecs,
  demuxMp4,
} from '../src/scanner/video.js';

const ImageDataCtor = ensureImageData();

function makeRgba(w, h, r = 128, g = 128, b = 128) {
  const img = new ImageDataCtor(w, h);
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = r;
    img.data[i + 1] = g;
    img.data[i + 2] = b;
    img.data[i + 3] = 255;
  }
  return img;
}

function fillRect(img, x0, y0, w, h, r, g, b) {
  const x1 = Math.min(img.width, Math.round(x0 + w));
  const y1 = Math.min(img.height, Math.round(y0 + h));
  for (let y = Math.max(0, Math.round(y0)); y < y1; y++) {
    for (let x = Math.max(0, Math.round(x0)); x < x1; x++) {
      const i = (y * img.width + x) * 4;
      img.data[i] = r;
      img.data[i + 1] = g;
      img.data[i + 2] = b;
      img.data[i + 3] = 255;
    }
  }
}

function drawFromImg(src, sx, sy, sw, sh, dw, dh) {
  const out = new ImageDataCtor(dw, dh);
  for (let y = 0; y < dh; y++) {
    const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(sy + (y / dh) * sh)));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(sx + (x / dw) * sw)));
      const si = (y0 * src.width + x0) * 4;
      const di = (y * dw + x) * 4;
      out.data[di] = src.data[si];
      out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2];
      out.data[di + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Synthetic ISO-BMFF MP4 builder for demuxMp4 tests
// ---------------------------------------------------------------------------
function concatBytes(...parts) {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function makeBox(type, payload) {
  const out = new Uint8Array(8 + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function makeSyntheticMp4({
  rotation = 0,
  codedWidth = 1920,
  codedHeight = 1080,
  codecType = 'avc1',
  sampleCount = 4,
} = {}) {
  // tkhd v0: 4 (ver/flags) + 20 (times/id/dur) + 16 (reserved/layer/vol) + 36 (matrix) + 8 (w/h) = 84 bytes
  const tkhdPayload = new Uint8Array(84);
  const tkhdDv = new DataView(tkhdPayload.buffer);
  const rad = (rotation * Math.PI) / 180;
  const a = Math.round(Math.cos(rad) * 65536);
  const b = Math.round(Math.sin(rad) * 65536);
  const matrixOff = 4 + 20 + 16;
  tkhdDv.setInt32(matrixOff, a, false);
  tkhdDv.setInt32(matrixOff + 4, b, false);
  tkhdDv.setInt32(matrixOff + 12, -b, false);
  tkhdDv.setInt32(matrixOff + 16, a, false);
  tkhdDv.setInt32(matrixOff + 32, 0x40000000, false);

  // mdhd v0: 4 (ver/flags) + 8 (times) + 4 (timescale) + 4 (duration) + 4 (lang/qual) = 24 bytes
  const mdhdPayload = new Uint8Array(24);
  const mdhdDv = new DataView(mdhdPayload.buffer);
  mdhdDv.setUint32(12, 30000, false);
  mdhdDv.setUint32(16, sampleCount * 1000, false);

  // hdlr: 4 (ver/flags) + 4 (predef) + 4 ('vide') + 12 (reserved)
  const hdlrPayload = new Uint8Array(24);
  hdlrPayload[8] = 'v'.charCodeAt(0);
  hdlrPayload[9] = 'i'.charCodeAt(0);
  hdlrPayload[10] = 'd'.charCodeAt(0);
  hdlrPayload[11] = 'e'.charCodeAt(0);

  // Sample entry (avc1/avcC or hvc1/hvcC)
  let configBox;
  if (codecType === 'hvc1') {
    const hvcc = new Uint8Array([
      0x01, 0x01, 0x60, 0x00, 0x00, 0x00, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00, 0x78,
    ]);
    configBox = makeBox('hvcC', hvcc);
  } else {
    const avcc = new Uint8Array([0x01, 0x64, 0x00, 0x28, 0xff, 0xe1, 0x00, 0x02, 0x67, 0x64]);
    configBox = makeBox('avcC', avcc);
  }
  const entryHeader = new Uint8Array(78);
  const ehDv = new DataView(entryHeader.buffer);
  ehDv.setUint16(24, codedWidth, false);
  ehDv.setUint16(26, codedHeight, false);
  const sampleEntry = makeBox(codecType, concatBytes(entryHeader, configBox));
  const stsdHeader = new Uint8Array(8);
  new DataView(stsdHeader.buffer).setUint32(4, 1, false);
  const stsd = makeBox('stsd', concatBytes(stsdHeader, sampleEntry));

  // stts: 1 entry -> sampleCount samples, delta 1000
  const sttsPayload = new Uint8Array(16);
  const sttsDv = new DataView(sttsPayload.buffer);
  sttsDv.setUint32(4, 1, false);
  sttsDv.setUint32(8, sampleCount, false);
  sttsDv.setUint32(12, 1000, false);

  // ctts: 1 entry -> sampleCount samples, offset 500 (tests minPts normalization)
  const cttsPayload = new Uint8Array(16);
  const cttsDv = new DataView(cttsPayload.buffer);
  cttsDv.setUint32(4, 1, false);
  cttsDv.setUint32(8, sampleCount, false);
  cttsDv.setInt32(12, 500, false);

  // stss: sample 1 is keyframe
  const stssPayload = new Uint8Array(12);
  const stssDv = new DataView(stssPayload.buffer);
  stssDv.setUint32(4, 1, false);
  stssDv.setUint32(8, 1, false);

  // stsc: 1 entry -> firstChunk=1, samplesPerChunk=sampleCount
  const stscPayload = new Uint8Array(20);
  const stscDv = new DataView(stscPayload.buffer);
  stscDv.setUint32(4, 1, false);
  stscDv.setUint32(8, 1, false);
  stscDv.setUint32(12, sampleCount, false);
  stscDv.setUint32(16, 1, false);

  // stsz: uniform sample size 16 bytes
  const stszPayload = new Uint8Array(12);
  const stszDv = new DataView(stszPayload.buffer);
  stszDv.setUint32(4, 16, false);
  stszDv.setUint32(8, sampleCount, false);

  // Placeholder stco (patched once we know mdat data offset)
  const stcoPayload = new Uint8Array(12);
  const stcoDv = new DataView(stcoPayload.buffer);
  stcoDv.setUint32(4, 1, false);
  stcoDv.setUint32(8, 0, false);

  const buildFile = (mdatDataOff) => {
    stcoDv.setUint32(8, mdatDataOff, false);
    const stbl = makeBox('stbl', concatBytes(
      stsd,
      makeBox('stts', sttsPayload),
      makeBox('ctts', cttsPayload),
      makeBox('stss', stssPayload),
      makeBox('stsc', stscPayload),
      makeBox('stsz', stszPayload),
      makeBox('stco', stcoPayload),
    ));
    const minf = makeBox('minf', stbl);
    const mdia = makeBox('mdia', concatBytes(makeBox('mdhd', mdhdPayload), makeBox('hdlr', hdlrPayload), minf));
    const trak = makeBox('trak', concatBytes(makeBox('tkhd', tkhdPayload), mdia));
    const moov = makeBox('moov', trak);
    const ftyp = makeBox('ftyp', new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]));
    const mdat = makeBox('mdat', new Uint8Array(sampleCount * 16));
    return { bytes: concatBytes(ftyp, moov, mdat), mdatDataOffset: ftyp.length + moov.length + 8 };
  };

  const pass1 = buildFile(0);
  return buildFile(pass1.mdatDataOffset).bytes.buffer;
}

describe('scanner/graders: multi-grader parsing (PSA/CGC/BGS/SGC/TAG/ACE) & Card Ladder CSV', () => {
  it('parses URLs and bare slab barcodes cleanly across all 6 graders with disambiguation', () => {
    // Explicit URLs always win
    assert.deepEqual(
      parseScannerBarcode('https://www.beckett.com/grading/card-lookup?item_id=0015432109&item_type=BGS', 'QRCode', ALL_SCANNER_GRADERS),
      { grader: 'BGS', cert: '0015432109' },
    );
    assert.deepEqual(
      parseScannerBarcode('https://beckett.com/grading/cert/12345678', 'QRCode', ALL_SCANNER_GRADERS),
      { grader: 'BGS', cert: '12345678' },
    );
    assert.deepEqual(
      parseScannerBarcode('https://gosgc.com/cert-code-lookup?cert=4829103', 'QRCode', ALL_SCANNER_GRADERS),
      { grader: 'SGC', cert: '4829103' },
    );
    assert.deepEqual(
      parseScannerBarcode('https://sgccard.com/cert/1234567-001', 'QRCode', ALL_SCANNER_GRADERS),
      { grader: 'SGC', cert: '1234567-001' },
    );
    assert.deepEqual(
      parseScannerBarcode('https://www.psacard.com/cert/87654321/psa', 'QRCode', ALL_SCANNER_GRADERS),
      { grader: 'PSA', cert: '87654321' },
    );
    assert.deepEqual(
      parseScannerBarcode('https://my.taggrading.com/card/a1234567', 'QRCode', ALL_SCANNER_GRADERS),
      { grader: 'TAG', cert: 'A1234567' },
    );
    assert.deepEqual(
      parseScannerBarcode('https://www.cgccards.com/certlookup/4012345678/', 'QRCode', ALL_SCANNER_GRADERS),
      { grader: 'CGC', cert: '4012345678' },
    );
    assert.deepEqual(
      parseScannerBarcode('https://acegrading.com/cert/987654', 'QRCode', ALL_SCANNER_GRADERS),
      { grader: 'ACE', cert: '987654' },
    );

    // Disjoint bare numeric space when ALL_SCANNER_GRADERS enabled simultaneously
    assert.deepEqual(parseScannerBarcode('0015432109', 'Code128', ALL_SCANNER_GRADERS), { grader: 'BGS', cert: '0015432109' });
    assert.deepEqual(parseScannerBarcode('4012345678', 'Code128', ALL_SCANNER_GRADERS), { grader: 'CGC', cert: '4012345678' });
    assert.deepEqual(parseScannerBarcode('123456789', 'Code128', ALL_SCANNER_GRADERS), { grader: 'PSA', cert: '123456789' });
    assert.deepEqual(parseScannerBarcode('87654321', 'ITF', ALL_SCANNER_GRADERS), { grader: 'PSA', cert: '87654321' });
    assert.deepEqual(parseScannerBarcode('4829103', 'Code128', ALL_SCANNER_GRADERS), { grader: 'SGC', cert: '4829103' });
    assert.deepEqual(parseScannerBarcode('1234567-001', 'Code128', ALL_SCANNER_GRADERS), { grader: 'SGC', cert: '1234567-001' });

    // Reject narrow 1x PSA leading-zero 9-digit misreads even when BGS is enabled
    assert.equal(parseScannerBarcode('036685012', 'Code128', ALL_SCANNER_GRADERS), null);

    // Single-grader toggles unlock overlapping numeric lengths cleanly
    assert.deepEqual(parseScannerBarcode('1234567', 'Code128', { PSA: true }), { grader: 'PSA', cert: '1234567' });
    assert.deepEqual(parseScannerBarcode('1234567890', 'Code128', { BGS: true }), { grader: 'BGS', cert: '1234567890' });
    assert.deepEqual(parseScannerBarcode('12345678', 'Code128', { BGS: true }), { grader: 'BGS', cert: '12345678' });
    assert.deepEqual(parseScannerBarcode('555444', 'Code39', { ACE: true }), { grader: 'ACE', cert: '555444' });
    assert.equal(parseScannerBarcode('0015432109', 'Code39', { BGS: true }), null);
  });

  it('builds RFC-4180 Card Ladder Cert CSV with grader mapping, skipped reporting, and formula neutralization', () => {
    const res = buildCardLadderCertCsv([
      { grader: 'PSA', cert: '123456789', datePurchased: '2026-12-01', investment: 250, notes: 'Clean, "mint"\nbox 1' },
      { grader: 'BGS', cert: '0015432109', notes: '=HYPERLINK("http://evil")' },
      { grader: 'CGC', cert: '4012345678', investment: '120.50', notes: '+cmd' },
      { grader: 'SGC', cert: '1234567-001', notes: '-1+1' },
      { grader: 'PSA', cert: '123456789', notes: 'dup' },
      { grader: 'TAG', cert: 'A1234567', notes: 'unsupported' },
      { grader: 'ACE', cert: '987654', notes: 'unsupported' },
      { grader: 'PSA', cert: '1234567', notes: 'too short for Card Ladder PSA' },
      { grader: 'BGS', cert: 'ABC123', notes: 'non-numeric' },
    ], { datePurchased: '2026-12-22', lineEnding: '\n' });

    assert.equal(res.imported.length, 4);
    assert.equal(res.skipped.length, 5);
    assert.deepEqual(res.skipped.map((s) => s.reason), [
      'duplicate',
      'unsupported_grader',
      'unsupported_grader',
      'invalid_cert',
      'invalid_cert',
    ]);

    const lines = res.csv.split('\n');
    assert.equal(lines[0], CARD_LADDER_CSV_HEADERS.join(','));
    assert.equal(lines[1], '2026-12-01,123456789,PSA,250,"Clean, ""mint""');
    assert.equal(lines[2], 'box 1"');
    assert.equal(lines[3], '2026-12-22,0015432109,Beckett,,"\'=HYPERLINK(""http://evil"")"');
    assert.equal(lines[4], '2026-12-22,4012345678,CGC,120.50,\'+cmd');
    assert.equal(lines[5], '2026-12-22,1234567-001,SGC,,\'-1+1');

    assert.equal(sanitizeCsvTextCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(escapeCsvCell('a,b"c'), '"a,b""c"');
  });
});

describe('scanner/multi-slab: sharpness, preprocessing, candidate labels, multi-pass & worker', () => {
  it('measureHorizSharpness detects edge energy and spatial tile peak', () => {
    const flat = makeRgba(300, 300, 120, 120, 120);
    const flatScore = measureHorizSharpness(flat);
    assert.equal(flatScore.global, 0);
    assert.equal(flatScore.maxTile, 0);

    // Draw sharp vertical barcode stripes (3px wide bars) in the top-left tile (tile 0)
    const striped = makeRgba(300, 300, 240, 240, 240);
    for (let x = 10; x < 90; x += 6) {
      fillRect(striped, x, 10, 3, 80, 10, 10, 10);
    }
    const sharpScore = measureHorizSharpness(striped);
    assert.ok(sharpScore.global > 0);
    assert.ok(sharpScore.tiles[0] > 1000);
    assert.equal(Math.fround(sharpScore.maxTile), sharpScore.tiles[0]);
    assert.equal(sharpScore.tiles[8], 0);
  });

  it('gammaContrast and padWhite preserve geometry and brighten midtones / white quiet zones', () => {
    const src = makeRgba(20, 10, 100, 100, 100);
    fillRect(src, 0, 0, 10, 10, 40, 40, 40);
    fillRect(src, 10, 0, 10, 10, 200, 200, 200);
    const stretched = gammaContrast(src, 0.5);
    assert.equal(stretched.width, 20);
    assert.equal(stretched.height, 10);
    assert.equal(stretched._isGray, true);
    assert.equal(stretched.data[0], 0);
    assert.equal(stretched.data[10 * 4], 255);

    const padded = padWhite(stretched, 8, 4);
    assert.equal(padded.width, 36);
    assert.equal(padded.height, 18);
    assert.equal(padded.data[0], 255);
    // Inner pixel (0,0) shifted to (8,4)
    assert.equal(padded.data[(4 * 36 + 8) * 4], 0);
  });

  it('detectCandidateLabels finds synthetic PSA (with wide split), CGC, and SGC tuxedo labels', () => {
    const img = makeRgba(900, 700, 95, 95, 95);

    // 1. Wide double-PSA red-bordered banner (aspect ~ 6.0 -> splits into 2 PSA labels)
    fillRect(img, 40, 40, 480, 80, 220, 30, 30);
    fillRect(img, 54, 54, 452, 52, 240, 240, 240);

    // 2. CGC bright label box with dark black header above (sides are mid-gray 95)
    fillRect(img, 100, 220, 240, 24, 20, 20, 20);
    fillRect(img, 100, 244, 240, 76, 235, 235, 235);

    // 3. SGC tuxedo label: bright white box surrounded on top, left, and right by black foam
    fillRect(img, 460, 400, 280, 130, 15, 15, 15);
    fillRect(img, 490, 428, 220, 72, 245, 245, 245);

    const labels = detectCandidateLabels(img, ALL_SCANNER_GRADERS);
    const psaLabels = labels.filter((l) => l.grader === 'PSA');
    const cgcLabels = labels.filter((l) => l.grader === 'CGC');
    const sgcLabels = labels.filter((l) => l.grader === 'SGC');

    assert.equal(psaLabels.length, 2, `expected 2 split PSA labels, got ${JSON.stringify(psaLabels)}`);
    assert.equal(cgcLabels.length, 1, `expected 1 CGC label, got ${JSON.stringify(cgcLabels)}`);
    assert.equal(sgcLabels.length, 1, `expected 1 SGC label, got ${JSON.stringify(sgcLabels)}`);
  });

  it('estimateSlabBox computes clamped slab bounds from labelBox and barcodeBox', () => {
    const fromLabel = estimateSlabBox('PSA', { x: 100, y: 120, w: 120, h: 30 }, { x: 80, y: 80, w: 200, h: 60 }, 1000, 1000);
    assert.ok(fromLabel.w > 200 && fromLabel.h > fromLabel.w);
    assert.ok(fromLabel.x >= 0 && fromLabel.y >= 0);

    const fromQr = estimateSlabBox('TAG', { x: 400, y: 80, w: 50, h: 50 }, null, 1000, 1000);
    assert.ok(fromQr.w > 200 && fromQr.x < 400);

    const clamped = estimateSlabBox('CGC', { x: 5, y: 5, w: 200, h: 40 }, null, 300, 300);
    assert.equal(clamped.x, 0);
    assert.equal(clamped.y, 0);
    assert.ok(clamped.w <= 300 && clamped.h <= 300);
  });

  it('createMultiSlabScanner runs Pass 1 dedup, Pass 2 unread label recovery, and Pass 3 TAG QR', async () => {
    const img = makeRgba(600, 500, 110, 110, 110);
    // Synthetic PSA label so Pass 2 triggers on it when Pass 1 misses it
    fillRect(img, 60, 60, 220, 70, 220, 25, 25);
    fillRect(img, 74, 74, 192, 42, 240, 240, 240);

    const scanner = createMultiSlabScanner({ drawRegion: drawFromImg });
    let pass2Seen = false;
    let pass3Seen = false;

    const dec = {
      readDetailed: async (imageData, opts) => {
        // Pass 1 full-width band returns a BGS hit (repeated across overlapping bands -> should dedupe)
        if (imageData.width === 600 && opts.formats.includes('Code128')) {
          return [{
            text: '0015432109',
            format: 'Code128',
            position: {
              topLeft: { x: 380, y: 300 },
              topRight: { x: 520, y: 300 },
              bottomRight: { x: 520, y: 340 },
              bottomLeft: { x: 380, y: 340 },
            },
          }];
        }
        // Pass 2 upscaled padded label crop recovers the unread PSA label
        if (opts.minLineCount === 2 && !pass2Seen) {
          pass2Seen = true;
          return [{
            text: '123456789',
            format: 'Code128',
            position: {
              topLeft: { x: 120, y: 60 },
              topRight: { x: 420, y: 60 },
              bottomRight: { x: 420, y: 120 },
              bottomLeft: { x: 120, y: 120 },
            },
          }];
        }
        // Pass 3 thorough TAG frosted QR pass
        if (opts.formats.length === 1 && opts.formats[0] === 'QRCode' && !pass3Seen) {
          pass3Seen = true;
          return [{
            text: 'https://my.taggrading.com/card/Z7654321',
            format: 'QRCode',
            position: {
              topLeft: { x: 200, y: 100 },
              topRight: { x: 280, y: 100 },
              bottomRight: { x: 280, y: 180 },
              bottomLeft: { x: 200, y: 180 },
            },
          }];
        }
        return [];
      },
    };

    const res = await scanner.scanMultiSlabCanvas(dec, img, {
      allowed: ALL_SCANNER_GRADERS,
      thorough: true,
      scanLabels: true,
    });
    assert.equal(pass2Seen, true, 'Pass 2 should run on unread PSA candidate label');
    assert.equal(pass3Seen, true, 'Pass 3 should run for TAG QR when thorough=true');
    assert.equal(res.candidateLabels.length, 1);
    assert.equal(res.detections.length, 3);
    assert.deepEqual(
      res.detections.map((d) => `${d.grader}:${d.cert}`).sort(),
      ['BGS:0015432109', 'PSA:123456789', 'TAG:Z7654321'],
    );
    const psaHit = res.detections.find((d) => d.grader === 'PSA');
    assert.ok(psaHit.labelBox, 'PSA hit from Pass 2 must retain matched labelBox');
  });

  it('buildMultiSlabWorkerScript executes in Node worker_threads with zero ReferenceError across all graders', async () => {
    const mockZxing = `
      self.ZXingWASM = {
        async prepareZXingModule() {},
        async readBarcodes(imgData) {
          if (imgData.width < 240) {
            return [
              { text: '4012345678', format: 'Code128', position: { topLeft: { x: 10, y: 10 }, topRight: { x: 100, y: 10 }, bottomRight: { x: 100, y: 30 }, bottomLeft: { x: 10, y: 30 } } },
            ];
          }
          if (imgData.width !== 240) return [];
          return [
            { text: '123456789', format: 'Code128', position: { topLeft: { x: 10, y: 10 }, topRight: { x: 90, y: 10 }, bottomRight: { x: 90, y: 30 }, bottomLeft: { x: 10, y: 30 } } },
            { text: '0015432109', format: 'Code128', position: { topLeft: { x: 110, y: 10 }, topRight: { x: 210, y: 10 }, bottomRight: { x: 210, y: 30 }, bottomLeft: { x: 110, y: 30 } } },
            { text: '4829103', format: 'Code128', position: { topLeft: { x: 10, y: 50 }, topRight: { x: 90, y: 50 }, bottomRight: { x: 90, y: 70 }, bottomLeft: { x: 10, y: 70 } } },
            { text: '4012345678', format: 'Code128', position: { topLeft: { x: 110, y: 50 }, topRight: { x: 210, y: 50 }, bottomRight: { x: 210, y: 70 }, bottomLeft: { x: 110, y: 70 } } },
          ];
        },
      };
    `;
    const workerScript = buildMultiSlabWorkerScript(mockZxing);
    assert.equal(/\b__name\s*\(/.test(workerScript), false, 'worker script must not contain __name(');

    const runner = `
      import { parentPort } from 'node:worker_threads';
      globalThis.self = globalThis;
      globalThis.ImageData = class ImageData {
        constructor(a, b, c) {
          if (a instanceof Uint8ClampedArray) {
            this.data = a;
            this.width = b;
            this.height = c ?? (a.length / (4 * b));
          } else {
            this.width = a;
            this.height = b;
            this.data = new Uint8ClampedArray(a * b * 4);
          }
        }
      };
      globalThis.self.postMessage = (m) => parentPort.postMessage(m);
      parentPort.on('message', (data) => {
        if (typeof globalThis.self.onmessage === 'function') globalThis.self.onmessage({ data });
      });
    ` + workerScript;

    const worker = new Worker(runner, { eval: true });
    const nextMsg = () => new Promise((resolve, reject) => {
      const onMsg = (m) => { worker.off('error', onErr); resolve(m); };
      const onErr = (e) => { worker.off('message', onMsg); reject(e); };
      worker.once('message', onMsg);
      worker.once('error', onErr);
    });

    try {
      const readyP = nextMsg();
      worker.postMessage({ type: 'init', wasmBinary: new ArrayBuffer(8), zxOptions: {} });
      const ready = await readyP;
      assert.equal(ready.type, 'ready');

      const src = makeRgba(240, 120, 180, 180, 180);
      const copy = new Uint8ClampedArray(src.data).buffer;
      const resP = nextMsg();
      worker.postMessage({
        type: 'scan',
        id: 1,
        rgba: copy,
        w: 240,
        h: 120,
        opts: { allowed: ALL_SCANNER_GRADERS, thorough: false, scanLabels: false },
      }, [copy]);
      const msg = await resP;
      assert.equal(msg.type, 'result', `unexpected worker response: ${JSON.stringify(msg)}`);
      assert.equal(msg.roiHit, false);
      assert.deepEqual(
        msg.detections.map((d) => `${d.grader}:${d.cert}`).sort(),
        ['BGS:0015432109', 'CGC:4012345678', 'PSA:123456789', 'SGC:4829103'],
      );

      // Pass targetRoi + seenKeys through worker_threads with zero ReferenceError
      const copy2 = new Uint8ClampedArray(src.data).buffer;
      const roiP = nextMsg();
      worker.postMessage({
        type: 'scan',
        id: 2,
        rgba: copy2,
        w: 240,
        h: 120,
        opts: {
          allowed: ALL_SCANNER_GRADERS,
          thorough: false,
          scanLabels: false,
          targetRoi: LIVE_TARGET_ROI,
          seenKeys: ['PSA:123456789'],
        },
      }, [copy2]);
      const roiMsg = await roiP;
      assert.equal(roiMsg.type, 'result', `unexpected ROI worker response: ${JSON.stringify(roiMsg)}`);
      assert.equal(roiMsg.roiHit, true);
      assert.ok(roiMsg.detections.some((d) => d.grader === 'CGC' && d.cert === '4012345678'));
    } finally {
      await worker.terminate();
    }
  });

  it('Pass 0 targetRoi early-exits without full-frame readback and falls back cleanly when seenKeys already contains ROI cert', async () => {
    const drawCalls = [];
    const scanner = createMultiSlabScanner({
      drawRegion: (src, sx, sy, sw, sh, dw, dh) => {
        drawCalls.push({ sx, sy, sw, sh, dw, dh });
        return makeRgba(dw, dh, 200, 200, 200);
      },
      yieldDecode: () => Promise.resolve(),
    });
    const frame = makeRgba(1000, 500, 120, 120, 120);
    const dec = {
      readDetailed: async (img) => {
        // ROI crop is ~720x180; full frame band is 1000x...
        if (img.width <= 800) {
          return [{
            text: '123456789',
            format: 'Code128',
            position: {
              topLeft: { x: 100, y: 40 },
              topRight: { x: 260, y: 40 },
              bottomRight: { x: 260, y: 72 },
              bottomLeft: { x: 100, y: 72 },
            },
          }];
        }
        return [{
          text: '4012345678',
          format: 'Code128',
          position: {
            topLeft: { x: 30, y: 20 },
            topRight: { x: 200, y: 20 },
            bottomRight: { x: 200, y: 55 },
            bottomLeft: { x: 30, y: 55 },
          },
        }];
      },
    };

    // 1. New hit inside targetRoi -> early exit before full-frame readback
    const res1 = await scanner.scanMultiSlabCanvas(dec, frame, {
      allowed: ALL_SCANNER_GRADERS,
      targetRoi: LIVE_TARGET_ROI,
      seenKeys: [],
    });
    assert.equal(res1.roiHit, true);
    assert.equal(res1.detections.length, 1);
    assert.equal(res1.detections[0].cert, '123456789');
    assert.equal(Math.round(res1.detections[0].barcodeBox.x), Math.floor(1000 * LIVE_TARGET_ROI.x) + 100);
    assert.equal(Math.round(res1.detections[0].barcodeBox.y), Math.floor(500 * LIVE_TARGET_ROI.y) + 40);
    assert.ok(drawCalls.every((c) => c.sw < 1000), `expected Pass 0 early-exit to avoid full-frame readback, got ${JSON.stringify(drawCalls)}`);

    // 2. When center cert is already in seenKeys -> falls through to full-frame and finds outer CGC cert
    drawCalls.length = 0;
    const res2 = await scanner.scanMultiSlabCanvas(dec, frame, {
      allowed: ALL_SCANNER_GRADERS,
      targetRoi: LIVE_TARGET_ROI,
      seenKeys: ['PSA:123456789'],
    });
    assert.equal(res2.roiHit, false);
    assert.ok(drawCalls.some((c) => c.sw === 1000 && c.sh === 500), 'should fall back to full-frame readback');
    assert.deepEqual(
      res2.detections.map((d) => `${d.grader}:${d.cert}`).sort(),
      ['CGC:4012345678', 'PSA:123456789'],
    );
  });

  it('createMultiSlabWorkerBridge falls back cleanly to main thread when Worker is unavailable', async () => {
    const bridge = createMultiSlabWorkerBridge({
      getDecoder: async () => ({
        readDetailed: async () => [{
          text: '123456789',
          format: 'Code128',
          position: { topLeft: { x: 10, y: 10 }, topRight: { x: 100, y: 10 }, bottomRight: { x: 100, y: 30 }, bottomLeft: { x: 10, y: 30 } },
        }],
      }),
    });
    const img = makeRgba(200, 120, 150, 150, 150);
    const res = await bridge.scan(img, { thorough: false, scanLabels: false, targetRoi: LIVE_TARGET_ROI, seenKeys: [] });
    assert.equal(res.backend, 'main');
    assert.equal(res.roiHit, true);
    assert.equal(bridge.isWorkerActive(), false);
    assert.equal(res.detections.length, 1);
    assert.equal(res.detections[0].cert, '123456789');
    bridge.terminate();
  });

  it('getLiveTargetRoi keeps a ~3.0–3.6:1 barcode aspect ratio in the upper portion of portrait and landscape frames', () => {
    assert.deepEqual(getLiveTargetRoi(0, 0), LIVE_TARGET_ROI);
    assert.deepEqual(getLiveTargetRoi(-10, 100), LIVE_TARGET_ROI);
    assert.deepEqual(getLiveTargetRoi(NaN, 100), LIVE_TARGET_ROI);

    const cases = [
      [1080, 1920], // 9:16 portrait iPhone
      [1440, 1920], // 3:4 portrait iPhone
      [1000, 1000], // 1:1 square
      [1200, 900],  // 4:3 landscape
      [1600, 1000], // 16:10 landscape
      [1920, 1080], // 16:9 landscape
    ];
    for (const [w, h] of cases) {
      const roi = getLiveTargetRoi(w, h);
      assert.ok(roi.x > 0 && roi.y >= 0.12 && roi.w > 0 && roi.h > 0, `valid bounds for ${w}x${h}`);
      assert.ok(Math.abs((roi.x * 2 + roi.w) - 1) < 1e-3, `horizontally centered for ${w}x${h}`);
      assert.ok(roi.y + roi.h / 2 < 0.5, `upper-frame center for ${w}x${h}`);
      if (w / h < 1.2) {
        assert.ok(roi.y + roi.h <= 0.4001, `portrait ROI within top 40% band for ${w}x${h}: got ${roi.y + roi.h}`);
      } else {
        assert.ok(roi.y + roi.h <= 0.5001, `landscape ROI within top 50% band for ${w}x${h}: got ${roi.y + roi.h}`);
      }
      const visualRatio = (roi.w * w) / (roi.h * h);
      assert.ok(visualRatio >= 3.0 && visualRatio <= 3.6, `visual ratio ${visualRatio.toFixed(2)} out of range for ${w}x${h}`);
    }
    assert.deepEqual(getLiveTargetRoi(1600, 1000), { x: 0.14, y: 0.12, w: 0.72, h: 0.36 });
  });
});

describe('scanner/video: ISO-BMFF demuxMp4, rotation handling & lucky-frame window selection', () => {
  it('demuxMp4 parses AVC & HEVC tracks, sample tables, ctts normalization, and tkhd rotation matrices', () => {
    for (const rot of [0, 90, 180, 270]) {
      const buf = makeSyntheticMp4({ rotation: rot, codedWidth: 1920, codedHeight: 1080, codecType: 'avc1', sampleCount: 4 });
      const track = demuxMp4(buf);
      assert.ok(track, `demuxMp4 should parse rotation=${rot}`);
      assert.equal(track.codec, 'avc1.640028');
      assert.equal(track.rotation, rot);
      const swapped = rot === 90 || rot === 270;
      assert.equal(track.width, swapped ? 1080 : 1920);
      assert.equal(track.height, swapped ? 1920 : 1080);
      assert.equal(track.samples.length, 4);
      assert.equal(track.samples[0].isKey, true);
      assert.equal(track.samples[1].isKey, false);
      assert.equal(track.samples[0].timestampUs, 0, 'minPts should normalize first PTS to 0');
      assert.equal(track.samples[1].timestampUs, 33333);
      assert.equal(track.samples[0].size, 16);
      assert.ok(Math.abs(track.durationSec - 4 / 30) < 1e-6);
    }

    const hevcBuf = makeSyntheticMp4({ rotation: 90, codedWidth: 3840, codedHeight: 2160, codecType: 'hvc1', sampleCount: 2 });
    const hevcTrack = demuxMp4(hevcBuf);
    assert.ok(hevcTrack);
    assert.ok(hevcTrack.codec.startsWith('hvc1.1.6.L120.90'), `got ${hevcTrack.codec}`);
    assert.equal(hevcTrack.width, 2160);
    assert.equal(hevcTrack.height, 3840);

    assert.equal(buildAvcCodec('avc1', null), 'avc1.640028');
    assert.equal(buildHevcCodec('hvc1', null), 'hvc1.1.6.L120.90');
  });

  it('demuxMp4 handles invalid, empty, and truncated inputs gracefully without throwing', () => {
    assert.equal(demuxMp4(null), null);
    assert.equal(demuxMp4(new ArrayBuffer(0)), null);
    assert.equal(demuxMp4(new ArrayBuffer(4)), null);
    assert.equal(demuxMp4(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])), null);

    // Truncated valid MP4 should return null cleanly
    const full = new Uint8Array(makeSyntheticMp4({ rotation: 90 }));
    assert.equal(demuxMp4(full.slice(0, 64).buffer), null);
  });

  it('computeLuckyWindowPlan and createLuckyFrameSelector retain sharpest bounded frames in chronological order', () => {
    const planShort = computeLuckyWindowPlan(2.0);
    assert.equal(planShort.winCount, 8);
    const planLong = computeLuckyWindowPlan(60.0);
    assert.equal(planLong.winCount, 44);

    const sel = createLuckyFrameSelector(4.0);
    // Window 0: initial 20 -> 20.5 ignored (<= 1.05x) -> 50 upgrades and cancels previous
    const r1 = sel.consider(0.1, 20, { blob: 'b1' });
    assert.equal(r1.upgraded, true);
    const r2 = sel.consider(0.2, 20.5, { blob: 'b2' });
    assert.equal(r2.upgraded, false);
    const r3 = sel.consider(0.25, 50, { blob: 'b3' });
    assert.equal(r3.upgraded, true);
    assert.equal(r1.entry.cancelled, true);

    // Add frames across other windows out of order
    sel.consider(3.2, 80, { blob: 'b4' });
    sel.consider(1.5, 10, { blob: 'b5' });
    sel.consider(2.4, 42, { blob: 'b6' });

    const crisp = sel.selectCrispWindows({ minKeep: 2, sharpFloor: 35, requireBlob: true });
    assert.deepEqual(crisp.map((w) => w.blob), ['b3', 'b6', 'b4'], 'should filter below floor and sort chronologically');

    // Always keeps at least minKeep sharpest even if all below sharpFloor
    const selBlurry = createLuckyFrameSelector(4.0);
    selBlurry.consider(0.2, 12, { blob: 'low1' });
    selBlurry.consider(1.8, 25, { blob: 'low2' });
    selBlurry.consider(3.4, 8, { blob: 'low3' });
    const kept = selBlurry.selectCrispWindows({ minKeep: 2, sharpFloor: 35, requireBlob: true });
    assert.deepEqual(kept.map((w) => w.blob), ['low1', 'low2']);
  });

  it('decodeVideoWithWebCodecs returns graceful error when WebCodecs is unavailable', async () => {
    const res = await decodeVideoWithWebCodecs({ arrayBuffer: async () => new ArrayBuffer(0) });
    assert.equal(res.ok, false);
    assert.match(res.reason, /WebCodecs unavailable/i);
  });
});
