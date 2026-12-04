// ============================================
// Philippine Driver's License (LTO) OCR Adapter
// Modular adapter — can be extended or replaced without touching core routes.
// ============================================
const { parseFlexibleDate } = require('./sharedOcrParser');

const ID_TYPE = 'drivers_license';
const LABEL = "Philippine Driver's License";
const ID_NUMBER_CROP = { left: 0.14, top: 0.44, width: 0.84, height: 0.44 };
const PORTRAIT_NUMBER_CROP = { left: 0.03, top: 0.42, width: 0.94, height: 0.46 };

const STOP_FIELD_RE = /^(LAND\s+TRANSPORTATION|DRIVER|LICENSE\s*NO|EXPIRATION|AGENCY\s*CODE|NATIONALITY|SEX|DATE\s*OF\s*BIRTH|WEIGHT|HEIGHT|BLOOD|EYES|RESTRICTIONS|CONDITIONS|DL\s*CODES|ADDRESS|LAST\s*NAME)/i;

function isLikelyPhilSys(text) {
  return /\bPAMBANSANG\s+PAGKAKAKILANLAN\b|\bPHILIPPINE\s+IDENTIFICATION\s+CARD\b|\bPHILSYS\b/i.test(text);
}

function cleanVal(val) {
  if (!val) return null;
  const cleaned = String(val).replace(/^[|:\-.\s]+|[|:\-.\s]+$/g, '').replace(/\s+/g, ' ').trim();
  return cleaned.length >= 2 ? cleaned : null;
}

function findNextContentLine(lines, startIndex) {
  for (let j = startIndex + 1; j < Math.min(lines.length, startIndex + 3); j += 1) {
    const val = cleanVal(lines[j]);
    if (val && !STOP_FIELD_RE.test(val)) {
      return { value: val, index: j };
    }
  }
  return { value: null, index: -1 };
}

function formatLtoNumber(letter, rawDigits) {
  const digits = String(rawDigits || '')
    .toUpperCase()
    .replace(/[OQD]/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/S/g, '5')
    .replace(/B/g, '8')
    .replace(/Z/g, '2')
    .replace(/G/g, '6');
  if (!/^[A-Z]$/.test(letter) || !/^\d{10}$/.test(digits)) return null;
  if ((String(rawDigits).match(/\d/g) || []).length < 6) return null;
  return `${letter}${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4)}`;
}

function extractLicenseNumber(text) {
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.replace(/[–—−_·•~=*’‘]/g, '-');
    const numberLine = line.replace(/\b(?:LICENSE|LICENCE|DL|ID)\s*(?:NO\.?|NUMBER|#)?[:.]?\b/ig, ' ');

    // 1) Prefer grouped LTO 3-2-6 pattern (tolerates space after leading letter or duplicate "NO01-23-456789")
    const grouped = numberLine.match(/(?<![A-Z0-9])([A-Z])\s*([0-9OQDILSBZG]{2,3})[\s\-.:,/]+([0-9OQDILSBZG]{2})[\s\-.:,/]+([0-9OQDILSBZG]{3}[\s\-]?[0-9OQDILSBZG]{3}|[0-9OQDILSBZG]{6})(?![0-9])/gi) || [];
    for (const matchStr of grouped) {
      const m = matchStr.match(/^([A-Z])\s*([0-9OQDILSBZG]{2,3})[\s\-.:,/]+([0-9OQDILSBZG]{2})[\s\-.:,/]+(.+)$/i);
      if (!m) continue;
      // If OCR inserted a phantom O/0 between leading letter and 2 digits ("NO01-23-456789"), keep last 2 chars
      const headDigits = m[2].length === 3 && /^[OQD0]/i.test(m[2]) ? m[2].slice(1) : m[2];
      if (headDigits.length !== 2) continue;
      const tailDigits = m[4].replace(/[\s-]/g, '');
      const formatted = formatLtoNumber(m[1].toUpperCase(), `${headDigits}${m[3]}${tailDigits}`);
      if (formatted) return formatted;
    }

    // 2) Fallback: sliding boundary-aware 11-character LTO number
    const boundaryRe = /(?<![A-Z0-9])[A-Z]/gi;
    let startMatch;
    while ((startMatch = boundaryRe.exec(numberLine)) !== null) {
      const slice = numberLine.slice(startMatch.index);
      const candMatch = slice.match(/^([A-Z](?:[\s\-.,:]*[A-Z0-9]){10})(?![0-9])/i);
      if (candMatch) {
        const characters = candMatch[1].replace(/[^A-Z0-9]/gi, '').toUpperCase();
        const formatted = formatLtoNumber(characters[0], characters.slice(1));
        if (formatted) return formatted;
      }
      boundaryRe.lastIndex = startMatch.index + 1;
    }
  }
  return null;
}

function parseDriversLicensePass(text, lines) {
  // Extract an LTO number such as N01-23-456789, tolerating common OCR digit confusions.
  const rawIdNumber = extractLicenseNumber(text);

  // Extract Name: LTO header "Last Name, First Name, Middle Name" or separate labels
  let fullName = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/LAST\s*NAME.*FIRST\s*NAME/i.test(line)) {
      const colonIdx = line.indexOf(':');
      if (colonIdx >= 0) {
        const after = cleanVal(line.slice(colonIdx + 1));
        if (after && !STOP_FIELD_RE.test(after)) {
          fullName = after;
          break;
        }
      }
      const next = findNextContentLine(lines, i);
      if (next.value) {
        fullName = next.value;
        break;
      }
    }
  }

  if (!fullName) {
    let last = null;
    let first = null;
    let middle = null;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!last && /\bLAST\s*NAME\b/i.test(line)) {
        last = cleanVal(line.split(':').slice(1).join(':')) || findNextContentLine(lines, i).value;
      } else if (!first && /\bFIRST\s*NAME\b/i.test(line)) {
        first = cleanVal(line.split(':').slice(1).join(':')) || findNextContentLine(lines, i).value;
      } else if (!middle && /\bMIDDLE\s*NAME\b/i.test(line)) {
        middle = cleanVal(line.split(':').slice(1).join(':')) || findNextContentLine(lines, i).value;
      } else if (!fullName && /\b(?:FULL\s*NAME|NAME)\b/i.test(line) && !/LAST|FIRST|MIDDLE/i.test(line)) {
        fullName = cleanVal(line.split(':').slice(1).join(':')) || findNextContentLine(lines, i).value;
      }
    }
    if (!fullName && (first || last)) {
      fullName = [first, middle, last].filter(Boolean).join(' ').trim();
    }
  }

  // Extract Date of Birth (prioritize DOB label; avoid Expiration Date)
  let dateOfBirth = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/(?:DATE\s*OF\s*BIRTH|BIRTH\s*DATE|\bDOB\b)/i.test(line)) {
      dateOfBirth = parseFlexibleDate(line) || (i + 1 < lines.length ? parseFlexibleDate(lines[i + 1]) : null);
      if (dateOfBirth) break;
    }
  }

  // Extract expiration separately so it cannot be mistaken for date of birth (search up to 3 lines below split two-column header).
  let expirationDate = null;
  for (let i = 0; i < lines.length; i += 1) {
    if (!/\b(?:EXPIRATION|EXPIRY|EXPIRES)\b/i.test(lines[i])) continue;
    for (let j = i; j < Math.min(lines.length, i + 4); j += 1) {
      const candidate = parseFlexibleDate(lines[j], { allowFuture: true });
      if (candidate && candidate !== dateOfBirth) {
        expirationDate = candidate;
        break;
      }
    }
    if (expirationDate) break;
  }
  if (!expirationDate) {
    const minExpYear = dateOfBirth ? Number(dateOfBirth.slice(0, 4)) + 16 : 2020;
    for (const line of lines) {
      const candidate = parseFlexibleDate(line, { allowFuture: true });
      if (candidate && candidate !== dateOfBirth && Number(candidate.slice(0, 4)) >= minExpYear) {
        expirationDate = candidate;
        break;
      }
    }
  }
  if (!dateOfBirth) {
    const curYear = new Date().getUTCFullYear();
    for (const line of lines) {
      if (/EXPIR/i.test(line)) continue;
      const candidate = parseFlexibleDate(line);
      if (candidate && Number(candidate.slice(0, 4)) <= curYear - 16) {
        dateOfBirth = candidate;
        break;
      }
    }
  }

  // Extract Address
  let address = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/\bADDRESS\b/i.test(line)) {
      const colonPart = cleanVal(line.split(':').slice(1).join(':'));
      const parts = [];
      if (colonPart && !STOP_FIELD_RE.test(colonPart)) {
        parts.push(colonPart);
      } else {
        const firstLine = findNextContentLine(lines, i);
        if (firstLine.value) {
          parts.push(firstLine.value);
          if (firstLine.index + 1 < lines.length) {
            const secondLine = cleanVal(lines[firstLine.index + 1]);
            if (
              secondLine &&
              !STOP_FIELD_RE.test(secondLine) &&
              !/\b[A-Z]\d{2}[- ]?\d{2}/.test(secondLine) &&
              !parseFlexibleDate(secondLine)
            ) {
              parts.push(secondLine);
            }
          }
        }
      }
      if (parts.length > 0) {
        address = parts.join(', ').replace(/,\s*,/g, ', ').trim();
        break;
      }
    }
  }

  return { fullName, dateOfBirth, expirationDate, address, rawIdNumber };
}

function parseDriversLicenseOcr(ocrResult) {
  const text = String(ocrResult?.text || '');
  const altText = String(ocrResult?.altText || '');
  const combinedText = `${text}\n${altText}`;

  if (isLikelyPhilSys(combinedText)) {
    return {
      ok: false,
      wrongIdType: 'philsys_id',
      message: 'The uploaded image appears to be a PhilSys National ID, not a Philippine Driver\'s License. Please select Philippine National ID or upload your Driver\'s License.',
    };
  }

  const darkParsed = altText ? parseDriversLicensePass(altText, ocrResult.altLines || []) : {};
  const lumParsed = parseDriversLicensePass(text, ocrResult.lines || []);

  // Prefer the pass with a more complete multi-word name if one pass missed part of the name line
  const pickBetterName = (a, b) => {
    if (!a) return b || null;
    if (!b) return a || null;
    const wcA = a.trim().split(/\s+/).length;
    const wcB = b.trim().split(/\s+/).length;
    if (wcB > wcA && wcA === 1) return b;
    return a;
  };

  return {
    ok: true,
    idType: ID_TYPE,
    label: LABEL,
    extracted: {
      fullName: pickBetterName(darkParsed.fullName, lumParsed.fullName),
      dateOfBirth: darkParsed.dateOfBirth || lumParsed.dateOfBirth || null,
      expirationDate: lumParsed.expirationDate || darkParsed.expirationDate || null,
      address: darkParsed.address || lumParsed.address || null,
      rawIdNumber: lumParsed.rawIdNumber || darkParsed.rawIdNumber || extractLicenseNumber(ocrResult?.rawText) || null,
    },
    hasLicenseMarkers: /\b(LAND\s+TRANSPORTATION|DRIVER|LICENSE|LTO)\b/i.test(combinedText),
  };
}

module.exports = {
  idType: ID_TYPE,
  label: LABEL,
  idNumberCrop: ID_NUMBER_CROP,
  portraitNumberCrop: PORTRAIT_NUMBER_CROP,
  parse: parseDriversLicenseOcr,
};

