// ============================================
// Shared OCR Preprocessing, Readability & Name Matching Utilities
// Used by modular government ID adapters.
// ============================================
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { createWorker } = require('tesseract.js');
const { NAME_MIN_SCORE } = require('../config/identityConfig');

const BACKEND_ROOT = path.resolve(__dirname, '../../../../');
const LOCAL_ENG_TRAINEDDATA = path.join(BACKEND_ROOT, 'eng.traineddata');

const OCR_WORKER_IDLE_MS = 90_000;
let ocrWorkerPromise = null;
let ocrIdleTimer = null;
let ocrQueue = Promise.resolve();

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
      ? { langPath: BACKEND_ROOT, cachePath: BACKEND_ROOT, cacheMethod: 'none', gzip: false }
      : { cachePath: BACKEND_ROOT };
    ocrWorkerPromise = createWorker('eng', 1, workerOpts).catch((err) => {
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
async function preprocessForOcr(buffer, { channel = null, threshold = false, width = 1550 } = {}) {
  let pipeline = sharp(buffer)
    .rotate()
    .resize({ width, kernel: 'lanczos3', withoutEnlargement: false, fit: 'inside' });

  if (channel) {
    pipeline = pipeline.extractChannel(channel);
  } else {
    pipeline = pipeline.grayscale();
  }

  pipeline = pipeline
    .normalize()
    .sharpen({ sigma: threshold ? 1.1 : 0.9 });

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
    .resize({ width: 1550, kernel: 'lanczos3', withoutEnlargement: false, fit: 'inside' })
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
    if (/[[\]{}()©®™=|]/.test(rawWord) && conf < 85) continue;

    // Discard short (1-3 char) noise words with mediocre OCR confidence
    if (alphaNum.length <= 3 && conf < 64 && !/^(JR|SR|II|III|IV|MGA|NG|OF|IN|ON|AT|TO|ID|DE|LA|MA|SY|YU|CO|GO|DY|UY|ONG|TAN|LIM)$/i.test(alphaNum)) {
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
      // Drop isolated single low/mid-confidence non-field fragment segments (e.g., stray photo/QR letters)
      if (seg.length === 1 && seg[0].word.replace(/[^A-Za-z0-9]/g, '').length <= 3 && seg[0].conf < 82) {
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
    let worker = await getOcrWorker();
    const recognizeWithRetry = async (buf, params, opts) => {
      try {
        // Tesseract keeps parameters between calls, so clear crop-specific settings for every pass.
        await worker.setParameters({ tessedit_char_whitelist: '', ...params });
        return await worker.recognize(buf, {}, opts);
      } catch (err) {
        // Recover seamlessly if cached WASM worker crashed
        try { await worker.terminate(); } catch {}
        ocrWorkerPromise = null;
        worker = await getOcrWorker();
        await worker.setParameters({ tessedit_char_whitelist: '', ...params });
        return worker.recognize(buf, {}, opts);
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
      lines: primaryCleanLines,
      primaryText: primaryCleanText,
      primaryLines: primaryCleanLines,
      confidence: Math.round(primaryConf * 100) / 100,
      altText: '',
      altLines: [],
      altConfidence: 0,
      charCount: primaryCharCount,
    };

    let primaryHasRequiredText = false;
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
      const hasAllCore = Boolean(ext.fullName && ext.dateOfBirth && ext.rawIdNumber);
      const nameOk = !accountName || (ext.fullName && compareAccountNames(accountName, ext.fullName).matched);
      primaryHasRequiredText = Boolean(quickParsed?.ok && ext.fullName && ext.dateOfBirth && nameOk);
      if (quickParsed?.ok && hasAllCore && nameOk) {
        scheduleOcrIdleTermination();
        return pass1Result;
      }
    }

    // If the name and date already match, try focused number/address crops before rereading the whole card.
    let darkInkCleanText = '';
    let darkInkCleanLines = [];
    let darkInkConf = 0;
    let combined = primaryCleanText;
    if (!primaryHasRequiredText) {
      const darkInkBuf = await preprocessDarkInkForOcr(imageBuffer);
      const darkInk = await recognizeWithRetry(darkInkBuf, { tessedit_pageseg_mode: '3' }, { text: true, tsv: true });
      const darkInkText = String(darkInk?.data?.text || '').trim();
      darkInkConf = Number(darkInk?.data?.confidence || 0);
      darkInkCleanLines = buildCleanLinesFromTsv(darkInk?.data?.tsv, darkInkText);
      darkInkCleanText = darkInkCleanLines.join('\n');
      combined = `${primaryCleanText}\n${darkInkCleanText}`;
    }
    let pcnText = '';
    let pcnCropBuffer = null;
    // The PhilSys PCN is isolated from the photo and label-heavy body so OCR can read its digits cleanly.
    if (adapter?.pcnCrop && !/\b(?:\d[ -]*){16}\b/.test(combined)) {
      try {
        const meta = await sharp(imageBuffer).metadata();
        const { width, height } = getOrientedDimensions(meta);
        const area = adapter.pcnCrop;
        pcnCropBuffer = await sharp(imageBuffer).rotate().extract({
          left: Math.max(0, Math.round((width || 1) * area.left)),
          top: Math.max(0, Math.round((height || 1) * area.top)),
          width: Math.max(1, Math.min(width, Math.round((width || 1) * area.width))),
          height: Math.max(1, Math.min(height, Math.round((height || 1) * area.height))),
        }).resize({ width: 1800 }).grayscale().normalize().sharpen().png().toBuffer();
        const pcnResult = await recognizeWithRetry(pcnCropBuffer, { tessedit_pageseg_mode: '6' }, { text: true });
        pcnText = String(pcnResult?.data?.text || '').trim();
        if (pcnText) combined += `\n${pcnText}`;
      } catch { /* Keep the main OCR result if the optional number crop fails. */ }
    }
    let addressText = '';
    let addressReads = [];
    if (adapter?.addressCrop) {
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
        for (const channel of ['green', 'blue', 'gray', 'red']) {
          try {
            let cropPipeline = sharp(imageBuffer).rotate().extract(cropOptions).resize({ width: 2200 });
            cropPipeline = channel === 'gray' ? cropPipeline.grayscale() : cropPipeline.extractChannel(channel);
            const crop = await cropPipeline.normalize().sharpen().png().toBuffer();
            const addressResult = await recognizeWithRetry(crop, {
              tessedit_pageseg_mode: '6',
            }, { text: true, tsv: true });
            const addressRawText = String(addressResult?.data?.text || '').trim();
            const addressLines = buildCleanLinesFromTsv(addressResult?.data?.tsv, addressRawText, { includeConfidence: true });
            addressReads.push({ text: addressLines.lines.join('\n'), confidence: addressLines.confidence });
            if (addressReads.length >= 2 && addressReadsAgree(addressReads, adapter)) break;
          } catch {
            // Use the remaining channel reads if one optional crop pass fails.
          }
        }
        addressText = addressReads[0]?.text || '';
      } catch { /* Keep the full image OCR when the optional address crop fails. */ }
    }
    if (!/\b\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}\b/.test(combined) && !/\b[A-Z]\d{2}[- ]?\d{2}[- ]?\d{6}\b/i.test(combined)) {
      const threshBuf = pcnCropBuffer
        ? await sharp(pcnCropBuffer).threshold(138).png().toBuffer()
        : await preprocessForOcr(imageBuffer, { threshold: true, width: 1350 });
      const params = { tessedit_pageseg_mode: '6' };
      if (pcnCropBuffer) params.tessedit_char_whitelist = '0123456789 -';
      const threshRes = await recognizeWithRetry(threshBuf, params, { text: true });
      const idHintLines = toCleanLines(threshRes?.data?.text)
        .filter((l) => /\b\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{4}\b/.test(l) || /\b[A-Z]\d{2}[- ]?\d{2}[- ]?\d{6}\b/i.test(l));
      if (idHintLines.length > 0) {
        combined = `${combined}\n${idHintLines.join('\n')}`;
      }
    }

    const pLen = combined.replace(/[^A-Za-z0-9]/g, '').length;
    const dLen = darkInkCleanText.replace(/[^A-Za-z0-9]/g, '').length;
    if (pcnCropBuffer) pcnCropBuffer.fill(0);
    scheduleOcrIdleTermination();

    return {
      text: combined,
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

function isValidIsoDate(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const currentYear = new Date().getUTCFullYear();
  if (!Number.isInteger(y) || y < 1900 || y > currentYear) return false;
  if (!Number.isInteger(m) || m < 1 || m > 12) return false;
  if (!Number.isInteger(d) || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Parse a date string from common Philippine ID formats into YYYY-MM-DD.
 */
function parseFlexibleDate(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const clean = raw.replace(/\s+/g, ' ').trim();

  // YYYY/MM/DD or YYYY-MM-DD
  let m = clean.match(/\b((?:19|20)\d{2})[\/\-](\d{1,2})[\/\-](\d{1,2})\b/);
  if (m && isValidIsoDate(m[1], m[2], m[3])) {
    return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  }

  // MM/DD/YYYY or MM-DD-YYYY (or DD/MM/YYYY fallback if first > 12)
  m = clean.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-]((?:19|20)\d{2})\b/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = Number(m[3]);
    if (a <= 12 && isValidIsoDate(y, a, b)) {
      return `${y}-${pad2(a)}-${pad2(b)}`;
    }
    if (b <= 12 && isValidIsoDate(y, b, a)) {
      return `${y}-${pad2(b)}-${pad2(a)}`;
    }
  }

  // MONTH DD, YYYY (e.g., OCTOBER 14, 2002 / OCT 14 2002)
  m = clean.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2}),?\s+((?:19|20)\d{2})\b/i);
  if (m) {
    const mon = MONTHS[m[1].toLowerCase()];
    if (mon && isValidIsoDate(m[3], mon, m[2])) {
      return `${m[3]}-${mon}-${pad2(m[2])}`;
    }
  }

  // DD MONTH YYYY
  m = clean.match(/\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?\s+((?:19|20)\d{2})\b/i);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase()];
    if (mon && isValidIsoDate(m[3], mon, m[1])) {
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
    reason: `Extracted name ("${extractedName}") does not match your PondoSync account name ("${accountName}"). Please verify you uploaded your own ID or request an admin review.`,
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
};

