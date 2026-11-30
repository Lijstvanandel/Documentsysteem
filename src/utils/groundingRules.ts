import type { BlockedCitationRecord, CitationBlockReason, EvidenceQuote } from '../types/report.ts';

export const SELF_CITATION_REGEX =
  /\b(?:onafhankelijk\s+steenwijkerland|sammy\s+van\s+andel|lijst\s+van\s+andel|onafhankelijksteenwijkerland\.nl)\b/i;

export const SYNTHETIC_SOURCE_REGEX =
  /\b(?:z\.?\s*d\.?|onbekende?\s+bron|auteur\s+onbekend|diverse\s+bronnen|deep\s+research|niet\s+gespecificeerd|eigen\s+analyse|intern\s+rapport)\b/i;

export const META_NARRATIVE_QUOTE_REGEX =
  /^(?:deze|dit)\s+(?:productie|sectie|analyse|tabel|visualisatie|scrollytelling|kaartenreeks|onderzoek|rapport|hoofdstuk)\b|^(?:daarnaast|tevens|bovendien|verder)\s+(?:ondersteunt|toont|laat|bevat|beschrijft|onderbouwt)\s+(?:het\s+verhaal|de\s+tabel|de\s+analyse|deze\s+productie)|\b(?:onderbouwt|illustreert|versterkt)\s+deze\s+(?:productie|sectie|analyse|scrollytelling)\b/i;

const CHUNK_LEAK_LABEL_REGEX = /^(?:deel|chunk|sectie|blok)\s+\d+(?:\s*(?:van|\/)\s*\d+)?$/i;

const BLACKLIST_CORE_PHRASES: readonly string[] = [
  'bovendien',
  'daarnaast',
  'tevens',
  'enerzijds',
  'anderzijds',
  'in een tijd waarin',
  'het veranderende landschap',
  'fundamenteel',
  'exhaustief',
  'onmiskenbaar',
  'ten diepste',
  'cruciaal',
  'essentieel',
  'diepgaand',
  'de sleutel tot succes',
  'een stap in de goede richting',
  'het is belangrijk om te begrijpen dat',
  'de vraag is niet óf maar hóe',
  'de vraag is niet of maar hoe',
];

const STOPWORDS_NL = new Set([
  'voor',
  'naar',
  'van',
  'het',
  'een',
  'met',
  'door',
  'over',
  'onder',
  'tegen',
  'binnen',
  'buiten',
  'tussen',
  'zonder',
  'deze',
  'dezelve',
  'andere',
  'artikel',
  'rapport',
  'bron',
  'pagina',
  'geraadpleegd',
  'gemeente',
]);

export function isLeakedChunkLabel(label: string): boolean {
  const trimmed = label.trim();
  if (!trimmed) return false;
  return CHUNK_LEAK_LABEL_REGEX.test(trimmed);
}

export function sanitizeCoverChapterLabel(
  candidate: string,
  fallback = 'Onderzoeksdossier',
): string {
  const trimmed = candidate.trim();
  if (!trimmed || isLeakedChunkLabel(trimmed)) {
    return fallback;
  }
  return trimmed;
}

export function isCaptionJustHeaderList(caption: string, headers: string[]): boolean {
  const cleanCaption = caption.trim().toLowerCase();
  if (!cleanCaption || headers.length < 2) return false;

  const cleanHeaders = headers
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h.length > 0);
  if (cleanHeaders.length < 2) return false;

  if (cleanHeaders.some((h) => h === cleanCaption)) {
    return true;
  }

  const commaJoined = cleanHeaders.join(', ');
  const pipeJoined = cleanHeaders.join(' | ');
  const slashJoined = cleanHeaders.join(' / ');
  if (
    cleanCaption === commaJoined ||
    cleanCaption === pipeJoined ||
    cleanCaption === slashJoined ||
    cleanCaption.startsWith(commaJoined)
  ) {
    return true;
  }

  let matchedHeaders = 0;
  for (const h of cleanHeaders) {
    if (h.length >= 3 && cleanCaption.includes(h)) {
      matchedHeaders++;
    }
  }
  const avgLen = cleanCaption.length;
  const sumHeaderLen = cleanHeaders.reduce((acc, h) => acc + h.length, 0);
  return (
    matchedHeaders >= Math.min(cleanHeaders.length, 3) &&
    avgLen <= sumHeaderLen + cleanHeaders.length * 4
  );
}

/**
 * Repairs tables whose Markdown header row holds a single merged banner/caption cell
 * (leaving blank column headers) while row 0 holds the actual column headers.
 */
export function repairBannerHeaderTable<
  T extends { caption: string; headers: string[]; rows: string[][] },
>(table: T): T {
  const { headers, rows } = table;
  if (headers.length < 2 || rows.length < 2) return table;

  const nonEmptyHeaders = headers.map((h) => h.trim()).filter(Boolean);
  if (nonEmptyHeaders.length > 1) return table;

  const firstRow = rows[0].map((c) => c.trim());
  const nonEmptyFirstRow = firstRow.filter(Boolean);
  if (nonEmptyFirstRow.length < Math.min(headers.length, 2)) return table;

  const firstRowLooksLikeNumericData = nonEmptyFirstRow.some((cell) =>
    /^[€+\-▲▼]?\s*\d[\d.,/\s%-]*(?:zetels?|%|miljoen|mln)?$/i.test(cell),
  );
  if (firstRowLooksLikeNumericData) return table;

  const bannerText = nonEmptyHeaders[0] ?? '';
  const promotedHeaders = firstRow.map((c) => c.replace(/^\*\*|\*\*$/g, '').trim());
  const currentCaption = table.caption.trim();
  const shouldAdoptBannerCaption =
    Boolean(bannerText) &&
    (!currentCaption ||
      !/^(?:tabel|table|figuur|schema)\s+\d+/i.test(currentCaption) ||
      isCaptionJustHeaderList(currentCaption, headers));

  return {
    ...table,
    caption: shouldAdoptBannerCaption ? bannerText : table.caption,
    headers: promotedHeaders,
    rows: rows.slice(1),
  };
}

export function normalizeForSourceMatch(input: string): string {
  return input
    .replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, ' ')
    .toLowerCase()
    .replace(/[“”„"‘’'`]/g, ' ')
    .replace(/[—–\-/]+/g, ' ')
    .replace(/[^\p{L}\p{N}%.,€\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractSignificantNumericTokens(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/(?:€\s*)?\d+(?:[.,]\d+)?%?/g) ?? [];
  const tokens: string[] = [];
  for (const raw of matches) {
    const cleaned = raw.replace(/\s+/g, '').replace(/[.,]+$/, '');
    const digitsOnly = cleaned.replace(/[^\d]/g, '');
    if (digitsOnly.length >= 2 || cleaned.includes('%') || cleaned.includes('€') || /[.,]/.test(cleaned)) {
      tokens.push(cleaned);
    }
  }
  return Array.from(new Set(tokens));
}

function numericTokenExistsInSource(
  token: string,
  normalizedSource: string,
  rawSource: string,
): boolean {
  const cleanDigits = token.replace(/^€/, '').replace(/%$/, '');
  if (!cleanDigits) return true;

  const altComma = cleanDigits.replace(/\./g, ',');
  const altDot = cleanDigits.replace(/,/g, '.');
  const variants = Array.from(new Set([cleanDigits, altComma, altDot]));

  for (const v of variants) {
    const escaped = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(?<!\\d)${escaped}(?!\\d)`);
    if (regex.test(rawSource) || regex.test(normalizedSource)) {
      return true;
    }
  }
  return false;
}

export function isQuoteSubstringInSource(quote: string, normalizedSource: string): boolean {
  if (!normalizedSource) return true;
  const normQuote = normalizeForSourceMatch(quote);
  if (!normQuote) return false;
  if (normalizedSource.includes(normQuote)) {
    return true;
  }

  const words = normQuote.split(/\s+/).filter(Boolean);
  if (words.length < 6) return false;

  const windowSize = Math.min(6, words.length);
  for (let i = 0; i <= words.length - windowSize; i++) {
    const slice = words.slice(i, i + windowSize).join(' ');
    if (slice.length >= 24 && normalizedSource.includes(slice)) {
      return true;
    }
  }
  return false;
}

function isYearGroundedNearCitation(
  apaCitation: string,
  rawSource: string,
  normalizedSource: string,
): boolean {
  if (!rawSource.trim()) return true;
  const years = apaCitation.match(/\b(?:18|19|20)\d{2}\b/g) ?? [];
  if (years.length === 0) return true;

  const keywords = normalizeForSourceMatch(apaCitation)
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !/^\d+$/.test(w) && !STOPWORDS_NL.has(w));

  for (const year of years) {
    if (!normalizedSource.includes(year)) {
      return false;
    }

    if (keywords.length > 0) {
      let searchFrom = 0;
      let matchedNearKeyword = false;
      while (searchFrom < normalizedSource.length) {
        const idx = normalizedSource.indexOf(year, searchFrom);
        if (idx === -1) break;
        const contextWindow = normalizedSource.slice(Math.max(0, idx - 320), idx + 320);
        if (keywords.some((kw) => contextWindow.includes(kw))) {
          matchedNearKeyword = true;
          break;
        }
        searchFrom = idx + year.length;
      }
      if (!matchedNearKeyword) {
        return false;
      }
    }
  }
  return true;
}

export function evaluateEvidenceQuoteGrounding(
  eq: EvidenceQuote,
  rawSource: string,
  normalizedSource = normalizeForSourceMatch(rawSource),
): { valid: true } | { valid: false; reason: CitationBlockReason } {
  const quote = eq.quote.trim();
  const apa = eq.apaCitation.trim();

  const isPureFootnoteRef = /^\s*(?:\[\d+\]|\d+)(?:\s*[,;\-–.]\s*(?:\[\d+\]|\d+))*\s*$/.test(apa);
  const apaAlphaChars = (apa.match(/[a-zA-ZÀ-ÿ]/g) ?? []).length;
  const hasUrl = /https?:\/\//i.test(apa);

  const isPrepositionalParenthetical =
    !hasUrl &&
    /^(?:bij|in|op|voor|onder|met|uit|tijdens|inclusief|excl\.?|zie|naar|vanaf|rond)\s+/i.test(apa);

  if (
    !apa ||
    apa.length < 4 ||
    isPureFootnoteRef ||
    isPrepositionalParenthetical ||
    (!hasUrl && apaAlphaChars < 4) ||
    SYNTHETIC_SOURCE_REGEX.test(apa)
  ) {
    return { valid: false, reason: 'missing_source' };
  }

  if (SELF_CITATION_REGEX.test(apa)) {
    return { valid: false, reason: 'self_citation' };
  }

  if (META_NARRATIVE_QUOTE_REGEX.test(quote)) {
    return { valid: false, reason: 'meta_narrative' };
  }

  const wordCount = quote.split(/\s+/).filter(Boolean).length;
  if (quote && wordCount < 6) {
    return { valid: false, reason: 'no_source_match' };
  }

  if (normalizedSource && quote && !isQuoteSubstringInSource(quote, normalizedSource)) {
    return { valid: false, reason: 'no_source_match' };
  }

  if (normalizedSource && !isYearGroundedNearCitation(apa, rawSource, normalizedSource)) {
    return { valid: false, reason: 'invented_year' };
  }

  return { valid: true };
}

function containsCliche(text: string): boolean {
  const lower = text.toLowerCase();
  for (const phrase of BLACKLIST_CORE_PHRASES) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^a-zA-ZÀ-ÿ])${escaped}([^a-zA-ZÀ-ÿ]|$)`, 'i').test(lower)) {
      return true;
    }
  }
  return false;
}

export function isPriorityBulletGrounded(
  bullet: string,
  rawSource: string,
  normalizedSource = normalizeForSourceMatch(rawSource),
): boolean {
  const trimmed = bullet.trim();
  if (!trimmed || trimmed.length < 8) return false;
  if (containsCliche(trimmed)) return false;

  if (!rawSource.trim()) return true;

  const numericTokens = extractSignificantNumericTokens(trimmed);
  for (const token of numericTokens) {
    if (!numericTokenExistsInSource(token, normalizedSource, rawSource)) {
      return false;
    }
  }

  const words = normalizeForSourceMatch(trimmed)
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOPWORDS_NL.has(w) && !/^\d+$/.test(w));
  if (words.length >= 3) {
    const matchedWords = words.filter((w) => normalizedSource.includes(w));
    if (matchedWords.length / words.length < 0.65) {
      return false;
    }
  }

  return true;
}

export function stripLeadingBibliographyPrefix(entry: string): string {
  return entry
    .trim()
    .replace(/^(?:>\s*)?(?:\[\d{1,3}\]|\d{1,3}\\?[.)]|[-*•●])\s+/, '')
    .trim();
}

export function deduplicateBibliographyEntries(entries: string[]): string[] {
  const seenKeyToIndex = new Map<string, number>();
  const deduped: string[] = [];

  for (const entry of entries) {
    const rawCleaned = stripLeadingBibliographyPrefix(entry).replace(/\s{2,}/g, ' ').trim();
    if (!rawCleaned) continue;
    const cleaned = /^(?:unknown_url\b.*|https?:\/\/docs\.google\.com\/unknown_url\/?)$/i.test(
      rawCleaned,
    )
      ? 'Interne dossierverwijzing (bron-URL niet meegeëxporteerd vanuit Google Docs)'
      : rawCleaned;

    const canonicalKey = cleaned
      .toLowerCase()
      .replace(/(https?:\/\/[^\s<>"')\]]+?)\/+(?=\s|$|[.,;])/g, '$1')
      .replace(/\s+/g, ' ');

    const existingIdx = seenKeyToIndex.get(canonicalKey);
    if (existingIdx !== undefined) {
      if (cleaned.length > deduped[existingIdx].length) {
        deduped[existingIdx] = cleaned;
      }
      continue;
    }

    seenKeyToIndex.set(canonicalKey, deduped.length);
    deduped.push(cleaned);
  }

  return deduped;
}

const GENUINE_RATIO_SIGNAL_REGEX =
  /\b(?:consensus|draagvlak|raadsconsensus|raadsmeerderheid|raadszetel|raadszetels|zetels|stemden|stemmen|gemeenteraad|fracties|opiniepeiling|peiling|ondervraagden|respondenten|enquête|voorstanders|tegenstanders)\b/i;

const NON_CONSENSUS_METRIC_REGEX =
  /\b(?:woningbouw|betaalbaar|sociale\s+huur|vrije\s+huur|koopwoningen|grondgebied|natura\s*2000|voorrang|leencapaciteit|beleggers|korting|inkomen|budget|subsidie|tarief|postcodes|afname|teruglevering|reistijd|weegfactor|factor|reductie|stikstof)\b/i;

/**
 * Verifies whether a candidate percentage extracted by Pass 1 truly represents
 * an explicit Consensus/Draagvlak metric, council seat/vote split, or public opinion poll—
 * rejecting ordinary descriptive policy or spatial percentages (e.g., 73% betaalbaar, 59,9% Natura 2000).
 */
export function isGenuineSectionConsensusRatio(
  percentage: number | null,
  ratioContext: string,
  sectionRawMarkdown: string,
): boolean {
  if (percentage === null || !Number.isFinite(percentage)) return false;

  if (/^(?:[-*•]\s*)?(?:\*\*)?(?:consensus|draagvlak|steun)\s*:/im.test(sectionRawMarkdown)) {
    return true;
  }

  const cleanContext = ratioContext.trim();
  if (!cleanContext) {
    return false;
  }

  if (GENUINE_RATIO_SIGNAL_REGEX.test(cleanContext)) {
    return true;
  }

  if (NON_CONSENSUS_METRIC_REGEX.test(cleanContext)) {
    return false;
  }

  return false;
}

function parseNumericVersionParts(rawNumber: string): number[] {
  return rawNumber
    .trim()
    .replace(/\.$/, '')
    .split('.')
    .map((part) => Number(part))
    .filter((n) => Number.isFinite(n) && n >= 0);
}

function compareNumberParts(a: number[], b: number[]): number {
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

export function validateSectionSequence(
  items: ReadonlyArray<{ number: string; title: string }>,
): { valid: boolean; issues: string[] } {
  const issues: string[] = [];
  const seen = new Set<string>();
  let prevParts: number[] | null = null;
  let prevLabel = '';

  for (const item of items) {
    const rawNum = item.number.trim();
    if (!rawNum) continue;
    const parts = parseNumericVersionParts(rawNum);
    if (parts.length === 0) continue;

    const canonical = parts.join('.');
    if (seen.has(canonical)) {
      issues.push(`Dubbel sectienummer "${rawNum}" (${item.title}).`);
    } else {
      seen.add(canonical);
    }

    if (prevParts && compareNumberParts(parts, prevParts) <= 0) {
      issues.push(`Sectie "${rawNum}" (${item.title}) springt terug na "${prevLabel}".`);
    }

    prevParts = parts;
    prevLabel = rawNum;
  }

  return {
    valid: issues.length === 0,
    issues,
  };
}

export function auditQuoteListAgainstSource(
  items: ReadonlyArray<{ number: string; title: string; evidenceQuotes: EvidenceQuote[] }>,
  rawSource: string,
): { verifiedQuoteCount: number; blockedCitations: BlockedCitationRecord[] } {
  const normalizedSource = normalizeForSourceMatch(rawSource);
  let verifiedQuoteCount = 0;
  const blockedCitations: BlockedCitationRecord[] = [];

  for (const item of items) {
    for (const eq of item.evidenceQuotes) {
      const verdict = evaluateEvidenceQuoteGrounding(eq, rawSource, normalizedSource);
      if (verdict.valid) {
        verifiedQuoteCount++;
      } else {
        blockedCitations.push({
          sectionNumber: item.number,
          sectionTitle: item.title,
          quote: eq.quote,
          apaCitation: eq.apaCitation,
          reason: verdict.reason,
        });
      }
    }
  }

  return { verifiedQuoteCount, blockedCitations };
}
