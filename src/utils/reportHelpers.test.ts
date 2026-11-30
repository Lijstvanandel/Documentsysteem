import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTableOfContents,
  computeSectionPageStarts,
  escapeHtml,
  generateStandaloneWebHtml,
  getConsensusDisplay,
  getMeterBadgeHeader,
  groupItemsIntoSheets,
  isNumericCell,
  normalizeConsensusPercentage,
  normalizeReportData,
} from './reportHelpers';

test('normalizeConsensusPercentage handles numbers, strings, clamping, and Onbekend', () => {
  assert.equal(normalizeConsensusPercentage(78), 78);
  assert.equal(normalizeConsensusPercentage('84%'), 84);
  assert.equal(normalizeConsensusPercentage(140), 100);
  assert.equal(normalizeConsensusPercentage(-10), 0);
  assert.equal(normalizeConsensusPercentage('Onbekend'), null);
  assert.equal(normalizeConsensusPercentage(null), null);
  assert.equal(normalizeConsensusPercentage(''), null);
});

test('getConsensusDisplay pairs percentage with descriptive Dutch label', () => {
  assert.deepEqual(getConsensusDisplay(82), {
    label: 'Brede raadsconsensus',
    percentageText: '82%',
    tone: 'high',
  });
  assert.deepEqual(getConsensusDisplay(55), {
    label: 'Verdeelde consensus',
    percentageText: '55%',
    tone: 'medium',
  });
  assert.deepEqual(getConsensusDisplay(20), {
    label: 'Geringe consensus',
    percentageText: '20%',
    tone: 'low',
  });
  assert.deepEqual(getConsensusDisplay(null), {
    label: 'Consensus onbekend',
    percentageText: 'Onbekend',
    tone: 'unknown',
  });
});

test('getMeterBadgeHeader distinguishes council ratios from public opinion polls', () => {
  const council = getMeterBadgeHeader(83, '20 van de 24 raadszetels stemden voor');
  assert.equal(council.title, 'Datagebonden raadsverhouding');
  assert.equal(council.badge, 'Brede raadsconsensus');

  const poll = getMeterBadgeHeader(57, '57% van ondervraagde Nederlanders in Ipsos I&O-peiling');
  assert.equal(poll.title, 'Datagebonden kerncijfer');
  assert.equal(poll.badge, 'Peiling / Aandeel');
  assert.equal(poll.percentageText, '57%');
});

test('normalizeReportData enforces conditional showConsensusMeter and filters synthetic noise', () => {
  const parsed = normalizeReportData(
    {
      cover: { title: 'AI Titel' },
      introduction: {
        title: 'Inleiding',
        subtitle: 'Onderzoeksopzet',
        prioritiesBox: ['€ 1,8 miljoen versnellingsbudget', '24 zetels onderzocht'],
        paragraphs: ['Eerste alinea exact overgenomen.'],
      },
      items: [
        {
          number: '10.1',
          title: 'Woningbouw in de kernen',
          partyManifestoQuote: 'Bouwen naar behoefte in elk dorp.',
          consensusPercentage: '75%',
          consensusContext: '18 van 24 raadszetels voor',
          proseParagraphs: ['De gemeenteraad investeert gericht.'],
          marginNotes: [
            { kind: 'quote', text: 'Bouwen naar lokale behoefte.' },
            { kind: 'begrip', text: 'mienskip' },
            { kind: 'apa', text: 'Gemeenteraad Steenwijkerland (2024).' },
            { kind: 'apa', text: 'Overbodige vierde marge-annotatie' },
          ],
          tables: [
            {
              caption: 'Stemverhouding',
              headers: ['Partij', 'Zetels'],
              rows: [['OS', '2']],
              unitAndSource: 'Bron: Raadsbesluit',
            },
          ],
          evidenceQuotes: [
            { quote: 'mienskip', apaCitation: 'Diverse bronnen. (z.d.).' },
            {
              quote: 'De gemeenteraad investeert gericht in alle kleine kernen van Steenwijkerland.',
              apaCitation: 'Gemeenteraad Steenwijkerland. (2024). Begroting.',
            },
          ],
        },
        {
          number: '10.2',
          title: 'Kwalitatief dossier zonder harde verhouding',
          consensusPercentage: null,
          showConsensusMeter: true,
          proseParagraphs: ['Geen kunstmatige meter hier.'],
        },
      ],
      conclusion: {
        title: 'Conclusie',
        paragraphs: ['Slotbevinding.'],
        concreteAction: {
          headline: 'Versnel locatiekeuze',
          proposedInstrument: 'Motie',
          summary: 'College rapporteert per kern.',
        },
      },
      bibliography: ['Gemeenteraad Steenwijkerland. (2024). Raadsbesluit 12-03.'],
    },
    {
      title: 'Consensusanalyse 2022–2026',
      author: 'Sammy van Andel',
    },
  );

  assert.equal(parsed.cover.title, 'Consensusanalyse 2022–2026');
  assert.equal(parsed.items[0].showConsensusMeter, true);
  assert.equal(parsed.items[0].consensusPercentage, 75);
  assert.equal(parsed.items[0].marginNotes.length, 2);
  assert.equal(parsed.items[0].evidenceQuotes.length, 1);
  assert.equal(parsed.items[1].showConsensusMeter, false);
  assert.equal(parsed.introduction.prioritiesBox.length, 2);
  assert.equal(parsed.conclusion.concreteAction?.proposedInstrument, 'Motie');
});

test('isNumericCell distinguishes numbers and percentages from prose labels', () => {
  assert.equal(isNumericCell('21 / 24'), true);
  assert.equal(isNumericCell('83%'), true);
  assert.equal(isNumericCell('€ 1,8 miljoen'), true);
  assert.equal(isNumericCell('Dorpsgericht Woonplan 2024'), false);
});

test('buildTableOfContents includes all items, conclusion, and bibliography', () => {
  const report = normalizeReportData({
    items: [
      { number: '1', title: 'Punt Een' },
      { number: '2', title: 'Punt Twee' },
    ],
    conclusion: { title: 'Conclusie', paragraphs: [] },
  });

  const toc = buildTableOfContents(report);
  assert.equal(toc.length, 4);
  assert.equal(toc[0].anchorId, 'standpunt-1');
  assert.equal(toc[1].title, 'Punt Twee');
  assert.equal(toc[2].kind, 'conclusion');
  assert.equal(toc[3].kind, 'bibliography');
});

test('computeSectionPageStarts accounts for multi-page introduction and sections', () => {
  // Sheets: [Cover(1p), Intro(2p), TOC(1p), Sec1(2p), Sec2(3p), Sec3(2p), Conclusion(1p), Bib(1p)]
  const single = 1122;
  const perOverflow = 956;
  const heights = [
    single, // Cover -> p.1
    single + 400, // Intro spans 2p -> p.2..3
    single, // TOC -> p.4
    single + 500, // Sec1 spans 2p -> p.5..6
    single + 1200, // Sec2 spans 3p -> p.7..9
    single + 400, // Sec3 spans 2p -> p.10..11
    single, // Conclusion -> p.12
    single, // Bib -> p.13
  ];
  const { starts, totalPages } = computeSectionPageStarts(heights, single, perOverflow);
  assert.deepEqual(starts, [1, 2, 4, 5, 7, 10, 12, 13]);
  assert.equal(totalPages, 13);
});

test('generateStandaloneWebHtml omits consensus meter when disabled or null and formats inline markdown', () => {
  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  const report = normalizeReportData({
    cover: { title: 'Test <script>bad</script>' },
    items: [
      {
        number: '1',
        title: 'Zonder meter',
        consensusPercentage: null,
        showConsensusMeter: false,
        proseParagraphs: ['Het boek *Sint Nikolaas* toont **feiten**.'],
      },
    ],
    conclusion: { title: 'Conclusie', paragraphs: ['Einde.'] },
    bibliography: ['Auteur (2025).'],
  });

  const html = generateStandaloneWebHtml(report);
  assert.ok(!html.includes('<script>bad</script>'));
  assert.ok(!html.includes('<div class="os-consensus">'));
  assert.ok(html.includes('<em>Sint Nikolaas</em>'));
  assert.ok(html.includes('<strong>feiten</strong>'));
  assert.ok(html.includes('Onafhankelijk Steenwijkerland'));
});

test('normalizeReportData strips UI-filter tables, merges continuation tables, rejects (z.d.)/self-citations, blocks factor meters, and protects empty manifesto & custom cover', () => {
  const report = normalizeReportData(
    {
      cover: { title: 'Intercitystatus Steenwijk' },
      items: [
        {
          number: '1.3',
          title: 'Data:Juridisch kader en weegfactor',
          partyManifestoQuote: 'Verzonnen partijcitaat terwijl tekstvak 2 leeg is.',
          consensusPercentage: 2,
          showConsensusMeter: true,
          consensusContext: 'Weegfactor voor wachttijd op het perron (factor 1,75 tot 2,0).',
          proseParagraphs: ['Wachttijd weegt factor 2.'],
          tables: [
            {
              caption: 'Dashboard filter',
              headers: ['Alle stations', 'Legenda'],
              rows: [
                ['Steenwijk', ''],
                ['Meppel', ''],
              ],
            },
            {
              caption: 'Overzicht maatregelen',
              headers: ['Nr', 'Maatregel'],
              rows: [['1', 'Verordening']],
            },
            {
              caption: 'Overzicht maatregelen (pagina 2)',
              headers: ['Nr', 'Maatregel'],
              rows: [
                ['1', 'Verordening'],
                ['2', 'Zienswijze'],
              ],
            },
          ],
          evidenceQuotes: [
            {
              quote: 'Dit is een gewone zin uit het onderzoeksrapport die nooit geciteerd mag worden.',
              apaCitation: 'Sammy van Andel, Onafhankelijksteenwijkerland.nl (z.d.).',
            },
            {
              quote: 'De reiziger kiest bij een directe intercityverbinding aantoonbaar vaker voor het spoor.',
              apaCitation: 'KiM Kennisinstituut voor Mobiliteitsbeleid. (2024). Spooranalyse.',
            },
          ],
        },
        {
          number: 'c.',
          title: 'Reistijdverkorting Zwolle',
          consensusPercentage: 9.2,
          showConsensusMeter: true,
          consensusContext: '9,2% reistijdverkorting op het traject Steenwijk-Zwolle.',
          proseParagraphs: ['Reistijd daalt met 9,2%.'],
        },
      ],
    },
    { title: '', chapterLabel: '', dossierCode: '' },
    { hasPartyManifesto: false },
  );

  // Neutral custom cover fallback instead of demo Hoofdstuk 10 / OS-2026-H10
  assert.equal(report.cover.chapterLabel, 'Onderzoeksdossier');
  assert.equal(report.cover.dossierCode, 'OS-2026');

  // Empty manifesto input -> strictly blank
  assert.equal(report.items[0].partyManifestoQuote, '');
  assert.equal(report.items[0].title, 'Data: Juridisch kader en weegfactor');

  // Factor 2 rejected from consensus meter
  assert.equal(report.items[0].showConsensusMeter, false);
  assert.equal(report.items[0].consensusPercentage, null);

  // UI filter table dropped, continuation table merged into 1 clean table with 2 unique rows
  assert.equal(report.items[0].tables.length, 1);
  assert.equal(report.items[0].tables[0].rows.length, 2);

  // Self-citation / (z.d.) rejected, valid external 2024 citation kept
  assert.equal(report.items[0].evidenceQuotes.length, 1);
  assert.ok(report.items[0].evidenceQuotes[0].apaCitation.includes('2024'));

  // Decimal 9.2 preserved and formatted in Dutch, labeled Kernpercentage (not Peiling / Aandeel)
  assert.equal(report.items[1].consensusPercentage, 9.2);
  const meter = getMeterBadgeHeader(report.items[1].consensusPercentage, report.items[1].consensusContext);
  assert.equal(meter.percentageText, '9,2%');
  assert.equal(meter.badge, 'Kernpercentage');
});

test('groupItemsIntoSheets bundles stub parent section with its first child section to avoid near-blank pages', () => {
  const report = normalizeReportData({
    items: [
      { number: '1', title: 'Uitgebreid punt', proseParagraphs: ['A'.repeat(300)] },
      { number: '2', title: 'Hoofdstukkop zonder eigen data', proseParagraphs: ['Korte inleidende zin.'] },
      { number: '2.1', title: 'Eerste subpunt', proseParagraphs: ['B'.repeat(300)] },
    ],
  });

  const grouped = groupItemsIntoSheets(report.items, true);
  assert.equal(grouped.sheets.length, 2);
  assert.deepEqual(grouped.itemToSheetOffset, [0, 1, 1]);
  assert.equal(grouped.sheets[1].items.length, 2);
  assert.equal(grouped.sheets[1].items[0].item.number, '2');
  assert.equal(grouped.sheets[1].items[1].item.number, '2.1');
});

test('normalizeReportData rejects bare footnote APA numbers, drops Kolom & axis tick rows, cleans (z.d.), and deduplicates tables across sections', () => {
  const report = normalizeReportData({
    items: [
      {
        number: '3',
        title: 'Concurrentiescan',
        proseParagraphs: ['Vergelijking met andere partijen (Q001).'],
        marginNotes: [
          { kind: 'apa', text: 'Kiesraad. (z.d.).' },
          { kind: 'begrip', text: 'Merkrecht: Benelux-merkregistratie (F002) (z.d.)' },
        ],
        tables: [
          {
            caption: 'Lege tabel',
            headers: ['Kolom', 'Kolom 2'],
            rows: [['Waarde', '']],
          },
          {
            caption: 'Verkiezingsuitslag Steenwijkerland 2026',
            headers: ['Partij', 'Stemmen'],
            rows: [
              ['BGL', '4.777'],
              ['OS', '409'],
              ['0', '1.000', '2.000', '3.000', '4.000', '5.000 stemmen'],
            ],
            unitAndSource: 'Eigen analyse op basis van (z.d.)',
          },
          {
            caption: 'Dwingende ontwerpcriteria (snippet)',
            headers: ['Criterium', 'Eis'],
            rows: [
              ['Contrast', 'WCAG AA'],
              ['Schaal', '16px'],
            ],
          },
        ],
        evidenceQuotes: [
          { quote: 'Dit is slechts een gewone rapportzin met een voetnootnummer.', apaCitation: '4' },
          { quote: 'Nog een rapportzin met dubbele voetnootcijfers als bron.', apaCitation: '23, 4' },
          {
            quote: 'De kiezers in kleine kernen vragen om directe en herkenbare lokale taal.',
            apaCitation: 'Kiesraad. (2026). Verkiezingsevaluatie Steenwijkerland.',
          },
        ],
      },
      {
        number: '5',
        title: 'Naamrichtingen Ontwikkeling',
        proseParagraphs: [
          'Dit hoofdstuk opent de vier voorgestelde naamrichtingen voor Onafhankelijk Steenwijkerland en licht toe hoe de toetsing op merkonderscheid, kiezersherkenning en juridische houdbaarheid in de komende subsecties wordt uitgewerkt.',
        ],
      },
      {
        number: '5.1',
        title: 'Richting A',
        proseParagraphs: ['Uitgebreide toelichting van richting A. '.repeat(12)],
        tables: [
          {
            caption: 'Dwingende ontwerpcriteria volledig',
            headers: ['Criterium', 'Eis'],
            rows: [
              ['Contrast', 'WCAG AA'],
              ['Schaal', '16px'],
              ['Bestand', 'SVG'],
            ],
          },
        ],
      },
    ],
    bibliography: Array.from({ length: 105 }, (_, i) => `Bron ${i + 1} (2026).`),
  });

  // Margin notes stripped of (z.d.) and (F002)
  assert.equal(report.items[0].marginNotes[0].text, 'Kiesraad.');
  assert.equal(report.items[0].marginNotes[1].text, 'Merkrecht: Benelux-merkregistratie');

  // Evidence quotes: bare footnote "4" and "23, 4" dropped; real 2026 quote kept
  assert.equal(report.items[0].evidenceQuotes.length, 1);
  assert.ok(report.items[0].evidenceQuotes[0].apaCitation.includes('Kiesraad. (2026)'));

  // Tables: Kolom stub dropped; chart X-axis tick row dropped; unitAndSource "(z.d.)" cleaned; duplicate snippet in 3 replaced by richer copy in 5.1
  assert.equal(report.items[0].tables.length, 1);
  assert.equal(report.items[0].tables[0].rows.length, 2);
  assert.equal(report.items[0].tables[0].unitAndSource, 'Eigen analyse');
  assert.equal(report.items[2].tables.length, 1);
  assert.equal(report.items[2].tables[0].rows.length, 3);

  // Near-empty chapter opener "5" (around 225–300 chars) directly preceding "5.1" bundles with "5.1"
  const sheets = groupItemsIntoSheets(report.items, true);
  assert.equal(sheets.sheets.length, 2);
  assert.deepEqual(sheets.itemToSheetOffset, [0, 1, 1]);

  // Standalone HTML bibliography uses wider left padding for 3-digit numbers
  const html = generateStandaloneWebHtml(report);
  assert.ok(html.includes('padding-left: 2.5rem'));
});

import { computeTableColumnWidths } from './reportHelpers';
import { normalizeTypography } from './editorialPipeline';

test('computeTableColumnWidths returns balanced percentages summing to 100% and handles long PDOK URLs', () => {
  const widths = computeTableColumnWidths(
    ['Laag', 'Aantal', 'API Endpoint'],
    [
      ['BGT Panden', '14.200', 'https://api.pdok.nl/lv/bgt/ogc/v1/collections/pand/items?limit=1000'],
      ['BAG Verblijfsobjecten', '21.840', 'https://api.pdok.nl/lv/bag/ogc/v1/collections/verblijfsobject/items'],
    ],
  );
  assert.equal(widths.length, 3);
  const sum = widths.reduce((acc, w) => acc + parseFloat(w), 0);
  assert.ok(Math.abs(sum - 100) < 0.25, `Expected sum near 100, got ${sum}`);
  assert.ok(parseFloat(widths[2]) > parseFloat(widths[1]));
});

test('normalizeReportData replaces header-concatenated table caption and strips leaked chunk chapterLabel', () => {
  const report = normalizeReportData({
    cover: { chapterLabel: 'Deel 3 van 8', title: 'Test' },
    items: [
      {
        number: '1',
        title: 'Mobiliteit Steenwijk',
        tables: [
          {
            caption: 'Traject Reistijd Frequentie',
            headers: ['Traject', 'Reistijd', 'Frequentie'],
            rows: [['Steenwijk - Zwolle', '19 min', '2x per uur']],
          },
        ],
      },
    ],
  });

  assert.notEqual(report.cover.chapterLabel, 'Deel 3 van 8');
  assert.equal(report.items[0].tables[0].caption, 'Mobiliteit Steenwijk — kernoverzicht');
});

test('normalizeTypography inserts missing space after comma before uppercase acronyms without breaking decimals', () => {
  assert.equal(
    normalizeTypography('Via PDOK,BGT en BAG stijgt de dekking met 4,2% op https://example.org/a,B.'),
    'Via PDOK, BGT en BAG stijgt de dekking met 4,2% op https://example.org/a,B.',
  );
});

test('computeTableColumnWidths protects multi-word headers and narrow text columns from letter-wrapping crush alongside long descriptions', () => {
  const widths = computeTableColumnWidths(
    ['Politieke Fractie', 'Aantal Zetels', 'Kernstandpunt en Toelichting', 'Sleutelfiguren'],
    [
      [
        'Buiten',
        '8',
        'Sterke focus op het vitaal houden van kleine dorpskernen met langjarige woningbouwprogrammering en verbetering van polderwegen.',
        'Jan Janssen',
      ],
      [
        'VVD',
        '3',
        'Inzetten op ondernemersklimaat en deregulering rond bedrijventerreinen.',
        'Piet Bakker',
      ],
    ],
  );
  assert.equal(widths.length, 4);
  const nums = widths.map((w) => parseFloat(w));
  const sum = nums.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 100) < 0.25, `Expected sum ~100, got ${sum}`);
  // Every column gets at least 11% width so "Politieke Fractie" & "Aantal Zetels" never collide and "Buiten" never wraps letter-by-letter
  assert.ok(nums[0] >= 13, `Col 0 width too narrow: ${nums[0]}`);
  assert.ok(nums[1] >= 10, `Col 1 width too narrow: ${nums[1]}`);
  assert.ok(nums[3] >= 13, `Col 3 width too narrow: ${nums[3]}`);
});

test('buildTableOfContents({ omitEmpty: true }) and generateStandaloneWebHtml omit empty intro, conclusion, and bibliography while preserving intro/conclusion bullets and tables', () => {
  const emptyShell = normalizeReportData({
    cover: { title: 'Alleen Standpunten' },
    items: [{ number: '1', title: 'Enige Sectie', proseParagraphs: ['Inhoud.'] }],
  });

  const compactToc = buildTableOfContents(emptyShell, { omitEmpty: true });
  assert.equal(compactToc.length, 1);
  assert.equal(compactToc[0].kind, 'item');

  const compactHtml = generateStandaloneWebHtml(emptyShell);
  assert.ok(!compactHtml.includes('class="os-intro"'));
  assert.ok(!compactHtml.includes('id="conclusie"'));
  assert.ok(!compactHtml.includes('id="literatuurlijst"'));

  const richReport = normalizeReportData({
    cover: { title: 'Volledig Rapport' },
    introduction: {
      title: 'Inleiding',
      paragraphs: ['Context <!-- verborgen noot --> tekst.'],
      tables: [
        {
          caption: 'Introductietabel',
          headers: ['Aspect', 'Score'],
          rows: [['Bereik', '100%']],
        },
      ],
    },
    items: [{ number: '1', title: 'Kernpunt', proseParagraphs: ['Analyse.'] }],
    conclusion: {
      title: 'Conclusie',
      paragraphs: [],
      bullets: [{ boldLead: 'Actie', text: 'Direct uitvoeren.' }],
    },
  });

  const richToc = buildTableOfContents(richReport, { omitEmpty: true });
  assert.equal(richToc.length, 2); // item 1 + conclusion (with bullets), no empty bib
  const richHtml = generateStandaloneWebHtml(richReport);
  assert.ok(!richHtml.includes('<!-- verborgen noot -->'));
  assert.ok(richHtml.includes('Introductietabel'));
  assert.ok(richHtml.includes('Direct uitvoeren.'));
  assert.ok(!richHtml.includes('id="literatuurlijst"'));
});

test('normalizeReportData repairs banner header tables, drops Deep Research-rapport sources, replaces single-header captions, and strips bare Consensus context', () => {
  const report = normalizeReportData({
    items: [
      {
        number: '9',
        title: 'Regenboogbeleid',
        consensusPercentage: 90,
        consensusContext: 'Consensus**',
        tables: [
          {
            caption: '',
            headers: ['Interventie Gemeente (Regenboogbeleid)', '', ''],
            rows: [
              ['Interventie Gemeente', 'Beleidsdomein', 'Oordeel Lijst van Andel'],
              ['Regenboogvlag', 'Symboliek', 'Onderzoek'],
            ],
            unitAndSource: 'Bron: Deep Research-rapport (sectie 12)',
          },
          {
            caption: 'Beleidsdomein',
            headers: ['Onderwerp', 'Beleidsdomein'],
            rows: [['Subsidie', 'Welzijn']],
          },
        ],
      },
    ],
  });

  assert.equal(report.items[0].consensusContext, '');
  assert.equal(report.items[0].tables[0].caption, 'Interventie Gemeente (Regenboogbeleid)');
  assert.deepEqual(report.items[0].tables[0].headers, [
    'Interventie Gemeente',
    'Beleidsdomein',
    'Oordeel Lijst van Andel',
  ]);
  assert.equal(report.items[0].tables[0].rows.length, 1);
  assert.equal(report.items[0].tables[0].unitAndSource, undefined);
  assert.equal(report.items[0].tables[1].caption, 'Regenboogbeleid — kernoverzicht');
});

import { isGenuineSectionConsensusRatio } from './groundingRules';

test('normalizeReportData cleans cover bold wrappers, duplicate chapter numbers, and duplicate bibliography list numbers while keeping 1.3.2 titles', () => {
  const report = normalizeReportData({
    cover: {
      title: '**Beleidsopties Jongerenhuisvesting**',
      chapterLabel: '**Onderzoeksdossier**',
      subtitle: '**Analyse 2026**',
    },
    items: [
      {
        number: '1',
        title: '1\\. De jongerenopgave',
        proseParagraphs: ['73% van de woningen moet betaalbaar zijn.'],
      },
    ],
    bibliography: [
      '1. RIGO (2025). Rapport.',
      '> 2\\. CBS (2025). Data.',
      '62. 1.3.2 Financieel en budgettair kader – Begroting 2026.',
      '3. 2025-294-nota-woningbouw.',
    ],
  });

  assert.equal(report.cover.title, 'Beleidsopties Jongerenhuisvesting');
  assert.equal(report.cover.chapterLabel, 'Onderzoeksdossier');
  assert.equal(report.cover.subtitle, 'Analyse 2026');
  assert.equal(report.items[0].title, 'De jongerenopgave');
  assert.deepEqual(report.bibliography, [
    'RIGO (2025). Rapport.',
    'CBS (2025). Data.',
    '1.3.2 Financieel en budgettair kader – Begroting 2026.',
    '2025-294-nota-woningbouw.',
  ]);
});

test('isGenuineSectionConsensusRatio blocks descriptive policy/spatial percentages while allowing real consensus/poll/seat ratios', () => {
  assert.equal(
    isGenuineSectionConsensusRatio(73, '73% betaalbare woningen in het plan', 'Ten minste 73% van het programma is betaalbaar.'),
    false,
  );
  assert.equal(
    isGenuineSectionConsensusRatio(59.9, '59,9% van het grondgebied is Natura 2000', 'Circa 59,9% bestaat uit natuurgebied.'),
    false,
  );
  assert.equal(
    isGenuineSectionConsensusRatio(50, '50% voorrang eigen inwoners', 'Maximaal 50% mag worden toegewezen aan eigen inwoners.'),
    false,
  );
  assert.equal(
    isGenuineSectionConsensusRatio(56.7, 'Gematigd draagvlak', 'Consensus: 56.7% (gematigd draagvlak)'),
    true,
  );
  assert.equal(
    isGenuineSectionConsensusRatio(83, '20 van de 24 raadszetels stemden voor', '20 van de 24 raadszetels voor'),
    true,
  );
  assert.equal(
    isGenuineSectionConsensusRatio(57, '57% van ondervraagden is voorstander in Ipsos-peiling', 'Uit de peiling blijkt 57% steun.'),
    true,
  );
});

test('generateStandaloneWebHtml renders inline [[OS_TABLE_0]] before subsequent prose and enforces pure-numeric column alignment', () => {
  const report = normalizeReportData({
    cover: { title: 'Beleidsopties Test' },
    items: [
      {
        number: '1',
        title: 'Marktdruk',
        proseParagraphs: [
          'Onderstaande tabel toont de verdeling:',
          '[[OS_TABLE_0]]',
          'Rekenkundige toelichting volgt direct hierna.',
        ],
        tables: [
          {
            caption: 'Woningbehoefte per inkomensgroep',
            headers: ['Inkomenssegment', 'Aandeel doelgroep', 'Aantal woningen'],
            rows: [
              ['Lage inkomens', '30% (475–625 woningen)', '550'],
              ['Middeninkomens', '10%', '190'],
            ],
          },
        ],
      },
    ],
  });

  const html = generateStandaloneWebHtml(report);
  assert.ok(!html.includes('[[OS_TABLE_0]]'), 'Placeholder must not leak into HTML');

  const introIdx = html.indexOf('Onderstaande tabel toont de verdeling:');
  const tableIdx = html.indexOf('<table class="os-tufte-table">');
  const noteIdx = html.indexOf('Rekenkundige toelichting volgt direct hierna.');
  assert.ok(introIdx >= 0 && tableIdx > introIdx && noteIdx > tableIdx, 'Table must appear inline between intro and note');

  // Column 1 has mixed "30% (475–625 woningen)" and "10%" -> neither header nor cells get right-aligned .num
  assert.ok(html.includes('<th>Aandeel doelgroep</th>'));
  assert.ok(!html.includes('<th class="num">Aandeel doelgroep</th>'));
  assert.ok(html.includes('<td>10%</td>'));
  // Column 2 has only pure numbers ("550", "190") -> both header and cells get .num
  assert.ok(html.includes('<th class="num">Aantal woningen</th>'));
  assert.ok(html.includes('<td class="num">550</td>'));
});

test('computeTableColumnWidths gives 5-column Dutch compound tables generous width for 26-char words', () => {
  const widths = computeTableColumnWidths(
    ['Maatregel', 'Doelgroep', 'Wettelijke Grondslag', 'Direct Effect (0–2 jaar)', 'Risico / Knelpunt'],
    [
      [
        'Huisvestingsverordening (lokaal maatwerk)',
        'Starters 18–30 jaar',
        'Huisvestingswet art. 14',
        'Tot 50% voorrang bij nieuwbouw',
        'Beperkt tot maximaal 50% van toewijzingen',
      ],
      [
        'Startersleningsverordening aanpassen',
        'Kopers tot € 325.000',
        'Gemeentelijke verordening (SVn)',
        'Directe koopkrachtverruiming',
        'Revolverend fonds kan uitgeput raken',
      ],
    ],
  );
  assert.equal(widths.length, 5);
  const col0Pct = parseFloat(widths[0]);
  assert.ok(col0Pct >= 18, `Expected Maatregel column >= 18% to fit Dutch compound words, got ${col0Pct}%`);
});

import { parseInlineBulletBlock, renderProseParagraphHtml } from './reportHelpers';

test('computeTableColumnWidths distributes 7-col and 9-col wide tables cleanly without negative widths or crushed prose/URL columns', () => {
  const nineColWidths = computeTableColumnWidths(
    [
      'CBS-code',
      'Gemeente',
      'Provincie',
      'Cat. A',
      'Cat. B',
      'Uitvoerder / vorm',
      'Tarief 2026 (inwoner)',
      'Belangrijkste kenmerken & nuances 2026',
      'Primaire bron-URL',
    ],
    [
      [
        'GM0358',
        'Aalsmeer',
        'Noord-Holland',
        'JA',
        'NEE',
        'AMP Groep',
        '€ 4,95 per document',
        'Paspoort, ID-kaart, zaken- en 2e paspoort; excl. Waddeneilanden en spoed.',
        'https://www.aalsmeer.nl/identiteitskaart-aanvragen',
      ],
      [
        'GM0482',
        'Alblasserdam',
        'Zuid-Holland',
        'JA',
        'NEE',
        'AMP Groep',
        '€ 4,95 per document',
        'Werkdagen 8–22u, za 8:30–17u; excl. spoed, vermissing, visum, adresonderzoek.',
        'https://www.alblasserdam.nl/Inwoners/Alle_onderwerpen/Paspoort_en_ID_kaart/Bezorgen_paspoort_of_identiteitskaart',
      ],
      [
        'GM1911',
        'Hollands Kroon',
        'Noord-Holland',
        'JA',
        'JA',
        'AMP Groep + eigen ambtenaren/avondlocaties',
        'Geen bezorgtoeslag vermeld',
        'A + B: aanvraag aan huis/werk voor alle inwoners + avondlocaties (Hippolytushoef, Lutjewinkel, Wieringerwerf) + standaard AMP-bezorging.',
        'https://www.hollandskroon.nl/direct-regelen/paspoort-rijbewijs-id-en-uittreksels/paspoort-of-id-kaart/paspoort-aanvragen-of-verlengen/',
      ],
    ],
  );

  assert.equal(nineColWidths.length, 9);
  const nums9 = nineColWidths.map((w) => parseFloat(w));
  const sum9 = nums9.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum9 - 100) < 0.3, `Expected 9-col sum ~100, got ${sum9}`);
  assert.ok(nums9[0] >= 7.5, `Expected CBS-code column >= 7.5% for single-line GM0358, got ${nums9[0]}%`);
  assert.ok(nums9[3] >= 4.5 && nums9[4] >= 4.5, `Expected JA/NEE flag columns >= 4.5%, got ${nums9[3]}%, ${nums9[4]}%`);
  for (let i = 0; i < nums9.length; i++) {
    assert.ok(nums9[i] >= 4.5, `Col ${i} too narrow (${nums9[i]}%): ${nineColWidths.join(', ')}`);
  }
  assert.ok(nums9[7] >= 20, `Expected Belangrijkste kenmerken column >= 20%, got ${nums9[7]}%`);
  assert.ok(nums9[8] >= 11.5, `Expected Primaire bron-URL column >= 11.5%, got ${nums9[8]}%`);

  const sevenColWidths = computeTableColumnWidths(
    [
      'Bron & Beheerder',
      'Type meting / data',
      'Dekking Steenwijkerland (GM1708)',
      'Latentie & Update',
      'CORS-status (browser)',
      'Auth & Rate Limit',
      'Geverifieerd Endpoint / Toegang',
    ],
    [
      [
        '**PDOK BRK Bestuurlijke Gebieden** (Kadaster)',
        'Gemeentegrens GM1708 (GeoJSON CRS84)',
        '100% exact (GM1708, definitief 2026)',
        'Jaarlijks',
        '**Direct mogelijk** (OGC API CORS actief)',
        'Geen auth; open (CC BY 4.0); fair use',
        'https://api.pdok.nl/kadaster/brk-bestuurlijke-gebieden/ogc/v1/collections/gemeentegebied/items?identificatie=GM1708&f=json',
      ],
      [
        '**KNMI EDR API v1** (KNMI Data Platform)',
        '10-min wind (dd, ff), temp (t10), zonnestraling (qg)',
        'Regionaal direct rondom: Marknesse (11,5 km), Hoogeveen (36,3 km)',
        '**Realtime** (enkele min na 10-min interval)',
        '**Geblokkeerd (Proxy verplicht)**: CORS staat uitsluitend *.knmi.nl toe',
        'Gratis geregistreerde EDR-key; 200 req/s',
        'https://api.dataplatform.knmi.nl/edr/v1/collections/10-minute-in-situ-meteorological-observations/locations/{wsi}',
      ],
    ],
  );

  assert.equal(sevenColWidths.length, 7);
  const nums7 = sevenColWidths.map((w) => parseFloat(w));
  const sum7 = nums7.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum7 - 100) < 0.3, `Expected 7-col sum ~100, got ${sum7}`);
  for (let i = 0; i < nums7.length; i++) {
    assert.ok(nums7[i] >= 8, `7-col Col ${i} too narrow (${nums7[i]}%): ${sevenColWidths.join(', ')}`);
  }
});

test('parseInlineBulletBlock, renderProseParagraphHtml, and generateStandaloneWebHtml render nested inline bullet trees and wide-table class cleanly', () => {
  const bulletParagraph = [
    '- **Meetstations, Veenfluxtorens & Windvectoren:**',
    '  - Drie markertypen voor ICOS, NOBV en KNMI.',
    '  - Klikken op een station opent twee grafieken.',
    '- **Methodologie & Leeswijzer**',
  ].join('\n');

  const parsedTree = parseInlineBulletBlock(bulletParagraph);
  assert.ok(parsedTree && parsedTree.length === 2);
  assert.equal(parsedTree[0].children.length, 2);

  const htmlBlock = renderProseParagraphHtml(bulletParagraph);
  assert.ok(htmlBlock.includes('<ul class="os-inline-bullets">'));
  assert.ok(htmlBlock.includes('<ul class="os-subbullets">'));
  assert.ok(htmlBlock.includes('<strong>Meetstations, Veenfluxtorens &amp; Windvectoren:</strong>'));

  const report = normalizeReportData({
    cover: { title: 'Wide Table & Inline Bullets' },
    items: [
      {
        number: '1',
        title: 'Architectuur',
        proseParagraphs: [bulletParagraph, '[[OS_TABLE_0]]'],
        tables: [
          {
            caption: '7-koloms overzicht',
            headers: ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
            rows: [['1', '2', '3', '4', '5', '6', '7']],
          },
        ],
      },
    ],
  });
  const standalone = generateStandaloneWebHtml(report);
  assert.ok(standalone.includes('os-tufte-table os-tufte-table-wide'));
  assert.ok(standalone.includes('os-inline-bullets'));
});



