import assert from 'node:assert/strict';
import test from 'node:test';
import {
  captionFromFileName,
  editorTextToParagraphs,
  extractCaptionFromPlaceholder,
  extractImageSourcesFromClipboardHtml,
  findImagePlaceholders,
  formatMarkdownDataImage,
  insertTokensAtCursor,
  isValidImageDataUrl,
  paragraphsToEditorState,
} from './proseImages';

const SAMPLE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('paragraphsToEditorState and editorTextToParagraphs roundtrip images cleanly with readable tokens', () => {
  const input = [
    'Eerste alinea over busstiptheid.',
    formatMarkdownDataImage('Figuur 1 — Structurele vertraging per buslijn', SAMPLE_PNG),
    'Tweede alinea met duiding.',
  ];

  const { editorText, images } = paragraphsToEditorState(input);
  assert.equal(images.length, 1);
  assert.equal(images[0].id, 1);
  assert.equal(images[0].caption, 'Figuur 1 — Structurele vertraging per buslijn');
  assert.ok(editorText.includes('[[AFBEELDING 1]]'));
  assert.ok(!editorText.includes('base64,'));

  const restored = editorTextToParagraphs(editorText, images);
  assert.deepEqual(restored, input);

  // Inline token mixed on same line still splits cleanly into its own paragraph
  const inlineRestored = editorTextToParagraphs(
    'Vooraf [[AFBEELDING 1]] Achteraf',
    images,
  );
  assert.deepEqual(inlineRestored, [
    'Vooraf',
    formatMarkdownDataImage('Figuur 1 — Structurele vertraging per buslijn', SAMPLE_PNG),
    'Achteraf',
  ]);
});

test('findImagePlaceholders and extractCaptionFromPlaceholder parse Gemini plan.md figure placeholders', () => {
  const paragraphs = [
    'Tussen de twee concessiehouders gaapt een scherp prestatieverschil.',
    '*[Plak hier Figuur 1 (`01_prestaties_per_lijn.png`) — Structurele vertraging per buslijn in Steenwijkerland (19 okt – 17 dec 2026).]*',
    'De vier zwaarst belaste probleemlijnen springen direct uit de tabel.',
    '*[Plak hier Figuur 6 (`06_overstapklif_en_spits.png`) — De overstap-klif (3–15 min gepland) en het werkdagverloop van gemiste aansluitingen op Station Steenwijk.]*',
  ];

  const placeholders = findImagePlaceholders(paragraphs);
  assert.equal(placeholders.length, 2);
  assert.equal(placeholders[0].paragraphIndex, 1);
  assert.equal(placeholders[0].fileNameHint, '01_prestaties_per_lijn.png');
  assert.equal(
    placeholders[0].suggestedCaption,
    'Figuur 1 — Structurele vertraging per buslijn in Steenwijkerland (19 okt – 17 dec 2026)',
  );
  assert.equal(placeholders[1].paragraphIndex, 3);
  assert.equal(placeholders[1].fileNameHint, '06_overstapklif_en_spits.png');
  assert.equal(
    placeholders[1].suggestedCaption,
    'Figuur 6 — De overstap-klif (3–15 min gepland) en het werkdagverloop van gemiste aansluitingen op Station Steenwijk',
  );

  const single = extractCaptionFromPlaceholder(
    '*[Plak hier Figuur 2 (02_spitsprofiel_heatmap.png) — Heatmap dag × uur.]*',
  );
  assert.equal(single.fileNameHint, '02_spitsprofiel_heatmap.png');
  assert.equal(single.caption, 'Figuur 2 — Heatmap dag × uur');
});

test('insertTokensAtCursor replaces placeholder paragraph when cursor is inside it and inherits caption', () => {
  const placeholder =
    '*[Plak hier Figuur 1 (`01_prestaties_per_lijn.png`) — Structurele vertraging per buslijn.]*';
  const text = `Alinea 1.\n\n${placeholder}\n\nAlinea 2.`;
  const cursorInsidePlaceholder = text.indexOf('Figuur 1') + 3;

  const { nextEditorText, replacedPlaceholderCaption } = insertTokensAtCursor(
    text,
    cursorInsidePlaceholder,
    cursorInsidePlaceholder,
    ['[[AFBEELDING 1]]'],
  );

  assert.equal(nextEditorText, 'Alinea 1.\n\n[[AFBEELDING 1]]\n\nAlinea 2.');
  assert.equal(
    replacedPlaceholderCaption,
    'Figuur 1 — Structurele vertraging per buslijn',
  );
});

test('extractImageSourcesFromClipboardHtml parses img elements from browser selection HTML', () => {
  const html = `<div><p>Grafiek:</p><img src="${SAMPLE_PNG}" alt="Stiptheid per lijn" /><img src="https://example.org/chart.png" alt="Spitsprofiel" /></div>`;
  const extracted = extractImageSourcesFromClipboardHtml(html);
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].src, SAMPLE_PNG);
  assert.equal(extracted[0].alt, 'Stiptheid per lijn');
  assert.equal(extracted[1].src, 'https://example.org/chart.png');
  assert.equal(extracted[1].alt, 'Spitsprofiel');
});

test('isValidImageDataUrl accepts raster formats and rejects SVG/script payloads', () => {
  assert.equal(isValidImageDataUrl(SAMPLE_PNG), true);
  assert.equal(isValidImageDataUrl('data:image/jpeg;base64,/9j/4AAQ'), true);
  assert.equal(isValidImageDataUrl('data:image/webp;base64,UklGR'), true);
  assert.equal(isValidImageDataUrl('data:image/svg+xml;base64,PHN2Zz4='), false);
  assert.equal(isValidImageDataUrl('javascript:alert(1)'), false);
  assert.equal(captionFromFileName('01_prestaties_per_lijn.png'), 'Prestaties per lijn');
});
