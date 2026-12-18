import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { PDFDocument } from 'pdf-lib';
import {
  normalizeOslUserClaims,
  OSL_SSO_DEFAULT_CLIENT_ID,
  OSL_SSO_ISSUER,
  OSL_SSO_SCOPE,
  serializeReportDatasetToCsv,
  type OslSsoUserClaims,
} from './src/utils/oslSso.ts';
import {
  AI_CLICHE_BLACKLIST,
  checkBurstiness,
  cleanDeepResearchArtifacts,
  extractBibliographyFromMarkdown,
  findBlacklistMatches,
  isRateLimitOrServiceError,
  isRetryableGeminiError,
  mergePass1Chunks,
  normalizeReportTypography,
  parseConsensusLine,
  protectCodeBlocksForLlm,
  protectDataImagesForLlm,
  restoreCodeBlocksInReport,
  restoreDataImagesInReport,
  runWithConcurrency,
  splitMarkdownIntoChunks,
  stripBibliographyForLlmPass,
  stripHtmlComments,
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
import {
  extractDocumentSkeleton,
  extractLockedTablesFromMarkdown,
  isTableSeparatorLine,
  sanitizeCoverChapterLabel,
  type DocumentSkeleton,
} from './src/utils/documentSkeleton.ts';
import {
  auditAndEnforceSourceGrounding,
  collectRawAuditMarkers,
  mergeAuditMarkers,
} from './src/utils/sourceGrounding.ts';
import { isGenuineSectionConsensusRatio } from './src/utils/groundingRules.ts';
import type { PipelineAuditMetadata, ReportData } from './src/types/report.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const GEMINI_MODEL = 'gemini-4-hydrogen';
const PASS2_BATCH_SIZE = 3;
const PDF_PAGES_PER_BATCH = DEFAULT_PDF_PAGES_PER_BATCH;
const PDF_EXTRACT_CONCURRENCY = 1;
const LLM_CONCURRENCY = 1;
const INTER_CALL_DELAY_MS = 500;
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
4. Zet alle ruwe Markdown-tabellen om naar gestructureerde header- en rij-arrays in tables[] met ALLE kolommen en ALLE rijen intact, zonder cellen samen te voegen of in te korten. Zet een tabeltitel NOOIT als enige gevulde cel in de bovenste kolomkoppenrij met lege buurcellen ("| Titel | | |"): zet de titel in caption en de echte kolomkoppen in headers[]. Sla lege website-filterbalken, generieke "Kolom | Kolom"-sjablonen, losse legenda's ("Alle stations", "Legenda") én losse X-as-schaalwaarden van staafdiagrammen (zoals "0 | 1.000 | 2.000 | 3.000") over, en voeg vervolgtabellen met identieke koppen samen tot één tabel. Plaats elke infographic-tabel slechts éénmaal bij de hoofdtabelsectie waar hij inhoudelijk thuishoort, laat Markdown-tabelregels weg uit rawText en verzin NOOIT "Bron: Deep Research-rapport" in unitAndSource.
5. Voeg GEEN interpretatie of politiek commentaar toe.
6. exactRatioPercentage: vul UITSLUITEND een getal (0-100) in als de brontekst expliciet een echte consensus-, draagvlak-, stem- of opiniepeilingverhouding geeft (zoals "Consensus: 83%", "20 van 24 raadszetels = 83%" of "57% van ondervraagden is voor"). Vul dit NOOIT in voor gewone beleids-, bouw-, bezettings- of ruimtelijke cijfers uit de lopende tekst (zoals "73% betaalbare woningen", "59,9% Natura 2000", "50% voorrang" of "factor 1,75"); laat het in dat geval strikt null.
7. partyManifestoQuote: neem uitsluitend tekst uit TEKSTVAK 2 over wanneer dat partijstandpunt inhoudelijk over exact hetzelfde onderwerp gaat als deze sectie. Is TEKSTVAK 2 leeg of gaat het over een ander beleidsterrein, laat partyManifestoQuote strikt leeg "".
8. bibliography: neem alle genummerde bronvermeldingen en volledige URL's uit het bronblok (zoals Geciteerd werk / Literatuurlijst / Bronnen) onverkort over; kort de lijst NOOIT in en verzin NOOIT ontbrekende geraadpleegd-datums of nieuwe bronnen.
9. SECTIENUMMERING & OMSLAG: Als een vergrendeld sectieskelet is meegegeven, behoud dan EXACT die sectienummers en sectietitels in dezelfde volgorde zonder secties te splitsen, samen te voegen of opnieuw te nummeren. Promoveer NOOIT genummerde infographic-kaarten of opsommingskoppen binnen een tekst (zoals "1. Verkiezingsuitslag", "2. Raadsverhouding", "3. ONTWERP-EISEN", "Concept 3") tot nieuwe losse secties en laat tekst nooit overlopen naar het volgende hoofdstuk. Neem interne verwerkingsblok-aanduidingen NOOIT op in cover.chapterLabel — verzin NOOIT "Deel 1 van 8" of "Hoofdstuk 10".
10. AFBEELDINGEN, CODEBLOKKEN & MOTIE-LIJSTEN: Verwijder of verplaats nooit tijdelijke placeholders zoals [[OS_IMG_1]] of [[OS_CODE_1]], houd eventuele overige codeblokken onverkort in rawText, en laat genummerde beleids-/motiepunten (zoals "1. Motie ...") gewoon als genummerde lijst in rawText staan zonder ze tot quoteId om te bouwen.`;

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
4. LAYER-CAKE & KERNPRIORITEITEN: Open elke titel met de 2 belangrijkste informatiedragende woorden. Vul prioritiesBox in introduction met maximaal 3 beknopte, LETTERLIJK CONTROLEERBARE beleidskernen of kernfeiten uit introductionText of lockedFacts. Gebruik UITSLUITEND cijfers, bedragen (€), percentages en jaartallen die letterlijk in de brontekst staan — verzin NOOIT een bedrag, getal of niet-bestaande prioriteit!

ARCHETYPEN & CONSENSUSMETER-REGELS:
1. Kies per sectie het passende archetype voor visueel ritme:
   - "A4_DATA_EVIDENCE" zodra een tabel 3+ kolommen telt of meerdere kerncijfers groepeert; geef de tabel een actieve, inhoudelijke titel (kopieer NOOIT simpelweg de kolomkoppen als titel!) en een letterlijke unitAndSource-regel alleen voor zover een echte externe bron of eenheid in de tekst staat (schrijf NOOIT "Bron: Deep Research-rapport"). Behoud ALLE rijen en ALLE kolommen uit Pass 1 volledig en zonder weglatingen!
   - "A3_ANALYSIS_MARGIN" voor verdiepende analyse met maximaal 2 beknopte marginNotes (max. 25 woorden: "quote", "apa" of "begrip" met inhoudelijke duiding). Herhaal nooit losse termen uit lopende tekst in zowel marginNotes als evidenceQuotes. Wijs nooit meer dan 2 opeenvolgende secties zonder anker toe aan A3.
   - "A5_DECISION_ACTION" als een sectie direct uitmondt in raadswerk, en vul concreteAction aan het einde van conclusie (en relevante actiesecties) met een concreet raadsinstrument (Motie / Amendement / Schriftelijke vragen).
2. showConsensusMeter: zet dit UITSLUITEND op true als Pass 1 voor die sectie een expliciet exactRatioPercentage (getal 0-100) voor een echte consensusscore, raadszetelverhouding of opiniepeiling heeft vastgesteld. Zet showConsensusMeter NOOIT op true voor gewone beleidscijfers (zoals "73% betaalbaar", "59,9% Natura 2000", "50% voorrang"), weegfactoren ("factor 1,75 tot 2,0"), eurobedragen of reistijdpercentages; bij null of twijfel MOET showConsensusMeter false zijn en consensusPercentage null!

STRIKTE FEITEN- EN BRONINTEGRITEIT:
- Vul in lockedFactIdsUsed, lockedQuotesPreserved en lockedApaKeysUsed UITSLUITEND korte ID's/sleutels in (zoals "F001", "Q001", "APA-1"), GEEN volledige geciteerde teksten herhalen!
- Zet interne sleutels zoals "(F001)", "(Q005)", "[F001]" of "[Q001]" NOOIT tussen haakjes in proseParagraphs, marginNotes, analysisBullets, tabellen of evidenceQuotes — voor de lezer zijn die interne ID's verboden!
- Elk getal, percentage, bedrag en jaartal uit Pass 1 MOET ongewijzigd behouden blijven.
- Elke geciteerde uitspraak uit lockedQuotes (min. 6 woorden) blijft karakter-voor-karakter gelijk in evidenceQuotes; plaats NOOIT meta-beschrijvingen ("Deze productie onderbouwt...", "Daarnaast ondersteunt het verhaal..."), gewone onderzoekszinnen, losse voetnootnummers ("3", "4"), "(z.d.)" of verzonnen "Onafhankelijk Steenwijkerland / Lijst van Andel / Sammy van Andel"-verwijzingen in evidenceQuotes of marginNotes. Verzin NOOIT een jaartal bij een citaat.
- AFBEELDINGEN & CODEBLOKKEN: Bewaar afbeeldingsplaceholders zoals [[OS_IMG_1]] exact op hun plaats als losse alinea in proseParagraphs (vertaal of verwijder ze NOOIT) en bewaar codeblokken (\`\`\`javascript / \`\`\`json) en genummerde motie-/actielijsten intact in proseParagraphs zonder ze tot citaatblokken om te zetten.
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
  onProgress,
}: {
  ai: GoogleGenAI;
  systemInstruction: string;
  contents: string;
  schema: Record<string, unknown>;
  label: string;
  rejectOnMaxTokens?: boolean;
  onProgress?: (progress: string) => void;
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
              maxOutputTokens: 65536,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              abortSignal,
            },
          }),
        GEMINI_CALL_TIMEOUT_MS,
        `${label} duurde langer dan ${Math.round(GEMINI_CALL_TIMEOUT_MS / 1000)} seconden (time-out).`,
      ),
    {
      maxAttempts: 4,
      baseDelayMs: 2000,
      rateLimitBaseDelayMs: 10_000,
      shouldRetry: (err) => isRetryableGeminiError(err),
      onRetry: (err, attempt, delayMs) => {
        const secs = Math.max(1, Math.round(delayMs / 1000));
        console.warn(
          `[${label}] tijdelijke Gemini-fout bij poging ${attempt} (${err instanceof Error ? err.message : 'fout'}); nieuwe poging over ${delayMs}ms.`,
        );
        if (isRateLimitOrServiceError(err)) {
          onProgress?.(
            `${label}: API-limiet/drukte bereikt — automatische herpoging over ${secs}s (${attempt}/3)...`,
          );
        }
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

const VERBATIM_LABEL_PREFIX_REGEX =
  /^(?:\*\*|#{2,6}\s*)?(?:onderbouwing(?:\s*\([^)]+\))?|bewijsvoering(?:\s*(?:&|en)\s*(?:apa-?verwijzing|bronvermelding|bronnen))?|bronvermelding)(?:\*\*)?\s*:\s*(.*)$/i;
const VERBATIM_META_NOT_APPLICABLE_REGEX =
  /^(?:niet\s+van\s+toepassing|geen\s+letterlijk\s+citaat|ontbreken\s+van\s+(?:empirisch|direct)\s+bewijs)/i;

function isSubstantiveVerbatimCitation(citation: string): boolean {
  const trimmed = citation.replace(/[.,;:\s]+$/, '').trim();
  if (!trimmed || trimmed.length < 4) return false;
  if (/^(?:z\.?\s*d\.?|onbekend|niet\s+van\s+toepassing)$/i.test(trimmed)) return false;
  if (/^\d+(?:\s*[,;\-–]\s*\d+)*$/.test(trimmed)) return false;
  const hasUrl = /https?:\/\//i.test(trimmed);
  if (!hasUrl && /^(?:bij|in|op|voor|onder|met|uit|tijdens|inclusief|excl\.?|zie|naar|vanaf|rond)\s+/i.test(trimmed)) {
    return false;
  }
  const alphaCount = (trimmed.match(/[a-zA-ZÀ-ÿ]/g) ?? []).length;
  return alphaCount >= 4 || hasUrl;
}

function extractVerbatimInlineQuotes(line: string): Array<{ quote: string; apaCitation: string }> {
  const results: Array<{ quote: string; apaCitation: string }> = [];
  const regex =
    /[“"„]([^“”"\n]{18,})[”"“]\s*(?:\(([^()\n]{4,140})\)|[—–-]{1,2}\s*([^.\n]+(?:\.[^.\n]+)*))\.?/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    const quote = match[1].trim();
    const citation = (match[2] ?? match[3] ?? '').trim();
    if (!quote || VERBATIM_META_NOT_APPLICABLE_REGEX.test(quote)) continue;
    if (!isSubstantiveVerbatimCitation(citation)) continue;
    results.push({ quote, apaCitation: citation });
  }
  return results;
}

function splitVerbatimProseAndBullets(
  rawText: string,
  stripNumericConsensus = false,
): {
  proseParagraphs: string[];
  analysisBullets: Array<{ boldLead: string; text: string }>;
  recoveredConsensus: { percentage: number; context: string } | null;
  extractedQuotes: Array<{ quote: string; apaCitation: string }>;
} {
  const cleaned = cleanDeepResearchArtifacts(String(rawText || ''));
  const lines = cleaned.replace(/\r\n/g, '\n').split('\n');
  const proseParagraphs: string[] = [];
  const analysisBullets: Array<{ boldLead: string; text: string }> = [];
  const extractedQuotes: Array<{ quote: string; apaCitation: string }> = [];
  let recoveredConsensus: { percentage: number; context: string } | null = null;
  let paraBuffer: string[] = [];
  let inCodeFence = false;
  let fenceLines: string[] = [];

  const flushParagraph = () => {
    if (paraBuffer.length > 0) {
      proseParagraphs.push(paraBuffer.join(' ').trim());
      paraBuffer = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const endsWithHardBreak = /[ \t]{2,}$/.test(line);
    const trimmed = line.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      if (!inCodeFence) {
        flushParagraph();
        inCodeFence = true;
        fenceLines = [line];
      } else {
        fenceLines.push(line);
        proseParagraphs.push(fenceLines.join('\n').trim());
        inCodeFence = false;
        fenceLines = [];
      }
      continue;
    }
    if (inCodeFence) {
      fenceLines.push(line);
      continue;
    }

    if (!trimmed || /^<!--[\s\S]*-->$/.test(trimmed)) {
      flushParagraph();
      continue;
    }

    if (
      /^!\[[^\]]*\]\(data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+\)$/i.test(trimmed) ||
      /^\[\[OS_IMG_\d+\]\]$/.test(trimmed)
    ) {
      flushParagraph();
      proseParagraphs.push(trimmed);
      continue;
    }

    // Never leak Markdown pipe tables into verbatim prose paragraphs (tables live in section.tables)
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      flushParagraph();
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].trim().includes('|')) {
        i++;
      }
      while (
        i < lines.length &&
        (!lines[i].trim() ||
          /^(?:tabel|table|figuur|schema)\s+\d+(?:\.\d+)?\s*[:\-–]/i.test(lines[i].trim()) ||
          /^(?:bron|eenheid|data)\s*:/i.test(lines[i].trim()))
      ) {
        if (!lines[i].trim()) {
          i++;
          continue;
        }
        i++;
      }
      i -= 1;
      continue;
    }

    const parsedConsensus = parseConsensusLine(trimmed);
    if (parsedConsensus) {
      flushParagraph();
      if (parsedConsensus.kind === 'numeric') {
        if (!recoveredConsensus) {
          recoveredConsensus = {
            percentage: parsedConsensus.percentage,
            context: parsedConsensus.context,
          };
        }
        // Always omit redundant numeric consensus prose line when meter is shown
      } else if (!stripNumericConsensus || !recoveredConsensus) {
        proseParagraphs.push(`**Consensus:** ${parsedConsensus.cleanValue}`);
      }
      continue;
    }

    const subheadingMatch = trimmed.match(/^#{2,6}\s+(.+)$/);
    if (subheadingMatch) {
      flushParagraph();
      const cleanSub = subheadingMatch[1].replace(/^\*\*|\*\*$/g, '').trim();
      if (!VERBATIM_LABEL_PREFIX_REGEX.test(`${cleanSub}:`)) {
        proseParagraphs.push(`**${cleanSub}**`);
      }
      continue;
    }

    const labelMatch = trimmed.match(VERBATIM_LABEL_PREFIX_REGEX);
    if (labelMatch) {
      flushParagraph();
      const remainder = labelMatch[1].replace(/^\*\*|\*\*$/g, '').trim();
      if (remainder && !/^niet\s+van\s+toepassing/i.test(remainder)) {
        const inlineQuotes = extractVerbatimInlineQuotes(remainder);
        if (inlineQuotes.length > 0) {
          extractedQuotes.push(...inlineQuotes);
        } else {
          paraBuffer.push(remainder);
        }
      }
      continue;
    }

    const isBlockquoteLine = /^>\s*/.test(trimmed);
    const effectiveTrimmed = isBlockquoteLine ? trimmed.replace(/^>\s*/, '').trim() : trimmed;
    if (!effectiveTrimmed) {
      flushParagraph();
      continue;
    }

    if (isBlockquoteLine && /^\d{1,2}\.?[.)]\s+/.test(effectiveTrimmed)) {
      flushParagraph();
      proseParagraphs.push(effectiveTrimmed.replace(/^(\d{1,2})\)\s+/, '$1. '));
      continue;
    }

    // Literal quote + APA citation line (with optional bullet marker) -> keep in evidenceQuotes, not duplicated in Onderbouwing bullets
    const quoteApaMatch = trimmed.match(
      /^(?:[-*•]\s+|>\s*)?[“"„](.+?)[”"“]\s*[—–-]{1,2}\s*(.+)$/,
    );
    if (quoteApaMatch) {
      const qText = quoteApaMatch[1].trim();
      const apaText = quoteApaMatch[2].trim();
      if (!VERBATIM_META_NOT_APPLICABLE_REGEX.test(qText) && isSubstantiveVerbatimCitation(apaText)) {
        flushParagraph();
        extractedQuotes.push({ quote: qText, apaCitation: apaText });
        continue;
      }
    }

    const inlineQuotes = extractVerbatimInlineQuotes(trimmed);
    if (inlineQuotes.length > 0 && /^(?:[-*•>]\s*)?[“"„]/.test(trimmed)) {
      flushParagraph();
      extractedQuotes.push(...inlineQuotes);
      continue;
    }

    const boldBulletMatch = effectiveTrimmed.match(/^[-*•]\s+\*\*(.+?)\*\*\s*[:\-–]?\s*(.+)$/);
    if (boldBulletMatch) {
      flushParagraph();
      analysisBullets.push({
        boldLead: boldBulletMatch[1].replace(/:$/, '').trim(),
        text: boldBulletMatch[2].trim(),
      });
      continue;
    }

    const plainBulletMatch = effectiveTrimmed.match(/^[-*•]\s+(.+)$/);
    if (plainBulletMatch) {
      flushParagraph();
      const bulletBody = plainBulletMatch[1].trim();
      const colonLeadMatch = bulletBody.match(/^([A-ZÀ-ÖØ-Þ][^:]{2,55}):\s+(.+)$/);
      if (colonLeadMatch) {
        analysisBullets.push({
          boldLead: colonLeadMatch[1].trim(),
          text: colonLeadMatch[2].trim(),
        });
      } else {
        analysisBullets.push({
          boldLead: '',
          text: bulletBody,
        });
      }
      continue;
    }

    paraBuffer.push(effectiveTrimmed);
    if (endsWithHardBreak) {
      flushParagraph();
    }
  }
  if (fenceLines.length > 0) {
    proseParagraphs.push(fenceLines.join('\n').trim());
  }
  flushParagraph();

  return {
    proseParagraphs: proseParagraphs.filter(Boolean),
    analysisBullets,
    recoveredConsensus,
    extractedQuotes,
  };
}

function mapPass1ToVerbatimReport(pass1Data: Pass1Result, skeleton?: DocumentSkeleton) {
  const quoteMap = new Map<string, Pass1Quote>(
    (pass1Data.lockedQuotes ?? []).map((q) => [q.quoteId, q]),
  );

  const parsedIntro = splitVerbatimProseAndBullets(pass1Data.introductionText || '');
  const introTables = (skeleton?.introLockedTables ?? []).map((t) => ({
    caption: t.caption,
    headers: [...t.headers],
    rows: t.rows.map((r) => [...r]),
    unitAndSource: t.unitAndSource,
  }));

  const parsedConclusion = splitVerbatimProseAndBullets(pass1Data.conclusionText || '');
  const conclusionTables = (skeleton?.conclusionLockedTables ?? []).map((t) => ({
    caption: t.caption,
    headers: [...t.headers],
    rows: t.rows.map((r) => [...r]),
    unitAndSource: t.unitAndSource,
  }));

  return {
    cover: pass1Data.cover,
    introduction: {
      title: 'Inleiding',
      subtitle: '',
      prioritiesBox: [],
      paragraphs: parsedIntro.proseParagraphs,
      ...(parsedIntro.analysisBullets.length > 0 ? { bullets: parsedIntro.analysisBullets } : {}),
      ...(introTables.length > 0 ? { tables: introTables } : {}),
    },
    items: Array.isArray(pass1Data.sections)
      ? pass1Data.sections.map((s) => {
          const pass1Quotes = (s.quoteIds ?? [])
            .map((qid) => quoteMap.get(qid))
            .filter((q): q is Pass1Quote => Boolean(q))
            .map((q) => ({ quote: q.exactQuote, apaCitation: q.apaCitation }));
          const hasPass1Ratio =
            typeof s.exactRatioPercentage === 'number' &&
            Number.isFinite(s.exactRatioPercentage);
          const parsedBody = splitVerbatimProseAndBullets(s.rawText || '', hasPass1Ratio);

          const effectiveRatio = hasPass1Ratio
            ? s.exactRatioPercentage!
            : parsedBody.recoveredConsensus?.percentage ?? null;
          const effectiveContext =
            s.ratioContext?.trim() || parsedBody.recoveredConsensus?.context || '';

          const mergedQuotes = [...pass1Quotes];
          const seenQuoteKeys = new Set(
            mergedQuotes.map((q) => q.quote.trim().toLowerCase().slice(0, 60)),
          );
          for (const eq of parsedBody.extractedQuotes) {
            const key = eq.quote.trim().toLowerCase().slice(0, 60);
            if (!seenQuoteKeys.has(key)) {
              seenQuoteKeys.add(key);
              mergedQuotes.push(eq);
            }
          }

          // Suppress Onderbouwing bullets that verbatim-repeat an already extracted evidence quote
          const filteredBullets = parsedBody.analysisBullets.filter((b) => {
            const normBullet = `${b.boldLead} ${b.text}`.trim().toLowerCase();
            return !mergedQuotes.some((q) => {
              const qSlice = q.quote.trim().toLowerCase().slice(0, 48);
              return qSlice.length >= 18 && normBullet.includes(qSlice);
            });
          });

          const marginNotes: Array<{ kind: 'quote' | 'apa' | 'begrip'; text: string }> = [];
          if (mergedQuotes.length > 0) {
            const first = mergedQuotes[0];
            if (first.quote) {
              const words = first.quote.split(/\s+/);
              const shortQuote =
                words.length > 22 ? `${words.slice(0, 22).join(' ')}…` : first.quote;
              marginNotes.push({ kind: 'quote', text: `“${shortQuote}”` });
            }
            if (first.apaCitation) {
              marginNotes.push({ kind: 'apa', text: first.apaCitation });
            }
          }

          return {
            number: s.number,
            title: s.title,
            archetype:
              Array.isArray(s.tables) && s.tables.length > 0
                ? 'A4_DATA_EVIDENCE'
                : 'A3_ANALYSIS_MARGIN',
            partyManifestoQuote: s.partyManifestoQuote || '',
            showConsensusMeter: effectiveRatio !== null,
            consensusPercentage: effectiveRatio,
            consensusContext: effectiveContext,
            proseParagraphs: parsedBody.proseParagraphs,
            analysisBullets: filteredBullets,
            marginNotes,
            tables: Array.isArray(s.tables) ? s.tables : [],
            evidenceQuotes: mergedQuotes,
            concreteAction: null,
          };
        })
      : [],
    conclusion: {
      title: 'Conclusie',
      paragraphs: parsedConclusion.proseParagraphs,
      ...(parsedConclusion.analysisBullets.length > 0
        ? { bullets: parsedConclusion.analysisBullets }
        : {}),
      ...(conclusionTables.length > 0 ? { tables: conclusionTables } : {}),
      concreteAction: null,
    },
    bibliography: Array.isArray(pass1Data.bibliography) ? pass1Data.bibliography : [],
  };
}

const PDF_EXTRACTION_INSTRUCTION = `Je bent een forensisch document- en statistiekenanalist voor de gemeenteraadsfractie Onafhankelijk Steenwijkerland.
OPDRACHT: Zet de aangeleverde PDF of afbeelding (inclusief alle ingebedde grafieken, infographics, KPI-blokken, tijdlijnen en meer-koloms tabellen) om naar één volledig, schoon en direct bruikbaar Markdown-onderzoeksdocument voor verdere rapportverwerking.

STRICTE REGELS (VOOR TEKST ÉN VISUELE STATISTIEKEN):
1. LEES ELKE PAGINA IN EXACTE LEESVOLGORDE: Sla geen enkele pagina over en behoud strikt de volgorde van boven naar onder per pagina. Begint een pagina midden in een doorlopende zin of bullet van de vorige pagina, schrijf dat vervolg dan DIRECT bovenaan zonder nieuwe kop of bulletmarkering erboven; begint een pagina midden in een tabel, schrijf die vervolgrijen dan DIRECT bovenaan als \`| ... |\`.
2. DIGITALISEER VISUELE STATISTIEKEN ZONDER UI-RUIS: Zet echte KPI-blokken, staafdiagrammen, trajecttabellen, kostenoverzichten of tijdlijnen om naar nette Markdown-tabellen (\`| Kolom | ... |\`) met ALLE echte kolomkoppen op rij 1 (plaats een tabeltitel NOOIT als enige cel in de bovenste rij gevolgd door lege kolommen zoals \`| Titel | | |\`). Sla decoratieve dashboard-filterknoppen, losse legenda's (zoals "Alle stations", "Legenda", "Filter op...") én losse X-as-schaalwaarden onder grafieken (zoals \`0 | 1.000 | 2.000 | 3.000 | 4.000 | 5.000 stemmen\`) over. Geef genummerde infokaarten binnen een sectie GEEN \`##\`-hoofdstukniveau (gebruik \`###\` of vetgedrukte kopjes) zodat hoofdstuknummers doorlopend blijven. Voeg een doorlopende tabel met identieke kolommen over meerdere pagina's samen tot één tabel zonder een tweede kopje.
3. NUL INFORMATIEVERLIES OP CIJFERS: Neem elk getal, bedrag (gebruik altijd het echte euroteken \`€\`, nooit \`&euro;\` of \`Euro;\`), percentage (%), afstand (km), rijtijd (min), DRU-aantal, zetelaantal, stemcijfer, datum en bronvermelding exact en volledig over. Rond NOOIT af en schat NOOIT bij.
4. HERSTEL WOORDGRENZEN & MEER-KOLOMS TABELLEN: Voeg nooit twee woorden samen (schrijf "voldoet juridisch", "direct te", "of fractienaam", "De Blesse", nooit "voldoetjuridisch", "directte", "offractienaam" of "deBlesse"), plaats altijd een spatie na een dubbele punt of komma buiten URL's en decimalen ("Data: Juridisch", "Kieswet, Juridische"), zet bullet-cirkels nooit als "O" vóór tekst ("Q4 2026", nooit "OQ4 2026"), controleer jaartallen ("2020", nooit "22020"), en herstel afgebroken woorden uit PDF-kolommen zonder losse regelbreuken midden in cellen of URL's.
5. CITATEN & BRONNEN: Behoud letterlijke citaten tussen aanhalingstekens (\`"..."\`) intact zonder losse voetnoottekens zoals \`¹\` en neem de volledige bronnenlijst / geciteerde werken onderaan op onder \`## Literatuurlijst\`, met aaneengesloten URL's zonder afgebroken regels.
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
      error:
        'API-quotum bereikt (429). Wacht ca. 30–60 seconden voordat u het opnieuw probeert, of kies voor Markdown-invoer "Vormgeven (woordelijk)" / "Lokaal (geen API)" (zonder API-limiet).',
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
              maxOutputTokens: 65536,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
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
      maxAttempts: isLeafPage ? 4 : 3,
      // On multi-page batches, retry transient 429/503 bursts with proper rate-limit backoff, bisect on 504/timeout
      shouldRetry: isLeafPage ? isRetryableGeminiError : isRateLimitOrServiceError,
      onRetry: (err, attempt, delayMs) => {
        const secs = Math.max(1, Math.round(delayMs / 1000));
        console.warn(
          `[PDF extract] ${rangeLabel} tijdelijke fout bij poging ${attempt} (${err instanceof Error ? err.message : 'fout'}); opnieuw over ${delayMs}ms.`,
        );
        if (isRateLimitOrServiceError(err)) {
          onProgress?.(
            `PDF uitlezen: API-limiet bereikt bij ${rangeLabel} — automatische herpoging over ${secs}s...`,
          );
        } else if (isLeafPage) {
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
    const errMsg = err instanceof Error ? err.message : String(err ?? '');
    // Never bisect on 429 quota exhaustion or 403 invalid key — splitting doubles API call volume!
    if (
      isLeafPage ||
      /RESOURCE_EXHAUSTED|\b429\b|API_KEY_INVALID|PERMISSION_DENIED/i.test(errMsg)
    ) {
      throw err;
    }
    console.warn(
      `[PDF extract] ${rangeLabel} mislukte (${errMsg || 'fout'}); bereik wordt opgesplitst.`,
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
          INTER_CALL_DELAY_MS,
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

function buildSkeletonPass1Batches(
  skeleton: DocumentSkeleton,
  maxChars = 20000,
): string[] {
  if (skeleton.sections.length === 0) {
    return splitMarkdownIntoChunks(skeleton.bodyMarkdownWithoutBib, maxChars);
  }

  const batches: string[] = [];
  let bufferParts: string[] = [];
  let bufferLen = 0;

  if (skeleton.introductionMarkdown) {
    const introBlock = `## Inleiding\n${skeleton.introductionMarkdown}`;
    bufferParts.push(introBlock);
    bufferLen += introBlock.length;
  }

  for (const sec of skeleton.sections) {
    const tableNote =
      sec.lockedTables.length > 0
        ? `\n<!-- ${sec.lockedTables.length} tabel(len) vooraf vergrendeld voor sectie ${sec.number} -->`
        : '';
    const secProse = sec.proseMarkdown || sec.rawMarkdown;
    const secBlock = `## ${sec.number} ${sec.title}\n${secProse}${tableNote}`;

    if (bufferLen > 0 && bufferLen + secBlock.length > maxChars) {
      batches.push(bufferParts.join('\n\n'));
      bufferParts = [];
      bufferLen = 0;
    }

    if (secBlock.length > maxChars) {
      const subParts = splitMarkdownIntoChunks(secBlock, maxChars);
      batches.push(...subParts);
    } else {
      bufferParts.push(secBlock);
      bufferLen += secBlock.length;
    }
  }

  if (skeleton.conclusionMarkdown) {
    const concBlock = `## Conclusie\n${skeleton.conclusionMarkdown}`;
    if (bufferLen > 0 && bufferLen + concBlock.length > maxChars) {
      batches.push(bufferParts.join('\n\n'));
      bufferParts = [concBlock];
    } else {
      bufferParts.push(concBlock);
    }
  }

  if (bufferParts.length > 0) {
    batches.push(bufferParts.join('\n\n'));
  }

  return batches.length > 0 ? batches : [skeleton.bodyMarkdownWithoutBib];
}

function stripLeakedPipeTables(rawText: string, sectionTitle: string): string {
  if (!rawText || !rawText.includes('|')) return rawText;
  return extractLockedTablesFromMarkdown(rawText, sectionTitle).proseMarkdown;
}

function reconcilePass1WithSkeleton(
  pass1: Pass1Result,
  skeleton: DocumentSkeleton,
  preserveExactProse = false,
): Pass1Result {
  if (skeleton.sections.length === 0) {
    return {
      ...pass1,
      cover: {
        ...pass1.cover,
        chapterLabel: sanitizeCoverChapterLabel(
          pass1.cover?.chapterLabel || '',
          skeleton.cover.chapterLabel,
        ),
      },
      introductionText:
        preserveExactProse && skeleton.introductionMarkdown.trim()
          ? skeleton.introductionMarkdown
          : stripLeakedPipeTables(pass1.introductionText || '', 'Inleiding'),
      conclusionText:
        preserveExactProse && skeleton.conclusionMarkdown.trim()
          ? skeleton.conclusionMarkdown
          : stripLeakedPipeTables(pass1.conclusionText || '', 'Conclusie'),
    };
  }

  const aiSections = Array.isArray(pass1.sections) ? pass1.sections : [];
  const byNumber = new Map<string, Pass1Section>();
  const byTitle = new Map<string, Pass1Section>();
  for (const sec of aiSections) {
    const numKey = String(sec.number ?? '').trim().replace(/\.$/, '').toLowerCase();
    const titleKey = String(sec.title ?? '').trim().toLowerCase();
    if (numKey && !byNumber.has(numKey)) byNumber.set(numKey, sec);
    if (titleKey && !byTitle.has(titleKey)) byTitle.set(titleKey, sec);
  }

  const lockedSections: Pass1Section[] = skeleton.sections.map((skelSec, idx) => {
    const numKey = skelSec.number.trim().replace(/\.$/, '').toLowerCase();
    const titleKey = skelSec.title.trim().toLowerCase();
    const matched = byNumber.get(numKey) ?? byTitle.get(titleKey) ?? aiSections[idx];

    const mergedTables: Pass1Table[] =
      skelSec.lockedTables.length > 0
        ? skelSec.lockedTables.map((lt, tIdx) => {
            const aiTbl = matched?.tables?.[tIdx];
            return {
              caption:
                aiTbl?.caption && aiTbl.caption.trim()
                  ? aiTbl.caption.trim()
                  : lt.caption,
              headers: [...lt.headers],
              rows: lt.rows.map((r) => [...r]),
              unitAndSource: aiTbl?.unitAndSource?.trim() || lt.unitAndSource,
            };
          })
        : Array.isArray(matched?.tables)
          ? matched.tables
          : [];

    const exactSourceProse = skelSec.proseMarkdown || skelSec.rawMarkdown;
    const candidateRatio =
      typeof matched?.exactRatioPercentage === 'number' &&
      Number.isFinite(matched.exactRatioPercentage)
        ? matched.exactRatioPercentage
        : null;
    const candidateContext = matched?.ratioContext || '';
    const keepRatio = isGenuineSectionConsensusRatio(
      candidateRatio,
      candidateContext,
      skelSec.rawMarkdown,
    );

    const cleanedMatchedRawText =
      matched?.rawText && matched.rawText.trim().length > 40
        ? stripLeakedPipeTables(matched.rawText, skelSec.title)
        : '';

    return {
      number: skelSec.number,
      title: skelSec.title,
      partyManifestoQuote: matched?.partyManifestoQuote || '',
      exactRatioPercentage: keepRatio ? candidateRatio : null,
      ratioContext: keepRatio ? candidateContext : '',
      factIds: Array.isArray(matched?.factIds) ? matched.factIds : [],
      quoteIds: Array.isArray(matched?.quoteIds) ? matched.quoteIds : [],
      rawText:
        preserveExactProse && exactSourceProse.trim()
          ? exactSourceProse
          : cleanedMatchedRawText.trim().length > 40
            ? cleanedMatchedRawText
            : exactSourceProse,
      tables: mergedTables,
    };
  });

  return {
    ...pass1,
    cover: {
      ...pass1.cover,
      title: pass1.cover?.title?.trim() || skeleton.cover.title,
      chapterLabel: sanitizeCoverChapterLabel(
        pass1.cover?.chapterLabel || '',
        skeleton.cover.chapterLabel,
      ),
      subtitle: pass1.cover?.subtitle?.trim() || skeleton.cover.subtitle,
      dossierCode: pass1.cover?.dossierCode?.trim() || skeleton.cover.dossierCode,
    },
    introductionText: stripHtmlComments(
      preserveExactProse && skeleton.introductionMarkdown.trim()
        ? skeleton.introductionMarkdown
        : stripLeakedPipeTables(pass1.introductionText?.trim() || '', 'Inleiding') || skeleton.introductionMarkdown,
    ),
    sections: lockedSections,
    conclusionText: stripHtmlComments(
      preserveExactProse && skeleton.conclusionMarkdown.trim()
        ? skeleton.conclusionMarkdown
        : stripLeakedPipeTables(pass1.conclusionText?.trim() || '', 'Conclusie') || skeleton.conclusionMarkdown,
    ),
  };
}

const TARGETED_REPAIR_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    repairs: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          targetId: { type: Type.STRING },
          paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ['targetId', 'paragraphs'],
      },
    },
  },
  required: ['repairs'],
};

async function runTargetedStyleRepair(
  ai: GoogleGenAI,
  report: ReportData,
): Promise<{ report: ReportData; repairedCount: number }> {
  interface RepairCandidate {
    targetId: string;
    paragraphs: string[];
    issues: string[];
  }

  const candidates: RepairCandidate[] = [];

  const checkBlock = (targetId: string, paragraphs: string[]) => {
    const proseOnly = paragraphs.filter(
      (p) => !/^!\[[^\]]*\]\(data:image\//i.test(p.trim()) && !/^(?:```|~~~)/.test(p.trim()),
    );
    const joined = proseOnly.join('\n');
    const hits = findBlacklistMatches(joined);
    const uniformRuns = proseOnly.filter((p) => checkBurstiness(p).warning).length;
    if (hits.length > 0 || uniformRuns > 0) {
      candidates.push({
        targetId,
        paragraphs,
        issues: [
          ...(hits.length > 0 ? [`Verboden AI-woorden: ${hits.join(', ')}`] : []),
          ...(uniformRuns > 0 ? [`${uniformRuns} monotone alinea('s) zonder ritmevariatie`] : []),
        ],
      });
    }
  };

  checkBlock('introduction', report.introduction.paragraphs);
  report.items.forEach((item, idx) => {
    checkBlock(`item:${idx}`, item.proseParagraphs);
  });
  checkBlock('conclusion', report.conclusion.paragraphs);

  if (candidates.length === 0) {
    return { report, repairedCount: 0 };
  }

  const repairInstruction = `Je bent eindredacteur Nederlands. Herschrijf uitsluitend de aangeleverde alinea's zodat:
1. GEEN ENKEL woord uit deze zwarte lijst voorkomt: ${AI_CLICHE_BLACKLIST.join(', ')}.
2. Elke alinea natuurlijk afwisselt tussen korte stootzinnen (5-9 woorden) en analytische zinnen (18-26 woorden).
3. ELK getal, bedrag, percentage, jaartal en elke eigennaam 100% IDENTIEK blijft.`;

  try {
    const response = await callGeminiJson<{
      repairs: Array<{ targetId: string; paragraphs: string[] }>;
    }>({
      ai,
      systemInstruction: repairInstruction,
      contents: JSON.stringify({ candidates }),
      schema: TARGETED_REPAIR_SCHEMA,
      label: 'Pass 2 gerichte stijlreparatie',
    });

    const repairMap = new Map(
      (response.data.repairs ?? []).map((r) => [r.targetId, r.paragraphs]),
    );
    let repairedCount = 0;

    const pickParagraphs = (targetId: string, original: string[]): string[] => {
      const candidate = repairMap.get(targetId);
      if (!Array.isArray(candidate) || candidate.length === 0) return original;
      const beforeHits = findBlacklistMatches(original.join('\n')).length;
      const afterHits = findBlacklistMatches(candidate.join('\n')).length;
      if (afterHits < beforeHits || (beforeHits === 0 && afterHits === 0)) {
        repairedCount += Math.max(1, beforeHits - afterHits);
        return candidate.map((p) => p.trim()).filter(Boolean);
      }
      return original;
    };

    return {
      report: {
        ...report,
        introduction: {
          ...report.introduction,
          paragraphs: pickParagraphs('introduction', report.introduction.paragraphs),
        },
        items: report.items.map((item, idx) => ({
          ...item,
          proseParagraphs: pickParagraphs(`item:${idx}`, item.proseParagraphs),
        })),
        conclusion: {
          ...report.conclusion,
          paragraphs: pickParagraphs('conclusion', report.conclusion.paragraphs),
        },
      },
      repairedCount,
    };
  } catch (err) {
    console.warn('Gerichte stijlreparatie overgeslagen na fout:', err);
    return { report, repairedCount: 0 };
  }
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
  const sanitizedRawResearch = cleanDeepResearchArtifacts(params.rawResearch);
  const skeleton = extractDocumentSkeleton(
    sanitizedRawResearch,
    params.partyManifesto,
    params.metadata as Parameters<typeof extractDocumentSkeleton>[2],
  );

  if (
    params.pipelineMode === 'local' ||
    !keyAvailable ||
    (params.pipelineMode === 'verbatim' && skeleton.sections.length > 0)
  ) {
    onProgress?.(
      params.pipelineMode === 'verbatim' && keyAvailable
        ? 'Rapport wordt woordelijk en deterministisch in de A4-huisstijl gezet (zonder API-verbruik)...'
        : 'Rapport wordt lokaal omgezet (met vergrendeld skelet en broncontrole)...',
    );
    const localReport = parseMarkdownLocally(
      params.rawResearch,
      params.partyManifesto,
      params.metadata as Parameters<typeof parseMarkdownLocally>[2],
    );
    const grounding = auditAndEnforceSourceGrounding(sanitizedRawResearch, localReport, skeleton, {
      preserveOriginalOnly: true,
    });
    const finalReport = normalizeReportTypography(grounding.report);
    const auditMeta: PipelineAuditMetadata = {
      lockedTableCount: grounding.lockedTableCount,
      intactTableCount: grounding.intactTableCount,
      captionFixesCount: grounding.captionFixesCount,
      repairedPriorities: grounding.repairedPriorities,
      strippedLeakMarkers: grounding.strippedLeakMarkers,
      blockedCitations: grounding.blockedCitations,
      sectionOrderValid: grounding.sectionOrderValid,
      sectionOrderIssues: grounding.sectionOrderIssues,
    };
    const integrity = verifyReportIntegrity(params.rawResearch, finalReport, auditMeta);
    return {
      report: finalReport,
      integrity,
      auditMeta,
      modeUsed: params.pipelineMode === 'verbatim' && keyAvailable ? ('verbatim' as const) : ('local' as const),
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

  const { masked: imgMaskedMarkdown, imageMap } = protectDataImagesForLlm(sanitizedRawResearch);
  const { masked: llmSafeMarkdown, codeMap } = protectCodeBlocksForLlm(imgMaskedMarkdown);
  const llmSkeleton =
    imageMap.size > 0 || codeMap.size > 0
      ? extractDocumentSkeleton(
          llmSafeMarkdown,
          params.partyManifesto,
          params.metadata as Parameters<typeof extractDocumentSkeleton>[2],
        )
      : skeleton;

  const bodyMarkdown = llmSkeleton.bodyMarkdownWithoutBib;
  const extractedBibliography = llmSkeleton.bibliography;
  const bibHandledExternally = extractedBibliography.length > 0;
  const lockedOutlineSummary =
    llmSkeleton.sections.length > 0
      ? llmSkeleton.sections.map((s) => `${s.number} ${s.title}`).join(' | ')
      : '';

  const buildPass1Prompt = (markdownChunk: string, internalBlockNote?: string) =>
    [
      '### METADATA VOOR OMSLAG (behoud deze waarden tenzij leeg):',
      JSON.stringify(params.metadata, null, 2),
      lockedOutlineSummary
        ? `\n### VERGRENDELD HOOFDSTUKSKELET (wijzig deze nummers en titels NOOIT): ${lockedOutlineSummary}`
        : '',
      internalBlockNote
        ? `\n### INTERN VERWERKINGSBLOK (${internalBlockNote} — neem dit label NOOIT op in cover.chapterLabel of titels)`
        : '',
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
    internalNote?: string,
  ): Promise<Pass1Result[]> => {
    try {
      const single = await callGeminiJson<Pass1Result>({
        ai,
        systemInstruction: PASS1_SYSTEM_INSTRUCTION,
        contents: buildPass1Prompt(markdownChunk, internalNote),
        schema: PASS1_SCHEMA,
        label,
        rejectOnMaxTokens: markdownChunk.length > 6500,
        onProgress,
      });
      return [single.data];
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err ?? '');
      if (
        markdownChunk.length <= 6500 ||
        /RESOURCE_EXHAUSTED|\b429\b|API_KEY_INVALID|PERMISSION_DENIED/i.test(errMsg)
      ) {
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
      const nested = await runWithConcurrency(
        subChunks,
        LLM_CONCURRENCY,
        async (sub, idx) => {
          const res = await callGeminiJson<Pass1Result>({
            ai,
            systemInstruction: PASS1_SYSTEM_INSTRUCTION,
            contents: buildPass1Prompt(sub, `subselectie ${idx + 1}/${subChunks.length}`),
            schema: PASS1_SCHEMA,
            label: `${label}.${idx + 1}`,
            onProgress,
          });
          return res.data;
        },
        INTER_CALL_DELAY_MS,
      );
      return nested;
    }
  };

  onProgress?.(
    `Pass 1: skelet (${llmSkeleton.sections.length} secties, ${llmSkeleton.lockedTableCount} tabellen) vergrendeld; bronfeiten en citaten extraheren...`,
  );
  let pass1Data: Pass1Result;
  const chunks =
    llmSkeleton.sections.length > 0
      ? buildSkeletonPass1Batches(llmSkeleton, 20000)
      : bodyMarkdown.length > 26000
        ? splitMarkdownIntoChunks(bodyMarkdown, 22000)
        : [bodyMarkdown];

  if (chunks.length === 1) {
    try {
      const singleParts = await runPass1ChunkWithSplit(chunks[0], 'Pass 1 (extractie)');
      pass1Data = singleParts.length === 1 ? singleParts[0] : mergePass1Chunks(singleParts);
    } catch (firstErr) {
      const firstErrMsg = firstErr instanceof Error ? firstErr.message : String(firstErr ?? '');
      if (/RESOURCE_EXHAUSTED|\b429\b|API_KEY_INVALID|PERMISSION_DENIED/i.test(firstErrMsg)) {
        throw firstErr;
      }
      const fallbackChunks = splitMarkdownIntoChunks(bodyMarkdown, 11000);
      if (fallbackChunks.length <= 1) {
        throw firstErr;
      }
      console.warn('Pass 1 enkelvoudige extractie onvolledig; schakel over naar gepaceerde opsplitsing.');
      let completedFallback = 0;
      const results = await runWithConcurrency(
        fallbackChunks,
        LLM_CONCURRENCY,
        async (chunk, i) => {
          const resChunk = await callGeminiJson<Pass1Result>({
            ai,
            systemInstruction: PASS1_SYSTEM_INSTRUCTION,
            contents: buildPass1Prompt(chunk, `tekstblok ${i + 1}/${fallbackChunks.length}`),
            schema: PASS1_SCHEMA,
            label: `Pass 1 blok ${i + 1}`,
            onProgress,
          });
          completedFallback += 1;
          onProgress?.(`Pass 1: ${completedFallback} van ${fallbackChunks.length} brondelen verwerkt...`);
          return resChunk.data;
        },
        INTER_CALL_DELAY_MS,
      );
      pass1Data = mergePass1Chunks(results);
    }
  } else {
    let completedPass1 = 0;
    onProgress?.(`Pass 1: ${chunks.length} vergrendelde brondelen gepaceerd extraheren...`);
    const chunkNestedResults = await runWithConcurrency(
      chunks,
      LLM_CONCURRENCY,
      async (chunk, i) => {
        const resParts = await runPass1ChunkWithSplit(
          chunk,
          `Pass 1 blok ${i + 1}`,
          `tekstblok ${i + 1}/${chunks.length}`,
        );
        completedPass1 += 1;
        onProgress?.(`Pass 1: ${completedPass1} van ${chunks.length} brondelen verwerkt...`);
        return resParts;
      },
      INTER_CALL_DELAY_MS,
    );
    pass1Data = mergePass1Chunks(chunkNestedResults.flat());
  }

  // Vergrendel hoofdstukboom, ruwe brontekst (in verbatim-modus) & pipe-tabellen deterministisch
  pass1Data = reconcilePass1WithSkeleton(
    pass1Data,
    llmSkeleton,
    params.pipelineMode === 'verbatim',
  );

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
    finalReportRaw = mapPass1ToVerbatimReport(pass1Data, llmSkeleton);
  } else {
    onProgress?.('Pass 2: redactionele de-AI-ficatie en pagina-archetypen opbouwen...');
    const allSections = Array.isArray(pass1Data.sections) ? pass1Data.sections : [];
    const firstBatch = allSections.slice(0, PASS2_BATCH_SIZE);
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
      onProgress,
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
        `Pass 2: overige ${allSections.length - firstBatch.length} standpunten gepaceerd redigeren (${completedSections}/${allSections.length} klaar)...`,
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
              onProgress,
            });
            completedSections += batchSlice.length;
            onProgress?.(
              `Pass 2: ${Math.min(completedSections, allSections.length)} van ${allSections.length} standpunten geredigeerd...`,
            );
            return Array.isArray(batchRes.data.items) ? batchRes.data.items : [];
          } catch (batchErr) {
            const batchErrMsg = batchErr instanceof Error ? batchErr.message : String(batchErr ?? '');
            if (
              batchSlice.length <= 1 ||
              /RESOURCE_EXHAUSTED|\b429\b|API_KEY_INVALID|PERMISSION_DENIED/i.test(batchErrMsg)
            ) {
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
                onProgress,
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
        INTER_CALL_DELAY_MS,
      );

      for (const batchItems of batchResults) {
        enrichedItems.push(...batchItems);
      }
    }

    // Bescherm volgorde, nummers en tabellen deterministisch tegen wijzigingen in Pass 2
    const pass1ByNumber = new Map<string, Pass1Section>(
      allSections.map((sec) => [String(sec.number ?? '').trim(), sec]),
    );
    const reconciledItems = allSections.map((p1Match, idx) => {
      const rawCandidate =
        (enrichedItems[idx] as Record<string, unknown> | undefined) ??
        (enrichedItems.find(
          (entry) =>
            entry &&
            typeof entry === 'object' &&
            String((entry as Record<string, unknown>).number ?? '').trim() === p1Match.number,
        ) as Record<string, unknown> | undefined);

      const itemObj =
        rawCandidate && typeof rawCandidate === 'object'
          ? rawCandidate
          : {
              number: p1Match.number,
              title: p1Match.title,
              proseParagraphs: p1Match.rawText.split(/\n\s*\n/).filter(Boolean),
              tables: p1Match.tables,
            };

      const matchedByNum = pass1ByNumber.get(String(itemObj.number ?? '').trim()) ?? p1Match;
      const safeManifestoQuote =
        !params.partyManifesto.trim() || !matchedByNum.partyManifestoQuote?.trim()
          ? ''
          : itemObj.partyManifestoQuote;

      if (!matchedByNum.tables || matchedByNum.tables.length === 0) {
        return {
          ...itemObj,
          number: p1Match.number,
          partyManifestoQuote: safeManifestoQuote,
        };
      }

      const p2Tables = Array.isArray(itemObj.tables)
        ? (itemObj.tables as Array<Record<string, unknown>>)
        : [];
      const mergedTables = matchedByNum.tables.map((p1Table, tIdx) => {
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
        number: p1Match.number,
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

  onProgress?.('Pass 3: broncheck, quarantaine van nep-citaten en stijlherstel...');
  const preAudit = collectRawAuditMarkers(finalReportRaw, params.rawResearch);
  let guardedReport = normalizeReportData(
    finalReportRaw,
    params.metadata as Record<string, string>,
    { hasPartyManifesto: Boolean(params.partyManifesto.trim()) },
  );
  if (imageMap.size > 0) {
    guardedReport = restoreDataImagesInReport(guardedReport, imageMap, {
      introductionMarkdown: llmSkeleton.introductionMarkdown,
      sectionMarkdowns: llmSkeleton.sections.map((s) => s.proseMarkdown || s.rawMarkdown),
      conclusionMarkdown: llmSkeleton.conclusionMarkdown,
    });
  }
  if (codeMap.size > 0) {
    guardedReport = restoreCodeBlocksInReport(guardedReport, codeMap, {
      introductionMarkdown: llmSkeleton.introductionMarkdown,
      sectionMarkdowns: llmSkeleton.sections.map((s) => s.proseMarkdown || s.rawMarkdown),
      conclusionMarkdown: llmSkeleton.conclusionMarkdown,
    });
  }

  // Begrensde gerichte herstelronde als Pass 2 toch verboden AI-clichés of monotone zinslengtes bevat
  let autoRepairedClichesCount = 0;
  if (params.pipelineMode !== 'verbatim') {
    const styleRepair = await runTargetedStyleRepair(ai, guardedReport);
    guardedReport = styleRepair.report;
    autoRepairedClichesCount = styleRepair.repairedCount;
  }

  const grounding = auditAndEnforceSourceGrounding(sanitizedRawResearch, guardedReport, skeleton, {
    preserveOriginalOnly: params.pipelineMode === 'verbatim',
  });
  const mergedMarkers = mergeAuditMarkers(preAudit, grounding);
  const normalizedTypography = normalizeReportTypography(grounding.report);
  const auditMeta: PipelineAuditMetadata = {
    lockedTableCount: grounding.lockedTableCount,
    intactTableCount: grounding.intactTableCount,
    captionFixesCount: mergedMarkers.captionFixesCount,
    autoRepairedClichesCount,
    repairedPriorities: grounding.repairedPriorities,
    strippedLeakMarkers: mergedMarkers.strippedLeakMarkers,
    blockedCitations: mergedMarkers.blockedCitations,
    sectionOrderValid: grounding.sectionOrderValid,
    sectionOrderIssues: grounding.sectionOrderIssues,
  };
  const integrity = verifyReportIntegrity(params.rawResearch, normalizedTypography, auditMeta);

  return {
    report: normalizedTypography,
    integrity,
    auditMeta,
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

const OSL_ISSUER = (process.env.OSL_SSO_ISSUER || OSL_SSO_ISSUER).replace(/\/+$/, '');
const OSL_CLIENT_ID = (process.env.OSL_SSO_CLIENT_ID || OSL_SSO_DEFAULT_CLIENT_ID).trim();
const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;

interface JwkKeyEntry {
  kid?: string;
  kty: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
  [key: string]: unknown;
}

let cachedJwks: { fetchedAt: number; keys: JwkKeyEntry[] } | null = null;

async function fetchOslJwks(forceRefresh = false): Promise<JwkKeyEntry[]> {
  if (
    !forceRefresh &&
    cachedJwks &&
    Date.now() - cachedJwks.fetchedAt < JWKS_CACHE_TTL_MS &&
    cachedJwks.keys.length > 0
  ) {
    return cachedJwks.keys;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`${OSL_ISSUER}/.well-known/jwks.json`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`JWKS HTTP ${res.status}`);
    }
    const body = (await res.json()) as { keys?: unknown };
    const keys = Array.isArray(body?.keys)
      ? (body.keys.filter((k): k is JwkKeyEntry => Boolean(k && typeof k === 'object')) as JwkKeyEntry[])
      : [];
    cachedJwks = { fetchedAt: Date.now(), keys };
    return keys;
  } finally {
    clearTimeout(timeout);
  }
}

function decodeBase64UrlToBuffer(segment: string): Buffer {
  const b64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

async function verifyRs256JwtOffline(token: string): Promise<OslSsoUserClaims | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(decodeBase64UrlToBuffer(parts[0]).toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    payload = JSON.parse(decodeBase64UrlToBuffer(parts[1]).toString('utf8')) as Record<
      string,
      unknown
    >;
  } catch {
    return null;
  }

  if (header.alg !== 'RS256') return null;
  const iss = typeof payload.iss === 'string' ? payload.iss.replace(/\/+$/, '') : '';
  if (iss !== OSL_ISSUER) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp < nowSec - 30) {
    return null;
  }
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 30) {
    return null;
  }

  let keys: JwkKeyEntry[] = [];
  try {
    keys = await fetchOslJwks(false);
    if (header.kid && !keys.some((k) => k.kid === header.kid)) {
      keys = await fetchOslJwks(true);
    }
  } catch {
    return null;
  }

  const candidateKeys = header.kid
    ? keys.filter((k) => k.kid === header.kid && k.kty === 'RSA')
    : keys.filter((k) => k.kty === 'RSA');

  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
  const signature = decodeBase64UrlToBuffer(parts[2]);

  for (const jwk of candidateKeys) {
    try {
      const publicKey = crypto.createPublicKey({
        key: jwk as unknown as crypto.JsonWebKey,
        format: 'jwk',
      });
      const verified = crypto.verify(
        'RSA-SHA256',
        signingInput,
        publicKey,
        signature,
      );
      if (verified) {
        return normalizeOslUserClaims(payload);
      }
    } catch {
      // Probe next key if present
    }
  }

  return null;
}

async function verifyTokenViaOslEndpoint(token: string): Promise<OslSsoUserClaims | null> {
  for (const endpoint of [`${OSL_ISSUER}/api/auth/verify`, `${OSL_ISSUER}/api/auth/userinfo`]) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(endpoint, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      });
      if (!res.ok) continue;
      const body = (await res.json()) as Record<string, unknown>;
      if (body && typeof body === 'object') {
        if (body.valid === false || body.active === false) return null;
        const userObj =
          body.user && typeof body.user === 'object'
            ? {
                ...(typeof body.scope === 'string' ? { scope: body.scope } : {}),
                ...(Array.isArray(body.scopes) ? { scopes: body.scopes } : {}),
                ...(body.user as Record<string, unknown>),
              }
            : body.claims && typeof body.claims === 'object'
              ? (body.claims as Record<string, unknown>)
              : body;
        return normalizeOslUserClaims(userObj);
      }
    } catch {
      // Try next fallback endpoint
    } finally {
      clearTimeout(timeout);
    }
  }
  return null;
}

function extractBearerToken(req: express.Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match && match[1].trim() ? match[1].trim() : null;
}

async function verifyOslBearerToken(token: string): Promise<OslSsoUserClaims | null> {
  if (!token) return null;
  const offlineClaims = await verifyRs256JwtOffline(token);
  if (offlineClaims) return offlineClaims;
  return verifyTokenViaOslEndpoint(token);
}

function hasRequiredScope(claims: OslSsoUserClaims, requiredScope: string): boolean {
  const scopes = claims.scopes ?? [];
  return scopes.includes(requiredScope);
}

async function requireOslAuth(
  req: express.Request,
  res: express.Response,
  requiredScope?: string,
): Promise<OslSsoUserClaims | null> {
  const token = extractBearerToken(req);
  if (!token) {
    res
      .status(401)
      .setHeader(
        'WWW-Authenticate',
        `Bearer realm="${OSL_ISSUER}", error="invalid_token", error_description="OSL SSO Bearer token vereist"`,
      )
      .json({
        error: 'Niet ingelogd bij OSL SSO. Log eerst in via Onafhankelijk Steenwijkerland SSO.',
        code: 'OSL_SSO_AUTH_REQUIRED',
        issuer: OSL_ISSUER,
      });
    return null;
  }

  const claims = await verifyOslBearerToken(token);
  if (!claims) {
    res
      .status(401)
      .setHeader(
        'WWW-Authenticate',
        `Bearer realm="${OSL_ISSUER}", error="invalid_token", error_description="Ongeldig of verlopen OSL Bearer token"`,
      )
      .json({
        error: 'Uw OSL SSO-sessie is verlopen of ongeldig. Log opnieuw in.',
        code: 'OSL_SSO_TOKEN_INVALID',
        issuer: OSL_ISSUER,
      });
    return null;
  }

  if (requiredScope && !hasRequiredScope(claims, requiredScope)) {
    res.status(403).json({
      error: `Uw OSL-account mist de vereiste export-scope (${requiredScope}).`,
      code: 'OSL_SSO_INSUFFICIENT_SCOPE',
      requiredScope,
    });
    return null;
  }

  return claims;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  const jobStore = new AsyncJobStore();
  app.use(express.json({ limit: '35mb' }));
  app.use(express.urlencoded({ extended: false }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/auth/config', (req, res) => {
    const appUrlEnv = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
    const explicitRedirectUri = (process.env.OSL_SSO_REDIRECT_URI || '').trim();
    const proto =
      (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() ||
      req.protocol ||
      'http';
    const host =
      (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() ||
      req.get('host') ||
      `localhost:${PORT}`;
    const detectedOrigin = appUrlEnv && appUrlEnv !== 'MY_APP_URL' ? appUrlEnv : `${proto}://${host}`;
    res.json({
      issuer: OSL_ISSUER,
      clientId: OSL_CLIENT_ID,
      scope: OSL_SSO_SCOPE,
      redirectUri: explicitRedirectUri || `${detectedOrigin}/sso/callback`,
      explicitRedirectUri: Boolean(explicitRedirectUri),
      authorizeEndpoint: `${OSL_ISSUER}/authorize`,
      tokenEndpoint: `${OSL_ISSUER}/api/auth/token`,
      verifyEndpoint: `${OSL_ISSUER}/api/auth/verify`,
      userinfoEndpoint: `${OSL_ISSUER}/api/auth/userinfo`,
      logoutEndpoint: `${OSL_ISSUER}/sso/logout`,
    });
  });

  app.get('/api/auth/osl/preflight', async (req, res) => {
    const redirectUri =
      typeof req.query.redirect_uri === 'string' ? req.query.redirect_uri.trim() : '';
    const clientId =
      typeof req.query.client_id === 'string' && req.query.client_id.trim()
        ? req.query.client_id.trim()
        : OSL_CLIENT_ID;

    if (!redirectUri) {
      res.status(400).json({ allowed: false, error: 'Ontbrekende redirect_uri parameter.' });
      return;
    }

    try {
      const parsed = new URL(redirectUri);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Invalid protocol');
      }
    } catch {
      res.status(400).json({ allowed: false, error: 'Ongeldige redirect_uri parameter.' });
      return;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
      });
      const upstream = await fetch(`${OSL_ISSUER}/api/sso/client-info?${params.toString()}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      const data = (await upstream.json().catch(() => ({}))) as {
        allowed?: boolean;
        error?: string;
        name?: string;
      };
      res.json({
        allowed: Boolean(upstream.ok && data.allowed),
        error: typeof data.error === 'string' ? data.error : null,
        name: typeof data.name === 'string' ? data.name : null,
        redirectUri,
        clientId,
      });
    } catch {
      res.json({
        allowed: true,
        error: null,
        redirectUri,
        clientId,
      });
    } finally {
      clearTimeout(timeout);
    }
  });

  // Standalone / popup OAuth callback route (/sso/callback) that posts code+state back to opener or SPA root
  app.get(['/sso/callback', '/sso/callback/', '/auth/callback', '/auth/callback/'], (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const error = typeof req.query.error === 'string' ? req.query.error : '';
    const errorDescription =
      typeof req.query.error_description === 'string' ? req.query.error_description : '';

    const payloadJson = JSON.stringify({
      type: 'osl-sso-callback',
      code,
      state,
      error,
      error_description: errorDescription,
      iss: OSL_ISSUER,
    }).replace(/</g, '\\u003c');

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<html lang="nl">
  <head>
    <meta charset="utf-8" />
    <title>OSL SSO Authenticatie — Onafhankelijk Steenwijkerland</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; background: #F2F6F4; color: #143627; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
      .card { background: #fff; border: 1px solid #D9E2DD; border-top: 4px solid #143627; border-radius: 6px; padding: 24px 28px; max-width: 420px; text-align: center; box-shadow: 0 4px 12px rgba(20,54,39,0.08); }
      h1 { font-size: 16px; margin: 0 0 8px; }
      p { font-size: 13px; color: #475569; margin: 0; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>Inloggen via Onafhankelijk Steenwijkerland SSO...</h1>
      <p>Een ogenblik geduld, uw sessie wordt geverifieerd.</p>
    </div>
    <script>
      (function() {
        var data = ${payloadJson};
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(data, window.location.origin);
            window.close();
            return;
          }
        } catch (e) {}
        var q = new URLSearchParams();
        if (data.code) q.set('code', data.code);
        if (data.state) q.set('state', data.state);
        if (data.error) q.set('sso_error', data.error);
        if (data.error_description) q.set('sso_error_description', data.error_description);
        window.location.replace('/?' + q.toString());
      })();
    </script>
  </body>
</html>`);
  });

  // Backend PKCE authorization_code & refresh_token exchange proxy -> POST https://onafhankelijksteenwijkerland.nl/api/auth/token
  app.post(['/api/auth/token', '/api/auth/osl/token'], async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const grantType =
        typeof body.grant_type === 'string' && body.grant_type.trim()
          ? body.grant_type.trim()
          : 'authorization_code';
      const clientId =
        typeof body.client_id === 'string' && body.client_id.trim()
          ? body.client_id.trim()
          : OSL_CLIENT_ID;

      let tokenPayload: Record<string, string>;

      if (grantType === 'refresh_token') {
        const refreshToken =
          typeof body.refresh_token === 'string' ? body.refresh_token.trim() : '';
        if (!refreshToken) {
          res.status(400).json({
            error: 'Ontbrekende refresh_token parameter voor OSL token-vernieuwing.',
          });
          return;
        }
        tokenPayload = {
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: clientId,
        };
      } else if (grantType === 'authorization_code') {
        const code = typeof body.code === 'string' ? body.code.trim() : '';
        const codeVerifier =
          typeof body.code_verifier === 'string' ? body.code_verifier.trim() : '';
        const redirectUri =
          typeof body.redirect_uri === 'string' ? body.redirect_uri.trim() : '';

        if (!code || !codeVerifier || !redirectUri) {
          res.status(400).json({
            error:
              'Ontbrekende OAuth 2.0 PKCE parameters (code, code_verifier of redirect_uri).',
          });
          return;
        }

        try {
          const parsedRedirect = new URL(redirectUri);
          if (parsedRedirect.protocol !== 'https:' && parsedRedirect.protocol !== 'http:') {
            throw new Error('Invalid protocol');
          }
        } catch {
          res.status(400).json({ error: 'Ongeldige redirect_uri parameter.' });
          return;
        }

        tokenPayload = {
          grant_type: 'authorization_code',
          code,
          code_verifier: codeVerifier,
          redirect_uri: redirectUri,
          client_id: clientId,
        };
      } else {
        res.status(400).json({
          error: `Niet-ondersteunde OAuth 2.0 grant_type (${grantType}).`,
        });
        return;
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      let upstreamRes: Response;
      try {
        upstreamRes = await fetch(`${OSL_ISSUER}/api/auth/token`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(tokenPayload),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }

      const rawText = await upstreamRes.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
      } catch {
        parsed = { error: 'Ongeldig antwoord van OSL SSO token endpoint.' };
      }

      if (!upstreamRes.ok || typeof parsed.access_token !== 'string') {
        res.status(upstreamRes.ok ? 401 : upstreamRes.status).json({
          error:
            (typeof parsed.error_description === 'string' && parsed.error_description) ||
            (typeof parsed.error === 'string' && parsed.error) ||
            'Kon autorisatiecode niet inwisselen bij OSL SSO.',
        });
        return;
      }

      const verifiedClaims =
        (await verifyOslBearerToken(parsed.access_token)) ??
        normalizeOslUserClaims(
          parsed.user && typeof parsed.user === 'object'
            ? {
                ...(typeof parsed.scope === 'string' ? { scope: parsed.scope } : {}),
                ...(parsed.user as Record<string, unknown>),
              }
            : parsed,
        );

      res.json({
        ...parsed,
        user: verifiedClaims,
      });
    } catch (err) {
      console.error('OSL SSO token exchange error:', err);
      res.status(500).json({
        error: 'Kon geen verbinding maken met de centrale OSL SSO Identity Provider.',
      });
    }
  });

  app.get(['/api/auth/verify', '/api/auth/osl/me'], async (req, res) => {
    const claims = await requireOslAuth(req, res);
    if (!claims) return;
    res.json({
      valid: true,
      iss: OSL_ISSUER,
      user: claims,
    });
  });

  app.post('/api/auth/verify', async (req, res) => {
    const claims = await requireOslAuth(req, res);
    if (!claims) return;
    res.json({
      valid: true,
      iss: OSL_ISSUER,
      user: claims,
    });
  });

  app.get('/api/auth/userinfo', async (req, res) => {
    const claims = await requireOslAuth(req, res);
    if (!claims) return;
    res.json(claims);
  });

  app.post(['/api/auth/logout', '/api/auth/osl/logout'], async (req, res) => {
    const token = extractBearerToken(req);
    if (token) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        await fetch(`${OSL_ISSUER}/api/auth/logout`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        });
      } catch {
        // Best-effort upstream logout notification
      } finally {
        clearTimeout(timeout);
      }
    }
    res.json({ ok: true });
  });

  // Protected dataset export route: CSV (requires OSL Bearer token with export:csv scope)
  app.post('/api/export/csv', async (req, res) => {
    const claims = await requireOslAuth(req, res, 'export:csv');
    if (!claims) return;

    const body = (req.body ?? {}) as { report?: unknown };
    if (!body.report || typeof body.report !== 'object') {
      res.status(400).json({ error: 'Rapportgegevens ontbreken voor CSV-export.' });
      return;
    }

    const normalized = normalizeReportData(body.report);
    const csvContent = serializeReportDatasetToCsv(normalized);
    const slug = (normalized.cover.dossierCode || 'OS-2026-RAPPORT')
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-');
    const fileName = `${slug}-dataset.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send('\uFEFF' + csvContent);
  });

  // Protected dataset export route: JSON (requires OSL Bearer token with export:json scope)
  app.post('/api/export/json', async (req, res) => {
    const claims = await requireOslAuth(req, res, 'export:json');
    if (!claims) return;

    const body = (req.body ?? {}) as { report?: unknown };
    if (!body.report || typeof body.report !== 'object') {
      res.status(400).json({ error: 'Rapportgegevens ontbreken voor JSON-export.' });
      return;
    }

    const normalized = normalizeReportData(body.report);
    const slug = (normalized.cover.dossierCode || 'OS-2026-RAPPORT')
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-');
    const fileName = `${slug}-rapport.json`;

    const exportPayload = {
      exportedAt: new Date().toISOString(),
      issuer: OSL_ISSUER,
      exportedBy: {
        sub: claims.sub,
        name: claims.name,
        email: claims.email,
        role: claims.role,
      },
      report: normalized,
    };

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(JSON.stringify(exportPayload, null, 2));
  });

  app.get('/api/jobs/:jobId', async (req, res) => {
    const claims = await requireOslAuth(req, res);
    if (!claims) return;
    const job = jobStore.get(req.params.jobId);
    if (!job) {
      res.status(404).json({
        error: 'Taak niet gevonden of verlopen. Start de verwerking opnieuw.',
      });
      return;
    }
    res.json(job);
  });

  app.post('/api/extract-pdf/start', async (req, res) => {
    const claims = await requireOslAuth(req, res);
    if (!claims) return;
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
      const claims = await requireOslAuth(req, res);
      if (!claims) return;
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
    const claims = await requireOslAuth(req, res);
    if (!claims) return;
    const validated = validateParseReportBody(req.body);
    if (!validated.ok) {
      res.status(validated.status).json({ error: validated.error });
      return;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    const keyAvailable = hasValidGeminiApiKey(apiKey);
    const preSanitized =
      validated.pipelineMode === 'verbatim'
        ? cleanDeepResearchArtifacts(validated.rawResearch)
        : '';
    const preSkeleton =
      validated.pipelineMode === 'verbatim' && preSanitized
        ? extractDocumentSkeleton(
            preSanitized,
            validated.partyManifesto,
            validated.metadata as Parameters<typeof extractDocumentSkeleton>[2],
          )
        : null;

    if (
      validated.pipelineMode === 'local' ||
      !keyAvailable ||
      (validated.pipelineMode === 'verbatim' && preSkeleton && preSkeleton.sections.length > 0)
    ) {
      try {
        const immediateResult = await executeParseReport({
          apiKey,
          ...validated,
        });
        res.json({ immediate: true, ...immediateResult });
      } catch (err: unknown) {
        console.error('Immediate parse error:', err);
        const mapped = mapGeminiHttpError(err, 'Rapportopmaak');
        res.status(mapped.statusCode).json({ error: mapped.error });
      }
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
      const claims = await requireOslAuth(req, res);
      if (!claims) return;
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

  app.post('/api/repair-report', async (req, res) => {
    try {
      const claims = await requireOslAuth(req, res);
      if (!claims) return;
      const parsedBody = (req.body ?? {}) as {
        rawResearch?: unknown;
        report?: unknown;
        pipelineMode?: unknown;
      };
      const rawResearch =
        typeof parsedBody.rawResearch === 'string' ? parsedBody.rawResearch : '';
      const pipelineMode =
        parsedBody.pipelineMode === 'multipass'
          ? 'multipass'
          : parsedBody.pipelineMode === 'local'
            ? 'local'
            : 'verbatim';
      if (!parsedBody.report || typeof parsedBody.report !== 'object') {
        res.status(400).json({ error: 'Rapportgegevens ontbreken voor herstel.' });
        return;
      }

      const sanitizedRawResearch = cleanDeepResearchArtifacts(rawResearch);
      const skeleton = sanitizedRawResearch.trim()
        ? extractDocumentSkeleton(sanitizedRawResearch)
        : undefined;
      const preAudit = collectRawAuditMarkers(parsedBody.report, sanitizedRawResearch);
      let candidate = normalizeReportData(parsedBody.report);
      let autoRepairedClichesCount = 0;

      const apiKey = process.env.GEMINI_API_KEY;
      if (pipelineMode === 'multipass' && hasValidGeminiApiKey(apiKey)) {
        const ai = new GoogleGenAI({
          apiKey,
          httpOptions: {
            timeout: GEMINI_CALL_TIMEOUT_MS,
            headers: {
              'User-Agent': 'aistudio-build',
            },
          },
        });
        const styleRepair = await runTargetedStyleRepair(ai, candidate);
        candidate = styleRepair.report;
        autoRepairedClichesCount = styleRepair.repairedCount;
      }

      const grounding = auditAndEnforceSourceGrounding(sanitizedRawResearch, candidate, skeleton, {
        preserveOriginalOnly: pipelineMode !== 'multipass',
      });
      const mergedMarkers = mergeAuditMarkers(preAudit, grounding);
      const normalizedTypography = normalizeReportTypography(grounding.report);
      const auditMeta: PipelineAuditMetadata = {
        lockedTableCount: grounding.lockedTableCount,
        intactTableCount: grounding.intactTableCount,
        captionFixesCount: mergedMarkers.captionFixesCount,
        autoRepairedClichesCount,
        repairedPriorities: grounding.repairedPriorities,
        strippedLeakMarkers: mergedMarkers.strippedLeakMarkers,
        blockedCitations: mergedMarkers.blockedCitations,
        sectionOrderValid: grounding.sectionOrderValid,
        sectionOrderIssues: grounding.sectionOrderIssues,
      };
      const integrity = verifyReportIntegrity(rawResearch, normalizedTypography, auditMeta);

      res.json({
        report: normalizedTypography,
        integrity,
        auditMeta,
      });
    } catch (err: unknown) {
      console.error('Report repair error:', err);
      const mapped = mapGeminiHttpError(err, 'Automatisch herstel');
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
