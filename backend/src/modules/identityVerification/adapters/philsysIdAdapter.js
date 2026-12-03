// ============================================
// Philippine National ID (PhilSys / PhilID) OCR Adapter
// Modular adapter — can be extended or replaced without touching core routes.
// Supports both physical PhilID and Digital National ID layouts.
// ============================================
const { parseFlexibleDate } = require('./sharedOcrParser');

const ID_TYPE = 'philsys_id';
const LABEL = 'Philippine National ID (PhilSys ID)';

const NOISE_LINE_RE = /^(REPUBLIKA NG PILIPINAS|PHILIPPINE IDENTIFICATION|PHILIPPINE NATIONAL ID|PAMBANSANG PAGKAKAKILANLAN|REPUBLIC OF THE PHILIPPINES|PCN|PSN|APELY[I1L]DO|LAST\s*NA[MN]E|SURNA[MN]E|(?:MGA\s*)?PA[NG]{1,2}ALAN|G[I1L]VEN\s*NA[MN]ES?|NAMES?|G[I1L]TNANG(?:\s*APELY[I1L]DO)?|M[I1L]DDLE\s*NA[MN]E|PETSA\s+NG\s+KAPANGANAKAN|DATE\s+OF\s+BIRTH|OF\s+BIRTH|BIRTH\s*DATE|TIRAHAN|ADDRESS|SEX|KASARIAN|BLOOD\s*TYPE|MARITAL\s*STATUS|DIGITAL(?:\s*ID)?(?:\s*NUMBER)?)\b/i;

const ANY_FIELD_LABEL_RE = /(?:APELY[I1L]DO|LAST\s*NA[MN]E|SURNA[MN]E|(?:MGA\s*)?PA[NG]{1,2}ALAN|G[I1L]VEN\s*NA[MN]ES?|F[I1L]RST\s*NA[MN]E|G[I1L]TNANG|M[I1L]DDLE\s*NA[MN]E|PETSA\s+NG\s+KAPANGANAKAN|DATE\s+OF\s+BIRTH|TIRAHAN|ADDRESS|DIGITAL\s*ID\s*NUMBER)/i;

const BILINGUAL_LABEL_STRIP_RE = /(?:APELY[I1L]DO|LAST\s*NA[MN]E|SURNA[MN]E|(?:MGA\s*)?PA[NG]{1,2}ALAN|G[I1L]VEN\s*NA[MN]ES?|F[I1L]RST\s*NA[MN]E|G[I1L]TNANG\s*APELY[I1L]DO|M[I1L]DDLE\s*NA[MN]E|PETSA\s+NG\s+KAPANGANAKAN|DATE\s+OF\s+BIRTH|BIRTH\s*DATE|\bDOB\b|TIRAHAN|ADDRESS|DIGITAL\s*ID\s*NUMBER)/gi;

const VALID_SHORT_NAME_TOKENS = new Set(['JR', 'SR', 'II', 'III', 'IV', 'DE', 'DEL', 'LA', 'MA', 'NI', 'SY', 'YU', 'CO', 'GO', 'DY', 'NG', 'UY', 'ONG', 'TAN', 'LIM']);

function isLikelyDriverLicense(text) {
  return /\bLAND\s+TRANSPORTATION\s+OFFICE\b|\bDRIVER['’]?S\s+LICENSE\b|\bNON[\s-]?PROFESSIONAL\b/i.test(text);
}

function cleanFieldValue(val) {
  if (!val) return null;
  const cleaned = String(val)
    .replace(/\[.*?\]|\(.*?\)/g, ' ')
    .replace(/^[|:\-.,'"`*~©®™]+\s*|\s*[|:\-.,'"`*~©®™=]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length >= 2 ? cleaned : null;
}

/**
 * Clean OCR edge artifacts (QR glyphs, hologram specks, isolated lowercase/digit scraps)
 * around uppercase name values while preserving valid initials/suffixes (e.g. JR., M.).
 */
function cleanOcrNameValue(raw) {
  const base = cleanFieldValue(raw);
  if (!base) return null;

  // Strip QR/symbol artifacts and keep letters, spaces, periods, hyphens, apostrophes
  const normalized = base
    .replace(/[^A-Za-zÀ-ÿÑñ\s.'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return null;

  const tokens = normalized.split(' ').filter(Boolean);
  const allCapsLongCount = tokens.filter((t) => t.length >= 3 && t === t.toUpperCase()).length;
  const keepToken = (tok, isEdge) => {
    const bare = tok.replace(/\./g, '').toUpperCase();
    if (!bare) return false;
    if (VALID_SHORT_NAME_TOKENS.has(bare)) return true;
    // Allow single-letter middle initial with period (e.g., "S.")
    if (/^[A-Z]\.$/.test(tok)) return true;
    // Strip isolated lowercase or mixed-case 1–3 letter hologram/QR noise at edges when field is uppercase
    if (isEdge && allCapsLongCount >= 1 && /^[a-z]{1,3}$/.test(tok)) return false;
    if (isEdge && allCapsLongCount >= 1 && /^[A-Z][a-z]{1,2}$/.test(tok)) return false;
    // Strip isolated single-char artifacts at edges
    if (isEdge && bare.length === 1) return false;
    return /[A-Za-z]{2,}/.test(bare);
  };

  while (tokens.length > 0 && !keepToken(tokens[0], true)) tokens.shift();
  while (tokens.length > 0 && !keepToken(tokens[tokens.length - 1], true)) tokens.pop();

  const finalStr = tokens.join(' ').replace(/\s+/g, ' ').trim();
  return finalStr.length >= 2 ? finalStr : null;
}

function cleanAddressLine(raw) {
  const base = cleanFieldValue(raw);
  if (!base) return null;
  if (/[=|[\]{}]/.test(base) && !/\d{2,}.*,/.test(base)) return null;
  const trimmed = base
    .replace(/([A-Za-z])\/([A-Za-z])/g, '$1 $2')
    .replace(/\s+[|:;,\-]{1,2}$/, '')
    .trim();
  const realWords = trimmed.match(/[A-Za-z0-9]{2,}/g) || [];
  return trimmed.length >= 4 && realWords.length >= 1 ? trimmed : null;
}

function isPlausibleNameCandidate(val) {
  if (!val || NOISE_LINE_RE.test(val) || ANY_FIELD_LABEL_RE.test(val)) return false;
  if (parseFlexibleDate(val)) return false;
  // Reject 16-digit PCN lines or alphanumeric Digital ID codes (e.g. UOI845 / UOIB4S)
  if (/^\d{4}[- ]\d{4}/.test(val) || /^(?:UOI|UO1)\w{2,}$/i.test(val.trim())) return false;
  if (/\d/.test(val)) return false;
  return Boolean(cleanOcrNameValue(val));
}

function extractLabeledField(lines, labelRegex, { validate = null, stopAtRe = null } = {}) {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!labelRegex.test(line)) continue;

    // Case 1: Explicit colon format ("APELYIDO/LAST NAME: DELA CRUZ")
    const colonIdx = line.indexOf(':');
    if (colonIdx >= 0) {
      const rightOfColon = cleanFieldValue(line.slice(colonIdx + 1));
      if (
        rightOfColon &&
        !NOISE_LINE_RE.test(rightOfColon) &&
        !ANY_FIELD_LABEL_RE.test(rightOfColon) &&
        (!validate || validate(rightOfColon))
      ) {
        return { value: rightOfColon, index: i };
      }
    }

    // Case 2: Standard PhilSys card format — inspect up to 3 lines below label, skipping split labels or interleaved PCN
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j += 1) {
      const rawLine = lines[j];
      if (stopAtRe && stopAtRe.test(rawLine)) break;
      const nextVal = cleanFieldValue(rawLine);
      if (!nextVal || NOISE_LINE_RE.test(nextVal)) continue;
      if (ANY_FIELD_LABEL_RE.test(nextVal) && !labelRegex.test(nextVal)) break;
      if (validate && !validate(nextVal)) continue;
      return { value: nextVal, index: j };
    }

    // Case 3: Fallback inline remainder only if clean (no seal/QR symbols like = or |)
    const remainder = line
      .replace(BILINGUAL_LABEL_STRIP_RE, ' ')
      .replace(/^[\s\/|:;,.\-*•'"`0-9]+/, '')
      .replace(/[\s\/|:;,.\-*•'"`]+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
    BILINGUAL_LABEL_STRIP_RE.lastIndex = 0;
    if (
      colonIdx < 0 &&
      remainder.length >= 4 &&
      !/[=|[\]{}]/.test(remainder) &&
      /[A-Za-z]{3,}/.test(remainder) &&
      !NOISE_LINE_RE.test(remainder) &&
      !/^(NUMBER|NO|CARD)$/i.test(remainder) &&
      (!validate || validate(remainder))
    ) {
      return { value: cleanFieldValue(remainder), index: i };
    }
  }
  return { value: null, index: -1 };
}

function parseLinesPass(text, lines) {
  // Extract PCN / PSN ID number (16 digits on a single line e.g., 4904-2130-7295-3108)
  const pcnMatch = text.match(/\b(\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{4}|\d{16})\b/);
  const rawIdNumber = pcnMatch ? pcnMatch[1].replace(/ +/g, '-') : null;

  // Extract Last / Given / Middle names (matching bilingual PhilSys labels with mild OCR tolerance)
  const lastRaw = extractLabeledField(
    lines,
    /(?:(?<!GITNANG\s+)APELY[I1L]DO(?!.*M[I1L]DDLE)|LAST\s*NA[MN]E|SURNA[MN]E)/i,
    {
      validate: isPlausibleNameCandidate,
      stopAtRe: /(?:PA[NG]{1,2}ALAN|G[I1L]VEN|M[I1L]DDLE|PETSA|BIRTH|TIRAHAN|ADDRESS)/i,
    }
  );
  const givenRaw = extractLabeledField(
    lines,
    /(?:(?:MGA\s*)?PA[NG]{1,2}ALAN|G[I1L]VEN\s*NA[MN]ES?|F[I1L]RST\s*NA[MN]E)/i,
    {
      validate: isPlausibleNameCandidate,
      stopAtRe: /(?:G[I1L]TNANG|M[I1L]DDLE|PETSA|BIRTH|TIRAHAN|ADDRESS)/i,
    }
  );
  const middleRaw = extractLabeledField(
    lines,
    /(?:G[I1L]TNANG(?:\s*APELY[I1L]DO)?|M[I1L]DDLE\s*NA[MN]E)/i,
    {
      validate: isPlausibleNameCandidate,
      stopAtRe: /(?:PETSA|BIRTH|TIRAHAN|ADDRESS)/i,
    }
  );

  const lastName = cleanOcrNameValue(lastRaw.value);
  let givenName = cleanOcrNameValue(givenRaw.value);
  let middleName = cleanOcrNameValue(middleRaw.value);

  // Positional fallback: on PhilSys cards, GIVEN NAMES and MIDDLE NAME always sit between LAST NAME and DOB/ADDRESS
  if (lastName && lastRaw.index >= 0 && !givenName) {
    const positionalNames = [];
    let skipDigitalCode = false;
    for (let k = lastRaw.index + 1; k < Math.min(lines.length, lastRaw.index + 8); k += 1) {
      const candidateLine = lines[k];
      if (/(?:PETSA|DATE\s+OF\s+BIRTH|BIRTH\s*DATE|TIRAHAN|ADDRESS)/i.test(candidateLine)) break;
      if (/DIGITAL(?:\s*ID)?(?:\s*NUMBER)?/i.test(candidateLine)) {
        skipDigitalCode = true;
        continue;
      }
      if (skipDigitalCode) {
        skipDigitalCode = false;
        if (/^[A-Z0-9]{4,8}$/.test(candidateLine.trim())) continue;
      }
      if (isPlausibleNameCandidate(candidateLine)) {
        const cleaned = cleanOcrNameValue(candidateLine);
        if (cleaned && cleaned !== lastName) {
          positionalNames.push(cleaned);
        }
      }
    }
    if (positionalNames.length >= 1) {
      givenName = positionalNames[0];
      if (!middleName && positionalNames.length >= 2) {
        middleName = positionalNames[1];
      }
    }
  }

  let fullName = null;
  if (givenName || lastName) {
    fullName = [givenName, middleName, lastName].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  } else {
    const genericName = extractLabeledField(lines, /\b(?:FULL\s*NAME|NAME)\b/i, {
      validate: isPlausibleNameCandidate,
    });
    if (genericName.value) {
      fullName = cleanOcrNameValue(genericName.value);
    }
  }

  // Extract Date of Birth
  let dateOfBirth = null;
  const dobField = extractLabeledField(
    lines,
    /(?:PETSA\s+NG\s+KAPANGANAKAN|DATE\s+OF\s+BIRTH|BIRTH\s*DATE|\bDOB\b)/i,
    { validate: (v) => Boolean(parseFlexibleDate(v)) }
  );
  if (dobField.value) {
    dateOfBirth = parseFlexibleDate(dobField.value);
  }
  if (!dateOfBirth) {
    const curYear = new Date().getUTCFullYear();
    for (const line of lines) {
      const candidate = parseFlexibleDate(line);
      if (candidate && Number(candidate.slice(0, 4)) <= curYear - 12) {
        dateOfBirth = candidate;
        break;
      }
    }
  }

  // Extract Address (may span 1–2 lines)
  let address = null;
  const addrField = extractLabeledField(lines, /(?:TIRAHAN|ADDRESS)/i, {
    validate: (v) => Boolean(cleanAddressLine(v)),
  });
  if (addrField.value) {
    const firstPart = cleanAddressLine(addrField.value);
    const parts = firstPart ? [firstPart] : [];
    if (addrField.index >= 0 && addrField.index + 1 < lines.length) {
      const nextLine = cleanAddressLine(lines[addrField.index + 1]);
      if (
        nextLine &&
        !NOISE_LINE_RE.test(nextLine) &&
        !parseFlexibleDate(nextLine) &&
        !/^\d{4}[- ]\d{4}/.test(nextLine) &&
        /[A-Za-z]{3,}/.test(nextLine)
      ) {
        parts.push(nextLine);
      }
    }
    if (parts.length > 0) {
      address = parts.join(', ').replace(/,\s*,/g, ', ').trim();
    }
  }

  return { lastName, givenName, middleName, fullName, dateOfBirth, address, rawIdNumber };
}

function parsePhilSysOcr(ocrResult) {
  const text = String(ocrResult?.text || '');
  const altText = String(ocrResult?.altText || '');
  const combinedText = `${text}\n${altText}`;

  if (isLikelyDriverLicense(combinedText)) {
    return {
      ok: false,
      wrongIdType: 'drivers_license',
      message: "The uploaded image appears to be a Philippine Driver's License, not a PhilSys National ID. Please select Philippine Driver's License or upload your PhilSys ID.",
    };
  }

  // Dark-ink watermark-suppressed pass extracts clean black text; luminance pass captures textured/colored fields
  const darkParsed = altText ? parseLinesPass(altText, ocrResult.altLines || []) : {};
  const lumParsed = parseLinesPass(text, ocrResult.lines || []);

  // Merge name components across both passes so a missed given/middle name in one pass never reduces fullName to surname alone
  const mergedLast = darkParsed.lastName || lumParsed.lastName || null;
  const mergedGiven = darkParsed.givenName || lumParsed.givenName || null;
  const mergedMiddle = darkParsed.middleName || lumParsed.middleName || null;

  let mergedFullName = null;
  if (mergedGiven || mergedLast) {
    mergedFullName = [mergedGiven, mergedMiddle, mergedLast]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  } else {
    mergedFullName = darkParsed.fullName || lumParsed.fullName || null;
  }

  const extracted = {
    fullName: mergedFullName,
    dateOfBirth: darkParsed.dateOfBirth || lumParsed.dateOfBirth || null,
    address: darkParsed.address || lumParsed.address || null,
    rawIdNumber: lumParsed.rawIdNumber || darkParsed.rawIdNumber || null,
  };

  return {
    ok: true,
    idType: ID_TYPE,
    label: LABEL,
    extracted,
    hasPhilSysMarkers: /\b(PAMBANSANG|PHILIPPINE\s+IDENTIFICATION|PHILIPPINE\s+NATIONAL|PHILSYS|PCN|APELYIDO|REPUBLIKA)\b/i.test(combinedText),
  };
}

module.exports = {
  idType: ID_TYPE,
  label: LABEL,
  parse: parsePhilSysOcr,
};
