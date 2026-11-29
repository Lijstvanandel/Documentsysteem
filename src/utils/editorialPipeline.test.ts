import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBurstiness,
  extractBibliographyFromMarkdown,
  extractNumbersAndYears,
  findBlacklistMatches,
  normalizeTypography,
  parseInlineFormattingSegments,
  runWithConcurrency,
  stripBibliographyForLlmPass,
  verifyReportIntegrity,
  withTimeout,
} from './editorialPipeline';
import { normalizeReportData } from './reportHelpers';

test('normalizeTypography converts straight quotes and double hyphens cleanly', () => {
  assert.equal(
    normalizeTypography('De raad zegt "ja" op alinea\'s -- met gevolgen.'),
    'De raad zegt “ja” op alinea’s – met gevolgen.',
  );
});

test('findBlacklistMatches detects prohibited Dutch AI clichés', () => {
  const hits = findBlacklistMatches(
    'Bovendien is dit een stap in de goede richting. Het is cruciaal voor de kern.',
  );
  assert.ok(hits.includes('bovendien'));
  assert.ok(hits.includes('een stap in de goede richting'));
  assert.ok(hits.includes('cruciaal'));
  assert.equal(findBlacklistMatches('De lasten stijgen met 4,2% sinds 2024.').length, 0);
});

test('checkBurstiness flags 5 consecutive uniform sentences and passes varied cadence', () => {
  const uniform =
    'Dit beleid kost veel geld vandaag. De gemeente betaalt een hoge prijs. Alle dorpen merken dit direct weer. Elke bewoner voelt deze stijging meteen. De raad beslist hierover volgende week.';
  assert.equal(checkBurstiness(uniform).warning, true);

  const varied =
    'De lasten stijgen snel. Waar de gemeentelijke ramingen uitgaan van stabilisatie vanaf 2026, laten regiocijfers een toename van 4,2% zien. Dat wringt. In de praktijk drukt het tekort direct op de investeringsruimte voor dorpskernen.';
  assert.equal(checkBurstiness(varied).warning, false);
});

test('extractNumbersAndYears and verifyReportIntegrity catch missing source numbers', () => {
  const raw = 'In 2024 werd 1,8 miljoen vrijgemaakt met 83% steun van 24 zetels.';
  const nums = extractNumbersAndYears(raw);
  assert.ok(nums.includes('2024'));
  assert.ok(nums.includes('83%'));

  const incompleteReport = normalizeReportData({
    introduction: { title: 'Inleiding', subtitle: '', paragraphs: ['In 2024 werd geld vrijgemaakt.'] },
    items: [],
    conclusion: { title: 'Conclusie', paragraphs: [] },
    bibliography: [],
  });

  const result = verifyReportIntegrity(raw, incompleteReport);
  assert.ok(result.missingNumbers.includes('83%'));
  assert.ok(result.missingNumbers.includes('24'));
});

test('parseInlineFormattingSegments parses *italic* and **bold** without breaking math or URLs', () => {
  const segs = parseInlineFormattingSegments(
    'Het boek *Sint Nikolaas en zijn knecht* en **kerncijfer** met 2*3*4 en https://example.com/*a*.',
  );
  assert.deepEqual(segs, [
    { type: 'text', value: 'Het boek ' },
    { type: 'italic', value: 'Sint Nikolaas en zijn knecht' },
    { type: 'text', value: ' en ' },
    { type: 'bold', value: 'kerncijfer' },
    { type: 'text', value: ' met 2*3*4 en https://example.com/*a*.' },
  ]);
});

test('extractBibliographyFromMarkdown preserves all numbered sources and joins wrapped URLs', () => {
  const markdown = `# Onderzoek
Inleiding met verwijzing naar Literatuurlijst later.

## 1. Analyse
Tekst.

Geciteerd werk
1. Ipsos I&O. (2024). Draagvlakonderzoek Sinterklaasintocht, geraadpleegd op
https://www.ipsos.com/nl-nl/onderzoek/
sinterklaas-2024
Pagina 20 van 22
2. Binnenlands Bestuur. (2023). Gemeenteraad en intocht. https://www.binnenlandsbestuur.nl/artikel
3. Schenkman, J. (1850). *Sint Nikolaas en zijn knecht*. Amsterdam.`;

  const refs = extractBibliographyFromMarkdown(markdown);
  assert.equal(refs.length, 3);
  assert.ok(refs[0].includes('https://www.ipsos.com/nl-nl/onderzoek/sinterklaas-2024'));
  assert.ok(refs[1].includes('https://www.binnenlandsbestuur.nl/artikel'));
  assert.ok(refs[2].includes('*Sint Nikolaas en zijn knecht*'));
});

test('stripBibliographyForLlmPass removes trailing reference wall while preserving extracted entries', () => {
  const entries = Array.from({ length: 150 }, (_, i) => `${i + 1}. Bron ${i + 1} https://example.org/${i + 1}`);
  const markdown = `# Rapport\n\n## 1. Kern\nBelangrijke tekst.\n\n## Geciteerd werk\n${entries.join('\n')}`;
  const { bodyMarkdown, extractedBibliography } = stripBibliographyForLlmPass(markdown);

  assert.equal(extractedBibliography.length, 150);
  assert.ok(!bodyMarkdown.includes('https://example.org/150'));
  assert.ok(bodyMarkdown.includes('Belangrijke tekst.'));
  assert.ok(bodyMarkdown.includes('150 bronnen'));
});

test('runWithConcurrency limits active workers and preserves item ordering', async () => {
  let active = 0;
  let peak = 0;
  const delays = [40, 10, 30, 5, 25];

  const output = await runWithConcurrency(delays, 2, async (ms, idx) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, ms));
    active -= 1;
    return `item-${idx}`;
  });

  assert.ok(peak <= 2);
  assert.deepEqual(output, ['item-0', 'item-1', 'item-2', 'item-3', 'item-4']);
});

test('withTimeout rejects stalled operations cleanly and passes fast ones', async () => {
  const fast = await withTimeout(async () => 'ok', 200, 'Te laat');
  assert.equal(fast, 'ok');

  await assert.rejects(
    () =>
      withTimeout(
        (signal) =>
          new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(new Error('Aborted')));
          }),
        20,
        'Time-out bereikt',
      ),
    /Time-out bereikt/,
  );
});

