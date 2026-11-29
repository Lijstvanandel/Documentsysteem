import type { IntegrityCheckResult, ReportData } from '../types/report';

export const AI_CLICHE_BLACKLIST: readonly string[] = [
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

/**
 * Normalizes straight quotes and double hyphens into typographic curly quotes and en-dashes
 * without altering URLs, HTML tags, or numeric tokens.
 */
export function normalizeTypography(input: string): string {
  if (!input) return input;

  let output = input;

  // Replace spaced double hyphens with en-dash (e.g. " -- " -> " – ")
  output = output.replace(/\s--\s/g, ' – ');

  // Replace straight double quotes around text with Dutch/typographic curly quotes
  output = output.replace(/(^|[\s(\[„])"([^"\n]+)"/g, '$1“$2”');

  // Replace apostrophes inside words (e.g. alinea's, risico's, 't)
  output = output.replace(/([a-zA-Z0-9À-ÿ])'([a-zA-Z0-9À-ÿ])/g, '$1’$2');
  output = output.replace(/(^|\s)'([a-zA-ZÀ-ÿ])/g, '$1‘$2');

  // Collapse accidental double spaces (preserving leading indentation/newlines)
  output = output.replace(/([^\n ]) {2,}/g, '$1 ');

  return output;
}

/**
 * Extracts significant numbers, percentages, euro amounts, and years from text
 * for deterministic Pass 3 integrity verification.
 */
export function extractNumbersAndYears(text: string): string[] {
  if (!text) return [];
  const matches = text.match(/\b\d+(?:[.,]\d+)?%?(?!\w)/g) ?? [];
  const unique = new Set<string>();
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,]+$/, '');
    if (cleaned.length >= 2 || cleaned.includes('%')) {
      unique.add(cleaned);
    }
  }
  return Array.from(unique);
}

export function findBlacklistMatches(text: string): string[] {
  if (!text) return [];
  const lower = text.toLowerCase();
  const hits: string[] = [];

  for (const phrase of AI_CLICHE_BLACKLIST) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(^|[^a-zA-ZÀ-ÿ])${escaped}([^a-zA-ZÀ-ÿ]|$)`, 'i');
    if (regex.test(lower)) {
      hits.push(phrase);
    }
  }
  return hits;
}

function getSentenceBand(wordCount: number): 'short' | 'medium' | 'long' {
  if (wordCount <= 10) return 'short';
  if (wordCount <= 19) return 'medium';
  return 'long';
}

export function checkBurstiness(paragraph: string): {
  sentenceLengths: number[];
  uniformRunCount: number;
  warning: boolean;
} {
  const sentences = paragraph
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const sentenceLengths = sentences.map(
    (s) => s.split(/\s+/).filter(Boolean).length,
  );

  let maxRun = 0;
  let currentRun = 0;
  let prevBand: 'short' | 'medium' | 'long' | null = null;

  for (const len of sentenceLengths) {
    const band = getSentenceBand(len);
    if (band === prevBand) {
      currentRun += 1;
    } else {
      currentRun = 1;
      prevBand = band;
    }
    if (currentRun > maxRun) {
      maxRun = currentRun;
    }
  }

  return {
    sentenceLengths,
    uniformRunCount: maxRun,
    warning: maxRun >= 5,
  };
}

export function collectReportProse(report: ReportData): string {
  const chunks: string[] = [
    report.cover.title,
    report.cover.chapterLabel,
    report.cover.subtitle,
    ...report.introduction.prioritiesBox,
    ...report.introduction.paragraphs,
  ];

  for (const item of report.items) {
    chunks.push(item.number, item.title, item.partyManifestoQuote, item.consensusContext);
    chunks.push(...item.proseParagraphs);
    for (const b of item.analysisBullets) {
      chunks.push(b.boldLead, b.text);
    }
    for (const m of item.marginNotes) {
      chunks.push(m.text);
    }
    for (const t of item.tables) {
      chunks.push(t.caption, ...t.headers, ...t.rows.flat(), t.unitAndSource ?? '');
    }
    for (const q of item.evidenceQuotes) {
      chunks.push(q.quote, q.apaCitation);
    }
    if (item.concreteAction) {
      chunks.push(
        item.concreteAction.headline,
        item.concreteAction.proposedInstrument,
        item.concreteAction.summary,
      );
    }
    if (item.consensusPercentage !== null) {
      chunks.push(`${item.consensusPercentage}%`, String(item.consensusPercentage));
    }
  }

  chunks.push(...report.conclusion.paragraphs);
  if (report.conclusion.concreteAction) {
    chunks.push(
      report.conclusion.concreteAction.headline,
      report.conclusion.concreteAction.proposedInstrument,
      report.conclusion.concreteAction.summary,
    );
  }
  chunks.push(...report.bibliography);

  return chunks.filter(Boolean).join('\n');
}

export function verifyReportIntegrity(
  rawSource: string,
  report: ReportData,
): IntegrityCheckResult {
  const combinedOutput = collectReportProse(report);
  const blacklistHits = findBlacklistMatches(combinedOutput);

  const sourceNumbers = extractNumbersAndYears(rawSource);
  const outputNumbersSet = new Set(extractNumbersAndYears(combinedOutput));
  const missingNumbers = sourceNumbers.filter((num) => !outputNumbersSet.has(num));

  const paragraphsToCheck = [
    ...report.introduction.paragraphs,
    ...report.items.flatMap((item) => item.proseParagraphs),
    ...report.conclusion.paragraphs,
  ];

  let uniformBurstinessParagraphs = 0;
  for (const p of paragraphsToCheck) {
    if (checkBurstiness(p).warning) {
      uniformBurstinessParagraphs += 1;
    }
  }

  return {
    blacklistHits,
    missingNumbers,
    uniformBurstinessParagraphs,
    totalSourceNumbers: sourceNumbers.length,
  };
}

export function normalizeReportTypography(report: ReportData): ReportData {
  return {
    cover: {
      ...report.cover,
      title: normalizeTypography(report.cover.title),
      subtitle: normalizeTypography(report.cover.subtitle),
      colofon: normalizeTypography(report.cover.colofon),
    },
    introduction: {
      ...report.introduction,
      title: normalizeTypography(report.introduction.title),
      subtitle: normalizeTypography(report.introduction.subtitle),
      prioritiesBox: report.introduction.prioritiesBox.map(normalizeTypography),
      paragraphs: report.introduction.paragraphs.map(normalizeTypography),
    },
    items: report.items.map((item) => ({
      ...item,
      title: normalizeTypography(item.title),
      partyManifestoQuote: normalizeTypography(item.partyManifestoQuote),
      consensusContext: normalizeTypography(item.consensusContext),
      proseParagraphs: item.proseParagraphs.map(normalizeTypography),
      analysisBullets: item.analysisBullets.map((b) => ({
        boldLead: normalizeTypography(b.boldLead),
        text: normalizeTypography(b.text),
      })),
      marginNotes: item.marginNotes.map((m) => ({
        ...m,
        text: normalizeTypography(m.text),
      })),
      tables: item.tables.map((t) => ({
        ...t,
        caption: normalizeTypography(t.caption),
        unitAndSource: t.unitAndSource ? normalizeTypography(t.unitAndSource) : undefined,
      })),
      concreteAction: item.concreteAction
        ? {
            headline: normalizeTypography(item.concreteAction.headline),
            proposedInstrument: normalizeTypography(item.concreteAction.proposedInstrument),
            summary: normalizeTypography(item.concreteAction.summary),
          }
        : null,
    })),
    conclusion: {
      ...report.conclusion,
      title: normalizeTypography(report.conclusion.title),
      paragraphs: report.conclusion.paragraphs.map(normalizeTypography),
      concreteAction: report.conclusion.concreteAction
        ? {
            headline: normalizeTypography(report.conclusion.concreteAction.headline),
            proposedInstrument: normalizeTypography(report.conclusion.concreteAction.proposedInstrument),
            summary: normalizeTypography(report.conclusion.concreteAction.summary),
          }
        : null,
    },
    bibliography: report.bibliography,
  };
}
