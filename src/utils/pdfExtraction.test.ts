import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeExtractedMarkdownIntoResearch,
  resolveImportMimeType,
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
