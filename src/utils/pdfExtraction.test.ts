import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import {
  computePdfPageRanges,
  DEFAULT_PDF_PAGES_PER_BATCH,
  mergeExtractedMarkdownIntoResearch,
  resolveImportMimeType,
  stitchExtractedPdfChunks,
  stripOuterMarkdownFence,
} from './pdfExtraction.ts';

test('resolveImportMimeType recognizes declared MIME types and falls back to file extensions', () => {
  assert.equal(resolveImportMimeType('rapport.pdf', 'application/pdf'), 'application/pdf');
  assert.equal(resolveImportMimeType('rapport.PDF', ''), 'application/pdf');
  assert.equal(resolveImportMimeType('grafiek.png', 'application/octet-stream'), 'image/png');
  assert.equal(resolveImportMimeType('tabel.jpg', ''), 'image/jpeg');
  assert.equal(resolveImportMimeType('notes.txt', 'text/plain'), null);
});

test('stripOuterMarkdownFence unwraps markdown fenced output without touching inner code/tables', () => {
  const wrapped = '```markdown\n# Titel\n\n| A | B |\n| :--- | :--- |\n| 1 | 2 |\n```';
  assert.equal(stripOuterMarkdownFence(wrapped), '# Titel\n\n| A | B |\n| :--- | :--- |\n| 1 | 2 |');
  assert.equal(stripOuterMarkdownFence('# Direct Markdown'), '# Direct Markdown');
});

test('mergeExtractedMarkdownIntoResearch replaces empty or demo text and appends to user text', () => {
  const demo = '# Demo tekst';
  const extracted = '## 1. Kerncijfers\n\n| Variant | Kosten |\n| :--- | :--- |\n| A | € 8.050 |';

  assert.equal(
    mergeExtractedMarkdownIntoResearch('', extracted, demo, 'lobby.pdf'),
    extracted,
  );
  assert.equal(
    mergeExtractedMarkdownIntoResearch(demo, extracted, demo, 'lobby.pdf'),
    extracted,
  );

  const combined = mergeExtractedMarkdownIntoResearch(
    '## Bestaande analyse\nTekst.',
    extracted,
    demo,
    'lobby.pdf',
  );
  assert.ok(combined.includes('## Bestaande analyse'));
  assert.ok(combined.includes('<!-- Bronbijlage: lobby.pdf -->'));
  assert.ok(combined.includes('| A | € 8.050 |'));
});

test('computePdfPageRanges splits 45-page PDF into clean 8-page inclusive batches', () => {
  assert.deepEqual(computePdfPageRanges(0, 8), []);
  assert.deepEqual(computePdfPageRanges(45, 8), [
    { startPage: 1, endPage: 8 },
    { startPage: 9, endPage: 16 },
    { startPage: 17, endPage: 24 },
    { startPage: 25, endPage: 32 },
    { startPage: 33, endPage: 40 },
    { startPage: 41, endPage: 45 },
  ]);
});

test('stitchExtractedPdfChunks sorts chunks, deduplicates cover H1 and merges multi-chunk bibliography headers', () => {
  const stitched = stitchExtractedPdfChunks([
    {
      startPage: 41,
      endPage: 45,
      markdown: '## Literatuurlijst\n4. Bron vier https://example.org/4\n5. Bron vijf https://example.org/5',
    },
    {
      startPage: 1,
      endPage: 8,
      markdown: '# Intercitystatus Steenwijk\n\n## 1. Analyse\nTekst deel 1.',
    },
    {
      startPage: 33,
      endPage: 40,
      markdown: '# Intercitystatus Steenwijk\n\n## 4. Slotafweging\nSlot.\n\n## Literatuurlijst\n1. Bron een\n2. Bron twee\n3. Bron drie',
    },
  ]);

  assert.equal(stitched.match(/^# Intercitystatus Steenwijk$/gm)?.length, 1);
  assert.equal(stitched.match(/^## Literatuurlijst$/gm)?.length, 1);
  assert.ok(stitched.includes('1. Bron een'));
  assert.ok(stitched.includes('5. Bron vijf https://example.org/5'));
});

test('pdf-lib splits the attached 45-page Intercitystatus PDF cleanly into 6 sub-PDF batches', async () => {
  const pdfPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/Intercitystatus_Steenwijk_en_Gemeentelijke_Instrumenten_423e9517.pdf',
  );
  const pdfBytes = await fs.readFile(pdfPath);
  const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  assert.equal(totalPages, 45);

  const ranges = computePdfPageRanges(totalPages, 8);
  assert.equal(ranges.length, 6);

  // Verify the first and last chunks copy cleanly into standalone valid sub-PDFs
  for (const range of [ranges[0], ranges[ranges.length - 1]]) {
    const subDoc = await PDFDocument.create();
    const indices: number[] = [];
    for (let p = range.startPage; p <= range.endPage; p++) indices.push(p - 1);
    const copied = await subDoc.copyPages(srcDoc, indices);
    for (const page of copied) subDoc.addPage(page);
    const saved = await subDoc.save();
    const reloaded = await PDFDocument.load(saved);
    assert.equal(reloaded.getPageCount(), range.endPage - range.startPage + 1);
  }
});

test('stitchExtractedPdfChunks seamlessly stitches split multi-page Markdown tables across chunk boundaries', () => {
  const stitched = stitchExtractedPdfChunks([
    {
      startPage: 25,
      endPage: 32,
      markdown: [
        '## 4. Strategische inzet: de zeven harde knoppen',
        '',
        '| Nr | Knop | Juridische basis |',
        '| :--- | :--- | :--- |',
        '| 1 | Verordening | Wp2000 |',
        '| 4 | Boetegeld-terugsluis | Wp2000 (deel 1) |',
      ].join('\n'),
    },
    {
      startPage: 33,
      endPage: 40,
      markdown: [
        '[Visuele statistiek/infographic uit pagina 33]',
        '| Nr | Knop | Juridische basis |',
        '| :--- | :--- | :--- |',
        '| 5 | Bestuurlijk overleg | Concessiewet |',
        '| 7 | Bovenregionale lobby | Rijksoverheid |',
      ].join('\n'),
    },
  ]);

  // Header should appear once and rows 1..7 remain inside one continuous table without blank lines
  assert.equal(stitched.match(/\| Nr \| Knop \| Juridische basis \|/g)?.length, 1);
  assert.ok(stitched.includes('| 4 | Boetegeld-terugsluis | Wp2000 (deel 1) |\n| 5 | Bestuurlijk overleg | Concessiewet |'));
  assert.ok(!stitched.includes('[Visuele statistiek/infographic uit pagina 33]'));
});

test('computePdfPageRanges defaults to 4 pages per batch and splits 50-page Vliegradar PDF into 13 valid sub-PDFs', async () => {
  assert.equal(DEFAULT_PDF_PAGES_PER_BATCH, 4);
  const pdfPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/Vliegradar_Steenwijkerland_Technische_Blauwdruk_e4816224.pdf',
  );
  const pdfBytes = await fs.readFile(pdfPath);
  const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  assert.equal(totalPages, 50);

  const ranges = computePdfPageRanges(totalPages);
  assert.equal(ranges.length, 13);
  assert.deepEqual(ranges[0], { startPage: 1, endPage: 4 });
  assert.deepEqual(ranges[12], { startPage: 49, endPage: 50 });

  for (const range of [ranges[0], ranges[3], ranges[12]]) {
    const subDoc = await PDFDocument.create();
    const indices: number[] = [];
    for (let p = range.startPage; p <= range.endPage; p++) indices.push(p - 1);
    const copied = await subDoc.copyPages(srcDoc, indices);
    for (const page of copied) subDoc.addPage(page);
    const saved = await subDoc.save();
    const reloaded = await PDFDocument.load(saved);
    assert.equal(reloaded.getPageCount(), range.endPage - range.startPage + 1);
  }
});

test('stitchExtractedPdfChunks preserves # headings inside fenced code blocks across chunks', () => {
  const stitched = stitchExtractedPdfChunks([
    {
      startPage: 1,
      endPage: 4,
      markdown: '# Technische Blauwdruk\n\n## 1. Architectuur\nTekst.',
    },
    {
      startPage: 5,
      endPage: 8,
      markdown: '```markdown\n# Technische Blauwdruk\n## Master Prompt\n```\n\n## 2. Database\nSQL schema.',
    },
  ]);

  assert.equal(stitched.match(/^# Technische Blauwdruk$/gm)?.length, 2);
  assert.ok(stitched.includes('## Master Prompt'));
  assert.ok(stitched.includes('## 2. Database'));
});

test('stitchExtractedPdfChunks heals mid-bullet sentence splits across page batch boundaries and strips leading page number', () => {
  const stitched = stitchExtractedPdfChunks([
    {
      startPage: 1,
      endPage: 4,
      markdown: [
        '## 1. Kernstandpunt',
        '',
        '- **Integrale aanpak:** Gemeenten dienen achter',
      ].join('\n'),
    },
    {
      startPage: 5,
      endPage: 8,
      markdown: [
        '5',
        'de eigen voordeur op te zoeken om knelpunten vroeg op te sporen.',
        '',
        '- **Volgend punt:** Heldere kaders.',
      ].join('\n'),
    },
  ]);

  assert.ok(
    stitched.includes(
      '- **Integrale aanpak:** Gemeenten dienen achter de eigen voordeur op te zoeken om knelpunten vroeg op te sporen.',
    ),
  );
  assert.ok(!stitched.includes('\n5\n'));
  assert.ok(stitched.includes('- **Volgend punt:** Heldere kaders.'));
});
