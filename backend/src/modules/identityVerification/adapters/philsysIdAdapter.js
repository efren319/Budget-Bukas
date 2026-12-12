// ============================================
// Philippine National ID (PhilSys / PhilID) OCR Adapter
// Modular adapter — can be extended or replaced without touching core routes.
// Supports both physical PhilID and Digital National ID layouts.
// ============================================
const { parseFlexibleDate } = require('./sharedOcrParser');

const ID_TYPE = 'philsys_id';
const LABEL = 'Philippine National ID (PhilSys ID)';
const PCN_CROP = { left: 0.01, top: 0.11, width: 0.66, height: 0.29 };
const PORTRAIT_PCN_CROP = { left: 0.04, top: 0.34, width: 0.92, height: 0.36 };
const ADDRESS_CROP = { left: 0.02, top: 0.68, width: 0.95, height: 0.28 };

const NOISE_LINE_RE = /^(REPUBLIKA NG PILIPINAS|PHILIPPINE\s+[ILF1]?DENTIFICATION|PHILIPPINE NATIONAL ID|PAMBANSANG PAGKAKAKILANLAN|REPUBLIC OF THE PHILIPPINES|PCN|PSN|APELY[I1L]DO|LAST\s*NA[MN]E|SURNA[MN]E|(?:MGA\s*)?PA[NG]{1,2}ALAN\w*|G[I1L]VEN\s*NA[MN]ES?|NAMES?|G[I1L]T[HN]ANG(?:\s*APE\w*)?|M[I1L]DD[LI1]E\s*NA[MN]E|PETSA\s+NG\s+KAPANGANAKAN|DATE\s+OF\s+BIRTH|OF\s+BIRTH|BIRTH\s*DATE|TIRAHAN|ADDRESS|SEX|KASARIAN|BLOOD\s*TYPE|MARITAL\s*STATUS|DIGITAL(?:\s*ID)?(?:\s*NUMBER)?)\b/i;

const ANY_FIELD_LABEL_RE = /(?:APELY[I1L]DO|LAST\s*NA[MN]E|SURNA[MN]E|(?:MGA\s*)?PA[NG]{1,2}ALAN|G[I1L]VEN\s*NA[MN]ES?|F[I1L]RST\s*NA[MN]E|G[I1L]T[HN]ANG|M[I1L]DD[LI1]E\s*NA[MN]E|PETSA\s+NG\s+KAPANGANAKAN|DATE\s+OF\s+BIRTH|TIRAHAN|ADDRESS|DIGITAL\s*ID\s*NUMBER)/i;

const BILINGUAL_LABEL_STRIP_RE = /(?:APELY[I1L]DO|LAST\s*NA[MN]E|SURNA[MN]E|(?:MGA\s*)?PA[NG]{1,2}ALAN|G[I1L]VEN\s*NA[MN]ES?|F[I1L]RST\s*NA[MN]E|G[I1L]T[HN]ANG\s*(?:APE\w*)?|M[I1L]DD[LI1]E\s*NA[MN]E|PETSA\s+NG\s+KAPANGANAKAN|DATE\s+OF\s+BIRTH|BIRTH\s*DATE|\bDOB\b|TIRAHAN|ADDRESS|DIGITAL\s*ID\s*NUMBER)/gi;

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

  const tokens = normalized.split(' ').filter(Boolean).flatMap((token) => {
    // OCR can join a suffix to the given name (for example, "EFRENJR.").
    const suffix = token.match(/^([A-Za-zÀ-ÿÑñ]{3,}?)(JR|SR|III|II|IV)\.?$/i);
    return suffix ? [suffix[1], suffix[2]] : [token];
  });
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
  const edgeTrimmed = base.replace(/^[\s|[\]{}=]+|[\s|[\]{}=]+$/g, '').trim();
  if (!edgeTrimmed) return null;
  if (/[=|[\]{}]/.test(edgeTrimmed) && !/\d{2,}.*,/.test(edgeTrimmed)) return null;
  let trimmed = edgeTrimmed
    .replace(/_/g, ' ')
    .replace(/([A-Za-z])\/([A-Za-z])/g, '$1 $2')
    .replace(/\s+[|:;,\-]{1,2}$/, '')
    .trim();
  const tokens = trimmed.split(/\s+/).filter((token) => {
    if (/^[A-Za-z]$/.test(token)) return false;
    if (/[A-Za-z]/.test(token) && /\d/.test(token) && !/^\d{1,4}[A-Za-z]$/.test(token)) return false;
    return true;
  });
  trimmed = tokens.join(' ');
  const firstNumber = trimmed.search(/\b\d{1,5}\b/);
  if (firstNumber > 0 && /^[A-Z]{1,2}\s+$/i.test(trimmed.slice(0, firstNumber))) {
    trimmed = trimmed.slice(firstNumber);
  }
  const realWords = trimmed.match(/[A-Za-z0-9]{2,}/g) || [];
  return trimmed.length >= 4 && realWords.length >= 1 && /[A-Za-z]{3,}/.test(trimmed) ? trimmed : null;
}

function addressTokens(value) {
  const clean = cleanAddressLine(value);
  if (!clean) return [];
  return clean.split(/\s+/).map((text) => ({
    text: text.replace(/[,;:]+$/, ''),
    normalized: text.replace(/[^A-Za-z0-9]/g, '').toUpperCase(),
    commaAfter: /,$/.test(text),
  })).filter((token) => token.normalized);
}

function addressWordDistance(first, second) {
  const previous = Array.from({ length: second.length + 1 }, (_, index) => index);
  for (let i = 1; i <= first.length; i += 1) {
    let diagonal = previous[0];
    previous[0] = i;
    for (let j = 1; j <= second.length; j += 1) {
      const above = previous[j];
      previous[j] = Math.min(
        previous[j] + 1,
        previous[j - 1] + 1,
        diagonal + (first[i - 1] === second[j - 1] ? 0 : 1)
      );
      diagonal = above;
    }
  }
  return previous[second.length];
}

function splitMergedAddressWords(reads) {
  const tokenLists = reads.map(addressTokens);
  const wordSources = new Map();
  const adjacentWordPairs = [];
  tokenLists.forEach((tokens, readIndex) => {
    for (const token of tokens) {
      if (token.normalized.length < 5) continue;
      if (!wordSources.has(token.normalized)) wordSources.set(token.normalized, new Set());
      wordSources.get(token.normalized).add(readIndex);
    }
    for (let index = 0; index < tokens.length - 1; index += 1) {
      const first = tokens[index].normalized;
      const second = tokens[index + 1].normalized;
      if (first.length >= 3 && second.length >= 3) {
        adjacentWordPairs.push({ first, second, readIndex });
      }
    }
  });

  return tokenLists.map((tokens, readIndex) => tokens.flatMap((token) => {
    const adjacentPair = adjacentWordPairs.find((pair) => {
      if (pair.readIndex === readIndex || !token.normalized.endsWith(pair.second)) return false;
      return addressWordDistance(token.normalized, `${pair.first}${pair.second}`) <= 1;
    });
    if (adjacentPair) {
      const splitAt = token.normalized.length - adjacentPair.second.length;
      return [
        { text: token.normalized.slice(0, splitAt), normalized: token.normalized.slice(0, splitAt), commaAfter: false },
        { text: token.normalized.slice(splitAt), normalized: token.normalized.slice(splitAt), commaAfter: token.commaAfter },
      ];
    }

    const boundary = [...wordSources.entries()]
      .filter(([word, sources]) => word !== token.normalized && sources.size >= 2)
      .filter(([word]) => token.normalized.endsWith(word) || token.normalized.startsWith(word))
      .filter(([word]) => token.normalized.length - word.length >= 3)
      .sort((first, second) => second[0].length - first[0].length)[0];

    if (!boundary) return [token];
    const splitAt = token.normalized.endsWith(boundary[0])
      ? token.normalized.length - boundary[0].length
      : boundary[0].length;
    const first = token.normalized.slice(0, splitAt);
    const second = token.normalized.slice(splitAt);
    return [
      { text: first, normalized: first, commaAfter: false },
      { text: second, normalized: second, commaAfter: token.commaAfter },
    ];
  }));
}

function bestAddressRead(reads) {
  const candidates = reads.map((read) => {
    const value = typeof read === 'string' ? read : read?.text;
    return {
      value: cleanAddressLine(value),
      confidence: Number(read?.confidence) || 0,
    };
  }).filter((candidate) => candidate.value);
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0].value;

  // Keep duplicate reads: each preprocessing channel is independent OCR evidence.
  const tokenLists = splitMergedAddressWords(candidates.map((candidate) => candidate.value));
  const scores = tokenLists.map((tokens, readIndex) => {
    const words = tokens.map((token) => token.normalized);
    let score = tokens.length * 2.5 + (words[0] && /^\d{1,5}$/.test(words[0]) ? 5 : 0);
    score += candidates[readIndex].confidence / 200;

    for (const word of words) {
      if (word.length <= 2 && !/^\d+$/.test(word)) score -= 1;
      let supportedBy = 0;
      for (let otherIndex = 0; otherIndex < tokenLists.length; otherIndex += 1) {
        if (readIndex === otherIndex) continue;
        const bestSimilarity = Math.max(0, ...tokenLists[otherIndex].map((other) => {
          const longest = Math.max(word.length, other.normalized.length) || 1;
          return 1 - addressWordDistance(word, other.normalized) / longest;
        }));
        const requiredSimilarity = word.length >= 6 ? 0.82 : 0.86;
        if (bestSimilarity >= requiredSimilarity) supportedBy += bestSimilarity;
      }
      if (word.length >= 3 && /[A-Z]/.test(word)) {
        score += supportedBy * 4;
        if (supportedBy === 0) score -= 2;
      }
      const oneLetterLongerThanAnotherRead = tokenLists.some((otherTokens, otherIndex) =>
        otherIndex !== readIndex && otherTokens.some((other) =>
          other.normalized.length < word.length && addressWordDistance(word, other.normalized) === 1
        )
      );
      if (oneLetterLongerThanAnotherRead) score -= 0.75;
    }
    const maxTokenCount = Math.max(...tokenLists.map((t) => t.length));
    if (tokens.length <= 2 && maxTokenCount >= 4) score -= 12;
    return { score, tokens };
  }).sort((first, second) => second.score - first.score);

  return scores[0].tokens
    .map((token) => `${token.text}${token.commaAfter ? ',' : ''}`)
    .join(' ');
}

function nameReadScore(value) {
  const tokens = String(value || '').split(/\s+/).filter(Boolean);
  const letters = tokens.join('').replace(/[^A-Za-zÀ-ÿÑñ]/g, '');
  const weakTokens = tokens.filter((token) => {
    const normalized = token.replace(/[^A-Za-zÀ-ÿÑñ]/g, '').toUpperCase();
    return normalized.length <= 3 && !VALID_SHORT_NAME_TOKENS.has(normalized);
  });
  return letters.length + tokens.length * 2 - weakTokens.length * 4;
}

function bestNameRead(reads) {
  return reads
    .map(cleanOcrNameValue)
    .filter(Boolean)
    .sort((first, second) => nameReadScore(second) - nameReadScore(first))[0] || null;
}

function isPlausibleAddressContinuation(value) {
  const clean = cleanAddressLine(value);
  if (!clean) return false;
  const words = clean.match(/[A-Za-z]{3,}/g) || [];
  return words.length >= 1;
}

function normalizePcnCandidate(raw, { strictGrouped = false } = {}) {
  if (!raw) return null;
  const characters = String(raw)
    .replace(/[|!]/g, '1')
    .replace(strictGrouped ? /[[\]()/\\]/g : /(?=a)b/g, '1')
    .replace(/[^A-Z0-9]/gi, '')
    .toUpperCase();
  if (characters.length !== 16 || parseFlexibleDate(raw)) return null;
  const digitCount = (characters.match(/\d/g) || []).length;
  if (digitCount < (strictGrouped ? 13 : 12)) return null;
  let mapped = characters
    .replace(/[OQD]/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/S/g, '5')
    .replace(/B/g, '8')
    .replace(/Z/g, '2')
    .replace(/G/g, '6');
  if (strictGrouped) {
    mapped = mapped
      .replace(/A/g, '4')
      .replace(/E/g, '3')
      .replace(/T/g, '7');
  }
  return /^\d{16}$/.test(mapped) ? mapped.match(/.{4}/g).join('-') : null;
}

function extractPhilSysPcn(text) {
  const rawLines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/[–—−_·•~=*’‘]/g, '-').trim())
    .filter(Boolean);

  // Include adjacent pairs as final fallback in case Digital ID wraps PCN across 2 lines (8 + 8 digits)
  const searchLines = [...rawLines];
  for (let i = 0; i < rawLines.length - 1; i += 1) {
    searchLines.push(`${rawLines[i]} ${rawLines[i + 1]}`);
  }

  for (const line of searchLines) {
    // 1) Strip label prefixes so "ID 4904...", "PON4904...", or unspaced "PCN4904..." don't block or swallow digits
    const cleanLine = line
      .replace(/(?:P[CGQO0]?[NM]|PSN|PH[I1]LSYS|DIGITAL\s*I?D|I[D0])\s*(?:NO\.?|NUMBER|#|:|\.)?/gi, ' ');

    // 2) Exact 4-4-4-4 grouped numeric match (tolerate an adjacent noisy speck letter)
    const exactGrouped = cleanLine.match(/(?<![0-9])\d{4}(?:[\s\-.:,/]+\d{4}){3}(?![0-9])/);
    if (exactGrouped) {
      const normalized = normalizePcnCandidate(exactGrouped[0]);
      if (normalized) return normalized;
    }

    // 3) Compact 16-digit sequence
    const exactCompact = cleanLine.match(/(?<![A-Z0-9])\d{16}(?![A-Z0-9])/);
    if (exactCompact) {
      const normalized = normalizePcnCandidate(exactCompact[0]);
      if (normalized) return normalized;
    }

    // 4) 4-group fuzzy match with OCR digit repair including A/E/T/[/]/| in 4-4-4-4 structure
    const fuzzyGrouped = cleanLine.match(/(?<![0-9])[0-9OQDILSBZGAET|![\]()\/]{4}(?:[\s\-.:,/;']+[0-9OQDILSBZGAET|![\]()\/]{4}){3}(?![0-9])/gi) || [];
    for (const cand of fuzzyGrouped) {
      const normalized = normalizePcnCandidate(cand, { strictGrouped: true });
      if (normalized) return normalized;
    }

    // 5) Sliding boundary match when group spacing is merged or uneven
    const boundaryRe = /(?<![0-9])[0-9OQDILSBZG|!]/gi;
    let startMatch;
    while ((startMatch = boundaryRe.exec(cleanLine)) !== null) {
      const slice = cleanLine.slice(startMatch.index);
      const candMatch = slice.match(/^([0-9OQDILSBZG|!](?:[\s\-.,:/'"]*[0-9OQDILSBZG|!]){15})(?![0-9])/i);
      if (candMatch) {
        const normalized = normalizePcnCandidate(candMatch[1]);
        if (normalized) return normalized;
      }
      boundaryRe.lastIndex = startMatch.index + 1;
    }
  }
  return null;
}

function isPlausibleNameCandidate(val) {
  if (!val || NOISE_LINE_RE.test(val) || ANY_FIELD_LABEL_RE.test(val)) return false;
  // Reject OCR label fragments such as "of Bir Mga Pangal" as a person's name.
  if (/\b(?:MGA|PANGAL\w*|GIVEN|NAMES?|APELY\w*|APE|GIT[NH]ANG|GITHANG|MIDDLE|DATE|BIRTH|TIRAHAN|ADDRESS|KAPANGANAKAN|OF|THE|PHILIPPINE|REPUBLIKA|PILIPINAS|PAMBANSANG|PAGKAKAKILANLAN|IDENTIFICATION|[ILF1]DENTIFICATION|CARD)\b/i.test(val)) return false;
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
  const rawIdNumber = extractPhilSysPcn(text);

  // Extract Last / Given / Middle names (matching bilingual PhilSys labels with mild OCR tolerance)
  const lastRaw = extractLabeledField(
    lines,
    /(?:(?<!GITNANG\s+)APELY[I1L]DO(?!.*M[I1L]DD[LI1]E)|LAST\s*NA[MN]E|SURNA[MN]E)/i,
    {
      validate: isPlausibleNameCandidate,
      stopAtRe: /(?:PA[NG]{1,2}ALAN|G[I1L]VEN|M[I1L]DD[LI1]E|PETSA|BIRTH|TIRAHAN|ADDRESS)/i,
    }
  );
  const givenRaw = extractLabeledField(
    lines,
    /(?:(?:MGA\s*)?PA[NG]{1,2}ALAN\w*|G[I1L]VEN\s*NA[MN]ES?|F[I1L]RST\s*NA[MN]E)/i,
    {
      validate: isPlausibleNameCandidate,
      stopAtRe: /(?:G[I1L]TNANG|M[I1L]DD[LI1]E|PETSA|BIRTH|TIRAHAN|ADDRESS)/i,
    }
  );
  const middleRaw = extractLabeledField(
    lines,
    /(?:G[I1L]T[HN]ANG(?:\s*APE\w*)?|M[I1L]DD[LI1]E\s*NA[MN]E)/i,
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
    /(?:PETSA\s+NG\s+KAPANGANAKAN|(?:NG\s+)?KAPANGANAKAN|DATE\s+OF\s+BIRTH|BIRTH\s*DATE|\bDOB\b)/i,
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
    if (addrField.index >= 0) {
      let skippedNoise = false;
      for (let index = addrField.index + 1; index < Math.min(lines.length, addrField.index + 4); index += 1) {
        const rawCandidate = lines[index];
        if (!rawCandidate || NOISE_LINE_RE.test(rawCandidate) || ANY_FIELD_LABEL_RE.test(rawCandidate) || parseFlexibleDate(rawCandidate)) break;
        if (/\b(?:GIVEN|MGA|PANGALAN|APELYIDO|MIDDLE|DATE\s+OF\s+BIRTH|PHILIPPINE|REPUBLIKA|PILIPINAS)\b/i.test(rawCandidate)) break;
        const nextLine = cleanAddressLine(rawCandidate);
        const endsWithConnector = parts.length > 0 && /\b(?:CITY\s+OF|MUNICIPALITY\s+OF|BRGY\.?|BARANGAY|PUROK|,)\s*$/i.test(parts[parts.length - 1]);
        if (!nextLine || !isPlausibleAddressContinuation(nextLine)) {
          if (endsWithConnector && !skippedNoise) {
            skippedNoise = true;
            continue;
          }
          break;
        }
        parts.push(nextLine);
        if (parts.length >= 3) break;
      }
    }
    if (parts.length > 0) {
      address = parts
        .reduce((acc, part) => {
          if (!acc) return part;
          const joinWithSpace = /\b(?:CITY\s+OF|MUNICIPALITY\s+OF|OF|SA|NG|DELA?|SAN|STA\.?|BRGY\.?|BARANGAY|PUROK)\s*$/i.test(acc) || /,\s*$/.test(acc);
          return `${acc}${joinWithSpace ? ' ' : ', '}${part}`;
        }, '')
        .replace(/,\s*,/g, ', ')
        .replace(/\s+/g, ' ')
        .trim();
    }
  }

  return { lastName, givenName, middleName, fullName, dateOfBirth, address, rawIdNumber };
}

function parsePhilSysOcr(ocrResult) {
  const text = String(ocrResult?.text || '');
  const primaryText = String(ocrResult?.primaryText ?? text);
  const altText = String(ocrResult?.altText || '');
  const combinedText = [primaryText, text, altText, ocrResult?.pcnText, ocrResult?.addressText].filter(Boolean).join('\n');

  if (isLikelyDriverLicense(combinedText)) {
    return {
      ok: false,
      wrongIdType: 'drivers_license',
      message: "The uploaded image appears to be a Philippine Driver's License, not a PhilSys National ID. Please select Philippine Driver's License or upload your PhilSys ID.",
    };
  }

  // Keep OCR passes separate so fragments from one read cannot corrupt a better complete read.
  const darkParsed = altText ? parseLinesPass(altText, ocrResult.altLines || []) : {};
  const primaryLines = ocrResult?.primaryLines || ocrResult?.lines || [];
  const lumParsed = parseLinesPass(primaryText, primaryLines);
  const addressText = String(ocrResult?.addressText || '');
  const addressReads = Array.isArray(ocrResult?.addressReads) && ocrResult.addressReads.length
    ? ocrResult.addressReads
    : [addressText];
  const focusedReads = addressReads.map((read) => {
    const readText = typeof read === 'string' ? read : String(read?.text || '');
    const lines = readText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const parsed = parseLinesPass(readText, lines);
    return {
      text: parsed.address,
      dateOfBirth: parsed.dateOfBirth,
      confidence: Number(read?.confidence) || 0,
    };
  });
  const focusedAddresses = focusedReads.filter((read) => read.text);

  // The focused lower-card OCR can read a small DOB that the full-card passes miss.
  // Use it only when independent image channels agree on the same valid date.
  const focusedDateCounts = new Map();
  for (const read of focusedReads) {
    if (read.dateOfBirth) {
      focusedDateCounts.set(read.dateOfBirth, (focusedDateCounts.get(read.dateOfBirth) || 0) + 1);
    }
  }
  const focusedDateVotes = [...focusedDateCounts.entries()].sort((first, second) => second[1] - first[1]);
  const focusedDateOfBirth = focusedDateVotes[0]?.[1] >= 2 &&
    focusedDateVotes[0][1] > (focusedDateVotes[1]?.[1] || 0)
    ? focusedDateVotes[0][0]
    : null;

  // Merge name components across both passes so a missed given/middle name in one pass never reduces fullName to surname alone
  // The luminance pass retains colored/printed fields better; use the watermark-suppressed pass only as fallback.
  const mergedLast = bestNameRead([lumParsed.lastName, darkParsed.lastName]);
  const mergedGiven = bestNameRead([lumParsed.givenName, darkParsed.givenName]);
  const mergedMiddle = bestNameRead([lumParsed.middleName, darkParsed.middleName]);

  let mergedFullName = null;
  if (mergedGiven || mergedLast) {
    mergedFullName = [mergedGiven, mergedMiddle, mergedLast]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  } else {
    mergedFullName = bestNameRead([lumParsed.fullName, darkParsed.fullName]);
  }

  const extracted = {
    fullName: mergedFullName,
    dateOfBirth: lumParsed.dateOfBirth || darkParsed.dateOfBirth || focusedDateOfBirth,
    address: bestAddressRead([...focusedAddresses, lumParsed.address, darkParsed.address]),
    rawIdNumber: lumParsed.rawIdNumber || darkParsed.rawIdNumber ||
      extractPhilSysPcn(ocrResult?.pcnText) || extractPhilSysPcn(text) ||
      extractPhilSysPcn(ocrResult?.addressText) ||
      extractPhilSysPcn(addressReads.map((r) => (typeof r === 'string' ? r : r?.text || '')).join('\n')) ||
      extractPhilSysPcn(ocrResult?.rawText) || null,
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
  pcnCrop: PCN_CROP,
  portraitPcnCrop: PORTRAIT_PCN_CROP,
  addressCrop: ADDRESS_CROP,
  parse: parsePhilSysOcr,
};
