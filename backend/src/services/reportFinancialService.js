// ============================================
// Cash Flow Report Financial & Document Service
// Builds authentic PostgreSQL financial snapshots from freely selected ledger transactions
// and generates Tiptap document models matching official JPCS Cash Flow Statement templates.
// ============================================
const pool = require('../config/db');
const { fmtPHP, formatDateOnly } = require('./financialAnalysisService');

const DEFAULT_REPORT_TITLE = 'JPCS Lipa Chapter Statement of Cash Flow';

const VALID_PAGE_SIZES = new Set(['folio', 'letter', 'a4']);
function normalizePageSize(size) {
  const s = String(size || 'folio').trim().toLowerCase();
  return VALID_PAGE_SIZES.has(s) ? s : 'folio';
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function formatLongDate(dateStr) {
  if (!dateStr) return '';
  const clean = formatDateOnly(dateStr);
  if (!clean || clean === 'N/A') return String(dateStr);
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function parseOpeningCashSplit(description, expectedTotal) {
  if (typeof description !== 'string' || !description.trim()) {
    return { tracked: false, cashOnHand: null, cashOnBank: null };
  }
  const handMatch = description.match(/cash\s+on\s+hand[^0-9]*([0-9,]+(?:\.\d+)?)/i);
  const bankMatch = description.match(/cash\s+on\s+bank[^0-9]*([0-9,]+(?:\.\d+)?)/i);
  if (!handMatch || !bankMatch) {
    return { tracked: false, cashOnHand: null, cashOnBank: null };
  }
  const hand = round2(parseFloat(handMatch[1].replace(/,/g, '')));
  const bank = round2(parseFloat(bankMatch[1].replace(/,/g, '')));
  if (!Number.isFinite(hand) || !Number.isFinite(bank)) {
    return { tracked: false, cashOnHand: null, cashOnBank: null };
  }
  if (Math.abs((hand + bank) - round2(expectedTotal)) > 0.05) {
    return { tracked: false, cashOnHand: null, cashOnBank: null };
  }
  return { tracked: true, cashOnHand: hand, cashOnBank: bank };
}

function extractEventAndItem(row, knownEventsSet = new Set()) {
  const rawDesc = typeof row.description === 'string' ? row.description.trim() : '';
  const labelCat = (row.type === 'income' ? row.source : row.category) || 'General';

  if (row.type === 'expense') {
    const parts = rawDesc.split(/\s+[—–-]\s+/);
    if (parts.length >= 2) {
      const eventName = parts[parts.length - 1].trim();
      const itemLabel = parts.slice(0, -1).join(' — ').trim();
      return {
        eventName: eventName || labelCat,
        itemLabel: itemLabel || rawDesc || labelCat,
      };
    }
    return {
      eventName: labelCat,
      itemLabel: rawDesc || labelCat,
    };
  }

  // Income rows
  if (String(row.source || '').trim().toLowerCase() === 'beginning balance') {
    return {
      eventName: 'Beginning Balance',
      itemLabel: rawDesc || 'Beginning Balance',
    };
  }

  if (String(row.source || '').trim().toLowerCase() === 'membership fee') {
    return {
      eventName: 'JPCS Membership Fee',
      itemLabel: rawDesc || 'Membership Fee',
    };
  }

  if (rawDesc) {
    const parenMatch = rawDesc.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
    if (parenMatch) {
      return {
        eventName: parenMatch[2].trim(),
        itemLabel: `${labelCat} — ${parenMatch[1].trim()}`,
      };
    }
    if (knownEventsSet.has(rawDesc.toLowerCase())) {
      return {
        eventName: rawDesc,
        itemLabel: labelCat,
      };
    }
  }

  return {
    eventName: labelCat,
    itemLabel: rawDesc || labelCat,
  };
}

function compareChrono(a, b) {
  if (a.date < b.date) return -1;
  if (a.date > b.date) return 1;
  return Number(a.id) - Number(b.id);
}

/**
 * Fetch selectable ledger transactions, detected event/category groups, and officer list from PostgreSQL.
 */
async function getReportMetadata() {
  const [[allRows], [userRows]] = await Promise.all([
    pool.query(`
      SELECT
        t.id,
        t.type,
        t.amount,
        TO_CHAR(t.date, 'YYYY-MM-DD') AS date,
        i.source,
        e.category,
        COALESCE(i.description, e.description) AS description,
        COALESCE(NULLIF(t.created_by_name, ''), u.name, 'Officer') AS user_name
      FROM transactions t
      LEFT JOIN income i ON i.transaction_id = t.id
      LEFT JOIN expenses e ON e.transaction_id = t.id
      LEFT JOIN users u ON u.id = t.user_id
      ORDER BY t.date DESC, t.id DESC
    `),
    pool.query(`
      SELECT id, name, position, role
      FROM users
      WHERE is_active = TRUE
      ORDER BY name ASC
    `),
  ]);

  const knownEventsSet = new Set();
  for (const r of allRows) {
    if (r.type === 'expense') {
      const parts = String(r.description || '').trim().split(/\s+[—–-]\s+/);
      if (parts.length >= 2) {
        const ev = parts[parts.length - 1].trim();
        if (ev) knownEventsSet.add(ev.toLowerCase());
      }
    }
  }

  const eventsMap = new Map();
  const sourcesMap = new Map();
  const categoriesMap = new Map();

  const transactions = allRows.map((row) => {
    const amt = round2(parseFloat(row.amount || 0));
    const parsed = extractEventAndItem(row, knownEventsSet);
    const isBeginningBalance =
      row.type === 'income' && String(row.source || '').trim().toLowerCase() === 'beginning balance';
    const openingSplit = isBeginningBalance ? parseOpeningCashSplit(row.description, amt) : null;

    if (row.type === 'expense') {
      const cat = row.category || 'Expense';
      categoriesMap.set(cat, (categoriesMap.get(cat) || 0) + 1);
      if (parsed.eventName && parsed.eventName !== cat) {
        eventsMap.set(parsed.eventName, (eventsMap.get(parsed.eventName) || 0) + 1);
      }
    } else if (!isBeginningBalance) {
      const src = row.source || 'Income';
      sourcesMap.set(src, (sourcesMap.get(src) || 0) + 1);
      if (parsed.eventName && parsed.eventName !== src) {
        eventsMap.set(parsed.eventName, (eventsMap.get(parsed.eventName) || 0) + 1);
      }
    }

    return {
      id: Number(row.id),
      date: row.date,
      type: row.type,
      amount: amt,
      source: row.source || null,
      category: row.category || null,
      categoryOrSource: row.type === 'income' ? (row.source || 'Income') : (row.category || 'Expense'),
      description: row.description || '',
      eventName: parsed.eventName,
      itemLabel: parsed.itemLabel,
      isBeginningBalance,
      openingSplitTracked: Boolean(openingSplit?.tracked),
      openingCashOnHand: openingSplit?.cashOnHand ?? null,
      openingCashOnBank: openingSplit?.cashOnBank ?? null,
      recordedBy: row.user_name || 'Officer',
    };
  });

  return {
    totalTransactions: transactions.length,
    transactions,
    events: Array.from(eventsMap.keys()),
    sources: Array.from(sourcesMap.keys()),
    categories: Array.from(categoriesMap.keys()),
    officers: (userRows || []).map((u) => ({
      id: u.id,
      name: u.name,
      position: u.position || '',
      role: u.role,
    })),
  };
}

/**
 * Compute authentic Cash Flow snapshot strictly from PostgreSQL rows matching user-picked IDs.
 * Never fabricates Cash on Hand / Cash on Bank values unless explicitly tracked or entered by admin.
 */
async function computeCashFlowSnapshot({
  selectedTransactionIds = [],
  startDate = null,
  endDate = null,
  eventFilter = '',
  customGroupHeading = '',
  pageSize = 'folio',
  beginningReconciliation = null,
  cashReconciliation = {},
}) {
  const cleanIds = Array.from(
    new Set(
      (Array.isArray(selectedTransactionIds) ? selectedTransactionIds : [])
        .map((n) => parseInt(n, 10))
        .filter((n) => Number.isInteger(n) && n > 0)
    )
  );
  const selectedIdSet = new Set(cleanIds);

  const [allDbRows] = await pool.query(`
    SELECT
      t.id,
      t.type,
      t.amount,
      TO_CHAR(t.date, 'YYYY-MM-DD') AS date,
      i.source,
      e.category,
      COALESCE(i.description, e.description) AS description,
      COALESCE(NULLIF(t.created_by_name, ''), u.name, 'Officer') AS user_name
    FROM transactions t
    LEFT JOIN income i ON i.transaction_id = t.id
    LEFT JOIN expenses e ON e.transaction_id = t.id
    LEFT JOIN users u ON u.id = t.user_id
    ORDER BY t.date ASC, t.id ASC
  `);

  const knownEventsSet = new Set();
  for (const row of allDbRows) {
    if (row.type === 'expense') {
      const parts = String(row.description || '').trim().split(/\s+[—–-]\s+/);
      if (parts.length >= 2) {
        const ev = parts[parts.length - 1].trim();
        if (ev) knownEventsSet.add(ev.toLowerCase());
      }
    }
  }

  const enrichedAll = allDbRows.map((row) => {
    const amt = round2(parseFloat(row.amount || 0));
    const parsed = extractEventAndItem(row, knownEventsSet);
    const isBeginningBalance =
      row.type === 'income' && String(row.source || '').trim().toLowerCase() === 'beginning balance';
    return {
      id: Number(row.id),
      date: row.date,
      type: row.type,
      amount: amt,
      source: row.source || null,
      category: row.category || null,
      categoryOrSource: row.type === 'income' ? (row.source || 'Income') : (row.category || 'Expense'),
      description: row.description || '',
      eventName: parsed.eventName,
      itemLabel: parsed.itemLabel,
      isBeginningBalance,
      recordedBy: row.user_name || 'Officer',
    };
  });

  // Support both explicit selectedTransactionIds (primary) and legacy startDate/endDate fallback
  let selectedRows;
  if (selectedIdSet.size > 0) {
    selectedRows = enrichedAll.filter((r) => selectedIdSet.has(r.id));
  } else if (startDate && endDate) {
    const cleanEv = String(eventFilter || '').trim().toLowerCase();
    selectedRows = enrichedAll.filter((r) => {
      if (r.date < startDate || r.date > endDate) return false;
      if (cleanEv && cleanEv !== 'all' && !r.isBeginningBalance) {
        return r.eventName.toLowerCase() === cleanEv;
      }
      return true;
    });
  } else {
    selectedRows = [];
  }

  const beginningRows = [];
  const rawInflowRows = [];
  const rawOutflowRows = [];

  for (const r of selectedRows) {
    if (r.isBeginningBalance) {
      beginningRows.push(r);
    } else if (r.type === 'income') {
      rawInflowRows.push(r);
    } else if (r.type === 'expense') {
      rawOutflowRows.push(r);
    }
  }

  const activityRows = [...rawInflowRows, ...rawOutflowRows].sort(compareChrono);
  const firstActivityTx = activityRows.length > 0 ? activityRows[0] : null;

  const parseOptNum = (v) =>
    v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)) ? round2(Number(v)) : null;

  let beginningBalance = 0;
  let openingCashOnHand = null;
  let openingCashOnBank = null;
  let openingSplitTracked = false;

  if (beginningReconciliation && beginningReconciliation.manualMode) {
    const manBeg = parseOptNum(beginningReconciliation.beginningBalance);
    const manHand = parseOptNum(beginningReconciliation.cashOnHand);
    const manBank = parseOptNum(beginningReconciliation.cashOnBank);

    if (manBeg !== null) {
      beginningBalance = manBeg;
    } else if (manHand !== null || manBank !== null) {
      beginningBalance = round2((manHand || 0) + (manBank || 0));
    } else {
      beginningBalance = 0;
    }

    openingSplitTracked = true;
    if (manHand !== null && manBank !== null) {
      openingCashOnHand = manHand;
      openingCashOnBank = manBank;
    } else if (manHand !== null) {
      openingCashOnHand = manHand;
      openingCashOnBank = round2(beginningBalance - manHand);
    } else if (manBank !== null) {
      openingCashOnBank = manBank;
      openingCashOnHand = round2(beginningBalance - manBank);
    } else {
      openingCashOnHand = 0;
      openingCashOnBank = 0;
    }
  } else {
    // Prior ledger records strictly preceding the earliest chosen activity transaction
    const priorRows = firstActivityTx
      ? enrichedAll.filter((r) => compareChrono(r, firstActivityTx) < 0)
      : [];

    const priorNet = round2(
      priorRows.reduce((acc, r) => acc + (r.type === 'income' ? r.amount : -r.amount), 0)
    );

    // Add explicitly checked Beginning Balance rows only if not already in priorRows
    const priorIdSet = new Set(priorRows.map((r) => r.id));
    const extraBeginning = round2(
      beginningRows
        .filter((r) => !priorIdSet.has(r.id))
        .reduce((s, r) => s + r.amount, 0)
    );

    beginningBalance = round2(priorNet + extraBeginning);

    const onlyBeginningBeforeActivity =
      firstActivityTx === null
        ? beginningRows.length === 1
        : priorRows.length === 1 && priorRows[0].isBeginningBalance;

    if (onlyBeginningBeforeActivity) {
      const openingEntry = firstActivityTx === null ? beginningRows[0] : priorRows[0];
      const parsedSplit = parseOpeningCashSplit(openingEntry.description, beginningBalance);
      if (parsedSplit.tracked) {
        openingSplitTracked = true;
        openingCashOnHand = parsedSplit.cashOnHand;
        openingCashOnBank = parsedSplit.cashOnBank;
      }
    }
  }

  const totalInflow = round2(rawInflowRows.reduce((s, r) => s + r.amount, 0));
  const totalOutflow = round2(rawOutflowRows.reduce((s, r) => s + r.amount, 0));
  const netCashFlow = round2(totalInflow - totalOutflow);
  const totalFund = round2(beginningBalance + netCashFlow);

  // Group inflows cleanly (matching templates: "Cash Inflow related to <Group>")
  const inflowGroupMap = new Map();
  for (const item of rawInflowRows) {
    const key = item.eventName || item.source || 'Income';
    if (!inflowGroupMap.has(key)) {
      inflowGroupMap.set(key, { groupName: key, count: 0, total: 0, items: [] });
    }
    const g = inflowGroupMap.get(key);
    g.count += 1;
    g.total = round2(g.total + item.amount);
    g.items.push(item);
  }
  const inflowGroups = Array.from(inflowGroupMap.values());

  // Group outflows cleanly (matching templates: "Cash Outflow related to <Group>")
  const outflowGroupMap = new Map();
  for (const item of rawOutflowRows) {
    const key = item.eventName || item.category || 'Expenses';
    if (!outflowGroupMap.has(key)) {
      outflowGroupMap.set(key, { groupName: key, count: 0, total: 0, items: [] });
    }
    const g = outflowGroupMap.get(key);
    g.count += 1;
    g.total = round2(g.total + item.amount);
    g.items.push(item);
  }
  const outflowGroups = Array.from(outflowGroupMap.values());

  const rawEndHand = cashReconciliation?.endingCashOnHand;
  const rawEndBank = cashReconciliation?.endingCashOnBank;
  const endingCashOnHand =
    rawEndHand !== undefined && rawEndHand !== null && rawEndHand !== '' && Number.isFinite(Number(rawEndHand))
      ? round2(Number(rawEndHand))
      : null;
  const endingCashOnBank =
    rawEndBank !== undefined && rawEndBank !== null && rawEndBank !== '' && Number.isFinite(Number(rawEndBank))
      ? round2(Number(rawEndBank))
      : null;

  const selectedIdsOut = selectedRows.map((r) => r.id);
  const minSelectedDate = selectedRows.length > 0 ? selectedRows[0].date : null;
  const maxSelectedDate = selectedRows.length > 0 ? selectedRows[selectedRows.length - 1].date : null;

  return {
    selectedTransactionIds: selectedIdsOut,
    customGroupHeading: String(customGroupHeading || '').trim() || null,
    pageSize: normalizePageSize(pageSize),
    minSelectedDate,
    maxSelectedDate,
    beginningBalance,
    openingSplitTracked,
    openingCashOnHand,
    openingCashOnBank,
    isManualBeginning: Boolean(beginningReconciliation && beginningReconciliation.manualMode),
    endingCashOnHand,
    endingCashOnBank,
    endingSplitTracked: endingCashOnHand !== null || endingCashOnBank !== null,
    totalInflow,
    totalOutflow,
    netCashFlow,
    totalFund,
    inflowCount: rawInflowRows.length,
    outflowCount: rawOutflowRows.length,
    transactionCount: selectedRows.length,
    inflowItems: rawInflowRows,
    outflowItems: rawOutflowRows,
    inflowGroups,
    outflowGroups,
  };
}

// ============================================
// Tiptap ProseMirror JSON Builder Helpers
// ============================================
function pmText(text, { bold = false, italic = false, underline = false, fontSize = null } = {}) {
  const marks = [];
  if (bold) marks.push({ type: 'bold' });
  if (italic) marks.push({ type: 'italic' });
  if (underline) marks.push({ type: 'underline' });
  if (fontSize) marks.push({ type: 'textStyle', attrs: { fontSize } });
  const node = { type: 'text', text: String(text ?? '') };
  if (marks.length > 0) node.marks = marks;
  return node;
}

function pmParagraph(content = [], { textAlign = 'left' } = {}) {
  return {
    type: 'paragraph',
    attrs: { textAlign },
    content: Array.isArray(content) && content.length > 0 ? content : undefined,
  };
}

function pmCell(paragraphs, colwidth = null) {
  return {
    type: 'tableCell',
    attrs: {
      colspan: 1,
      rowspan: 1,
      colwidth: colwidth ? [colwidth] : null,
    },
    content: paragraphs.length > 0 ? paragraphs : [pmParagraph([])],
  };
}

function pmTwoColRow(leftContent, rightContent, { boldLeft = false, boldRight = false, italicLeft = false, fontSizeLeft = null, fontSizeRight = '10pt' } = {}) {
  const leftNodes = leftContent !== '' && leftContent !== null && leftContent !== undefined
    ? [pmText(leftContent, { bold: boldLeft, italic: italicLeft, fontSize: fontSizeLeft })]
    : [];
  const rightNodes = rightContent !== '' && rightContent !== null && rightContent !== undefined
    ? [pmText(rightContent, { bold: boldRight, fontSize: fontSizeRight })]
    : [];

  return {
    type: 'tableRow',
    content: [
      pmCell([pmParagraph(leftNodes, { textAlign: 'left' })]),
      pmCell([pmParagraph(rightNodes, { textAlign: 'right' })]),
    ],
  };
}

function pmBorderedTwoColTable(rows) {
  return {
    type: 'table',
    attrs: {
      tableVariant: 'bordered',
      colWidths: '72.65,27.35',
    },
    content: rows,
  };
}

function buildSignatoryNodes(signatories = {}) {
  const prepName = String(signatories?.preparedBy?.name || '').trim();
  const prepPos = String(signatories?.preparedBy?.position || '').trim();
  const audName = String(signatories?.auditedBy?.name || '').trim();
  const audPos = String(signatories?.auditedBy?.position || '').trim();
  const notedName = String(signatories?.notedBy?.name || '').trim();
  const notedPos = String(signatories?.notedBy?.position || '').trim();
  const advEnabled = Boolean(signatories?.adviser?.enabled ?? (signatories?.adviser?.name || signatories?.adviser?.position));
  const advName = String(signatories?.adviser?.name || '').trim();
  const advPos = String(signatories?.adviser?.position || '').trim();

  const leftCol = [
    pmParagraph([pmText('Prepared by:', { bold: true, fontSize: '11pt' })]),
    pmParagraph([]),
    pmParagraph([pmText((prepName || '______________________________').toUpperCase(), { bold: true, fontSize: '11pt' })]),
    pmParagraph([pmText(prepPos || 'Position, Organization', { fontSize: '11pt' })]),
  ];

  const rightCol = [
    pmParagraph([pmText('Audited by:', { bold: true, fontSize: '11pt' })]),
    pmParagraph([]),
    pmParagraph([pmText((audName || '______________________________').toUpperCase(), { bold: true, fontSize: '11pt' })]),
    pmParagraph([pmText(audPos || 'Position, Organization', { fontSize: '11pt' })]),
  ];

  const nodes = [
    pmParagraph([]),
    {
      type: 'table',
      attrs: { tableVariant: 'borderless', colWidths: '64,36' },
      content: [{
        type: 'tableRow',
        content: [pmCell(leftCol), pmCell(rightCol)],
      }],
    },
    pmParagraph([]),
    pmParagraph([pmText('Noted by:', { bold: true, fontSize: '11pt' })]),
    pmParagraph([]),
    pmParagraph([pmText((notedName || '______________________________').toUpperCase(), { bold: true, fontSize: '11pt' })]),
    pmParagraph([pmText(notedPos || 'President, JPCS', { fontSize: '11pt' })]),
  ];

  if (advEnabled) {
    nodes.push(
      pmParagraph([]),
      pmParagraph([pmText((advName || '______________________________').toUpperCase(), { bold: true, fontSize: '11pt' })]),
      pmParagraph([pmText(advPos || 'Adviser, JPCS', { fontSize: '11pt' })])
    );
  }

  return nodes;
}

/**
 * Generate a clean, standalone JPCS Statement of Cash Flow Tiptap document
 * built directly from the administrator's freely selected transactions.
 */
function buildCashFlowDocumentModel({
  title = DEFAULT_REPORT_TITLE,
  reportDate,
  customGroupHeading = '',
  sections = {},
  signatories = {},
  financial,
}) {
  const f = financial || {};
  const content = [];
  const cleanTitle = String(title || DEFAULT_REPORT_TITLE).trim();
  const includeBeginning = sections.beginningBalance !== false;
  const groupTransactions = sections.groupTransactions !== false;
  const includeEndingSplit = Boolean(sections.endingCashSplit);
  const includeTotalFund = sections.totalFund !== false;
  const customHeading = String(customGroupHeading || f.customGroupHeading || '').trim();

  // 1. Centered Bold Official Statement Header matching copy finance statement (1).docx & image reference
  if (cleanTitle.toLowerCase() === DEFAULT_REPORT_TITLE.toLowerCase()) {
    content.push(
      pmParagraph(
        [pmText('JUNIOR PHILIPPINE COMPUTER SOCIETY - LIPA CHAPTER', { bold: true, fontSize: '11pt' })],
        { textAlign: 'center' }
      ),
      pmParagraph(
        [pmText('STATEMENT OF CASH FLOW', { bold: true, fontSize: '11pt' })],
        { textAlign: 'center' }
      )
    );
  } else {
    content.push(
      pmParagraph(
        [pmText(cleanTitle.toUpperCase(), { bold: true, fontSize: '12pt' })],
        { textAlign: 'center' }
      )
    );
  }

  // 2. Right-aligned underlined report date
  content.push(
    pmParagraph(
      [pmText(formatLongDate(reportDate || f.maxSelectedDate), { bold: true, underline: true, fontSize: '11pt' })],
      { textAlign: 'right' }
    )
  );

  // 3. Beginning Balance block (only includes Cash on Hand / Bank subrows when authentically tracked)
  if (includeBeginning) {
    const begRows = [
      pmTwoColRow('BEGINNING BALANCE', fmtPHP(f.beginningBalance || 0), { boldLeft: true, boldRight: true, fontSizeLeft: '11pt', fontSizeRight: '10pt' }),
    ];
    if (f.openingSplitTracked) {
      begRows.push(pmTwoColRow('Cash on Hand', fmtPHP(f.openingCashOnHand)));
      begRows.push(pmTwoColRow('Cash on Bank', fmtPHP(f.openingCashOnBank)));
    }
    content.push(pmBorderedTwoColTable(begRows));
    content.push(pmParagraph([]));
  }

  // 4. Selected Transaction Table(s)
  // "related to <User Input>" strictly uses user-supplied heading — never auto-guessed from transaction events
  const inflowHeading = customHeading ? `Cash Inflow related to ${customHeading}` : 'CASH INFLOW';
  const outflowHeading = customHeading ? `Cash Outflow related to ${customHeading}` : 'CASH OUTFLOW';

  if ((f.inflowItems || []).length > 0) {
    const rows = [pmTwoColRow(inflowHeading, '', { boldLeft: true, fontSizeLeft: '10pt' })];
    for (const item of f.inflowItems) {
      rows.push(pmTwoColRow(item.itemLabel || item.description || item.source || 'Income', fmtPHP(item.amount)));
    }
    rows.push(pmTwoColRow('TOTAL', fmtPHP(f.totalInflow || 0), { boldLeft: true, boldRight: true }));
    content.push(pmBorderedTwoColTable(rows));
    content.push(pmParagraph([]));
  }

  if ((f.outflowItems || []).length > 0) {
    const rows = [pmTwoColRow(outflowHeading, '', { boldLeft: true, fontSizeLeft: '10pt' })];
    for (const item of f.outflowItems) {
      rows.push(pmTwoColRow(item.itemLabel || item.description || item.category || 'Expense', fmtPHP(item.amount)));
    }
    rows.push(pmTwoColRow('TOTAL', fmtPHP(f.totalOutflow || 0), { boldLeft: true, boldRight: true }));
    content.push(pmBorderedTwoColTable(rows));
    content.push(pmParagraph([]));
  }

  if ((f.inflowItems || []).length === 0 && (f.outflowItems || []).length === 0) {
    const emptyHeading = customHeading ? `Cash Flow related to ${customHeading}` : 'CASH FLOW';
    content.push(
      pmBorderedTwoColTable([
        pmTwoColRow(emptyHeading, '', { boldLeft: true, fontSizeLeft: '10pt' }),
        pmTwoColRow('There is still no record selected.', '', { italicLeft: true, fontSizeLeft: '10pt' }),
        pmTwoColRow('TOTAL', fmtPHP(0), { boldLeft: true, boldRight: true }),
      ]),
      pmParagraph([])
    );
  }

  // 5. Optional Ending Cash Split (defaults to ₱0.00 when user has not entered values yet)
  if (includeEndingSplit) {
    const endRows = [
      pmTwoColRow(
        'CASH ON HAND',
        fmtPHP(f.endingCashOnHand !== null && f.endingCashOnHand !== undefined ? f.endingCashOnHand : 0),
        { boldLeft: true }
      ),
      pmTwoColRow(
        'CASH ON BANK',
        fmtPHP(f.endingCashOnBank !== null && f.endingCashOnBank !== undefined ? f.endingCashOnBank : 0),
        { boldLeft: true }
      ),
    ];
    content.push(pmBorderedTwoColTable(endRows));
    content.push(pmParagraph([]));
  }

  // 6. Total Fund Summary Box
  if (includeTotalFund) {
    const fundValue = includeBeginning ? (f.totalFund || 0) : (f.netCashFlow || 0);
    const fundLabel = includeBeginning ? 'TOTAL FUND' : 'NET SELECTED CASH FLOW';
    content.push(
      pmBorderedTwoColTable([
        pmTwoColRow(fundLabel, fmtPHP(fundValue), { boldLeft: true, boldRight: true, fontSizeLeft: '11pt', fontSizeRight: '10pt' }),
      ])
    );
    content.push(pmParagraph([]));
  }

  // 7. Signatory Block
  content.push(...buildSignatoryNodes(signatories));

  return {
    type: 'doc',
    content,
  };
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderDocumentJsonToHtml(docJson) {
  if (!docJson || !Array.isArray(docJson.content)) return '';

  const renderInline = (nodes = []) => nodes.map((n) => {
    if (n.type === 'hardBreak') return '<br>';
    if (n.type !== 'text') return '';
    let html = escapeHtml(n.text || '');
    const marks = Array.isArray(n.marks) ? n.marks : [];
    for (const m of marks) {
      if (m.type === 'bold') html = `<strong>${html}</strong>`;
      else if (m.type === 'italic') html = `<em>${html}</em>`;
      else if (m.type === 'underline') html = `<u>${html}</u>`;
      else if (m.type === 'textStyle' && m.attrs?.fontSize) {
        const safeSize = escapeHtml(String(m.attrs.fontSize).replace(/[^a-zA-Z0-9.%]/g, ''));
        html = `<span style="font-size: ${safeSize}">${html}</span>`;
      }
    }
    return html;
  }).join('');

  const renderBlock = (node) => {
    if (!node) return '';
    if (node.type === 'paragraph') {
      const align = ['left', 'center', 'right', 'justify'].includes(node.attrs?.textAlign) ? node.attrs.textAlign : 'left';
      const inner = renderInline(node.content || []);
      return `<p style="text-align: ${align}">${inner || ''}</p>`;
    }
    if (node.type === 'heading') {
      const level = Math.min(3, Math.max(1, Number(node.attrs?.level) || 2));
      const align = ['left', 'center', 'right', 'justify'].includes(node.attrs?.textAlign) ? node.attrs.textAlign : 'left';
      return `<h${level} style="text-align: ${align}">${renderInline(node.content || [])}</h${level}>`;
    }
    if (node.type === 'pageBreak') {
      return '<div data-page-break="true" class="cf-page-break"><span class="cf-page-break-label">Page Break</span></div>';
    }
    if (node.type === 'bulletList') {
      return `<ul>${(node.content || []).map((li) => `<li>${(li.content || []).map(renderBlock).join('')}</li>`).join('')}</ul>`;
    }
    if (node.type === 'orderedList') {
      return `<ol>${(node.content || []).map((li) => `<li>${(li.content || []).map(renderBlock).join('')}</li>`).join('')}</ol>`;
    }
    if (node.type === 'table') {
      const variant = node.attrs?.tableVariant === 'borderless' ? 'borderless' : 'bordered';
      const colWidthsAttr = node.attrs?.colWidths ? ` data-col-widths="${escapeHtml(node.attrs.colWidths)}"` : '';
      const colsHtml = node.attrs?.colWidths
        ? `<colgroup>${String(node.attrs.colWidths).split(',').map((w) => `<col style="width: ${parseFloat(w) || 50}%">`).join('')}</colgroup>`
        : '';
      const rowsHtml = (node.content || []).map((row) => {
        const cellsHtml = (row.content || []).map((cell) => {
          const tag = cell.type === 'tableHeader' ? 'th' : 'td';
          const cs = cell.attrs?.colspan > 1 ? ` colspan="${Number(cell.attrs.colspan)}"` : '';
          const rs = cell.attrs?.rowspan > 1 ? ` rowspan="${Number(cell.attrs.rowspan)}"` : '';
          return `<${tag}${cs}${rs}>${(cell.content || []).map(renderBlock).join('')}</${tag}>`;
        }).join('');
        return `<tr>${cellsHtml}</tr>`;
      }).join('');
      return `<table data-table-variant="${variant}"${colWidthsAttr} class="cf-report-table cf-table-${variant}">${colsHtml}<tbody>${rowsHtml}</tbody></table>`;
    }
    return '';
  };

  return docJson.content.map(renderBlock).join('\n');
}

function sanitizeDocumentHtml(rawHtml) {
  if (typeof rawHtml !== 'string') return '';
  return rawHtml
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}

module.exports = {
  DEFAULT_REPORT_TITLE,
  getReportMetadata,
  computeCashFlowSnapshot,
  buildSignatoryNodes,
  buildCashFlowDocumentModel,
  renderDocumentJsonToHtml,
  sanitizeDocumentHtml,
  extractEventAndItem,
  parseOpeningCashSplit,
  formatLongDate,
};
