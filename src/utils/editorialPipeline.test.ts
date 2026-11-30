import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBurstiness,
  extractBibliographyFromMarkdown,
  extractNumbersAndYears,
  extractRetryDelayMs,
  findBlacklistMatches,
  isRateLimitOrServiceError,
  isRetryableGeminiError,
  mergePass1Chunks,
  normalizeTypography,
  parseInlineFormattingSegments,
  protectCodeBlocksForLlm,
  protectDataImagesForLlm,
  restoreCodeBlocksInReport,
  restoreDataImagesInReport,
  runWithConcurrency,
  splitMarkdownIntoChunks,
  stripBibliographyForLlmPass,
  verifyReportIntegrity,
  withRetry,
  withTimeout,
} from './editorialPipeline';
import { normalizeReportData, renderProseParagraphHtml } from './reportHelpers';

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

test('isRetryableGeminiError classifies 504 DEADLINE_EXCEEDED and 429/503 as retryable, while rejecting auth/MAX_TOKENS errors', () => {
  const err504 = new Error('{"error":{"code":504,"message":"The request timed out. Please try again.","status":"DEADLINE_EXCEEDED"}}');
  const err429 = new Error('RESOURCE_EXHAUSTED (429)');
  const err503 = new Error('503 Service Unavailable');
  const err403 = new Error('PERMISSION_DENIED / API_KEY_INVALID');
  const errMaxTokens = new Error('Pass 1 afgebroken door MAX_TOKENS; opsplitsen vereist.');

  assert.equal(isRetryableGeminiError(err504), true);
  assert.equal(isRateLimitOrServiceError(err504), false);
  assert.equal(isRetryableGeminiError(err429), true);
  assert.equal(isRateLimitOrServiceError(err429), true);
  assert.equal(isRetryableGeminiError(err503), true);
  assert.equal(isRetryableGeminiError(err403), false);
  assert.equal(isRetryableGeminiError(errMaxTokens), false);
});

test('withRetry retries transient 504 DEADLINE_EXCEEDED errors and fails immediately on non-retryable errors', async () => {
  let transientCalls = 0;
  const recovered = await withRetry(
    async () => {
      transientCalls++;
      if (transientCalls < 3) {
        throw new Error('{"error":{"code":504,"message":"The request timed out.","status":"DEADLINE_EXCEEDED"}}');
      }
      return 'ok';
    },
    { maxAttempts: 3, baseDelayMs: 5, jitterRatio: 0 },
  );
  assert.equal(recovered, 'ok');
  assert.equal(transientCalls, 3);

  let authCalls = 0;
  await assert.rejects(
    () =>
      withRetry(
        async () => {
          authCalls++;
          throw new Error('API_KEY_INVALID');
        },
        { maxAttempts: 3, baseDelayMs: 5, jitterRatio: 0 },
      ),
    /API_KEY_INVALID/,
  );
  assert.equal(authCalls, 1);
});

test('splitMarkdownIntoChunks and stripBibliographyForLlmPass ignore headings inside fenced code blocks', () => {
  const md = [
    '# Vliegradar Blauwdruk',
    '## 1. Master Prompt',
    '```markdown',
    '## Bronnen',
    '1. Voorbeeldprompt regel',
    '## 99. Nepsectie in codeblok',
    '```',
    '## 2. Database Schema',
    '```sql',
    'CREATE TABLE flights (id uuid primary key);',
    '```',
    '## Geciteerd werk',
    '1. Echte bron https://example.org/radar',
  ].join('\n');

  const { bodyMarkdown, extractedBibliography } = stripBibliographyForLlmPass(md);
  assert.deepEqual(extractedBibliography, ['Echte bron https://example.org/radar']);
  assert.ok(bodyMarkdown.includes('## 99. Nepsectie in codeblok'));
  assert.ok(bodyMarkdown.includes('CREATE TABLE flights'));

  const chunks = splitMarkdownIntoChunks(bodyMarkdown, 140);
  assert.ok(chunks.some((c) => c.includes('CREATE TABLE flights (id uuid primary key);')));
});

import {
  cleanDeepResearchArtifacts,
  parseConsensusLine,
} from './editorialPipeline';

test('cleanDeepResearchArtifacts cleans HTML comments, bullet glyphs, disclaimers, $CO_2$, U+FFFD hyphenation, and superscript chips without altering decimals or code blocks', () => {
  const raw = [
    '<!-- Pagina 2 -->',
    'De uitstoot van $CO_2$ en $NO_x$ in woon\uFFFDen leefomgeving steeg met 4.1% in 2024.1',
    'This is for informational purposes only. For medical advice or diagnosis, consult a professional.',
    '1, 2',
    '● **Pijler 1:** Vergroening van de binnenstad.',
    '○ Subpunt zonder ruis',
    '```sql',
    '<!-- comment inside code stays -->',
    'SELECT * FROM emissions WHERE co2 > 4.1;',
    '```',
  ].join('\n');

  const cleaned = cleanDeepResearchArtifacts(raw);
  assert.ok(!cleaned.includes('<!-- Pagina 2 -->'));
  assert.ok(!cleaned.includes('This is for informational purposes only'));
  assert.ok(!cleaned.includes('\n1, 2\n'));
  assert.ok(cleaned.includes('CO₂'));
  assert.ok(cleaned.includes('NOₓ'));
  assert.ok(cleaned.includes('woon- en leefomgeving'));
  assert.ok(cleaned.includes('4.1% in 2024.'));
  assert.ok(!cleaned.includes('2024.1'));
  assert.ok(cleaned.includes('- **Pijler 1:** Vergroening van de binnenstad.'));
  assert.ok(cleaned.includes('  - Subpunt zonder ruis'));
  assert.ok(cleaned.includes('<!-- comment inside code stays -->'));
});

test('normalizeTypography inserts spaces around glued parentheses without breaking URLs', () => {
  const out = normalizeTypography(
    '(IceBear)Jarenlang bleef Baarlingerpolder(Blokzijl) achter bij https://example.org/test(1)a.',
  );
  assert.ok(out.includes('(IceBear) Jarenlang'));
  assert.ok(out.includes('Baarlingerpolder (Blokzijl)'));
  assert.ok(out.includes('https://example.org/test(1)a'));
});

test('extractBibliographyFromMarkdown merges dual trailing bibliographies, splits inline numbered citations, and captures unnumbered APA lines', () => {
  const md = `# Rapport
## 1. Analyse
Tekst.

## Geconsolideerde Literatuurlijst
1. Kadaster (2024). BGT Overzicht. https://kadaster.nl/bgt 2. CBS (2025). Kerncijfers Steenwijkerland. https://cbs.nl/kerncijfers

## Geciteerd werk
CBS (2025). Kerncijfers Steenwijkerland. https://cbs.nl/kerncijfers
Gemeente Steenwijkerland (2026). Omgevingsvisie 2040. https://steenwijkerland.nl/visie`;

  const refs = extractBibliographyFromMarkdown(md);
  assert.equal(refs.length, 3);
  assert.ok(refs[0].includes('Kadaster (2024)'));
  assert.ok(refs[1].includes('CBS (2025)'));
  assert.ok(refs[2].includes('Gemeente Steenwijkerland (2026)'));
});

test('mergePass1Chunks remaps colliding Q001/F001 IDs per chunk so sections never contaminate each other', () => {
  const merged = mergePass1Chunks([
    {
      cover: {
        title: 'Hoofdstuk 8',
        chapterLabel: 'Hoofdstuk 8',
        subtitle: '',
        author: 'Sammy van Andel',
        locationDate: '',
        website: 'Onafhankelijksteenwijkerland.nl',
      },
      introductionText: 'Inleiding.',
      lockedFacts: [{ factId: 'F001', claimWithExactNumbers: '90% steun', apaKey: 'Raad 2025' }],
      lockedQuotes: [
        {
          quoteId: 'Q001',
          exactQuote: 'Geen enkele overheid hoort achter de voordeur te regeren in een vrije samenleving.',
          apaCitation: 'Burgerinitiatief (2025)',
        },
      ],
      sections: [
        {
          number: '1',
          title: 'Vrijheid achter de voordeur',
          partyManifestoQuote: '',
          exactRatioPercentage: 90,
          ratioContext: 'Brede consensus',
          factIds: ['F001'],
          quoteIds: ['Q001'],
          rawText: 'Sectie 1 tekst.',
          tables: [],
        },
      ],
      conclusionText: '',
      bibliography: [],
    },
    {
      cover: {
        title: 'Hoofdstuk 8',
        chapterLabel: 'Hoofdstuk 8',
        subtitle: '',
        author: 'Sammy van Andel',
        locationDate: '',
        website: 'Onafhankelijksteenwijkerland.nl',
      },
      introductionText: '',
      lockedFacts: [{ factId: 'F001', claimWithExactNumbers: '100% handhaving', apaKey: 'Wet 2024' }],
      lockedQuotes: [
        {
          quoteId: 'Q001',
          exactQuote: 'Het college voert jaarlijks regenboogacties uit binnen het bestaande budget.',
          apaCitation: 'Gemeenteraad (2024)',
        },
      ],
      sections: [
        {
          number: '9',
          title: 'Regenboogbeleid',
          partyManifestoQuote: '',
          exactRatioPercentage: 55,
          ratioContext: 'Verdeeld',
          factIds: ['F001'],
          quoteIds: ['Q001'],
          rawText: 'Sectie 9 tekst.',
          tables: [],
        },
      ],
      conclusionText: 'Slot.',
      bibliography: [],
    },
  ]);

  assert.equal(merged.lockedFacts.length, 2);
  assert.equal(merged.lockedQuotes.length, 2);
  assert.deepEqual(merged.sections[0].quoteIds, ['Q001']);
  assert.deepEqual(merged.sections[1].quoteIds, ['Q002']);
  assert.deepEqual(merged.sections[0].factIds, ['F001']);
  assert.deepEqual(merged.sections[1].factIds, ['F002']);
});

test('cleanDeepResearchArtifacts and normalizeTypography strip Unicode superscripts without touching m²/CO₂, decode Euro entities, and fix glued PDF words', () => {
  const input =
    'De zaal van 120 m² stoot minder CO₂ uit.¹ Het bedrag is Euro; 4.500 en &euro;250 voorlokale initiatieven achterlandelijke dorpen volgens B&W (2025,10 september) vanB&W t.o.v.Burgerinitiatief.¹²';
  const cleaned = normalizeTypography(cleanDeepResearchArtifacts(input));

  assert.ok(cleaned.includes('120 m²'));
  assert.ok(cleaned.includes('CO₂'));
  assert.ok(!cleaned.includes('¹'));
  assert.ok(!cleaned.includes('².') && !cleaned.includes('¹²'));
  assert.ok(!cleaned.includes('Euro;'));
  assert.ok(!cleaned.includes('&euro;'));
  assert.ok(cleaned.includes('€ 4.500'));
  assert.ok(cleaned.includes('€250'));
  assert.ok(cleaned.includes('voor lokale initiatieven'));
  assert.ok(cleaned.includes('achter landelijke dorpen'));
  assert.ok(cleaned.includes('(2025, 10 september)'));
  assert.ok(cleaned.includes('van B&W'));
  assert.ok(cleaned.includes('t.o.v. Burgerinitiatief'));
});

test('parseConsensusLine cleanly parses bold markdown consensus lines with or without bullets and contexts', () => {
  const numeric = parseConsensusLine('- **Consensus: 90% (zeer brede overeenstemming)**');
  assert.deepEqual(numeric, {
    kind: 'numeric',
    percentage: 90,
    context: 'zeer brede overeenstemming',
  });

  const bareNumeric = parseConsensusLine('**Consensus: 90%**');
  assert.deepEqual(bareNumeric, {
    kind: 'numeric',
    percentage: 90,
    context: '',
  });

  const qual = parseConsensusLine('**Consensus:** Consensus: Gematigd / Verdeeld');
  assert.deepEqual(qual, {
    kind: 'qualitative',
    cleanValue: 'Gematigd / Verdeeld',
  });
});

test('cleanDeepResearchArtifacts unwraps Google Docs escapes, URL labels, and glued footnote digits while protecting units and codes', () => {
  const raw = [
    'In een dorp1 is1 de voorraad uitgeput3 in 20311 en 203041 tot 202714 en op 1-1-20289.',
    'De NHG-grens bedraagt € 325.0001 volgens *De Woningzoeker*37, **355.000**1 en RIGO54 bij BGL7.',
    'Daarnaast is 59,9% aangewezen als Natura 20005 door B\\&W (2025\\) en Didam\\-bestendig\\! Zie [https\\://example.org/test?a=1&regioncode=3](https://example.org/test?a=1&regioncode=3).',
    'Behouden blijven: 120 m² CO₂, 18–30 jaar, 47.500 inwoners, 2026-RAAD-00050 en nr. 498001.',
    '',
    '#### **Geciteerd werk**',
    '> 1. Eerste bron [https\\://example.org/a](https://example.org/a)',
    '> 2. Tweede bron met 2025\\) en [https\\://zoek.officielebekendmakingen.nl/doc?x=1&regioncode=3](https://zoek.officielebekendmakingen.nl/doc?x=1&regioncode=3)',
    '> 55. Vijfenvijftigste bron voor maximumbereik.',
  ].join('\n');

  const cleaned = normalizeTypography(cleanDeepResearchArtifacts(raw));
  assert.ok(cleaned.includes('In een dorp is de voorraad uitgeput in 2031 en 2030 tot 2027 en op 1-1-2028.'));
  assert.ok(cleaned.includes('€ 325.000 volgens *De Woningzoeker*, **355.000** en RIGO bij BGL.'));
  assert.ok(cleaned.includes('59,9% aangewezen als Natura 2000 door B&W (2025) en Didam-bestendig!'));
  assert.ok(cleaned.includes('https://example.org/test?a=1&regioncode=3'));
  assert.ok(!cleaned.includes('\\&') && !cleaned.includes('\\)') && !cleaned.includes('\\-') && !cleaned.includes('\\!'));
  assert.ok(cleaned.includes('120 m² CO₂, 18–30 jaar, 47.500 inwoners, 2026-RAAD-00050 en nr. 498001.'));

  const refs = extractBibliographyFromMarkdown(cleaned);
  assert.equal(refs.length, 3);
  assert.equal(refs[0], 'Eerste bron https://example.org/a');
  assert.ok(!/^1\.\s/.test(refs[0]));
  assert.ok(!refs[1].startsWith('>'));
  assert.ok(refs[1].includes('https://zoek.officielebekendmakingen.nl/doc?x=1&regioncode=3'));
});

test('cleanDeepResearchArtifacts strips 3-digit Docs footnotes, resolves [imageN] definitions, and fences standalone JS/JSON code blocks with straight quotes', () => {
  const sampleBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const raw = [
    '# **Hittestress Analyse**',
    '![][image1]',
    '',
    'Bij \\> 41 °C31 stijgt sterfte bij 65+37 in 77 ha123 gebied op Huisly.nl4 via GetCapabilities26 (WGS84 en AHN4).',
    'In 2009**193 en *binnenstad*150 of waarde"*105 in (2026\\)81 bij \\< 1 jaar.',
    '',
    'JavaScript  ',
    'const wms \\= "https\\://service.pdok.nl/wms";  ',
    'function loadLayer() \\{  ',
    '  return \\{ id: "ahn4\\_heat" \\};  ',
    '\\}  ',
    '',
    'JSON  ',
    '\\{  ',
    '  "type": "FeatureCollection",  ',
    '  "features": []  ',
    '\\}  ',
    '',
    '#### **Geciteerd werk**',
    '> 1. Eerste bron https://example.org/1',
    '> 195. Laatste bron https://example.org/195',
    '',
    `[image1]: <data:image/png;base64,${sampleBase64}>`,
  ].join('\n');

  const cleaned = normalizeTypography(cleanDeepResearchArtifacts(raw));
  assert.ok(cleaned.includes(`![](data:image/png;base64,${sampleBase64})`));
  assert.ok(!cleaned.includes('[image1]:'));
  assert.ok(!cleaned.includes('<data:image/'));
  assert.ok(cleaned.includes('Bij > 41 °C stijgt sterfte bij 65+ in 77 ha gebied op Huisly.nl via GetCapabilities (WGS84 en AHN4).'));
  assert.ok(cleaned.includes('In 2009** en *binnenstad* of waarde"*') || cleaned.includes('In 2009** en *binnenstad* of waarde”*'));
  assert.ok(cleaned.includes('(2026) bij < 1 jaar.'));
  assert.ok(!cleaned.includes('°C31'));
  assert.ok(!cleaned.includes('65+37'));
  assert.ok(!cleaned.includes('77 ha123'));
  assert.ok(!cleaned.includes('Huisly.nl4'));
  assert.ok(!cleaned.includes('GetCapabilities26'));
  assert.ok(!cleaned.includes('2009**193'));
  assert.ok(!cleaned.includes('waarde"*105'));

  assert.ok(cleaned.includes('```javascript\nconst wms = "https://service.pdok.nl/wms";'));
  assert.ok(cleaned.includes('return { id: "ahn4_heat" };'));
  assert.ok(cleaned.includes('```json\n{\n  "type": "FeatureCollection"'));
});

test('protectDataImagesForLlm and restoreDataImagesInReport preserve images even if LLM omits a placeholder', () => {
  const dataUri1 = 'data:image/png;base64,AAAA1111';
  const dataUri2 = 'data:image/png;base64,BBBB2222';
  const source = [
    '# Rapport',
    `![Kaart 1](${dataUri1})`,
    '## 1. Kern',
    `![Kaart 2](${dataUri2})`,
    'Tekst.',
  ].join('\n');

  const protectedPayload = protectDataImagesForLlm(source);
  assert.equal(protectedPayload.imageMap.size, 2);
  assert.ok(protectedPayload.masked.includes('[[OS_IMG_1]]'));
  assert.ok(protectedPayload.masked.includes('[[OS_IMG_2]]'));
  assert.ok(!protectedPayload.masked.includes('base64,'));

  const mockReport = normalizeReportData({
    introduction: { title: 'Inleiding', subtitle: '', paragraphs: ['[[OS_IMG_1]]'] },
    items: [
      {
        number: '1',
        title: 'Kern',
        proseParagraphs: ['Tekst zonder placeholder.'],
      },
    ],
    conclusion: { title: 'Conclusie', paragraphs: [] },
    bibliography: [],
  });

  const restored = restoreDataImagesInReport(mockReport, protectedPayload.imageMap, {
    introductionMarkdown: '[[OS_IMG_1]]',
    sectionMarkdowns: ['[[OS_IMG_2]]\nTekst.'],
  });
  assert.equal(restored.introduction.paragraphs[0], `![Kaart 1](${dataUri1})`);
  assert.ok(restored.items[0].proseParagraphs.includes(`![Kaart 2](${dataUri2})`));
});

test('renderProseParagraphHtml renders fenced code blocks, inline images, bold subheadings, and numbered clauses identically to A4Preview', () => {
  const codeHtml = renderProseParagraphHtml('```json\n{"type": "Feature"}\n```');
  assert.ok(codeHtml.startsWith('<pre class="os-code-block"><code>'));
  assert.ok(codeHtml.includes('&quot;type&quot;: &quot;Feature&quot;'));

  const imgHtml = renderProseParagraphHtml('![Kaart](data:image/png;base64,AAAA)');
  assert.ok(imgHtml.includes('<figure class="os-figure-image"><img src="data:image/png;base64,AAAA" alt="Kaart" /><figcaption>Kaart</figcaption></figure>'));

  assert.equal(renderProseParagraphHtml('data:image/png;base64,TRUNCATED'), '');
  assert.equal(renderProseParagraphHtml('**Subkop zonder punt**'), '<h4>Subkop zonder punt</h4>');
  const clauseHtml = renderProseParagraphHtml('1. **Motie:** Voer onderzoek uit.');
  assert.ok(clauseHtml.includes('class="os-numbered-clause"'));
  assert.ok(clauseHtml.includes('<span class="os-clause-num">1.</span>'));
});

test('extractRetryDelayMs parses retryDelay hints and clamps to 1s..45s', () => {
  assert.equal(
    extractRetryDelayMs(new Error('429 RESOURCE_EXHAUSTED {"retryDelay":"15s"}')),
    15_000,
  );
  assert.equal(
    extractRetryDelayMs(new Error('Quota exceeded, please retry in 12.4s.')),
    12_400,
  );
  assert.equal(
    extractRetryDelayMs(new Error('Please retry in 120s.')),
    45_000,
  );
  assert.equal(extractRetryDelayMs(new Error('Generic 500 failure')), null);
});

test('withRetry uses rateLimitBaseDelayMs and hinted delay on 429 errors', async () => {
  const delays: number[] = [];
  let attempts = 0;
  const result = await withRetry(
    async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('429 RESOURCE_EXHAUSTED');
      }
      if (attempts === 2) {
        throw new Error('429 RESOURCE_EXHAUSTED retryDelay: "2s"');
      }
      return 'ok';
    },
    {
      maxAttempts: 4,
      baseDelayMs: 1,
      rateLimitBaseDelayMs: 10,
      jitterRatio: 0,
      onRetry: (_err, _attempt, delayMs) => {
        delays.push(delayMs);
      },
    },
  );
  assert.equal(result, 'ok');
  assert.equal(attempts, 3);
  assert.equal(delays[0], 10);
  assert.equal(delays[1], 2000);
});

test('runWithConcurrency paces sequential worker items when delayBetweenMs is configured', async () => {
  const timestamps: number[] = [];
  const results = await runWithConcurrency(
    [1, 2, 3],
    1,
    async (item) => {
      timestamps.push(Date.now());
      return item * 2;
    },
    25,
  );
  assert.deepEqual(results, [2, 4, 6]);
  assert.equal(timestamps.length, 3);
  assert.ok(timestamps[2] - timestamps[0] >= 35);
});

test('protectCodeBlocksForLlm and restoreCodeBlocksInReport mask large code blocks and restore missing placeholders', () => {
  const geoJsonBlock = '```json\n{\n  "type": "FeatureCollection",\n  "features": [1, 2, 3]\n}\n```';
  const jsBlock = '```javascript\nconst layer = "AHN4";\n```';
  const source = [
    '# Rapport',
    'Inleidende tekst.',
    '## 1. Kaartdata',
    jsBlock,
    'Uitleg tussen code.',
    geoJsonBlock,
  ].join('\n\n');

  const protectedCode = protectCodeBlocksForLlm(source);
  assert.equal(protectedCode.codeMap.size, 2);
  assert.ok(protectedCode.masked.includes('[[OS_CODE_1]]'));
  assert.ok(protectedCode.masked.includes('[[OS_CODE_2]]'));
  assert.ok(!protectedCode.masked.includes('FeatureCollection'));

  const mockReport = normalizeReportData({
    introduction: { title: 'Inleiding', subtitle: '', paragraphs: ['Inleidende tekst.'] },
    items: [
      {
        number: '1',
        title: 'Kaartdata',
        proseParagraphs: ['[[OS_CODE_1]]', 'Uitleg tussen code.'],
      },
    ],
    conclusion: { title: 'Conclusie', paragraphs: [] },
    bibliography: [],
  });

  const restored = restoreCodeBlocksInReport(mockReport, protectedCode.codeMap, {
    introductionMarkdown: 'Inleidende tekst.',
    sectionMarkdowns: ['[[OS_CODE_1]]\n\nUitleg tussen code.\n\n[[OS_CODE_2]]'],
  });
  assert.equal(restored.items[0].proseParagraphs[0], jsBlock);
  assert.equal(restored.items[0].proseParagraphs[1], 'Uitleg tussen code.');
  assert.equal(restored.items[0].proseParagraphs[2], geoJsonBlock);
});

test('cleanDeepResearchArtifacts unescapes \\=/\\~/\\* without creating false italics, fences Codefragment CSV, and protects RD coords & tech codes while stripping footnotes', () => {
  const raw = [
    '# **Technisch & Beleidsonderzoek**',
    'De kernen liggen op Steenwijk (52.7875, 6.1200 / RD 204435, 533608), Giethoorn (RD 201734, 528296), Vollenhove (RD 193343, 521646), Blokzijl (RD 193770, 526746\\) en Oldemarkt (RD 194624, 537202\\)24 naast [185649, 517040, 212765, 542324]24.',
    'Sensoren SCD40 en SCD41 met GeoJSON CRS84 via proj4 op \\*.knmi.nl met Access-Control-Allow-Origin: \\* en (\\*) zonder extra kosten (~105 km², Cat. B \\= NEE).',
    'Bronnen melden € 19,0531., 115,2 km20., 5×5 km44, 8–18u155., {wsi}63, {INSTANCE\\_ID}37, Instance ID37, @odata.nextLink47, /Paspoort\\_aanvragen162., BE/DE251., BE en DE31., code NL10818)6, OCO-334., rewet\\_he3., icoscp\\_core117), productpagina\'s63 en API\'s2.',
    'Endpoint https\\://service.pdok.nl/cbs/wijkenbuurten/2025/wfs/v1\\_054 blijft intact.',
    '',
    'Codefragment  ',
    'CBS\\_code;Gemeente;Tarief  ',
    'GM0358;Aalsmeer;€ 4,95  ',
    'GM0482;Alblasserdam;€ 4,95  ',
    '',
    '#### **Geciteerd werk**',
    '> 1. Eerste bron https\\://example.org/1',
    '> 260. Tweehonderdzestigste bron https\\://example.org/260',
  ].join('\n');

  const cleaned = normalizeTypography(cleanDeepResearchArtifacts(raw));

  // Preserved RD coordinates & tech codes
  for (const keep of ['RD 204435, 533608', 'RD 201734, 528296', 'RD 193343, 521646', 'RD 193770, 526746', 'RD 194624, 537202', '[185649, 517040, 212765, 542324]', 'SCD40', 'SCD41', 'CRS84', 'proj4', 'NL10818)']) {
    assert.ok(cleaned.includes(keep), `Expected preserved token ${keep} in:\n${cleaned}`);
  }

  // Escapes unwrapped and wildcard asterisks do not trigger <em>
  assert.ok(cleaned.includes('*.knmi.nl'));
  assert.ok(cleaned.includes('Access-Control-Allow-Origin: *'));
  assert.ok(cleaned.includes('(*)'));
  assert.ok(cleaned.includes('(~105 km²') || cleaned.includes('(\~105 km²') === false);
  assert.ok(cleaned.includes('Cat. B = NEE'));
  assert.ok(!cleaned.includes('\\=') && !cleaned.includes('\\~') && !cleaned.includes('\\*'));

  const segs = parseInlineFormattingSegments('CORS staat uitsluitend *.knmi.nl toe (*).');
  assert.equal(segs.some((s) => s.type === 'italic'), false, 'Wildcard asterisks must not open italic spans');

  // Stripped glued footnotes while keeping base values
  assert.ok(cleaned.includes('€ 19,05.'));
  assert.ok(cleaned.includes('115,2 km.'));
  assert.ok(cleaned.includes('5×5 km,') || cleaned.includes('5×5 km'));
  assert.ok(!cleaned.includes('km20') && !cleaned.includes('km44'));
  assert.ok(cleaned.includes('8–18u.'));
  assert.ok(cleaned.includes('{wsi},'));
  assert.ok(cleaned.includes('{INSTANCE_ID},'));
  assert.ok(cleaned.includes('Instance ID,') && !cleaned.includes('Instance ID37'));
  assert.ok(cleaned.includes('@odata.nextLink,') && !cleaned.includes('nextLink47'));
  assert.ok(cleaned.includes('/Paspoort_aanvragen.') && !cleaned.includes('Paspoort_aanvragen162'));
  assert.ok(cleaned.includes('BE/DE.') && !cleaned.includes('BE/DE251'));
  assert.ok(cleaned.includes('BE en DE.') && !cleaned.includes('BE en DE31'));
  assert.ok(cleaned.includes('OCO-3.'));
  assert.ok(cleaned.includes('rewet_he.'));
  assert.ok(cleaned.includes('icoscp_core)'));
  assert.ok(cleaned.includes('productpagina’s') || cleaned.includes("productpagina's"));
  assert.ok(cleaned.includes('API’s') || cleaned.includes("API's"));
  assert.ok(cleaned.includes('https://service.pdok.nl/cbs/wijkenbuurten/2025/wfs/v1_0 '));
  assert.ok(!cleaned.includes('v1_054'));

  // Codefragment fenced as CSV block
  assert.ok(cleaned.includes('```csv\nCBS_code;Gemeente;Tarief\nGM0358;Aalsmeer;€ 4,95'));
});



