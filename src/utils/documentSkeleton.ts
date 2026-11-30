import type { ReportMetadata, ReportTable } from '../types/report.ts';
import {
  cleanDeepResearchArtifacts,
  stripBibliographyForLlmPass,
  stripHtmlComments,
} from './editorialPipeline.ts';
import {
  isCaptionJustHeaderList,
  isLeakedChunkLabel,
  repairBannerHeaderTable,
  sanitizeCoverChapterLabel,
  validateSectionSequence,
} from './groundingRules.ts';

export {
  isCaptionJustHeaderList,
  isLeakedChunkLabel,
  sanitizeCoverChapterLabel,
  validateSectionSequence,
};

export interface LockedSkeletonTable extends ReportTable {
  tableChecksum: string;
}

export interface SkeletonSection {
  number: string;
  title: string;
  rawMarkdown: string;
  proseMarkdown: string;
  lockedTables: LockedSkeletonTable[];
}

export interface DocumentSkeleton {
  cover: {
    title: string;
    chapterLabel: string;
    subtitle: string;
    dossierCode: string;
  };
  introductionMarkdown: string;
  introLockedTables: LockedSkeletonTable[];
  sections: SkeletonSection[];
  conclusionMarkdown: string;
  conclusionLockedTables: LockedSkeletonTable[];
  bibliography: string[];
  bodyMarkdownWithoutBib: string;
  nestedPromotionsPrevented: number;
  lockedTableCount: number;
}

const TABLE_SEP_REGEX = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

export function isTableSeparatorLine(line: string): boolean {
  return TABLE_SEP_REGEX.test(line);
}

export function splitMarkdownPipeRow(line: string): string[] {
  const trimmed = line.trim();
  const withoutOuter = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  return withoutOuter.split('|').map((cell) => cell.trim());
}

export function computeTableChecksum(headers: string[], rows: string[][]): string {
  const normHeaders = headers.map((h) => h.trim().toLowerCase()).join('|');
  return `${headers.length}c:${rows.length}r:${normHeaders}`;
}

function isChartAxisTickRow(row: string[]): boolean {
  const nonEmpty = row.map((c) => c.trim()).filter(Boolean);
  if (nonEmpty.length < 3) return false;
  const tickValues: number[] = [];
  for (let idx = 0; idx < nonEmpty.length; idx++) {
    const cell = nonEmpty[idx];
    const match = cell.match(/^(\d{1,3}(?:\.\d{3})*(?:,\d+)?)(?:\s*(?:stemmen|procent|%|zetels|punten))?$/i);
    if (match) {
      const numeric = Number(match[1].replace(/\./g, '').replace(',', '.'));
      if (!Number.isFinite(numeric)) return false;
      tickValues.push(numeric);
      continue;
    }
    if (idx === nonEmpty.length - 1 && /^(?:stemmen|procent|%|zetels|punten|aantal)$/i.test(cell)) {
      continue;
    }
    return false;
  }
  if (tickValues.length < 3) return false;
  for (let i = 1; i < tickValues.length; i++) {
    if (tickValues[i] <= tickValues[i - 1]) return false;
  }
  return tickValues[0] === 0 || (tickValues[1] - tickValues[0] >= 5 && tickValues.every((v) => v % 5 === 0));
}

function isStubOrNoisePipeTable(headers: string[], rows: string[][]): boolean {
  if (rows.length === 0) return true;
  if (headers.length > 0 && headers.every((h) => !h.trim() || /^(?:kolom|column)(?:\s*\d+)?$/i.test(h.trim()))) {
    return true;
  }
  const totalCells = rows.reduce((sum, r) => sum + r.length, 0);
  if (totalCells === 0) return true;
  const nonEmpty = rows.reduce((sum, r) => sum + r.filter((c) => c.trim().length > 0).length, 0);
  const emptyRatio = 1 - nonEmpty / totalCells;
  const looksLikeUiChrome = /\b(?:legenda|alle\s+stations|filter(?:s|en|optie)?|navigatie)\b/i.test(
    headers.join(' '),
  );
  if (looksLikeUiChrome && (emptyRatio >= 0.35 || headers.length <= 2)) {
    return true;
  }
  return emptyRatio >= 0.7 && rows.length <= 6;
}

const TABLE_CAPTION_PREFIX_REGEX = /^(?:tabel|table|figuur|schema)\s+\d+(?:\.\d+)?\s*[:\-–]\s*(.+)$/i;

/**
 * Extracts caption / source rows accidentally trapped inside the bottom row of a Markdown table
 * (common in Gemini Deep Research exports where cell 0 holds "Tabel 1: ..." and trailing cells are empty).
 */
export function extractTrailingCaptionRow(
  rows: string[][],
): { rows: string[][]; extractedCaption?: string; extractedSource?: string } {
  if (rows.length <= 1) return { rows };
  const nextRows = [...rows];
  let extractedCaption: string | undefined;
  let extractedSource: string | undefined;

  while (nextRows.length > 1) {
    const last = nextRows[nextRows.length - 1];
    const firstCell = (last[0] ?? '').trim();
    const restEmpty = last.slice(1).every((c) => !c.trim());
    if (!firstCell || !restEmpty) break;

    if (TABLE_CAPTION_PREFIX_REGEX.test(firstCell)) {
      extractedCaption = firstCell;
      nextRows.pop();
      continue;
    }
    if (/^(?:bron|eenheid|data)\s*:/i.test(firstCell)) {
      extractedSource = firstCell;
      nextRows.pop();
      continue;
    }
    break;
  }

  return { rows: nextRows, extractedCaption, extractedSource };
}

/**
 * Deterministically extracts all Markdown pipe tables inside a section body
 * while respecting fenced code blocks, extracting bottom-row/post-table captions,
 * and avoiding header-as-caption bugs.
 */
export function extractLockedTablesFromMarkdown(
  sectionMarkdown: string,
  sectionTitle: string,
): { lockedTables: LockedSkeletonTable[]; proseMarkdown: string } {
  const lines = stripHtmlComments(sectionMarkdown.replace(/\r\n/g, '\n')).split('\n');
  const lockedTables: LockedSkeletonTable[] = [];
  const proseLines: string[] = [];

  let i = 0;
  let lastHeadingOrCaption = '';
  let activeSubheading = '';
  let inCodeFence = false;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^(?:```|~~~)/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      proseLines.push(line);
      i++;
      continue;
    }

    if (inCodeFence) {
      proseLines.push(line);
      i++;
      continue;
    }

    if (!trimmed) {
      proseLines.push(line);
      i++;
      continue;
    }

    if (/^\[(?:visuele\s+statistiek|infographic|tabel)/i.test(trimmed)) {
      lastHeadingOrCaption = trimmed.replace(/^\[|\]$/g, '').trim();
      i++;
      continue;
    }

    const subMatch = trimmed.match(/^#{3,6}\s+(.+)$/);
    if (subMatch) {
      const cleanSub = subMatch[1].replace(/^\*\*|\*\*$/g, '').trim();
      lastHeadingOrCaption = cleanSub;
      activeSubheading = cleanSub;
      proseLines.push(line);
      i++;
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = splitMarkdownPipeRow(trimmed);
      i += 2;
      const rawRows: string[][] = [];
      while (i < lines.length) {
        const rowTrimmed = lines[i].trim();
        if (!rowTrimmed || !rowTrimmed.includes('|')) break;
        if (!isTableSeparatorLine(rowTrimmed)) {
          const cells = splitMarkdownPipeRow(rowTrimmed);
          while (cells.length < headers.length) cells.push('');
          const padded = cells.slice(0, headers.length);
          if (padded.some((c) => c.length > 0) && !isChartAxisTickRow(padded)) {
            rawRows.push(padded);
          }
        }
        i++;
      }

      const trailingRowMeta = extractTrailingCaptionRow(rawRows);
      const rows = trailingRowMeta.rows;
      let postCaption = trailingRowMeta.extractedCaption || '';
      let unitAndSource = trailingRowMeta.extractedSource;

      // Consume optional "Tabel N: ..." and/or "Bron: ..." lines immediately following the table
      let lookaheadChecks = 0;
      while (i < lines.length && lookaheadChecks < 2) {
        const nextTrimmed = lines[i].trim();
        if (!nextTrimmed) {
          if (i + 1 < lines.length && (TABLE_CAPTION_PREFIX_REGEX.test(lines[i + 1].trim()) || /^(?:bron|eenheid|data)\s*:/i.test(lines[i + 1].trim()))) {
            i++;
            continue;
          }
          break;
        }
        if (/^(?:bron|eenheid|data)\s*:/i.test(nextTrimmed) && !unitAndSource) {
          unitAndSource = nextTrimmed;
          i++;
          lookaheadChecks++;
          continue;
        }
        if (TABLE_CAPTION_PREFIX_REGEX.test(nextTrimmed) && !postCaption) {
          postCaption = nextTrimmed.replace(/^\*\*|\*\*$/g, '').trim();
          i++;
          lookaheadChecks++;
          continue;
        }
        break;
      }

      if (!isStubOrNoisePipeTable(headers, rows)) {
        const candidatePreCaption = lastHeadingOrCaption || activeSubheading;
        const preliminaryCaption =
          postCaption ||
          (candidatePreCaption && !isCaptionJustHeaderList(candidatePreCaption, headers)
            ? candidatePreCaption
            : '');
        const repairedTable = repairBannerHeaderTable({
          caption: preliminaryCaption,
          headers,
          rows,
        });
        const finalCaption =
          repairedTable.caption &&
          !isCaptionJustHeaderList(repairedTable.caption, repairedTable.headers)
            ? repairedTable.caption
            : `${sectionTitle} — kernoverzicht`;
        lockedTables.push({
          caption: finalCaption,
          headers: repairedTable.headers,
          rows: repairedTable.rows,
          unitAndSource,
          tableChecksum: computeTableChecksum(repairedTable.headers, repairedTable.rows),
        });
      }
      lastHeadingOrCaption = '';
      continue;
    }

    lastHeadingOrCaption =
      trimmed.length > 0 &&
      trimmed.length <= 115 &&
      !/^#{1,2}\s+/.test(trimmed) &&
      !/^!\[/.test(trimmed) &&
      !trimmed.endsWith('.') &&
      (!trimmed.endsWith(':') || TABLE_CAPTION_PREFIX_REGEX.test(trimmed)) &&
      !trimmed.startsWith('-')
        ? trimmed.replace(/^\*\*|\*\*$/g, '').trim()
        : '';
    proseLines.push(line);
    i++;
  }

  return {
    lockedTables,
    proseMarkdown: stripHtmlComments(proseLines.join('\n')).replace(/\n{3,}/g, '\n\n').trim(),
  };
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

const INTRO_HEADING_REGEX =
  /^(?:\d+\.?\s*)?(?:inleiding|introductie|samenvatting|managementsamenvatting)\b/i;

const INTRO_SUBSECTION_HEADING_REGEX =
  /^(?:context\s+en\s+bestuurskundig|methodologisch(?:\s+en\s+bestuurskundig)?\s+kader|bestuurlijke\s+context|kwantitatieve\s+(?:demografische|ruimtelijke)\s+opgave|het\s+bestuurlijke?\s+krachtenveld)\b/i;

const SECTION_BANNER_WRAPPER_REGEX =
  /^(?:systematische\s+(?:analyse|toetsing|beleidsanalyse)(?:\s+van\s+standpunten|\s+per\s+standpunt)?(?:\s*\([^)]+\))?|standpuntenanalyse(?:\s*\([^)]+\))?|analyse\s+per\s+standpunt(?:\s*\([^)]+\))?)\s*:?$/i;

const CONCLUSION_HEADING_REGEX =
  /^(?:\d+\.?\s*)?(?:(?:de\s+)?hoofdconclusie(?:\s+van\s+hoofdstuk\s+\d+)?|conclusie(?:\s+(?:en\s+aanbevelingen|van\s+hoofdstuk\s+\d+))?|aanbevelingen|slotbeschouwing)(?:\s*[:\-–].*)?$/i;

const SUBCARD_HEADING_HINT_REGEX =
  /^(?:concept|infokaart|kaart|visualisatie|figuur|stap|onderdeel|deel)\s+(?:\d+|[IVX]+)\b/i;

const CHAPTER_HEADING_LINE_REGEX =
  /^(?:#{1,3}\s+)?(?:\*\*)?(Hoofdstuk\s+\d+)\s*[:\-–]\s*(.+?)(?:\*\*)?$/i;

const DEEL_HEADING_LINE_REGEX =
  /^(?:#{1,2}\s+)?(?:\*\*)?(Deel\s+\d+)\s*[:\-–]\s*(.+?)(?:\*\*)?$/i;

function countChapterHeadingsOutsideCodeFences(lines: string[]): number {
  let inFence = false;
  let count = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (CHAPTER_HEADING_LINE_REGEX.test(trimmed)) {
      count++;
    }
  }
  return count;
}

function countDeelHeadingsOutsideCodeFences(lines: string[]): number {
  let inFence = false;
  let count = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (DEEL_HEADING_LINE_REGEX.test(trimmed)) {
      count++;
    }
  }
  return count;
}

/**
 * Deterministically extracts a locked chapter & table skeleton BEFORE AI passes run.
 * Supports:
 * - Standard Markdown reports (# Title / ## Inleiding / ## 1.2 ... / ## Conclusie)
 * - Multi-chapter handbooks (Hoofdstuk 1: ... .. Hoofdstuk 6: ...)
 * - Multi-part Deep Research dossiers (## Deel 1: ... + ### 1.1 ...)
 * - Raw Gemini Deep Research dossiers (bare `1: Standpunt`, wrapper banners, intro tables, `De Hoofdconclusie van Hoofdstuk X`)
 * Prevents internal sub-cards / infographics from promoting into chaotic top-level chapters
 * and locks all Markdown tables intact.
 */
export function extractDocumentSkeleton(
  rawMarkdown: string,
  _partyManifesto = '',
  metadata: Partial<ReportMetadata> = {},
): DocumentSkeleton {
  const sanitizedMarkdown = cleanDeepResearchArtifacts(rawMarkdown);
  const { bodyMarkdown, extractedBibliography } = stripBibliographyForLlmPass(sanitizedMarkdown);
  const lines = bodyMarkdown.replace(/\r\n/g, '\n').split('\n');
  const totalChapterHeadings = countChapterHeadingsOutsideCodeFences(lines);
  const treatHoofdstukAsSection = totalChapterHeadings >= 2;
  const totalDeelHeadings = countDeelHeadingsOutsideCodeFences(lines);
  const treatDeelAsStructure = totalDeelHeadings >= 2;

  let inferredTitle = '';
  let inferredChapter = '';
  let inferredSubtitle = '';

  interface RawSlot {
    kind: 'intro' | 'conclusion' | 'section';
    number: string;
    title: string;
    lines: string[];
    isDeelContainer?: boolean;
    deelLabel?: string;
    fromH2?: boolean;
  }

  const preambleLines: string[] = [];
  const slots: RawSlot[] = [];
  let activeSlot: RawSlot | null = null as RawSlot | null;
  let inCodeFence = false;

  let highestTopChapter = 0;
  let lastExplicitParts: number[] | null = null;
  const seenSectionNumbers = new Set<string>();
  let autoCounter = 1;
  let nestedPromotionsPrevented = 0;

  const pushActiveSlot = () => {
    if (!activeSlot) return;
    if (activeSlot.isDeelContainer && activeSlot.lines.every((l) => !l.trim())) {
      seenSectionNumbers.delete(activeSlot.number);
      return;
    }
    slots.push(activeSlot);
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const trimmed = line.trim();

    if (/^(?:```|~~~)/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      if (activeSlot) activeSlot.lines.push(line);
      else preambleLines.push(line);
      continue;
    }

    if (inCodeFence) {
      if (activeSlot) activeSlot.lines.push(line);
      else preambleLines.push(line);
      continue;
    }

    if (/^<!--[\s\S]*-->$/.test(trimmed)) {
      continue;
    }

    // Detect "Hoofdstuk N: Titel"
    const chapterLineMatch = trimmed.match(CHAPTER_HEADING_LINE_REGEX);
    if (chapterLineMatch) {
      if (!treatHoofdstukAsSection && !inferredTitle && slots.length === 0 && !activeSlot) {
        inferredChapter = chapterLineMatch[1].replace(/^\*\*|\*\*$/g, '').trim();
        inferredTitle = chapterLineMatch[2].replace(/^\*\*|\*\*$/g, '').trim();
        continue;
      }
      if (treatHoofdstukAsSection) {
        const chapNumMatch = chapterLineMatch[1].match(/\d+/);
        const chapNum = chapNumMatch ? chapNumMatch[0] : String(autoCounter);
        const chapTitle = chapterLineMatch[2].replace(/^\*\*|\*\*$/g, '').trim();
        pushActiveSlot();
        const numVal = Number(chapNum);
        highestTopChapter = Math.max(highestTopChapter, numVal);
        lastExplicitParts = [numVal];
        seenSectionNumbers.add(chapNum);
        autoCounter = Math.max(autoCounter, numVal + 1);
        activeSlot = {
          kind: 'section',
          number: chapNum,
          title: chapTitle,
          lines: [],
          fromH2: true,
        };
        continue;
      }
    }

    // Detect "## Deel N: Titel" when document uses multi-part Deel structure
    if (treatDeelAsStructure) {
      const deelLineMatch = trimmed.match(DEEL_HEADING_LINE_REGEX);
      if (deelLineMatch) {
        const deelNumMatch = deelLineMatch[1].match(/\d+/);
        const deelNum = deelNumMatch ? deelNumMatch[0] : String(autoCounter);
        const deelTitle = deelLineMatch[2].replace(/^\*\*|\*\*$/g, '').trim();
        const deelLabel = `${deelLineMatch[1].replace(/^\*\*|\*\*$/g, '').trim()}: ${deelTitle}`;
        pushActiveSlot();
        const numVal = Number(deelNum);
        highestTopChapter = Math.max(highestTopChapter, numVal);
        lastExplicitParts = [numVal];
        seenSectionNumbers.add(deelNum);
        autoCounter = Math.max(autoCounter, numVal + 1);
        activeSlot = {
          kind: 'section',
          number: deelNum,
          title: deelTitle,
          lines: [],
          isDeelContainer: true,
          deelLabel,
          fromH2: true,
        };
        continue;
      }

      // Promote ### N.x Subsections inside a multi-part Deel document into structured sections
      const h3Match = line.match(/^###\s+(.+)$/);
      if (h3Match) {
        const cleanH3 = h3Match[1].trim().replace(/^\*\*|\*\*$/g, '').trim();
        const subNumMatch = cleanH3.match(/^(\d+\.\d+(?:\.\d+)*)\\?[.:)]?\s+(.+)$/);
        if (subNumMatch) {
          const rawNum = subNumMatch[1].trim();
          const rawTitle = subNumMatch[2].replace(/^\*\*|\*\*$/g, '').trim();
          const parts = parseNumericVersionParts(rawNum);
          const topNum = parts[0] ?? 0;

          const isRegression =
            activeSlot?.kind === 'section' &&
            parts.length > 0 &&
            (topNum < highestTopChapter ||
              seenSectionNumbers.has(rawNum) ||
              (lastExplicitParts !== null && compareNumberParts(parts, lastExplicitParts) <= 0));

          if (!isRegression) {
            const inheritedBanner =
              activeSlot?.isDeelContainer &&
              activeSlot.deelLabel &&
              activeSlot.lines.every((l) => !l.trim())
                ? activeSlot.deelLabel
                : undefined;
            pushActiveSlot();
            highestTopChapter = Math.max(highestTopChapter, topNum);
            lastExplicitParts = parts;
            seenSectionNumbers.add(rawNum);
            autoCounter = Math.max(autoCounter, topNum + 1);
            activeSlot = {
              kind: 'section',
              number: rawNum,
              title: rawTitle,
              lines: inheritedBanner ? [`**${inheritedBanner}**`, ''] : [],
              fromH2: true,
            };
            continue;
          }
        }
      }
    }

    // Top H1 title before first chapter
    const h1 = line.match(/^#\s+(.+)$/);
    if (h1 && !inferredTitle && slots.length === 0 && !activeSlot) {
      const h1Text = h1[1].trim().replace(/^\*\*|\*\*$/g, '').trim();
      const chapterMatch = h1Text.match(/^(Hoofdstuk\s+\d+)\s*[:\-–]\s*(.+)$/i);
      if (chapterMatch && !treatHoofdstukAsSection) {
        inferredChapter = chapterMatch[1].trim();
        inferredTitle = chapterMatch[2].replace(/^\*\*|\*\*$/g, '').trim();
      } else {
        inferredTitle = h1Text;
      }
      continue;
    }

    // Plain-text Line 1 title when raw Google Docs / Gemini output lacks `# `
    if (
      !inferredTitle &&
      slots.length === 0 &&
      !activeSlot &&
      preambleLines.length === 0 &&
      trimmed.length >= 6 &&
      trimmed.length <= 130 &&
      !trimmed.includes('|') &&
      !trimmed.startsWith('-') &&
      !trimmed.endsWith('.') &&
      !/^\d+\s*[:.)]/.test(trimmed) &&
      !INTRO_HEADING_REGEX.test(trimmed)
    ) {
      inferredTitle = trimmed.replace(/^\*\*|\*\*$/g, '').trim();
      continue;
    }

    const h2 = line.match(/^##\s+(.+)$/);
    const boldLineHeading =
      !h2 &&
      !line.includes('|') &&
      /^\*\*([^*]{4,140})\*\*\s*$/.test(trimmed)
        ? trimmed.replace(/^\*\*|\*\*$/g, '').trim()
        : null;

    const hasExplicitH2Sections =
      treatHoofdstukAsSection ||
      treatDeelAsStructure ||
      slots.some((s) => s.kind === 'section' && s.fromH2) ||
      Boolean(activeSlot && activeSlot.kind === 'section' && activeSlot.fromH2);

    const bareColonNumberedHeading: RegExpMatchArray | null =
      !h2 && !hasExplicitH2Sections && !line.includes('|') && activeSlot?.kind !== 'conclusion'
        ? trimmed.match(/^(?:\*\*)?(\d{1,2})\s*:\s+([A-ZÀ-ÖØ-Þ][^\n]{3,160}?)(?:\*\*)?$/)
        : null;

    const prevLineTrimmed = lineIdx > 0 ? lines[lineIdx - 1].trim() : '';
    const isAtBlockBoundary =
      !prevLineTrimmed ||
      /^#{1,6}\s+/.test(prevLineTrimmed) ||
      /^---+$/.test(prevLineTrimmed) ||
      /^<!--/.test(prevLineTrimmed);

    const rawBareDotMatch: RegExpMatchArray | null =
      !h2 &&
      !hasExplicitH2Sections &&
      !line.includes('|') &&
      activeSlot?.kind !== 'conclusion' &&
      !trimmed.endsWith('.') &&
      !trimmed.endsWith(',') &&
      !trimmed.endsWith(';') &&
      (Boolean(boldLineHeading) || isAtBlockBoundary)
        ? trimmed.match(/^(?:\*\*)?(\d{1,2})\.\s+([A-ZÀ-ÖØ-Þ][^\n]{3,120}?)(?:\*\*)?$/)
        : null;

    let bareDotNumberedHeading: RegExpMatchArray | null = null;
    if (rawBareDotMatch) {
      const candidateNum = Number(rawBareDotMatch[1]);
      // Reject numbered list items like "1. Stap een" immediately followed by "2. Stap twee" (or preceded by "0. ...")
      let nextNonEmpty = '';
      for (let k = lineIdx + 1; k < lines.length; k++) {
        const nt = lines[k].trim();
        if (nt) {
          nextNonEmpty = nt;
          break;
        }
      }
      let prevNonEmpty = '';
      for (let k = lineIdx - 1; k >= 0; k--) {
        const pt = lines[k].trim();
        if (pt) {
          prevNonEmpty = pt;
          break;
        }
      }
      const nextIsAdjacentListItem = new RegExp(`^(?:\\*\\*)?${candidateNum + 1}\\.\\s+`).test(
        nextNonEmpty,
      );
      const prevIsAdjacentListItem =
        candidateNum > 1 &&
        new RegExp(`^(?:\\*\\*)?${candidateNum - 1}\\.\\s+`).test(prevNonEmpty);
      if (!nextIsAdjacentListItem && !prevIsAdjacentListItem) {
        bareDotNumberedHeading = rawBareDotMatch;
      }
    }

    const bareDecimalHeading: RegExpMatchArray | null =
      !h2 && !hasExplicitH2Sections && !line.includes('|') && !trimmed.endsWith('.')
        ? trimmed.match(/^(\d+\.\d+\s+[A-ZÀ-ÖØ-Þ][^\n]{3,110})$/)
        : null;

    const candidateHeading: string | null = h2
      ? h2[1].trim().replace(/^\*\*|\*\*$/g, '').trim()
      : bareColonNumberedHeading
        ? `${bareColonNumberedHeading[1]}: ${bareColonNumberedHeading[2].replace(/\*\*$/, '').trim()}`
        : bareDotNumberedHeading
          ? `${bareDotNumberedHeading[1]}. ${bareDotNumberedHeading[2].replace(/\*\*$/, '').trim()}`
          : bareDecimalHeading
            ? bareDecimalHeading[1].trim()
            : boldLineHeading &&
                (CONCLUSION_HEADING_REGEX.test(boldLineHeading) ||
                  SECTION_BANNER_WRAPPER_REGEX.test(boldLineHeading) ||
                  INTRO_HEADING_REGEX.test(boldLineHeading))
              ? boldLineHeading
              : null;

    if (candidateHeading) {
      // Wrapper banner (e.g., "Systematische Analyse per Standpunt") should NEVER hijack section 1
      if (SECTION_BANNER_WRAPPER_REGEX.test(candidateHeading)) {
        continue;
      }

      // Check intro or conclusion first
      if (INTRO_HEADING_REGEX.test(candidateHeading) && !slots.some((s) => s.kind === 'intro') && activeSlot?.kind !== 'section') {
        pushActiveSlot();
        activeSlot = {
          kind: 'intro',
          number: '',
          title: candidateHeading.replace(/^\d+\.?\s*/, '').trim() || 'Inleiding',
          lines: [],
        };
        continue;
      }

      if (CONCLUSION_HEADING_REGEX.test(candidateHeading)) {
        pushActiveSlot();
        activeSlot = {
          kind: 'conclusion',
          number: '',
          title: candidateHeading.replace(/^\d+\.?\s*/, '').trim() || 'Conclusie',
          lines: [],
        };
        continue;
      }

      // Check whether candidateHeading is a genuine chapter or a nested subcard/backwards jump
      const numMatch: RegExpMatchArray | null = candidateHeading.match(
        /^(?:(?:Hoofdstuk|Fase|Sectie|Paragraaf|Module)\s+)?(\d+(?:\.\d+)*)\\?[.:–\-)]?\s+(.+)$/i,
      );
      if (numMatch) {
        const rawNum: string = numMatch[1].trim();
        const rawTitle: string = numMatch[2].replace(/^\*\*|\*\*$/g, '').trim();
        const parts = parseNumericVersionParts(rawNum);
        const topNum = parts[0] ?? 0;

        const isRegression =
          activeSlot?.kind === 'section' &&
          parts.length > 0 &&
          ((topNum < highestTopChapter) ||
            seenSectionNumbers.has(rawNum) ||
            (lastExplicitParts !== null && compareNumberParts(parts, lastExplicitParts) <= 0));

        if (isRegression && activeSlot) {
          activeSlot.lines.push(`### ${candidateHeading}`);
          nestedPromotionsPrevented++;
          continue;
        }

        pushActiveSlot();
        highestTopChapter = Math.max(highestTopChapter, topNum);
        lastExplicitParts = parts;
        seenSectionNumbers.add(rawNum);
        autoCounter = Math.max(autoCounter, topNum + 1);
        activeSlot = {
          kind: 'section',
          number: rawNum,
          title: rawTitle,
          lines: [],
          fromH2: Boolean(h2),
        };
        continue;
      }

      // Intro subsections before the first numbered standpoint remain part of Introduction!
      if (
        !slots.some((s) => s.kind === 'section') &&
        activeSlot?.kind !== 'section' &&
        INTRO_SUBSECTION_HEADING_REGEX.test(candidateHeading)
      ) {
        if (!activeSlot) {
          activeSlot = { kind: 'intro', number: '', title: 'Inleiding', lines: [] };
        }
        activeSlot.lines.push(`### ${candidateHeading}`);
        continue;
      }

      // Unnumbered ## heading
      if (
        activeSlot?.kind === 'section' &&
        SUBCARD_HEADING_HINT_REGEX.test(candidateHeading) &&
        !(treatDeelAsStructure && DEEL_HEADING_LINE_REGEX.test(candidateHeading))
      ) {
        activeSlot.lines.push(`### ${candidateHeading}`);
        nestedPromotionsPrevented++;
        continue;
      }

      pushActiveSlot();
      const assignedNum = String(autoCounter);
      highestTopChapter = Math.max(highestTopChapter, autoCounter);
      lastExplicitParts = [autoCounter];
      seenSectionNumbers.add(assignedNum);
      autoCounter++;
      const cleanSectionTitle = candidateHeading
        .replace(
          new RegExp(
            `^(?:Hoofdstuk|Deel|Fase|Onderdeel|Sectie|Paragraaf|Stap|Module)\\s+${assignedNum}\\\\?[.:\\-–—)]?\\s+`,
            'i',
          ),
          '',
        )
        .trim();
      activeSlot = {
        kind: 'section',
        number: assignedNum,
        title: cleanSectionTitle || candidateHeading,
        lines: [],
        fromH2: Boolean(h2),
      };
      continue;
    }

    // Keep bare subheading lines inside intro (e.g. "Methodologisch Kader") cleanly as subheadings
    if (
      !activeSlot &&
      slots.length === 0 &&
      INTRO_SUBSECTION_HEADING_REGEX.test(trimmed)
    ) {
      activeSlot = { kind: 'intro', number: '', title: 'Inleiding', lines: [`### ${trimmed}`] };
      continue;
    }

    if (activeSlot) {
      activeSlot.lines.push(line);
    } else {
      preambleLines.push(line);
    }
  }

  pushActiveSlot();

  // Extract optional subtitle line from preamble if short non-prose metadata
  const nonEmptyPreamble: string[] = [];
  for (const pLine of preambleLines) {
    const t = pLine.trim();
    if (
      !inferredSubtitle &&
      t &&
      t.length <= 130 &&
      !t.includes('|') &&
      nonEmptyPreamble.length === 0 &&
      !t.endsWith('.') &&
      !t.startsWith('-') &&
      !t.startsWith('#')
    ) {
      inferredSubtitle = t.replace(/^\*\*|\*\*$/g, '').trim();
    } else {
      nonEmptyPreamble.push(pLine);
    }
  }

  const introChunks: string[] = [];
  const preText = stripHtmlComments(nonEmptyPreamble.join('\n')).trim();
  if (preText) {
    introChunks.push(preText);
  }

  const conclusionChunks: string[] = [];
  const sections: SkeletonSection[] = [];
  let lockedTableCount = 0;

  for (const slot of slots) {
    const rawMd = stripHtmlComments(slot.lines.join('\n')).replace(/\n{3,}/g, '\n\n').trim();
    if (slot.kind === 'intro') {
      if (rawMd) introChunks.push(rawMd);
      continue;
    }
    if (slot.kind === 'conclusion') {
      if (rawMd) conclusionChunks.push(rawMd);
      continue;
    }
    const { lockedTables, proseMarkdown } = extractLockedTablesFromMarkdown(rawMd, slot.title);
    lockedTableCount += lockedTables.length;
    sections.push({
      number: slot.number,
      title: slot.title,
      rawMarkdown: rawMd,
      proseMarkdown,
      lockedTables,
    });
  }

  // Fallback if document had no ## headings at all
  if (sections.length === 0 && introChunks.length > 0) {
    const combined = introChunks.join('\n\n');
    const { lockedTables, proseMarkdown } = extractLockedTablesFromMarkdown(
      combined,
      inferredTitle || 'Kernanalyse',
    );
    lockedTableCount += lockedTables.length;
    sections.push({
      number: '1',
      title: inferredTitle || 'Kernanalyse',
      rawMarkdown: combined,
      proseMarkdown,
      lockedTables,
    });
    introChunks.length = 0;
  }

  const rawIntroMarkdown = stripHtmlComments(introChunks.join('\n\n')).trim();
  const introExtracted = rawIntroMarkdown
    ? extractLockedTablesFromMarkdown(rawIntroMarkdown, 'Inleiding')
    : { lockedTables: [], proseMarkdown: '' };
  lockedTableCount += introExtracted.lockedTables.length;

  const rawConclusionMarkdown = stripHtmlComments(conclusionChunks.join('\n\n')).trim();
  const conclusionExtracted = rawConclusionMarkdown
    ? extractLockedTablesFromMarkdown(rawConclusionMarkdown, 'Conclusie')
    : { lockedTables: [], proseMarkdown: '' };
  lockedTableCount += conclusionExtracted.lockedTables.length;

  const cleanChapterLabel = sanitizeCoverChapterLabel(
    metadata.chapterLabel?.trim() || inferredChapter || 'Onderzoeksdossier',
  );

  return {
    cover: {
      title: metadata.title?.trim() || inferredTitle || 'Onderzoeksrapport',
      chapterLabel: cleanChapterLabel,
      subtitle: metadata.subtitle?.trim() || inferredSubtitle || 'Onafhankelijk Steenwijkerland',
      dossierCode: metadata.dossierCode?.trim() || 'OS-2026',
    },
    introductionMarkdown: introExtracted.proseMarkdown,
    introLockedTables: introExtracted.lockedTables,
    sections,
    conclusionMarkdown: conclusionExtracted.proseMarkdown,
    conclusionLockedTables: conclusionExtracted.lockedTables,
    bibliography: extractedBibliography,
    bodyMarkdownWithoutBib: stripHtmlComments(bodyMarkdown),
    nestedPromotionsPrevented,
    lockedTableCount,
  };
}

