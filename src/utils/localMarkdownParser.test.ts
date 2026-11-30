import test from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_PARTY_MANIFESTO, DEMO_RAW_RESEARCH } from '../data/demoReport.ts';
import { parseMarkdownLocally } from './localMarkdownParser.ts';

test('parseMarkdownLocally extracts intro, numbered items, consensus meter, tables, quotes, conclusion, and bibliography without API key', () => {
  const report = parseMarkdownLocally(DEMO_RAW_RESEARCH, DEMO_PARTY_MANIFESTO, {
    title: 'Consensusanalyse 2022–2026',
    chapterLabel: 'Hoofdstuk 10',
    author: 'Sammy van Andel',
    locationDate: 'Oldemarkt, 29 november 2026',
    website: 'Onafhankelijksteenwijkerland.nl',
    dossierCode: 'OS-2026-H10',
  });

  assert.equal(report.cover.title, 'Consensusanalyse 2022–2026');
  assert.equal(report.cover.chapterLabel, 'Hoofdstuk 10');
  assert.ok(report.introduction.paragraphs.length >= 1);
  assert.equal(report.items.length, 3);

  const item1 = report.items[0];
  assert.equal(item1.number, '10.1');
  assert.equal(item1.showConsensusMeter, true);
  assert.equal(item1.consensusPercentage, 83);
  assert.ok(item1.consensusContext.includes('20 van de 24'));
  assert.equal(item1.archetype, 'A4_DATA_EVIDENCE');
  assert.equal(item1.tables.length, 1);
  assert.equal(item1.tables[0].rows.length, 3);
  assert.equal(item1.evidenceQuotes.length, 1);
  assert.ok(item1.partyManifestoQuote.includes('32 kernen'));

  // Item 10.2 has NO consensus ratio in source -> meter stays disabled
  const item2 = report.items[1];
  assert.equal(item2.number, '10.2');
  assert.equal(item2.showConsensusMeter, false);
  assert.equal(item2.consensusPercentage, null);
  assert.ok(item2.partyManifestoQuote.includes('eerste schets'));
  assert.equal(item2.evidenceQuotes.length, 1);

  // Item 10.3 has NO consensus ratio -> meter disabled
  const item3 = report.items[2];
  assert.equal(item3.number, '10.3');
  assert.equal(item3.showConsensusMeter, false);

  assert.ok(report.conclusion.paragraphs.length >= 1);
  assert.equal(report.bibliography.length, 3);
});

test('parseMarkdownLocally handles section with pre-table visual caption and Bron footer cleanly', () => {
  const md = `# Lobbydossier Nachtbus
## 1. Operationele doorrekening
[Visuele statistiek uit pagina 4]
| Variant | Kosten | Opbrengst |
| :--- | :--- | :--- |
| Variant A | € 8.050 | € 7.560 |
| Variant B | € 16.100 | € 15.120 |
Bron: OV-bureau Groningen Drenthe (2026)

## Geciteerd werk
1. Provincie Overijssel (2026). Rapport.`;

  const report = parseMarkdownLocally(md);
  assert.equal(report.items.length, 1);
  assert.equal(report.items[0].tables.length, 1);
  assert.equal(report.items[0].tables[0].caption, 'Visuele statistiek uit pagina 4');
  assert.equal(report.items[0].tables[0].unitAndSource, 'Bron: OV-bureau Groningen Drenthe (2026)');
  assert.equal(report.items[0].showConsensusMeter, false);
  assert.equal(report.bibliography.length, 1);
});

test('parseMarkdownLocally keeps embedded headings and pipes inside fenced code blocks within their owning section', () => {
  const md = `# Vliegradar Steenwijkerland
## 1. Databasemodel en Master Prompt
Onderstaande SQL en prompt worden exact bewaard:

\`\`\`sql
CREATE TABLE flights (
  icao24 text not null
);
\`\`\`

\`\`\`markdown
## Embedded Prompt Heading
| Pipe | Inside | Fence |
| :--- | :--- | :--- |
\`\`\`

## 2. Bestuurlijke borging
Vervolgtekst buiten het codeblok.`;

  const report = parseMarkdownLocally(md);
  assert.equal(report.items.length, 2);
  assert.equal(report.items[0].number, '1');
  assert.equal(report.items[0].tables.length, 0);
  assert.ok(report.items[0].proseParagraphs.some((p) => p.includes('CREATE TABLE flights')));
  assert.ok(report.items[0].proseParagraphs.some((p) => p.includes('## Embedded Prompt Heading')));
  assert.equal(report.items[1].number, '2');
  assert.equal(report.items[1].title, 'Bestuurlijke borging');
});

test('parseMarkdownLocally formats Deep Research inline quotes, unknown/decimal consensus, intro tables, bulleted conclusion, and strips label-only headers', () => {
  const md = `Hoofdstuk 4: Bestuurlijke Integriteit

Dit onderzoek brengt bestuurlijke verhoudingen in beeld.

| Indicator | Waarde |
| :--- | :--- |
| Transparantie | Hoog |
| Tabel 1: Indicatoren bestuurlijk onderzoek | |

1: Openbare Besluitvorming in Steenwijkerland
Consensus: 56.7% (gematigd / verdeeld draagvlak)
Onderbouwing (Kort & Puntig):
- **Openbaarheid:** Stukken moeten standaard zeven dagen vooraf beschikbaar zijn.
- Reguliere bullet zonder vetgedrukte kop.
Bewijsvoering & APA-verwijzing:
"De gemeenteraad publiceert alle besluitenlijsten direct digitaal na vaststelling." (Gemeente Steenwijkerland, 2025).
"Niet van toepassing (zero-hallucinatie)."

2: Kwalitatieve Afweging zonder Percentage
Consensus: Onbekend / Diffuus (geen expliciete meting beschikbaar)
Onderbouwing (Kort & Puntig): Kwalitatieve beschrijving van bestuurlijke cultuur.

**De Hoofdconclusie van Hoofdstuk 4**
- **Actiepunt 1:** Versterk de actieve openbaarheid van commissiestukken.
- **Actiepunt 2:** Borg tijdige inspraak voor kleine kernen.

## Geconsolideerde Literatuurlijst
1. Gemeente Steenwijkerland (2025). Reglement van Orde. https://steenwijkerland.nl/reglement`;

  const report = parseMarkdownLocally(md);

  // Intro has prose + locked intro table, NO fabricated prioritiesBox from items
  assert.equal(report.introduction.prioritiesBox.length, 0);
  assert.equal(report.introduction.tables?.length, 1);
  assert.equal(report.introduction.tables?.[0].caption, 'Tabel 1: Indicatoren bestuurlijk onderzoek');

  // Item 1: decimal 56.7% meter active, raw Consensus line NOT duplicated in prose, empty label lines stripped, inline quote extracted, meta quote ignored
  const item1 = report.items[0];
  assert.equal(item1.showConsensusMeter, true);
  assert.equal(item1.consensusPercentage, 56.7);
  assert.ok(!item1.proseParagraphs.some((p) => p.includes('Consensus: 56')));
  assert.ok(!item1.proseParagraphs.some((p) => /^Onderbouwing|^Bewijsvoering/.test(p)));
  assert.equal(item1.analysisBullets.length, 2);
  assert.equal(item1.evidenceQuotes.length, 1);
  assert.ok(item1.evidenceQuotes[0].quote.includes('publiceert alle besluitenlijsten'));

  // Item 2: Onbekend consensus keeps meter off and preserves readable prose; inline Onderbouwing text unwrapped
  const item2 = report.items[1];
  assert.equal(item2.showConsensusMeter, false);
  assert.ok(item2.proseParagraphs.some((p) => p.includes('Consensus:** Onbekend')));
  assert.ok(item2.proseParagraphs.some((p) => p.includes('Kwalitatieve beschrijving')));

  // Conclusion bullets preserved
  assert.equal(report.conclusion.bullets?.length, 2);
  assert.equal(report.conclusion.bullets?.[0].boldLead, 'Actiepunt 1');
});

test('parseMarkdownLocally isolates standalone bold subheadings on their own paragraph', () => {
  const md = `# Technisch Dossier
1. Kaartlagen
**Kadastrale koppeling en brongebruik**
Alle kaarten worden rechtstreeks bevraagd zonder dataverlies.`;

  const report = parseMarkdownLocally(md);
  assert.deepEqual(report.items[0].proseParagraphs, [
    '**Kadastrale koppeling en brongebruik**',
    'Alle kaarten worden rechtstreeks bevraagd zonder dataverlies.',
  ]);
});


