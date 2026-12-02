// ============================================
// PondoSync — Cash Flow Report Backend Test Suite
// Verifies transaction-selection calculations, anti-fabrication, DB persistence,
// role-based access control (401/403), DOCX XML fidelity, and PDF export.
// ============================================
require('../../backend/node_modules/dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const assert = require('assert');
const jwt = require('../../backend/node_modules/jsonwebtoken');
const http = require('http');
const zlib = require('zlib');
const app = require('../../backend/src/app');
const pool = require('../../backend/src/config/db');
const { computeCashFlowSnapshot } = require('../../backend/src/services/reportFinancialService');

let server;
let baseUrl;
let passed = 0;
let failed = 0;

function test(name, cond) {
  if (cond) {
    console.log(`  ✅ PASS: ${name}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${name}`);
    failed++;
  }
}

async function httpReq(method, route, { token = null, body = null, raw = false } = {}) {
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });

  if (raw) {
    const ab = await res.arrayBuffer();
    return { status: res.status, headers: res.headers, buffer: Buffer.from(ab) };
  }
  const json = await res.json();
  return { status: res.status, headers: res.headers, body: json };
}

function listZipEntryNamesAndRead(zipBuf, targetNames = []) {
  const entries = new Map();
  const i = zipBuf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert(i >= 0, 'Valid ZIP End of Central Directory');
  const cdOffset = zipBuf.readUInt32LE(i + 16);
  const cdTotal = zipBuf.readUInt16LE(i + 10);
  let ptr = cdOffset;
  const names = [];

  for (let idx = 0; idx < cdTotal; idx++) {
    assert.strictEqual(zipBuf.readUInt32LE(ptr), 0x02014b50);
    const method = zipBuf.readUInt16LE(ptr + 10);
    const compSize = zipBuf.readUInt32LE(ptr + 20);
    const nameLen = zipBuf.readUInt16LE(ptr + 28);
    const extraLen = zipBuf.readUInt16LE(ptr + 30);
    const commentLen = zipBuf.readUInt16LE(ptr + 32);
    const localOff = zipBuf.readUInt32LE(ptr + 42);
    const name = zipBuf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    names.push(name);

    if (targetNames.includes(name)) {
      const lNameLen = zipBuf.readUInt16LE(localOff + 26);
      const lExtraLen = zipBuf.readUInt16LE(localOff + 28);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      const compData = zipBuf.subarray(dataStart, dataStart + compSize);
      const plain = method === 0 ? compData : zlib.inflateRawSync(compData);
      entries.set(name, plain.toString('utf8'));
    }
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return { names, entries };
}

(async () => {
  console.log('🧪 Starting Cash Flow Report Generator Test Suite...\n');
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;

  const secret = process.env.JWT_SECRET || 'pondosync_secret_fallback_123';
  const adminToken = jwt.sign({ id: 0, name: 'Test Admin', email: 'admin@test.com', role: 'admin' }, secret);
  const viewerToken = jwt.sign({ id: 7, name: 'Viewer Account', email: 'viewer@test.com', role: 'viewer' }, secret);

  let createdReportId = null;

  try {
    // 1. Security & Access Control
    console.log('Test 1: Admin-only Security & Access Control');
    const unauth = await httpReq('GET', '/api/reports');
    test('Unauthenticated GET /api/reports returns 401', unauth.status === 401);

    const viewerList = await httpReq('GET', '/api/reports', { token: viewerToken });
    test('Viewer GET /api/reports returns 403', viewerList.status === 403);

    const viewerMeta = await httpReq('GET', '/api/reports/metadata', { token: viewerToken });
    test('Viewer GET /api/reports/metadata returns 403', viewerMeta.status === 403);

    const viewerPreview = await httpReq('POST', '/api/reports/preview', {
      token: viewerToken,
      body: { title: 'Test', reportDate: '2026-05-24', selectedTransactionIds: [48] },
    });
    test('Viewer POST /api/reports/preview returns 403', viewerPreview.status === 403);

    const viewerDocx = await httpReq('POST', '/api/reports/export/docx', {
      token: viewerToken,
      body: { title: 'Test', documentJson: { type: 'doc', content: [] } },
    });
    test('Viewer POST /api/reports/export/docx returns 403', viewerDocx.status === 403);

    // 2. Metadata Transaction Listing & Selective Snapshot Accuracy
    console.log('\nTest 2: Selectable Transaction Metadata & Snapshot Accuracy');
    const metaRes = await httpReq('GET', '/api/reports/metadata', { token: adminToken });
    test('Admin GET /api/reports/metadata returns full ledger transactions list', metaRes.status === 200 && Array.isArray(metaRes.body.data.transactions) && metaRes.body.data.transactions.length > 50);

    const allTxs = metaRes.body.data.transactions;
    const allIds = allTxs.map((t) => t.id);
    const [txBefore] = await pool.query('SELECT COUNT(*) AS cnt, COALESCE(SUM(amount),0) AS total FROM transactions');
    const [dbBal] = await pool.query('SELECT * FROM total_balance');

    const snapFull = await computeCashFlowSnapshot({ selectedTransactionIds: allIds });
    test('All-records beginning balance matches DB opening entry (11656.09)', Math.abs(snapFull.beginningBalance - 11656.09) < 0.01);
    test('All-records opening split explicitly tracked from ledger description', snapFull.openingSplitTracked === true && Math.abs(snapFull.openingCashOnHand - 9063.64) < 0.01 && Math.abs(snapFull.openingCashOnBank - 2592.45) < 0.01);
    test('All-records totalFund equals PostgreSQL total_balance.remaining_balance', Math.abs(snapFull.totalFund - parseFloat(dbBal[0].remaining_balance)) < 0.01);
    test('Ending Cash on Hand / Cash on Bank not fabricated when unentered', snapFull.endingCashOnHand === null && snapFull.endingCashOnBank === null && snapFull.endingSplitTracked === false);

    // Pick ONLY Oct 2025 Membership Fee records (29 records totaling 58,515)
    const octMemberIds = allTxs.filter((t) => t.source === 'Membership Fee' && t.date.startsWith('2025-10')).map((t) => t.id);
    const snapMembers = await computeCashFlowSnapshot({ selectedTransactionIds: octMemberIds });
    test('Selective Oct 2025 Membership Fees total equals 58515', octMemberIds.length === 29 && Math.abs(snapMembers.totalInflow - 58515) < 0.01 && snapMembers.totalOutflow === 0);
    test('Selective Membership Fee group uses clean section code labels without category duplication', snapMembers.inflowGroups.length === 1 && snapMembers.inflowGroups[0].items.every((it) => !it.itemLabel.startsWith('Membership Fee —')));
    test('Mid-ledger selective statement does not invent opening cash/bank split', snapMembers.openingSplitTracked === false);

    // Pick ONLY SIKLAB 2025 expenses across dates freely
    const siklabIds = allTxs.filter((t) => t.type === 'expense' && t.eventName === 'SIKLAB 2025').map((t) => t.id);
    const snapSiklab = await computeCashFlowSnapshot({ selectedTransactionIds: siklabIds });
    test('Selective SIKLAB 2025 expenses equal 10831.84', Math.abs(snapSiklab.totalOutflow - 10831.84) < 0.01 && snapSiklab.outflowGroups[0].groupName === 'SIKLAB 2025');

    // 3. Standalone Preview Generation with Free Transaction Selection & No Dates Required
    console.log('\nTest 3: Report Preview Generation Without Date Constraints');
    const previewRes = await httpReq('POST', '/api/reports/preview', {
      token: adminToken,
      body: {
        title: 'JPCS Lipa Chapter Statement of Cash Flow',
        reportDate: '2025-10-03',
        selectedTransactionIds: octMemberIds,
        customGroupHeading: 'JPCS Membership Fee (First Semester)',
        sections: {
          beginningBalance: true,
          groupTransactions: true,
          totalFund: true,
          endingCashSplit: true,
        },
        signatories: {
          preparedBy: { name: 'Ana Officer', position: 'Treasurer, JPCS' },
          auditedBy: { name: 'Ben Auditor', position: 'Auditor, JPCS' },
          notedBy: { name: 'Cara Lead', position: 'President, JPCS' },
          adviser: { enabled: false, name: '', position: '' },
        },
      },
    });
    test('Admin POST /api/reports/preview returns 200 without startDate/endDate', previewRes.status === 200 && previewRes.body.success);
    const prevHtml = previewRes.body.data.documentHtml;
    test('Standalone document formats official 2-line header, custom heading, BEGINNING BALANCE & TOTAL FUND', (
      prevHtml.includes('JUNIOR PHILIPPINE COMPUTER SOCIETY - LIPA CHAPTER') &&
      prevHtml.includes('STATEMENT OF CASH FLOW') &&
      prevHtml.includes('Cash Inflow related to JPCS Membership Fee (First Semester)') &&
      prevHtml.includes('BEGINNING BALANCE') &&
      prevHtml.includes('TOTAL FUND')
    ));
    test('Only selected records appear (no unpicked expenses mixed in)', !prevHtml.includes('SIKLAB 2025'));
    test('Unentered ending Cash on Hand / Bank defaults to 0.00 instead of placeholder text',
      prevHtml.includes('CASH ON HAND') && prevHtml.includes('₱0.00') && !prevHtml.includes('Not separately tracked in ledger')
    );
    test('Custom signatories included without hardcoded sample names', prevHtml.includes('ANA OFFICER') && prevHtml.includes('BEN AUDITOR') && !prevHtml.includes('BEATRICE GAYLE C. TADINA'));

    const emptyPreviewRes = await httpReq('POST', '/api/reports/preview', {
      token: adminToken,
      body: {
        title: 'JPCS Lipa Chapter Statement of Cash Flow',
        reportDate: '2026-12-02',
        selectedTransactionIds: [],
        sections: { beginningBalance: true, groupTransactions: true, totalFund: true, endingCashSplit: true },
        signatories: {
          preparedBy: { name: 'Ana Officer', position: 'Treasurer, JPCS' },
          auditedBy: { name: '', position: '' },
          notedBy: { name: '', position: '' },
          adviser: { enabled: true, name: '', position: '' },
        },
      },
    });
    const emptyPrevHtml = emptyPreviewRes.body?.data?.documentHtml || '';
    test('Empty selection POST /api/reports/preview still renders template with no-record notice',
      emptyPreviewRes.status === 200 &&
      emptyPreviewRes.body.success &&
      emptyPrevHtml.includes('JUNIOR PHILIPPINE COMPUTER SOCIETY - LIPA CHAPTER') &&
      emptyPrevHtml.includes('STATEMENT OF CASH FLOW') &&
      emptyPrevHtml.includes('There is still no record selected.') &&
      emptyPrevHtml.includes('TOTAL FUND')
    );

    // 4. Direct Editing + Draft Persistence + Nullable Dates + Ledger Immutability
    console.log('\nTest 4: Report Draft Persistence & Ledger Immutability');
    const editedDoc = JSON.parse(JSON.stringify(previewRes.body.data.documentJson));
    editedDoc.content.push({
      type: 'paragraph',
      attrs: { textAlign: 'left' },
      content: [{ type: 'text', text: 'MANUAL_REPORT_EDIT_VERIFIED_ROW', marks: [{ type: 'bold' }] }],
    });
    editedDoc.content.push({ type: 'pageBreak' });
    editedDoc.content.push({
      type: 'paragraph',
      attrs: { textAlign: 'left' },
      content: [{ type: 'text', text: 'SECOND_PAGE_MANUAL_NOTE' }],
    });

    const saveDraftRes = await httpReq('POST', '/api/reports', {
      token: adminToken,
      body: {
        title: 'Membership Fee Audit Flow',
        reportDate: '2025-10-03',
        selectedTransactionIds: octMemberIds,
        sections: previewRes.body.data.sections,
        signatories: previewRes.body.data.signatories,
        financialSnapshot: previewRes.body.data.financialSnapshot,
        documentJson: editedDoc,
        status: 'draft',
      },
    });
    test('POST /api/reports saves transaction-selected draft cleanly (201)', saveDraftRes.status === 201 && saveDraftRes.body.data.id > 0);
    createdReportId = saveDraftRes.body.data.id;
    test('Saved report stores selected_transaction_ids array accurately', Array.isArray(saveDraftRes.body.data.selected_transaction_ids) && saveDraftRes.body.data.selected_transaction_ids.length === 29);

    editedDoc.content.push({
      type: 'paragraph',
      attrs: { textAlign: 'left' },
      content: [{ type: 'text', text: 'FINALIZED_EDIT_TEXT' }],
    });
    const updateRes = await httpReq('PUT', `/api/reports/${createdReportId}`, {
      token: adminToken,
      body: {
        title: 'Membership Fee Audit Flow v2',
        reportDate: '2025-10-03',
        selectedTransactionIds: octMemberIds,
        sections: previewRes.body.data.sections,
        signatories: previewRes.body.data.signatories,
        financialSnapshot: previewRes.body.data.financialSnapshot,
        documentJson: editedDoc,
        status: 'final',
      },
    });
    test('PUT /api/reports/:id updates report cleanly', updateRes.status === 200 && updateRes.body.data.status === 'final');

    const getRes = await httpReq('GET', `/api/reports/${createdReportId}`, { token: adminToken });
    const reloadedJsonStr = JSON.stringify(getRes.body.data.document_json);
    test('Reloaded saved report retains all manual edits and page break', reloadedJsonStr.includes('MANUAL_REPORT_EDIT_VERIFIED_ROW') && reloadedJsonStr.includes('FINALIZED_EDIT_TEXT') && reloadedJsonStr.includes('"pageBreak"'));

    const [txAfter] = await pool.query('SELECT COUNT(*) AS cnt, COALESCE(SUM(amount),0) AS total FROM transactions');
    test('Original PostgreSQL transactions untouched by report generation/editing', txBefore[0].cnt === txAfter[0].cnt && txBefore[0].total === txAfter[0].total);

    // 5. Saved DOCX & PDF Export Verification
    console.log('\nTest 5: DOCX XML & PDF Export Verification');
    const docxRes = await httpReq('GET', `/api/reports/${createdReportId}/export/docx`, { token: adminToken, raw: true });
    test('GET /api/reports/:id/export/docx returns HTTP 200 with DOCX MIME', docxRes.status === 200 && (docxRes.headers.get('content-type') || '').includes('wordprocessingml.document'));

    const { names, entries } = listZipEntryNamesAndRead(docxRes.buffer, ['word/document.xml', 'word/header1.xml']);
    test('Exported DOCX contains word/header1.xml and embedded template image1.png', names.includes('word/header1.xml') && names.includes('word/media/image1.png'));
    const hdrXml = entries.get('word/header1.xml') || '';
    const docXml = entries.get('word/document.xml') || '';
    test('Exported DOCX header embeds behind-document background artwork', hdrXml.includes('behindDoc="1"') && hdrXml.includes('relativeFrom="page"'));
    test('Exported DOCX preserves Folio dimensions (12240x18720), top margin 3384, bordered tables, page break, edited text & custom signatories', (
      docXml.includes('w:w="12240"') &&
      docXml.includes('w:h="18720"') &&
      docXml.includes('w:top="3384"') &&
      docXml.includes('Times New Roman') &&
      docXml.includes('w:br w:type="page"') &&
      docXml.includes('MANUAL_REPORT_EDIT_VERIFIED_ROW') &&
      docXml.includes('ANA OFFICER') &&
      docXml.includes('BEGINNING BALANCE')
    ));

    const pdfRes = await httpReq('GET', `/api/reports/${createdReportId}/export/pdf`, { token: adminToken, raw: true });
    test('GET /api/reports/:id/export/pdf returns HTTP 200 valid PDF header', pdfRes.status === 200 && pdfRes.buffer.subarray(0, 5).toString() === '%PDF-');

    const viewerGet = await httpReq('GET', `/api/reports/${createdReportId}`, { token: viewerToken });
    const viewerDel = await httpReq('DELETE', `/api/reports/${createdReportId}`, { token: viewerToken });
    test('Viewer blocked from reading or deleting saved reports (403)', viewerGet.status === 403 && viewerDel.status === 403);

    const delRes = await httpReq('DELETE', `/api/reports/${createdReportId}`, { token: adminToken });
    test('Admin DELETE /api/reports/:id succeeds (200)', delRes.status === 200);
    createdReportId = null;
  } finally {
    if (createdReportId) {
      await pool.query('DELETE FROM cash_flow_reports WHERE id = ?', [createdReportId]).catch(() => {});
    }
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }

  console.log(`\n========================================`);
  console.log(`Cash Flow Report Tests: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================`);
  process.exit(failed > 0 ? 1 : 0);
})();
