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

export interface InlineFormatSegment {
  type: 'text' | 'bold' | 'italic';
  value: string;
}

/**
 * Splits text containing Markdown **bold** and *italic* markers into structured
 * inline segments while ignoring URLs and arithmetic expressions like 2*3*4.
 */
export function parseInlineFormattingSegments(input: string): InlineFormatSegment[] {
  if (!input) return [];

  const urlRanges: Array<{ start: number; end: number }> = [];
  const urlRegex = /https?:\/\/[^\s<>"')\]]+/gi;
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = urlRegex.exec(input)) !== null) {
    urlRanges.push({ start: urlMatch.index, end: urlMatch.index + urlMatch[0].length });
  }

  const isInsideUrl = (start: number, end: number) =>
    urlRanges.some((range) => start < range.end && end > range.start);

  const tokenRegex =
    /\*\*([^\s*](?:(?!(?:\*\*))[^\n])*?[^\s*]|[^\s*])\*\*|(?<![\p{L}\p{N}*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?![\p{L}\p{N}*])/gu;

  const segments: InlineFormatSegment[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(input)) !== null) {
    const matchStart = match.index;
    const matchEnd = match.index + match[0].length;
    if (isInsideUrl(matchStart, matchEnd)) {
      continue;
    }

    if (matchStart > cursor) {
      segments.push({ type: 'text', value: input.slice(cursor, matchStart) });
    }

    if (match[1] !== undefined) {
      segments.push({ type: 'bold', value: match[1] });
    } else if (match[2] !== undefined) {
      segments.push({ type: 'italic', value: match[2] });
    }

    cursor = matchEnd;
  }

  if (cursor < input.length) {
    segments.push({ type: 'text', value: input.slice(cursor) });
  }

  if (segments.length === 0) {
    return [{ type: 'text', value: input }];
  }
  return segments;
}

function joinWrappedCitationLines(existing: string, continuation: string): string {
  const prev = existing.trimEnd();
  const next = continuation.trim();
  if (!prev) return next;
  if (!next) return prev;

  const prevTokens = prev.split(/\s+/);
  const lastPrevToken = prevTokens[prevTokens.length - 1] ?? '';
  const prevEndsInUrlChunk =
    /^https?:\/\//i.test(lastPrevToken) && /[\/\-_=&?%]$/.test(lastPrevToken);
  const nextLooksLikeUrlContinuation =
    !/^https?:\/\//i.test(next) && !/\s/.test(next) && /^[a-z0-9._~:/?#[\]@!$&'()*+,;=%-]+$/i.test(next);

  if (prevEndsInUrlChunk && nextLooksLikeUrlContinuation) {
    return `${prev}${next}`;
  }
  return `${prev} ${next}`;
}

interface BibliographyBlock {
  entries: string[];
  startLineIdx: number;
  endLineIdx: number; // inclusive
}

function locateBibliographyBlock(rawMarkdown: string): {
  lines: string[];
  block: BibliographyBlock | null;
} {
  if (!rawMarkdown) return { lines: [], block: null };
  const lines = rawMarkdown.replace(/\r\n/g, '\n').split('\n');

  const headingRegex =
    /^(?:#{1,4}\s*)?(?:\d+\.?\s*)?(?:geciteerd\s+werk|literatuurlijst|bronnen(?:lijst)?|bronvermelding|referenties)(?:\s*\([^)]*\))?:?\s*$/i;
  const nextTopHeadingRegex = /^#{1,3}\s+\S/;
  const listStartRegex = /^(?:\[(\d{1,4})\]|(\d{1,4})[.)]|[-*•])\s+(.+)$/;

  const candidateHeadingIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (headingRegex.test(lines[i].trim())) {
      candidateHeadingIndices.push(i);
    }
  }

  let selectedStartIdx = -1;
  for (let c = candidateHeadingIndices.length - 1; c >= 0; c--) {
    const idx = candidateHeadingIndices[c];
    let lookaheadListHits = 0;
    for (let j = idx + 1; j < Math.min(lines.length, idx + 40); j++) {
      const t = lines[j].trim();
      if (!t) continue;
      if (nextTopHeadingRegex.test(t) && !headingRegex.test(t)) break;
      if (listStartRegex.test(t) || /https?:\/\//i.test(t)) {
        lookaheadListHits++;
      }
    }
    if (lookaheadListHits > 0) {
      selectedStartIdx = idx;
      break;
    }
  }

  if (selectedStartIdx === -1) {
    return { lines, block: null };
  }

  const entries: string[] = [];
  let currentEntry = '';
  let endLineIdx = lines.length - 1;

  for (let i = selectedStartIdx + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    if (!trimmed) {
      if (currentEntry) {
        entries.push(currentEntry.trim());
        currentEntry = '';
      }
      continue;
    }

    if (nextTopHeadingRegex.test(trimmed) && !headingRegex.test(trimmed)) {
      endLineIdx = i - 1;
      break;
    }

    // Ignore stray PDF page markers like "19" or "Pagina 19 van 22"
    if (/^(?:pagina\s+\d+(?:\s+van\s+\d+)?|\d{1,3})$/i.test(trimmed)) {
      continue;
    }

    const startMatch = trimmed.match(listStartRegex);
    if (startMatch) {
      if (currentEntry) {
        entries.push(currentEntry.trim());
      }
      currentEntry = startMatch[3].trim();
      continue;
    }

    if (currentEntry) {
      currentEntry = joinWrappedCitationLines(currentEntry, trimmed);
    } else {
      currentEntry = trimmed;
    }
  }

  if (currentEntry) {
    entries.push(currentEntry.trim());
  }

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const entry of entries) {
    const cleaned = entry.replace(/\s{2,}/g, ' ').trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    unique.push(cleaned);
  }

  return {
    lines,
    block:
      unique.length > 0
        ? {
            entries: unique,
            startLineIdx: selectedStartIdx,
            endLineIdx,
          }
        : null,
  };
}

/**
 * Deterministically extracts all numbered/bulleted references from the bibliography section
 * (e.g., "## Geciteerd werk", "## Literatuurlijst", or standalone "Geciteerd werk")
 * so multi-page PDF/Deep-Research URLs are never lost or hallucinated by LLM truncation.
 */
export function extractBibliographyFromMarkdown(rawMarkdown: string): string[] {
  return locateBibliographyBlock(rawMarkdown).block?.entries ?? [];
}

/**
 * Strips the deterministically extracted bibliography block from raw Markdown before sending
 * body text to LLM Pass 1/Pass 2 so multi-page URL lists (e.g. 150+ citations) do not bloat
 * LLM chunk counts or token output budgets.
 */
export function stripBibliographyForLlmPass(rawMarkdown: string): {
  bodyMarkdown: string;
  extractedBibliography: string[];
} {
  const { lines, block } = locateBibliographyBlock(rawMarkdown);
  if (!block || block.entries.length === 0) {
    return { bodyMarkdown: rawMarkdown, extractedBibliography: [] };
  }

  const before = lines.slice(0, block.startLineIdx);
  const after = lines.slice(block.endLineIdx + 1);
  const placeholder = `<!-- Literatuurlijst (${block.entries.length} bronnen) deterministisch behouden -->`;

  const bodyMarkdown = [...before, placeholder, ...after]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    bodyMarkdown,
    extractedBibliography: block.entries,
  };
}

/**
 * Executes async tasks with bounded parallelism while preserving the exact input ordering.
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(Math.floor(concurrency), items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const currentIdx = nextIndex;
      nextIndex += 1;
      if (currentIdx >= items.length) return;
      results[currentIdx] = await worker(items[currentIdx], currentIdx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

/**
 * Bounds an async operation (e.g., a Gemini API call) with a wall-clock timeout and AbortSignal
 * so a single stalled network request can never consume the entire job budget.
 */
export async function withTimeout<T>(
  operation: Promise<T> | ((signal: AbortSignal) => Promise<T>),
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const taskPromise =
    typeof operation === 'function' ? operation(controller.signal) : operation;
  // Prevent unhandled rejection if operation rejects after timeout already triggered
  taskPromise.catch(() => {});

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error(timeoutMessage));
      controller.abort();
    }, timeoutMs);
  });

  try {
    return await Promise.race([taskPromise, timeoutPromise]);
  } catch (err) {
    if (timedOut) {
      throw new Error(timeoutMessage);
    }
    throw err;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
