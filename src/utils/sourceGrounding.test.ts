import test from 'node:test';
import assert from 'node:assert/strict';
import type { ReportData } from '../types/report';
import { auditAndEnforceSourceGrounding } from './sourceGrounding';
import { extractDocumentSkeleton } from './documentSkeleton';
import { normalizeReportTypography, verifyReportIntegrity } from './editorialPipeline';

test('auditAndEnforceSourceGrounding blocks fabricated quotes, self-citations, invented years, meta-narrative quotes, chunk leaks, header captions, and ungrounded Kernprioriteiten', () => {
  const rawSource = `# Open Data en Geografische Analyse Steenwijkerland

De gemeente Steenwijkerland ontsluit open databronnen via PDOK,BGT en BAG voor bewoners en raadsleden.
- PDOK biedt directe OGC API Features voor de BGT en BAG in heel Steenwijkerland.
- Gemeenten publiceren datasets via data.overheid.nl met openbare licenties (CC0).
- CBS StatLine levert kerncijfers per wijk en buurt voor 2024 en 2025.

## 1. Kaartlagen en PDOK-koppelingen
De BGT en BAG vormen de geometrische ruggengraat van lokale scrollytelling.
Volgens het Kadaster zijn de Basisregistratie Grootschalige Topografie (BGT) en Basisregistratie Adressen en Gebouwen (BAG) zonder API-sleutel bevraagbaar via OGC API Features.

| Dataset | Formaat | Endpoint |
| :--- | :--- | :--- |
| BGT Panden | GeoJSON | https://api.pdok.nl/lv/bgt/ogc/v1/ |
| BAG Verblijfsobjecten | GeoJSON | https://api.pdok.nl/lv/bag/ogc/v1/ |

## Conclusie
Open data versterkt de informatiepositie van inwoners en gemeenteraad.

## Geciteerd werk
1. Kadaster. (2024). OGC API Features BGT. https://api.pdok.nl/lv/bgt/ogc/v1
2. Kadaster. (2024). OGC API Features BGT. https://api.pdok.nl/lv/bgt/ogc/v1/
`;

  const skeleton = extractDocumentSkeleton(rawSource);

  const hallucinatedReport: ReportData = {
    cover: {
      title: 'Open Data en Geografische Analyse Steenwijkerland',
      chapterLabel: 'Deel 1 van 10',
      subtitle: 'Analyse',
      author: 'Sammy van Andel',
      locationDate: 'Steenwijk, 2026',
      website: 'Onafhankelijksteenwijkerland.nl',
      dossierCode: 'OS-2026-OD',
      colofon: 'Testcolofon',
    },
    introduction: {
      title: 'Inleiding',
      subtitle: '',
      prioritiesBox: [
        '€1,2 miljoen voor lokale woningbouw',
        'PDOK biedt directe OGC API Features voor de BGT en BAG in heel Steenwijkerland.',
      ],
      paragraphs: [
        'De gemeente Steenwijkerland ontsluit open databronnen via PDOK,BGT en BAG voor bewoners en raadsleden.',
      ],
    },
    items: [
      {
        number: '1',
        title: 'Kaartlagen en PDOK-koppelingen',
        archetype: 'A4_DATA_EVIDENCE',
        partyManifestoQuote: '',
        showConsensusMeter: false,
        consensusPercentage: null,
        consensusContext: '',
        proseParagraphs: [
          'De BGT en BAG vormen de geometrische ruggengraat van lokale scrollytelling.',
        ],
        analysisBullets: [],
        marginNotes: [
          { kind: 'apa', text: 'Onafhankelijk Steenwijkerland (2023).' },
          { kind: 'quote', text: 'Deze productie onderbouwt het gekozen voorstel.' },
        ],
        tables: [
          {
            caption: 'Dataset Formaat Endpoint',
            headers: ['Dataset', 'Formaat', 'Endpoint'],
            rows: [['BGT Panden', 'GeoJSON', 'https://api.pdok.nl/lv/bgt/ogc/v1/']],
          },
        ],
        evidenceQuotes: [
          {
            quote: 'Deze productie onderbouwt de noodzaak van meer open data in Steenwijkerland.',
            apaCitation: 'Onafhankelijk Steenwijkerland. (2023). Visiedocument.',
          },
          {
            quote: 'Volgens een verzonnen expert kost dit project jaarlijks vijftigduizend euro.',
            apaCitation: 'Expertpanel. (2021). Verzonnen rapport.',
          },
          {
            quote:
              'De Basisregistratie Grootschalige Topografie (BGT) en Basisregistratie Adressen en Gebouwen (BAG) zonder API-sleutel bevraagbaar via OGC API Features.',
            apaCitation: 'Kadaster. (2024). OGC API Features BGT.',
          },
        ],
        concreteAction: null,
      },
    ],
    conclusion: {
      title: 'Conclusie',
      paragraphs: ['Open data versterkt de informatiepositie van inwoners en gemeenteraad.'],
      concreteAction: null,
    },
    bibliography: skeleton.bibliography,
  };

  const enforced = auditAndEnforceSourceGrounding(rawSource, hallucinatedReport, skeleton);
  const cleaned = normalizeReportTypography(enforced.report);

  // 1. Leaked chunk label stripped & replaced cleanly
  assert.notEqual(cleaned.cover.chapterLabel, 'Deel 1 van 10');
  assert.ok(enforced.strippedLeakMarkers.includes('Deel 1 van 10'));

  // 2. Fabricated "€1,2 miljoen voor lokale woningbouw" removed & replaced by literal source priorities
  assert.equal(enforced.repairedPriorities, true);
  assert.ok(
    !cleaned.introduction.prioritiesBox.some((p: string) => p.includes('€1,2 miljoen')),
  );
  assert.ok(cleaned.introduction.prioritiesBox.length >= 2);

  // 3. Meta-narrative, self-citation, and invented-year/no-source-match quotes blocked; real quote preserved
  assert.equal(cleaned.items[0].evidenceQuotes.length, 1);
  assert.ok(cleaned.items[0].evidenceQuotes[0].apaCitation.includes('Kadaster. (2024)'));
  assert.ok(enforced.blockedCitations.length >= 2);
  assert.ok(
    enforced.blockedCitations.some((b) => b.reason === 'meta_narrative' || b.reason === 'self_citation'),
  );
  assert.ok(
    enforced.blockedCitations.some((b) => b.reason === 'invented_year' || b.reason === 'no_source_match'),
  );

  // 4. Forbidden margin notes stripped
  assert.equal(cleaned.items[0].marginNotes.length, 0);

  // 5. Header-list-as-caption fixed and locked table preserved with 2 rows
  assert.equal(enforced.captionFixesCount, 1);
  assert.ok(!cleaned.items[0].tables[0].caption.includes('Dataset Formaat Endpoint'));
  assert.equal(cleaned.items[0].tables[0].rows.length, 2);

  // 6. Typography fixes ",BGT" -> ", BGT" without altering URLs, and trailing-slash bibliography deduped
  assert.ok(cleaned.introduction.paragraphs[0].includes('PDOK, BGT'));
  assert.equal(cleaned.bibliography.length, 1);

  // 7. Integrity check aggregates live metrics cleanly
  const integrity = verifyReportIntegrity(rawSource, cleaned, {
    lockedTableCount: enforced.lockedTableCount,
    intactTableCount: enforced.intactTableCount,
    captionFixesCount: enforced.captionFixesCount,
    repairedPriorities: enforced.repairedPriorities,
    strippedLeakMarkers: enforced.strippedLeakMarkers,
    blockedCitations: enforced.blockedCitations,
    sectionOrderValid: enforced.sectionOrderValid,
    sectionOrderIssues: enforced.sectionOrderIssues,
  });
  assert.equal(integrity.verifiedQuoteCount, 1);
  assert.equal(integrity.unverifiedPriorities.length, 0);
  assert.equal(integrity.sectionOrderValid, true);
});

test('auditAndEnforceSourceGrounding with preserveOriginalOnly keeps prioritiesBox empty when source intro has no bullets', () => {
  const rawSource = `# Onderzoek Steenwijkerland

Dit document beschrijft de feitelijke situatie rond het intercitystation Steenwijk zonder samenvattingslijst in de inleiding.

## 1. Reizigersaantallen
Het station bedient gemiddeld 3.400 in- en uitstappers per werkdag in 2024.
`;
  const skeleton = extractDocumentSkeleton(rawSource);
  const report: ReportData = {
    cover: {
      title: 'Onderzoek Steenwijkerland',
      chapterLabel: 'Dossier',
      subtitle: '',
      author: 'Sammy van Andel',
      locationDate: 'Steenwijk, 2026',
      website: 'Onafhankelijksteenwijkerland.nl',
      dossierCode: 'OS-2026',
      colofon: '',
    },
    introduction: {
      title: 'Inleiding',
      subtitle: '',
      prioritiesBox: [],
      paragraphs: [
        'Dit document beschrijft de feitelijke situatie rond het intercitystation Steenwijk zonder samenvattingslijst in de inleiding.',
      ],
    },
    items: [
      {
        number: '1',
        title: 'Reizigersaantallen',
        archetype: 'A3_ANALYSIS_MARGIN',
        partyManifestoQuote: '',
        showConsensusMeter: false,
        consensusPercentage: null,
        consensusContext: '',
        proseParagraphs: [
          'Het station bedient gemiddeld 3.400 in- en uitstappers per werkdag in 2024.',
        ],
        analysisBullets: [],
        marginNotes: [],
        tables: [],
        evidenceQuotes: [],
        concreteAction: null,
      },
    ],
    conclusion: { title: 'Conclusie', paragraphs: [], concreteAction: null },
    bibliography: [],
  };

  const result = auditAndEnforceSourceGrounding(rawSource, report, skeleton, {
    preserveOriginalOnly: true,
  });
  assert.deepEqual(result.report.introduction.prioritiesBox, []);
});

test('auditAndEnforceSourceGrounding blocks cross-section quote contamination when a quote matches only another section', () => {
  const rawSource = `# Hoofdstuk 8

## 1. De Overheid Achter de Voordeur
De vrije samenleving en persoonlijke levenssfeer staan centraal bij lokale hulpverlening. Inwoners mogen niet geconfronteerd worden met onnodige overheidsbemoeienis achter de eigen voordeur in kleine kernen.

## 2. Digitale Inclusie
Burgers zonder smartphone moeten altijd terecht kunnen bij het gemeentelijke fysieke loket. Volgens het rapport van Nationale Ombudsman (2025) blijft fysieke dienstverlening aan de balie wettelijk noodzakelijk voor oudere inwoners in Steenwijkerland.
`;

  const skeleton = extractDocumentSkeleton(rawSource);
  const contaminatedReport: ReportData = {
    cover: {
      title: 'Hoofdstuk 8',
      chapterLabel: 'Hoofdstuk 8',
      subtitle: '',
      author: 'Sammy van Andel',
      locationDate: 'Steenwijk, 2026',
      website: 'Onafhankelijksteenwijkerland.nl',
      dossierCode: 'OS-2026',
      colofon: '',
    },
    introduction: { title: 'Inleiding', subtitle: '', prioritiesBox: [], paragraphs: [] },
    items: [
      {
        number: '1',
        title: 'De Overheid Achter de Voordeur',
        archetype: 'A3_ANALYSIS_MARGIN',
        partyManifestoQuote: '',
        showConsensusMeter: false,
        consensusPercentage: null,
        consensusContext: '',
        proseParagraphs: ['De vrije samenleving en persoonlijke levenssfeer staan centraal.'],
        analysisBullets: [],
        marginNotes: [],
        tables: [],
        evidenceQuotes: [
          {
            quote:
              'Volgens het rapport blijft fysieke dienstverlening aan de balie wettelijk noodzakelijk voor oudere inwoners in Steenwijkerland.',
            apaCitation: 'Nationale Ombudsman. (2025). Digitale inclusie.',
          },
        ],
        concreteAction: null,
      },
      {
        number: '2',
        title: 'Digitale Inclusie',
        archetype: 'A3_ANALYSIS_MARGIN',
        partyManifestoQuote: '',
        showConsensusMeter: false,
        consensusPercentage: null,
        consensusContext: '',
        proseParagraphs: ['Burgers zonder smartphone moeten terecht kunnen bij het fysieke loket.'],
        analysisBullets: [],
        marginNotes: [],
        tables: [],
        evidenceQuotes: [
          {
            quote:
              'Volgens het rapport blijft fysieke dienstverlening aan de balie wettelijk noodzakelijk voor oudere inwoners in Steenwijkerland.',
            apaCitation: 'Nationale Ombudsman. (2025). Digitale inclusie.',
          },
        ],
        concreteAction: null,
      },
    ],
    conclusion: { title: 'Conclusie', paragraphs: [], concreteAction: null },
    bibliography: [],
  };

  const enforced = auditAndEnforceSourceGrounding(rawSource, contaminatedReport, skeleton);
  assert.equal(enforced.report.items[0].evidenceQuotes.length, 0);
  assert.equal(enforced.report.items[1].evidenceQuotes.length, 1);
  assert.ok(enforced.blockedCitations.some((b) => b.sectionNumber === '1' && b.reason === 'no_source_match'));
});
