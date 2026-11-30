import type {
  AnalysisBullet,
  ConcreteAction,
  EvidenceQuote,
  MarginNote,
  PageArchetype,
  ReportData,
  ReportItem,
  ReportMetadata,
  ReportTable,
  TocEntry,
} from '../types/report';
import {
  bindNonBreakingUnits,
  normalizeTypography,
  parseInlineFormattingSegments,
  stripHtmlComments,
} from './editorialPipeline';
import { extractTrailingCaptionRow } from './documentSkeleton';
import {
  deduplicateBibliographyEntries,
  isCaptionJustHeaderList,
  META_NARRATIVE_QUOTE_REGEX,
  repairBannerHeaderTable,
  sanitizeCoverChapterLabel,
  SELF_CITATION_REGEX,
  SYNTHETIC_SOURCE_REGEX,
} from './groundingRules';

export const DEFAULT_METADATA: ReportMetadata = {
  title: 'Consensusanalyse 2022–2026',
  chapterLabel: 'Hoofdstuk 10',
  subtitle: 'Woningbouw, Vitaal Platteland & Bestuurlijke Transparantie in Steenwijkerland',
  author: 'Sammy van Andel',
  locationDate: 'Oldemarkt, 29 november 2026',
  website: 'Onafhankelijksteenwijkerland.nl',
  dossierCode: 'OS-2026-H10',
  colofon:
    'Samengesteld en inhoudelijk geverifieerd door de fractie Onafhankelijk Steenwijkerland; onderzoeksondersteuning met AI-bronsynthese onder menselijke eindverantwoordelijkheid.',
};

const VALID_ARCHETYPES: ReadonlySet<PageArchetype> = new Set([
  'A2_OPENING',
  'A3_ANALYSIS_MARGIN',
  'A4_DATA_EVIDENCE',
  'A5_DECISION_ACTION',
]);

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderFormattedHtml(input: string): string {
  return parseInlineFormattingSegments(bindNonBreakingUnits(input))
    .map((seg) => {
      const escaped = escapeHtml(seg.value);
      if (seg.type === 'bold') return `<strong>${escaped}</strong>`;
      if (seg.type === 'italic') return `<em>${escaped}</em>`;
      if (seg.type === 'sup') return `<sup class="os-sup">${escaped}</sup>`;
      return escaped;
    })
    .join('');
}

function stripFencedCodeDelimitersHtml(rawBlock: string): string {
  const lines = rawBlock.replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 0 && /^(?:```|~~~)/.test(lines[0].trim())) {
    lines.shift();
  }
  if (lines.length > 0 && /^(?:```|~~~)\s*$/.test(lines[lines.length - 1].trim())) {
    lines.pop();
  }
  return lines.join('\n');
}

export interface InlineBulletNode {
  indent: number;
  lines: string[];
  children: InlineBulletNode[];
}

export function parseInlineBulletBlock(paragraph: string): InlineBulletNode[] | null {
  const trimmed = paragraph.trim();
  if (!trimmed || /^(?:```|~~~)/.test(trimmed)) return null;
  const rawLines = paragraph.split('\n');
  if (!/^\s*[-*•]\s+/.test(rawLines[0] ?? '')) return null;

  const roots: InlineBulletNode[] = [];
  const stack: InlineBulletNode[] = [];

  for (const rawLine of rawLines) {
    if (!rawLine.trim()) continue;
    const bulletMatch = rawLine.match(/^(\s*)[-*•]\s+(.+)$/);
    if (bulletMatch) {
      const indent = bulletMatch[1].replace(/\t/g, '  ').length;
      const node: InlineBulletNode = {
        indent,
        lines: [bulletMatch[2].trim()],
        children: [],
      };
      while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
        stack.pop();
      }
      if (stack.length === 0) {
        roots.push(node);
      } else {
        stack[stack.length - 1].children.push(node);
      }
      stack.push(node);
    } else if (stack.length > 0) {
      stack[stack.length - 1].lines.push(rawLine.trim());
    } else if (roots.length > 0) {
      roots[roots.length - 1].lines.push(rawLine.trim());
    }
  }

  return roots.length > 0 ? roots : null;
}

function renderInlineBulletNodesHtml(nodes: InlineBulletNode[], isNested = false): string {
  const cls = isNested ? ' class="os-subbullets"' : ' class="os-inline-bullets"';
  return `<ul${cls}>${nodes
    .map((node) => {
      const linesHtml = node.lines.map((l) => renderFormattedHtml(l)).join('<br />');
      const childHtml = node.children.length > 0 ? renderInlineBulletNodesHtml(node.children, true) : '';
      return `<li>${linesHtml}${childHtml}</li>`;
    })
    .join('')}</ul>`;
}

export function renderProseParagraphHtml(paragraph: string): string {
  const trimmed = paragraph.trim();
  if (!trimmed) return '';

  if (/^(?:```|~~~)/.test(trimmed)) {
    return `<pre class="os-code-block"><code>${escapeHtml(stripFencedCodeDelimitersHtml(paragraph))}</code></pre>`;
  }

  const imageMatch = trimmed.match(
    /^!\[([^\]]*)\]\((data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+)\)$/i,
  );
  if (imageMatch) {
    const altText = imageMatch[1].trim();
    const isMeaningfulCaption =
      altText.length > 0 &&
      altText.length <= 100 &&
      !/^(?:image\d*|afbeelding\s*\d*|illustratie(?:\s+bij\s+onderzoeksrapport)?|figuur\s*\d*)$/i.test(
        altText,
      );
    const captionHtml = isMeaningfulCaption ? `<figcaption>${escapeHtml(altText)}</figcaption>` : '';
    return `<figure class="os-figure-image"><img src="${escapeHtml(imageMatch[2])}" alt="${escapeHtml(isMeaningfulCaption ? altText : '')}" />${captionHtml}</figure>`;
  }

  if (
    /^!\[[^\]]*\]\(data:image\//i.test(trimmed) ||
    /^data:image\/[a-z0-9.+-]+;base64,/i.test(trimmed)
  ) {
    return '';
  }

  const inlineBullets = parseInlineBulletBlock(paragraph);
  if (inlineBullets) {
    return renderInlineBulletNodesHtml(inlineBullets);
  }

  const boldHeadingMatch = trimmed.match(/^\*\*([^*]{2,140})\*\*$/);
  if (boldHeadingMatch && !boldHeadingMatch[1].trim().endsWith('.')) {
    return `<h4>${escapeHtml(boldHeadingMatch[1].trim())}</h4>`;
  }

  const numberedClauseMatch = trimmed.match(/^(\d{1,2})\.\s+([\s\S]+)$/);
  if (numberedClauseMatch) {
    return `<div class="os-numbered-clause"><span class="os-clause-num">${escapeHtml(numberedClauseMatch[1])}.</span><div>${renderFormattedHtml(numberedClauseMatch[2])}</div></div>`;
  }

  if (/^\[\[OS_TABLE_\d+\]\]$/.test(trimmed)) {
    return '';
  }

  return `<p>${renderFormattedHtml(paragraph)}</p>`;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => stripHtmlComments(entry).trim())
    .filter((entry) => entry.length > 0);
}

function normalizeArchetype(value: unknown, fallback: PageArchetype = 'A3_ANALYSIS_MARGIN'): PageArchetype {
  if (typeof value === 'string' && VALID_ARCHETYPES.has(value as PageArchetype)) {
    return value as PageArchetype;
  }
  return fallback;
}

function normalizeBullets(value: unknown): AnalysisBullet[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((bullet) => {
      if (!bullet || typeof bullet !== 'object') return null;
      const obj = bullet as Record<string, unknown>;
      const boldLead = asString(obj.boldLead);
      const text = asString(obj.text);
      if (!boldLead && !text) return null;
      return { boldLead, text };
    })
    .filter((entry): entry is AnalysisBullet => entry !== null);
}

function stripLeakedCitationArtifacts(input: string): string {
  return input
    .replace(/\s*\((?:[FQ]\d{2,4}(?:\s*[,;\-–]\s*[FQ]\d{2,4})*)\)/g, '')
    .replace(/\s*\[(?:[FQ]\d{2,4}(?:\s*[,;\-–]\s*[FQ]\d{2,4})*)\]/g, '')
    .replace(/\s*\(\s*z\.?\s*d\.?\s*\)/gi, '')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/(?<!\.)\.\.(?!\.)/g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function normalizeMarginNotes(value: unknown): MarginNote[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((note): MarginNote | null => {
      if (!note || typeof note !== 'object') return null;
      const obj = note as Record<string, unknown>;
      const text = stripLeakedCitationArtifacts(asString(obj.text));
      if (!text || text.length < 4) return null;
      const rawKind = asString(obj.kind);
      const kind: MarginNote['kind'] =
        rawKind === 'quote' || rawKind === 'apa' || rawKind === 'begrip' ? rawKind : 'apa';
      const wordCount = text.split(/\s+/).filter(Boolean).length;
      if (kind === 'begrip' && !text.includes(':') && wordCount < 3) {
        return null;
      }
      if (kind === 'quote' && wordCount < 4) {
        return null;
      }
      if (kind === 'apa') {
        const alphaCount = (text.match(/[a-zA-ZÀ-ÿ]/g) ?? []).length;
        if (alphaCount < 4 || /^(?:z\.?\s*d\.?|onbekend|eigen\s+analyse)\.?$/i.test(text)) {
          return null;
        }
      }
      return { kind, text };
    })
    .filter((entry): entry is MarginNote => entry !== null)
    .slice(0, 2);
}

function isChartAxisTickRow(row: string[]): boolean {
  const nonEmpty = row.map((c) => c.trim()).filter(Boolean);
  if (nonEmpty.length < 3) return false;

  const tickValues: number[] = [];
  for (let idx = 0; idx < nonEmpty.length; idx++) {
    const cell = nonEmpty[idx];
    const tickMatch = cell.match(
      /^(\d{1,3}(?:\.\d{3})*(?:,\d+)?)(?:\s*(?:stemmen|procent|%|zetels|punten))?$/i,
    );
    if (tickMatch) {
      const numeric = Number(tickMatch[1].replace(/\./g, '').replace(',', '.'));
      if (!Number.isFinite(numeric)) return false;
      tickValues.push(numeric);
      continue;
    }
    if (
      idx === nonEmpty.length - 1 &&
      /^(?:stemmen|procent|%|zetels|punten|aantal)$/i.test(cell)
    ) {
      continue;
    }
    return false;
  }

  if (tickValues.length < 3) return false;
  for (let i = 1; i < tickValues.length; i++) {
    if (tickValues[i] <= tickValues[i - 1]) return false;
  }
  const firstVal = tickValues[0];
  const step = tickValues[1] - firstVal;
  return firstVal === 0 || (step >= 5 && tickValues.every((v) => v % 5 === 0));
}

function cleanUnitAndSource(raw: string): string | undefined {
  let cleaned = stripLeakedCitationArtifacts(raw);
  if (!cleaned) return undefined;
  cleaned = cleaned
    .replace(/\s+op\s+basis\s+van\s*$/i, '')
    .replace(/\bop\s+basis\s+van\s*(?=[.,]|$)/gi, '')
    .replace(/^(?:bron|eenheid)\s*:\s*(?:z\.?\s*d\.?|onbekend|diverse\s+bronnen|deep\s+research(?:-rapport)?(?:\s*\([^)]*\))?|intern\s+rapport|eigen\s+analyse)\.?$/i, '')
    .replace(/\b(?:bron\s*:\s*)?deep\s+research(?:-rapport)?(?:\s*\([^)]*\))?/gi, '')
    .replace(/^(?:z\.?\s*d\.?|onbekend)\.?$/i, '')
    .replace(/\s+([.,;:])/g, '$1')
    .trim();
  if (!cleaned || /^(?:bron|eenheid)\s*:?\s*$/i.test(cleaned)) {
    return undefined;
  }
  if (/^(?:bron|eenheid)\s*:/i.test(cleaned) && SYNTHETIC_SOURCE_REGEX.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

function isUiNoiseTable(caption: string, headers: string[], rows: string[][]): boolean {
  if (rows.length === 0) return true;
  if (
    headers.length > 0 &&
    headers.every((h) => !h.trim() || /^(?:kolom|column)(?:\s*\d+)?$/i.test(h.trim()))
  ) {
    return true;
  }
  const totalCells = rows.reduce((sum, row) => sum + row.length, 0);
  if (totalCells === 0) return true;
  const nonEmptyCells = rows.reduce(
    (sum, row) => sum + row.filter((c) => c.trim().length > 0).length,
    0,
  );
  const emptyRatio = 1 - nonEmptyCells / totalCells;

  const combinedHeaderText = `${caption} ${headers.join(' ')}`.toLowerCase();
  const looksLikeUiChrome =
    /\b(?:legenda|alle\s+stations|filter(?:s|en|optie)?|actoren\s+en\s+harde\s+deadline|navigatie)\b/i.test(
      combinedHeaderText,
    );

  // Drop UI filter/legend blocks where data cells are mostly blank or single-column chips
  if (looksLikeUiChrome && (emptyRatio >= 0.35 || headers.length <= 2)) {
    return true;
  }
  if (emptyRatio >= 0.7 && rows.length <= 6) {
    return true;
  }
  return false;
}

function tableSignature(headers: string[]): string {
  return headers
    .map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join('|');
}

function rowSignature(row: string[]): string {
  return row.map((c) => c.trim().toLowerCase().replace(/\s+/g, ' ')).join('|');
}

function normalizeTables(value: unknown, sectionTitle = ''): ReportTable[] {
  if (!Array.isArray(value)) return [];
  const cleanedTables = value
    .map((table): ReportTable | null => {
      if (!table || typeof table !== 'object') return null;
      const obj = table as Record<string, unknown>;
      const headers = Array.isArray(obj.headers)
        ? obj.headers.map((h) => (typeof h === 'string' ? h.trim() : String(h ?? '').trim()))
        : [];
      const rawRows = Array.isArray(obj.rows)
        ? obj.rows
            .filter((r): r is unknown[] => Array.isArray(r))
            .map((row) =>
              row.map((cell) => (typeof cell === 'string' ? cell.trim() : String(cell ?? '').trim())),
            )
            .filter((row) => row.some((cell) => cell.length > 0) && !isChartAxisTickRow(row))
        : [];
      const trailingMeta = extractTrailingCaptionRow(rawRows);
      const rows = trailingMeta.rows;
      let caption = asString(obj.caption).trim();
      if (trailingMeta.extractedCaption && (!caption || isCaptionJustHeaderList(caption, headers) || caption.endsWith('kerncijfers') || caption.endsWith('kernoverzicht'))) {
        caption = trailingMeta.extractedCaption;
      }
      if (isCaptionJustHeaderList(caption, headers)) {
        caption = sectionTitle ? `${sectionTitle} — kernoverzicht` : '';
      }
      const unitAndSource = cleanUnitAndSource(asString(obj.unitAndSource) || trailingMeta.extractedSource || '');
      if (headers.length === 0 && rows.length === 0) return null;
      const repaired = repairBannerHeaderTable({ caption, headers, rows });
      let finalCaption = repaired.caption;
      if (isCaptionJustHeaderList(finalCaption, repaired.headers)) {
        finalCaption = sectionTitle ? `${sectionTitle} — kernoverzicht` : '';
      }
      if (isUiNoiseTable(finalCaption, repaired.headers, repaired.rows)) return null;
      return {
        caption: finalCaption,
        headers: repaired.headers,
        rows: repaired.rows,
        unitAndSource,
      };
    })
    .filter((entry): entry is ReportTable => entry !== null);

  // Deduplicate exact-row duplicates and merge continuation tables sharing identical headers
  const merged: ReportTable[] = [];
  for (const tbl of cleanedTables) {
    const hdrSig = tableSignature(tbl.headers);
    const tblRowsSig = tbl.rows.map(rowSignature).join('\n');

    const exactRowDuplicate = merged.some(
      (existing) => existing.rows.map(rowSignature).join('\n') === tblRowsSig,
    );
    if (exactRowDuplicate) {
      continue;
    }

    const headerMatch = hdrSig
      ? merged.find((existing) => tableSignature(existing.headers) === hdrSig)
      : undefined;

    if (headerMatch) {
      const existingRowSet = new Set(headerMatch.rows.map(rowSignature));
      for (const row of tbl.rows) {
        const rSig = rowSignature(row);
        if (!existingRowSet.has(rSig)) {
          existingRowSet.add(rSig);
          headerMatch.rows.push(row);
        }
      }
      if (!headerMatch.unitAndSource && tbl.unitAndSource) {
        headerMatch.unitAndSource = tbl.unitAndSource;
      }
      continue;
    }

    merged.push(tbl);
  }

  return merged;
}

function normalizeEvidenceQuotes(value: unknown): EvidenceQuote[] {
  if (!Array.isArray(value)) return [];
  const seenQuotes = new Set<string>();
  return value
    .map((q): EvidenceQuote | null => {
      if (!q || typeof q !== 'object') return null;
      const obj = q as Record<string, unknown>;
      const quote = stripLeakedCitationArtifacts(asString(obj.quote));
      const apaCitation = stripLeakedCitationArtifacts(asString(obj.apaCitation));
      if (!quote && !apaCitation) return null;

      const quoteWords = quote.split(/\s+/).filter(Boolean).length;
      const hasValidYear = /\b(?:18|19|20)\d{2}\b/.test(apaCitation);
      const isPureFootnoteRef = /^\s*(?:\[\d+\]|\d+)(?:\s*[,;\-–.]\s*(?:\[\d+\]|\d+))*\s*$/.test(
        apaCitation,
      );
      const apaAlphaChars = (apaCitation.match(/[a-zA-ZÀ-ÿ]/g) ?? []).length;
      const hasUrl = /https?:\/\//i.test(apaCitation);
      const isMissingSubstantiveSource =
        !apaCitation ||
        apaCitation.length < 4 ||
        isPureFootnoteRef ||
        (!hasUrl && apaAlphaChars < 4);
      const isSyntheticUndated =
        /\bz\.?\s*d\.?\b/i.test(apaCitation) ||
        /\b(?:onbekende?\s+bron|auteur\s+onbekend|diverse\s+bronnen|deep\s+research|niet\s+gespecificeerd|eigen\s+analyse)\b/i.test(
          apaCitation,
        );
      const isSelfCitation = SELF_CITATION_REGEX.test(apaCitation);
      const isMetaNarrative = quote ? META_NARRATIVE_QUOTE_REGEX.test(quote) : false;

      if (isMissingSubstantiveSource || isSyntheticUndated || isSelfCitation || isMetaNarrative) {
        return null;
      }
      if (quote && quoteWords < 6 && !hasValidYear) {
        return null;
      }
      if (quote && quoteWords < 4) {
        return null;
      }

      const normKey = quote.toLowerCase().replace(/\s+/g, ' ');
      if (normKey && seenQuotes.has(normKey)) {
        return null;
      }
      if (normKey) {
        seenQuotes.add(normKey);
      }

      return { quote, apaCitation };
    })
    .filter((entry): entry is EvidenceQuote => entry !== null);
}

function normalizeConcreteAction(value: unknown): ConcreteAction | null {
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;
  const headline = asString(obj.headline).trim();
  const proposedInstrument = asString(obj.proposedInstrument).trim();
  const summary = asString(obj.summary).trim();
  if (!headline && !proposedInstrument && !summary) return null;
  return { headline, proposedInstrument, summary };
}

export function normalizeConsensusPercentage(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || /onbekend/i.test(trimmed)) return null;
    const parsed = Number(trimmed.replace('%', '').replace(',', '.'));
    if (!Number.isFinite(parsed)) return null;
    const clamped = Math.min(100, Math.max(0, parsed));
    return Math.round(clamped * 10) / 10;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const clamped = Math.min(100, Math.max(0, value));
    return Math.round(clamped * 10) / 10;
  }
  return null;
}

export function isNumericCell(cell: string): boolean {
  const trimmed = cell.trim();
  if (!trimmed) return false;
  return /^[€+\-▲▼]?\s*\d[\d.,/\s%-]*(?:zetels?|%|miljoen|mln)?$/i.test(trimmed);
}

export interface NormalizeReportOptions {
  hasPartyManifesto?: boolean;
}

function isMultiplierNotRatioContext(context: string): boolean {
  const trimmed = context.trim();
  if (!trimmed) return false;
  if (/\b(?:weeg)?factor\b|\bkeer\s+zo\b|\bx\s+zwaarder\b|\bvermenigvuldig/i.test(trimmed)) {
    return !trimmed.includes('%') && !/\bvan\s+de\s+\d+/i.test(trimmed);
  }
  return false;
}

function isDirectChildNumber(parentNumber: string, childNumber: string): boolean {
  const cleanParent = parentNumber.trim().replace(/\.$/, '');
  const cleanChild = childNumber.trim().replace(/\.$/, '');
  return Boolean(cleanParent && cleanChild.startsWith(`${cleanParent}.`));
}

export function isStubParentSection(item: ReportItem, nextItem?: ReportItem): boolean {
  const totalProseChars = item.proseParagraphs.join(' ').trim().length;
  const threshold = nextItem && isDirectChildNumber(item.number, nextItem.number) ? 450 : 240;
  return (
    totalProseChars < threshold &&
    item.tables.length === 0 &&
    item.analysisBullets.length === 0 &&
    item.evidenceQuotes.length === 0 &&
    !item.partyManifestoQuote.trim() &&
    !(item.showConsensusMeter && item.consensusPercentage !== null) &&
    !item.concreteAction
  );
}

function deduplicateTablesAcrossSections(items: ReportItem[]): void {
  interface KeptTableRef {
    sectionIdx: number;
    tableIdx: number;
    hdrSig: string;
    rowsSig: string;
    rowSet: Set<string>;
    rowCount: number;
  }

  const kept: KeptTableRef[] = [];
  const dropped = new Set<string>();

  for (let sIdx = 0; sIdx < items.length; sIdx++) {
    const tables = items[sIdx].tables;
    for (let tIdx = 0; tIdx < tables.length; tIdx++) {
      const tbl = tables[tIdx];
      const hdrSig = tableSignature(tbl.headers);
      const rowSigs = tbl.rows.map(rowSignature);
      const rowsSig = rowSigs.join('\n');
      const rowSet = new Set(rowSigs);
      if (rowSigs.length === 0) continue;

      let matchedRefIdx = -1;
      for (let k = 0; k < kept.length; k++) {
        const ref = kept[k];
        if (dropped.has(`${ref.sectionIdx}:${ref.tableIdx}`)) continue;

        if (ref.rowsSig === rowsSig) {
          matchedRefIdx = k;
          break;
        }
        if (hdrSig && ref.hdrSig === hdrSig) {
          let shared = 0;
          for (const r of rowSet) {
            if (ref.rowSet.has(r)) shared++;
          }
          const minRows = Math.min(ref.rowSet.size, rowSet.size);
          if (minRows > 0 && shared / minRows >= 0.7) {
            matchedRefIdx = k;
            break;
          }
        }
      }

      if (matchedRefIdx === -1) {
        kept.push({
          sectionIdx: sIdx,
          tableIdx: tIdx,
          hdrSig,
          rowsSig,
          rowSet,
          rowCount: tbl.rows.length,
        });
        continue;
      }

      const existing = kept[matchedRefIdx];
      const existingTbl = items[existing.sectionIdx].tables[existing.tableIdx];
      if (tbl.rows.length > existing.rowCount) {
        if (!tbl.unitAndSource && existingTbl.unitAndSource) {
          tbl.unitAndSource = existingTbl.unitAndSource;
        }
        dropped.add(`${existing.sectionIdx}:${existing.tableIdx}`);
        kept[matchedRefIdx] = {
          sectionIdx: sIdx,
          tableIdx: tIdx,
          hdrSig,
          rowsSig,
          rowSet,
          rowCount: tbl.rows.length,
        };
      } else {
        if (!existingTbl.unitAndSource && tbl.unitAndSource) {
          existingTbl.unitAndSource = tbl.unitAndSource;
        }
        dropped.add(`${sIdx}:${tIdx}`);
      }
    }
  }

  if (dropped.size === 0) return;

  for (let sIdx = 0; sIdx < items.length; sIdx++) {
    const oldTables = items[sIdx].tables;
    const indexMap = new Map<number, number>();
    const keptTables: ReportTable[] = [];
    for (let tIdx = 0; tIdx < oldTables.length; tIdx++) {
      if (!dropped.has(`${sIdx}:${tIdx}`)) {
        indexMap.set(tIdx, keptTables.length);
        keptTables.push(oldTables[tIdx]);
      }
    }
    items[sIdx].tables = keptTables;
    items[sIdx].proseParagraphs = items[sIdx].proseParagraphs
      .map((para) => {
        const m = para.trim().match(/^\[\[OS_TABLE_(\d+)\]\]$/);
        if (!m) return para;
        const nextIdx = indexMap.get(Number(m[1]));
        return nextIdx === undefined ? null : `[[OS_TABLE_${nextIdx}]]`;
      })
      .filter((p): p is string => p !== null);
  }
}

export function normalizeReportData(
  raw: unknown,
  fallbackMetadata: Partial<ReportMetadata> = {},
  options: NormalizeReportOptions = {},
): ReportData {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawCover =
    source.cover && typeof source.cover === 'object'
      ? (source.cover as Record<string, unknown>)
      : {};
  const rawIntro =
    source.introduction && typeof source.introduction === 'object'
      ? (source.introduction as Record<string, unknown>)
      : {};
  const rawConclusion =
    source.conclusion && typeof source.conclusion === 'object'
      ? (source.conclusion as Record<string, unknown>)
      : {};

  const hasCustomCoverContext =
    'chapterLabel' in fallbackMetadata || 'dossierCode' in fallbackMetadata;

  const fallbackChapter =
    hasCustomCoverContext ? 'Onderzoeksdossier' : DEFAULT_METADATA.chapterLabel;
  const rawCoverLabel = sanitizeCoverChapterLabel(
    asString(rawCover.chapterLabel).trim(),
    fallbackChapter,
  );

  const stripWrappingBold = (val: string) =>
    val.trim().replace(/^\*\*|\*\*$/g, '').trim();

  const cover: ReportMetadata = {
    title: stripWrappingBold(
      fallbackMetadata.title?.trim() ||
        asString(rawCover.title).trim() ||
        DEFAULT_METADATA.title,
    ),
    chapterLabel: stripWrappingBold(
      sanitizeCoverChapterLabel(fallbackMetadata.chapterLabel?.trim() || '', '') ||
        rawCoverLabel,
    ),
    subtitle: stripWrappingBold(
      fallbackMetadata.subtitle?.trim() ||
        asString(rawCover.subtitle).trim() ||
        (hasCustomCoverContext ? 'Onafhankelijk Steenwijkerland' : DEFAULT_METADATA.subtitle),
    ),
    author:
      fallbackMetadata.author?.trim() ||
      asString(rawCover.author).trim() ||
      DEFAULT_METADATA.author,
    locationDate:
      fallbackMetadata.locationDate?.trim() ||
      asString(rawCover.locationDate).trim() ||
      DEFAULT_METADATA.locationDate,
    website:
      fallbackMetadata.website?.trim() ||
      asString(rawCover.website).trim() ||
      DEFAULT_METADATA.website,
    dossierCode:
      fallbackMetadata.dossierCode?.trim() ||
      asString(rawCover.dossierCode).trim() ||
      (hasCustomCoverContext ? 'OS-2026' : DEFAULT_METADATA.dossierCode),
    colofon:
      fallbackMetadata.colofon?.trim() ||
      asString(rawCover.colofon).trim() ||
      DEFAULT_METADATA.colofon,
  };

  const rawItems: ReportItem[] = Array.isArray(source.items)
    ? source.items
        .map((item, idx): ReportItem | null => {
          if (!item || typeof item !== 'object') return null;
          const obj = item as Record<string, unknown>;
          const number = asString(obj.number).trim() || String(idx + 1);
          const escapedNum = number.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const rawTitle = (asString(obj.title).trim() || `Standpunt ${number}`)
            .replace(/^\*\*|\*\*$/g, '')
            .replace(
              new RegExp(
                `^(?:(?:Hoofdstuk|Deel|Fase|Onderdeel|Sectie|Paragraaf|Stap|Module)\\s+)?${escapedNum}\\\\?[.:–\\-)]?\\s+`,
                'i',
              ),
              '',
            )
            .trim();
          const title = normalizeTypography(rawTitle);
          const rawContext = asString(obj.consensusContext).replace(/\*\*/g, '').trim();
          const consensusContext = /^(?:consensus|onbekend)$/i.test(rawContext) ? '' : rawContext;
          let consensusPercentage = normalizeConsensusPercentage(obj.consensusPercentage);
          if (consensusPercentage !== null && isMultiplierNotRatioContext(consensusContext)) {
            consensusPercentage = null;
          }
          const tables = normalizeTables(obj.tables, title);
          const concreteAction = normalizeConcreteAction(obj.concreteAction);

          const defaultArchetype: PageArchetype =
            tables.some((t) => t.headers.length >= 3)
              ? 'A4_DATA_EVIDENCE'
              : concreteAction
                ? 'A5_DECISION_ACTION'
                : 'A3_ANALYSIS_MARGIN';

          const explicitShow =
            typeof obj.showConsensusMeter === 'boolean'
              ? obj.showConsensusMeter
              : consensusPercentage !== null;

          const partyManifestoQuote =
            options.hasPartyManifesto === false ? '' : asString(obj.partyManifestoQuote);

          return {
            number,
            title,
            archetype: normalizeArchetype(obj.archetype, defaultArchetype),
            partyManifestoQuote,
            showConsensusMeter: consensusPercentage !== null && explicitShow,
            consensusPercentage,
            consensusContext,
            proseParagraphs: asStringArray(obj.proseParagraphs),
            analysisBullets: normalizeBullets(obj.analysisBullets),
            marginNotes: normalizeMarginNotes(obj.marginNotes),
            tables,
            evidenceQuotes: normalizeEvidenceQuotes(obj.evidenceQuotes),
            concreteAction,
          };
        })
        .filter((entry): entry is ReportItem => entry !== null)
    : [];

  // Deduplicate accidental consecutive duplicate sections sharing identical number + title
  const items: ReportItem[] = [];
  for (const item of rawItems) {
    const prev = items[items.length - 1];
    if (
      prev &&
      prev.number.toLowerCase() === item.number.toLowerCase() &&
      prev.title.toLowerCase() === item.title.toLowerCase()
    ) {
      prev.proseParagraphs = Array.from(
        new Set([...prev.proseParagraphs, ...item.proseParagraphs]),
      );
      prev.tables = normalizeTables([...prev.tables, ...item.tables], prev.title);
      prev.evidenceQuotes = normalizeEvidenceQuotes([
        ...prev.evidenceQuotes,
        ...item.evidenceQuotes,
      ]);
      continue;
    }
    items.push(item);
  }

  // Deduplicate identical or near-identical infographic tables accidentally emitted across different sections
  deduplicateTablesAcrossSections(items);

  const introTitle = asString(rawIntro.title).trim() || 'Inleiding';
  const introBullets = normalizeBullets(rawIntro.bullets);
  const introTables = normalizeTables(rawIntro.tables, introTitle);

  const conclusionTitle = asString(rawConclusion.title).trim() || 'Conclusie';
  const conclusionBullets = normalizeBullets(rawConclusion.bullets);
  const conclusionTables = normalizeTables(rawConclusion.tables, conclusionTitle);

  return {
    cover,
    introduction: {
      title: introTitle,
      subtitle: asString(rawIntro.subtitle),
      prioritiesBox: asStringArray(rawIntro.prioritiesBox).slice(0, 3),
      paragraphs: asStringArray(rawIntro.paragraphs),
      ...(introBullets.length > 0 ? { bullets: introBullets } : {}),
      ...(introTables.length > 0 ? { tables: introTables } : {}),
    },
    items,
    conclusion: {
      title: conclusionTitle,
      paragraphs: asStringArray(rawConclusion.paragraphs),
      ...(conclusionBullets.length > 0 ? { bullets: conclusionBullets } : {}),
      ...(conclusionTables.length > 0 ? { tables: conclusionTables } : {}),
      concreteAction: normalizeConcreteAction(rawConclusion.concreteAction),
    },
    bibliography: deduplicateBibliographyEntries(asStringArray(source.bibliography)),
  };
}

export interface ConsensusDisplay {
  label: string;
  percentageText: string;
  tone: 'high' | 'medium' | 'low' | 'unknown';
}

function formatPercentageNl(value: number): string {
  const clamped = Math.min(100, Math.max(0, Math.round(value * 10) / 10));
  return Number.isInteger(clamped)
    ? `${clamped}%`
    : `${clamped.toFixed(1).replace('.', ',')}%`;
}

export function getConsensusDisplay(percentage: number | null): ConsensusDisplay {
  if (percentage === null || !Number.isFinite(percentage)) {
    return {
      label: 'Consensus onbekend',
      percentageText: 'Onbekend',
      tone: 'unknown',
    };
  }
  const clamped = Math.min(100, Math.max(0, Math.round(percentage * 10) / 10));
  const percentageText = formatPercentageNl(clamped);
  if (clamped >= 70) {
    return {
      label: 'Brede raadsconsensus',
      percentageText,
      tone: 'high',
    };
  }
  if (clamped >= 40) {
    return {
      label: 'Verdeelde consensus',
      percentageText,
      tone: 'medium',
    };
  }
  return {
    label: 'Geringe consensus',
    percentageText,
    tone: 'low',
  };
}

export interface MeterBadgeHeader {
  title: string;
  badge: string;
  percentageText: string;
  tone: ConsensusDisplay['tone'];
}

const COUNCIL_RATIO_REGEX =
  /\b(?:raad|raadszetel|raadszetels|zetel|zetels|motie|moties|amendement|fractie|fracties|stemmen|raadsmeerderheid|gemeenteraad)\b/i;
const POLL_SHARE_REGEX =
  /\b(?:peiling|ondervraag|respondenten|steun|draagvlak|stemmers|kiezers|aandeel|procent\s+van\s+de)\b/i;

export function getMeterBadgeHeader(
  percentage: number | null,
  context = '',
): MeterBadgeHeader {
  const consensus = getConsensusDisplay(percentage);
  if (COUNCIL_RATIO_REGEX.test(context)) {
    return {
      title: 'Datagebonden raadsverhouding',
      badge: consensus.label,
      percentageText: consensus.percentageText,
      tone: consensus.tone,
    };
  }
  const badge =
    percentage === null
      ? 'Geen verhouding'
      : !context.trim() || POLL_SHARE_REGEX.test(context)
        ? 'Peiling / Aandeel'
        : 'Kernpercentage';
  return {
    title: 'Datagebonden kerncijfer',
    badge,
    percentageText: consensus.percentageText,
    tone: consensus.tone,
  };
}

export function computeSectionPageStarts(
  sheetHeightsPx: number[],
  singleSheetHeightPx: number,
  overflowPageHeightPx: number,
): { starts: number[]; totalPages: number } {
  if (sheetHeightsPx.length === 0) {
    return { starts: [], totalPages: 0 };
  }

  const starts: number[] = [];
  let cursor = 1;
  const baseHeight = Math.max(1, singleSheetHeightPx);
  const perExtraPage = Math.max(200, overflowPageHeightPx);

  for (let i = 0; i < sheetHeightsPx.length; i++) {
    starts.push(cursor);
    if (i === 0) {
      cursor += 1;
      continue;
    }
    const overflow = Math.max(0, sheetHeightsPx[i] - (baseHeight + 14));
    const span = overflow === 0 ? 1 : 1 + Math.ceil(overflow / perExtraPage);
    cursor += span;
  }

  return {
    starts,
    totalPages: cursor - 1,
  };
}

export interface ItemSheetGroup {
  items: Array<{ item: ReportItem; originalIdx: number }>;
}

/**
 * Groups report items into A4 sheet buckets. When pagePerItem is enabled, stub parent
 * sections (e.g. a bare "2. Theme" heading with only a short lead sentence and no tables/quotes)
 * are bundled with the following sub-section so print output never emits near-blank 1-line pages.
 */
export function groupItemsIntoSheets(
  items: ReportItem[],
  pagePerItem: boolean,
): { sheets: ItemSheetGroup[]; itemToSheetOffset: number[] } {
  if (items.length === 0) {
    return { sheets: [], itemToSheetOffset: [] };
  }

  if (!pagePerItem) {
    return {
      sheets: [{ items: items.map((item, originalIdx) => ({ item, originalIdx })) }],
      itemToSheetOffset: items.map(() => 0),
    };
  }

  const sheets: ItemSheetGroup[] = [];
  const itemToSheetOffset = new Array<number>(items.length);
  let pendingStubs: Array<{ item: ReportItem; originalIdx: number }> = [];

  for (let i = 0; i < items.length; i++) {
    const entry = { item: items[i], originalIdx: i };
    if (isStubParentSection(items[i], items[i + 1]) && i < items.length - 1) {
      pendingStubs.push(entry);
      continue;
    }

    const sheetIdx = sheets.length;
    const grouped = [...pendingStubs, entry];
    pendingStubs = [];
    for (const member of grouped) {
      itemToSheetOffset[member.originalIdx] = sheetIdx;
    }
    sheets.push({ items: grouped });
  }

  if (pendingStubs.length > 0) {
    const sheetIdx = sheets.length;
    for (const member of pendingStubs) {
      itemToSheetOffset[member.originalIdx] = sheetIdx;
    }
    sheets.push({ items: pendingStubs });
  }

  return { sheets, itemToSheetOffset };
}

export function hasIntroductionContent(report: ReportData): boolean {
  return (
    report.introduction.paragraphs.length > 0 ||
    report.introduction.prioritiesBox.length > 0 ||
    (report.introduction.bullets?.length ?? 0) > 0 ||
    (report.introduction.tables?.length ?? 0) > 0
  );
}

export function hasConclusionContent(report: ReportData): boolean {
  return (
    report.conclusion.paragraphs.length > 0 ||
    (report.conclusion.bullets?.length ?? 0) > 0 ||
    (report.conclusion.tables?.length ?? 0) > 0 ||
    Boolean(report.conclusion.concreteAction)
  );
}

export function hasLongUnbrokenToken(text: string): boolean {
  if (/https?:\/\/\S+|[A-Za-z0-9]+_[A-Za-z0-9_]+/i.test(text)) {
    return true;
  }
  const tokens = text.split(/\s+/);
  for (const tok of tokens) {
    if (tok.length >= 16 && /[/:=+?&@]/.test(tok)) {
      return true;
    }
    const subparts = tok.split(/[-–—]/);
    if (subparts.some((part) => part.length >= 28)) {
      return true;
    }
  }
  return false;
}

export function buildTableOfContents(
  report: ReportData,
  options?: { omitEmpty?: boolean },
): TocEntry[] {
  const omitEmpty = options?.omitEmpty ?? false;
  const entries: TocEntry[] = report.items.map((item, idx) => ({
    numberLabel: item.number,
    title: item.title,
    anchorId: `standpunt-${idx + 1}`,
    kind: 'item',
    pageHint: 4 + idx,
  }));

  const conclusionPage = 4 + report.items.length;
  if (!omitEmpty || hasConclusionContent(report)) {
    entries.push({
      numberLabel: '—',
      title: report.conclusion.title || 'Conclusie',
      anchorId: 'conclusie',
      kind: 'conclusion',
      pageHint: conclusionPage,
    });
  }

  if (!omitEmpty || report.bibliography.length > 0) {
    entries.push({
      numberLabel: '—',
      title: 'Literatuurlijst',
      anchorId: 'literatuurlijst',
      kind: 'bibliography',
      pageHint: conclusionPage + 1,
    });
  }

  return entries;
}

function stripMarkdownFormattingForMeasure(text: string): string {
  return text
    .replace(/\*\*/g, '')
    .replace(/(^|\s)[*_](?=\S)|(?<=\S)[*_](?=\s|$|[.,;:!?])/g, '$1')
    .trim();
}

function getLongestWordLength(text: string): number {
  const withoutUrls = stripMarkdownFormattingForMeasure(text).replace(/https?:\/\/\S+/gi, '');
  const words = withoutUrls.split(/[\s/\-–—]+/).filter(Boolean);
  let maxLen = 0;
  for (const w of words) {
    const clean = w.replace(/^[*_“"'(]+|[*_”"'),.:;!?]+$/g, '');
    if (clean.length > maxLen) maxLen = clean.length;
  }
  return maxLen;
}

/**
 * Computes balanced proportional column widths (summing to 100%) using iterative
 * water-filling so fixed-layout print tables fit 172mm cleanly, short code/flag columns
 * stay compact on 7–9 column tables, and rich description columns never collapse.
 */
export function computeTableColumnWidths(headers: string[], rows: string[][]): string[] {
  const colCount = Math.max(headers.length, rows[0]?.length ?? 0);
  if (colCount <= 0) return [];
  if (colCount === 1) return ['100%'];

  const weights: number[] = [];
  const floors: number[] = [];

  for (let c = 0; c < colCount; c++) {
    const header = stripMarkdownFormattingForMeasure(headers[c] ?? '');
    const cellValues = rows.map((r) => stripMarkdownFormattingForMeasure(r[c] ?? ''));
    const effectiveLengths = [
      Math.max(header.length, 4),
      ...cellValues.map((v) => {
        if (/https?:\/\//i.test(v)) return Math.min(44, Math.max(20, v.length * 0.55));
        return v.length;
      }),
    ].sort((a, b) => a - b);

    const p80 =
      effectiveLengths[
        Math.min(effectiveLengths.length - 1, Math.floor(effectiveLengths.length * 0.8))
      ] ?? header.length;

    const maxHeaderWord = getLongestWordLength(header);
    const maxDataWord = Math.min(28, Math.max(0, ...cellValues.map(getLongestWordLength)));
    const allNumericOrShort =
      cellValues.every((v) => !v || (isNumericCell(v) && v.length <= 16)) &&
      header.length <= 18;
    const isUrlCol = cellValues.some((v) => /https?:\/\//i.test(v));
    const isCompactCodeOrFlag =
      !allNumericOrShort &&
      !isUrlCol &&
      colCount >= 6 &&
      p80 <= 10 &&
      maxDataWord <= 10 &&
      header.length <= 14;
    const isTinyFlagCol =
      isCompactCodeOrFlag && p80 <= 4 && maxDataWord <= 4 && maxHeaderWord <= 5;

    const maxColFloor =
      colCount >= 6
        ? Math.min(18, Math.floor(86 / colCount) + 4)
        : colCount >= 4
          ? Math.min(24, Math.floor(100 / colCount) + 4)
          : colCount === 3
            ? 30
            : 34;

    let minPct: number;
    if (colCount <= 5) {
      minPct = Math.min(
        maxColFloor,
        Math.max(
          allNumericOrShort ? (header.length >= 10 ? 10 : 9) : 13,
          Math.round(Math.max(maxHeaderWord * 1.15, maxDataWord * 0.90)),
        ),
      );
    } else {
      const baseFloor = isTinyFlagCol
        ? 4.6
        : isCompactCodeOrFlag
          ? Math.max(7.8, maxDataWord * 1.28)
          : allNumericOrShort
            ? 6.5
            : isUrlCol
              ? 11.5
              : 9;
      const wordFloor =
        isCompactCodeOrFlag && !isTinyFlagCol
          ? Math.max(maxHeaderWord * 0.95, maxDataWord * 1.28)
          : Math.max(
              maxHeaderWord * (colCount >= 8 ? 0.78 : colCount === 7 ? 0.92 : 1.16),
              maxDataWord * (colCount >= 8 ? 0.65 : 0.78),
            );
      minPct = Math.min(maxColFloor, Math.max(baseFloor, Math.round(wordFloor * 10) / 10));
    }
    floors.push(minPct);

    let rawWeight: number;
    if (allNumericOrShort) {
      rawWeight = Math.max(minPct, Math.min(colCount >= 6 ? 16 : 22, Math.max(p80 + 3.5, header.length * 0.9)));
    } else if (isTinyFlagCol) {
      rawWeight = Math.max(minPct, Math.min(7.5, Math.max(p80 + 1.2, header.length * 0.65)));
    } else if (isCompactCodeOrFlag) {
      rawWeight = Math.max(minPct, Math.min(11, Math.max(p80 + 2.5, header.length * 0.9)));
    } else if (isUrlCol) {
      rawWeight = Math.max(minPct, Math.min(colCount >= 8 ? 19 : 24, Math.round(p80 * 0.45 + 5)));
    } else if (colCount <= 3) {
      rawWeight = Math.max(
        minPct,
        Math.min(155, Math.round(Math.min(p80, 260) * 0.5 + maxDataWord * 0.82 + 4)),
      );
    } else {
      rawWeight = Math.max(minPct, Math.min(76, Math.round(p80 * 0.58 + maxDataWord * 0.82 + 4)));
    }
    weights.push(rawWeight);
  }

  // Cap total floors at 88% so iterative water-filling always has positive slack
  const floorSum = floors.reduce((acc, f) => acc + f, 0);
  if (floorSum > 88) {
    const scale = 88 / floorSum;
    for (let c = 0; c < colCount; c++) {
      floors[c] = Math.max(4.5, Math.round(floors[c] * scale * 10) / 10);
      if (weights[c] < floors[c]) weights[c] = floors[c];
    }
  }

  // Iterative water-filling distribution
  const pcts = new Array<number>(colCount).fill(0);
  const locked = new Array<boolean>(colCount).fill(false);
  let remainingBudget = 100;

  while (true) {
    let unlockedWeight = 0;
    let unlockedCount = 0;
    for (let c = 0; c < colCount; c++) {
      if (!locked[c]) {
        unlockedWeight += weights[c];
        unlockedCount++;
      }
    }
    if (unlockedCount === 0) break;
    if (unlockedWeight <= 0) {
      const equalShare = remainingBudget / unlockedCount;
      for (let c = 0; c < colCount; c++) {
        if (!locked[c]) pcts[c] = Math.max(floors[c], equalShare);
      }
      break;
    }

    let newlyLocked = false;
    for (let c = 0; c < colCount; c++) {
      if (locked[c]) continue;
      const share = (weights[c] / unlockedWeight) * remainingBudget;
      if (share < floors[c]) {
        pcts[c] = floors[c];
        locked[c] = true;
        remainingBudget -= floors[c];
        newlyLocked = true;
      } else {
        pcts[c] = share;
      }
    }
    if (!newlyLocked) break;
  }

  for (let c = 0; c < colCount; c++) {
    pcts[c] = Math.max(floors[c], Math.round(pcts[c] * 10) / 10);
  }

  const sum = pcts.reduce((acc, p) => acc + p, 0);
  if (Math.abs(sum - 100) > 0.01) {
    let widestIdx = 0;
    for (let c = 1; c < colCount; c++) {
      if (pcts[c] > pcts[widestIdx]) widestIdx = c;
    }
    pcts[widestIdx] = Math.max(floors[widestIdx], Math.round((pcts[widestIdx] + (100 - sum)) * 10) / 10);
  }

  return pcts.map((p) => `${p}%`);
}

function renderHtmlTable(table: ReportTable): string {
  const colWidths = computeTableColumnWidths(table.headers, table.rows);
  const isWideTable = table.headers.length >= 7;
  const colgroupHtml =
    colWidths.length > 0
      ? `<colgroup>${colWidths.map((w) => `<col style="width: ${w};" />`).join('')}</colgroup>`
      : '';
  const colNumericFlags = table.headers.map(
    (_h, hIdx) =>
      table.rows.some((r) => Boolean((r[hIdx] ?? '').trim())) &&
      table.rows.every((r) => !(r[hIdx] ?? '').trim() || isNumericCell(r[hIdx] ?? '')),
  );
  return `<figure class="os-table-wrap">
      ${table.caption ? `<figcaption class="os-table-title">${renderFormattedHtml(table.caption)}</figcaption>` : ''}
      <table class="os-tufte-table${isWideTable ? ' os-tufte-table-wide' : ''}">
        ${colgroupHtml}
        <thead>
          <tr>${table.headers
            .map((h, hIdx) => `<th${colNumericFlags[hIdx] ? ' class="num"' : ''}>${renderFormattedHtml(h)}</th>`)
            .join('')}</tr>
        </thead>
        <tbody>
          ${table.rows
            .map(
              (row) =>
                `<tr>${row
                  .map((cell, cIdx) => {
                    const cls = colNumericFlags[cIdx] && isNumericCell(cell)
                      ? 'num'
                      : hasLongUnbrokenToken(cell)
                        ? 'break-url'
                        : '';
                    return `<td${cls ? ` class="${cls}"` : ''}>${renderFormattedHtml(cell)}</td>`;
                  })
                  .join('')}</tr>`,
            )
            .join('\n          ')}
        </tbody>
      </table>
      ${table.unitAndSource ? `<div class="os-table-source">${renderFormattedHtml(table.unitAndSource)}</div>` : ''}
    </figure>`;
}

function renderProseBlockWithInlineTablesHtml(
  paragraphs: string[],
  tables: ReportTable[],
): { html: string; remainingTablesHtml: string } {
  const renderedIndices = new Set<number>();
  const parts: string[] = [];
  for (const para of paragraphs) {
    const tableMatch = para.trim().match(/^\[\[OS_TABLE_(\d+)\]\]$/);
    if (tableMatch) {
      const idx = Number(tableMatch[1]);
      if (tables[idx] && !renderedIndices.has(idx)) {
        renderedIndices.add(idx);
        parts.push(renderHtmlTable(tables[idx]));
      }
      continue;
    }
    const rendered = renderProseParagraphHtml(para);
    if (rendered) parts.push(rendered);
  }
  const remaining = tables
    .map((tbl, idx) => (renderedIndices.has(idx) ? '' : renderHtmlTable(tbl)))
    .filter(Boolean)
    .join('\n    ');
  return {
    html: parts.join('\n      '),
    remainingTablesHtml: remaining,
  };
}

export function generateStandaloneWebHtml(report: ReportData): string {
  const toc = buildTableOfContents(report, { omitEmpty: true });
  const showIntro = hasIntroductionContent(report);
  const showConclusion = hasConclusionContent(report);
  const showBibliography = report.bibliography.length > 0;

  const prioritiesHtml =
    report.introduction.prioritiesBox.length > 0
      ? `<div class="os-priorities">
      <div class="os-box-kicker">Kernprioriteiten</div>
      <ul>
        ${report.introduction.prioritiesBox.map((p) => `<li>${escapeHtml(p)}</li>`).join('\n        ')}
      </ul>
    </div>`
      : '';

  const itemsHtml = report.items
    .map((item, idx) => {
      const showMeter = item.showConsensusMeter && item.consensusPercentage !== null;
      const meterHeader = getMeterBadgeHeader(item.consensusPercentage, item.consensusContext);
      const barWidth =
        item.consensusPercentage !== null
          ? Math.min(100, Math.max(0, item.consensusPercentage))
          : 0;

      const manifestoHtml = item.partyManifestoQuote.trim()
        ? `<blockquote class="os-manifesto">
      <div class="os-manifesto-label">Standpunt Onafhankelijk Steenwijkerland</div>
      <p>${renderFormattedHtml(item.partyManifestoQuote)}</p>
    </blockquote>`
        : '';

      const meterHtml = showMeter
        ? `<div class="os-consensus">
      <div class="os-consensus-top">
        <span class="os-consensus-title">${escapeHtml(meterHeader.title)} · ${escapeHtml(meterHeader.badge)}</span>
        <span class="os-consensus-pct">${escapeHtml(meterHeader.percentageText)}</span>
      </div>
      <div class="os-bar-track">
        <div class="os-bar-fill" style="width: ${barWidth}%;"></div>
      </div>
      ${item.consensusContext ? `<p class="os-consensus-context">${renderFormattedHtml(item.consensusContext)}</p>` : ''}
    </div>`
        : '';

      const renderedBody = renderProseBlockWithInlineTablesHtml(item.proseParagraphs, item.tables);
      const proseHtml = renderedBody.html
        ? `<div class="os-prose">
      ${renderedBody.html}
    </div>`
        : '';

      const bulletsHtml =
        item.analysisBullets.length > 0
          ? `<div class="os-subsection">
      <h3>Onderbouwing</h3>
      <ul class="os-bullets">
        ${item.analysisBullets
          .map(
            (b) =>
              `<li>${b.boldLead ? `<strong>${renderFormattedHtml(b.boldLead)}</strong> ` : ''}${renderFormattedHtml(b.text)}</li>`,
          )
          .join('\n        ')}
      </ul>
    </div>`
          : '';

      const marginHtml =
        item.marginNotes.length > 0
          ? `<aside class="os-margin-notes" aria-label="Marge-annotaties">
      ${item.marginNotes
        .map(
          (note) => `<div class="os-margin-note os-note-${escapeHtml(note.kind)}">
        <span class="os-note-kind">${
          note.kind === 'quote' ? 'Citaat' : note.kind === 'begrip' ? 'Kernbegrip' : 'Bron'
        }</span>
        <p>${renderFormattedHtml(note.text)}</p>
      </div>`,
        )
        .join('\n      ')}
    </aside>`
          : '';

      const tablesHtml = renderedBody.remainingTablesHtml;

      const evidenceHtml =
        item.evidenceQuotes.length > 0
          ? `<div class="os-evidence">
      <h3>Bewijsvoering &amp; APA-verwijzing</h3>
      ${item.evidenceQuotes
        .map(
          (eq) => `<div class="os-quote-item">
        ${eq.quote ? `<p class="os-quote-text">&ldquo;${renderFormattedHtml(eq.quote)}&rdquo;</p>` : ''}
        ${eq.apaCitation ? `<p class="os-apa">${renderFormattedHtml(eq.apaCitation)}</p>` : ''}
      </div>`,
        )
        .join('\n      ')}
    </div>`
          : '';

      const actionHtml = item.concreteAction
        ? `<div class="os-action-box">
      <div class="os-box-kicker">Concreet resultaat / Raadswerk · ${escapeHtml(item.concreteAction.proposedInstrument)}</div>
      <h4>${escapeHtml(item.concreteAction.headline)}</h4>
      <p>${renderFormattedHtml(item.concreteAction.summary)}</p>
    </div>`
        : '';

      return `<section id="standpunt-${idx + 1}" class="os-section">
    <div class="os-section-header">
      <span class="os-num">${escapeHtml(item.number)}</span>
      <h2>${escapeHtml(item.title)}</h2>
    </div>
    ${manifestoHtml}
    ${meterHtml}
    <div class="${item.marginNotes.length > 0 ? 'os-asym-grid' : ''}">
      <div class="os-main-col">
        ${proseHtml}
        ${bulletsHtml}
      </div>
      ${marginHtml}
    </div>
    ${tablesHtml}
    ${evidenceHtml}
    ${actionHtml}
  </section>`;
    })
    .join('\n\n  ');

  const introRendered = renderProseBlockWithInlineTablesHtml(
    report.introduction.paragraphs,
    report.introduction.tables ?? [],
  );
  const introBulletsHtml =
    (report.introduction.bullets?.length ?? 0) > 0
      ? `<ul class="os-bullets">
        ${report.introduction.bullets!
          .map(
            (b) =>
              `<li>${b.boldLead ? `<strong>${renderFormattedHtml(b.boldLead)}</strong> ` : ''}${renderFormattedHtml(b.text)}</li>`,
          )
          .join('\n        ')}
      </ul>`
      : '';

  const introTablesHtml = introRendered.remainingTablesHtml;

  const conclusionRendered = renderProseBlockWithInlineTablesHtml(
    report.conclusion.paragraphs,
    report.conclusion.tables ?? [],
  );
  const conclusionBulletsHtml =
    (report.conclusion.bullets?.length ?? 0) > 0
      ? `<ul class="os-bullets">
        ${report.conclusion.bullets!
          .map(
            (b) =>
              `<li>${b.boldLead ? `<strong>${renderFormattedHtml(b.boldLead)}</strong> ` : ''}${renderFormattedHtml(b.text)}</li>`,
          )
          .join('\n        ')}
      </ul>`
      : '';

  const conclusionTablesHtml = conclusionRendered.remainingTablesHtml;

  const conclusionActionHtml = report.conclusion.concreteAction
    ? `<div class="os-action-box">
      <div class="os-box-kicker">Concreet resultaat / Raadswerk · ${escapeHtml(report.conclusion.concreteAction.proposedInstrument)}</div>
      <h4>${escapeHtml(report.conclusion.concreteAction.headline)}</h4>
      <p>${renderFormattedHtml(report.conclusion.concreteAction.summary)}</p>
    </div>`
    : '';

  const bibliographyHtml =
    report.bibliography.length > 0
      ? `<ol class="os-bib-list">
      ${report.bibliography.map((ref) => `<li>${renderFormattedHtml(ref)}</li>`).join('\n      ')}
    </ol>`
      : '';

  return `<!DOCTYPE html>
<html lang="nl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(report.cover.title)} — ${escapeHtml(report.cover.website)}</title>
  <style>
    :root {
      --os-green: #143627;
      --os-gold: #EAB308;
      --os-tint: #F2F6F4;
      --os-slate: #F8FAFC;
      --os-ink: #1E293B;
      --os-muted: #475569;
      --os-border: #E2E8F0;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 2.5rem 1.25rem;
      font-family: 'Source Serif 4', Georgia, serif;
      font-size: 18px;
      line-height: 1.55;
      color: var(--os-ink);
      background: #FAFAF9;
    }
    .os-article {
      max-width: 1020px;
      margin: 0 auto;
      background: #FFFFFF;
      padding: clamp(1.5rem, 4vw, 3.5rem);
      border: 1px solid var(--os-border);
    }
    h1, h2, h3, h4, .os-brand, .os-meta, .os-toc, .os-priorities, .os-action-box, .os-consensus, .os-tufte-table, .os-margin-notes, .os-colofon {
      font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif;
    }
    .os-hero {
      border-bottom: 2px solid var(--os-green);
      padding-bottom: 1.75rem;
      margin-bottom: 2.5rem;
    }
    .os-brand {
      font-size: 0.85rem;
      font-weight: 700;
      color: var(--os-green);
      margin-bottom: 0.75rem;
    }
    .os-chapter {
      display: inline-block;
      font-size: 0.85rem;
      font-weight: 700;
      color: #A16207;
      border-bottom: 2px solid var(--os-gold);
      padding-bottom: 0.15rem;
      margin-bottom: 0.75rem;
    }
    h1 {
      margin: 0 0 0.75rem;
      font-size: clamp(1.85rem, 3.5vw, 2.4rem);
      line-height: 1.15;
      letter-spacing: -0.02em;
      color: var(--os-green);
    }
    .os-subtitle {
      font-size: 1.05rem;
      color: var(--os-muted);
      margin: 0 0 1.25rem;
    }
    .os-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem 1.5rem;
      font-size: 0.85rem;
      color: var(--os-muted);
      border-top: 1px solid var(--os-border);
      padding-top: 1rem;
    }
    .os-priorities {
      background: var(--os-tint);
      border-left: 3.5pt solid var(--os-green);
      padding: 1.25rem 1.5rem;
      margin: 1.5rem 0 2rem;
    }
    .os-priorities ul {
      margin: 0.5rem 0 0;
      padding-left: 1.2rem;
      display: grid;
      gap: 0.45rem;
      font-size: 0.95rem;
    }
    .os-box-kicker {
      font-size: 0.75rem;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #A16207;
    }
    .os-toc {
      background: var(--os-slate);
      border: 1px solid var(--os-border);
      padding: 1.5rem;
      margin-bottom: 2.5rem;
    }
    .os-toc h2 { margin: 0 0 1rem; font-size: 1.2rem; color: var(--os-green); }
    .os-toc ol { margin: 0; padding-left: 1.25rem; display: grid; gap: 0.45rem; font-size: 0.95rem; }
    .os-toc a { color: var(--os-green); text-decoration: none; font-weight: 600; }
    .os-toc a:hover { text-decoration: underline; }
    .os-intro, .os-section, .os-conclusion, .os-bib { margin-bottom: 3rem; }
    .os-prose { max-width: 66ch; }
    .os-asym-grid {
      display: grid;
      grid-template-columns: minmax(0, 66ch) minmax(200px, 1fr);
      gap: 2rem;
      align-items: start;
    }
    @media (max-width: 820px) {
      .os-asym-grid { grid-template-columns: 1fr; }
    }
    .os-margin-notes {
      display: grid;
      gap: 1rem;
    }
    .os-margin-note {
      border-left: 2px solid var(--os-border);
      padding-left: 0.85rem;
      font-size: 0.85rem;
      line-height: 1.45;
      color: var(--os-muted);
    }
    .os-note-quote {
      border-left-color: var(--os-gold);
      color: var(--os-green);
      font-style: italic;
    }
    .os-note-kind {
      display: block;
      font-style: normal;
      font-size: 0.7rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #A16207;
      margin-bottom: 0.2rem;
    }
    .os-margin-note p { margin: 0; }
    .os-section-header {
      display: flex;
      align-items: baseline;
      gap: 0.75rem;
      border-bottom: 1.5px solid var(--os-green);
      padding-bottom: 0.5rem;
      margin-bottom: 1.25rem;
    }
    .os-num {
      font-family: 'Plus Jakarta Sans', sans-serif;
      font-weight: 800;
      color: #A16207;
      font-variant-numeric: tabular-nums;
      font-size: 1.2rem;
    }
    h2 { margin: 0; font-size: 1.4rem; color: var(--os-green); line-height: 1.25; }
    h3 { font-size: 1rem; color: var(--os-green); margin: 1.5rem 0 0.75rem; }
    .os-manifesto {
      margin: 0 0 1.25rem;
      padding: 1rem 1.25rem;
      background: var(--os-tint);
      border-left: 4px solid var(--os-gold);
      font-style: italic;
    }
    .os-manifesto-label {
      font-family: 'Plus Jakarta Sans', sans-serif;
      font-style: normal;
      font-size: 0.78rem;
      font-weight: 700;
      color: #A16207;
      margin-bottom: 0.35rem;
    }
    .os-manifesto p { margin: 0; }
    .os-consensus {
      background: var(--os-slate);
      border: 1px solid var(--os-border);
      padding: 1rem 1.25rem;
      margin-bottom: 1.5rem;
      max-width: 66ch;
    }
    .os-consensus-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.88rem;
      font-weight: 600;
      margin-bottom: 0.5rem;
    }
    .os-consensus-pct { color: var(--os-green); font-variant-numeric: tabular-nums; }
    .os-bar-track { height: 9px; background: #E2E8F0; border-radius: 999px; overflow: hidden; }
    .os-bar-fill { height: 100%; background: linear-gradient(90deg, var(--os-green), var(--os-gold)); }
    .os-consensus-context { margin: 0.5rem 0 0; font-size: 0.85rem; color: var(--os-muted); }
    .os-bullets { padding-left: 1.25rem; display: grid; gap: 0.65rem; max-width: 66ch; }
    .os-inline-bullets { padding-left: 1.35rem; margin: 0.65rem 0 0.85rem; display: grid; gap: 0.45rem; overflow-wrap: break-word; }
    .os-inline-bullets li::marker { color: var(--os-gold); }
    .os-subbullets { padding-left: 1.15rem; margin: 0.35rem 0 0.25rem; display: grid; gap: 0.3rem; list-style-type: circle; }
    .os-subbullets li::marker { color: var(--os-muted); }
    .os-table-wrap { margin: 1.75rem 0; overflow-x: auto; }
    .os-table-title { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 0.92rem; font-weight: 700; color: var(--os-green); margin-bottom: 0.5rem; }
    .os-tufte-table {
      width: 100%;
      table-layout: fixed;
      border-collapse: collapse;
      font-size: 0.88rem;
      font-variant-numeric: lining-nums tabular-nums;
      overflow-wrap: break-word;
      word-break: normal;
    }
    .os-tufte-table.os-tufte-table-wide { font-size: 0.75rem; line-height: 1.32; }
    .os-tufte-table.os-tufte-table-wide thead th { padding: 0.4rem 0.35rem; }
    .os-tufte-table.os-tufte-table-wide td { padding: 0.38rem 0.35rem; }
    .os-tufte-table thead th {
      text-align: left;
      padding: 0.6rem 0.75rem;
      font-weight: 700;
      color: var(--os-green);
      border-top: 2px solid var(--os-green);
      border-bottom: 1.5px solid var(--os-green);
      overflow-wrap: break-word;
      word-break: normal;
      hyphens: auto;
    }
    .os-tufte-table td {
      padding: 0.55rem 0.75rem;
      border-bottom: 1px solid var(--os-border);
      overflow-wrap: break-word;
      word-break: normal;
      hyphens: auto;
    }
    .os-tufte-table td.break-url {
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .os-tufte-table th.num { text-align: right; }
    .os-tufte-table td.num { text-align: right; white-space: nowrap; }
    .os-tufte-table tbody tr:nth-child(even) { background: var(--os-slate); }
    .os-table-source {
      font-family: 'Plus Jakarta Sans', sans-serif;
      font-size: 0.78rem;
      color: var(--os-muted);
      margin-top: 0.45rem;
    }
    .os-evidence {
      background: var(--os-tint);
      border: 1px solid var(--os-border);
      padding: 1rem 1.25rem;
      margin-top: 1.25rem;
      max-width: 66ch;
    }
    .os-evidence h3 { margin-top: 0; }
    .os-quote-item { padding-top: 0.65rem; border-top: 1px solid var(--os-border); margin-top: 0.65rem; }
    .os-quote-item:first-of-type { border-top: none; padding-top: 0; margin-top: 0; }
    .os-quote-text { margin: 0 0 0.3rem; font-style: italic; }
    .os-apa { margin: 0; font-size: 0.82rem; color: var(--os-muted); font-family: 'Plus Jakarta Sans', sans-serif; }
    .os-action-box {
      background: #FEFCE8;
      border-left: 4px solid var(--os-gold);
      padding: 1.15rem 1.35rem;
      margin-top: 1.5rem;
      max-width: 66ch;
    }
    .os-action-box h4 { margin: 0.35rem 0; font-size: 1rem; color: var(--os-green); }
    .os-action-box p { margin: 0; font-size: 0.92rem; color: var(--os-ink); }
    .os-bib-list { padding-left: 2.5rem; display: grid; gap: 0.6rem; font-size: 0.9rem; max-width: 66ch; }
    .os-colofon {
      margin-top: 2.5rem;
      padding-top: 1.25rem;
      border-top: 1px solid var(--os-border);
      font-size: 0.82rem;
      color: var(--os-muted);
    }
    .os-muted { color: var(--os-muted); }
    .os-prose h4 {
      margin: 1.3rem 0 0.45rem;
      padding-bottom: 0.25rem;
      border-bottom: 1px solid #E7EEEA;
      font-size: 1.08rem;
      color: var(--os-green);
    }
    .os-code-block {
      font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 0.78rem;
      line-height: 1.42;
      background: var(--os-slate);
      border: 1px solid var(--os-border);
      border-left: 4px solid var(--os-green);
      padding: 0.85rem 1rem;
      margin: 1rem 0;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      color: #0F172A;
      overflow-x: auto;
    }
    .os-figure-image {
      margin: 1.25rem 0;
      text-align: center;
    }
    .os-figure-image img {
      display: block;
      max-width: 100%;
      max-height: 520px;
      width: auto;
      height: auto;
      margin: 0 auto;
      border: 1px solid var(--os-border);
      border-radius: 3px;
    }
    .os-figure-image figcaption {
      margin-top: 0.4rem;
      font-family: 'Plus Jakarta Sans', sans-serif;
      font-size: 0.82rem;
      color: var(--os-muted);
    }
    .os-numbered-clause {
      display: flex;
      align-items: baseline;
      gap: 0.65rem;
      padding-left: 0.85rem;
      border-left: 3px solid rgba(234, 179, 8, 0.8);
      margin: 0.75rem 0;
    }
    .os-clause-num {
      font-family: 'JetBrains Mono', monospace;
      font-size: 0.85rem;
      font-weight: 700;
      color: var(--os-green);
      font-variant-numeric: tabular-nums;
      flex-shrink: 0;
    }
  </style>
</head>
<body>
  <article class="os-article">
    <header class="os-hero">
      <div class="os-brand">Onafhankelijk Steenwijkerland | Gemeente Steenwijkerland · ${escapeHtml(report.cover.dossierCode)}</div>
      <div class="os-chapter">${escapeHtml(report.cover.chapterLabel)}</div>
      <h1>${escapeHtml(report.cover.title)}</h1>
      <p class="os-subtitle">${escapeHtml(report.cover.subtitle)}</p>
      <div class="os-meta">
        <span><strong>Auteur:</strong> ${escapeHtml(report.cover.author)}</span>
        <span><strong>Plaats &amp; Datum:</strong> ${escapeHtml(report.cover.locationDate)}</span>
        <span><strong>Publicatie:</strong> ${escapeHtml(report.cover.website)}</span>
      </div>
    </header>

    ${showIntro ? `<section class="os-intro">
      <h2>${escapeHtml(report.introduction.title)}</h2>
      ${report.introduction.subtitle ? `<p class="os-subtitle">${escapeHtml(report.introduction.subtitle)}</p>` : ''}
      ${prioritiesHtml}
      <div class="os-prose">
        ${introRendered.html}
      </div>
      ${introBulletsHtml}
      ${introTablesHtml}
    </section>` : ''}

    <nav class="os-toc" aria-label="Inhoudsopgave">
      <h2>Inhoudsopgave</h2>
      <ol>
        ${toc.map((entry) => `<li><a href="#${escapeHtml(entry.anchorId)}">${entry.kind === 'item' ? `${escapeHtml(entry.numberLabel)}. ` : ''}${escapeHtml(entry.title)}</a></li>`).join('\n        ')}
      </ol>
    </nav>

    ${itemsHtml}

    ${showConclusion ? `<section id="conclusie" class="os-conclusion">
      <h2>${escapeHtml(report.conclusion.title)}</h2>
      <div class="os-prose">
        ${conclusionRendered.html}
      </div>
      ${conclusionBulletsHtml}
      ${conclusionTablesHtml}
      ${conclusionActionHtml}
    </section>` : ''}

    ${showBibliography ? `<section id="literatuurlijst" class="os-bib">
      <h2>Literatuurlijst</h2>
      ${bibliographyHtml}
      <div class="os-colofon">${escapeHtml(report.cover.colofon)}</div>
    </section>` : `<div class="os-colofon">${escapeHtml(report.cover.colofon)}</div>`}
  </article>
</body>
</html>`;
}
