import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
import { PDFDocument } from 'pdf-lib';
import {
  extractBibliographyFromMarkdown,
  isRateLimitOrServiceError,
  isRetryableGeminiError,
  mergePass1Chunks,
  normalizeReportTypography,
  runWithConcurrency,
  splitMarkdownIntoChunks,
  stripBibliographyForLlmPass,
  verifyReportIntegrity,
  withRetry,
  withTimeout,
} from './src/utils/editorialPipeline.ts';
import { normalizeReportData } from './src/utils/reportHelpers.ts';
import { parseGeminiJson } from './src/utils/jsonRepair.ts';
import {
  computePdfPageRanges,
  DEFAULT_PDF_PAGES_PER_BATCH,
  stitchExtractedPdfChunks,
  SUPPORTED_IMPORT_MIME_TYPES,
  stripOuterMarkdownFence,
} from './src/utils/pdfExtraction.ts';
import { parseMarkdownLocally } from './src/utils/localMarkdownParser.ts';
import { AsyncJobStore } from './src/utils/asyncJobs.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const GEMINI_MODEL = 'gemini-2.5-flash';
const PASS2_BATCH_SIZE = 3;
const PDF_PAGES_PER_BATCH = DEFAULT_PDF_PAGES_PER_BATCH;
const PDF_EXTRACT_CONCURRENCY = 2;
const LLM_CONCURRENCY = 3;
const PDF_MULTI_PAGE_TIMEOUT_MS = 75_000;
const GEMINI_CALL_TIMEOUT_MS = 120_000;

function hasValidGeminiApiKey(apiKey?: string): apiKey is string {
  if (!apiKey) return false;
  const trimmed = apiKey.trim();
  if (!trimmed) return false;
  const upper = trimmed.toUpperCase();
  return (
    upper !== 'MY_GEMINI_API_KEY' &&
    upper !== 'PLAK_HIER_JE_GEMINI_API_KEY' &&
    upper !== 'YOUR_GEMINI_API_KEY'
  );
}

interface Pass1Fact {
  factId: string;
  claimWithExactNumbers: string;
  apaKey: string;
}

interface Pass1Quote {
  quoteId: string;
  exactQuote: string;
  apaCitation: string;
}

interface Pass1Table {
  caption: string;
  headers: string[];
  rows: string[][];
  unitAndSource?: string;
}

interface Pass1Section {
  number: string;
  title: string;
  partyManifestoQuote: string;
  exactRatioPercentage: number | null;
  ratioContext: string;
  factIds: string[];
  quoteIds: string[];
  rawText: string;
  tables: Pass1Table[];
}

interface Pass1Result {
  cover: {
    title: string;
    chapterLabel: string;
    subtitle: string;
    author: string;
    locationDate: string;
    website: string;
    dossierCode?: string;
  };
  introductionText: string;
  lockedFacts: Pass1Fact[];
  lockedQuotes: Pass1Quote[];
  sections: Pass1Section[];
  conclusionText: string;
  bibliography: string[];
}

/* ============================================================================
 * PASS 1: VERLIESVRIJE DATA- EN BRONEXTRACTIE (ATOMIC FACT, QUOTE & APA LOCK)
 * ============================================================================ */
const PASS1_SYSTEM_INSTRUCTION = `Je bent een forensisch data-archivaris voor de gemeenteraadsfractie Onafhankelijk Steenwijkerland (gemeente Steenwijkerland).
OPDRACHT: Zet het aangeleverde ruwe Deep Research-rapport (en eventuele verkiezingsprogramma-standpunten) om naar een verliesvrije, compacte JSON-databoom als invoer voor de redactionele stap.

HARDE BEPERKINGEN (ZERO-HALLUCINATION & COMPACTE JSON):
1. Verwijder, verander, rond af of herformuleer GEEN enkel getal, bedrag, percentage, jaartal of meeteenheid (zoals 2.994 of 9,2%).
2. Bewaar UITSLUITEND echte letterlijke citaten van minimaal 6 woorden met een traceerbare externe spreker of gedateerde bron (met volledig auteurs-/organisatienummer én jaartal) uit de brontekst karakter-voor-karakter als apart citaat-object met QuoteID (Q001, Q002...). Extraheer NOOIT gewone zinnen uit het rapport zelf als citaat met "(z.d.)" of met uitsluitend een los voetnootcijfer (zoals "3", "4", "23, 4") of "Sammy van Andel" / "Onafhankelijksteenwijkerland.nl" als bron, en extraheer NOOIT losse kernwoorden van 1 tot 5 woorden.
3. lockedFacts: noteer uitsluitend compacte atomaire feitenregels (max. 1 korte zin per feit) met exacte cijfers/jaartallen/bedragen en APA-sleutel (F001, F002...); herhaal GEEN volledige alinea's in lockedFacts.
4. Zet alle ruwe Markdown-tabellen om naar gestructureerde header- en rij-arrays in tables[] met ALLE kolommen en ALLE rijen intact, zonder cellen samen te voegen of in te korten. Sla lege website-filterbalken, generieke "Kolom | Kolom"-sjablonen, losse legenda's ("Alle stations", "Legenda") én losse X-as-schaalwaarden van staafdiagrammen (zoals "0 | 1.000 | 2.000 | 3.000") over, en voeg vervolgtabellen met identieke koppen samen tot één tabel. Plaats elke infographic-tabel slechts éénmaal bij de hoofdtabelsectie waar hij inhoudelijk thuishoort en laat Markdown-tabelregels weg uit rawText.
5. Voeg GEEN interpretatie of politiek commentaar toe.
6. exactRatioPercentage: vul UITSLUITEND een getal (0-100) in als de brontekst expliciet een echte procentuele verhouding of deel-van-geheel-aandeel geeft (bijv. "20 van 24 raadszetels = 83%" of "57% van ondervraagden is voor"). Gebruik dit NOOIT voor weegfactoren (zoals "factor 1,75 tot 2,0" of "2x"), reistijdmutaties, eurobedragen of willekeurige getallen; laat dit bij twijfel strikt null.
7. partyManifestoQuote: neem uitsluitend tekst uit TEKSTVAK 2 over wanneer dat partijstandpunt inhoudelijk over exact hetzelfde onderwerp gaat als deze sectie. Is TEKSTVAK 2 leeg of gaat het over een ander beleidsterrein, laat partyManifestoQuote strikt leeg "".
8. bibliography: neem alle genummerde bronvermeldingen en volledige URL's uit het bronblok (zoals Geciteerd werk / Literatuurlijst / Bronnen) onverkort over; kort de lijst NOOIT in en verzin NOOIT ontbrekende geraadpleegd-datums of nieuwe bronnen.
9. SECTIENUMMERING & OMSLAG: Behoud uitsluitend de echte doorlopende hoofdstuk- en subsectienummers uit het brondocument (bijv. "1", "1.1", "2", "2.1", ..., "8", "8.1") in strikt oplopende volgorde. Promoveer NOOIT genummerde infographic-kaarten of opsommingskoppen binnen een tekst (zoals "1. Verkiezingsuitslag", "2. Raadsverhouding", "3. ONTWERP-EISEN") tot nieuwe losse secties wanneer zij binnen of direct onder een lopend hoofdstuk vallen (zoals 3.1 of 6); houd die tekst en tabellen onder het lopende (sub)hoofdstuk, verdubbel nooit nummers en sla nooit een bovenliggend hoofdstuknummer over. Als omslag-velden leeg "" zijn, leid titel, ondertitel en dossiercode (bijv. OS-2026) uitsluitend af uit het brondocument — verzin NOOIT "Deel 1 van 8" of "Hoofdstuk 10".`;

const PASS1_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    cover: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        chapterLabel: { type: Type.STRING },
        subtitle: { type: Type.STRING },
        author: { type: Type.STRING },
        locationDate: { type: Type.STRING },
        website: { type: Type.STRING },
        dossierCode: { type: Type.STRING },
      },
      required: ['title', 'chapterLabel', 'subtitle', 'author', 'locationDate', 'website'],
    },
    introductionText: { type: Type.STRING },
    lockedFacts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          factId: { type: Type.STRING },
          claimWithExactNumbers: { type: Type.STRING },
          apaKey: { type: Type.STRING },
        },
        required: ['factId', 'claimWithExactNumbers', 'apaKey'],
      },
    },
    lockedQuotes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          quoteId: { type: Type.STRING },
          exactQuote: { type: Type.STRING },
          apaCitation: { type: Type.STRING },
        },
        required: ['quoteId', 'exactQuote', 'apaCitation'],
      },
    },
    sections: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          number: { type: Type.STRING },
          title: { type: Type.STRING },
          partyManifestoQuote: { type: Type.STRING },
          exactRatioPercentage: { type: Type.NUMBER, nullable: true },
          ratioContext: { type: Type.STRING },
          factIds: { type: Type.ARRAY, items: { type: Type.STRING } },
          quoteIds: { type: Type.ARRAY, items: { type: Type.STRING } },
          rawText: { type: Type.STRING },
          tables: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                caption: { type: Type.STRING },
                headers: { type: Type.ARRAY, items: { type: Type.STRING } },
                rows: {
                  type: Type.ARRAY,
                  items: { type: Type.ARRAY, items: { type: Type.STRING } },
                },
                unitAndSource: { type: Type.STRING },
              },
              required: ['caption', 'headers', 'rows'],
            },
          },
        },
        required: [
          'number',
          'title',
          'partyManifestoQuote',
          'exactRatioPercentage',
          'ratioContext',
          'factIds',
          'quoteIds',
          'rawText',
          'tables',
        ],
      },
    },
    conclusionText: { type: Type.STRING },
    bibliography: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: [
    'cover',
    'introductionText',
    'lockedFacts',
    'lockedQuotes',
    'sections',
    'conclusionText',
    'bibliography',
  ],
};

/* ============================================================================
 * PASS 2: REDACTIONELE VERRIJKING, DE-AI-FICATIE & PAGINA-ARCHETYPEN
 * ============================================================================ */
const PASS2_SYSTEM_INSTRUCTION = `Je bent eindredacteur voor beleidspublicaties van Onafhankelijk Steenwijkerland (gemeente Steenwijkerland), schrijvend met onderzoeksjournalistieke precisie (De Correspondent) en de bestuurlijke helderheid van een professioneel coalitieakkoord.

STIJL- EN RITMEREGELS (DE-AI-FICATIE):
1. BURSTINESS & CADANS: Wissel korte, stootkrachtige zinnen (5-9 woorden) bewust af met gelaagde analytische zinnen (20-28 woorden). Voorkom alinea's waarin 3+ opeenvolgende zinnen dezelfde lengte of zinsopening hebben.
2. VERBODEN AI-WOORDENLIJST (BLACKLIST): Gebruik in GEEN ENKEL veld (ook niet in conclusion of concreteAction) woorden als: bovendien, daarnaast, tevens, enerzijds, anderzijds, in een tijd waarin, het veranderende landschap, fundamenteel, exhaustief, onmiskenbaar, ten diepste, cruciaal, essentieel, diepgaand, de sleutel tot succes, een stap in de goede richting, het is belangrijk om te begrijpen dat, de vraag is niet óf maar hóe.
3. GEEN ANGELSACHSISME OF SYMMETRIE: Vermijd "onderzoekers suggereren..." en afsluitende deelzin-staarten ("...wat bijdraagt aan"). Schrijf actief en grammaticaal zuiver Nederlands (bijv. "het publiek draagvlak" of "publiek draagvlak", nooit "publieke draagvlak"). Vervang repetitieve bullet-lijsten door lopend proza (proseParagraphs) volgens de drietrap: These -> Bewijs -> Bestuurlijke afweging. Behoud hedges waar het onderzoek onzekerheden kent.
4. LAYER-CAKE & PRIORITEITEN: Open elke titel met de 2 belangrijkste informatiedragende woorden. Vul prioritiesBox in introduction met exact 3 beknopte beleidskernen die starten met kernwoord of bedrag.

ARCHETYPEN & CONSENSUSMETER-REGELS:
1. Kies per sectie het passende archetype voor visueel ritme:
   - "A4_DATA_EVIDENCE" zodra een tabel 3+ kolommen telt of meerdere kerncijfers groepeert; geef de tabel een actieve, concluderende titel met kerncijfer en een unitAndSource-regel. Behoud ALLE rijen en ALLE kolommen uit Pass 1 volledig en zonder weglatingen!
   - "A3_ANALYSIS_MARGIN" voor verdiepende analyse met maximaal 2 beknopte marginNotes (max. 25 woorden: "quote", "apa" of "begrip" met inhoudelijke duiding). Herhaal nooit losse termen uit lopende tekst in zowel marginNotes als evidenceQuotes. Wijs nooit meer dan 2 opeenvolgende secties zonder anker toe aan A3.
   - "A5_DECISION_ACTION" als een sectie direct uitmondt in raadswerk, en vul concreteAction aan het einde van conclusie (en relevante actiesecties) met een concreet raadsinstrument (Motie / Amendement / Schriftelijke vragen).
2. showConsensusMeter: zet dit UITSLUITEND op true als Pass 1 voor die sectie een expliciet exactRatioPercentage (getal 0-100) voor een echte zetelverhouding of peilings-/draagvlakratio heeft vastgesteld. Zet showConsensusMeter NOOIT op true voor weegfactoren ("factor 1,75 tot 2,0"), eurobedragen of reistijdpercentages; bij null of twijfel MOET showConsensusMeter false zijn en consensusPercentage null!

STRIKTE FEITEN- EN BRONINTEGRITEIT:
- Vul in lockedFactIdsUsed, lockedQuotesPreserved en lockedApaKeysUsed UITSLUITEND korte ID's/sleutels in (zoals "F001", "Q001", "APA-1"), GEEN volledige geciteerde teksten herhalen!
- Zet interne sleutels zoals "(F001)", "(Q005)", "[F001]" of "[Q001]" NOOIT tussen haakjes in proseParagraphs, marginNotes, analysisBullets, tabellen of evidenceQuotes — voor de lezer zijn die interne ID's verboden!
- Elk getal, percentage, bedrag en jaartal uit Pass 1 MOET ongewijzigd behouden blijven.
- Elke geciteerde uitspraak uit lockedQuotes (min. 6 woorden) blijft karakter-voor-karakter gelijk in evidenceQuotes; plaats NOOIT losse termen van 1-5 woorden, gewone onderzoekszinnen, losse voetnootnummers ("3", "4", "23, 4") of verzonnen "(z.d.)"- / "Sammy van Andel"-verwijzingen in evidenceQuotes of marginNotes.
- partyManifestoQuote blijft strikt leeg ("") als het in Pass 1 leeg was.`;

const PASS2_ITEM_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    number: { type: Type.STRING },
    title: { type: Type.STRING },
    archetype: {
      type: Type.STRING,
      enum: ['A2_OPENING', 'A3_ANALYSIS_MARGIN', 'A4_DATA_EVIDENCE', 'A5_DECISION_ACTION'],
    },
    partyManifestoQuote: { type: Type.STRING },
    showConsensusMeter: { type: Type.BOOLEAN },
    consensusPercentage: { type: Type.NUMBER, nullable: true },
    consensusContext: { type: Type.STRING },
    proseParagraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
    analysisBullets: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          boldLead: { type: Type.STRING },
          text: { type: Type.STRING },
        },
        required: ['boldLead', 'text'],
      },
    },
    marginNotes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          kind: { type: Type.STRING, enum: ['quote', 'apa', 'begrip'] },
          text: { type: Type.STRING },
        },
        required: ['kind', 'text'],
      },
    },
    tables: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          caption: { type: Type.STRING },
          headers: { type: Type.ARRAY, items: { type: Type.STRING } },
          rows: {
            type: Type.ARRAY,
            items: { type: Type.ARRAY, items: { type: Type.STRING } },
          },
          unitAndSource: { type: Type.STRING },
        },
        required: ['caption', 'headers', 'rows'],
      },
    },
    evidenceQuotes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          quote: { type: Type.STRING },
          apaCitation: { type: Type.STRING },
        },
        required: ['quote', 'apaCitation'],
      },
    },
    concreteAction: {
      type: Type.OBJECT,
      nullable: true,
      properties: {
        headline: { type: Type.STRING },
        proposedInstrument: { type: Type.STRING },
        summary: { type: Type.STRING },
      },
      required: ['headline', 'proposedInstrument', 'summary'],
    },
  },
  required: [
    'number',
    'title',
    'archetype',
    'partyManifestoQuote',
    'showConsensusMeter',
    'consensusPercentage',
    'consensusContext',
    'proseParagraphs',
    'analysisBullets',
    'marginNotes',
    'tables',
    'evidenceQuotes',
  ],
};

const PASS2_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    lockedFactIdsUsed: { type: Type.ARRAY, items: { type: Type.STRING } },
    lockedQuotesPreserved: { type: Type.ARRAY, items: { type: Type.STRING } },
    lockedApaKeysUsed: { type: Type.ARRAY, items: { type: Type.STRING } },
    cover: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        chapterLabel: { type: Type.STRING },
        subtitle: { type: Type.STRING },
        author: { type: Type.STRING },
        locationDate: { type: Type.STRING },
        website: { type: Type.STRING },
        dossierCode: { type: Type.STRING },
      },
      required: ['title', 'chapterLabel', 'subtitle', 'author', 'locationDate', 'website'],
    },
    introduction: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        subtitle: { type: Type.STRING },
        prioritiesBox: { type: Type.ARRAY, items: { type: Type.STRING } },
        paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['title', 'subtitle', 'prioritiesBox', 'paragraphs'],
    },
    items: {
      type: Type.ARRAY,
      items: PASS2_ITEM_SCHEMA,
    },
    conclusion: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
        concreteAction: {
          type: Type.OBJECT,
          nullable: true,
          properties: {
            headline: { type: Type.STRING },
            proposedInstrument: { type: Type.STRING },
            summary: { type: Type.STRING },
          },
          required: ['headline', 'proposedInstrument', 'summary'],
        },
      },
      required: ['title', 'paragraphs'],
    },
    bibliography: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: [
    'lockedFactIdsUsed',
    'lockedQuotesPreserved',
    'lockedApaKeysUsed',
    'cover',
    'introduction',
    'items',
    'conclusion',
    'bibliography',
  ],
};

const PASS2_SECTION_BATCH_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    lockedFactIdsUsed: { type: Type.ARRAY, items: { type: Type.STRING } },
    lockedQuotesPreserved: { type: Type.ARRAY, items: { type: Type.STRING } },
    items: {
      type: Type.ARRAY,
      items: PASS2_ITEM_SCHEMA,
    },
  },
  required: ['lockedFactIdsUsed', 'lockedQuotesPreserved', 'items'],
};

async function callGeminiJson<T>({
  ai,
  systemInstruction,
  contents,
  schema,
  label,
  rejectOnMaxTokens = false,
}: {
  ai: GoogleGenAI;
  systemInstruction: string;
  contents: string;
  schema: Record<string, unknown>;
  label: string;
  rejectOnMaxTokens?: boolean;
}): Promise<{ data: T; finishReason?: string; repaired: boolean }> {
  const response = await withRetry(
    () =>
      withTimeout(
        (abortSignal) =>
          ai.models.generateContent({
            model: GEMINI_MODEL,
            contents,
            config: {
              systemInstruction,
              responseMimeType: 'application/json',
              responseSchema: schema,
              temperature: 0.1,
              maxOutputTokens: 65536,
              thinkingConfig: { thinkingBudget: 0 },
              abortSignal,
            },
          }),
        GEMINI_CALL_TIMEOUT_MS,
        `${label} duurde langer dan ${Math.round(GEMINI_CALL_TIMEOUT_MS / 1000)} seconden (time-out).`,
      ),
    {
      maxAttempts: 3,
      baseDelayMs: 1800,
      shouldRetry: (err) => isRetryableGeminiError(err),
      onRetry: (err, attempt, delayMs) => {
        console.warn(
          `[${label}] tijdelijke Gemini-fout bij poging ${attempt} (${err instanceof Error ? err.message : 'fout'}); nieuwe poging over ${delayMs}ms.`,
        );
      },
    },
  );

  const finishReason = response.candidates?.[0]?.finishReason;
  const text = response.text?.trim();
  if (!text) {
    throw new Error(`${label} gaf een leeg antwoord terug (${finishReason ?? 'onbekend'}).`);
  }

  if (finishReason === 'MAX_TOKENS') {
    if (rejectOnMaxTokens) {
      throw new Error(`${label} afgebroken door MAX_TOKENS; opsplitsen vereist.`);
    }
    console.warn(`[${label}] Output bereikte MAX_TOKENS (${text.length} tekens); JSON-herstel wordt uitgevoerd.`);
  }

  const parsed = parseGeminiJson<T>(text);
  if (parsed.repaired) {
    console.warn(`[${label}] Gemini JSON hersteld voor geldige verwerking.`);
  }

  return { data: parsed.data, finishReason, repaired: parsed.repaired };
}

// splitMarkdownIntoChunks en mergePass1Chunks worden gedeeld geïmporteerd uit ./src/utils/editorialPipeline.ts

function buildPass2BatchInput(
  pass1: Pass1Result,
  sectionsSlice: Pass1Section[],
  includeDocumentShell: boolean,
): string {
  const factIdSet = new Set(sectionsSlice.flatMap((s) => s.factIds ?? []));
  const quoteIdSet = new Set(sectionsSlice.flatMap((s) => s.quoteIds ?? []));
  const relevantFacts = (pass1.lockedFacts ?? []).filter(
    (f) => factIdSet.size === 0 || factIdSet.has(f.factId),
  );
  const relevantQuotes = (pass1.lockedQuotes ?? []).filter(
    (q) => quoteIdSet.size === 0 || quoteIdSet.has(q.quoteId),
  );

  if (includeDocumentShell) {
    return JSON.stringify({
      cover: pass1.cover,
      introductionText: pass1.introductionText,
      lockedFacts: relevantFacts,
      lockedQuotes: relevantQuotes,
      sections: sectionsSlice,
      conclusionText: pass1.conclusionText,
      bibliography: pass1.bibliography,
    });
  }

  return JSON.stringify({
    lockedFacts: relevantFacts,
    lockedQuotes: relevantQuotes,
    sections: sectionsSlice,
  });
}

function mapPass1ToVerbatimReport(pass1Data: Pass1Result) {
  const quoteMap = new Map<string, Pass1Quote>(
    (pass1Data.lockedQuotes ?? []).map((q) => [q.quoteId, q]),
  );

  return {
    cover: pass1Data.cover,
    introduction: {
      title: 'Inleiding',
      subtitle: '',
      prioritiesBox: [],
      paragraphs: String(pass1Data.introductionText || '')
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .filter(Boolean),
    },
    items: Array.isArray(pass1Data.sections)
      ? pass1Data.sections.map((s) => {
          const quotes = (s.quoteIds ?? [])
            .map((qid) => quoteMap.get(qid))
            .filter((q): q is Pass1Quote => Boolean(q))
            .map((q) => ({ quote: q.exactQuote, apaCitation: q.apaCitation }));
          return {
            number: s.number,
            title: s.title,
            archetype:
              Array.isArray(s.tables) && s.tables.length > 0
                ? 'A4_DATA_EVIDENCE'
                : 'A3_ANALYSIS_MARGIN',
            partyManifestoQuote: s.partyManifestoQuote || '',
            showConsensusMeter:
              typeof s.exactRatioPercentage === 'number' &&
              Number.isFinite(s.exactRatioPercentage),
            consensusPercentage: s.exactRatioPercentage ?? null,
            consensusContext: s.ratioContext || '',
            proseParagraphs: String(s.rawText || '')
              .split(/\n\s*\n/)
              .map((p) => p.trim())
              .filter(Boolean),
            analysisBullets: [],
            marginNotes: [],
            tables: Array.isArray(s.tables) ? s.tables : [],
            evidenceQuotes: quotes,
            concreteAction: null,
          };
        })
      : [],
    conclusion: {
      title: 'Conclusie',
      paragraphs: String(pass1Data.conclusionText || '')
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .filter(Boolean),
      concreteAction: null,
    },
    bibliography: Array.isArray(pass1Data.bibliography) ? pass1Data.bibliography : [],
  };
}

const PDF_EXTRACTION_INSTRUCTION = `Je bent een forensisch document- en statistiekenanalist voor de gemeenteraadsfractie Onafhankelijk Steenwijkerland.
OPDRACHT: Zet de aangeleverde PDF of afbeelding (inclusief alle ingebedde grafieken, infographics, KPI-blokken, tijdlijnen en meer-koloms tabellen) om naar één volledig, schoon en direct bruikbaar Markdown-onderzoeksdocument voor verdere rapportverwerking.

STRICTE REGELS (VOOR TEKST ÉN VISUELE STATISTIEKEN):
1. LEES ELKE PAGINA IN EXACTE LEESVOLGORDE: Sla geen enkele pagina over en behoud strikt de volgorde van boven naar onder per pagina. Plaats vervolgrijen van een tabel bovenaan een pagina DIRECT bovenaan op die plek (en NOOIT onderaan na de literatuurlijst).
2. DIGITALISEER VISUELE STATISTIEKEN ZONDER UI-RUIS: Zet echte KPI-blokken, staafdiagrammen, trajecttabellen, kostenoverzichten of tijdlijnen om naar nette Markdown-tabellen (\`| Kolom | ... |\`). Sla decoratieve dashboard-filterknoppen, losse legenda's (zoals "Alle stations", "Legenda", "Filter op...") én losse X-as-schaalwaarden onder grafieken (zoals \`0 | 1.000 | 2.000 | 3.000 | 4.000 | 5.000 stemmen\`) over. Geef genummerde infokaarten binnen een sectie GEEN \`##\`-hoofdstukniveau (gebruik \`###\` of vetgedrukte kopjes) zodat hoofdstuknummers doorlopend blijven. Voeg een doorlopende tabel met identieke kolommen over meerdere pagina's samen tot één tabel zonder een tweede kopje.
3. NUL INFORMATIEVERLIES OP CIJFERS: Neem elk getal, bedrag (€), percentage (%), afstand (km), rijtijd (min), DRU-aantal, zetelaantal, stemcijfer, datum en bronvermelding exact en volledig over. Rond NOOIT af en schat NOOIT bij.
4. HERSTEL WOORDGRENZEN & MEER-KOLOMS TABELLEN: Voeg nooit twee woorden samen (schrijf "voldoet juridisch", "direct te", "of fractienaam", "De Blesse", nooit "voldoetjuridisch", "directte", "offractienaam" of "deBlesse"), plaats altijd een spatie na een dubbele punt of komma buiten URL's en decimalen ("Data: Juridisch", "Kieswet, Juridische"), zet bullet-cirkels nooit als "O" vóór tekst ("Q4 2026", nooit "OQ4 2026"), controleer jaartallen ("2020", nooit "22020"), en herstel afgebroken woorden uit PDF-kolommen zonder losse regelbreuken midden in cellen of URL's.
5. CITATEN & BRONNEN: Behoud letterlijke citaten tussen aanhalingstekens (\`"..."\`) intact en neem de volledige bronnenlijst / geciteerde werken onderaan op onder \`## Literatuurlijst\`, met aaneengesloten URL's zonder afgebroken regels.
6. UITVOERFORMAAT: Geef UITSLUITEND schone Markdown terug (met \`#\`, \`##\`, alinea's en \`|\`-tabellen), zonder inleidende chattekst.
7. CODEBLOKKEN & TECHNISCHE SPECS: Als een pagina broncode, SQL-schema's, TypeScript-interfaces, JSON of prompt-sjablonen in een gekleurd of donker codevak bevat, zet die dan compact en exact over in een schoon Markdown-codeblok (\`\`\`sql, \`\`\`typescript, \`\`\`json of \`\`\`), zonder er een Markdown-tabel van te maken en zonder overbodige witregels of herhalingen.`;

function mapGeminiHttpError(
  err: unknown,
  contextLabel: string,
): { statusCode: number; error: string } {
  const message =
    err instanceof Error ? err.message : `Onbekende fout bij ${contextLabel}.`;

  if (message.includes('API_KEY_INVALID') || message.includes('PERMISSION_DENIED')) {
    return {
      statusCode: 403,
      error:
        'De Gemini API-sleutel is ongeldig of geweigerd. Controleer uw sleutel in .env of Settings > Secrets.',
    };
  }
  if (message.includes('RESOURCE_EXHAUSTED') || /\b429\b/.test(message)) {
    return {
      statusCode: 429,
      error: 'API-quotum bereikt (429). Wacht even en probeer het opnieuw.',
    };
  }
  if (/UNAVAILABLE|\b503\b|"code"\s*:\s*503/i.test(message)) {
    return {
      statusCode: 503,
      error: `De Gemini-service is tijdelijk overbelast bij ${contextLabel} (503). Probeer het over enkele seconden opnieuw.`,
    };
  }
  if (
    /time-out|timeout|timed out|abort|DEADLINE_EXCEEDED|"code"\s*:\s*504/i.test(message)
  ) {
    const cleanReason =
      /DEADLINE_EXCEEDED|"code"\s*:\s*504/i.test(message)
        ? 'de Gemini-server reageerde niet binnen de tijdslimiet (504 DEADLINE_EXCEEDED). Probeer het opnieuw of upload het document in kleinere delen.'
        : message;
    return {
      statusCode: 504,
      error: `Time-out bij ${contextLabel}: ${cleanReason}`,
    };
  }
  return {
    statusCode: 500,
    error: `Fout bij ${contextLabel}: ${message}`,
  };
}

async function extractBinaryChunkWithGemini({
  ai,
  mimeType,
  cleanBase64,
  promptText,
  label,
  timeoutMs = GEMINI_CALL_TIMEOUT_MS,
  maxAttempts = 1,
  shouldRetry = isRetryableGeminiError,
  onRetry,
}: {
  ai: GoogleGenAI;
  mimeType: string;
  cleanBase64: string;
  promptText: string;
  label: string;
  timeoutMs?: number;
  maxAttempts?: number;
  shouldRetry?: (err: unknown) => boolean;
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
}): Promise<{ markdown: string; truncated: boolean }> {
  const response = await withRetry(
    () =>
      withTimeout(
        (abortSignal) =>
          ai.models.generateContent({
            model: GEMINI_MODEL,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType,
                    data: cleanBase64,
                  },
                },
                {
                  text: promptText,
                },
              ],
            },
            config: {
              systemInstruction: PDF_EXTRACTION_INSTRUCTION,
              temperature: 0.1,
              maxOutputTokens: 65536,
              thinkingConfig: { thinkingBudget: 0 },
              abortSignal,
            },
          }),
        timeoutMs,
        `${label} duurde langer dan ${Math.round(timeoutMs / 1000)} seconden (time-out).`,
      ),
    {
      maxAttempts,
      baseDelayMs: 2000,
      shouldRetry: (err) => shouldRetry(err),
      onRetry,
    },
  );

  const rawMarkdown = response.text?.trim();
  if (!rawMarkdown) {
    throw new Error(
      `Gemini kon geen inhoud uit ${label} extraheren. Controleer of het bestand leesbaar is.`,
    );
  }

  const markdown = stripOuterMarkdownFence(rawMarkdown);
  const finishReason = response.candidates?.[0]?.finishReason;
  return {
    markdown,
    truncated: finishReason === 'MAX_TOKENS',
  };
}

async function buildSubPdfBase64(
  srcDoc: PDFDocument,
  startPage: number,
  endPage: number,
): Promise<string> {
  const subDoc = await PDFDocument.create();
  const pageIndices: number[] = [];
  for (let p = startPage; p <= endPage; p++) {
    pageIndices.push(p - 1);
  }
  const copiedPages = await subDoc.copyPages(srcDoc, pageIndices);
  for (const page of copiedPages) {
    subDoc.addPage(page);
  }
  const bytes = await subDoc.save();
  return Buffer.from(bytes).toString('base64');
}

async function extractPdfRangeWithBisectFallback({
  ai,
  srcDoc,
  fileName,
  totalPages,
  startPage,
  endPage,
  onProgress,
}: {
  ai: GoogleGenAI;
  srcDoc: PDFDocument;
  fileName: string;
  totalPages: number;
  startPage: number;
  endPage: number;
  onProgress?: (progress: string) => void;
}): Promise<{ markdown: string; truncated: boolean }> {
  const rangeLabel =
    totalPages > 1 ? `pagina ${startPage}–${endPage} van ${totalPages}` : `"${fileName}"`;
  const promptText =
    totalPages > 1
      ? `Dit sub-bestand bevat EXCLUSIEF pagina ${startPage} t/m ${endPage} van in totaal ${totalPages} pagina's uit "${fileName}" (pagina 1 in dit sub-bestand correspondeert met bronpagina ${startPage}; schrijf bij [Visuele statistiek/infographic uit pagina X] altijd het exacte bronpaginanummer tussen ${startPage} en ${endPage}, nooit 'pagina 1' tenzij het echt om bronpagina 1 gaat). Extraheer de volledige tekst, codeblokken, tabellen, grafieken/infographics en geciteerde bronnen strikt in leesvolgorde van boven naar onder. Begint pagina ${startPage} midden in een doorlopende tabel van de vorige pagina, schrijf die vervolgrijen dan direct bovenaan als \`| ... |\`-tabelrijen (zonder ze naar de literatuurlijst te verplaatsen). Herhaal géén hoofdtitel van andere pagina's.`
      : `Extraheer de volledige tekst, alle codeblokken, alle meer-koloms tabellen, én alle visuele statistieken/grafieken/infographics/tijdlijnen uit "${fileName}" naar schoon Markdown. Zorg dat géén enkel getal, eurobedrag, percentage, eenheid of datum verloren gaat.`;

  const isLeafPage = endPage <= startPage;

  try {
    const chunkBase64 =
      startPage === 1 && endPage === totalPages
        ? Buffer.from(await srcDoc.save()).toString('base64')
        : await buildSubPdfBase64(srcDoc, startPage, endPage);

    const single = await extractBinaryChunkWithGemini({
      ai,
      mimeType: 'application/pdf',
      cleanBase64: chunkBase64,
      promptText,
      label: rangeLabel,
      timeoutMs: isLeafPage ? GEMINI_CALL_TIMEOUT_MS : PDF_MULTI_PAGE_TIMEOUT_MS,
      maxAttempts: isLeafPage ? 3 : 2,
      // On multi-page batches, retry transient 429/503 bursts once, but bisect immediately on 504/timeout
      shouldRetry: isLeafPage ? isRetryableGeminiError : isRateLimitOrServiceError,
      onRetry: (err, attempt, delayMs) => {
        console.warn(
          `[PDF extract] ${rangeLabel} tijdelijke fout bij poging ${attempt} (${err instanceof Error ? err.message : 'fout'}); opnieuw over ${delayMs}ms.`,
        );
        if (isLeafPage) {
          onProgress?.(
            `PDF uitlezen: ${rangeLabel} vertraagd (${attempt}/3); wordt opnieuw geprobeerd...`,
          );
        }
      },
    });

    if (!single.truncated || isLeafPage) {
      return single;
    }

    console.warn(
      `[PDF extract] ${rangeLabel} bereikte MAX_TOKENS; bereik wordt automatisch in tweeën gesplitst.`,
    );
    onProgress?.(
      `PDF uitlezen: ${rangeLabel} bevat veel tekst/code en wordt opgesplitst in kleinere delen...`,
    );
  } catch (err) {
    if (isLeafPage) {
      throw err;
    }
    console.warn(
      `[PDF extract] ${rangeLabel} mislukte (${err instanceof Error ? err.message : 'fout'}); bereik wordt opgesplitst.`,
    );
    onProgress?.(
      `PDF uitlezen: ${rangeLabel} wordt opgesplitst in kleinere delen voor snellere verwerking...`,
    );
  }

  // Bisect sequentially so total concurrent Gemini PDF calls never exceeds PDF_EXTRACT_CONCURRENCY
  const mid = Math.floor((startPage + endPage) / 2);
  const left = await extractPdfRangeWithBisectFallback({
    ai,
    srcDoc,
    fileName,
    totalPages,
    startPage,
    endPage: mid,
    onProgress,
  });
  const right = await extractPdfRangeWithBisectFallback({
    ai,
    srcDoc,
    fileName,
    totalPages,
    startPage: mid + 1,
    endPage,
    onProgress,
  });

  return {
    markdown: stitchExtractedPdfChunks([
      { startPage, endPage: mid, markdown: left.markdown },
      { startPage: mid + 1, endPage, markdown: right.markdown },
    ]),
    truncated: left.truncated || right.truncated,
  };
}

async function executePdfExtract(
  params: {
    apiKey: string;
    fileName: string;
    mimeType: string;
    cleanBase64: string;
  },
  onProgress?: (progress: string) => void,
): Promise<{ markdown: string; truncated: boolean }> {
  onProgress?.(`"${params.fileName}" wordt voorbereid voor visuele en tekstuele uitlezing...`);

  const ai = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: {
      timeout: GEMINI_CALL_TIMEOUT_MS,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  if (params.mimeType === 'application/pdf') {
    let srcDoc: PDFDocument | null = null;
    try {
      srcDoc = await PDFDocument.load(Buffer.from(params.cleanBase64, 'base64'), {
        ignoreEncryption: true,
      });
    } catch (loadErr) {
      console.warn('pdf-lib kon PDF niet vooraf inspecteren; valt terug op directe extractie:', loadErr);
    }

    if (srcDoc) {
      const totalPages = srcDoc.getPageCount();
      if (totalPages > PDF_PAGES_PER_BATCH) {
        const ranges = computePdfPageRanges(totalPages, PDF_PAGES_PER_BATCH);
        let completedRanges = 0;
        onProgress?.(
          `PDF telt ${totalPages} pagina's — opgesplitst in ${ranges.length} compacte delen van max. ${PDF_PAGES_PER_BATCH} pagina's...`,
        );

        const extractedChunks = await runWithConcurrency(
          ranges,
          PDF_EXTRACT_CONCURRENCY,
          async (range) => {
            const part = await extractPdfRangeWithBisectFallback({
              ai,
              srcDoc,
              fileName: params.fileName,
              totalPages,
              startPage: range.startPage,
              endPage: range.endPage,
              onProgress,
            });
            completedRanges += 1;
            onProgress?.(
              `PDF uitlezen: ${completedRanges} van ${ranges.length} delen verwerkt (${totalPages} pagina's totaal)...`,
            );
            return {
              startPage: range.startPage,
              endPage: range.endPage,
              markdown: part.markdown,
              truncated: part.truncated,
            };
          },
        );

        return {
          markdown: stitchExtractedPdfChunks(extractedChunks),
          truncated: extractedChunks.some((c) => c.truncated),
        };
      }

      if (totalPages >= 2) {
        onProgress?.(
          `Gemini leest ${totalPages} pagina's (tekst, tabellen en visuele statistieken) uit "${params.fileName}"...`,
        );
        return extractPdfRangeWithBisectFallback({
          ai,
          srcDoc,
          fileName: params.fileName,
          totalPages,
          startPage: 1,
          endPage: totalPages,
          onProgress,
        });
      }
    }
  }

  onProgress?.(`Gemini leest tekst, tabellen en visuele statistieken uit "${params.fileName}"...`);
  return extractBinaryChunkWithGemini({
    ai,
    mimeType: params.mimeType,
    cleanBase64: params.cleanBase64,
    promptText: `Extraheer de volledige tekst, alle codeblokken, alle meer-koloms tabellen, én alle visuele statistieken/grafieken/infographics/tijdlijnen uit "${params.fileName}" naar schoon Markdown. Zorg dat géén enkel getal, eurobedrag, percentage, eenheid of datum verloren gaat.`,
    label: `PDF-extractie "${params.fileName}"`,
    maxAttempts: 3,
    shouldRetry: isRetryableGeminiError,
  });
}

async function executeParseReport(
  params: {
    apiKey?: string;
    rawResearch: string;
    partyManifesto: string;
    metadata: Record<string, unknown>;
    pipelineMode: 'multipass' | 'verbatim' | 'local';
  },
  onProgress?: (progress: string) => void,
) {
  const keyAvailable = hasValidGeminiApiKey(params.apiKey);

  if (params.pipelineMode === 'local' || !keyAvailable) {
    onProgress?.('Rapport wordt lokaal omgezet (zonder API)...');
    const localReport = parseMarkdownLocally(
      params.rawResearch,
      params.partyManifesto,
      params.metadata as Parameters<typeof parseMarkdownLocally>[2],
    );
    const integrity = verifyReportIntegrity(params.rawResearch, localReport);
    return {
      report: localReport,
      integrity,
      modeUsed: 'local' as const,
      fallbackReason: keyAvailable ? undefined : ('no_api_key' as const),
    };
  }

  const ai = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: {
      timeout: GEMINI_CALL_TIMEOUT_MS,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  // Strip deterministische bronnenlijst vooraf zodat 150+ URL's geen Pass 1/2 tokens verspillen
  const { bodyMarkdown, extractedBibliography } = stripBibliographyForLlmPass(params.rawResearch);
  const bibHandledExternally = extractedBibliography.length > 0;

  const buildPass1Prompt = (markdownChunk: string, chunkInfo?: string) =>
    [
      '### METADATA VOOR OMSLAG (behoud deze waarden tenzij leeg):',
      JSON.stringify(params.metadata, null, 2),
      chunkInfo ? `\n### DEELSELECTIE: ${chunkInfo}` : '',
      bibHandledExternally
        ? `\n### BRONNENLIJST: ${extractedBibliography.length} bronvermeldingen zijn al deterministisch veiliggesteld; laat bibliography in deze tussenstap leeg [].`
        : '',
      '',
      '### TEKSTVAK 1 — RUWE GEMINI DEEP RESEARCH OUTPUT (MARKDOWN):',
      markdownChunk,
      '',
      '### TEKSTVAK 2 — VERKIEZINGSPROGRAMMA-STANDPUNTEN (optioneel):',
      params.partyManifesto || '(Niet aangeleverd — laat partyManifestoQuote strikt leeg "")',
    ].join('\n');

  const runPass1ChunkWithSplit = async (
    markdownChunk: string,
    label: string,
    chunkInfo?: string,
  ): Promise<Pass1Result[]> => {
    try {
      const single = await callGeminiJson<Pass1Result>({
        ai,
        systemInstruction: PASS1_SYSTEM_INSTRUCTION,
        contents: buildPass1Prompt(markdownChunk, chunkInfo),
        schema: PASS1_SCHEMA,
        label,
        rejectOnMaxTokens: markdownChunk.length > 6500,
      });
      return [single.data];
    } catch (err) {
      if (markdownChunk.length <= 6500) {
        throw err;
      }
      const subChunks = splitMarkdownIntoChunks(
        markdownChunk,
        Math.max(4500, Math.floor(markdownChunk.length / 2)),
      );
      if (subChunks.length <= 1) {
        throw err;
      }
      console.warn(`[${label}] opgesplitst in ${subChunks.length} subdelen na fout/MAX_TOKENS.`);
      const nested = await runWithConcurrency(subChunks, LLM_CONCURRENCY, async (sub, idx) => {
        const res = await callGeminiJson<Pass1Result>({
          ai,
          systemInstruction: PASS1_SYSTEM_INSTRUCTION,
          contents: buildPass1Prompt(sub, `${chunkInfo ?? label} (${idx + 1}/${subChunks.length})`),
          schema: PASS1_SCHEMA,
          label: `${label}.${idx + 1}`,
        });
        return res.data;
      });
      return nested;
    }
  };

  onProgress?.('Pass 1: bronfeiten, citaten en tabellen verliesvrij extraheren...');
  let pass1Data: Pass1Result;
  const chunks =
    bodyMarkdown.length > 26000
      ? splitMarkdownIntoChunks(bodyMarkdown, 22000)
      : [bodyMarkdown];

  if (chunks.length === 1) {
    try {
      const singleParts = await runPass1ChunkWithSplit(chunks[0], 'Pass 1 (extractie)');
      pass1Data = singleParts.length === 1 ? singleParts[0] : mergePass1Chunks(singleParts);
    } catch (firstErr) {
      const fallbackChunks = splitMarkdownIntoChunks(bodyMarkdown, 11000);
      if (fallbackChunks.length <= 1) {
        throw firstErr;
      }
      console.warn('Pass 1 enkelvoudige extractie onvolledig; schakel over naar parallelle opsplitsing.');
      let completedFallback = 0;
      const results = await runWithConcurrency(
        fallbackChunks,
        LLM_CONCURRENCY,
        async (chunk, i) => {
          const resChunk = await callGeminiJson<Pass1Result>({
            ai,
            systemInstruction: PASS1_SYSTEM_INSTRUCTION,
            contents: buildPass1Prompt(chunk, `Deel ${i + 1} van ${fallbackChunks.length}`),
            schema: PASS1_SCHEMA,
            label: `Pass 1 deel ${i + 1}`,
          });
          completedFallback += 1;
          onProgress?.(`Pass 1: ${completedFallback} van ${fallbackChunks.length} brondelen verwerkt...`);
          return resChunk.data;
        },
      );
      pass1Data = mergePass1Chunks(results);
    }
  } else {
    let completedPass1 = 0;
    onProgress?.(`Pass 1: ${chunks.length} brondelen parallel extraheren...`);
    const chunkNestedResults = await runWithConcurrency(
      chunks,
      LLM_CONCURRENCY,
      async (chunk, i) => {
        const resParts = await runPass1ChunkWithSplit(
          chunk,
          `Pass 1 deel ${i + 1}`,
          `Deel ${i + 1} van ${chunks.length}`,
        );
        completedPass1 += 1;
        onProgress?.(`Pass 1: ${completedPass1} van ${chunks.length} brondelen verwerkt...`);
        return resParts;
      },
    );
    pass1Data = mergePass1Chunks(chunkNestedResults.flat());
  }

  // Deterministische manifesto-guard na Pass 1: leeg Tekstvak 2 = altijd lege partyManifestoQuote
  if (!params.partyManifesto.trim() && Array.isArray(pass1Data.sections)) {
    pass1Data.sections = pass1Data.sections.map((sec) => ({
      ...sec,
      partyManifestoQuote: '',
    }));
  }

  // Deterministische bronherstel-stap: behoud alle genummerde bronnen/URL's uit het brondossier
  const deterministicBib =
    extractedBibliography.length > 0
      ? extractedBibliography
      : extractBibliographyFromMarkdown(params.rawResearch);
  const pass1Bib = (Array.isArray(pass1Data.bibliography) ? pass1Data.bibliography : [])
    .map((entry) => String(entry ?? '').trim())
    .filter(Boolean);
  const reconciledPass1Bib =
    deterministicBib.length > 0 && deterministicBib.length >= pass1Bib.length * 0.85
      ? deterministicBib.length >= pass1Bib.length
        ? deterministicBib
        : pass1Bib
      : pass1Bib.length > 0
        ? pass1Bib
        : deterministicBib;
  pass1Data.bibliography = reconciledPass1Bib;

  let finalReportRaw: unknown;

  if (params.pipelineMode === 'verbatim') {
    finalReportRaw = mapPass1ToVerbatimReport(pass1Data);
  } else {
    onProgress?.('Pass 2: redactionele de-AI-ficatie en pagina-archetypen opbouwen...');
    const allSections = Array.isArray(pass1Data.sections) ? pass1Data.sections : [];
    const firstBatch = allSections.slice(0, PASS2_BATCH_SIZE);
    // Geef geen 150+ bibliografie-URL's mee in Pass 2 als ze al deterministisch zijn vastgelegd
    const pass1ForPass2: Pass1Result =
      reconciledPass1Bib.length > 0 ? { ...pass1Data, bibliography: [] } : pass1Data;

    const pass2First = await callGeminiJson<{
      cover: unknown;
      introduction: unknown;
      items: unknown[];
      conclusion: unknown;
      bibliography: unknown[];
    }>({
      ai,
      systemInstruction: PASS2_SYSTEM_INSTRUCTION,
      contents: buildPass2BatchInput(pass1ForPass2, firstBatch, true),
      schema: PASS2_SCHEMA,
      label: 'Pass 2 (redactionele verrijking)',
    });

    const enrichedItems: unknown[] = Array.isArray(pass2First.data.items)
      ? [...pass2First.data.items]
      : [];

    const remainingSlices: Pass1Section[][] = [];
    for (let offset = PASS2_BATCH_SIZE; offset < allSections.length; offset += PASS2_BATCH_SIZE) {
      remainingSlices.push(allSections.slice(offset, offset + PASS2_BATCH_SIZE));
    }

    if (remainingSlices.length > 0) {
      let completedSections = firstBatch.length;
      onProgress?.(
        `Pass 2: overige ${allSections.length - firstBatch.length} standpunten parallel redigeren (${completedSections}/${allSections.length} klaar)...`,
      );

      const batchResults = await runWithConcurrency(
        remainingSlices,
        LLM_CONCURRENCY,
        async (batchSlice, bIdx) => {
          const batchLabel = `Pass 2 batch ${bIdx + 1}/${remainingSlices.length}`;
          try {
            const batchRes = await callGeminiJson<{ items: unknown[] }>({
              ai,
              systemInstruction: PASS2_SYSTEM_INSTRUCTION,
              contents: buildPass2BatchInput(pass1ForPass2, batchSlice, false),
              schema: PASS2_SECTION_BATCH_SCHEMA,
              label: batchLabel,
              rejectOnMaxTokens: batchSlice.length > 1,
            });
            completedSections += batchSlice.length;
            onProgress?.(
              `Pass 2: ${Math.min(completedSections, allSections.length)} van ${allSections.length} standpunten geredigeerd...`,
            );
            return Array.isArray(batchRes.data.items) ? batchRes.data.items : [];
          } catch (batchErr) {
            if (batchSlice.length <= 1) {
              throw batchErr;
            }
            console.warn(`[${batchLabel}] batch mislukt; verwerkt secties afzonderlijk.`);
            const singleItems: unknown[] = [];
            for (const singleSection of batchSlice) {
              const singleRes = await callGeminiJson<{ items: unknown[] }>({
                ai,
                systemInstruction: PASS2_SYSTEM_INSTRUCTION,
                contents: buildPass2BatchInput(pass1ForPass2, [singleSection], false),
                schema: PASS2_SECTION_BATCH_SCHEMA,
                label: `Pass 2 sectie ${singleSection.number}`,
              });
              if (Array.isArray(singleRes.data.items)) {
                singleItems.push(...singleRes.data.items);
              }
              completedSections += 1;
              onProgress?.(
                `Pass 2: ${Math.min(completedSections, allSections.length)} van ${allSections.length} standpunten geredigeerd...`,
              );
            }
            return singleItems;
          }
        },
      );

      for (const batchItems of batchResults) {
        enrichedItems.push(...batchItems);
      }
    }

    // Bescherm tabellen deterministisch tegen afkapping of kolommenverlies in Pass 2
    const pass1ByNumber = new Map<string, Pass1Section>(
      allSections.map((sec) => [String(sec.number ?? '').trim(), sec]),
    );
    const reconciledItems = enrichedItems.map((rawItem, idx) => {
      if (!rawItem || typeof rawItem !== 'object') return rawItem;
      const itemObj = rawItem as Record<string, unknown>;
      const itemNum = String(itemObj.number ?? '').trim();
      const p1Match = pass1ByNumber.get(itemNum) ?? allSections[idx];
      const safeManifestoQuote =
        !params.partyManifesto.trim() || !p1Match?.partyManifestoQuote?.trim()
          ? ''
          : itemObj.partyManifestoQuote;

      if (!p1Match || !Array.isArray(p1Match.tables) || p1Match.tables.length === 0) {
        return {
          ...itemObj,
          partyManifestoQuote: safeManifestoQuote,
        };
      }

      const p2Tables = Array.isArray(itemObj.tables)
        ? (itemObj.tables as Array<Record<string, unknown>>)
        : [];
      const mergedTables = p1Match.tables.map((p1Table, tIdx) => {
        const p2Table = p2Tables[tIdx];
        if (!p2Table || typeof p2Table !== 'object') {
          return p1Table;
        }
        const p2Headers = Array.isArray(p2Table.headers) ? p2Table.headers : [];
        const p2Rows = Array.isArray(p2Table.rows) ? p2Table.rows : [];
        const lostStructure =
          p2Headers.length < p1Table.headers.length || p2Rows.length < p1Table.rows.length;
        if (!lostStructure) {
          return p2Table;
        }
        return {
          caption:
            typeof p2Table.caption === 'string' && p2Table.caption.trim()
              ? p2Table.caption
              : p1Table.caption,
          headers: p1Table.headers,
          rows: p1Table.rows,
          unitAndSource:
            typeof p2Table.unitAndSource === 'string' && p2Table.unitAndSource.trim()
              ? p2Table.unitAndSource
              : p1Table.unitAndSource,
        };
      });

      return {
        ...itemObj,
        partyManifestoQuote: safeManifestoQuote,
        tables: mergedTables,
      };
    });

    const pass2Bib = (Array.isArray(pass2First.data.bibliography) ? pass2First.data.bibliography : [])
      .map((entry) => String(entry ?? '').trim())
      .filter(Boolean);

    finalReportRaw = {
      cover: pass2First.data.cover,
      introduction: pass2First.data.introduction,
      items: reconciledItems,
      conclusion: pass2First.data.conclusion,
      bibliography: reconciledPass1Bib.length > 0 ? reconciledPass1Bib : pass2Bib,
    };
  }

  onProgress?.('Pass 3: typografie, tabellen, bronnen en getallen controleren...');
  const guardedReport = normalizeReportData(
    finalReportRaw,
    params.metadata as Record<string, string>,
    { hasPartyManifesto: Boolean(params.partyManifesto.trim()) },
  );
  const normalizedTypography = normalizeReportTypography(guardedReport);
  const integrity = verifyReportIntegrity(params.rawResearch, normalizedTypography);

  return {
    report: normalizedTypography,
    integrity,
    modeUsed: params.pipelineMode,
  };
}

function validatePdfExtractBody(body: unknown):
  | { ok: true; fileName: string; mimeType: string; cleanBase64: string; apiKey: string }
  | { ok: false; status: number; error: string } {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!hasValidGeminiApiKey(apiKey)) {
    return {
      ok: false,
      status: 400,
      error:
        "Geen geldige GEMINI_API_KEY geconfigureerd voor visuele PDF-uitlezing. Plak uw onderzoekstekst en tabellen rechtstreeks als Markdown in het tekstvak en kies 'Lokaal (geen API)', of stel een GEMINI_API_KEY in .env in.",
    };
  }

  const parsedBody = (body ?? {}) as {
    fileName?: unknown;
    mimeType?: unknown;
    base64Data?: unknown;
  };
  const fileName =
    typeof parsedBody.fileName === 'string' ? parsedBody.fileName.trim() : 'document.pdf';
  const mimeType =
    typeof parsedBody.mimeType === 'string' ? parsedBody.mimeType.trim().toLowerCase() : '';
  const rawBase64 =
    typeof parsedBody.base64Data === 'string' ? parsedBody.base64Data.trim() : '';
  const cleanBase64 = rawBase64.replace(/^data:[^;]+;base64,/, '');

  if (!SUPPORTED_IMPORT_MIME_TYPES.has(mimeType)) {
    return {
      ok: false,
      status: 400,
      error: 'Alleen PDF-, PNG-, JPG- of WebP-bestanden worden ondersteund.',
    };
  }

  if (!cleanBase64) {
    return {
      ok: false,
      status: 400,
      error: 'Het geüploade bestand is leeg.',
    };
  }

  return { ok: true, fileName, mimeType, cleanBase64, apiKey };
}

function validateParseReportBody(body: unknown):
  | {
      ok: true;
      rawResearch: string;
      partyManifesto: string;
      metadata: Record<string, unknown>;
      pipelineMode: 'multipass' | 'verbatim' | 'local';
    }
  | { ok: false; status: number; error: string } {
  const parsedBody = (body ?? {}) as {
    rawResearch?: unknown;
    partyManifesto?: unknown;
    metadata?: Record<string, unknown>;
    pipelineMode?: unknown;
  };

  const rawResearch =
    typeof parsedBody.rawResearch === 'string' ? parsedBody.rawResearch.trim() : '';
  const partyManifesto =
    typeof parsedBody.partyManifesto === 'string' ? parsedBody.partyManifesto.trim() : '';
  const metadata =
    parsedBody.metadata && typeof parsedBody.metadata === 'object' ? parsedBody.metadata : {};
  const pipelineMode =
    parsedBody.pipelineMode === 'local'
      ? 'local'
      : parsedBody.pipelineMode === 'verbatim'
        ? 'verbatim'
        : 'multipass';

  if (!rawResearch) {
    return {
      ok: false,
      status: 400,
      error: 'Plak eerst de ruwe Gemini Deep Research output voordat u genereert.',
    };
  }

  return { ok: true, rawResearch, partyManifesto, metadata, pipelineMode };
}

async function startServer() {
  const app = express();
  const jobStore = new AsyncJobStore();
  app.use(express.json({ limit: '35mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/jobs/:jobId', (req, res) => {
    const job = jobStore.get(req.params.jobId);
    if (!job) {
      res.status(404).json({
        error: 'Taak niet gevonden of verlopen. Start de verwerking opnieuw.',
      });
      return;
    }
    res.json(job);
  });

  app.post('/api/extract-pdf/start', (req, res) => {
    const validated = validatePdfExtractBody(req.body);
    if (!validated.ok) {
      res.status(validated.status).json({ error: validated.error });
      return;
    }

    const job = jobStore.create(
      'pdf-extract',
      `Bestand "${validated.fileName}" wordt op de achtergrond uitgelezen...`,
    );

    void executePdfExtract(validated, (progress) => {
      jobStore.updateProgress(job.id, progress);
    })
      .then((result) => {
        jobStore.complete(job.id, result);
      })
      .catch((err) => {
        console.error('Async Gemini PDF extract error:', err);
        const mapped = mapGeminiHttpError(err, 'PDF-extractie');
        jobStore.fail(job.id, mapped.error, mapped.statusCode);
      });

    res.status(202).json({ jobId: job.id });
  });

  app.post('/api/extract-pdf', async (req, res) => {
    try {
      const validated = validatePdfExtractBody(req.body);
      if (!validated.ok) {
        res.status(validated.status).json({ error: validated.error });
        return;
      }

      const result = await executePdfExtract(validated);
      res.json(result);
    } catch (err: unknown) {
      console.error('Gemini PDF extract error:', err);
      const mapped = mapGeminiHttpError(err, 'PDF-extractie');
      res.status(mapped.statusCode).json({ error: mapped.error });
    }
  });

  app.post('/api/parse-report/start', async (req, res) => {
    const validated = validateParseReportBody(req.body);
    if (!validated.ok) {
      res.status(validated.status).json({ error: validated.error });
      return;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    const keyAvailable = hasValidGeminiApiKey(apiKey);

    if (validated.pipelineMode === 'local' || !keyAvailable) {
      const immediateResult = await executeParseReport({
        apiKey,
        ...validated,
      });
      res.json({ immediate: true, ...immediateResult });
      return;
    }

    const job = jobStore.create(
      'parse-report',
      'Pass 1 gestart: bronfeiten en citaten worden uitgelezen...',
    );

    void executeParseReport(
      {
        apiKey,
        ...validated,
      },
      (progress) => {
        jobStore.updateProgress(job.id, progress);
      },
    )
      .then((result) => {
        jobStore.complete(job.id, result);
      })
      .catch((err) => {
        console.error('Async Gemini parse error:', err);
        const mapped = mapGeminiHttpError(err, 'Gemini-verwerking');
        jobStore.fail(job.id, mapped.error, mapped.statusCode);
      });

    res.status(202).json({ immediate: false, jobId: job.id });
  });

  app.post('/api/parse-report', async (req, res) => {
    try {
      const validated = validateParseReportBody(req.body);
      if (!validated.ok) {
        res.status(validated.status).json({ error: validated.error });
        return;
      }

      const result = await executeParseReport({
        apiKey: process.env.GEMINI_API_KEY,
        ...validated,
      });
      res.json(result);
    } catch (err: unknown) {
      console.error('Gemini parse error:', err);
      const mapped = mapGeminiHttpError(err, 'Gemini-verwerking');
      res.status(mapped.statusCode).json({ error: mapped.error });
    }
  });

  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
  httpServer.requestTimeout = 10 * 60 * 1000;
}

startServer();
