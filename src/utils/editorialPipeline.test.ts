import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBurstiness,
  extractBibliographyFromMarkdown,
  extractNumbersAndYears,
  findBlacklistMatches,
  mergePass1Chunks,
  normalizeTypography,
  parseInlineFormattingSegments,
  runWithConcurrency,
  splitMarkdownIntoChunks,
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

test('normalizeTypography repairs colon spacing and PDF word-join glitches without corrupting URLs', () => {
  const fixed = normalizeTypography(
    'Data:Juridisch en voldoetjuridisch om directte melden in deBlesse vanaf OQ4 2026 via https://example.org/openbaar:vervoer.',
  );
  assert.ok(fixed.includes('Data: Juridisch'));
  assert.ok(fixed.includes('voldoet juridisch'));
  assert.ok(fixed.includes('direct te'));
  assert.ok(fixed.includes('De Blesse'));
  assert.ok(fixed.includes('Q4 2026'));
  assert.ok(fixed.includes('https://example.org/openbaar:vervoer'));
});

test('extractBibliographyFromMarkdown ignores leaked pipe tables, rescues them to body, and stitches wrapped URL fragments like eer_vervoer', () => {
  const md = `# Dossier
## 4. Knoppen
Deel 1.

## Geciteerd werk
77. Stads- en streekvervoer in Drenthe. https://www.ovbureau.nl/stads-en-streekv

eer_vervoer
[Visuele statistiek/infographic uit pagina 1]
| Nr | Knop | Basis |
| :--- | :--- | :--- |
| 5 | Bestuurlijk overleg | Concessiewet |
78. Dienstregeling lijn 70. https://www.qbuzz.nl/lijn70
106. eer_vervoer`;

  const { bodyMarkdown, extractedBibliography } = stripBibliographyForLlmPass(md);
  assert.equal(extractedBibliography.length, 2);
  assert.ok(extractedBibliography[0].includes('https://www.ovbureau.nl/stads-en-streekveer_vervoer'));
  assert.ok(extractedBibliography[1].includes('Dienstregeling lijn 70'));
  assert.ok(bodyMarkdown.includes('| 5 | Bestuurlijk overleg | Concessiewet |'));
});

test('splitMarkdownIntoChunks carries active headings and mergePass1Chunks merges split section tables losslessly', () => {
  const longText = 'Alinea met analyse over Steenwijkerland.\n\n'.repeat(120);
  const md = [
    '## 4. De zeven harde knoppen',
    longText,
    '| Nr | Knop |',
    '| :--- | :--- |',
    '| 1 | Verordening |',
    '| 2 | Zienswijze |',
  ].join('\n');

  const chunks = splitMarkdownIntoChunks(md, 1500);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks[1].startsWith('## 4. De zeven harde knoppen'));

  const merged = mergePass1Chunks([
    {
      cover: {
        title: 'Intercitystatus Steenwijk',
        chapterLabel: 'Dossier',
        subtitle: '',
        author: 'Sammy van Andel',
        locationDate: '',
        website: 'Onafhankelijksteenwijkerland.nl',
      },
      introductionText: 'Inleiding.',
      lockedFacts: [{ factId: 'F001', claimWithExactNumbers: '2.994 reizigers', apaKey: 'APA-1' }],
      lockedQuotes: [],
      sections: [
        {
          number: '4',
          title: 'De zeven harde knoppen',
          partyManifestoQuote: '',
          exactRatioPercentage: null,
          ratioContext: '',
          factIds: ['F001'],
          quoteIds: [],
          rawText: 'Deel 1 tekst.',
          tables: [
            {
              caption: 'Zeven harde knoppen',
              headers: ['Nr', 'Knop'],
              rows: [
                ['1', 'Verordening'],
                ['4', 'Boetegeld-terugsluis (deel 1)'],
              ],
            },
          ],
        },
      ],
      conclusionText: '',
      bibliography: [],
    },
    {
      cover: {
        title: 'Intercitystatus Steenwijk',
        chapterLabel: 'Dossier',
        subtitle: '',
        author: 'Sammy van Andel',
        locationDate: '',
        website: 'Onafhankelijksteenwijkerland.nl',
      },
      introductionText: '',
      lockedFacts: [],
      lockedQuotes: [],
      sections: [
        {
          number: '4',
          title: 'De zeven harde knoppen',
          partyManifestoQuote: '',
          exactRatioPercentage: null,
          ratioContext: '',
          factIds: ['F002'],
          quoteIds: [],
          rawText: 'Vervolgtekst knoppen 5-7.',
          tables: [
            {
              caption: 'Zeven harde knoppen (vervolg)',
              headers: ['Nr', 'Knop'],
              rows: [
                ['4', 'Boetegeld-terugsluis (deel 1)'],
                ['5', 'Bestuurlijk overleg'],
                ['7', 'Lobby'],
              ],
            },
          ],
        },
      ],
      conclusionText: 'Slotconclusie.',
      bibliography: [],
    },
  ]);

  assert.equal(merged.sections.length, 1);
  assert.ok(merged.sections[0].rawText.includes('Deel 1 tekst.'));
  assert.ok(merged.sections[0].rawText.includes('Vervolgtekst knoppen 5-7.'));
  assert.equal(merged.sections[0].tables.length, 1);
  assert.equal(merged.sections[0].tables[0].rows.length, 4);
  assert.equal(merged.conclusionText, 'Slotconclusie.');
});

test('normalizeTypography strips leaked Pass-1 IDs (Q005)/(F006), repairs comma spacing and OCR word joins without touching decimals or URLs', () => {
  const input =
    'De partij won 21,8% (Q005) op grond van de Kieswet),Juridische kaders (F006, F007) en directte toepassing offractienaam Metingang 2026 via https://example.org/a,b.';
  const out = normalizeTypography(input);

  assert.ok(!out.includes('(Q005)'));
  assert.ok(!out.includes('(F006'));
  assert.ok(out.includes('21,8%'));
  assert.ok(out.includes('Kieswet), Juridische kaders'));
  assert.ok(out.includes('direct te toepassing of fractienaam Met ingang 2026'));
  assert.ok(out.includes('https://example.org/a,b'));
});
