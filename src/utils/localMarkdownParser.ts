import type {
  AnalysisBullet,
  EvidenceQuote,
  MarginNote,
  PageArchetype,
  ReportData,
  ReportItem,
  ReportMetadata,
  ReportTable,
} from '../types/report.ts';
import {
  cleanDeepResearchArtifacts,
  extractBibliographyFromMarkdown,
  normalizeReportTypography,
  parseConsensusLine,
  stripHtmlComments,
} from './editorialPipeline.ts';
import { normalizeReportData } from './reportHelpers.ts';
import {
  extractDocumentSkeleton,
  extractTrailingCaptionRow,
  isTableSeparatorLine,
  splitMarkdownPipeRow,
} from './documentSkeleton.ts';
import { repairBannerHeaderTable } from './groundingRules.ts';
import { auditAndEnforceSourceGrounding } from './sourceGrounding.ts';

function parsePartyManifestoMap(partyManifesto: string): Map<string, string> {
  const map = new Map<string, string>();
  const trimmed = partyManifesto.trim();
  if (!trimmed) return map;

  const lines = trimmed.split('\n');
  let currentKey: string | null = null;
  let currentBuffer: string[] = [];

  const flush = () => {
    if (currentKey && currentBuffer.length > 0) {
      map.set(currentKey, currentBuffer.join(' ').trim());
    }
    currentKey = null;
    currentBuffer = [];
  };

  for (const line of lines) {
    const match = line.match(/^\s*(\d+(?:\.\d+)*)\s*[:\-–]\s*(.+)$/);
    if (match) {
      flush();
      currentKey = match[1].trim();
      currentBuffer.push(match[2].trim());
    } else if (currentKey && line.trim()) {
      currentBuffer.push(line.trim());
    } else if (!line.trim()) {
      flush();
    }
  }
  flush();
  return map;
}

const TABLE_CAPTION_PREFIX_REGEX = /^(?:tabel|table|figuur|schema)\s+\d+(?:\.\d+)?\s*[:\-–]\s*(.+)$/i;
const SECTION_LABEL_PREFIX_REGEX =
  /^(?:\*\*|#{2,6}\s*)?(?:onderbouwing(?:\s*\([^)]+\))?|bewijsvoering(?:\s*(?:&|en)\s*(?:apa-?verwijzing|bronvermelding|bronnen))?|bronvermelding)(?:\*\*)?\s*:\s*(.*)$/i;
const META_NOT_APPLICABLE_QUOTE_REGEX =
  /^(?:niet\s+van\s+toepassing|geen\s+letterlijk\s+citaat|ontbreken\s+van\s+(?:empirisch|direct)\s+bewijs)/i;

function isValidInlineCitation(citation: string): boolean {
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

function extractInlineQuotedEvidence(line: string): EvidenceQuote[] {
  const results: EvidenceQuote[] = [];
  // Matches: "Quote text" (Author, 2024) or "Quote text" — Author (2024)
  const regex =
    /[“"„]([^“”"\n]{18,})[”"“]\s*(?:\(([^()\n]{4,140})\)|[—–-]{1,2}\s*([^.\n]+(?:\.[^.\n]+)*))\.?/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    const quote = match[1].trim();
    const citation = (match[2] ?? match[3] ?? '').trim();
    if (!quote || META_NOT_APPLICABLE_QUOTE_REGEX.test(quote)) continue;
    if (!isValidInlineCitation(citation)) continue;
    results.push({ quote, apaCitation: citation });
  }
  return results;
}

interface ParsedSectionBody {
  proseParagraphs: string[];
  analysisBullets: AnalysisBullet[];
  tables: ReportTable[];
  evidenceQuotes: EvidenceQuote[];
  marginNotes: MarginNote[];
  consensusPercentage: number | null;
  consensusContext: string;
  showConsensusMeter: boolean;
}

function parseSectionBody(
  bodyLines: string[],
  fallbackTitle: string,
  options: { keepBulletsInline?: boolean } = {},
): ParsedSectionBody {
  const keepBulletsInline = options.keepBulletsInline ?? false;
  const tables: ReportTable[] = [];
  const evidenceQuotes: EvidenceQuote[] = [];
  const analysisBullets: AnalysisBullet[] = [];
  type ProseEntry =
    | { kind: 'blank' }
    | { kind: 'code'; marker: string }
    | { kind: 'text'; text: string }
    | { kind: 'bullet'; indent: number; text: string }
    | { kind: 'bullet-cont'; text: string };
  const proseEntries: ProseEntry[] = [];
  const codeBlocks: Array<{ marker: string; content: string }> = [];
  let consensusPercentage: number | null = null;
  let consensusContext = '';
  let showConsensusMeter = false;

  let i = 0;
  let lastHeadingOrCaption = '';
  let activeSubheading = '';
  let inCodeFence = false;
  let fenceBuffer: string[] = [];
  let inOnderbouwingLabel = false;
  let activeBulletIndent: number | null = null;

  const pushCodePlaceholder = (blockText: string) => {
    const token = `__CODE_BLOCK_${codeBlocks.length}__`;
    codeBlocks.push({ marker: token, content: blockText });
    proseEntries.push({ kind: 'blank' });
    proseEntries.push({ kind: 'code', marker: token });
    proseEntries.push({ kind: 'blank' });
  };

  while (i < bodyLines.length) {
    const line = bodyLines[i];
    const endsWithHardBreak = /[ \t]{2,}$/.test(line);
    const trimmed = line.trim();
    const rawWithoutBlockquote = line.replace(/^\s*>\s?/, '');
    const rawIndentMatch = rawWithoutBlockquote.match(/^(\s*)/);
    const rawIndent = rawIndentMatch ? rawIndentMatch[1].replace(/\t/g, '  ').length : 0;

    if (/^(?:```|~~~)/.test(trimmed)) {
      if (!inCodeFence) {
        inCodeFence = true;
        fenceBuffer = [line];
      } else {
        fenceBuffer.push(line);
        pushCodePlaceholder(fenceBuffer.join('\n').trim());
        inCodeFence = false;
        fenceBuffer = [];
      }
      i++;
      continue;
    }

    if (inCodeFence) {
      fenceBuffer.push(line);
      i++;
      continue;
    }

    if (!trimmed || /^<!--[\s\S]*-->$/.test(trimmed)) {
      proseEntries.push({ kind: 'blank' });
      activeBulletIndent = null;
      i++;
      continue;
    }

    if (/^!\[[^\]]*\]\(data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+\)$/i.test(trimmed)) {
      inOnderbouwingLabel = false;
      activeBulletIndent = null;
      proseEntries.push({ kind: 'blank' });
      proseEntries.push({ kind: 'text', text: trimmed });
      proseEntries.push({ kind: 'blank' });
      i++;
      continue;
    }

    const parsedConsensus = parseConsensusLine(trimmed);
    if (parsedConsensus) {
      inOnderbouwingLabel = false;
      activeBulletIndent = null;
      if (parsedConsensus.kind === 'numeric' && consensusPercentage === null) {
        consensusPercentage = parsedConsensus.percentage;
        consensusContext = parsedConsensus.context;
        showConsensusMeter = true;
      } else if (parsedConsensus.kind === 'qualitative') {
        proseEntries.push({ kind: 'blank' });
        proseEntries.push({ kind: 'text', text: `**Consensus:** ${parsedConsensus.cleanValue}` });
        proseEntries.push({ kind: 'blank' });
      }
      i++;
      continue;
    }

    // Visual infographic annotation line preceding a table
    if (/^\[(?:visuele\s+statistiek|infographic|tabel)/i.test(trimmed)) {
      lastHeadingOrCaption = trimmed.replace(/^\[|\]$/g, '').trim();
      activeBulletIndent = null;
      i++;
      continue;
    }

    // Subheading inside section (### ... or standalone **Subheading** line)
    const subMatch = trimmed.match(/^#{3,6}\s+(.+)$/);
    if (subMatch) {
      inOnderbouwingLabel = false;
      activeBulletIndent = null;
      const cleanSub = subMatch[1].replace(/^\*\*|\*\*$/g, '').trim();
      if (SECTION_LABEL_PREFIX_REGEX.test(`${cleanSub}:`)) {
        if (/^onderbouwing/i.test(cleanSub)) inOnderbouwingLabel = true;
        i++;
        continue;
      }
      lastHeadingOrCaption = cleanSub;
      activeSubheading = cleanSub;
      proseEntries.push({ kind: 'blank' });
      proseEntries.push({ kind: 'text', text: `**${cleanSub}**` });
      proseEntries.push({ kind: 'blank' });
      i++;
      continue;
    }

    const standaloneBoldSubMatch =
      !trimmed.includes('|') &&
      !/^[-*•]\s+/.test(trimmed) &&
      trimmed.match(/^\*\*([^*]{3,140})\*\*\s*$/);
    if (standaloneBoldSubMatch) {
      inOnderbouwingLabel = false;
      activeBulletIndent = null;
      const cleanBoldSub = standaloneBoldSubMatch[1].trim();
      if (!/[.,;!?]$/.test(cleanBoldSub)) {
        if (SECTION_LABEL_PREFIX_REGEX.test(`${cleanBoldSub}:`)) {
          if (/^onderbouwing/i.test(cleanBoldSub)) inOnderbouwingLabel = true;
          i++;
          continue;
        }
        if (!cleanBoldSub.endsWith(':') || TABLE_CAPTION_PREFIX_REGEX.test(cleanBoldSub)) {
          lastHeadingOrCaption = cleanBoldSub;
        }
        proseEntries.push({ kind: 'blank' });
        proseEntries.push({ kind: 'text', text: `**${cleanBoldSub}**` });
        proseEntries.push({ kind: 'blank' });
        i++;
        continue;
      }
    }

    // Structural labels like "Onderbouwing (Kort & Puntig):" or "Bewijsvoering & APA-verwijzing:"
    const labelMatch = trimmed.match(SECTION_LABEL_PREFIX_REGEX);
    if (labelMatch) {
      activeBulletIndent = null;
      const isOnderbouwing = /^(?:\*\*|#{2,6}\s*)?onderbouwing/i.test(trimmed);
      const remainder = labelMatch[1].replace(/^\*\*|\*\*$/g, '').trim();
      if (!remainder) {
        inOnderbouwingLabel = isOnderbouwing;
        i++;
        continue;
      }
      inOnderbouwingLabel = false;
      const inlineQuotes = extractInlineQuotedEvidence(remainder);
      if (inlineQuotes.length > 0) {
        evidenceQuotes.push(...inlineQuotes);
        i++;
        continue;
      }
      if (/^niet\s+van\s+toepassing/i.test(remainder)) {
        i++;
        continue;
      }
      proseEntries.push({ kind: 'text', text: remainder });
      i++;
      continue;
    }

    // Markdown table detection
    if (
      trimmed.includes('|') &&
      i + 1 < bodyLines.length &&
      isTableSeparatorLine(bodyLines[i + 1])
    ) {
      const headers = splitMarkdownPipeRow(trimmed);
      i += 2; // skip header + separator
      const rawRows: string[][] = [];
      while (i < bodyLines.length) {
        const rowTrimmed = bodyLines[i].trim();
        if (!rowTrimmed || !rowTrimmed.includes('|')) break;
        if (!isTableSeparatorLine(rowTrimmed)) {
          const cells = splitMarkdownPipeRow(rowTrimmed);
          while (cells.length < headers.length) cells.push('');
          rawRows.push(cells.slice(0, headers.length));
        }
        i++;
      }

      const trailingRowMeta = extractTrailingCaptionRow(rawRows);
      const rows = trailingRowMeta.rows;
      let postCaption = trailingRowMeta.extractedCaption || '';
      let unitAndSource = trailingRowMeta.extractedSource;

      // Consume optional "Tabel N: ..." and/or "Bron: ..." lines immediately after table
      let lookahead = 0;
      while (i < bodyLines.length && lookahead < 2) {
        const nextTrimmed = bodyLines[i].trim();
        if (!nextTrimmed) {
          if (
            i + 1 < bodyLines.length &&
            (TABLE_CAPTION_PREFIX_REGEX.test(bodyLines[i + 1].trim()) ||
              /^(?:bron|eenheid|data)\s*:/i.test(bodyLines[i + 1].trim()))
          ) {
            i++;
            continue;
          }
          break;
        }
        if (/^(?:bron|eenheid|data)\s*:/i.test(nextTrimmed) && !unitAndSource) {
          unitAndSource = nextTrimmed;
          i++;
          lookahead++;
          continue;
        }
        if (TABLE_CAPTION_PREFIX_REGEX.test(nextTrimmed) && !postCaption) {
          postCaption = nextTrimmed.replace(/^\*\*|\*\*$/g, '').trim();
          i++;
          lookahead++;
          continue;
        }
        break;
      }

      if (rows.length > 0 && !(headers.length > 0 && headers.every((h) => !h.trim() || /^(?:kolom|column)(?:\s*\d+)?$/i.test(h.trim())))) {
        const repairedTable = repairBannerHeaderTable({
          caption: postCaption || lastHeadingOrCaption || activeSubheading || `${fallbackTitle} — kerncijfers`,
          headers,
          rows,
        });
        const tableIndex = tables.length;
        tables.push({
          caption: repairedTable.caption,
          headers: repairedTable.headers,
          rows: repairedTable.rows,
          unitAndSource,
        });
        inOnderbouwingLabel = false;
        activeBulletIndent = null;
        proseEntries.push({ kind: 'blank' });
        proseEntries.push({ kind: 'text', text: `[[OS_TABLE_${tableIndex}]]` });
        proseEntries.push({ kind: 'blank' });
      }
      lastHeadingOrCaption = '';
      continue;
    }

    const isBlockquoteLine = /^>\s*/.test(trimmed);
    const effectiveTrimmed = isBlockquoteLine ? trimmed.replace(/^>\s*/, '').trim() : trimmed;
    if (!effectiveTrimmed) {
      proseEntries.push({ kind: 'blank' });
      activeBulletIndent = null;
      i++;
      continue;
    }

    // Numbered blockquote clauses (e.g. "> 1. **Onderbouwen...:** ...") stay in exact reading order as separate structured clauses
    if (isBlockquoteLine && /^\d{1,2}\.?[.)]\s+/.test(effectiveTrimmed)) {
      inOnderbouwingLabel = false;
      activeBulletIndent = null;
      proseEntries.push({ kind: 'blank' });
      proseEntries.push({ kind: 'text', text: effectiveTrimmed.replace(/^(\d{1,2})\)\s+/, '$1. ') });
      proseEntries.push({ kind: 'blank' });
      i++;
      continue;
    }

    // Literal quote + APA citation (with optional bullet / blockquote marker)
    const quoteApaMatch = trimmed.match(
      /^(?:[-*•]\s+|>\s*)?[“"„](.+?)[”"“]\s*[—–-]{1,2}\s*(.+)$/,
    );
    if (quoteApaMatch) {
      const qText = quoteApaMatch[1].trim();
      const apaText = quoteApaMatch[2].trim();
      if (!META_NOT_APPLICABLE_QUOTE_REGEX.test(qText) && isValidInlineCitation(apaText)) {
        evidenceQuotes.push({
          quote: qText,
          apaCitation: apaText,
        });
        activeBulletIndent = null;
        i++;
        continue;
      }
    }

    // Inline parenthetical quote(s): `"Quote" (Author, Year). "Quote 2" (Author, Year).`
    const inlineQuotes = extractInlineQuotedEvidence(trimmed);
    if (
      inlineQuotes.length > 0 &&
      /^(?:[-*•>]\s*)?[“"„]/.test(trimmed)
    ) {
      evidenceQuotes.push(...inlineQuotes);
      activeBulletIndent = null;
      i++;
      continue;
    }

    // Skip explicit "Niet van toepassing (zero-hallucinatie)." placeholder lines in quote blocks
    if (/^(?:[-*•]\s+)?[“"]?(?:niet\s+van\s+toepassing|geen\s+letterlijk\s+citaat)/i.test(trimmed)) {
      activeBulletIndent = null;
      i++;
      continue;
    }

    // Bullet item (`- ...`, `* ...`, `• ...`)
    const bulletLineMatch = effectiveTrimmed.match(/^[-*•]\s+(.+)$/);
    if (bulletLineMatch) {
      const bulletContent = bulletLineMatch[1].trim();
      if (keepBulletsInline && !inOnderbouwingLabel) {
        activeBulletIndent = rawIndent;
        proseEntries.push({ kind: 'bullet', indent: rawIndent, text: bulletContent });
        i++;
        continue;
      }

      proseEntries.push({ kind: 'blank' });
      activeBulletIndent = null;
      const boldBulletMatch = effectiveTrimmed.match(
        /^[-*•]\s+\*\*(.+?)\*\*\s*[:\-–]?\s*(.+)$/,
      );
      if (boldBulletMatch) {
        analysisBullets.push({
          boldLead: boldBulletMatch[1].replace(/:$/, '').trim(),
          text: boldBulletMatch[2].trim(),
        });
      } else {
        const colonLeadMatch = bulletContent.match(/^([A-ZÀ-ÖØ-Þ][^:]{2,55}):\s+(.+)$/);
        if (colonLeadMatch) {
          analysisBullets.push({
            boldLead: colonLeadMatch[1].trim(),
            text: colonLeadMatch[2].trim(),
          });
        } else {
          analysisBullets.push({
            boldLead: '',
            text: bulletContent,
          });
        }
      }
      i++;
      continue;
    }

    // Indented continuation line immediately inside an inline bullet item (e.g. `GET https://...` or `+proj=sterea...`)
    if (keepBulletsInline && activeBulletIndent !== null && rawIndent > activeBulletIndent) {
      proseEntries.push({ kind: 'bullet-cont', text: effectiveTrimmed });
      i++;
      continue;
    }

    inOnderbouwingLabel = false;
    activeBulletIndent = null;
    lastHeadingOrCaption =
      effectiveTrimmed.length <= 110 &&
      !/^!\[/.test(effectiveTrimmed) &&
      !effectiveTrimmed.endsWith('.') &&
      (!effectiveTrimmed.endsWith(':') || TABLE_CAPTION_PREFIX_REGEX.test(effectiveTrimmed))
        ? effectiveTrimmed.replace(/^\*\*|\*\*$/g, '').trim()
        : '';
    proseEntries.push({ kind: 'text', text: effectiveTrimmed });
    if (endsWithHardBreak) {
      proseEntries.push({ kind: 'blank' });
    }
    i++;
  }

  if (fenceBuffer.length > 0) {
    pushCodePlaceholder(fenceBuffer.join('\n').trim());
  }

  // Group proseEntries into clean paragraphs, inline nested bullet lists, and verbatim code blocks
  const codeBlockByMarker = new Map(codeBlocks.map((cb) => [cb.marker, cb.content]));
  const proseParagraphs: string[] = [];
  let paraBuffer: string[] = [];
  let bulletGroup: Array<{ indent: number; lines: string[] }> = [];

  const flushPara = () => {
    if (paraBuffer.length > 0) {
      const joined = paraBuffer.join(' ').trim();
      if (joined) proseParagraphs.push(joined);
      paraBuffer = [];
    }
  };

  const flushBullets = () => {
    if (bulletGroup.length === 0) return;
    const distinctIndents = Array.from(new Set(bulletGroup.map((b) => b.indent))).sort((a, b) => a - b);
    const levelByIndent = new Map<number, number>();
    distinctIndents.forEach((ind, idx) => levelByIndent.set(ind, idx));
    const formattedLines: string[] = [];
    for (const item of bulletGroup) {
      const level = levelByIndent.get(item.indent) ?? 0;
      const pad = '  '.repeat(level);
      formattedLines.push(`${pad}- ${item.lines[0]}`);
      for (let k = 1; k < item.lines.length; k++) {
        formattedLines.push(`${pad}  ${item.lines[k]}`);
      }
    }
    const block = formattedLines.join('\n').trim();
    if (block) proseParagraphs.push(block);
    bulletGroup = [];
  };

  for (const entry of proseEntries) {
    if (entry.kind === 'blank') {
      flushPara();
      flushBullets();
    } else if (entry.kind === 'code') {
      flushPara();
      flushBullets();
      proseParagraphs.push(codeBlockByMarker.get(entry.marker)!);
    } else if (entry.kind === 'bullet') {
      flushPara();
      bulletGroup.push({ indent: entry.indent, lines: [entry.text] });
    } else if (entry.kind === 'bullet-cont') {
      if (bulletGroup.length > 0) {
        bulletGroup[bulletGroup.length - 1].lines.push(entry.text);
      } else {
        paraBuffer.push(entry.text);
      }
    } else {
      flushBullets();
      paraBuffer.push(entry.text);
    }
  }
  flushPara();
  flushBullets();

  // Derive up to 2 concise margin notes from quotes/APA
  const marginNotes: MarginNote[] = [];
  if (evidenceQuotes.length > 0) {
    const first = evidenceQuotes[0];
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
    proseParagraphs,
    analysisBullets,
    tables,
    evidenceQuotes,
    marginNotes,
    consensusPercentage,
    consensusContext,
    showConsensusMeter,
  };
}

function chooseArchetype(
  title: string,
  parsed: ParsedSectionBody,
): PageArchetype {
  if (parsed.tables.length > 0) return 'A4_DATA_EVIDENCE';
  if (/\b(?:actie|stappenplan|motie|amendement|besluit|raadsopdracht|lobby)\b/i.test(title)) {
    return 'A5_DECISION_ACTION';
  }
  return 'A3_ANALYSIS_MARGIN';
}

function mergeTablesPreference(
  locked: ReportTable[],
  parsed: ReportTable[],
): ReportTable[] {
  if (locked.length === 0) return parsed;
  const isGenericCaption = (c: string | undefined) =>
    !c || /—\s*(?:kerncijfers|kernoverzicht)\s*$/i.test(c.trim());
  return locked.map((lt, idx) => {
    const parsedCap = parsed[idx]?.caption?.trim();
    const lockedCap = lt.caption?.trim();
    const caption =
      !isGenericCaption(lockedCap)
        ? lockedCap
        : !isGenericCaption(parsedCap)
          ? parsedCap!
          : lockedCap || parsedCap || '';
    return {
      caption,
      headers: [...lt.headers],
      rows: lt.rows.map((r) => [...r]),
      unitAndSource: parsed[idx]?.unitAndSource || lt.unitAndSource,
    };
  });
}

export function parseMarkdownLocally(
  rawMarkdown: string,
  partyManifesto = '',
  metadata: Partial<ReportMetadata> = {},
): ReportData {
  const cleanedMarkdown = cleanDeepResearchArtifacts(rawMarkdown);
  const skeleton = extractDocumentSkeleton(cleanedMarkdown, partyManifesto, metadata);
  const manifestoMap = parsePartyManifestoMap(partyManifesto);

  let introParagraphs: string[] = [];
  let prioritiesBox: string[] = [];
  let introBullets: AnalysisBullet[] = [];
  let introTables: ReportTable[] = skeleton.introLockedTables.map((lt) => ({
    caption: lt.caption,
    headers: [...lt.headers],
    rows: lt.rows.map((r) => [...r]),
    unitAndSource: lt.unitAndSource,
  }));

  if (skeleton.introductionMarkdown) {
    const parsedIntro = parseSectionBody(
      stripHtmlComments(skeleton.introductionMarkdown).split('\n'),
      'Inleiding',
    );
    introParagraphs = parsedIntro.proseParagraphs;
    if (introTables.length === 0 && parsedIntro.tables.length > 0) {
      introTables = parsedIntro.tables;
    }
    const boldIntroBullets = parsedIntro.analysisBullets.filter((b) => b.boldLead.trim().length > 0);
    if (boldIntroBullets.length > 0 && boldIntroBullets.length <= 3 && parsedIntro.analysisBullets.length <= 3) {
      prioritiesBox = boldIntroBullets.map((b) => `${b.boldLead}: ${b.text}`);
    } else if (parsedIntro.analysisBullets.length > 0) {
      introBullets = parsedIntro.analysisBullets;
      if (boldIntroBullets.length > 0) {
        prioritiesBox = boldIntroBullets.slice(0, 3).map((b) => `${b.boldLead}: ${b.text}`);
      }
    }
  }

  let conclusionParagraphs: string[] = [];
  let conclusionBullets: AnalysisBullet[] = [];
  let conclusionTables: ReportTable[] = skeleton.conclusionLockedTables.map((lt) => ({
    caption: lt.caption,
    headers: [...lt.headers],
    rows: lt.rows.map((r) => [...r]),
    unitAndSource: lt.unitAndSource,
  }));
  let conclusionTitle = 'Conclusie';

  if (skeleton.conclusionMarkdown) {
    const parsedConc = parseSectionBody(
      stripHtmlComments(skeleton.conclusionMarkdown).split('\n'),
      'Conclusie',
    );
    conclusionParagraphs = parsedConc.proseParagraphs;
    conclusionBullets = parsedConc.analysisBullets;
    if (conclusionTables.length === 0 && parsedConc.tables.length > 0) {
      conclusionTables = parsedConc.tables;
    }
  }

  const items: ReportItem[] = skeleton.sections.map((sec) => {
    const parsed = parseSectionBody(stripHtmlComments(sec.rawMarkdown).split('\n'), sec.title, {
      keepBulletsInline: true,
    });
    const tables = mergeTablesPreference(sec.lockedTables, parsed.tables);
    const partyQuote = manifestoMap.get(sec.number) ?? '';

    return {
      number: sec.number,
      title: sec.title,
      archetype: chooseArchetype(sec.title, { ...parsed, tables }),
      partyManifestoQuote: partyQuote,
      showConsensusMeter: parsed.showConsensusMeter,
      consensusPercentage: parsed.consensusPercentage,
      consensusContext: parsed.consensusContext,
      proseParagraphs: parsed.proseParagraphs,
      analysisBullets: parsed.analysisBullets,
      marginNotes: parsed.marginNotes,
      tables,
      evidenceQuotes: parsed.evidenceQuotes,
      concreteAction: null,
    };
  });

  const fallbackBib = extractBibliographyFromMarkdown(cleanedMarkdown);
  const bibliography =
    skeleton.bibliography.length >= fallbackBib.length ? skeleton.bibliography : fallbackBib;

  const rawReport: ReportData = {
    cover: {
      title: metadata.title?.trim() || skeleton.cover.title,
      chapterLabel: metadata.chapterLabel?.trim() || skeleton.cover.chapterLabel || 'Dossier',
      subtitle: metadata.subtitle?.trim() || skeleton.cover.subtitle || 'Onafhankelijk Steenwijkerland',
      author: metadata.author?.trim() || 'Sammy van Andel',
      locationDate: metadata.locationDate?.trim() || 'Steenwijkerland',
      website: metadata.website?.trim() || 'Onafhankelijksteenwijkerland.nl',
      dossierCode: metadata.dossierCode?.trim() || skeleton.cover.dossierCode || 'OS-2026',
      colofon:
        metadata.colofon?.trim() ||
        'Samengesteld en inhoudelijk geverifieerd door de fractie Onafhankelijk Steenwijkerland.',
    },
    introduction: {
      title: 'Inleiding',
      subtitle: '',
      prioritiesBox,
      paragraphs: introParagraphs,
      ...(introBullets.length > 0 ? { bullets: introBullets } : {}),
      ...(introTables.length > 0 ? { tables: introTables } : {}),
    },
    items,
    conclusion: {
      title: conclusionTitle,
      paragraphs: conclusionParagraphs,
      ...(conclusionBullets.length > 0 ? { bullets: conclusionBullets } : {}),
      ...(conclusionTables.length > 0 ? { tables: conclusionTables } : {}),
      concreteAction: null,
    },
    bibliography,
  };

  const guarded = normalizeReportData(rawReport, metadata, {
    hasPartyManifesto: Boolean(partyManifesto.trim()),
  });

  const grounded = auditAndEnforceSourceGrounding(cleanedMarkdown, guarded, skeleton, {
    preserveOriginalOnly: true,
  });
  return normalizeReportTypography(grounded.report);
}
