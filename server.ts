import dotenv from 'dotenv';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
import {
  normalizeReportTypography,
  verifyReportIntegrity,
} from './src/utils/editorialPipeline.ts';
import { parseGeminiJson } from './src/utils/jsonRepair.ts';
import {
  SUPPORTED_IMPORT_MIME_TYPES,
  stripOuterMarkdownFence,
} from './src/utils/pdfExtraction.ts';
import { parseMarkdownLocally } from './src/utils/localMarkdownParser.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const GEMINI_MODEL = 'gemini-2.5-flash';
const PASS2_BATCH_SIZE = 4;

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
2. Bewaar elk letterlijk citaat (tussen aanhalingstekens) karakter-voor-karakter ongewijzigd als apart citaat-object met QuoteID (Q001, Q002...).
3. lockedFacts: noteer uitsluitend compacte atomaire feitenregels (max. 1 korte zin per feit) met exacte cijfers/jaartallen/bedragen en APA-sleutel (F001, F002...); herhaal GEEN volledige alinea's in lockedFacts.
4. Zet alle ruwe Markdown-tabellen om naar gestructureerde header- en rij-arrays in tables[] zonder cellen samen te voegen of in te korten. Laat Markdown-tabelregels weg uit rawText zodat tabellen niet dubbel worden opgeslagen.
5. Voeg GEEN interpretatie of politiek commentaar toe.
6. exactRatioPercentage: vul UITSLUITEND een getal (0-100) in als de brontekst expliciet een berekende raadszetel-, stem- of begrotingsverhouding vermeldt voor dat punt; laat dit strikt null als er geen exacte cijfermatige ratio in de brontekst staat!`;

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
2. VERBODEN AI-WOORDENLIJST (BLACKLIST): Gebruik NOOIT: bovendien, daarnaast, tevens, enerzijds, anderzijds, in een tijd waarin, het veranderende landschap, fundamenteel, exhaustief, onmiskenbaar, ten diepste, cruciaal, essentieel, diepgaand, de sleutel tot succes, een stap in de goede richting, het is belangrijk om te begrijpen dat, de vraag is niet óf maar hóe.
3. GEEN ANGELSACHSISME OF SYMMETRIE: Vermijd "onderzoekers suggereren..." en afsluitende deelzin-staarten ("...wat bijdraagt aan"). Schrijf actief Nederlands. Vervang repetitieve bullet-lijsten met vetgedrukte kopjes door lopend proza (proseParagraphs) volgens de drietrap: These -> Bewijs -> Bestuurlijke afweging. Behoud hedges waar het onderzoek onzekerheden kent.
4. LAYER-CAKE & PRIORITEITEN: Open elke titel met de 2 belangrijkste informatiedragende woorden. Vul prioritiesBox in introduction met exact 3 beknopte beleidskernen die starten met kernwoord of bedrag.

ARCHETYPEN & CONSENSUSMETER-REGELS:
1. Kies per sectie het passende archetype voor visueel ritme:
   - "A4_DATA_EVIDENCE" zodra een tabel 3+ kolommen telt of meerdere kerncijfers groepeert; geef de tabel een actieve, concluderende titel met kerncijfer en een unitAndSource-regel.
   - "A3_ANALYSIS_MARGIN" voor verdiepende analyse met 1-2 beknopte marginNotes (max. 25 woorden: "quote", "apa" of "begrip"). Wijs nooit meer dan 2 opeenvolgende secties zonder anker toe aan A3.
   - "A5_DECISION_ACTION" als een sectie direct uitmondt in raadswerk, en vul concreteAction aan het einde van conclusie (en relevante actiesecties) met een concreet raadsinstrument (Motie / Amendement / Schriftelijke vragen).
2. showConsensusMeter: zet dit UITSLUITEND op true als Pass 1 voor die sectie een expliciet exactRatioPercentage (getal 0-100) uit de brontekst heeft vastgesteld. Bij null of ontbrekende ratio MOET showConsensusMeter false zijn en consensusPercentage null! Gebruik nooit de consensusmeter op elke pagina als kunstmatige invulling.

STRIKTE FEITEN- EN BRONINTEGRITEIT:
- Vul in lockedFactIdsUsed, lockedQuotesPreserved en lockedApaKeysUsed UITSLUITEND korte ID's/sleutels in (zoals "F001", "Q001", "APA-1"), GEEN volledige geciteerde teksten herhalen!
- Elk getal, percentage, bedrag en jaartal uit Pass 1 MOET ongewijzigd behouden blijven.
- Elke geciteerde uitspraak uit lockedQuotes blijft karakter-voor-karakter gelijk in evidenceQuotes.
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
}: {
  ai: GoogleGenAI;
  systemInstruction: string;
  contents: string;
  schema: Record<string, unknown>;
  label: string;
}): Promise<{ data: T; finishReason?: string; repaired: boolean }> {
  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: schema,
      temperature: 0.1,
      maxOutputTokens: 65536,
      thinkingConfig: { thinkingBudget: 0 },
    },
  });

  const finishReason = response.candidates?.[0]?.finishReason;
  const text = response.text?.trim();
  if (!text) {
    throw new Error(`${label} gaf een leeg antwoord terug (${finishReason ?? 'onbekend'}).`);
  }

  if (finishReason === 'MAX_TOKENS') {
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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '35mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/extract-pdf', async (req, res) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!hasValidGeminiApiKey(apiKey)) {
        res.status(400).json({
          error:
            "Geen geldige GEMINI_API_KEY geconfigureerd voor visuele PDF-uitlezing. Plak uw onderzoekstekst en tabellen rechtstreeks als Markdown in het tekstvak en kies 'Lokaal (geen API)', of stel een GEMINI_API_KEY in .env in.",
        });
        return;
      }

      const body = req.body as {
        fileName?: unknown;
        mimeType?: unknown;
        base64Data?: unknown;
      };

      const fileName = typeof body?.fileName === 'string' ? body.fileName.trim() : 'document.pdf';
      const mimeType = typeof body?.mimeType === 'string' ? body.mimeType.trim().toLowerCase() : '';
      const rawBase64 = typeof body?.base64Data === 'string' ? body.base64Data.trim() : '';
      const cleanBase64 = rawBase64.replace(/^data:[^;]+;base64,/, '');

      if (!SUPPORTED_IMPORT_MIME_TYPES.has(mimeType)) {
        res.status(400).json({
          error: 'Alleen PDF-, PNG-, JPG- of WebP-bestanden worden ondersteund.',
        });
        return;
      }

      if (!cleanBase64) {
        res.status(400).json({
          error: 'Het geüploade bestand is leeg.',
        });
        return;
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const response = await ai.models.generateContent({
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
              text: `Extraheer de volledige tekst, alle meer-koloms tabellen, én alle visuele statistieken/grafieken/infographics/tijdlijnen uit "${fileName}" naar schoon Markdown. Zorg dat géén enkel getal, eurobedrag, percentage, eenheid of datum verloren gaat.`,
            },
          ],
        },
        config: {
          systemInstruction: PDF_EXTRACTION_INSTRUCTION,
          temperature: 0.1,
          maxOutputTokens: 65536,
          thinkingConfig: { thinkingBudget: 0 },
        },
      });

      const rawMarkdown = response.text?.trim();
      if (!rawMarkdown) {
        res.status(502).json({
          error: 'Gemini kon geen inhoud uit het bestand extraheren. Controleer of het bestand leesbaar is.',
        });
        return;
      }

      const markdown = stripOuterMarkdownFence(rawMarkdown);
      const finishReason = response.candidates?.[0]?.finishReason;

      res.json({
        markdown,
        truncated: finishReason === 'MAX_TOKENS',
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Onbekende fout bij het uitlezen van het bestand.';
      console.error('Gemini PDF extract error:', err);

      if (message.includes('API_KEY_INVALID') || message.includes('PERMISSION_DENIED')) {
        res.status(403).json({
          error:
            'De Gemini API-sleutel is ongeldig of geweigerd. Controleer uw sleutel in Settings > Secrets.',
        });
        return;
      }
      if (message.includes('RESOURCE_EXHAUSTED') || message.includes('429')) {
        res.status(429).json({
          error: 'API-quotum bereikt (429). Wacht even en probeer het opnieuw.',
        });
        return;
      }

      res.status(500).json({
        error: `Fout bij PDF-extractie: ${message}`,
      });
    }
  });

  app.post('/api/parse-report', async (req, res) => {
    try {
      const apiKey = process.env.GEMINI_API_KEY;
      const keyAvailable = hasValidGeminiApiKey(apiKey);

      const body = req.body as {
        rawResearch?: unknown;
        partyManifesto?: unknown;
        metadata?: Record<string, unknown>;
        pipelineMode?: unknown;
      };

      const rawResearch = typeof body?.rawResearch === 'string' ? body.rawResearch.trim() : '';
      const partyManifesto =
        typeof body?.partyManifesto === 'string' ? body.partyManifesto.trim() : '';
      const metadata = body?.metadata && typeof body.metadata === 'object' ? body.metadata : {};
      const pipelineMode =
        body?.pipelineMode === 'local'
          ? 'local'
          : body?.pipelineMode === 'verbatim'
            ? 'verbatim'
            : 'multipass';

      if (!rawResearch) {
        res.status(400).json({
          error: 'Plak eerst de ruwe Gemini Deep Research output voordat u genereert.',
        });
        return;
      }

      if (pipelineMode === 'local' || !keyAvailable) {
        const localReport = parseMarkdownLocally(
          rawResearch,
          partyManifesto,
          metadata as Parameters<typeof parseMarkdownLocally>[2],
        );
        const integrity = verifyReportIntegrity(rawResearch, localReport);
        res.json({
          report: localReport,
          integrity,
          modeUsed: 'local',
          fallbackReason: keyAvailable ? undefined : 'no_api_key',
        });
        return;
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const buildPass1Prompt = (markdownChunk: string, chunkInfo?: string) =>
        [
          '### METADATA VOOR OMSLAG (behoud deze waarden tenzij leeg):',
          JSON.stringify(metadata, null, 2),
          chunkInfo ? `\n### DEELSELECTIE: ${chunkInfo}` : '',
          '',
          '### TEKSTVAK 1 — RUWE GEMINI DEEP RESEARCH OUTPUT (MARKDOWN):',
          markdownChunk,
          '',
          '### TEKSTVAK 2 — VERKIEZINGSPROGRAMMA-STANDPUNTEN (optioneel):',
          partyManifesto || '(Niet aangeleverd — laat partyManifestoQuote strikt leeg "")',
        ].join('\n');

      // PASS 1: Lossless extraction (with automatic Markdown chunking for large inputs)
      let pass1Data: Pass1Result;
      const chunks = rawResearch.length > 24000 ? splitMarkdownIntoChunks(rawResearch, 16000) : [rawResearch];

      if (chunks.length === 1) {
        try {
          const single = await callGeminiJson<Pass1Result>({
            ai,
            systemInstruction: PASS1_SYSTEM_INSTRUCTION,
            contents: buildPass1Prompt(chunks[0]),
            schema: PASS1_SCHEMA,
            label: 'Pass 1 (extractie)',
          });
          pass1Data = single.data;
        } catch (firstErr) {
          // If single-pass extraction failed on a large input, retry split along headings
          const fallbackChunks = splitMarkdownIntoChunks(rawResearch, 14000);
          if (fallbackChunks.length <= 1) {
            throw firstErr;
          }
          console.warn('Pass 1 enkelvoudige extractie mislukt; schakel over naar opgesplitste extractie.');
          const results: Pass1Result[] = [];
          for (let i = 0; i < fallbackChunks.length; i++) {
            const resChunk = await callGeminiJson<Pass1Result>({
              ai,
              systemInstruction: PASS1_SYSTEM_INSTRUCTION,
              contents: buildPass1Prompt(
                fallbackChunks[i],
                `Deel ${i + 1} van ${fallbackChunks.length}`,
              ),
              schema: PASS1_SCHEMA,
              label: `Pass 1 deel ${i + 1}`,
            });
            results.push(resChunk.data);
          }
          pass1Data = mergePass1Chunks(results);
        }
      } else {
        const results: Pass1Result[] = [];
        for (let i = 0; i < chunks.length; i++) {
          const resChunk = await callGeminiJson<Pass1Result>({
            ai,
            systemInstruction: PASS1_SYSTEM_INSTRUCTION,
            contents: buildPass1Prompt(chunks[i], `Deel ${i + 1} van ${chunks.length}`),
            schema: PASS1_SCHEMA,
            label: `Pass 1 deel ${i + 1}`,
          });
          results.push(resChunk.data);
        }
        pass1Data = mergePass1Chunks(results);
      }

      let finalReportRaw: unknown;

      if (pipelineMode === 'verbatim') {
        finalReportRaw = mapPass1ToVerbatimReport(pass1Data);
      } else {
        // PASS 2: Editorial de-AI-fication, burstiness & archetype orchestration (batched when > 4 sections)
        const allSections = Array.isArray(pass1Data.sections) ? pass1Data.sections : [];
        const firstBatch = allSections.slice(0, PASS2_BATCH_SIZE);

        const pass2First = await callGeminiJson<{
          cover: unknown;
          introduction: unknown;
          items: unknown[];
          conclusion: unknown;
          bibliography: unknown[];
        }>({
          ai,
          systemInstruction: PASS2_SYSTEM_INSTRUCTION,
          contents: buildPass2BatchInput(pass1Data, firstBatch, true),
          schema: PASS2_SCHEMA,
          label: 'Pass 2 (redactionele verrijking)',
        });

        const enrichedItems: unknown[] = Array.isArray(pass2First.data.items)
          ? [...pass2First.data.items]
          : [];

        for (let offset = PASS2_BATCH_SIZE; offset < allSections.length; offset += PASS2_BATCH_SIZE) {
          const batchSlice = allSections.slice(offset, offset + PASS2_BATCH_SIZE);
          const batchRes = await callGeminiJson<{ items: unknown[] }>({
            ai,
            systemInstruction: PASS2_SYSTEM_INSTRUCTION,
            contents: buildPass2BatchInput(pass1Data, batchSlice, false),
            schema: PASS2_SECTION_BATCH_SCHEMA,
            label: `Pass 2 secties ${offset + 1}–${offset + batchSlice.length}`,
          });
          if (Array.isArray(batchRes.data.items)) {
            enrichedItems.push(...batchRes.data.items);
          }
        }

        finalReportRaw = {
          cover: pass2First.data.cover,
          introduction: pass2First.data.introduction,
          items: enrichedItems,
          conclusion: pass2First.data.conclusion,
          bibliography:
            Array.isArray(pass1Data.bibliography) && pass1Data.bibliography.length > 0
              ? pass1Data.bibliography
              : pass2First.data.bibliography,
        };
      }

      // PASS 3: Deterministic TypeScript typography normalization & verification
      const normalizedTypography = normalizeReportTypography(
        finalReportRaw as Parameters<typeof normalizeReportTypography>[0],
      );
      const integrity = verifyReportIntegrity(rawResearch, normalizedTypography);

      res.json({
        report: normalizedTypography,
        integrity,
        modeUsed: pipelineMode,
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Onbekende fout tijdens het verwerken van de tekst.';
      console.error('Gemini parse error:', err);

      if (message.includes('API_KEY_INVALID') || message.includes('PERMISSION_DENIED')) {
        res.status(403).json({
          error:
            'De Gemini API-sleutel is ongeldig of geweigerd. Controleer uw sleutel in Settings > Secrets.',
        });
        return;
      }
      if (message.includes('RESOURCE_EXHAUSTED') || message.includes('429')) {
        res.status(429).json({
          error: 'API-quotum bereikt (429). Wacht even en probeer het opnieuw.',
        });
        return;
      }

      res.status(500).json({
        error: `Fout bij Gemini-verwerking: ${message}`,
      });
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
