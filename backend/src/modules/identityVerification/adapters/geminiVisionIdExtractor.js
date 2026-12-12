// ============================================
// Gemini Vision ID Extractor
// Offloads ID OCR to Google Gemini Vision API (using GEMINI_API_KEY)
// so Render containers use negligible CPU/RAM and achieve high accuracy
// on real Philippine National IDs and Driver's Licenses.
// ============================================
const sharp = require('sharp');
const { parseFlexibleDate } = require('./sharedOcrParser');

const DEFAULT_ID_VISION_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-3.5-flash',
  'gemini-3.1-flash-lite',
];

const GEMINI_REQUEST_TIMEOUT_MS = 18_000;

function getVisionModelCandidates() {
  const configured = process.env.IDENTITY_GEMINI_MODEL?.trim();
  return [...new Set([configured, ...DEFAULT_ID_VISION_MODELS].filter(Boolean))];
}

function isGeminiVisionConfigured() {
  const disabled = String(process.env.IDENTITY_OCR_ENGINE || '').trim().toLowerCase() === 'tesseract';
  return !disabled && Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim());
}

function cleanTextField(value) {
  if (!value || typeof value !== 'string') return null;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (!cleaned || /^(null|none|n\/a|unknown|unreadable)$/i.test(cleaned)) return null;
  return cleaned;
}

function formatPhilSysIdNumber(raw) {
  if (!raw) return null;
  const digits = String(raw).replace(/[^0-9]/g, '');
  if (digits.length !== 16) return null;
  return digits.match(/.{4}/g).join('-');
}

function formatDriversLicenseNumber(raw) {
  if (!raw) return null;
  const compact = String(raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const m = compact.match(/^([A-Z])(\d{10})$/);
  if (!m) return null;
  return `${m[1]}${m[2].slice(0, 2)}-${m[2].slice(2, 4)}-${m[2].slice(4)}`;
}

function normalizeExtractedAddress(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (!lines.length) return null;
  return lines
    .reduce((acc, part) => {
      if (!acc) return part;
      const joinSpace = /\b(?:CITY\s+OF|MUNICIPALITY\s+OF|OF|SA|NG|DELA?|SAN|STA\.?|BRGY\.?|BARANGAY|PUROK)\s*$/i.test(acc) || /,\s*$/.test(acc);
      return `${acc}${joinSpace ? ' ' : ', '}${part}`;
    }, '')
    .replace(/,\s*,/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripFieldLabelWords(value) {
  const cleaned = cleanTextField(value);
  if (!cleaned) return null;
  const stripped = cleaned
    .replace(/\b(?:APELYIDO|LAST\s*NAME|SURNAME|MGA\s*PANGALAN|GIVEN\s*NAMES?|FIRST\s*NAME|GITNANG\s*APELYIDO|MIDDLE\s*NAME|PETSA\s*NG\s*KAPANGANAKAN|DATE\s*OF\s*BIRTH|TIRAHAN|ADDRESS|PHILIPPINE\s+IDENTIFICATION\s+CARD|REPUBLIKA\s+NG\s+PILIPINAS|PAMBANSANG\s+PAGKAKAKILANLAN)\b/gi, ' ')
    .replace(/^[\s:/|\-]+|[\s:/|\-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.length >= 2 ? stripped : null;
}

function buildVisionPrompt(expectedIdType) {
  const expectedLabel = expectedIdType === 'drivers_license'
    ? "Philippine Driver's License (LTO)"
    : 'Philippine National ID (PhilSys ID / PhilID / ePhilID)';

  return [
    'You are extracting exact identity fields from the front image of a Philippine government ID.',
    `The user selected ID type: "${expectedIdType}" (${expectedLabel}).`,
    '',
    'Carefully inspect the image pixels and transcribe ONLY what is visibly printed. NEVER guess or hallucinate.',
    'Return a single JSON object with these exact keys:',
    '{',
    '  "detectedIdCategory": "philsys_id" | "drivers_license" | "unsupported" | "unreadable",',
    '  "unsupportedLabel": string or null,',
    '  "lastName": string or null,',
    '  "givenNames": string or null,',
    '  "middleName": string or null,',
    '  "fullName": string or null,',
    '  "dateOfBirth": "YYYY-MM-DD" or null,',
    '  "expirationDate": "YYYY-MM-DD" or null,',
    '  "address": string or null,',
    '  "idNumber": string or null',
    '}',
    '',
    'Rules:',
    '1. If the document is a Philippine Passport, Postal ID, UMID/SSS ID, Pag-IBIG Card, PhilHealth ID, Voter\'s ID, PRC ID, or Student ID, set detectedIdCategory="unsupported" and unsupportedLabel to the document type name.',
    '2. If the document is clearly a Philippine Driver\'s License (LTO), set detectedIdCategory="drivers_license". If clearly a Philippine National ID / PhilID / ePhilID / PhilSys ID, set detectedIdCategory="philsys_id". If not a readable ID card or blank, set detectedIdCategory="unreadable".',
    '3. Do NOT include field labels (such as "Apelyido", "Given Names", "Gitnang Apelyido", "Philippine Identification Card", "Tirahan") inside name or address values.',
    '4. On PhilSys / PhilID cards, transcribe fullName in natural order: "<Given Names> <Middle Name> <Last Name>" (uppercase as printed).',
    '5. On LTO Driver\'s License cards, transcribe fullName as "LAST NAME, FIRST NAME MIDDLE NAME" (or populate lastName, givenNames, middleName).',
    '6. Format dateOfBirth and expirationDate strictly as YYYY-MM-DD (e.g. "SEPTEMBER 28, 2005" -> "2005-09-28", "2002/10/14" -> "2002-10-14"). Return null for expirationDate on PhilSys ID.',
    '7. Transcribe the COMPLETE address across all wrapped lines (including street, purok/barangay, city/municipality, and province, e.g. "180 PUROK 3, MABINI, CITY OF LIPA, BATANGAS").',
    '8. Transcribe idNumber accurately: 16-digit PCN for PhilSys (e.g. "4904-2130-7295-3104") or LTO License No (e.g. "N01-23-456789"). Double-check every digit carefully (especially 0 vs 9 vs 8, 1 vs 7).',
  ].join('\n');
}

function normalizeGeminiExtraction(rawJson, expectedIdType) {
  if (!rawJson || typeof rawJson !== 'object') return null;

  const category = String(rawJson.detectedIdCategory || '').trim().toLowerCase();
  if (category === 'unsupported') {
    return {
      ok: false,
      unsupportedLabel: cleanTextField(rawJson.unsupportedLabel) || 'Unsupported ID document',
    };
  }
  if (category === 'unreadable') {
    return {
      ok: false,
      unreadable: true,
    };
  }
  if (category === 'drivers_license' && expectedIdType === 'philsys_id') {
    return {
      ok: false,
      wrongIdType: 'drivers_license',
      message: "The uploaded image appears to be a Philippine Driver's License, not a PhilSys National ID. Please select Philippine Driver's License or upload your PhilSys ID.",
    };
  }
  if (category === 'philsys_id' && expectedIdType === 'drivers_license') {
    return {
      ok: false,
      wrongIdType: 'philsys_id',
      message: "The uploaded image appears to be a PhilSys National ID, not a Philippine Driver's License. Please select Philippine National ID or upload your Driver's License.",
    };
  }

  const lastName = stripFieldLabelWords(rawJson.lastName);
  const givenNames = stripFieldLabelWords(rawJson.givenNames);
  const middleName = stripFieldLabelWords(rawJson.middleName);
  let fullName = stripFieldLabelWords(rawJson.fullName);

  if (expectedIdType === 'philsys_id' && (givenNames || lastName)) {
    fullName = [givenNames, middleName, lastName].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  } else if (expectedIdType === 'drivers_license' && !fullName && lastName && givenNames) {
    fullName = `${lastName}, ${[givenNames, middleName].filter(Boolean).join(' ')}`.trim();
  }

  const dobRaw = cleanTextField(rawJson.dateOfBirth);
  const dateOfBirth = dobRaw ? parseFlexibleDate(dobRaw, { allowFuture: false }) : null;
  const expRaw = cleanTextField(rawJson.expirationDate);
  const expirationDate = expectedIdType === 'drivers_license' && expRaw
    ? parseFlexibleDate(expRaw, { allowFuture: true })
    : null;

  const address = normalizeExtractedAddress(rawJson.address);
  const rawIdNumCandidate = cleanTextField(rawJson.idNumber);
  const rawIdNumber = expectedIdType === 'drivers_license'
    ? formatDriversLicenseNumber(rawIdNumCandidate)
    : formatPhilSysIdNumber(rawIdNumCandidate);

  const label = expectedIdType === 'drivers_license'
    ? "Philippine Driver's License"
    : 'Philippine National ID (PhilSys ID)';

  return {
    ok: true,
    idType: expectedIdType,
    label,
    extracted: {
      fullName: fullName || null,
      dateOfBirth: dateOfBirth || null,
      expirationDate: expirationDate || null,
      address: address || null,
      rawIdNumber: rawIdNumber || null,
    },
  };
}

/**
 * Extract structured ID fields via Gemini Vision API.
 * Returns { usedGemini: true, parsed, confidence, model } or null when unavailable/failed.
 */
async function extractIdWithGeminiVision(fileBuffer, expectedIdType) {
  if (!isGeminiVisionConfigured() || !Buffer.isBuffer(fileBuffer) || fileBuffer.length === 0) {
    return null;
  }

  const apiKey = process.env.GEMINI_API_KEY.trim();
  const preparedJpeg = await sharp(fileBuffer)
    .rotate()
    .resize({ width: 1500, height: 1500, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 92, mozjpeg: false })
    .toBuffer();

  const base64Image = preparedJpeg.toString('base64');
  const prompt = buildVisionPrompt(expectedIdType);
  const models = getVisionModelCandidates();

  for (const model of models) {
    let timeoutId = null;
    try {
      const controller = new AbortController();
      timeoutId = setTimeout(() => controller.abort(), GEMINI_REQUEST_TIMEOUT_MS);

      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  { text: prompt },
                  {
                    inline_data: {
                      mime_type: 'image/jpeg',
                      data: base64Image,
                    },
                  },
                ],
              },
            ],
            generationConfig: {
              temperature: 0,
              responseMimeType: 'application/json',
            },
          }),
          signal: controller.signal,
        }
      );

      clearTimeout(timeoutId);
      timeoutId = null;

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        console.warn(`[IdentityVerification] Gemini Vision (${model}) HTTP ${response.status}: ${errBody.slice(0, 180)}`);
        continue;
      }

      const payload = await response.json().catch(() => null);
      const rawText = payload?.candidates?.[0]?.content?.parts
        ?.map((p) => p?.text || '')
        .join('')
        .trim();
      if (!rawText) continue;

      const jsonText = rawText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      let parsedJson;
      try {
        parsedJson = JSON.parse(jsonText);
      } catch {
        continue;
      }

      const parsed = normalizeGeminiExtraction(parsedJson, expectedIdType);
      if (!parsed) continue;

      return {
        usedGemini: true,
        model: payload?.modelVersion || model,
        parsed,
        confidence: 98,
        charCount: jsonText.replace(/[^A-Za-z0-9]/g, '').length,
      };
    } catch (err) {
      console.warn(`[IdentityVerification] Gemini Vision (${model}) error:`, err?.message || err);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  return null;
}

module.exports = {
  isGeminiVisionConfigured,
  extractIdWithGeminiVision,
  normalizeGeminiExtraction,
};
