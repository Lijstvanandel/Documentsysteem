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
