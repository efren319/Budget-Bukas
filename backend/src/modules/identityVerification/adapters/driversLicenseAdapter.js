// ============================================
// Philippine Driver's License (LTO) OCR Adapter
// Modular adapter — can be extended or replaced without touching core routes.
// ============================================
const { parseFlexibleDate } = require('./sharedOcrParser');

const ID_TYPE = 'drivers_license';
const LABEL = "Philippine Driver's License";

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

function parseDriversLicensePass(text, lines) {
  // Extract LTO License Number on a single line (e.g., N01-23-456789 or D12-34-567890)
  const licMatch = text.match(/\b([A-Z]\d{2}[- ]?\d{2}[- ]?\d{6})\b/i);
  const rawIdNumber = licMatch ? licMatch[1].toUpperCase().replace(/ +/g, '-') : null;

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

  // Extract expiration separately so it cannot be mistaken for date of birth.
  let expirationDate = null;
  for (let i = 0; i < lines.length; i += 1) {
    if (!/\b(?:EXPIRATION|EXPIRY|EXPIRES)\b/i.test(lines[i])) continue;
    expirationDate = parseFlexibleDate(lines[i])
      || (i + 1 < lines.length ? parseFlexibleDate(lines[i + 1]) : null);
    if (expirationDate) break;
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
      expirationDate: darkParsed.expirationDate || lumParsed.expirationDate || null,
      address: darkParsed.address || lumParsed.address || null,
      rawIdNumber: lumParsed.rawIdNumber || darkParsed.rawIdNumber || null,
    },
    hasLicenseMarkers: /\b(LAND\s+TRANSPORTATION|DRIVER|LICENSE|LTO)\b/i.test(combinedText),
  };
}

module.exports = {
  idType: ID_TYPE,
  label: LABEL,
  parse: parseDriversLicenseOcr,
};

