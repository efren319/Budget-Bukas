// ============================================
// Shared OCR Preprocessing, Readability & Name Matching Utilities
// Used by modular government ID adapters.
// ============================================
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { createWorker } = require('tesseract.js');
const { NAME_MIN_SCORE } = require('../config/identityConfig');

// Keep libvips memory arenas small in 512MB cloud containers while keeping per-op speed high.
sharp.cache(false);
sharp.concurrency(1);

const BACKEND_ROOT = path.resolve(__dirname, '../../../../');
const LOCAL_ENG_TRAINEDDATA = path.join(BACKEND_ROOT, 'eng.traineddata');
const OCR_CACHE_DIR = os.tmpdir();

// Resized OCR buffers should not inherit unreliable phone-photo DPI metadata.
const OCR_DPI = '300';
const OCR_WORKER_IDLE_MS = 35_000;
const OCR_INIT_TIMEOUT_MS = 35_000;
const OCR_PASS_TIMEOUT_MS = 45_000;
const OCR_TOTAL_BUDGET_MS = 80_000;
let ocrWorkerPromise = null;
let ocrIdleTimer = null;
let ocrQueue = Promise.resolve();

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => { if (timer) clearTimeout(timer); }),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`${label} timed out. Please try again with a clearer, well-lit ID photo.`);
        err.status = 504;
        reject(err);
      }, ms);
    }),
  ]);
}

function scheduleOcrIdleTermination() {
  if (ocrIdleTimer) clearTimeout(ocrIdleTimer);
  ocrIdleTimer = setTimeout(async () => {
    ocrIdleTimer = null;
    const pending = ocrWorkerPromise;
    ocrWorkerPromise = null;
    if (pending) {
      try {
        const w = await pending;
        await w.terminate();
      } catch {
        // Ignore cleanup errors on idle shutdown
      }
    }
  }, OCR_WORKER_IDLE_MS);
  if (typeof ocrIdleTimer.unref === 'function') {
    ocrIdleTimer.unref();
  }
}

async function getOcrWorker() {
  if (!ocrWorkerPromise) {
    const workerOpts = fs.existsSync(LOCAL_ENG_TRAINEDDATA)
      ? { langPath: BACKEND_ROOT, cachePath: OCR_CACHE_DIR, cacheMethod: 'none', gzip: false }
      : { cachePath: OCR_CACHE_DIR };
    ocrWorkerPromise = withTimeout(
      createWorker('eng', 1, workerOpts),
      OCR_INIT_TIMEOUT_MS,
      'ID OCR engine startup'
    ).catch((err) => {
      ocrWorkerPromise = null;
      throw err;
    });
  }
  scheduleOcrIdleTermination();
  return ocrWorkerPromise;
}

function enqueueOcrJob(fn) {
  const job = ocrQueue.then(fn, fn);
  ocrQueue = job.catch(() => {});
  return job;
}

async function warmOcrWorker() {
  try {
    await enqueueOcrJob(async () => {
      await getOcrWorker();
    });
  } catch {
    // Non-fatal warmup failure; scan request will retry cleanly
  }
}

const MONTHS = {
  jan: '01', january: '01',
  feb: '02', february: '02',
  mar: '03', march: '03',
  apr: '04', april: '04',
  may: '05',
  jun: '06', june: '06',
  jul: '07', july: '07',
  aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  oct: '10', october: '10',
  nov: '11', november: '11',
  dec: '12', december: '12',
};

const UNSUPPORTED_DOC_MARKERS = [
  { pattern: /\bPHILIPPINE\s+PASSPORT\b|\bDEPARTMENT\s+OF\s+FOREIGN\s+AFFAIRS\b|\bP<\s*PHL/i, label: 'Philippine Passport' },
  { pattern: /\bPOSTAL\s+IDENT(?:ITY|IFICATION)\b|\bPHILPOST\b/i, label: 'Postal ID' },
  { pattern: /\bUNIFIED\s+MULTI[\s-]*PURPOSE\b|\bUMID\b|\bSOCIAL\s+SECURITY\s+SYSTEM\b/i, label: 'UMID / SSS ID' },
  { pattern: /\bPAG[\s-]*IBIG\b|\bHDMF\b/i, label: 'Pag-IBIG Loyalty Card' },
  { pattern: /\bPHILHEALTH\b/i, label: 'PhilHealth ID' },
  { pattern: /\bCOMMISSION\s+ON\s+ELECTIONS\b|\bVOTER['’]?S?\s+ID/i, label: "Voter's ID" },
  { pattern: /\bPROFESSIONAL\s+REGULATION\s+COMMISSION\b|\bPRC\s+ID\b/i, label: 'PRC ID' },
  { pattern: /\bSTUDENT\s+ID(?:ENTIFICATION)?\b|\bSCHOOL\s+ID\b/i, label: 'Student / School ID' },
];

/**
 * Verify image resolution and contrast variance before OCR.
 */
async function assessImageReadability(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { readable: false, reason: 'Empty image buffer.' };
  }

  try {
    const img = sharp(buffer).rotate();
    const meta = await img.metadata();
    const width = meta.width || 0;
    const height = meta.height || 0;

    if (width < 300 || height < 180) {
      return {
        readable: false,
        width,
        height,
        reason: 'Image resolution is too small to read ID text clearly. Please upload a clearer photo (at least 300x180 pixels).',
      };
    }

    const stats = await img.clone().grayscale().stats();
    const stdev = stats.channels?.[0]?.stdev ?? 0;
    if (stdev < 10) {
      return {
        readable: false,
        width,
        height,
        stdev,
        reason: 'Uploaded image appears blank, uniformly dark, or overexposed. Please upload a clear photo of your ID.',
      };
    }

    return { readable: true, width, height, stdev };
  } catch (err) {
    return { readable: false, reason: 'Invalid or corrupted image file.' };
  }
}

/**
 * Preprocess an ID photo with standard luminance normalization (keeps colored text such as blue PCN).
 */
async function preprocessForOcr(buffer, { channel = null, threshold = false, clahe = false, contrastStretch = false, width = 1350 } = {}) {
  let pipeline = sharp(buffer)
    .rotate()
    .resize({ width, height: width, kernel: 'lanczos3', withoutEnlargement: false, fit: 'inside' });

  if (channel) {
    pipeline = pipeline.extractChannel(channel);
  } else {
    pipeline = pipeline.grayscale();
  }

  pipeline = pipeline.normalize();
  if (clahe) {
    pipeline = pipeline.clahe({ width: 96, height: 96, maxSlope: contrastStretch ? 4 : 2 });
  }
  if (contrastStretch) {
    pipeline = pipeline.linear(1.9, -125);
  }
  pipeline = pipeline.sharpen({ sigma: threshold || clahe ? 1.1 : 0.9 });

  if (threshold) {
    pipeline = pipeline.threshold(138);
  }

  return pipeline.png({ compressionLevel: 1 }).toBuffer();
}

/**
 * Extract neutral dark-ink foreground using per-pixel max(R, G, B) and saturation filtering.
 * Colored pastel/cyan/gold ID security watermarks, seals, and holograms have bright channels
 * or higher color saturation and turn white, while neutral dark printed text keeps smooth edges.
 */
async function preprocessDarkInkForOcr(buffer) {
  const { data, info } = await sharp(buffer)
    .rotate()
    .resize({ width: 1300, height: 1300, kernel: 'lanczos3', withoutEnlargement: false, fit: 'inside' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const totalPixels = info.width * info.height;
  // Estimate card paper white reference from the 90th percentile of max(R,G,B)
  const hist = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 3) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const maxCh = r > g ? (r > b ? r : b) : (g > b ? g : b);
    hist[maxCh] += 1;
  }
  const target90 = Math.floor(totalPixels * 0.90);
  let cumulative = 0;
  let whiteRef = 255;
  for (let v = 0; v < 256; v += 1) {
    cumulative += hist[v];
    if (cumulative >= target90) {
      whiteRef = v;
      break;
    }
  }
  const whiteCeiling = Math.min(180, Math.max(138, Math.round(whiteRef * 0.67)));
  const blackFloor = Math.min(60, Math.max(28, Math.round(whiteRef * 0.18)));

  const out = Buffer.alloc(totalPixels);
  for (let i = 0, j = 0; i < data.length; i += 3, j += 1) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const maxCh = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const minCh = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const saturation = maxCh - minCh;

    // Suppress bright backgrounds and vivid colored graphics/seals while preserving blurred/gray printed labels
    const isVividColoredGraphic =
      maxCh >= Math.round(whiteCeiling * 0.45) &&
      saturation > Math.max(48, Math.round(maxCh * 0.40));
    if (maxCh >= whiteCeiling || isVividColoredGraphic) {
      out[j] = 255;
    } else if (maxCh <= blackFloor) {
      out[j] = 0;
    } else {
      out[j] = Math.round(((maxCh - blackFloor) / (whiteCeiling - blackFloor)) * 255);
    }
  }

  return sharp(out, {
    raw: { width: info.width, height: info.height, channels: 1 },
  })
    .png({ compressionLevel: 1 })
    .toBuffer();
}

/**
 * Reconstruct clean OCR lines from Tesseract TSV output:
 * 1) Drops low-confidence symbol/hologram/QR artifacts.
 * 2) Splits segments when a wide horizontal gap (> 3.2x word height) separates distinct
 *    card columns (e.g. left portrait, center text fields, right QR/seal graphics).
 */
function buildCleanLinesFromTsv(tsvText, fallbackRawText = '', { includeConfidence = false } = {}) {
  if (!tsvText || typeof tsvText !== 'string') {
    const lines = toCleanLines(fallbackRawText);
    return includeConfidence ? { lines, confidence: 0 } : lines;
  }

  const lineMap = new Map();
  const acceptedConfidences = [];
  const rows = tsvText.split(/\r?\n/);

  for (const row of rows) {
    const cols = row.split('\t');
    if (cols.length !== 12 || cols[0] !== '5') continue;

    const rawWord = cols[11].trim();
    if (!rawWord) continue;

    const left = Number(cols[6]) || 0;
    const width = Number(cols[8]) || 0;
    const height = Number(cols[9]) || 0;
    const conf = Number(cols[10]);
    const alphaNum = rawWord.replace(/[^A-Za-z0-9]/g, '');

    if (!alphaNum) continue;
    if (conf < 30) continue;
    const hasDigit = /\d/.test(alphaNum);
    if (!hasDigit && /[[\]{}()©®™=|]/.test(rawWord) && conf < 85) continue;

    // Discard tiny non-numeric OCR specks with mediocre confidence, but keep digit-bearing ID chunks (e.g. "01", "23", "N01")
    if (alphaNum.length <= 3 && !hasDigit && conf < 64 && !/^(JR|SR|II|III|IV|MGA|NG|OF|IN|ON|AT|TO|ID|DE|LA|MA|SY|YU|CO|GO|DY|UY|ONG|TAN|LIM)$/i.test(alphaNum)) {
      continue;
    }

    const lineKey = `${cols[1]}:${cols[2]}:${cols[3]}:${cols[4]}`;
    if (!lineMap.has(lineKey)) lineMap.set(lineKey, []);
    lineMap.get(lineKey).push({ word: rawWord, left, right: left + width, height, conf });
    acceptedConfidences.push(conf);
  }

  const cleanLines = [];
  for (const tokens of lineMap.values()) {
    tokens.sort((a, b) => a.left - b.left);
    // Split distant columns/graphics on the same row into separate logical lines
    const segments = [];
    let current = [];
    for (const tok of tokens) {
      if (current.length > 0) {
        const prev = current[current.length - 1];
        const avgH = Math.max(16, (prev.height + tok.height) / 2);
        const gap = tok.left - prev.right;
        if (gap > Math.max(95, avgH * 3.2)) {
          segments.push(current);
          current = [];
        }
      }
      current.push(tok);
    }
    if (current.length > 0) segments.push(current);

    for (const seg of segments) {
      // Drop isolated single low/mid-confidence non-numeric fragment segments (e.g., stray photo/QR letters)
      const segClean = seg[0].word.replace(/[^A-Za-z0-9]/g, '');
      if (seg.length === 1 && segClean.length <= 3 && !/\d/.test(segClean) && seg[0].conf < 82) {
        continue;
      }
      const joined = seg.map((t) => t.word).join(' ').replace(/\s+/g, ' ').trim();
      if (joined) cleanLines.push(joined);
    }
  }

  const lines = cleanLines.length > 0 ? cleanLines : toCleanLines(fallbackRawText);
  if (!includeConfidence) return lines;
  const confidence = acceptedConfidences.length
    ? acceptedConfidences.reduce((sum, value) => sum + value, 0) / acceptedConfidences.length
    : 0;
  return { lines, confidence: Math.round(confidence * 10) / 10 };
}

function toCleanLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function getOrientedDimensions(metadata) {
  if (metadata.autoOrient?.width && metadata.autoOrient?.height) {
    return metadata.autoOrient;
  }

  const swapsDimensions = [5, 6, 7, 8].includes(metadata.orientation);
  return swapsDimensions
    ? { width: metadata.height, height: metadata.width }
    : { width: metadata.width, height: metadata.height };
}

function addressReadsAgree(reads, adapter) {
  const parsedReads = reads.map((read) => {
    const lines = toCleanLines(read.text);
    const result = adapter.parse({
      text: read.text,
      primaryText: read.text,
      primaryLines: lines,
      addressText: read.text,
      addressReads: [read],
    });
    const address = result?.extracted?.address || '';
    return {
      value: address.replace(/[^A-Za-z0-9]/g, '').toUpperCase(),
      confidence: read.confidence,
    };
  });

  for (let first = 0; first < parsedReads.length; first += 1) {
    for (let second = first + 1; second < parsedReads.length; second += 1) {
      if (
        parsedReads[first].value &&
        parsedReads[first].value === parsedReads[second].value &&
        parsedReads[first].confidence >= 65 &&
        parsedReads[second].confidence >= 65
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Execute Tesseract OCR locally using a warm reusable worker and smart adaptive passes.
 * Skips redundant dark-ink/threshold passes once Pass 1 cleanly extracts all required ID fields.
 */
async function runTesseractOcr(imageBuffer, { adapter = null, accountName = null } = {}) {
  const lumBuf = await preprocessForOcr(imageBuffer, { threshold: false });

  return enqueueOcrJob(async () => {
    const ocrDeadline = Date.now() + OCR_TOTAL_BUDGET_MS;
    let worker = await getOcrWorker();
    const recognizeWithRetry = async (buf, params, opts) => {
      try {
        // Tesseract keeps parameters between calls, so clear crop-specific settings for every pass.
        await withTimeout(
          worker.setParameters({ user_defined_dpi: OCR_DPI, tessedit_char_whitelist: '', ...params }),
          OCR_PASS_TIMEOUT_MS,
          'OCR configuration'
        );
        return await withTimeout(worker.recognize(buf, {}, opts), OCR_PASS_TIMEOUT_MS, 'ID text recognition');
      } catch (err) {
        // Recover seamlessly if cached WASM worker crashed or timed out
        try { await worker.terminate(); } catch {}
        ocrWorkerPromise = null;
        if (err && err.status === 504) throw err;
        worker = await getOcrWorker();
        await withTimeout(
          worker.setParameters({ user_defined_dpi: OCR_DPI, tessedit_char_whitelist: '', ...params }),
          OCR_PASS_TIMEOUT_MS,
          'OCR configuration'
        );
        return withTimeout(worker.recognize(buf, {}, opts), OCR_PASS_TIMEOUT_MS, 'ID text recognition');
      }
    };

    // Pass 1: standard luminance PSM 3 (fast, handles crisp and clear cards on its own)
    const primary = await recognizeWithRetry(lumBuf, { tessedit_pageseg_mode: '3' }, { text: true, tsv: true });
    const primaryText = String(primary?.data?.text || '').trim();
    const primaryConf = Number(primary?.data?.confidence || 0);
    const primaryCleanLines = buildCleanLinesFromTsv(primary?.data?.tsv, primaryText);
    const primaryCleanText = primaryCleanLines.join('\n');
    const primaryCharCount = primaryCleanText.replace(/[^A-Za-z0-9]/g, '').length;

    const pass1Result = {
      text: primaryCleanText,
      rawText: primaryText,
      lines: primaryCleanLines,
      primaryText: primaryCleanText,
      primaryLines: primaryCleanLines,
      confidence: Math.round(primaryConf * 100) / 100,
      altText: '',
      altLines: [],
      altConfidence: 0,
      charCount: primaryCharCount,
    };

    let primaryHasRequiredCore = false;
    let primaryHasNonIdCore = false;
    // Early exit on unsupported docs or when Pass 1 already captured complete, matching fields
    if (detectUnsupportedDocument(primaryCleanText)) {
      scheduleOcrIdleTermination();
      return pass1Result;
    }

    if (adapter && primaryCharCount >= 12) {
      const quickParsed = adapter.parse(pass1Result);
      if (quickParsed?.wrongIdType) {
        scheduleOcrIdleTermination();
        return pass1Result;
      }
      const ext = quickParsed?.extracted || {};
      const hasExpirationIfNeeded = adapter.idType !== 'drivers_license' || Boolean(ext.expirationDate);
      const hasAllCore = Boolean(ext.fullName && ext.dateOfBirth && ext.address && ext.rawIdNumber && hasExpirationIfNeeded);
      const nameOk = !accountName || (ext.fullName && compareAccountNames(accountName, ext.fullName).matched);
      primaryHasNonIdCore = Boolean(quickParsed?.ok && ext.fullName && ext.dateOfBirth && ext.address && hasExpirationIfNeeded && nameOk);
      primaryHasRequiredCore = Boolean(primaryHasNonIdCore && ext.rawIdNumber);
      if (quickParsed?.ok && hasAllCore && nameOk) {
        scheduleOcrIdleTermination();
        return pass1Result;
      }
    }

    // Run watermark-suppressing Dark Ink pass only when core non-ID fields (or name/expiration) are still missing
    let darkInkCleanText = '';
    let darkInkCleanLines = [];
    let darkInkConf = 0;
    let darkInkText = '';
    let combined = primaryCleanText;
    let combinedRaw = primaryText;
    if (!primaryHasRequiredCore && !primaryHasNonIdCore && Date.now() < ocrDeadline) {
      const darkInkBuf = await preprocessDarkInkForOcr(imageBuffer);
      const darkInk = await recognizeWithRetry(darkInkBuf, { tessedit_pageseg_mode: '3' }, { text: true, tsv: true });
      darkInkText = String(darkInk?.data?.text || '').trim();
      darkInkConf = Number(darkInk?.data?.confidence || 0);
      darkInkCleanLines = buildCleanLinesFromTsv(darkInk?.data?.tsv, darkInkText);
      darkInkCleanText = darkInkCleanLines.join('\n');
      combined = `${primaryCleanText}\n${darkInkCleanText}`;
      combinedRaw = `${primaryText}\n${darkInkText}`;
    }

    const getAdapterSnapshot = () => (adapter
      ? adapter.parse({
        text: combined,
        rawText: combinedRaw,
        lines: toCleanLines(combined),
        primaryText: primaryCleanText,
        primaryLines: primaryCleanLines,
        altText: darkInkCleanText,
        altLines: darkInkCleanLines,
      })
      : null);

    const hasParsedIdNumber = () => {
      if (!adapter) {
        return /\b\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}\b/.test(combined) || /\b[A-Z]\d{2}[- ]?\d{2}[- ]?\d{6}\b/i.test(combined);
      }
      return Boolean(getAdapterSnapshot()?.extracted?.rawIdNumber);
    };

    let pcnText = '';
    let pcnCropBuffer = null;
    // Focused strip recovery when full-card OCR missed the ID number (enhanced CLAHE first, then gray / red fallback)
    if ((adapter?.pcnCrop || adapter?.idNumberCrop) && !hasParsedIdNumber() && Date.now() < ocrDeadline) {
      try {
        const meta = await sharp(imageBuffer).metadata();
        const { width, height } = getOrientedDimensions(meta);
        const portraitArea = adapter?.portraitNumberCrop || adapter?.portraitPcnCrop;
        const area = width < height && portraitArea
          ? portraitArea
          : (adapter?.pcnCrop || adapter.idNumberCrop);
        const extractOpts = {
          left: Math.max(0, Math.round((width || 1) * area.left)),
          top: Math.max(0, Math.round((height || 1) * area.top)),
          width: Math.max(1, Math.min(width, Math.round((width || 1) * area.width))),
          height: Math.max(1, Math.min(height, Math.round((height || 1) * area.height))),
        };

        // 1) Contrast-stretched local CLAHE handles both standard, guilloche, and shiny/laser ID numbers
        const enhancedCropBuf = await sharp(imageBuffer)
          .rotate()
          .extract(extractOpts)
          .resize({ width: 1350, height: 1350, fit: 'inside' })
          .grayscale()
          .clahe({ width: 64, height: 64, maxSlope: 4 })
          .linear(2.1, -145)
          .sharpen()
          .png({ compressionLevel: 1 })
          .toBuffer();
        const cropEnhancedRes = await recognizeWithRetry(enhancedCropBuf, { tessedit_pageseg_mode: '6' }, { text: true });
        const cropEnhancedText = String(cropEnhancedRes?.data?.text || '').trim();
        if (cropEnhancedText) {
          pcnText = cropEnhancedText;
          combined += `\n${cropEnhancedText}`;
          combinedRaw += `\n${cropEnhancedText}`;
        }

        if (!hasParsedIdNumber() && Date.now() < ocrDeadline) {
          // 2) Clean normalized grayscale crop (no aggressive CLAHE/linear stretch)
          pcnCropBuffer = await sharp(imageBuffer)
            .rotate()
            .extract(extractOpts)
            .resize({ width: 1350, height: 1350, fit: 'inside' })
            .grayscale()
            .normalize()
            .sharpen()
            .png({ compressionLevel: 1 })
            .toBuffer();
          const cropGrayRes = await recognizeWithRetry(pcnCropBuffer, { tessedit_pageseg_mode: '6' }, { text: true });
          const cropGrayText = String(cropGrayRes?.data?.text || '').trim();
          if (cropGrayText) {
            pcnText = pcnText ? `${pcnText}\n${cropGrayText}` : cropGrayText;
            combined += `\n${cropGrayText}`;
            combinedRaw += `\n${cropGrayText}`;
          }
        }

        if (!hasParsedIdNumber() && Date.now() < ocrDeadline) {
          // 3) Red channel + local adaptive CLAHE darkens blue/navy Digital ID ink against warm backgrounds
          const redCropBuf = await sharp(imageBuffer)
            .rotate()
            .extract(extractOpts)
            .resize({ width: 1350, height: 1350, fit: 'inside' })
            .extractChannel('red')
            .normalize()
            .clahe({ width: 80, height: 80, maxSlope: 3 })
            .linear(1.6, -95)
            .sharpen()
            .png({ compressionLevel: 1 })
            .toBuffer();
          const cropRedRes = await recognizeWithRetry(redCropBuf, { tessedit_pageseg_mode: '6' }, { text: true });
          const cropRedText = String(cropRedRes?.data?.text || '').trim();
          if (cropRedText) {
            pcnText = pcnText ? `${pcnText}\n${cropRedText}` : cropRedText;
            combined += `\n${cropRedText}`;
            combinedRaw += `\n${cropRedText}`;
          }
        }
      } catch (cropErr) {
        if (cropErr && cropErr.status === 504) throw cropErr;
      }
    }

    let addressText = '';
    let addressReads = [];
    const preAddress = getAdapterSnapshot()?.extracted?.address || '';
    const hasSolidAddress = Boolean(preAddress && preAddress.length >= 14 && /[A-Za-z]{3,}/.test(preAddress));
    if (adapter?.addressCrop && !hasSolidAddress && Date.now() < ocrDeadline) {
      try {
        const meta = await sharp(imageBuffer).metadata();
        const { width, height } = getOrientedDimensions(meta);
        const area = adapter.addressCrop;
        const cropOptions = {
          left: Math.max(0, Math.round((width || 1) * area.left)),
          top: Math.max(0, Math.round((height || 1) * area.top)),
          width: Math.max(1, Math.min(width, Math.round((width || 1) * area.width))),
          height: Math.max(1, Math.min(height, Math.round((height || 1) * area.height))),
        };
        for (const channel of ['green', 'gray', 'blue']) {
          if (Date.now() >= ocrDeadline) break;
          try {
            let cropPipeline = sharp(imageBuffer).rotate().extract(cropOptions).resize({ width: 1450, height: 1450, fit: 'inside' });
            cropPipeline = channel === 'gray' ? cropPipeline.grayscale() : cropPipeline.extractChannel(channel);
            const crop = await cropPipeline.normalize().sharpen().png({ compressionLevel: 1 }).toBuffer();
            const addressResult = await recognizeWithRetry(crop, {
              tessedit_pageseg_mode: '6',
            }, { text: true, tsv: true });
            const addressRawText = String(addressResult?.data?.text || '').trim();
            const addressLines = buildCleanLinesFromTsv(addressResult?.data?.tsv, addressRawText, { includeConfidence: true });
            addressReads.push({ text: addressLines.lines.join('\n'), confidence: addressLines.confidence });
            if (addressReads.length >= 2 && addressReadsAgree(addressReads, adapter)) break;
          } catch (addrPassErr) {
            if (addrPassErr && addrPassErr.status === 504) throw addrPassErr;
          }
        }
        addressText = addressReads[0]?.text || '';
      } catch (addrErr) {
        if (addrErr && addrErr.status === 504) throw addrErr;
      }
    }

    if (!hasParsedIdNumber() && Date.now() < ocrDeadline) {
      // Bounded full-card recovery (fast PSM 3 first, compact PSM 11 red-channel fallback if still missing)
      const fallbackPassConfigs = [
        { psm: '3', buf: await preprocessForOcr(imageBuffer, { clahe: true, contrastStretch: true, width: 1400 }) },
        { psm: '11', buf: await preprocessForOcr(imageBuffer, { channel: 'red', clahe: true, width: 1200 }) },
      ];
      for (const { psm, buf } of fallbackPassConfigs) {
        if (Date.now() >= ocrDeadline) break;
        const fbRes = await recognizeWithRetry(buf, { tessedit_pageseg_mode: psm }, { text: true });
        const fbText = String(fbRes?.data?.text || '').trim();
        if (fbText) {
          combined = `${combined}\n${fbText}`;
          combinedRaw = `${combinedRaw}\n${fbText}`;
        }
        if (hasParsedIdNumber()) break;
      }
    }

    const pLen = combined.replace(/[^A-Za-z0-9]/g, '').length;
    const dLen = darkInkCleanText.replace(/[^A-Za-z0-9]/g, '').length;
    if (pcnCropBuffer) pcnCropBuffer.fill(0);
    scheduleOcrIdleTermination();

    return {
      text: combined,
      rawText: combinedRaw,
      lines: toCleanLines(combined),
      primaryText: primaryCleanText,
      primaryLines: primaryCleanLines,
      confidence: Math.round(primaryConf * 100) / 100,
      altText: darkInkCleanText,
      altLines: darkInkCleanLines,
      altConfidence: Math.round(darkInkConf * 100) / 100,
      charCount: Math.max(pLen, dLen),
      pcnText,
      addressText,
      addressReads,
    };
  });
}

function detectUnsupportedDocument(text) {
  for (const item of UNSUPPORTED_DOC_MARKERS) {
    if (item.pattern.test(text)) {
      return item.label;
    }
  }
  return null;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function isValidIsoDate(year, month, day, { maxYear = new Date().getUTCFullYear() } = {}) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || y < 1900 || y > maxYear) return false;
  if (!Number.isInteger(m) || m < 1 || m > 12) return false;
  if (!Number.isInteger(d) || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Parse a date string from common Philippine ID formats into YYYY-MM-DD.
 */
function parseFlexibleDate(raw, { allowFuture = false } = {}) {
  if (!raw || typeof raw !== 'string') return null;
  const maxYear = new Date().getUTCFullYear() + (allowFuture ? 20 : 0);
  const clean = raw.replace(/\s+/g, ' ').trim();

  // YYYY/MM/DD or YYYY-MM-DD
  let m = clean.match(/\b((?:19|20)\d{2})[\/\-](\d{1,2})[\/\-](\d{1,2})\b/);
  if (m && isValidIsoDate(m[1], m[2], m[3], { maxYear })) {
    return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  }

  // MM/DD/YYYY or MM-DD-YYYY (or DD/MM/YYYY fallback if first > 12)
  m = clean.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-]((?:19|20)\d{2})\b/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = Number(m[3]);
    if (a <= 12 && isValidIsoDate(y, a, b, { maxYear })) {
      return `${y}-${pad2(a)}-${pad2(b)}`;
    }
    if (b <= 12 && isValidIsoDate(y, b, a, { maxYear })) {
      return `${y}-${pad2(b)}-${pad2(a)}`;
    }
  }

  // MONTH DD, YYYY (e.g., OCTOBER 14, 2002 / OCT 14 2002)
  m = clean.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2}),?\s+((?:19|20)\d{2})\b/i);
  if (m) {
    const mon = MONTHS[m[1].toLowerCase()];
    if (mon && isValidIsoDate(m[3], mon, m[2], { maxYear })) {
      return `${m[3]}-${mon}-${pad2(m[2])}`;
    }
  }

  // DD MONTH YYYY
  m = clean.match(/\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?\s+((?:19|20)\d{2})\b/i);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase()];
    if (mon && isValidIsoDate(m[3], mon, m[1], { maxYear })) {
      return `${m[3]}-${mon}-${pad2(m[1])}`;
    }
  }

  return null;
}

/**
 * Normalize person name into clean uppercase ASCII tokens.
 */
function normalizePersonName(rawName) {
  if (!rawName || typeof rawName !== 'string') {
    return { full: '', tokens: [], hadCommaOrder: false };
  }
  const stripped = rawName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z,\s.-]/g, ' ');

  let reordered = stripped;
  let hadCommaOrder = false;
  if (stripped.includes(',')) {
    const parts = stripped.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      // Convert "DELA CRUZ, JUAN SANTOS" -> "JUAN SANTOS DELA CRUZ"
      reordered = `${parts.slice(1).join(' ')} ${parts[0]}`;
      hadCommaOrder = true;
    }
  }

  const clean = reordered
    .replace(/[.,-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const stopTokens = new Set(['JR', 'SR', 'II', 'III', 'IV']);
  const tokens = clean.split(' ').filter((t) => t && !stopTokens.has(t));

  return { full: clean, tokens, hadCommaOrder };
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function tokenSimilarity(a, b) {
  if (a === b) return 1;
  if (a.length === 1 && b.startsWith(a)) return 0.9; // middle initial match
  if (b.length === 1 && a.startsWith(b)) return 0.9;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen <= 2) return a === b ? 1 : 0;
  const dist = levenshtein(a, b);
  return Math.max(0, 1 - dist / maxLen);
}

/**
 * Compare extracted ID name against PondoSync account name.
 * Handles case, extra spacing, LAST/FIRST comma reordering, and middle names/initials.
 * Rejects substantially different names.
 */
function compareAccountNames(accountName, extractedName, minScore = NAME_MIN_SCORE) {
  const acc = normalizePersonName(accountName);
  const ext = normalizePersonName(extractedName);

  if (!acc.tokens.length) {
    return { matched: false, score: 0, reason: 'Account name is missing on your profile.' };
  }
  if (!ext.tokens.length) {
    return {
      matched: false,
      score: 0,
      reason: 'Could not extract a full name from the uploaded ID image. Please upload a clearer photo.',
    };
  }

  // Exact normalized string match
  if (acc.tokens.join(' ') === ext.tokens.join(' ')) {
    return { matched: true, score: 1, reason: 'Extracted name matches your PondoSync account name.' };
  }

  // Compute best token alignment between account tokens and extracted tokens
  const shorter = acc.tokens.length <= ext.tokens.length ? acc.tokens : ext.tokens;
  const longer = acc.tokens.length <= ext.tokens.length ? ext.tokens : acc.tokens;

  const used = new Set();
  let matchedSum = 0;
  let strongMatches = 0;

  for (const sTok of shorter) {
    let bestIdx = -1;
    let bestSim = 0;
    for (let j = 0; j < longer.length; j += 1) {
      if (used.has(j)) continue;
      const sim = tokenSimilarity(sTok, longer[j]);
      if (sim > bestSim) {
        bestSim = sim;
        bestIdx = j;
      }
    }
    if (bestIdx >= 0 && bestSim >= 0.78) {
      used.add(bestIdx);
      matchedSum += bestSim;
      if (bestSim >= 0.85) strongMatches += 1;
    }
  }

  // Require first and last significant tokens from the account name to match closely
  const accFirst = acc.tokens[0];
  const accLast = acc.tokens[acc.tokens.length - 1];
  const hasFirst = ext.tokens.some((t) => tokenSimilarity(accFirst, t) >= 0.80);
  const hasLast = ext.tokens.some((t) => tokenSimilarity(accLast, t) >= 0.80);

  const coverage = shorter.length > 0 ? matchedSum / shorter.length : 0;
  const score = Math.round(coverage * 10000) / 10000;

  const matched = Boolean(hasFirst && hasLast && strongMatches >= Math.min(2, shorter.length) && score >= minScore);

  if (matched) {
    return {
      matched: true,
      score,
      reason: 'Extracted name matches your PondoSync account name.',
    };
  }

  return {
    matched: false,
    score,
    reason: `Extracted name ("${extractedName}") does not match your PondoSync account name ("${accountName}"). Check that this is your ID and that your account name is correct.`,
  };
}

/**
 * Normalize OCR output captured by the user's browser into the exact shape consumed by ID adapters.
 */
function normalizeClientOcrPayload(rawClientOcr) {
  if (!rawClientOcr) return null;
  let payload = rawClientOcr;
  if (typeof payload === 'string') {
    if (!payload.trim() || payload.length > 600_000) return null;
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  if (!payload || typeof payload !== 'object') return null;

  const clip = (val, maxLen = 40_000) => String(val || '').slice(0, maxLen).trim();
  const primaryText = clip(payload.primaryText, 25_000);
  const primaryTsv = clip(payload.primaryTsv, 180_000);
  const primaryLines = buildCleanLinesFromTsv(primaryTsv, primaryText);
  const primaryCleanText = primaryLines.join('\n');

  const altText = clip(payload.altText, 25_000);
  const altTsv = clip(payload.altTsv, 180_000);
  const altLines = altText || altTsv ? buildCleanLinesFromTsv(altTsv, altText) : [];
  const altCleanText = altLines.join('\n');

  const pcnText = clip(payload.pcnText, 8_000);
  const extraParts = Array.isArray(payload.extraTexts)
    ? payload.extraTexts.slice(0, 6).map((t) => clip(t, 12_000)).filter(Boolean)
    : [];

  const rawAddressReads = Array.isArray(payload.addressReads) ? payload.addressReads.slice(0, 4) : [];
  const addressReads = rawAddressReads
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const rawTxt = clip(entry.text, 8_000);
      const tsv = clip(entry.tsv, 60_000);
      const parsed = buildCleanLinesFromTsv(tsv, rawTxt, { includeConfidence: true });
      const text = parsed.lines.join('\n');
      if (!text) return null;
      return { text, confidence: parsed.confidence || Number(entry.confidence || 0) };
    })
    .filter(Boolean);
  const addressText = addressReads[0]?.text || clip(payload.addressText, 8_000);

  const combinedParts = [primaryCleanText, altCleanText, pcnText, ...extraParts].filter(Boolean);
  const combined = combinedParts.join('\n');
  const rawCombined = [primaryText, altText, pcnText, ...extraParts].filter(Boolean).join('\n');
  const pLen = combined.replace(/[^A-Za-z0-9]/g, '').length;
  const dLen = altCleanText.replace(/[^A-Za-z0-9]/g, '').length;

  return {
    text: combined,
    rawText: rawCombined || combined,
    lines: toCleanLines(combined),
    primaryText: primaryCleanText,
    primaryLines,
    confidence: Math.round(Math.max(0, Math.min(100, Number(payload.confidence || 0))) * 100) / 100,
    altText: altCleanText,
    altLines,
    altConfidence: Math.round(Math.max(0, Math.min(100, Number(payload.altConfidence || 0))) * 100) / 100,
    charCount: Math.max(pLen, dLen),
    pcnText,
    addressText,
    addressReads,
    ocrSource: 'browser',
  };
}

module.exports = {
  assessImageReadability,
  runTesseractOcr,
  warmOcrWorker,
  detectUnsupportedDocument,
  parseFlexibleDate,
  compareAccountNames,
  normalizePersonName,
  normalizeClientOcrPayload,
};

