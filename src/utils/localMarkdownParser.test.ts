import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DEMO_PARTY_MANIFESTO, DEMO_RAW_RESEARCH } from '../data/demoReport.ts';
import { parseMarkdownLocally } from './localMarkdownParser.ts';
import {
  bindNonBreakingUnits,
  cleanDeepResearchArtifacts,
  normalizeInlineLatexMath,
  verifyReportIntegrity,
} from './editorialPipeline.ts';
import {
  computeTableColumnWidths,
  hasLongUnbrokenToken,
  renderFormattedHtml,
} from './reportHelpers.ts';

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

test('parseMarkdownLocally splits Google Docs trailing two-space hard breaks and preserves ordered blockquote clauses in order', () => {
  const md = `# **Testdossier**
## **1\\. Ruimtelijke druk**
Eerste alinea eindigt met twee spaties.  
Tweede alinea volgt direct eronder.  

| Pijler | Effect |
| :--- | :--- |
| Grondprijs | Stijgt |

**Kaderstellende beslispunten:**  
> 1. **Onderbouwen van de behoefte:** Stuur op lokaal onderzoek.
> 2. **Verruimen van de bouw:** Gebruik versnellingslocaties.
> 3. **Heropenen van het gesprek:** Maak regionale afspraken.`;

  const report = parseMarkdownLocally(md);
  assert.equal(report.cover.title, 'Testdossier');
  assert.equal(report.items.length, 1);
  assert.deepEqual(report.items[0].proseParagraphs, [
    'Eerste alinea eindigt met twee spaties.',
    'Tweede alinea volgt direct eronder.',
    '[[OS_TABLE_0]]',
    '**Kaderstellende beslispunten:**',
    '1. **Onderbouwen van de behoefte:** Stuur op lokaal onderzoek.',
    '2. **Verruimen van de bouw:** Gebruik versnellingslocaties.',
    '3. **Heropenen van het gesprek:** Maak regionale afspraken.',
  ]);
  assert.equal(report.items[0].analysisBullets.length, 0);
});

test('end-to-end Beleidsopties Jongerenhuisvesting Google Docs Markdown renders cleanly with zero leaked escapes, footnote chips, false meters, or bib duplication', () => {
  const fixturePath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/Beleidsopties_Jongerenhuisvesting_Steenwijkerland_bed37736.md',
  );
  const rawMd = fs.readFileSync(fixturePath, 'utf8');
  const report = parseMarkdownLocally(rawMd);
  const integrity = verifyReportIntegrity(rawMd, report);

  // 1. Clean cover title (no **...**)
  assert.equal(
    report.cover.title,
    'Beleidsonderzoek jongeren- en startershuisvesting in de gemeente Steenwijkerland',
  );
  assert.ok(!report.cover.title.includes('*'));

  // 2. Five clean numbered chapters with no duplicate "1." or escaped punctuation
  assert.equal(report.items.length, 5);
  assert.deepEqual(
    report.items.map((i) => i.number),
    ['1', '2', '3', '4', '5'],
  );
  for (const item of report.items) {
    assert.ok(!/^\d+[.)\\]/.test(item.title), `Unexpected number prefix in item title: ${item.title}`);
    assert.ok(!item.title.includes('\\'));
    // No descriptive policy % triggers a false Datagebonden kerncijfer bar
    assert.equal(item.showConsensusMeter, false, `Unexpected consensus meter in section ${item.number}`);
  }

  // 3. Multi-paragraph breaks preserved via Google Docs `  \n`
  assert.ok(report.introduction.paragraphs.length >= 3, `Expected >=3 intro paragraphs, got ${report.introduction.paragraphs.length}`);
  assert.ok(report.items[0].proseParagraphs.length >= 6, `Expected >=6 ch1 paragraphs, got ${report.items[0].proseParagraphs.length}`);

  // 4. Google Docs glued footnotes & escapes cleanly stripped across entire output
  const serialized = JSON.stringify(report);
  for (const badToken of ['B\\&W', '2027\\)', '2025\\)', 'Didam\\-', 'elkaar\\!', '20311', '203041', '202714', '325.0001', '355.0001', 'Natura 20005', 'dorp1', 'uitgeput3', 'Woningzoeker*37', 'RIGO54', 'BGL7']) {
    assert.ok(!serialized.includes(badToken), `Leaked Docs token found in report: ${badToken}`);
  }
  // Legitimate numbers & units intact
  assert.ok(serialized.includes('18–30') || serialized.includes('18-30'));
  assert.ok(serialized.includes('47.500'));
  assert.ok(serialized.includes('€ 325.000'));
  assert.ok(serialized.includes('€ 355.000'));
  assert.ok(serialized.includes('Natura 2000'));

  // 5. Chapter 1 & Chapter 5 keep inline table placeholders right under their introducing prose (before later subheadings/clauses)
  const ch1 = report.items[0];
  const ch1TablePlaceholderIdx = ch1.proseParagraphs.indexOf('[[OS_TABLE_0]]');
  const ch1ToelichtingIdx = ch1.proseParagraphs.findIndex((p) => p.includes('Rekenkundige toelichting'));
  assert.ok(ch1TablePlaceholderIdx > 0, 'Expected [[OS_TABLE_0]] in Chapter 1');
  assert.ok(
    ch1ToelichtingIdx > ch1TablePlaceholderIdx,
    'Expected Table 1 before Rekenkundige toelichting in Chapter 1',
  );

  const ch5 = report.items[4];
  assert.equal(ch5.tables.length, 1);
  assert.ok(!ch5.proseParagraphs.some((p) => p.includes('Geciteerd werk') || p.includes('Kabinetsaanpak')));
  const ch5NumberedClauses = ch5.proseParagraphs.filter((p) => /^[1-3]\.\s+\*\*/.test(p));
  assert.equal(ch5NumberedClauses.length, 3, `Expected 3 Kaderstellende beslispunten clauses, got: ${JSON.stringify(ch5.proseParagraphs)}`);
  assert.ok(ch5.proseParagraphs.every((p) => !p.trim().startsWith('>')));
  const ch5IntroIdx = ch5.proseParagraphs.findIndex((p) => p.includes('Onderstaande tabel'));
  const ch5TableIdx = ch5.proseParagraphs.indexOf('[[OS_TABLE_0]]');
  const ch5KaderIdx = ch5.proseParagraphs.findIndex((p) => p.includes('Kaderstellende beslispunten'));
  assert.ok(ch5IntroIdx >= 0 && ch5TableIdx > ch5IntroIdx && ch5KaderIdx > ch5TableIdx, 'Expected Chapter 5 table right after Onderstaande tabel and before Kaderstellende beslispunten');

  // 6. Bibliography has all 62 entries cleanly stripped of `> 1. ` prefixes while keeping `1.3.2` and `&regioncode=3`
  assert.equal(report.bibliography.length, 62);
  assert.ok(!/^\d+\.\s/.test(report.bibliography[0]));
  assert.ok(report.bibliography.every((entry) => !entry.trim().startsWith('>')));
  assert.ok(report.bibliography.some((entry) => entry.includes('https://') && !entry.includes('[https')));
  assert.ok(report.bibliography[30].includes('&regioncode=3'));
  assert.ok(report.bibliography[61].startsWith('1.3.2 Financieel'));

  // 7. Integrity verify passes with 0 missing numbers (cleaned source matches cleaned output)
  assert.equal(integrity.missingNumbers.length, 0, `Missing numbers: ${JSON.stringify(integrity.missingNumbers)}`);
});

test('end-to-end Hittestress en Verkoeling Steenwijkerland renders Deel sections, 3 PNG images, fenced JS/GeoJSON code, 3-digit footnotes, and 195 sources cleanly', () => {
  const fixturePath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/Hittestress_en_Verkoeling_Steenwijkerland_fdc91046.md',
  );
  const rawMd = fs.readFileSync(fixturePath, 'utf8');
  const report = parseMarkdownLocally(rawMd);
  const integrity = verifyReportIntegrity(rawMd, report);

  // 1. Sections ['1.1','1.2','2.1','2.2','2.3','3.1','3.2','4']
  assert.deepEqual(
    report.items.map((i) => i.number),
    ['1.1', '1.2', '2.1', '2.2', '2.3', '3.1', '3.2', '4'],
  );

  // 2. All 3 embedded PNG reference images resolved cleanly with zero leaked [imageN] or <data:image
  const allProseParagraphs = [
    ...report.introduction.paragraphs,
    ...report.items.flatMap((i) => i.proseParagraphs),
    ...report.conclusion.paragraphs,
  ];
  const imageParagraphs = allProseParagraphs.filter((p) =>
    /^!\[[^\]]*\]\(data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+\)$/i.test(p.trim()),
  );
  assert.equal(imageParagraphs.length, 3, `Expected 3 inline data:image paragraphs, got ${imageParagraphs.length}`);

  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes('[image1]'));
  assert.ok(!serialized.includes('[image2]'));
  assert.ok(!serialized.includes('[image3]'));
  assert.ok(!serialized.includes('<data:image'));

  // 3. Zero leaked Markdown pipe-table rows inside proseParagraphs
  const leakedTableLine = allProseParagraphs.find((p) =>
    p
      .split('\n')
      .some((line) => /^\|(?:\s*:?-{2,}:?\s*\|)+/.test(line.trim()) || /^\|[^|]+\|[^|]+\|/.test(line.trim())),
  );
  assert.equal(leakedTableLine, undefined, `Leaked pipe table line in prose: ${leakedTableLine}`);

  // 4. Fenced JS (in 3.1) & GeoJSON (in 3.2) code blocks preserved with straight quotes
  const sec31 = report.items.find((i) => i.number === '3.1');
  const sec32 = report.items.find((i) => i.number === '3.2');
  assert.ok(sec31, 'Section 3.1 should exist');
  assert.ok(sec32, 'Section 3.2 should exist');
  const jsFence = sec31.proseParagraphs.find((p) => p.startsWith('```javascript'));
  const jsonFence = sec32.proseParagraphs.find((p) => p.startsWith('```json'));
  assert.ok(jsFence, 'Expected fenced javascript block in section 3.1');
  assert.ok(jsonFence, 'Expected fenced json block in section 3.2');
  assert.ok(jsFence.includes("'https://") && !jsFence.includes('“') && !jsFence.includes('’'));
  assert.ok(jsonFence.includes('"FeatureCollection"') && !jsonFence.includes('“'));

  // 5. Deel 4 Top 5 quick wins (< 1 jaar unescaped) & 3 concrete haakjes (Motie "Lokaal Hitteplan..." kept as numbered clause, NOT hijacked as quote)
  const sec4 = report.items.find((i) => i.number === '4');
  assert.ok(sec4, 'Section 4 should exist');
  assert.ok(
    sec4.proseParagraphs.some((p) => p.includes('Lokaal Hitteplan') && /^\d\.\s+\*\*/.test(p.trim())),
    'Expected Motie "Lokaal Hitteplan..." as numbered clause in section 4 prose',
  );
  assert.ok(
    !sec4.evidenceQuotes.some((eq) => eq.quote.includes('Lokaal Hitteplan')),
    'Motie "Lokaal Hitteplan..." must not be hijacked into evidenceQuotes',
  );
  assert.ok(!serialized.includes('\\<') && !serialized.includes('\\>'));

  // 6. 3-digit footnotes stripped while preserving WGS84 and AHN4
  for (const leakedChip of ['°C31', 'Huisly.nl4', '65+37', 'GetCapabilities26', '2009**193', '77 ha123', 'waarde"*105']) {
    assert.ok(!serialized.includes(leakedChip), `Leaked footnote token in output: ${leakedChip}`);
  }
  assert.ok(serialized.includes('WGS84'));
  assert.ok(serialized.includes('AHN4'));

  // 7. All 195 bibliography entries extracted and integrity check reports 0 missing numbers
  assert.equal(report.bibliography.length, 195);
  assert.equal(
    integrity.missingNumbers.length,
    0,
    `Missing numbers in integrity check: ${JSON.stringify(integrity.missingNumbers)}`,
  );
});

test('end-to-end Realtime CO2-Kaartarchitectuur Steenwijkerland keeps Masterprompt bullets inline, preserves RD coords & SCD40/41/CRS84/proj4, and strips 120+ Docs footnotes', () => {
  const fixturePath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/Realtime_CO_-Kaartarchitectuur_Steenwijkerland_b5f33bbf.md',
  );
  const rawMd = fs.readFileSync(fixturePath, 'utf8');
  const report = parseMarkdownLocally(rawMd);
  const integrity = verifyReportIntegrity(rawMd, report);

  assert.equal(
    report.cover.title,
    'Technisch Onderzoeksrapport & Data-architectuur voor Realtime CO₂-kaart Steenwijkerland',
  );
  assert.deepEqual(
    report.items.map((i) => i.number),
    ['2', '3', '4', '5'],
  );
  assert.ok(report.introduction.paragraphs.some((p) => p.includes('SCD40')));

  // Sections 4 (including 4.3) & 5 must keep bullets inline instead of dumping them into an Onderbouwing list
  const sec4 = report.items.find((i) => i.number === '4');
  const sec5 = report.items.find((i) => i.number === '5');
  assert.ok(sec4 && sec5);
  assert.equal(sec4.analysisBullets.length, 0);
  assert.equal(sec5.analysisBullets.length, 0);
  assert.ok(sec4.proseParagraphs.some((p) => p.includes('4.3 Wetenschappelijke')));
  assert.ok(sec4.proseParagraphs.some((p) => p.includes('Concentratie (ppm) versus Emissie')));

  const techIdx = sec5.proseParagraphs.findIndex((p) => p.includes('1. TECH STACK & DEPENDENCIES'));
  const bulletAfterTech = sec5.proseParagraphs.findIndex(
    (p, idx) => idx > techIdx && p.includes('React + TypeScript + Tailwind CSS'),
  );
  assert.ok(techIdx >= 0 && bulletAfterTech === techIdx + 1, 'Expected TECH STACK bullets immediately after heading');

  // Verify RD coordinates, tech codes, and wildcards preserved; Docs escapes & glued footnotes cleaned
  const serialized = JSON.stringify(report);
  for (const intact of [
    'RD 204435, 533608',
    'RD 201734, 528296',
    'RD 193343, 521646',
    'RD 193770, 526746',
    'RD 194624, 537202',
    '185649, 517040',
    'SCD40',
    'SCD41',
    'CRS84',
    'proj4',
    '*.knmi.nl',
    'Access-Control-Allow-Origin: *',
    'icoscp_core',
    'OCO-3',
    'Instance ID',
    '@odata.nextLink',
    'NL10818)',
  ]) {
    assert.ok(serialized.includes(intact), `Missing intact domain token: ${intact}`);
  }

  for (const leaked of [
    '\\=',
    '\\~',
    '\\*',
    'km20',
    'km44',
    '{wsi}63',
    '{INSTANCE_ID}37',
    'Instance ID37',
    'nextLink47',
    'OCO-334',
    'rewet_he3',
    'icoscp_core117',
    'v1_054',
    'API’s2',
    "API's2",
  ]) {
    assert.ok(!serialized.includes(leaked), `Found leaked artifact token: ${leaked}`);
  }

  // 7-col comparison table in Section 2 intact
  const sec2 = report.items.find((i) => i.number === '2');
  assert.ok(sec2 && sec2.tables.length === 1);
  assert.equal(sec2.tables[0].headers.length, 7);
  assert.equal(sec2.tables[0].rows.length, 12);

  // Zero missing numbers
  assert.equal(
    integrity.missingNumbers.length,
    0,
    `Missing numbers in Realtime CO2 integrity check: ${JSON.stringify(integrity.missingNumbers)}`,
  );
});

test('end-to-end Decentrale Reisdocumenten 2026 preserves 9-col 62-row table, fences Codefragment CSV, and strips 265+ Docs footnotes cleanly', () => {
  const fixturePath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/Decentrale_en_Thuisbezorgde_Reisdocumenten_2026_b20a94f4.md',
  );
  const rawMd = fs.readFileSync(fixturePath, 'utf8');
  const report = parseMarkdownLocally(rawMd);
  const integrity = verifyReportIntegrity(rawMd, report);

  assert.deepEqual(
    report.items.map((i) => i.number),
    ['1', '2', '3', '4', '5', '6'],
  );

  // Section 5 has the 9-col 62-row overview table and fenced CSV code block
  const sec5 = report.items.find((i) => i.number === '5');
  assert.ok(sec5);
  assert.equal(sec5.tables.length, 1);
  assert.equal(sec5.tables[0].headers.length, 9);
  assert.equal(sec5.tables[0].rows.length, 62);

  const csvFence = sec5.proseParagraphs.find((p) => p.startsWith('```csv'));
  assert.ok(csvFence, 'Expected fenced CSV block in Section 5');
  assert.ok(csvFence.includes('CBS_code;Gemeente;Provincie;Cat_A_Thuisbezorging'));
  assert.ok(csvFence.includes('GM0358;Aalsmeer;Noord-Holland;JA;NEE;AMP Groep'));
  assert.ok(csvFence.includes('https://www.aalsmeer.nl/identiteitskaart-aanvragen'));
  assert.ok(!csvFence.includes('https\\://') && !csvFence.includes('CBS\\_code'));

  const serialized = JSON.stringify(report);
  for (const leaked of [
    '€ 19,0531',
    '€ 19,00104',
    '8–18u155',
    'pagina’s58',
    'productpagina’s63',
    'Cat. B \\=',
    '\\~',
    'Paspoort_aanvragen162',
    'BE/DE251',
    'BE en DE31',
  ]) {
    assert.ok(!serialized.includes(leaked), `Found leaked token in Decentrale report: ${leaked}`);
  }
  assert.ok(serialized.includes('€ 19,05'));
  assert.ok(serialized.includes('€ 19,00'));
  assert.ok(serialized.includes('8–18u'));
  assert.ok(serialized.includes('/Paspoort_aanvragen.'));
  assert.ok(serialized.includes('BE/DE.'));
  assert.ok(serialized.includes('BE en DE.'));

  assert.equal(
    integrity.missingNumbers.length,
    0,
    `Missing numbers in Decentrale integrity check: ${JSON.stringify(integrity.missingNumbers)}`,
  );
});

test('end-to-end Politieke Analyse Nachtbus Steenwijkerland keeps all 10 parties inside Hoofdstuk 2, strips Hoofdstuk prefixes, uses subsection 3.5 table caption, cleans Lijn 42663/VO22/unknown_url, and avoids mid-word break-url on Dutch compound words', () => {
  const fixturePath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/Politieke_Analyse_Nachtbus_Steenwijkerland_2a099629.md',
  );
  const rawMd = fs.readFileSync(fixturePath, 'utf8');
  const report = parseMarkdownLocally(rawMd);
  const integrity = verifyReportIntegrity(rawMd, report);

  // 1. Exact cover title from # H1
  assert.equal(
    report.cover.title,
    'Politieke Krachtenveldanalyse en Kritiektoets: Grensoverschrijdende Nachtbus in de Gemeenteraad van Steenwijkerland',
  );

  // 2. Chapters 1..6 + 7 (Bronnenoverzicht) with clean titles (no redundant "Hoofdstuk N:" prefix) and NO hijacked sub-points 3, 4, 5
  assert.deepEqual(
    report.items.map((i) => ({ number: i.number, title: i.title })),
    [
      {
        number: '1',
        title: 'Lokale Politieke en Bestuurlijke Context Steenwijkerland (Stand november 2026)',
      },
      {
        number: '2',
        title: 'Fractie-voor-Fractie Analyse (Alle 10 Raadsfracties)',
      },
      {
        number: '3',
        title: 'Thematische Kritiekanalyse (Politieke en Ambtelijke Red Team)',
      },
      {
        number: '4',
        title: 'Bestuurlijke en Procesmatige Dynamiek (Indiener, College en Stemmingsscenario’s)',
      },
      {
        number: '5',
        title: 'Overzichtelijke Draagvlak- en Kritiekmatrix',
      },
      {
        number: '6',
        title: 'Concrete Aanbevelingen om Kritiek Vooraf te Ondervangen',
      },
      {
        number: '7',
        title: 'Bronnenoverzicht (Gemeentelijke, Regionale en Lokale Bronnen)',
      },
    ],
  );

  // 3. All 10 council parties reside inside Chapter 2
  const ch2Text = JSON.stringify(report.items[1]);
  for (const party of [
    '1. Buiten Gewoon Leefbaar (BGL) — 7 zetels (Coalitie)',
    '2. PRO / GroenLinks-PvdA — 4 zetels (Coalitie)',
    '3. Christelijke Partij Burgerbelangen (CPB) — 4 zetels (Coalitie)',
    '4. VVD — 3 zetels (Coalitie)',
    '5. CDA — 3 zetels (Oppositie)',
    '6. D66 — 2 zetels (Oppositie)',
    '7. Lijst van Andel — 2 zetels (Oppositie — Indiener conceptmotie)',
    '8. Forum voor Democratie (FvD) — 2 zetels (Oppositie)',
    '9. ChristenUnie (CU) — 1 zetel (Oppositie)',
    '10. STEM Steenwijkerland — 1 zetel (Oppositie)',
  ]) {
    assert.ok(ch2Text.includes(party), `Expected party "${party}" inside Chapter 2`);
  }

  // 4. Table in Chapter 3 inherits subsection 3.5 heading as caption (not generic "Hoofdstuk 3... — kernoverzicht")
  const ch3 = report.items[2];
  assert.equal(ch3.tables.length, 1);
  assert.equal(ch3.tables[0].caption, '3.5 Marktverstoring lokaal mkb en alternatievenafweging');

  // 5. All 4 embedded PNG charts preserved
  const allProseParagraphs = [
    ...report.introduction.paragraphs,
    ...report.items.flatMap((i) => i.proseParagraphs),
    ...report.conclusion.paragraphs,
  ];
  const imageParagraphs = allProseParagraphs.filter((p) =>
    /^!\[[^\]]*\]\(data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+\)$/i.test(p.trim()),
  );
  assert.equal(imageParagraphs.length, 4, `Expected 4 inline data:image paragraphs, got ${imageParagraphs.length}`);

  // 6. Glued footnotes (Lijn 42663, VO22) & unknown_url cleaned while keeping Lijn 426 and Unilocatie VO.
  const serialized = JSON.stringify(report);
  for (const leaked of ['Lijn 42663', 'VO22', 'unknown_url', 'http://docs.google.com/unknown_url']) {
    assert.ok(!serialized.includes(leaked), `Found leaked token in Nachtbus report: ${leaked}`);
  }
  assert.ok(serialized.includes('Lijn 426.'));
  assert.ok(serialized.includes('Unilocatie VO.'));

  // 7. Normal Dutch compound words in table cells do not trigger mid-word break-url
  for (const compoundWord of [
    'fietspadverlichting',
    'binnenstadsveiligheid',
    'Verlichtingsstandpunt',
    'verkiezingsprogramma',
    'streekvervoerconcessie',
  ]) {
    assert.equal(
      hasLongUnbrokenToken(compoundWord),
      false,
      `Dutch compound word "${compoundWord}" should not trigger break-url`,
    );
  }
  assert.equal(hasLongUnbrokenToken('https://steenwijkerland.bestuurlijkeinformatie.nl/Agenda/Index/123'), true);
  assert.equal(hasLongUnbrokenToken('parameter_naam_met_underscores'), true);

  // 8. Integrity verify passes with 0 missing numbers
  assert.equal(
    integrity.missingNumbers.length,
    0,
    `Missing numbers in Nachtbus integrity check: ${JSON.stringify(integrity.missingNumbers)}`,
  );
});

test('end-to-end Warm Straatlicht in Steenwijkerland strips redundant Fase N prefixes, uses thematic subsection table captions without duplicating lead-in prose, cleans 3000K9/1.00012/Ra 708/unknown_url, and allocates balanced column widths', () => {
  const fixturePath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/Warm_Straatlicht_in_Steenwijkerland_760681cf.md',
  );
  const rawMd = fs.readFileSync(fixturePath, 'utf8');
  const report = parseMarkdownLocally(rawMd);
  const integrity = verifyReportIntegrity(rawMd, report);

  // 1. Exact cover title from # H1
  assert.equal(
    report.cover.title,
    'Dossier en motie warm straatlicht voor de gemeenteraad van Steenwijkerland',
  );

  // 2. Clean section titles without redundant "Fase 1:", "Fase 2:", "Fase 3:" prefixes
  assert.deepEqual(
    report.items.map((i) => ({ number: i.number, title: i.title })),
    [
      {
        number: '1',
        title: 'Feitenonderzoek en lokale context Steenwijkerland',
      },
      {
        number: '2',
        title: 'Kant-en-klare motie (maximaal 1 A4)',
      },
      {
        number: '3',
        title: 'Vlijmscherpe debatvoorbereiding (spiekbriefje)',
      },
    ],
  );

  // 3. All 5 tables inherit their thematic ### subsection heading as caption (not generic "kernoverzicht" and not duplicating conversational lead-in sentences ending in ':')
  assert.deepEqual(
    report.items[0].tables.map((t) => t.caption),
    [
      'Huidig verlichtingsbeleid Steenwijkerland en de beleidsgaten',
      'Maatschappelijke, gezondheids- en natuurfeiten: van koud wit naar warm maatwerk',
      'Kosten, techniek en veiligheidsrichtlijnen voor de debatverdediging',
    ],
  );
  assert.deepEqual(
    report.items[2].tables.map((t) => t.caption),
    [
      'De vijf sterkste tegenargumenten en uw dodelijke weerwoord',
      'Politieke strategie en haakjes in de raad van Steenwijkerland',
    ],
  );

  // 4. Glued Google Docs footnotes (3000K9, 1.00012, Ra ≥ 60 tot 708) and unknown_url cleaned
  const serialized = JSON.stringify(report);
  for (const leaked of ['3000K9', '1.00012', 'tot 708', 'unknown_url', 'http://docs.google.com/unknown_url']) {
    assert.ok(!serialized.includes(leaked), `Found leaked token in Warm Straatlicht report: ${leaked}`);
  }
  assert.ok(serialized.includes('circa 26% meer dan bij 3000K.'));
  assert.ok(serialized.includes('× 4.100 uur / 1.000.'));
  assert.ok(serialized.includes('ondergrens van Ra ≥ 60 tot 70.'));
  assert.ok(
    report.bibliography.includes(
      'Interne dossierverwijzing (bron-URL niet meegeëxporteerd vanuit Google Docs)',
    ),
  );

  // 5. All 3 embedded PNG infographics preserved
  const allProseParagraphs = [
    ...report.introduction.paragraphs,
    ...report.items.flatMap((i) => i.proseParagraphs),
    ...report.conclusion.paragraphs,
  ];
  const imageParagraphs = allProseParagraphs.filter((p) =>
    /^!\[[^\]]*\]\(data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+\)$/i.test(p.trim()),
  );
  assert.equal(imageParagraphs.length, 3, `Expected 3 inline data:image paragraphs, got ${imageParagraphs.length}`);

  // 6. Table 3 (6 columns) gives column 2 ("Indicatief rendement") >= 11% width, and Table 4 (2 columns) gives 3-sentence rebuttal column >= 60% width
  const tbl3Widths = computeTableColumnWidths(
    report.items[0].tables[2].headers,
    report.items[0].tables[2].rows,
  ).map((w) => Number(w.replace('%', '')));
  assert.ok(tbl3Widths[1] >= 11, `Expected Indicatief rendement column >= 11%, got ${tbl3Widths[1]}%`);

  const tbl4Widths = computeTableColumnWidths(
    report.items[2].tables[0].headers,
    report.items[2].tables[0].rows,
  ).map((w) => Number(w.replace('%', '')));
  assert.ok(tbl4Widths[1] >= 60, `Expected 3-sentence rebuttal column >= 60%, got ${tbl4Widths[1]}%`);

  // 7. Non-breaking currency & unit binding prevents stranded € sign and '/ jr' breaks at line wraps, plus inline LaTeX & <sup> support
  assert.equal(
    bindNonBreakingUnits('ruim € 600.000 en € 30,75 – € 51,25'),
    'ruim €\u00A0600.000 en €\u00A030,75 – €\u00A051,25',
  );
  assert.equal(
    bindNonBreakingUnits('ca. 155 lm/W en +€ 2.170 – +€ 3.620 / jr'),
    'ca.\u00A0155\u00A0lm/W en +€\u00A02.170 – +€\u00A03.620\u00A0/\u00A0jr',
  );
  assert.equal(
    normalizeInlineLatexMath('Nominaal vermogen $=2.400~lm/(lm/W);$ en $(CRI/Ra)$ met $Ra\\ge60$'),
    'Nominaal vermogen = 2.400 lm/(lm/W); en (CRI/Ra) met Ra ≥ 60',
  );
  assert.equal(
    renderFormattedHtml('Lichtmasten<sup>3</sup> en rendement[^12] bij $Ra\\ge60$'),
    'Lichtmasten<sup class="os-sup">3</sup> en rendement<sup class="os-sup">12</sup> bij Ra ≥ 60',
  );
  assert.equal(
    cleanDeepResearchArtifacts('circa 3.2003 lichtmasten3 bij 4000K9 en 1.00012.\n\n#### Geciteerd werk\n1. Bron A\n2. Bron B\n12. Bron C'),
    'circa 3.200 lichtmasten bij 4000K en 1.000.\n\n#### Geciteerd werk\n1. Bron A\n2. Bron B\n12. Bron C',
  );

  // 8. Integrity check passes with 0 missing numbers
  assert.equal(
    integrity.missingNumbers.length,
    0,
    `Missing numbers in Warm Straatlicht integrity check: ${JSON.stringify(integrity.missingNumbers)}`,
  );
});






