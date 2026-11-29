import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
import { PDFDocument } from 'pdf-lib';
import {
  extractBibliographyFromMarkdown,
  normalizeReportTypography,
  runWithConcurrency,
  stripBibliographyForLlmPass,
  verifyReportIntegrity,
  withTimeout,
} from './src/utils/editorialPipeline.ts';
import { parseGeminiJson } from './src/utils/jsonRepair.ts';
import {
  computePdfPageRanges,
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
const PDF_PAGES_PER_BATCH = 8;
const LLM_CONCURRENCY = 3;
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
1. Verwijder, verander, rond af of herformuleer GEEN enkel getal, bedrag, percentage, jaartal of meeteenheid.
2. Bewaar UITSLUITEND echte letterlijke citaten van minimaal 6 woorden met een traceerbare spreker of bron uit de brontekst karakter-voor-karakter als apart citaat-object met QuoteID (Q001, Q002...). Extraheer NOOIT losse kernwoorden of korte frasen van 1 tot 5 woorden (zoals "mienskip" of "Den Haag") als citaat, en verzin NOOIT een "(z.d.)"-bronvermelding.
3. lockedFacts: noteer uitsluitend compacte atomaire feitenregels (max. 1 korte zin per feit) met exacte cijfers/jaartallen/bedragen en APA-sleutel (F001, F002...); herhaal GEEN volledige alinea's in lockedFacts.
4. Zet alle ruwe Markdown-tabellen om naar gestructureerde header- en rij-arrays in tables[] met ALLE kolommen en ALLE rijen intact, zonder cellen samen te voegen of in te korten. Laat Markdown-tabelregels weg uit rawText zodat tabellen niet dubbel worden opgeslagen.
5. Voeg GEEN interpretatie of politiek commentaar toe.
6. exactRatioPercentage: vul UITSLUITEND een getal (0-100) in als de brontekst expliciet een berekend aandeel of verhouding vermeldt voor dat punt (vermeld in ratioContext duidelijk of het gaat om een raadszetelverhouding of een publiekspeiling/onderzoekspercentage); laat dit strikt null als er geen exacte cijfermatige ratio in de brontekst staat.
7. partyManifestoQuote: neem uitsluitend tekst uit TEKSTVAK 2 over wanneer dat partijstandpunt inhoudelijk over exact hetzelfde onderwerp gaat als deze sectie. Is TEKSTVAK 2 leeg of gaat het over een ander beleidsterrein, laat partyManifestoQuote strikt leeg "".
8. bibliography: neem alle genummerde bronvermeldingen en volledige URL's uit het bronblok (zoals Geciteerd werk / Literatuurlijst / Bronnen) onverkort over; kort de lijst NOOIT in en verzin NOOIT ontbrekende geraadpleegd-datums of nieuwe bronnen.`;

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
2. showConsensusMeter: zet dit UITSLUITEND op true als Pass 1 voor die sectie een expliciet exactRatioPercentage (getal 0-100) uit de brontekst heeft vastgesteld. Vermeld in consensusContext expliciet de aard van het cijfer (bijv. "20 van 24 raadszetels" of "57% van de ondervraagde Nederlanders in Ipsos I&O-peiling"). Bij null of ontbrekende ratio MOET showConsensusMeter false zijn en consensusPercentage null!

STRIKTE FEITEN- EN BRONINTEGRITEIT:
- Vul in lockedFactIdsUsed, lockedQuotesPreserved en lockedApaKeysUsed UITSLUITEND korte ID's/sleutels in (zoals "F001", "Q001", "APA-1"), GEEN volledige geciteerde teksten herhalen!
- Elk getal, percentage, bedrag en jaartal uit Pass 1 MOET ongewijzigd behouden blijven.
- Elke geciteerde uitspraak uit lockedQuotes (min. 6 woorden) blijft karakter-voor-karakter gelijk in evidenceQuotes; plaats NOOIT losse termen van 1-5 woorden of verzonnen "(z.d.)"-verwijzingen in evidenceQuotes.
- partyManifestoQuote blijft leeg ("") als het in Pass 1 leeg was.`;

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
  const response = await withTimeout(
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

function splitMarkdownIntoChunks(rawMarkdown: string, maxChars = 18000): string[] {
  if (rawMarkdown.length <= maxChars) return [rawMarkdown];
  const lines = rawMarkdown.split('\n');
  const chunks: string[] = [];
  let current = '';

  for (const line of lines) {
    const isHeading = /^#{1,3}\s+/.test(line);
    if (isHeading && current.length > maxChars * 0.65) {
      chunks.push(current.trim());
      current = `${line}\n`;
    } else if (current.length + line.length + 1 > maxChars && current.trim().length > 0) {
      chunks.push(current.trim());
      current = `${line}\n`;
    } else {
      current += `${line}\n`;
    }
  }
  if (current.trim().length > 0) {
    chunks.push(current.trim());
  }
  return chunks.length > 0 ? chunks : [rawMarkdown];
}

function mergePass1Chunks(chunks: Pass1Result[]): Pass1Result {
  const first = chunks[0];
  const seenSections = new Set<string>();
  const mergedSections: Pass1Section[] = [];
  const mergedFacts: Pass1Fact[] = [];
  const mergedQuotes: Pass1Quote[] = [];
  const mergedBib = new Set<string>();
  let intro = first.introductionText || '';
  let conclusion = '';

  for (const chunk of chunks) {
    if (!intro && chunk.introductionText) intro = chunk.introductionText;
    if (chunk.conclusionText) conclusion = chunk.conclusionText;
    for (const f of chunk.lockedFacts ?? []) {
      mergedFacts.push(f);
    }
    for (const q of chunk.lockedQuotes ?? []) {
      mergedQuotes.push(q);
    }
    for (const s of chunk.sections ?? []) {
      const key = `${s.number}::${s.title}`.toLowerCase();
      if (!seenSections.has(key)) {
        seenSections.add(key);
        mergedSections.push(s);
      }
    }
    for (const b of chunk.bibliography ?? []) {
      if (b?.trim()) mergedBib.add(b.trim());
    }
  }

  return {
    cover: first.cover,
    introductionText: intro,
    lockedFacts: mergedFacts,
    lockedQuotes: mergedQuotes,
    sections: mergedSections,
    conclusionText: conclusion || first.conclusionText || '',
    bibliography: Array.from(mergedBib),
  };
}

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
1. LEES ELKE PAGINA VISUEEL EN TEKSTUEEL: Sla geen enkele pagina over. Veel pagina's bevatten statistieken, staafdiagrammen, kostenvergelijkingen, routetrajecten of tijdlijnen als afbeelding zonder selecteerbare tekstlaag — lees álle cijfers en labels rechtstreeks uit het beeld.
2. DIGITALISEER ALLE VISUELE STATISTIEKEN NAAR MARKDOWN-TABELLEN: Zet elk KPI-blok, staafdiagram, trajecttabel, kostenoverzicht of tijdlijn om naar een nette Markdown-tabel (\`| Kolom | ... |\`) direct onder het bijbehorende hoofdstuk of kopje, voorafgegaan door \`[Visuele statistiek/infographic uit pagina X]\`.
3. NUL INFORMATIEVERLIES OP CIJFERS: Neem elk getal, bedrag (€), percentage (%), afstand (km), rijtijd (min), DRU-aantal, zetelaantal, stemcijfer, datum en bronvermelding exact en volledig over. Rond NOOIT af en schat NOOIT bij.
4. MEER-KOLOMS TABELLEN & VOETNOTEN: Herstel afgebroken woorden uit PDF-kolommen (zoals "portefeuil-le" -> "portefeuille") en breng meer-koloms tabellen samen tot zuivere Markdown-tabellen zonder losse regelbreuken midden in cellen.
5. CITATEN & BRONNEN: Behoud letterlijke citaten tussen aanhalingstekens (\`"..."\`) intact en neem de volledige bronnenlijst / geciteerde werken onderaan op onder \`## Literatuurlijst\`.
6. UITVOERFORMAAT: Geef UITSLUITEND schone Markdown terug (met \`#\`, \`##\`, alinea's en \`|\`-tabellen), zonder inleidende chattekst.`;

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
  if (message.includes('RESOURCE_EXHAUSTED') || message.includes('429')) {
    return {
      statusCode: 429,
      error: 'API-quotum bereikt (429). Wacht even en probeer het opnieuw.',
    };
  }
  if (
    /time-out|timeout|timed out|abort/i.test(message)
  ) {
    return {
      statusCode: 504,
      error: `Time-out bij ${contextLabel}: ${message}`,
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
}: {
  ai: GoogleGenAI;
  mimeType: string;
  cleanBase64: string;
  promptText: string;
  label: string;
}): Promise<{ markdown: string; truncated: boolean }> {
  const response = await withTimeout(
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
    GEMINI_CALL_TIMEOUT_MS,
    `${label} duurde langer dan ${Math.round(GEMINI_CALL_TIMEOUT_MS / 1000)} seconden (time-out).`,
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
}: {
  ai: GoogleGenAI;
  srcDoc: PDFDocument;
  fileName: string;
  totalPages: number;
  startPage: number;
  endPage: number;
}): Promise<{ markdown: string; truncated: boolean }> {
  const rangeLabel =
    totalPages > 1 ? `pagina ${startPage}–${endPage} van ${totalPages}` : `"${fileName}"`;
  const promptText =
    totalPages > 1
      ? `Dit is paginabereik ${startPage} t/m ${endPage} van in totaal ${totalPages} pagina's uit "${fileName}". Extraheer UITSLUITEND de volledige tekst, alle meer-koloms tabellen, grafieken/infographics én eventuele geciteerde bronnen van deze pagina's naar schoon Markdown. Gebruik exact paginanummers ${startPage}–${endPage} bij '[Visuele statistiek/infographic uit pagina X]'. Herhaal géén hoofdtitel of tekst van andere pagina's.`
      : `Extraheer de volledige tekst, alle meer-koloms tabellen, én alle visuele statistieken/grafieken/infographics/tijdlijnen uit "${fileName}" naar schoon Markdown. Zorg dat géén enkel getal, eurobedrag, percentage, eenheid of datum verloren gaat.`;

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
    });

    if (!single.truncated || endPage <= startPage) {
      return single;
    }

    console.warn(
      `[PDF extract] ${rangeLabel} bereikte MAX_TOKENS; bereik wordt automatisch in tweeën gesplitst.`,
    );
  } catch (err) {
    if (endPage <= startPage) {
      throw err;
    }
    console.warn(
      `[PDF extract] ${rangeLabel} mislukte (${err instanceof Error ? err.message : 'fout'}); bereik wordt opgesplitst.`,
    );
  }

  const mid = Math.floor((startPage + endPage) / 2);
  const [left, right] = await Promise.all([
    extractPdfRangeWithBisectFallback({
      ai,
      srcDoc,
      fileName,
      totalPages,
      startPage,
      endPage: mid,
    }),
    extractPdfRangeWithBisectFallback({
      ai,
      srcDoc,
      fileName,
      totalPages,
      startPage: mid + 1,
      endPage,
    }),
  ]);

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
          `PDF telt ${totalPages} pagina's — opgesplitst in ${ranges.length} delen voor snelle parallelle uitlezing...`,
        );

        const extractedChunks = await runWithConcurrency(
          ranges,
          LLM_CONCURRENCY,
          async (range) => {
            const part = await extractPdfRangeWithBisectFallback({
              ai,
              srcDoc,
              fileName: params.fileName,
              totalPages,
              startPage: range.startPage,
              endPage: range.endPage,
            });
            completedRanges += 1;
            onProgress?.(
              `PDF uitlezen: ${completedRanges} van ${ranges.length} delen verwerkt (t/m pagina ${range.endPage} van ${totalPages})...`,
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
        });
      }
    }
  }

  onProgress?.(`Gemini leest tekst, tabellen en visuele statistieken uit "${params.fileName}"...`);
  return extractBinaryChunkWithGemini({
    ai,
    mimeType: params.mimeType,
    cleanBase64: params.cleanBase64,
    promptText: `Extraheer de volledige tekst, alle meer-koloms tabellen, én alle visuele statistieken/grafieken/infographics/tijdlijnen uit "${params.fileName}" naar schoon Markdown. Zorg dat géén enkel getal, eurobedrag, percentage, eenheid of datum verloren gaat.`,
    label: `PDF-extractie "${params.fileName}"`,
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
    bodyMarkdown.length > 15000
      ? splitMarkdownIntoChunks(bodyMarkdown, 13000)
      : [bodyMarkdown];

  if (chunks.length === 1) {
    try {
      const singleParts = await runPass1ChunkWithSplit(chunks[0], 'Pass 1 (extractie)');
      pass1Data = singleParts.length === 1 ? singleParts[0] : mergePass1Chunks(singleParts);
    } catch (firstErr) {
      const fallbackChunks = splitMarkdownIntoChunks(bodyMarkdown, 9000);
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
      if (!p1Match || !Array.isArray(p1Match.tables) || p1Match.tables.length === 0) {
        return rawItem;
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

  onProgress?.('Pass 3: typografie en getallen controleren...');
  const normalizedTypography = normalizeReportTypography(
    finalReportRaw as Parameters<typeof normalizeReportTypography>[0],
  );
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
