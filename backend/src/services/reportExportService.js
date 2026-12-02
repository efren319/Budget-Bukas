// ============================================
// Cash Flow Report Export Service (DOCX & PDF)
// Converts edited Tiptap ProseMirror JSON into authentic Word (.docx)
// and PDF (.pdf) documents preserving copy finance statement.docx styling.
// ============================================
const fs = require('fs');
const path = require('path');
const {
  Document,
  Packer,
  Paragraph,
  TextRun,
  ImageRun,
  Header,
  Table,
  TableRow,
  TableCell,
  BorderStyle,
  WidthType,
  AlignmentType,
  VerticalAlign,
  UnderlineType,
  PageBreak,
  HorizontalPositionRelativeFrom,
  VerticalPositionRelativeFrom,
} = require('docx');
const PDFDocument = require('pdfkit');

const TEMPLATE_BG_PATH = path.join(__dirname, '../assets/cashflow-template-bg.png');

const PAGE_SIZE_SPECS = {
  folio: {
    key: 'folio',
    docxWidth: 12240,
    docxHeight: 18720,
    marginTop: 3384,
    marginBottom: 1440,
    marginLeft: 1440,
    marginRight: 1440,
    contentDxa: 9360,
    bgPxW: 816,
    bgPxH: 1248,
    pdfWidth: 612,
    pdfHeight: 936,
    pdfMarginTop: 169.2,
    pdfMarginBottom: 72,
    pdfMarginX: 72,
  },
  letter: {
    key: 'letter',
    docxWidth: 12240,
    docxHeight: 15840,
    marginTop: 2952,
    marginBottom: 1224,
    marginLeft: 1440,
    marginRight: 1440,
    contentDxa: 9360,
    bgPxW: 816,
    bgPxH: 1056,
    pdfWidth: 612,
    pdfHeight: 792,
    pdfMarginTop: 147.6,
    pdfMarginBottom: 61.2,
    pdfMarginX: 72,
  },
  a4: {
    key: 'a4',
    docxWidth: 11906,
    docxHeight: 16838,
    marginTop: 3120,
    marginBottom: 1296,
    marginLeft: 1368,
    marginRight: 1368,
    contentDxa: 9170,
    bgPxW: 794,
    bgPxH: 1123,
    pdfWidth: 595.28,
    pdfHeight: 841.89,
    pdfMarginTop: 156,
    pdfMarginBottom: 64.8,
    pdfMarginX: 68.4,
  },
};

function resolvePageSpec(pageSize) {
  const key = String(pageSize || 'folio').trim().toLowerCase();
  return PAGE_SIZE_SPECS[key] || PAGE_SIZE_SPECS.folio;
}

let cachedBgBuffer = null;
function getTemplateBgBuffer() {
  if (!cachedBgBuffer) {
    cachedBgBuffer = fs.readFileSync(TEMPLATE_BG_PATH);
  }
  return cachedBgBuffer;
}

function parseHalfPoints(fontSizeStr, defaultHalfPts = 22) {
  if (!fontSizeStr) return defaultHalfPts;
  const s = String(fontSizeStr).trim().toLowerCase();
  const ptMatch = s.match(/^([0-9]+(?:\.[0-9]+)?)\s*pt$/);
  if (ptMatch) return Math.round(parseFloat(ptMatch[1]) * 2);
  const pxMatch = s.match(/^([0-9]+(?:\.[0-9]+)?)\s*px$/);
  if (pxMatch) return Math.round(parseFloat(pxMatch[1]) * 0.75 * 2);
  const num = parseFloat(s);
  if (Number.isFinite(num) && num > 0) return Math.round(num * 2);
  return defaultHalfPts;
}

function parsePoints(fontSizeStr, defaultPts = 11) {
  return parseHalfPoints(fontSizeStr, defaultPts * 2) / 2;
}

function mapAlignment(align) {
  switch (align) {
    case 'center':
      return AlignmentType.CENTER;
    case 'right':
      return AlignmentType.RIGHT;
    case 'justify':
      return AlignmentType.JUSTIFIED;
    default:
      return AlignmentType.LEFT;
  }
}

function buildTextRunsFromInline(inlineNodes = [], { defaultSizeHalfPts = 22, forceBold = false } = {}) {
  if (!Array.isArray(inlineNodes) || inlineNodes.length === 0) {
    return [new TextRun({ text: '', font: 'Times New Roman', size: defaultSizeHalfPts })];
  }

  const runs = [];
  for (const node of inlineNodes) {
    if (!node) continue;
    if (node.type === 'hardBreak') {
      runs.push(new TextRun({ text: '', break: 1, font: 'Times New Roman', size: defaultSizeHalfPts }));
      continue;
    }
    if (node.type !== 'text') continue;

    const marks = Array.isArray(node.marks) ? node.marks : [];
    let bold = forceBold;
    let italics = false;
    let underline = false;
    let size = defaultSizeHalfPts;

    for (const m of marks) {
      if (m.type === 'bold') bold = true;
      else if (m.type === 'italic') italics = true;
      else if (m.type === 'underline') underline = true;
      else if (m.type === 'textStyle' && m.attrs?.fontSize) {
        size = parseHalfPoints(m.attrs.fontSize, defaultSizeHalfPts);
      }
    }

    runs.push(new TextRun({
      text: String(node.text ?? ''),
      font: 'Times New Roman',
      size,
      bold,
      italics,
      ...(underline ? { underline: { type: UnderlineType.SINGLE } } : {}),
    }));
  }

  return runs.length > 0 ? runs : [new TextRun({ text: '', font: 'Times New Roman', size: defaultSizeHalfPts })];
}

function buildDocxParagraph(node, { defaultSizeHalfPts = 22, forceBold = false, spacingAfter = 80, indentLeft = 0 } = {}) {
  const align = mapAlignment(node.attrs?.textAlign);
  const runs = buildTextRunsFromInline(node.content || [], { defaultSizeHalfPts, forceBold });
  return new Paragraph({
    alignment: align,
    spacing: { before: 0, after: spacingAfter, line: 260 },
    ...(indentLeft > 0 ? { indent: { left: indentLeft } } : {}),
    children: runs,
  });
}

function buildDocxTable(tableNode, contentWidthDxa = 9360) {
  const CONTENT_WIDTH_DXA = contentWidthDxa;
  const isBorderless = tableNode.attrs?.tableVariant === 'borderless';
  const rowsData = Array.isArray(tableNode.content) ? tableNode.content : [];
  const firstRowCells = rowsData[0]?.content || [];
  const colCount = Math.max(
    1,
    firstRowCells.reduce((acc, c) => acc + Math.max(1, Number(c.attrs?.colspan) || 1), 0)
  );

  // Determine exact column DXA widths
  let colWidths = [];
  if (tableNode.attrs?.colWidths) {
    const pcts = String(tableNode.attrs.colWidths)
      .split(',')
      .map((s) => parseFloat(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (pcts.length === colCount) {
      const sumPct = pcts.reduce((a, b) => a + b, 0);
      colWidths = pcts.map((p) => Math.round((p / sumPct) * CONTENT_WIDTH_DXA));
    }
  }
  if (colWidths.length !== colCount) {
    const equal = Math.floor(CONTENT_WIDTH_DXA / colCount);
    colWidths = Array.from({ length: colCount }, () => equal);
  }
  // Adjust rounding drift on last column so exact sum === 9360 DXA
  const sumSoFar = colWidths.slice(0, -1).reduce((a, b) => a + b, 0);
  colWidths[colWidths.length - 1] = Math.max(400, CONTENT_WIDTH_DXA - sumSoFar);

  const solidBorder = { style: BorderStyle.SINGLE, size: 4, color: '000000' };
  const noBorder = { style: BorderStyle.NONE, size: 0, color: 'auto' };
  const tableBorders = isBorderless
    ? { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder, insideHorizontal: noBorder, insideVertical: noBorder }
    : { top: solidBorder, bottom: solidBorder, left: solidBorder, right: solidBorder, insideHorizontal: solidBorder, insideVertical: solidBorder };

  const docxRows = rowsData.map((rowNode) => {
    const cellsData = Array.isArray(rowNode.content) ? rowNode.content : [];
    let colCursor = 0;

    const docxCells = cellsData.map((cellNode) => {
      const span = Math.max(1, Number(cellNode.attrs?.colspan) || 1);
      const rowSpan = Math.max(1, Number(cellNode.attrs?.rowspan) || 1);
      let cellDxa = 0;
      for (let i = 0; i < span; i++) {
        cellDxa += colWidths[colCursor + i] || Math.floor(CONTENT_WIDTH_DXA / colCount);
      }
      colCursor += span;

      const isHeader = cellNode.type === 'tableHeader';
      const paragraphs = (cellNode.content || []).map((child) => {
        if (child.type === 'paragraph') {
          return buildDocxParagraph(child, {
            defaultSizeHalfPts: 20,
            forceBold: isHeader,
            spacingAfter: isBorderless ? 40 : 20,
          });
        }
        if (child.type === 'heading') {
          return buildDocxParagraph(child, { defaultSizeHalfPts: 22, forceBold: true, spacingAfter: 40 });
        }
        return new Paragraph({ children: [new TextRun({ text: '', font: 'Times New Roman', size: 20 })] });
      });

      return new TableCell({
        width: { size: cellDxa, type: WidthType.DXA },
        ...(span > 1 ? { columnSpan: span } : {}),
        ...(rowSpan > 1 ? { rowSpan } : {}),
        verticalAlign: isBorderless ? VerticalAlign.TOP : VerticalAlign.CENTER,
        margins: isBorderless
          ? { top: 40, bottom: 40, left: 60, right: 60 }
          : { top: 60, bottom: 60, left: 100, right: 100 },
        borders: isBorderless
          ? { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder }
          : { top: solidBorder, bottom: solidBorder, left: solidBorder, right: solidBorder },
        children: paragraphs.length > 0 ? paragraphs : [new Paragraph({ text: '' })],
      });
    });

    return new TableRow({
      cantSplit: true,
      children: docxCells,
    });
  });

  return new Table({
    width: { size: CONTENT_WIDTH_DXA, type: WidthType.DXA },
    columnWidths: colWidths,
    borders: tableBorders,
    rows: docxRows,
  });
}

function buildDocxChildrenFromDocJson(docJson, contentWidthDxa = 9360) {
  const blocks = Array.isArray(docJson?.content) ? docJson.content : [];
  const children = [];

  for (const node of blocks) {
    if (!node) continue;
    if (node.type === 'paragraph') {
      children.push(buildDocxParagraph(node, { defaultSizeHalfPts: 22, spacingAfter: 100 }));
    } else if (node.type === 'heading') {
      const lvl = Number(node.attrs?.level) || 2;
      const sz = lvl === 1 ? 28 : lvl === 2 ? 24 : 22;
      children.push(buildDocxParagraph(node, { defaultSizeHalfPts: sz, forceBold: true, spacingAfter: 120 }));
    } else if (node.type === 'pageBreak') {
      children.push(new Paragraph({ children: [new PageBreak()] }));
    } else if (node.type === 'bulletList' || node.type === 'orderedList') {
      const items = Array.isArray(node.content) ? node.content : [];
      items.forEach((li, idx) => {
        const prefix = node.type === 'orderedList' ? `${idx + 1}. ` : '• ';
        const innerParas = Array.isArray(li.content) ? li.content : [];
        innerParas.forEach((p, pIdx) => {
          if (p.type !== 'paragraph') return;
          const prefixed = pIdx === 0
            ? { ...p, content: [{ type: 'text', text: prefix }, ...(p.content || [])] }
            : p;
          children.push(buildDocxParagraph(prefixed, { defaultSizeHalfPts: 22, spacingAfter: 60, indentLeft: 360 }));
        });
      });
    } else if (node.type === 'table') {
      children.push(buildDocxTable(node, contentWidthDxa));
    }
  }

  if (children.length === 0) {
    children.push(new Paragraph({ text: '' }));
  }
  return children;
}

/**
 * Generate a complete editable Word (.docx) Buffer matching copy finance statement.docx.
 */
async function exportReportToDocxBuffer({ title = 'Cash Flow Statement', docJson, pageSize = 'folio' }) {
  const bgBuffer = getTemplateBgBuffer();
  const spec = resolvePageSpec(pageSize);

  const headerWithStationery = new Header({
    children: [
      new Paragraph({
        spacing: { before: 0, after: 0 },
        children: [
          new ImageRun({
            data: bgBuffer,
            type: 'png',
            transformation: { width: spec.bgPxW, height: spec.bgPxH },
            floating: {
              horizontalPosition: {
                relative: HorizontalPositionRelativeFrom.PAGE,
                offset: 0,
              },
              verticalPosition: {
                relative: VerticalPositionRelativeFrom.PAGE,
                offset: 0,
              },
              behindDocument: true,
              layoutInCell: false,
              allowOverlap: true,
            },
          }),
        ],
      }),
    ],
  });

  const doc = new Document({
    title: String(title || 'Cash Flow Statement'),
    creator: 'PondoSync — JPCS BatStateU Lipa',
    sections: [
      {
        properties: {
          page: {
            size: {
              width: spec.docxWidth,
              height: spec.docxHeight,
            },
            margin: {
              top: spec.marginTop,
              bottom: spec.marginBottom,
              left: spec.marginLeft,
              right: spec.marginRight,
              header: 720,
              footer: 720,
            },
          },
        },
        headers: {
          default: headerWithStationery,
        },
        children: buildDocxChildrenFromDocJson(docJson, spec.contentDxa),
      },
    ],
  });

  return Packer.toBuffer(doc);
}

// ============================================
// PDF Export Builder (PDFKit — 8.5" x 13" Folio with stationery)
// ============================================
function resolvePdfFonts() {
  const candidates = [
    {
      regular: 'C:\\Windows\\Fonts\\times.ttf',
      bold: 'C:\\Windows\\Fonts\\timesbd.ttf',
      italic: 'C:\\Windows\\Fonts\\timesi.ttf',
      boldItalic: 'C:\\Windows\\Fonts\\timesbi.ttf',
      unicode: true,
    },
    {
      regular: '/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf',
      bold: '/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf',
      italic: '/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf',
      boldItalic: '/usr/share/fonts/truetype/liberation/LiberationSerif-BoldItalic.ttf',
      unicode: true,
    },
    {
      regular: '/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf',
      bold: '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf',
      italic: '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Italic.ttf',
      boldItalic: '/usr/share/fonts/truetype/dejavu/DejaVuSerif-BoldItalic.ttf',
      unicode: true,
    },
  ];

  for (const c of candidates) {
    if (fs.existsSync(c.regular) && fs.existsSync(c.bold)) {
      return c;
    }
  }
  return {
    regular: 'Times-Roman',
    bold: 'Times-Bold',
    italic: 'Times-Italic',
    boldItalic: 'Times-BoldItalic',
    unicode: false,
  };
}

function sanitizePdfText(text, unicodeFont) {
  const str = String(text ?? '');
  if (unicodeFont) return str;
  // Standard PDF Type1 fonts use WinAnsi (no ₱ or em-dash glyph support)
  return str.replace(/₱/g, 'PHP ').replace(/[—–]/g, '-');
}

function collectParagraphTextAndStyle(node, { defaultPts = 11, forceBold = false } = {}) {
  const inline = Array.isArray(node?.content) ? node.content : [];
  let fullText = '';
  let anyBold = forceBold;
  let anyItalic = false;
  let anyUnderline = false;
  let fontPts = defaultPts;

  for (const n of inline) {
    if (!n) continue;
    if (n.type === 'hardBreak') {
      fullText += '\n';
      continue;
    }
    if (n.type !== 'text') continue;
    fullText += n.text || '';
    for (const m of n.marks || []) {
      if (m.type === 'bold') anyBold = true;
      else if (m.type === 'italic') anyItalic = true;
      else if (m.type === 'underline') anyUnderline = true;
      else if (m.type === 'textStyle' && m.attrs?.fontSize) {
        fontPts = parsePoints(m.attrs.fontSize, defaultPts);
      }
    }
  }

  return {
    text: fullText,
    bold: anyBold,
    italic: anyItalic,
    underline: anyUnderline,
    fontPts,
    align: ['left', 'center', 'right', 'justify'].includes(node?.attrs?.textAlign) ? node.attrs.textAlign : 'left',
  };
}

async function exportReportToPdfBuffer({ title = 'Cash Flow Statement', docJson, pageSize = 'folio' }) {
  const bgBuffer = getTemplateBgBuffer();
  const fonts = resolvePdfFonts();
  const spec = resolvePageSpec(pageSize);
  const PAGE_W = spec.pdfWidth;
  const PAGE_H = spec.pdfHeight;
  const MARGIN_TOP = spec.pdfMarginTop;
  const MARGIN_BOTTOM = spec.pdfMarginBottom;
  const MARGIN_X = spec.pdfMarginX;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;
  const MAX_Y = PAGE_H - MARGIN_BOTTOM;

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: [PAGE_W, PAGE_H],
      margins: { top: MARGIN_TOP, bottom: MARGIN_BOTTOM, left: MARGIN_X, right: MARGIN_X },
      info: { Title: String(title || 'Cash Flow Statement'), Author: 'PondoSync JPCS Lipa' },
      autoFirstPage: true,
    });

    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const drawStationery = () => {
      doc.image(TEMPLATE_BG_PATH, 0, 0, { width: PAGE_W, height: PAGE_H });
    };

    const pickFont = (bold, italic) => {
      if (bold && italic) return fonts.boldItalic || fonts.bold;
      if (bold) return fonts.bold;
      if (italic) return fonts.italic || fonts.regular;
      return fonts.regular;
    };

    drawStationery();
    doc.on('pageAdded', () => {
      drawStationery();
      doc.y = MARGIN_TOP;
    });
    doc.y = MARGIN_TOP;

    const ensureSpace = (neededH) => {
      if (doc.y + neededH > MAX_Y) {
        doc.addPage();
      }
    };

    const blocks = Array.isArray(docJson?.content) ? docJson.content : [];
    for (const block of blocks) {
      if (!block) continue;

      if (block.type === 'paragraph' || block.type === 'heading') {
        const defaultPts = block.type === 'heading' ? (block.attrs?.level === 1 ? 14 : 12) : 11;
        const info = collectParagraphTextAndStyle(block, { defaultPts, forceBold: block.type === 'heading' });
        const clean = sanitizePdfText(info.text, fonts.unicode);
        doc.font(pickFont(info.bold, info.italic)).fontSize(info.fontPts).fillColor('#000000');

        if (!clean.trim()) {
          ensureSpace(10);
          doc.y += 8;
          continue;
        }
        const h = doc.heightOfString(clean, { width: CONTENT_W, align: info.align });
        ensureSpace(h + 4);
        doc.text(clean, MARGIN_X, doc.y, {
          width: CONTENT_W,
          align: info.align,
          underline: info.underline,
        });
        doc.y += 4;
      } else if (block.type === 'pageBreak') {
        doc.addPage();
      } else if (block.type === 'bulletList' || block.type === 'orderedList') {
        const items = Array.isArray(block.content) ? block.content : [];
        items.forEach((li, idx) => {
          const prefix = block.type === 'orderedList' ? `${idx + 1}. ` : '• ';
          for (const p of li.content || []) {
            if (p.type !== 'paragraph') continue;
            const info = collectParagraphTextAndStyle(p, { defaultPts: 11 });
            const clean = sanitizePdfText(prefix + info.text, fonts.unicode);
            doc.font(pickFont(info.bold, info.italic)).fontSize(info.fontPts).fillColor('#000000');
            const h = doc.heightOfString(clean, { width: CONTENT_W - 18 });
            ensureSpace(h + 3);
            doc.text(clean, MARGIN_X + 18, doc.y, { width: CONTENT_W - 18, align: info.align });
            doc.y += 2;
          }
        });
      } else if (block.type === 'table') {
        const isBorderless = block.attrs?.tableVariant === 'borderless';
        const rows = Array.isArray(block.content) ? block.content : [];
        const colCount = Math.max(1, (rows[0]?.content || []).length);
        let colWidths = Array.from({ length: colCount }, () => CONTENT_W / colCount);
        if (block.attrs?.colWidths) {
          const pcts = String(block.attrs.colWidths).split(',').map((s) => parseFloat(s.trim())).filter((n) => n > 0);
          if (pcts.length === colCount) {
            const sum = pcts.reduce((a, b) => a + b, 0);
            colWidths = pcts.map((p) => (p / sum) * CONTENT_W);
          }
        }

        const padX = isBorderless ? 4 : 6;
        const padY = isBorderless ? 3 : 4;

        for (const row of rows) {
          const cells = Array.isArray(row.content) ? row.content : [];
          // Measure row height first
          let rowHeight = 18;
          const cellRendered = cells.map((cell, cIdx) => {
            const w = colWidths[cIdx] || (CONTENT_W / colCount);
            const paras = (cell.content || []).map((p) => collectParagraphTextAndStyle(p, {
              defaultPts: 10,
              forceBold: cell.type === 'tableHeader',
            }));
            let totalH = padY * 2;
            for (const pr of paras) {
              const txt = sanitizePdfText(pr.text, fonts.unicode);
              doc.font(pickFont(pr.bold, pr.italic)).fontSize(pr.fontPts);
              totalH += txt.trim() ? doc.heightOfString(txt, { width: Math.max(20, w - padX * 2) }) + 2 : 10;
            }
            if (totalH > rowHeight) rowHeight = totalH;
            return { w, paras };
          });

          ensureSpace(rowHeight);
          const rowTop = doc.y;
          let curX = MARGIN_X;

          for (const cr of cellRendered) {
            if (!isBorderless) {
              doc.rect(curX, rowTop, cr.w, rowHeight).lineWidth(0.5).strokeColor('#000000').stroke();
            }
            let curY = rowTop + padY;
            for (const pr of cr.paras) {
              const txt = sanitizePdfText(pr.text, fonts.unicode);
              doc.font(pickFont(pr.bold, pr.italic)).fontSize(pr.fontPts).fillColor('#000000');
              if (txt.trim()) {
                doc.text(txt, curX + padX, curY, {
                  width: Math.max(20, cr.w - padX * 2),
                  align: pr.align,
                  underline: pr.underline,
                });
                curY += doc.heightOfString(txt, { width: Math.max(20, cr.w - padX * 2) }) + 2;
              } else {
                curY += 10;
              }
            }
            curX += cr.w;
          }

          doc.y = rowTop + rowHeight;
        }
        doc.y += 6;
      }
    }

    doc.end();
  });
}

module.exports = {
  exportReportToDocxBuffer,
  exportReportToPdfBuffer,
};
