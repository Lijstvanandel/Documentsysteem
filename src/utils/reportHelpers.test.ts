import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTableOfContents,
  computeSectionPageStarts,
  escapeHtml,
  generateStandaloneWebHtml,
  getConsensusDisplay,
  getMeterBadgeHeader,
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

