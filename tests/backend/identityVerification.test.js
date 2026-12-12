// ============================================
// PondoSync — Optional Identity Verification Module Test Suite
// Tests modular OCR adapters, name matching, AES-256-GCM encryption vault,
// WASM face comparison (match, mismatch, multi-face, dark frame),
// RBAC isolation, user removal/re-verification, and IDENTITY_VERIFICATION_ENABLED toggle.
// Cleans up all temporary synthetic database records automatically in finally{}.
// ============================================
require('../../backend/node_modules/dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const sharp = require('../../backend/node_modules/sharp');
const jwt = require('../../backend/node_modules/jsonwebtoken');
const app = require('../../backend/src/app');
const pool = require('../../backend/src/config/db');
const { hashPassword } = require('../../backend/src/utils/password');
const {
  encryptText,
  decryptText,
  maskIdNumber,
  calculateAge,
} = require('../../backend/src/modules/identityVerification/utils/cryptoVault');
const {
  compareAccountNames,
} = require('../../backend/src/modules/identityVerification/adapters/sharedOcrParser');
const philsysAdapter = require('../../backend/src/modules/identityVerification/adapters/philsysIdAdapter');
const driversAdapter = require('../../backend/src/modules/identityVerification/adapters/driversLicenseAdapter');
const { ensureIdentityVerificationSchema } = require('../../backend/src/modules/identityVerification/services/identityVerificationService');
const { inspectLiveFrame, compareIdAndLiveFace } = require('../../backend/src/modules/identityVerification/services/faceMatchingService');

let server;
let baseUrl;
let passed = 0;
let failed = 0;
const tempUserIds = [];

function test(name, cond, detail = '') {
  if (cond) {
    console.log(`  ✅ PASS: ${name}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

async function reqJson(method, route, { token = null, body = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, body: json };
}

async function reqForm(method, route, { token, fields = {}, fileField = null, fileBuf = null, fileName = 'img.png', mime = 'image/png' }) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    form.append(k, String(v));
  }
  if (fileField && fileBuf) {
    const list = Array.isArray(fileBuf) ? fileBuf : [fileBuf];
    list.forEach((buf, idx) => {
      form.append(fileField, new Blob([buf], { type: mime }), `${idx}-${fileName}`);
    });
  }
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json };
}

async function buildMockIdCard({ header, lines, faceBuffer = null }) {
  const cardW = 1000;
  const cardH = 620;
  const svgLines = lines
    .map((line, idx) => `<text x="360" y="${170 + idx * 46}" font-size="25" font-family="Arial, sans-serif" font-weight="bold" fill="#111111">${line}</text>`)
    .join('\n');

  const svg = `
    <svg width="${cardW}" height="${cardH}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${cardW}" height="${cardH}" rx="20" fill="#f5f5f5" stroke="#333" stroke-width="3"/>
      <rect x="0" y="0" width="${cardW}" height="90" rx="16" fill="#e6ecf5"/>
      <text x="40" y="56" font-size="30" font-family="Arial, sans-serif" font-weight="bold" fill="#0d2240">${header}</text>
      ${svgLines}
    </svg>
  `;

  let img = sharp(Buffer.from(svg));
  if (faceBuffer) {
    const portrait = await sharp(faceBuffer).resize(260, 320, { fit: 'cover' }).png().toBuffer();
    img = img.composite([{ input: portrait, left: 50, top: 150 }]);
  }
  return img.png().toBuffer();
}

(async () => {
  console.log('🧪 Starting Identity Verification Module Test Suite...\n');

  try {
    // 1. Unit Tests: Crypto Vault & Name Matching & Modular ID Adapters
    console.log('Test 1: Crypto Vault, Name Matching & Modular ID Adapters');
    const enc = encryptText('1234-5678-9012-3456');
    test('AES-256-GCM encryption hides plaintext', enc && enc.startsWith('enc:v1:') && !enc.includes('9012'));
    test('AES-256-GCM decrypts accurately', decryptText(enc) === '1234-5678-9012-3456');
    test('maskIdNumber masks prefix and reveals last 4', maskIdNumber('1234-5678-9012-3456') === '****-****-****-3456');
    test('calculateAge computes plausible integer age', calculateAge('2000-01-01') >= 25);

    test('Name match handles case & extra spaces', compareAccountNames('Juan Dela Cruz', '  JUAN   DELA   CRUZ  ').matched);
    test('Name match handles LAST, FIRST MIDDLE order & middle initial', compareAccountNames('Juan S. Dela Cruz', 'DELA CRUZ, JUAN SANTOS').matched);
    test('Name match handles missing middle initial on account', compareAccountNames('Juan Dela Cruz', 'Juan Santos Dela Cruz').matched);
    test('Name match rejects different person', !compareAccountNames('Juan Dela Cruz', 'Pedro Santos Reyes').matched);

    const parsedPhil = philsysAdapter.parse({
      text: 'PAMBANSANG PAGKAKAKILANLAN\nAPELYIDO/LAST NAME: DELA CRUZ\nMGA PANGALAN/GIVEN NAMES: JUAN\nGITNANG APELYIDO/MIDDLE NAME: SANTOS\nPETSA NG KAPANGANAKAN: OCTOBER 14, 2002\nTIRAHAN: LIPA CITY, BATANGAS\nPCN: 1234-5678-9012-3456',
      lines: [
        'PAMBANSANG PAGKAKAKILANLAN',
        'APELYIDO/LAST NAME: DELA CRUZ',
        'MGA PANGALAN/GIVEN NAMES: JUAN',
        'GITNANG APELYIDO/MIDDLE NAME: SANTOS',
        'PETSA NG KAPANGANAKAN: OCTOBER 14, 2002',
        'TIRAHAN: LIPA CITY, BATANGAS',
        'PCN: 1234-5678-9012-3456',
      ],
    });
    test('PhilSys adapter extracts name, DOB, address, PCN', parsedPhil.ok && parsedPhil.extracted.fullName === 'JUAN SANTOS DELA CRUZ' && parsedPhil.extracted.dateOfBirth === '2002-10-14' && parsedPhil.extracted.rawIdNumber === '1234-5678-9012-3456');

    const parsedPhilEdge = philsysAdapter.parse({
      text: 'PAMBANSANG PAGKAKAKILANLAN\nAPELYIDO: DELA CRUZ\nMGA PANGALAN: JUAN\nPETSA NG KAPANGANAKAN: OCTOBER 14, 2002\nTIRAHAN: LIPA CITY, BATANGAS\nID 4904 2130 7295 3108',
      lines: [
        'PAMBANSANG PAGKAKAKILANLAN',
        'APELYIDO: DELA CRUZ',
        'MGA PANGALAN: JUAN',
        'PETSA NG KAPANGANAKAN: OCTOBER 14, 2002',
        'TIRAHAN: LIPA CITY, BATANGAS',
        'ID 4904 2130 7295 3108',
      ],
    });
    test('PhilSys adapter handles spaced PCN preceded by ID label', parsedPhilEdge.ok && parsedPhilEdge.extracted.rawIdNumber === '4904-2130-7295-3108');

    const parsedLic = driversAdapter.parse({
      text: "LAND TRANSPORTATION OFFICE\nDRIVER'S LICENSE\nLAST NAME, FIRST NAME, MIDDLE NAME\nDELA CRUZ, JUAN SANTOS\nDATE OF BIRTH: 2002/10/14\nADDRESS: BRGY. MATAAS NA LUPA, LIPA CITY\nLICENSE NO.: D12-34-567890\nEXPIRATION DATE: 2029/10/14",
      lines: [
        'LAND TRANSPORTATION OFFICE',
        "DRIVER'S LICENSE",
        'LAST NAME, FIRST NAME, MIDDLE NAME',
        'DELA CRUZ, JUAN SANTOS',
        'DATE OF BIRTH: 2002/10/14',
        'ADDRESS: BRGY. MATAAS NA LUPA, LIPA CITY',
        'LICENSE NO.: D12-34-567890',
        'EXPIRATION DATE: 2029/10/14',
      ],
    });
    test('Driver License adapter extracts name, DOB, expiration, address, License No', parsedLic.ok && parsedLic.extracted.fullName === 'DELA CRUZ, JUAN SANTOS' && parsedLic.extracted.dateOfBirth === '2002-10-14' && parsedLic.extracted.expirationDate === '2029-10-14' && parsedLic.extracted.rawIdNumber === 'D12-34-567890');

    const parsedLicEdge = driversAdapter.parse({
      text: "LAND TRANSPORTATION OFFICE\nDRIVER'S LICENSE\nLAST NAME, FIRST NAME, MIDDLE NAME\nDELA CRUZ, JUAN SANTOS\nDATE OF BIRTH: 2002/10/14\nADDRESS: BRGY. MATAAS NA LUPA, LIPA CITY\nDL NO01 — 23 — 456789",
      lines: [
        'LAND TRANSPORTATION OFFICE',
        "DRIVER'S LICENSE",
        'LAST NAME, FIRST NAME, MIDDLE NAME',
        'DELA CRUZ, JUAN SANTOS',
        'DATE OF BIRTH: 2002/10/14',
        'ADDRESS: BRGY. MATAAS NA LUPA, LIPA CITY',
        'DL NO01 — 23 — 456789',
      ],
    });
    test('Driver License adapter handles DL prefix, stray O/0, and em-dash spacing', parsedLicEdge.ok && parsedLicEdge.extracted.rawIdNumber === 'N01-23-456789');

    // 2. Start Express server & create temporary isolated test users
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;

    const pwHash = await hashPassword('TestPass123!');
    const stamp = Date.now();
    const [u1] = await pool.query(
      "INSERT INTO users (name, email, password, role, position, must_change_password, is_active) VALUES (?, ?, ?, 'viewer', 'Member', FALSE, TRUE)",
      ['Juan Dela Cruz', `iv_juan_${stamp}@test.local`, pwHash]
    );
    const [u2] = await pool.query(
      "INSERT INTO users (name, email, password, role, position, must_change_password, is_active) VALUES (?, ?, ?, 'viewer', 'Member', FALSE, TRUE)",
      ['Maria Clara', `iv_maria_${stamp}@test.local`, pwHash]
    );
    const [uAdmin] = await pool.query(
      "INSERT INTO users (name, email, password, role, position, must_change_password, is_active) VALUES (?, ?, ?, 'admin', 'Auditor', FALSE, TRUE)",
      ['Admin Reviewer', `iv_admin_${stamp}@test.local`, pwHash]
    );
    tempUserIds.push(u1.insertId, u2.insertId, uAdmin.insertId);

    const secret = process.env.JWT_SECRET || 'pondosync_secret_fallback_123';
    const juanToken = jwt.sign({ id: u1.insertId, name: 'Juan Dela Cruz', email: `iv_juan_${stamp}@test.local`, role: 'viewer' }, secret);
    const mariaToken = jwt.sign({ id: u2.insertId, name: 'Maria Clara', email: `iv_maria_${stamp}@test.local`, role: 'viewer' }, secret);
    const adminToken = jwt.sign({ id: uAdmin.insertId, name: 'Admin Reviewer', email: `iv_admin_${stamp}@test.local`, role: 'admin' }, secret);

    // Prepare real portrait crops from sample1.jpg (two distinct people)
    const sampleGroupBuf = fs.readFileSync(
      path.join(__dirname, '../../backend/node_modules/@vladmandic/face-api/demo/sample1.jpg')
    );
    const personAFaceId = await sharp(sampleGroupBuf).extract({ left: 360, top: 290, width: 285, height: 360 }).jpeg().toBuffer();
    const personAFaceLive = await sharp(sampleGroupBuf).extract({ left: 335, top: 265, width: 335, height: 410 }).modulate({ brightness: 1.05 }).jpeg().toBuffer();
    const personBFaceLive = await sharp(sampleGroupBuf).extract({ left: 1410, top: 140, width: 330, height: 390 }).jpeg().toBuffer();
    const darkCapture = await sharp({ create: { width: 480, height: 360, channels: 3, background: { r: 8, g: 8, b: 8 } } }).jpeg().toBuffer();

    console.log('\nTest 2: Validation, Unsupported IDs, and Name Mismatch Flow');
    await ensureIdentityVerificationSchema();
    const cfgRes = await reqJson('GET', '/api/identity-verification/config');
    test('Config reports module enabled and exactly 2 supported IDs', cfgRes.status === 200 && cfgRes.body.enabled === true && cfgRes.body.supportedIds.length === 2);

    const noConsentRes = await reqForm('POST', '/api/identity-verification/id/upload', {
      token: juanToken,
      fields: { idType: 'philsys_id', consent: 'false' },
      fileField: 'idImage',
      fileBuf: personAFaceId,
      fileName: 'id.jpg',
      mime: 'image/jpeg',
    });
    test('Missing consent rejected (400)', noConsentRes.status === 400);

    const unsupportedTypeRes = await reqForm('POST', '/api/identity-verification/id/upload', {
      token: juanToken,
      fields: { idType: 'passport', consent: 'true' },
      fileField: 'idImage',
      fileBuf: personAFaceId,
      fileName: 'id.jpg',
      mime: 'image/jpeg',
    });
    test('Unsupported ID type parameter rejected (400)', unsupportedTypeRes.status === 400);

    const spoofedFileRes = await reqForm('POST', '/api/identity-verification/id/upload', {
      token: juanToken,
      fields: { idType: 'philsys_id', consent: 'true' },
      fileField: 'idImage',
      fileBuf: Buffer.from('not-an-image-executable-bytes'),
      fileName: 'fake.jpg',
      mime: 'image/jpeg',
    });
    test('Spoofed non-image bytes rejected via magic-byte check (400)', spoofedFileRes.status === 400);

    const passportDocImg = await buildMockIdCard({
      header: 'PHILIPPINE PASSPORT',
      lines: ['DEPARTMENT OF FOREIGN AFFAIRS', 'SURNAME: DELA CRUZ', 'GIVEN NAMES: JUAN'],
      faceBuffer: personAFaceId,
    });
    const unsupportedDocRes = await reqForm('POST', '/api/identity-verification/id/upload', {
      token: juanToken,
      fields: { idType: 'philsys_id', consent: 'true' },
      fileField: 'idImage',
      fileBuf: passportDocImg,
    });
    test('Unsupported document content (Passport) rejected (422)', unsupportedDocRes.status === 422 && /Unsupported ID/i.test(unsupportedDocRes.body.message));

    const mismatchPhilIdImg = await buildMockIdCard({
      header: 'PAMBANSANG PAGKAKAKILANLAN',
      lines: [
        'APELYIDO: REYES',
        'MGA PANGALAN: PEDRO',
        'PETSA NG KAPANGANAKAN: MARCH 10, 2001',
        'TIRAHAN: BATANGAS CITY',
        'PCN: 9999-8888-7777-6666',
      ],
      faceBuffer: personAFaceId,
    });
    const mismatchRes = await reqForm('POST', '/api/identity-verification/id/upload', {
      token: juanToken,
      fields: { idType: 'philsys_id', consent: 'true' },
      fileField: 'idImage',
      fileBuf: mismatchPhilIdImg,
    });
    test('Name mismatch keeps status=not_verified and blocks face verification', mismatchRes.status === 200 && mismatchRes.body.data.nameMatched === false && mismatchRes.body.data.canProceedToFace === false && mismatchRes.body.data.status === 'not_verified');

    const skipFaceRes = await reqForm('POST', '/api/identity-verification/face/verify', {
      token: juanToken,
      fileField: 'faceImages',
      fileBuf: [personAFaceLive, personAFaceLive, personAFaceLive, personAFaceLive, personAFaceLive],
      mime: 'image/jpeg',
      fileName: 'live.jpg',
    });
    test('Cannot run face verification while name match failed (400)', skipFaceRes.status === 400);

    console.log('\nTest 3: Driver License & PhilSys ID OCR + Live Face Comparison');
    const validDriversImg = await buildMockIdCard({
      header: 'LAND TRANSPORTATION OFFICE',
      lines: [
        "DRIVER'S LICENSE",
        'LAST NAME, FIRST NAME, MIDDLE NAME',
        'DELA CRUZ, JUAN SANTOS',
        'DATE OF BIRTH: 2002/10/14',
        'ADDRESS: BRGY. MATAAS NA LUPA, LIPA CITY',
        'LICENSE NO: D12-34-567890',
        'EXPIRATION DATE: 2029/10/14',
      ],
      faceBuffer: personAFaceId,
    });
    const wrongTypeRes = await reqForm('POST', '/api/identity-verification/id/upload', {
      token: juanToken,
      fields: { idType: 'philsys_id', consent: 'true' },
      fileField: 'idImage',
      fileBuf: validDriversImg,
    });
    test("Driver's License rejected when PhilSys ID is selected (422)", wrongTypeRes.status === 422);

    const driversUploadRes = await reqForm('POST', '/api/identity-verification/id/upload', {
      token: juanToken,
      fields: { idType: 'drivers_license', consent: 'true' },
      fileField: 'idImage',
      fileBuf: validDriversImg,
    });
    test("Driver's License OCR extracts & matches Juan Dela Cruz (status stays not_verified until face passes)", driversUploadRes.status === 200 && driversUploadRes.body.data.nameMatched === true && driversUploadRes.body.data.canProceedToFace === true && driversUploadRes.body.data.status === 'not_verified');

    // Prepare a 5-pose live-camera sequence derived from screenshot-webcam.png for server pose & embedding verification
    const poseCenter = fs.readFileSync(
      path.join(__dirname, '../../backend/node_modules/@vladmandic/face-api/demo/screenshot-webcam.png')
    );
    const poseCenterMeta = await sharp(poseCenter).metadata();
    const poseCenterInfo = await inspectLiveFrame(poseCenter, { resizeWidth: 224 });
    const fb = poseCenterInfo.faceBox;
    const fcx = Math.round(poseCenterMeta.width * (fb.left + fb.width / 2));
    const fcy = Math.round(poseCenterMeta.height * (fb.top + fb.height / 2));
    const fcw = Math.round(poseCenterMeta.width * fb.width * 2.2);
    const fch = Math.round(poseCenterMeta.height * fb.height * 2.2);
    const closerLeft = Math.max(0, fcx - Math.round(fcw / 2));
    const closerTop = Math.max(0, fcy - Math.round(fch / 2));
    const poseCloser = await sharp(poseCenter).extract({
      left: closerLeft,
      top: closerTop,
      width: Math.min(fcw, poseCenterMeta.width - closerLeft),
      height: Math.min(fch, poseCenterMeta.height - closerTop),
    }).jpeg().toBuffer();
    const poseFarther = await sharp(poseCenter).extend({ top: 80, bottom: 80, left: 120, right: 120, background: '#888888' }).jpeg().toBuffer();
    const poseTurnLeft = await sharp(poseCenter).rotate(10, { background: '#888888' }).jpeg().toBuffer();
    const poseTurnRight = await sharp(poseCenter).flop().jpeg().toBuffer();

    // Also verify PhilSys ID works end-to-end
    const validPhilIdImg = await buildMockIdCard({
      header: 'PHILIPPINE IDENTIFICATION CARD',
      lines: [
        'APELYIDO: DELA CRUZ',
        'MGA PANGALAN: JUAN',
        'GITNANG APELYIDO: SANTOS',
        'PETSA NG KAPANGANAKAN: OCTOBER 14, 2002',
        'TIRAHAN: BRGY. MATAAS NA LUPA, LIPA CITY',
        'PCN: 1234-5678-9012-3456',
      ],
      faceBuffer: poseCloser,
    });
    const tessScriptRes = await fetch(`${baseUrl}/api/identity-verification/vendor/tesseract/tesseract.min.js`);
    const tessWorkerRes = await fetch(`${baseUrl}/api/identity-verification/vendor/tesseract/worker.min.js`);
    const tessLangRes = await fetch(`${baseUrl}/api/identity-verification/vendor/tesseract/eng.traineddata`);
    test('Self-hosted browser OCR vendor assets respond cleanly (200)', tessScriptRes.status === 200 && tessWorkerRes.status === 200 && tessLangRes.status === 200);

    const browserOcrUploadRes = await reqForm('POST', '/api/identity-verification/id/upload', {
      token: juanToken,
      fields: {
        idType: 'philsys_id',
        consent: 'true',
        clientOcr: JSON.stringify({
          primaryText: 'PHILIPPINE IDENTIFICATION CARD\nAPELYIDO: DELA CRUZ\nMGA PANGALAN: JUAN\nGITNANG APELYIDO: SANTOS\nPETSA NG KAPANGANAKAN: OCTOBER 14, 2002\nTIRAHAN: BRGY. MATAAS NA LUPA, LIPA CITY\nPCN: 1234-5678-9012-3456',
          confidence: 91.5,
        }),
      },
      fileField: 'idImage',
      fileBuf: validPhilIdImg,
    });
    test('Browser-supplied clientOcr skips server Tesseract & extracts/matches cleanly (200)', browserOcrUploadRes.status === 200 && browserOcrUploadRes.body.data.nameMatched === true && browserOcrUploadRes.body.data.maskedIdNumber === '****-****-****-3456');

    const philUploadRes = await reqForm('POST', '/api/identity-verification/id/upload', {
      token: juanToken,
      fields: { idType: 'philsys_id', consent: 'true' },
      fileField: 'idImage',
      fileBuf: validPhilIdImg,
    });
    test('PhilSys ID OCR extracts name/DOB/address & keeps status=not_verified before face match', philUploadRes.status === 200 && philUploadRes.body.data.nameMatched === true && philUploadRes.body.data.status === 'not_verified' && philUploadRes.body.data.dateOfBirth === '2002-10-14' && philUploadRes.body.data.maskedIdNumber === '****-****-****-3456');

    // Fast live-camera frame inspection endpoint (offloads WASM detection off browser UI thread)
    const inspectDarkRes = await reqForm('POST', '/api/identity-verification/face/inspect', {
      token: juanToken,
      fileField: 'faceImage',
      fileBuf: darkCapture,
      mime: 'image/jpeg',
      fileName: 'dark.jpg',
    });
    test('Live frame inspection flags dark/blank frames without blocking', inspectDarkRes.status === 200 && inspectDarkRes.body.data.valid === false && inspectDarkRes.body.data.lightingOk === false);

    const inspectLiveRes = await reqForm('POST', '/api/identity-verification/face/inspect', {
      token: juanToken,
      fileField: 'faceImage',
      fileBuf: personAFaceLive,
      mime: 'image/jpeg',
      fileName: 'live.jpg',
    });
    test('Live frame inspection returns single face ratio and yaw pose cleanly', inspectLiveRes.status === 200 && inspectLiveRes.body.data.valid === true && inspectLiveRes.body.data.faceCount === 1 && inspectLiveRes.body.data.faceRatio > 0 && typeof inspectLiveRes.body.data.yawRatio === 'number');

    // Reject dark capture (all 5 captures dark)
    const darkFaceRes = await reqForm('POST', '/api/identity-verification/face/verify', {
      token: juanToken,
      fileField: 'faceImages',
      fileBuf: [darkCapture, darkCapture, darkCapture, darkCapture, darkCapture],
      mime: 'image/jpeg',
      fileName: 'dark.jpg',
    });
    test(
      'Dark/blank camera frame rejected cleanly (422) while status stays not_verified',
      darkFaceRes.status === 422 && /too dark/i.test(darkFaceRes.body.message || '')
    );

    // Reject multi-face capture
    const faceAInset = await sharp(personAFaceLive).resize(260, 320).toBuffer();
    const faceBInset = await sharp(personBFaceLive).resize(260, 320).toBuffer();
    const multiFaceImg = await sharp({
      create: { width: 720, height: 400, channels: 3, background: '#cccccc' },
    })
      .composite([
        { input: faceAInset, left: 60, top: 40 },
        { input: faceBInset, left: 400, top: 40 },
      ])
      .jpeg()
      .toBuffer();
    const multiFaceRes = await reqForm('POST', '/api/identity-verification/face/verify', {
      token: juanToken,
      fileField: 'faceImages',
      fileBuf: [multiFaceImg, multiFaceImg, multiFaceImg, multiFaceImg, multiFaceImg],
      mime: 'image/jpeg',
      fileName: 'group.jpg',
    });
    test(
      'Multiple-face frame rejected cleanly (422) without verifying',
      multiFaceRes.status === 422 && /More than one face/i.test(multiFaceRes.body.message || '')
    );

    // Fail incomplete pose movement & different-person face comparison
    const staticPoseRes = await reqForm('POST', '/api/identity-verification/face/verify', {
      token: juanToken,
      fileField: 'faceImages',
      fileBuf: [personBFaceLive, personBFaceLive, personBFaceLive, personBFaceLive, personBFaceLive],
      mime: 'image/jpeg',
      fileName: 'diff.jpg',
    });
    const diffFaceCompare = await compareIdAndLiveFace(poseCloser, [personBFaceLive], 0.58);
    test(
      'Static/incomplete poses rejected (422) and different person fails face comparison threshold',
      staticPoseRes.status === 422 && diffFaceCompare.ok === true && diffFaceCompare.matched === false
    );

    // Pass same-person 5-angle server pose validation + face comparison, then finalize
    const matchFaceRes = await reqForm('POST', '/api/identity-verification/face/verify', {
      token: juanToken,
      fileField: 'faceImages',
      fileBuf: [poseCenter, poseCloser, poseFarther, poseTurnLeft, poseTurnRight],
      mime: 'image/jpeg',
      fileName: 'angle.jpg',
    });
    const finalizeRes = await reqJson('POST', '/api/identity-verification/finalize', { token: juanToken, body: {} });
    test(
      'Same person multi-angle faces match ID photograph and finalize sets status=verified',
      matchFaceRes.status === 200 &&
      matchFaceRes.body.data.faceMatched === true &&
      matchFaceRes.body.data.status === 'not_verified' &&
      finalizeRes.status === 200 &&
      finalizeRes.body.data.status === 'verified',
      finalizeRes.body?.message || matchFaceRes.body?.message
    );

    console.log('\nTest 4: RBAC, Read-Only Admin Inspection, Privacy Enforcement & Removal');
    const unauthBadges = await reqJson('GET', '/api/identity-verification/badges');
    test('Unauthenticated GET /badges blocked (401)', unauthBadges.status === 401);

    const mariaBadges = await reqJson('GET', '/api/identity-verification/badges', { token: mariaToken });
    const juanBadgeEntry = mariaBadges.body?.badges?.[String(u1.insertId)];
    test('Regular viewer sees only verified badge status without private PII', mariaBadges.status === 200 && juanBadgeEntry?.verified === true && !juanBadgeEntry.extractedName && !juanBadgeEntry.dateOfBirth && !juanBadgeEntry.address);

    const mariaAdminAccess = await reqJson('GET', `/api/identity-verification/admin/users/${u1.insertId}`, { token: mariaToken });
    test('Regular viewer blocked from inspecting another user details (403)', mariaAdminAccess.status === 403);

    // Removed admin editor/document/review endpoints return 404
    const [removedList, removedDoc, removedReviewName, removedRevoke, removedReqReview] = await Promise.all([
      reqJson('GET', '/api/identity-verification/admin/list', { token: adminToken }),
      reqJson('GET', `/api/identity-verification/admin/users/${u1.insertId}/document`, { token: adminToken }),
      reqJson('POST', `/api/identity-verification/admin/users/${u1.insertId}/review-name`, { token: adminToken, body: { decision: 'approve' } }),
      reqJson('POST', `/api/identity-verification/admin/users/${u1.insertId}/revoke`, { token: adminToken }),
      reqJson('POST', '/api/identity-verification/id/request-review', { token: juanToken }),
    ]);
    test(
      'Removed admin status-editor, review, list, and document endpoints return 404',
      removedList.status === 404 &&
      removedDoc.status === 404 &&
      removedReviewName.status === 404 &&
      removedRevoke.status === 404 &&
      removedReqReview.status === 404
    );

    const adminInspect = await reqJson('GET', `/api/identity-verification/admin/users/${u1.insertId}`, { token: adminToken });
    const adminVerif = adminInspect.body?.data?.verification;
    test(
      'Authorized admin sees read-only Verification Summary matching owner fields (no accessLogs)',
      adminInspect.status === 200 &&
      adminVerif?.extractedName === 'JUAN SANTOS DELA CRUZ' &&
      adminVerif?.dateOfBirth === '2002-10-14' &&
      adminVerif?.maskedIdNumber === '****-****-****-3456' &&
      adminInspect.body.data.accessLogs === undefined
    );

    // Verify simplified schema: legacy editor columns and audit logs table removed
    const [schemaCols] = await pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'identity_verifications' AND column_name IN ('reviewed_by', 'review_note', 'revoked_by', 'revoked_at')"
    );
    const [logsTable] = await pool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'identity_verification_logs'"
    );
    test('Database schema removed unused admin-editor columns and logs table', schemaCols.length === 0 && logsTable.length === 0);

    // Verify encrypted DB storage does not leak plaintext
    const [rawDbRows] = await pool.query('SELECT extracted_name_enc, date_of_birth_enc, address_enc FROM identity_verifications WHERE user_id = ?', [u1.insertId]);
    test('Database stores extracted PII encrypted (no plaintext)', rawDbRows[0].extracted_name_enc.startsWith('enc:v1:') && !rawDbRows[0].extracted_name_enc.includes('JUAN') && !rawDbRows[0].address_enc.includes('LIPA'));

    // Verify core PondoSync routes still work identically for verified and unverified users
    const coreDashJuan = await reqJson('GET', '/api/transactions/dashboard/stats', { token: juanToken });
    const coreDashMaria = await reqJson('GET', '/api/transactions/dashboard/stats', { token: mariaToken });
    const mariaBlockedReport = await reqJson('GET', '/api/reports/metadata', { token: mariaToken });
    test('Core dashboard works for both verified and unverified users, and RBAC stays unchanged', coreDashJuan.status === 200 && coreDashMaria.status === 200 && mariaBlockedReport.status === 403);

    // Abandon protection: ?abandon=1 must NOT purge a verified account
    const verifiedAbandonRes = await reqJson('DELETE', '/api/identity-verification/me?abandon=1', { token: juanToken });
    test('?abandon=1 preserves already-verified account', verifiedAbandonRes.status === 200 && verifiedAbandonRes.body.data.status === 'verified');

    // User removes own verification
    const removeRes = await reqJson('DELETE', '/api/identity-verification/me', { token: juanToken });
    test('User can remove own verification cleanly (status=not_verified)', removeRes.status === 200 && removeRes.body.data.status === 'not_verified');

    const [docsAfterRemove] = await pool.query(
      'SELECT d.id FROM identity_documents d JOIN identity_verifications v ON v.id = d.verification_id WHERE v.user_id = ?',
      [u1.insertId]
    );
    const [faceAfterRemove] = await pool.query(
      'SELECT f.id FROM face_verification_results f JOIN identity_verifications v ON v.id = f.verification_id WHERE v.user_id = ?',
      [u1.insertId]
    );
    const [scrubbedRow] = await pool.query(
      'SELECT extracted_name_enc, date_of_birth_enc, address_enc, verification_status FROM identity_verifications WHERE user_id = ?',
      [u1.insertId]
    );
    test('Removing verification deletes ID documents, face results & scrubs sensitive fields', docsAfterRemove.length === 0 && faceAfterRemove.length === 0 && scrubbedRow[0].extracted_name_enc === null && scrubbedRow[0].verification_status === 'not_verified');

    const postRemoveBadges = await reqJson('GET', '/api/identity-verification/badges', { token: mariaToken });
    test('Badge removed from /badges after user removal', !postRemoveBadges.body?.badges?.[String(u1.insertId)]);

    // User can re-verify from start after removal, and abandoning clears unfinished ID docs
    const reverifyUpload = await reqForm('POST', '/api/identity-verification/id/upload', {
      token: juanToken,
      fields: { idType: 'philsys_id', consent: 'true' },
      fileField: 'idImage',
      fileBuf: validPhilIdImg,
    });
    test('User can restart verification after removal with binary not_verified status', reverifyUpload.status === 200 && reverifyUpload.body.data.status === 'not_verified' && reverifyUpload.body.data.canProceedToFace === true);

    const abandonRes = await reqJson('DELETE', '/api/identity-verification/me?abandon=1', { token: juanToken });
    const [docsAfterAbandon] = await pool.query(
      'SELECT d.id FROM identity_documents d JOIN identity_verifications v ON v.id = d.verification_id WHERE v.user_id = ?',
      [u1.insertId]
    );
    test('Abandoning incomplete verification purges uploaded ID and keeps status=not_verified', abandonRes.status === 200 && abandonRes.body.data.status === 'not_verified' && docsAfterAbandon.length === 0);

    console.log('\nTest 5: Configuration Flag Disable Mode');
    const prevFlag = process.env.IDENTITY_VERIFICATION_ENABLED;
    process.env.IDENTITY_VERIFICATION_ENABLED = 'false';
    const disabledCfg = await reqJson('GET', '/api/identity-verification/config');
    const disabledStatus = await reqJson('GET', '/api/identity-verification/status', { token: juanToken });
    const coreHealth = await reqJson('GET', '/api/health');
    if (prevFlag === undefined) delete process.env.IDENTITY_VERIFICATION_ENABLED;
    else process.env.IDENTITY_VERIFICATION_ENABLED = prevFlag;

    test('IDENTITY_VERIFICATION_ENABLED=false disables module endpoints without affecting core health', disabledCfg.body.enabled === false && disabledStatus.status === 404 && coreHealth.status === 200);
  } catch (err) {
    console.error('❌ Test suite fatal error:', err);
    failed++;
  } finally {
    // Cleanup temporary synthetic test users (cascades to identity_verifications/documents/face_results)
    if (tempUserIds.length > 0) {
      const ph = tempUserIds.map(() => '?').join(', ');
      await pool.query(`DELETE FROM users WHERE id IN (${ph})`, tempUserIds).catch(() => {});
    }
    if (server) {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    await pool.end().catch(() => {});
  }

  console.log(`\n========================================`);
  console.log(`Identity Verification Tests: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================`);
  process.exit(failed > 0 ? 1 : 0);
})();

