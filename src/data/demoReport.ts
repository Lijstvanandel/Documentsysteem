import type { ReportData } from '../types/report';

export const DEMO_RAW_RESEARCH = `# Hoofdstuk 10: Vitaal Platteland, Woningbouw & Bestuurlijke Transparantie

## Inleiding
Dit hoofdstuk onderzoekt de politieke en maatschappelijke verhoudingen binnen de gemeenteraad van Steenwijkerland in de raadsperiode 2022–2026. Op basis van openbare raadsbesluiten, moties, amendementen en begrotingsstukken wordt per beleidspunt vastgesteld waar harde cijfermatige overeenstemming bestaat en waar de bestuurlijke keuzes botsen voor 2026–2030.

## 10.1 Kleinschalige woningbouw in alle dorpen en kernen
Consensus: 83% (20 van de 24 raadszetels stemden voor het aangepaste dorpenbeleid en versnellingsbudget)

In de programmabegroting 2024–2027 maakte de gemeenteraad een aanvullend krediet van € 1,8 miljoen vrij voor CPO-projecten en starterswoningen. Voor jongeren in Oldemarkt, Belt-Schutsloot en Sint Jansklooster maakt dat het verschil tussen vertrekken of blijven. De raad verruimde tegelijk het kader voor Rood-voor-Rood en erfsplitsing buiten de stedelijke contouren. Voorlopige ramingen wijzen echter op knelpunten rond stikstofruimte en netcongestie vóór 2027.

| Regeling / Instrument | Raadsbesluit | Steun (zetels) | Status uitvoering |
| :--- | :--- | :--- | :--- |
| Dorpsgericht Woonplan 2024 | 19 maart 2024 | 21 / 24 | Vastgesteld |
| CPO Startersregeling | 14 november 2023 | 20 / 24 | In uitvoering |
| Verruiming Erfsplitsing | 25 juni 2024 | 19 / 24 | Beleidskader actief |

"De gemeenteraad draagt het college op om per kern ten minste één concrete ontwikkellocatie voor betaalbare koop- en huurwoningen voor eigen inwoners aan te wijzen." — Gemeenteraad Steenwijkerland. (2024, 19 maart). Motie M24-08 Versnelling Woningbouw Kleine Kernen.

## 10.2 Vroegtijdige burgerparticipatie bij ruimtelijke plannen
Inwoners merken plannen voor hun directe leefomgeving vaak pas op bij de formele terinzagelegging. Zonder verplichte startnotitie vooraf ontstaan bezwaarschriften en onnodige vertraging. Waar lokale fracties pleiten voor een zwaarwegend dorpsadvies vóór het collegebesluit, houden enkele coalitiepartners vast aan de bestaande consultatienorm om doorlooptijden te bewaken.

"Inwoners en erkende verenigingen van dorpsbelang moeten aan de voorkant van ruimtelijke keuzes aan tafel zitten, niet pas bij de formele zienswijzeprocedure." — Van der Meer, H. (2025, 11 februari). Notulen Raadsvergadering Ruimtelijke Ordening (nr. 2025-02). Gemeente Steenwijkerland.

## 10.3 Bereikbaarheid en verdeling van investeringsruimte
Kleine kernen dreigen buiten grote mobiliteitsfondsen te vallen zodra beheerbudgetten onder druk staan. Volgens de meerjarenraming schuift groot onderhoud aan polderwegen sneller door naar latere begrotingsjaren wanneer dekking uit het gemeentefonds terugloopt. Een gerichte prioritering per kern voorkomt achterstallig onderhoud op school- en busroutes.

## Conclusie
Voor versnelling van kleinschalige woningbouw in de kernen bestaat uitzonderlijk breed draagvlak (83% van de raadszetels). De bestuurlijke opgave voor 2026–2030 ligt niet bij het formuleren van nieuwe ambities, maar bij bindende locatiekeuzes, tijdige netaansluitingen en vroege inspraak van dorpsbelangen.

## Literatuurlijst
1. Gemeenteraad Steenwijkerland. (2024, 19 maart). Motie M24-08 Versnelling Woningbouw Kleine Kernen. Raadsinformatiesysteem Steenwijkerland.
2. Gemeente Steenwijkerland. (2024). Programmabegroting 2024–2027: Investeren in vitale kernen. Steenwijk: Afdeling Bestuurszaken.
3. Van der Meer, H. (2025, 11 februari). Notulen Raadsvergadering Ruimtelijke Ordening (nr. 2025-02). Gemeente Steenwijkerland.`;

export const DEMO_PARTY_MANIFESTO = `10.1: Onafhankelijk Steenwijkerland kiest voor bouwen naar lokale behoefte in alle 32 kernen, met voorrang voor jongeren, starters en senioren uit het eigen dorp via kleinschalige inbreiding en erfsplitsing.

10.2: Besluitvorming begint bij het dorp zelf: inwoners en dorpsbelangen krijgen vanaf de eerste schets een volwaardige stem in plannen voor hun directe leefomgeving.`;

export const DEMO_REPORT_DATA: ReportData = {
  cover: {
    title: 'Consensusanalyse 2022–2026',
    chapterLabel: 'Hoofdstuk 10',
    subtitle: 'Woningbouw, Vitaal Platteland & Bestuurlijke Transparantie in Steenwijkerland',
    author: 'Sammy van Andel',
    locationDate: 'Oldemarkt, 29 november 2026',
    website: 'Onafhankelijksteenwijkerland.nl',
    dossierCode: 'OS-2026-H10',
    colofon:
      'Samengesteld en inhoudelijk geverifieerd door de fractie Onafhankelijk Steenwijkerland; onderzoeksondersteuning met AI-bronsynthese onder menselijke eindverantwoordelijkheid.',
  },
  introduction: {
    title: 'Inleiding',
    subtitle: 'Methodiek en afbakening van de raadsperiode 2022–2026',
    prioritiesBox: [
      '€ 1,8 miljoen versnellingskrediet vrijgemaakt voor CPO-projecten en starterswoningen in de kleine kernen.',
      '83% raadssteun (20 van 24 zetels) voor het aangepaste dorpenbeleid; consensusmeters tonen uitsluitend harde bronratio’s.',
      '32 dorpen en kernen gebaat bij bindende inspraak vooraf en onderhoudsprioriteit voor plattelandswegen.',
    ],
    paragraphs: [
      'Dit hoofdstuk brengt in kaart waar de gemeenteraad van Steenwijkerland in 2022–2026 aantoonbare overeenstemming bereikte en waar bestuurlijke keuzes botsen. Op basis van raadsbesluiten, moties en begrotingsstukken wordt elk beleidspunt herleidbaar getoetst voor de periode 2026–2030.',
      'Een consensus- of impactmeter verschijnt uitsluitend bij onderwerpen met een geverifieerde zetel- of budgetverhouding uit het brondossier. Kwalitatieve dossiers en bestuurlijke afwegingen krijgen in plaats daarvan een asymmetrische margekolom en een concreet raadsactiekader.',
    ],
  },
  items: [
    {
      number: '10.1',
      title: 'Kleinschalige woningbouw in alle dorpen en kernen',
      archetype: 'A4_DATA_EVIDENCE',
      partyManifestoQuote:
        'Onafhankelijk Steenwijkerland kiest voor bouwen naar lokale behoefte in alle 32 kernen, met voorrang voor jongeren, starters en senioren uit het eigen dorp via kleinschalige inbreiding en erfsplitsing.',
      showConsensusMeter: true,
      consensusPercentage: 83,
      consensusContext:
        '20 van de 24 raadszetels stemden voor het aangepaste dorpenbeleid en versnellingsbudget',
      proseParagraphs: [
        'In de programmabegroting 2024–2027 maakte de gemeenteraad € 1,8 miljoen vrij voor de voorbereiding van CPO-projecten en starterswoningen. Voor jongeren in Oldemarkt, Belt-Schutsloot en Sint Jansklooster bepaalt die investering of zij in het eigen dorp kunnen blijven wonen.',
        'Tegelijk verruimde de raad de regels voor Rood-voor-Rood en erfsplitsing buiten de stedelijke contouren. Op basis van de huidige ramingen remmen stikstofruimte en netcongestie echter de daadwerkelijke oplevering vóór 2027.',
      ],
      analysisBullets: [],
      marginNotes: [
        {
          kind: 'apa',
          text: 'Gemeenteraad Steenwijkerland (2024, 19 maart), Motie M24-08.',
        },
      ],
      tables: [
        {
          caption: 'Dorpsgericht woonbeleid haalt 19 tot 21 van de 24 raadszetels in 2023–2024',
          headers: ['Regeling / Instrument', 'Raadsbesluit', 'Steun (zetels)', 'Status uitvoering'],
          rows: [
            ['Dorpsgericht Woonplan 2024', '19 maart 2024', '21 / 24', 'Vastgesteld'],
            ['CPO Startersregeling', '14 november 2023', '20 / 24', 'In uitvoering'],
            ['Verruiming Erfsplitsing', '25 juni 2024', '19 / 24', 'Beleidskader actief'],
          ],
          unitAndSource: 'Bron: Raadsinformatiesysteem Steenwijkerland (2023–2024) · Eenheid: Raadszetels (totaal 24)',
        },
      ],
      evidenceQuotes: [
        {
          quote:
            'De gemeenteraad draagt het college op om per kern ten minste één concrete ontwikkellocatie voor betaalbare koop- en huurwoningen voor eigen inwoners aan te wijzen.',
          apaCitation:
            'Gemeenteraad Steenwijkerland. (2024, 19 maart). Motie M24-08 Versnelling Woningbouw Kleine Kernen. Raadsinformatiesysteem Steenwijkerland.',
        },
      ],
      concreteAction: null,
    },
    {
      number: '10.2',
      title: 'Vroegtijdige burgerparticipatie bij ruimtelijke plannen',
      archetype: 'A3_ANALYSIS_MARGIN',
      partyManifestoQuote:
        'Besluitvorming begint bij het dorp zelf: inwoners en dorpsbelangen krijgen vanaf de eerste schets een volwaardige stem in plannen voor hun directe leefomgeving.',
      showConsensusMeter: false,
      consensusPercentage: null,
      consensusContext: '',
      proseParagraphs: [
        'Inwoners vernemen ruimtelijke plannen voor hun directe leefomgeving nog te vaak pas bij de formele terinzagelegging. Zonder verplichte startnotitie aan de voorkant ontstaan achteraf bezwaarprocedures en onnodige vertraging.',
        'Lokale fracties vroegen om een zwaarwegend dorpsadvies vóór het collegebesluit. Enkele coalitiepartners hielden daarentegen vast aan de bestaande consultatienorm om bestuurlijke doorlooptijden te bewaken. Dat spanningsveld bepaalt hoe zwaar dorpsbelangen vanaf 2026 meewegen.',
      ],
      analysisBullets: [],
      marginNotes: [
        {
          kind: 'quote',
          text: '“Inwoners en verenigingen van dorpsbelang moeten aan de voorkant van ruimtelijke keuzes aan tafel zitten.”',
        },
        {
          kind: 'apa',
          text: 'Van der Meer, H. (2025, 11 februari). Notulen Raadsvergadering Ruimtelijke Ordening (nr. 2025-02).',
        },
      ],
      tables: [],
      evidenceQuotes: [
        {
          quote:
            'Inwoners en erkende verenigingen van dorpsbelang moeten aan de voorkant van ruimtelijke keuzes aan tafel zitten, niet pas bij de formele zienswijzeprocedure.',
          apaCitation:
            'Van der Meer, H. (2025, 11 februari). Notulen Raadsvergadering Ruimtelijke Ordening (nr. 2025-02). Gemeente Steenwijkerland.',
        },
      ],
      concreteAction: null,
    },
    {
      number: '10.3',
      title: 'Bereikbaarheid en verdeling van investeringsruimte',
      archetype: 'A5_DECISION_ACTION',
      partyManifestoQuote: '',
      showConsensusMeter: false,
      consensusPercentage: null,
      consensusContext: '',
      proseParagraphs: [
        'Kleine kernen dreigen buiten grote mobiliteitsfondsen te vallen zodra beheerbudgetten onder druk staan. Volgens de meerjarenraming schuift groot onderhoud aan polderwegen sneller door naar latere begrotingsjaren wanneer de rijksbijdrage uit het gemeentefonds terugloopt.',
        'Op papier lijkt uitstel van één begrotingsjaar beheersbaar. In de praktijk verhoogt het achterstallig onderhoud op school- en busroutes de latere herstelkosten voor het buitengebied.',
      ],
      analysisBullets: [],
      marginNotes: [
        {
          kind: 'begrip',
          text: 'Buitengebied: wegenonderhoud en schoolroutes buiten de drie grote kernen.',
        },
        {
          kind: 'apa',
          text: 'Gemeente Steenwijkerland (2024), Programmabegroting 2024–2027.',
        },
      ],
      tables: [],
      evidenceQuotes: [],
      concreteAction: {
        headline: 'Vastleggen van een vaste onderhoudsnorm voor dorps- en polderwegen',
        proposedInstrument: 'Amendement bij Programmabegroting',
        summary:
          'Onafhankelijk Steenwijkerland stelt voor een geoormerkt deelbudget binnen het wegenonderhoud te reserveren voor ontsluitings- en schoolroutes in de kleine kernen, gekoppeld aan halfjaarlijkse voortgangsrapportage.',
      },
    },
  ],
  conclusion: {
    title: 'Conclusie',
    paragraphs: [
      'Over versnelling van kleinschalige woningbouw in de kernen bestaat breed draagvlak van 83% (20 van de 24 raadszetels). De politieke overeenstemming groeide in 2022–2026 door gerichte instrumenten zoals CPO-starterskredieten en verruiming van erfsplitsing.',
      'De beslissende opgave voor 2026–2030 verschuift van algemene ambities naar uitvoering: bindende locatiekeuzes per kern, bescherming van onderhoudsgelden voor polderwegen en vroege inspraak van dorpsbelangen.',
    ],
    concreteAction: {
      headline: 'Uitvoeringsagenda Hoofdstuk 10 voor de nieuwe raadsperiode',
      proposedInstrument: 'Motie & Schriftelijke vragen',
      summary:
        'College verzoeken om per kern één concrete bouwlocatie met netaansluitingstermijn te publiceren en een bindende startnotitie met dorpsbelangen te verankeren in het participatieprotocol.',
    },
  },
  bibliography: [
    'Gemeenteraad Steenwijkerland. (2024, 19 maart). Motie M24-08 Versnelling Woningbouw Kleine Kernen. Raadsinformatiesysteem Steenwijkerland.',
    'Gemeente Steenwijkerland. (2024). Programmabegroting 2024–2027: Investeren in vitale kernen. Steenwijk: Afdeling Bestuurszaken.',
    'Van der Meer, H. (2025, 11 februari). Notulen Raadsvergadering Ruimtelijke Ordening (nr. 2025-02). Gemeente Steenwijkerland.',
  ],
};
