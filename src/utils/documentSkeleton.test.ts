import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTableChecksum,
  extractDocumentSkeleton,
  extractLockedTablesFromMarkdown,
} from './documentSkeleton';

test('extractDocumentSkeleton locks monotonic chapters 1..7 and prevents internal cards (4, 1, 2, 5, 3) from promoting to top sections', () => {
  const markdown = `# Open Data Scrollytelling voor Steenwijkerland

Inleidende samenvatting over open databronnen en lokale democratie in Steenwijkerland.

## 1. De Ruimtelijke Basis en Natuurbeleving
Analyse over BGT, BAG en Natuurmonumenten in De Wieden.

| Laag | Bronhouder | URL |
| :--- | :--- | :--- |
| BGT Panden | Kadaster | https://api.pdok.nl/lv/bgt/ogc/v1/collections/pand/items?limit=1000 |
| BAG Verblijfsobjecten | Kadaster | https://api.pdok.nl/lv/bag/ogc/v1/collections/verblijfsobject/items |

## 2. Demografie en Leefbaarheid in de Kernen
Bevolkingsdata per dorpskern in Steenwijkerland.

## 3. Woningmarkt en Energietransitie
### 4. Woningvoorraadkaart (visuele subkaart)
Kleine infographic-subkaart onder sectie 3.

### 1. Energieverbruik per wijk
Nog een onderliggende kaart onder sectie 3.

### 2. Zonnepanelen per postcode
Subkaart.

### 5. Warmtenetten
Subkaart.

### 3. Isolatiegraad
Subkaart.

## 4. Mobiliteit, Bereikbaarheid en Fietsnetwerken
Fietsintensiteiten en OV-ontsluiting rond station Steenwijk.

## 5. Lokale Economie, Toerisme en Landbouw
Economische structuur in Giethoorn en Blokzijl.

## 6. Bestuurlijke Besluitvorming en Transparantie
Raadsbesluiten en moties in het gemeentehuis.

## 7. Technische Architectuur en Concept 3
Implementatie met MapLibre GL JS en vector tiles.

## Conclusie
Slotbeschouwing voor de gemeenteraad.

## Literatuurlijst
1. Kadaster. (2024). Basisregistratie Grootschalige Topografie. https://api.pdok.nl/lv/bgt/ogc/v1/
`;

  const skeleton = extractDocumentSkeleton(markdown);

  assert.equal(skeleton.sections.length, 7);
  assert.deepEqual(
    skeleton.sections.map((s) => s.number),
    ['1', '2', '3', '4', '5', '6', '7'],
  );

  // Subheadings inside section 3 stay inside section 3 rawMarkdown and never reorder or duplicate top chapters
  assert.ok(skeleton.sections[2].rawMarkdown.includes('Woningvoorraadkaart'));
  assert.ok(skeleton.sections[2].rawMarkdown.includes('Isolatiegraad'));

  // Locked table preserves PDOK URL verbatim
  assert.equal(skeleton.sections[0].lockedTables.length, 1);
  assert.equal(skeleton.sections[0].lockedTables[0].rows.length, 2);
  assert.ok(
    skeleton.sections[0].lockedTables[0].rows[0][2].includes(
      'https://api.pdok.nl/lv/bgt/ogc/v1/collections/pand/items?limit=1000',
    ),
  );
  assert.equal(skeleton.lockedTableCount, 1);
  assert.equal(skeleton.bibliography.length, 1);
});

test('extractLockedTablesFromMarkdown ignores fenced code blocks and skips chart/UI filter noise tables', () => {
  const md = `## 1. Architectuur
\`\`\`markdown
| Fake | Code |
| --- | --- |
| 1 | 2 |
\`\`\`

| Filter | Waarde |
| --- | --- |
| Alle | Toon |

| Kern | Inwoners | Aandeel |
| :--- | :---: | :---: |
| Steenwijk | 17.200 | 38,4% |
| Oldemarkt | 2.610 | 5,8% |
Bron: CBS StatLine (2025)
`;

  const { lockedTables } = extractLockedTablesFromMarkdown(md, 'Architectuur');
  assert.equal(lockedTables.length, 1);
  assert.equal(lockedTables[0].rows.length, 2);
  assert.equal(lockedTables[0].rows[0][0], 'Steenwijk');
  assert.equal(lockedTables[0].unitAndSource, 'Bron: CBS StatLine (2025)');
  assert.ok(computeTableChecksum(lockedTables[0].headers, lockedTables[0].rows).length > 5);
});

test('extractDocumentSkeleton handles raw Gemini Deep Research dossiers (plain title, intro table, wrapper banner, 1: Standpunt, bottom-row Tabel 1 caption, De Hoofdconclusie)', () => {
  const raw = `Hoofdstuk 1: Toekomstbestendig Wonen in Steenwijkerland

Methodologisch en Bestuurskundig Kader
Dit hoofdstuk onderzoekt de woonopgave in Steenwijkerland met harde kerncijfers.

| Kern | Bouwopgave | Aandeel |
| :--- | :---: | :---: |
| Steenwijk | 650 | 45% |
| Vollenhove | 140 | 10% |
| Tabel 1: Woningbouwopgave per kern | | |

**Systematische Analyse per Standpunt**

1: Betaalbare Starterswoningen in Kleine Kernen
Consensus: 56.7% (gematigd / verdeeld draagvlak)
De raad stelde extra middelen beschikbaar.

| Fractie | Zetels |
| :--- | :---: |
| BGL | 8 |
Tabel 2: Raadszetels per fractie

**De Hoofdconclusie van Hoofdstuk 1**
- **Prioriteit 1:** Bouwen voor eigen jongeren in alle kernen.
- **Prioriteit 2:** Snellere procedures via bindende locatiekeuze.

## Geciteerd werk
1. CBS (2025). Woningvoorraad Steenwijkerland. https://cbs.nl/wonen`;

  const skel = extractDocumentSkeleton(raw);
  assert.equal(skel.cover.chapterLabel, 'Hoofdstuk 1');
  assert.equal(skel.cover.title, 'Toekomstbestendig Wonen in Steenwijkerland');
  assert.equal(skel.introLockedTables.length, 1);
  assert.equal(skel.introLockedTables[0].caption, 'Tabel 1: Woningbouwopgave per kern');
  assert.equal(skel.introLockedTables[0].rows.length, 2);

  assert.equal(skel.sections.length, 1);
  assert.equal(skel.sections[0].number, '1');
  assert.equal(skel.sections[0].title, 'Betaalbare Starterswoningen in Kleine Kernen');
  assert.equal(skel.sections[0].lockedTables.length, 1);
  assert.equal(skel.sections[0].lockedTables[0].caption, 'Tabel 2: Raadszetels per fractie');

  assert.ok(skel.conclusionMarkdown.includes('Prioriteit 1'));
  assert.equal(skel.bibliography.length, 1);
});

test('extractDocumentSkeleton treats multiple Hoofdstuk N headings as top-level chapters of one handbook', () => {
  const md = `# Integraal Verkiezingshandboek Steenwijkerland

Inleiding over het volledige handboek.

## Hoofdstuk 1: Wonen en Leefomgeving
Analyse over woningbouw in alle 32 kernen.

## Hoofdstuk 2: Openbaar Vervoer en Bereikbaarheid
Analyse over spoor en nachtbus.`;

  const skel = extractDocumentSkeleton(md);
  assert.equal(skel.cover.title, 'Integraal Verkiezingshandboek Steenwijkerland');
  assert.equal(skel.sections.length, 2);
  assert.deepEqual(
    skel.sections.map((s) => ({ number: s.number, title: s.title })),
    [
      { number: '1', title: 'Wonen en Leefomgeving' },
      { number: '2', title: 'Openbaar Vervoer en Bereikbaarheid' },
    ],
  );
});

test('extractDocumentSkeleton detects bare N. Titel headings while ignoring consecutive numbered list items', () => {
  const md = `# Technisch Onderzoek Steenwijkerland

## Inleiding
Korte inleiding over de aanpak.

1. Vliegradar & Ruimtelijke Open Data
Consensus: 56.7%
De raad hanteert onderstaande ontwerpstappen:

1. Eerste stap in de query
2. Tweede stap in de uitvoering

2. Geluidshinder in Kleine Kernen
Consensus: Onbekend
Nadere meting nodig.

## De Hoofdconclusie van Hoofdstuk 1
1. Eerste aanbeveling
2. Tweede aanbeveling`;

  const skel = extractDocumentSkeleton(md);
  assert.ok(skel.introductionMarkdown.includes('Korte inleiding'));
  assert.deepEqual(
    skel.sections.map((s) => ({ number: s.number, title: s.title })),
    [
      { number: '1', title: 'Vliegradar & Ruimtelijke Open Data' },
      { number: '2', title: 'Geluidshinder in Kleine Kernen' },
    ],
  );
  assert.ok(skel.sections[0].rawMarkdown.includes('1. Eerste stap in de query'));
  assert.ok(skel.sections[0].rawMarkdown.includes('2. Tweede stap in de uitvoering'));
  assert.ok(skel.conclusionMarkdown.includes('1. Eerste aanbeveling'));
});

test('extractLockedTablesFromMarkdown promotes sparse banner header row into table caption and first data row into headers', () => {
  const md = `## 9. Regenboogbeleid
| Interventie Gemeente (Regenboogbeleid) | | |
| :--- | :--- | :--- |
| Interventie Gemeente | Beleidsdomein | Oordeel Lijst van Andel |
| Jaarlijks hijsen vlag | Symboliek | Neutraal |
| Budget € 5.000 | Cultuur | Kostenbesparing |
`;

  const { lockedTables } = extractLockedTablesFromMarkdown(md, 'Regenboogbeleid');
  assert.equal(lockedTables.length, 1);
  assert.equal(lockedTables[0].caption, 'Interventie Gemeente (Regenboogbeleid)');
  assert.deepEqual(lockedTables[0].headers, [
    'Interventie Gemeente',
    'Beleidsdomein',
    'Oordeel Lijst van Andel',
  ]);
  assert.equal(lockedTables[0].rows.length, 2);
  assert.equal(lockedTables[0].rows[0][0], 'Jaarlijks hijsen vlag');
});

test('extractDocumentSkeleton strips bold wrapping and backslash escapes from Google Docs cover and numbered chapters', () => {
  const md = `# **Beleidsopties Jongerenhuisvesting Steenwijkerland**

Eerste inleidende alinea.

## **1\\. Huidige opgave en knelpunten**
Tekst over B\\&W en woningnood.

## **2\\. Financiële instrumenten**
Tekst over startersleningen.

#### **Geciteerd werk**
> 1. RIGO (2025). Woningmarktonderzoek.
> 2. CBS (2025). Kerncijfers.`;

  const skel = extractDocumentSkeleton(md);
  assert.equal(skel.cover.title, 'Beleidsopties Jongerenhuisvesting Steenwijkerland');
  assert.equal(skel.sections.length, 2);
  assert.deepEqual(
    skel.sections.map((s) => ({ number: s.number, title: s.title })),
    [
      { number: '1', title: 'Huidige opgave en knelpunten' },
      { number: '2', title: 'Financiële instrumenten' },
    ],
  );
  assert.equal(skel.bibliography.length, 2);
  assert.equal(skel.bibliography[0], 'RIGO (2025). Woningmarktonderzoek.');
});

test('extractDocumentSkeleton promotes ### N.x subsections under ## Deel N containers and strips bold markers from table captions', () => {
  const md = `# **Hittestress en verkoeling**

Inleidende tekst over hittestress.

## **Deel 1: Fysieke analyse & kwetsbaarheid**

### **1.1\\. Hittekaarten en indicatoren**
Tekst 1.1.

### **1.2\\. Kwetsbare doelgroepen**
Tekst 1.2.

## **Deel 2: Maatregelen en beleid**

### **2.1\\. Schaduwmaatregelen**
Tekst 2.1.

**Tabel 1: Overzicht schaduwmaatregelen**
| Maatregel | Effect |
| :--- | :--- |
| Bomenplan | -4 °C |

## **Deel 4: Directe handvatten voor de raad**
1. **Quick win 1:** Plaats zonnedoeken.

#### **Geciteerd werk**
1. KNMI (2025). Klimaatscenario.`;

  const skel = extractDocumentSkeleton(md);
  assert.deepEqual(
    skel.sections.map((s) => s.number),
    ['1.1', '1.2', '2.1', '4'],
  );
  assert.ok(skel.sections[0].rawMarkdown.includes('**Deel 1: Fysieke analyse & kwetsbaarheid**'));
  assert.ok(!skel.sections[1].rawMarkdown.includes('**Deel 1:'));
  assert.ok(skel.sections[2].rawMarkdown.includes('**Deel 2: Maatregelen en beleid**'));
  assert.equal(skel.sections[2].lockedTables.length, 1);
  assert.equal(skel.sections[2].lockedTables[0].caption, 'Tabel 1: Overzicht schaduwmaatregelen');
  assert.equal(skel.sections[3].title, 'Directe handvatten voor de raad');
});

