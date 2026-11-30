import { useLayoutEffect, useRef, useState } from 'react';
import type { AnalysisBullet, ReportData, ReportTable } from '../types/report';
import {
  bindNonBreakingUnits,
  parseInlineFormattingSegments,
} from '../utils/editorialPipeline';
import {
  buildTableOfContents,
  computeSectionPageStarts,
  computeTableColumnWidths,
  getMeterBadgeHeader,
  groupItemsIntoSheets,
  hasConclusionContent,
  hasIntroductionContent,
  hasLongUnbrokenToken,
  isNumericCell,
  parseInlineBulletBlock,
  type InlineBulletNode,
} from '../utils/reportHelpers';

interface A4PreviewProps {
  report: ReportData;
  zoom: number;
  onPaginationMeasured?: (sync: { totalPages: number; overflowDetected: boolean }) => void;
}

function InlineFormattedText({ text }: { text: string }) {
  const segments = parseInlineFormattingSegments(bindNonBreakingUnits(text));
  return (
    <>
      {segments.map((seg, idx) =>
        seg.type === 'bold' ? (
          <strong key={idx} className="font-bold">
            {seg.value}
          </strong>
        ) : seg.type === 'italic' ? (
          <em key={idx} className="italic">
            {seg.value}
          </em>
        ) : seg.type === 'sup' ? (
          <sup
            key={idx}
            className="text-[0.72em] font-sans font-semibold text-[#143627] ml-[0.5px] align-super leading-none"
          >
            {seg.value}
          </sup>
        ) : (
          <span key={idx}>{seg.value}</span>
        ),
      )}
    </>
  );
}

function stripFencedCodeDelimiters(rawBlock: string): string {
  const lines = rawBlock.replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 0 && /^(?:```|~~~)/.test(lines[0].trim())) {
    lines.shift();
  }
  if (lines.length > 0 && /^(?:```|~~~)\s*$/.test(lines[lines.length - 1].trim())) {
    lines.pop();
  }
  return lines.join('\n');
}

function InlineBulletTree({
  nodes,
  measureClass = '',
  nested = false,
  compact = false,
}: {
  nodes: InlineBulletNode[];
  measureClass?: string;
  nested?: boolean;
  compact?: boolean;
}) {
  return (
    <ul
      className={
        nested
          ? 'list-none pl-4 mt-1.5 space-y-1 text-[11.5px] leading-[1.52] text-slate-700'
          : `list-none pl-1 ${compact ? 'space-y-1 text-[9.5pt] leading-[1.36]' : 'space-y-1.5'} dossier-prose ${measureClass}`
      }
    >
      {nodes.map((node, idx) => {
        const isShortLeaf = node.children.length === 0 && node.lines.join(' ').length < 260;
        return (
          <li key={idx} className={`${isShortLeaf ? 'avoid-break' : ''} flex items-baseline gap-2.5`}>
            <span
              aria-hidden="true"
              className={`${nested ? 'text-slate-500' : 'text-[#EAB308]'} font-bold select-none shrink-0 leading-none`}
            >
              {nested ? '◦' : '•'}
            </span>
            <div className="min-w-0 flex-1">
              {node.lines.map((line, lIdx) => (
                <span
                  key={lIdx}
                  className={
                    hasLongUnbrokenToken(line)
                      ? 'block [overflow-wrap:anywhere]'
                      : lIdx > 0
                        ? 'block mt-0.5'
                        : 'inline'
                  }
                >
                  <InlineFormattedText text={line} />
                </span>
              ))}
              {node.children.length > 0 && (
                <InlineBulletTree nodes={node.children} nested={true} compact={compact} />
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function isTableLeadInParagraph(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 240 || !trimmed.endsWith(':')) return false;
  if (/^\*\*([^*]{2,140})\*\*$/.test(trimmed)) return false;
  if (/^(?:```|~~~|!\[|\[\[OS_TABLE_\d+\]\])/.test(trimmed)) return false;
  if (parseInlineBulletBlock(raw)) return false;
  return true;
}

function ProseParagraphList({
  paragraphs,
  measureClass = '',
  leadFirst = false,
  compact = false,
  tables = [],
  onRenderTable,
}: {
  paragraphs: string[];
  measureClass?: string;
  leadFirst?: boolean;
  compact?: boolean;
  tables?: ReportTable[];
  onRenderTable?: (idx: number) => void;
}) {
  if (paragraphs.length === 0) return null;
  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2.5'}>
      {paragraphs.map((paragraph, idx) => {
        const trimmed = paragraph.trim();

        // If this paragraph is a short lead-in ending in ':' right before an inline table,
        // ReportTableFigure renders it inside the figure so it never orphans at a page bottom.
        if (
          isTableLeadInParagraph(paragraph) &&
          idx + 1 < paragraphs.length &&
          /^\[\[OS_TABLE_(\d+)\]\]$/.test(paragraphs[idx + 1].trim())
        ) {
          const nextTableIdx = Number(paragraphs[idx + 1].trim().match(/^\[\[OS_TABLE_(\d+)\]\]$/)![1]);
          if (tables[nextTableIdx]) {
            return null;
          }
        }

        const inlineTableMatch = trimmed.match(/^\[\[OS_TABLE_(\d+)\]\]$/);
        if (inlineTableMatch) {
          const tableIdx = Number(inlineTableMatch[1]);
          const targetTable = tables[tableIdx];
          if (!targetTable) return null;
          const prevPara = idx > 0 ? paragraphs[idx - 1] : '';
          const attachedLeadIn = isTableLeadInParagraph(prevPara) ? prevPara : undefined;
          onRenderTable?.(tableIdx);
          return (
            <ReportTableFigure
              key={`tbl-${idx}-${tableIdx}`}
              table={targetTable}
              leadInParagraph={attachedLeadIn}
              leadInMeasureClass={measureClass}
            />
          );
        }

        if (/^(?:```|~~~)/.test(trimmed)) {
          return (
            <pre key={idx} className={`code-block ${measureClass}`}>
              <code>{stripFencedCodeDelimiters(paragraph)}</code>
            </pre>
          );
        }

        const imageMatch = trimmed.match(
          /^!\[([^\]]*)\]\((data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+)\)$/i,
        );
        if (imageMatch) {
          const rawAlt = imageMatch[1].trim();
          const isMeaningfulCaption =
            rawAlt.length > 0 &&
            rawAlt.length <= 100 &&
            !/^(?:image\d*|afbeelding\s*\d*|illustratie(?:\s+bij\s+onderzoeksrapport)?|figuur\s*\d*)$/i.test(
              rawAlt,
            );
          return (
            <figure key={idx} className="avoid-break my-2.5 text-center clear-both">
              <img
                src={imageMatch[2]}
                alt={isMeaningfulCaption ? rawAlt : ''}
                className="block max-w-full max-h-[125mm] w-auto h-auto mx-auto rounded-xs border border-[#E2E8F0] object-contain select-none"
              />
              {isMeaningfulCaption ? (
                <figcaption className="mt-1 text-[10.5px] text-slate-500">
                  {rawAlt}
                </figcaption>
              ) : null}
            </figure>
          );
        }

        if (
          /^!\[[^\]]*\]\(data:image\//i.test(trimmed) ||
          /^data:image\/[a-z0-9.+-]+;base64,/i.test(trimmed)
        ) {
          return null;
        }

        const inlineBullets = parseInlineBulletBlock(paragraph);
        if (inlineBullets) {
          return (
            <InlineBulletTree
              key={idx}
              nodes={inlineBullets}
              measureClass={measureClass}
              compact={compact}
            />
          );
        }

        const boldHeadingMatch = trimmed.match(/^\*\*([^*]{2,140})\*\*$/);
        if (boldHeadingMatch && !boldHeadingMatch[1].trim().endsWith('.')) {
          const headingText = boldHeadingMatch[1].trim();
          const prevTrimmed = idx > 0 ? paragraphs[idx - 1].trim() : '';
          const prevWasBoldHeading =
            /^\*\*([^*]{2,140})\*\*$/.test(prevTrimmed) && !prevTrimmed.replace(/\*\*/g, '').trim().endsWith('.');
          const isFormalInstrumentBadge = /^(?:motie|amendement|initiatiefvoorstel)$/i.test(headingText);
          const isColonClauseLabel = headingText.endsWith(':');

          if (isFormalInstrumentBadge) {
            return (
              <div
                key={idx}
                className={`break-after-avoid font-sans text-[10.5pt] leading-[1.28] font-extrabold tracking-wider uppercase text-[#143627] pt-1 ${measureClass}`}
              >
                {headingText}
              </div>
            );
          }

          if (isColonClauseLabel) {
            return (
              <div
                key={idx}
                className={`break-after-avoid font-sans text-[10pt] leading-[1.32] font-bold text-[#143627] pt-1 ${measureClass}`}
              >
                {headingText}
              </div>
            );
          }

          if (prevWasBoldHeading) {
            return (
              <div
                key={idx}
                className={`break-after-avoid font-serif text-[10.5pt] leading-[1.36] font-bold text-slate-900 pt-0.5 ${measureClass}`}
              >
                {headingText}
              </div>
            );
          }

          return (
            <h4
              key={idx}
              className={`break-after-avoid font-sans text-[11pt] leading-[1.32] font-bold text-[#143627] pt-2.5 pb-0.5 border-b border-[#E7EEEA] ${measureClass}`}
            >
              {headingText}
            </h4>
          );
        }

        const numberedClauseMatch = trimmed.match(/^(\d{1,2})\.\s+([\s\S]+)$/);
        if (numberedClauseMatch) {
          return (
            <div
              key={idx}
              className={`dossier-prose ${compact ? 'text-[9.5pt] leading-[1.36]' : ''} flex items-baseline gap-2.5 pl-3 border-l-2 border-[#EAB308]/75 ${measureClass}`}
            >
              <span className="font-mono text-[11px] font-bold text-[#143627] tabular-nums shrink-0">
                {numberedClauseMatch[1]}.
              </span>
              <div className="min-w-0">
                <InlineFormattedText text={numberedClauseMatch[2]} />
              </div>
            </div>
          );
        }

        const isKeepWithNextColonLead = trimmed.endsWith(':') && trimmed.length <= 240;

        return (
          <p
            key={idx}
            className={`dossier-prose ${compact ? 'text-[9.5pt] leading-[1.36] !mb-0' : ''} ${
              isKeepWithNextColonLead ? 'break-after-avoid' : ''
            } ${measureClass} ${
              leadFirst && idx === 0 && !compact ? 'text-[10.75pt] leading-[1.44] text-slate-900' : ''
            }`}
          >
            <InlineFormattedText text={paragraph} />
          </p>
        );
      })}
    </div>
  );
}

function BulletList({
  bullets,
  measureClass = '',
}: {
  bullets: AnalysisBullet[];
  measureClass?: string;
}) {
  if (bullets.length === 0) return null;
  return (
    <ul
      className={`list-none pl-1 space-y-2 text-[12.5px] leading-[1.6] text-slate-800 ${measureClass}`}
    >
      {bullets.map((bullet, bIdx) => (
        <li key={bIdx} className="avoid-break flex items-baseline gap-2.5">
          <span
            aria-hidden="true"
            className="text-[#EAB308] font-bold select-none shrink-0 leading-none"
          >
            •
          </span>
          <div className="min-w-0 flex-1">
            {bullet.boldLead && (
              <>
                <strong className="font-bold text-[#143627]">
                  <InlineFormattedText text={bullet.boldLead.trimEnd()} />
                </strong>{' '}
              </>
            )}
            <span>
              <InlineFormattedText text={bullet.text} />
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function ReportTableFigure({
  table,
  leadInParagraph,
  leadInMeasureClass = '',
}: {
  table: ReportTable;
  leadInParagraph?: string;
  leadInMeasureClass?: string;
}) {
  const colWidths = computeTableColumnWidths(table.headers, table.rows);
  const isWideCols = table.headers.length >= 7;
  const isDenseCols = table.headers.length >= 5;
  const colNumericFlags = table.headers.map(
    (_header, hIdx) =>
      table.rows.some((r) => Boolean((r[hIdx] ?? '').trim())) &&
      table.rows.every((r) => !(r[hIdx] ?? '').trim() || isNumericCell(r[hIdx] ?? '')),
  );
  const totalTableChars =
    table.headers.reduce((acc, h) => acc + h.length, 0) +
    table.rows.reduce((acc, r) => acc + r.reduce((rAcc, c) => rAcc + (c?.length ?? 0), 0), 0);
  const shouldKeepTableTogether = table.rows.length <= 8 && totalTableChars <= 3600;
  return (
    <figure
      className={`${shouldKeepTableTogether ? 'avoid-break' : ''} min-w-0 max-w-full space-y-1.5 pt-1.5 pb-1 clear-both`}
    >
      {leadInParagraph && (
        <p className={`break-after-avoid dossier-prose !mb-1.5 ${leadInMeasureClass}`}>
          <InlineFormattedText text={leadInParagraph} />
        </p>
      )}
      {table.caption && (
        <figcaption className="break-after-avoid text-[11.5px] font-bold text-[#143627] [overflow-wrap:break-word]">
          <InlineFormattedText text={table.caption} />
        </figcaption>
      )}
      <table
        className={`tufte-table ${isWideCols ? 'tufte-table-wide' : isDenseCols ? 'tufte-table-dense' : ''}`}
      >
        {colWidths.length > 0 && (
          <colgroup>
            {colWidths.map((width, cIdx) => (
              <col key={cIdx} style={{ width }} />
            ))}
          </colgroup>
        )}
        <thead>
          <tr>
            {table.headers.map((header, hIdx) => (
              <th key={hIdx} className={colNumericFlags[hIdx] ? 'num' : ''}>
                <InlineFormattedText text={header} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rIdx) => (
            <tr key={rIdx}>
              {row.map((cell, cIdx) => {
                const cellClass =
                  colNumericFlags[cIdx] && isNumericCell(cell)
                    ? 'num'
                    : hasLongUnbrokenToken(cell)
                      ? 'break-url'
                      : '';
                return (
                  <td key={cIdx} className={cellClass}>
                    <InlineFormattedText text={cell} />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {table.unitAndSource && (
        <div
          className={`text-[10.5px] text-slate-500 pt-0.5 ${
            hasLongUnbrokenToken(table.unitAndSource)
              ? '[overflow-wrap:anywhere]'
              : '[overflow-wrap:break-word]'
          }`}
        >
          <InlineFormattedText text={table.unitAndSource} />
        </div>
      )}
    </figure>
  );
}

function RunningHeader({ chapterTitle }: { chapterTitle: string }) {
  return (
    <div className="screen-running-chrome flex items-center justify-between gap-4 pb-2.5 mb-5 border-b border-[#E2E8F0] text-[10px] text-slate-500">
      <span className="font-semibold tracking-wider uppercase text-slate-500 whitespace-nowrap shrink-0">
        Onafhankelijk Steenwijkerland · Steenwijkerland
      </span>
      <span className="font-medium text-slate-600 truncate min-w-0 text-right">
        {chapterTitle}
      </span>
    </div>
  );
}

function RunningFooter({
  dossierCode,
  pageNumber,
  totalPages,
}: {
  dossierCode: string;
  pageNumber: number;
  totalPages: number;
}) {
  return (
    <div className="screen-running-chrome mt-auto pt-3.5 border-t border-[#E2E8F0] flex items-center justify-between text-[10px] text-slate-500 tabular-nums">
      <span>{dossierCode || 'OS-2026'}</span>
      <span className="font-semibold text-[#143627]">
        Pagina {pageNumber} van {totalPages}
      </span>
    </div>
  );
}

export function A4Preview({ report, zoom, onPaginationMeasured }: A4PreviewProps) {
  const [pagePerItem, setPagePerItem] = useState<boolean>(true);
  const pagesContainerRef = useRef<HTMLDivElement | null>(null);
  const [pageLayout, setPageLayout] = useState<{ starts: number[]; totalPages: number } | null>(null);
  const [overflowDetected, setOverflowDetected] = useState<boolean>(false);
  const latestSyncRef = useRef<{ totalPages: number; overflowDetected: boolean } | null>(null);
  const onPaginationMeasuredRef = useRef(onPaginationMeasured);
  onPaginationMeasuredRef.current = onPaginationMeasured;

  const showIntro = hasIntroductionContent(report);
  const showConclusion = hasConclusionContent(report);
  const showBibliography = report.bibliography.length > 0;

  const toc = buildTableOfContents(report, { omitEmpty: true });
  const { sheets: itemSheets, itemToSheetOffset } = groupItemsIntoSheets(report.items, pagePerItem);

  const sheetKeys: string[] = [
    'cover',
    ...(showIntro ? ['intro'] : []),
    'toc',
    ...itemSheets.map((_, i) => `item:${i}`),
    ...(showConclusion ? ['conclusion'] : []),
    ...(showBibliography ? ['bibliography'] : []),
  ];

  useLayoutEffect(() => {
    const container = pagesContainerRef.current;
    if (!container) return;

    let cancelled = false;

    const measurePages = () => {
      if (cancelled) return;
      const sheets = Array.from(container.querySelectorAll<HTMLElement>('.a4-sheet'));
      if (sheets.length === 0) return;

      const sheetWidthPx = sheets[0].offsetWidth;
      const pxPerMm = sheetWidthPx > 100 ? sheetWidthPx / 210 : 96 / 25.4;
      const printablePagePx = Math.max(400, 253 * pxPerMm);

      let hasHorizontalOverflow = false;
      const heights = sheets.map((sheet, idx) => {
        if (sheet.scrollWidth > sheet.clientWidth + 3) {
          hasHorizontalOverflow = true;
        }
        const tables = sheet.querySelectorAll<HTMLElement>('.tufte-table');
        tables.forEach((tbl) => {
          if (tbl.scrollWidth > tbl.parentElement!.clientWidth + 3) {
            hasHorizontalOverflow = true;
          }
        });
        if (idx === 0) return printablePagePx;
        const bodyEl = sheet.querySelector<HTMLElement>('[data-sheet-body]');
        if (bodyEl) {
          return bodyEl.offsetHeight;
        }
        return Math.max(printablePagePx, sheet.scrollHeight - 80 * pxPerMm);
      });

      const nextLayout = computeSectionPageStarts(heights, printablePagePx, printablePagePx);

      setOverflowDetected((prev) => (prev === hasHorizontalOverflow ? prev : hasHorizontalOverflow));
      setPageLayout((prev) => {
        if (
          prev &&
          prev.totalPages === nextLayout.totalPages &&
          prev.starts.length === nextLayout.starts.length &&
          prev.starts.every((val, idx) => val === nextLayout.starts[idx])
        ) {
          return prev;
        }
        return nextLayout;
      });

      const prevReported = latestSyncRef.current;
      if (
        !prevReported ||
        prevReported.totalPages !== nextLayout.totalPages ||
        prevReported.overflowDetected !== hasHorizontalOverflow
      ) {
        const nextSync = {
          totalPages: nextLayout.totalPages,
          overflowDetected: hasHorizontalOverflow,
        };
        latestSyncRef.current = nextSync;
        onPaginationMeasuredRef.current?.(nextSync);
      }
    };

    measurePages();
    const rafId = requestAnimationFrame(measurePages);
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) measurePages();
      });
    }

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measurePages);
      observer.observe(container);
      container.querySelectorAll<HTMLElement>('.a4-sheet').forEach((sheet) => {
        observer?.observe(sheet);
      });
    }

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [report, pagePerItem, showIntro, showConclusion, showBibliography]);

  const fallbackTotalPages = sheetKeys.length;
  const totalPages = pageLayout?.totalPages ?? fallbackTotalPages;

  const getSheetPageNumber = (key: string): number => {
    const idx = sheetKeys.indexOf(key);
    if (idx === -1) return 1;
    return pageLayout?.starts[idx] ?? idx + 1;
  };

  const introPageNumber = getSheetPageNumber('intro');
  const tocPageNumber = getSheetPageNumber('toc');
  const getItemPageNumber = (idx: number) => {
    const sheetOffset = itemToSheetOffset[idx] ?? 0;
    return getSheetPageNumber(`item:${sheetOffset}`);
  };
  const conclusionPageNumber = getSheetPageNumber('conclusion');
  const bibliographyPageNumber = getSheetPageNumber('bibliography');

  const scrollToSection = (anchorId: string) => {
    const el = document.getElementById(anchorId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <main
      aria-label="Live A4 Rapport Preview"
      className="flex-1 overflow-auto bg-[#E4ECE7] print-reset-layout"
    >
      {/* Preview control strip (hidden on print) */}
      <div className="print:hidden sticky top-0 z-10 bg-[#E4ECE7]/95 backdrop-blur-xs border-b border-[#D0DDD5] px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-[#143627]">
          <span className="font-semibold">A4 Drukvoorbeeld</span>
          <span className="text-slate-400" aria-hidden="true">
            ·
          </span>
          <span className="font-mono tabular-nums text-slate-600">
            210 × 297 mm · {totalPages} pagina&apos;s
          </span>
          {overflowDetected && (
            <span className="text-xs font-semibold text-red-700">
              · Breedte-overloop gedetecteerd
            </span>
          )}
        </div>

        <label className="inline-flex items-center gap-2 text-xs font-medium text-[#143627] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={pagePerItem}
            onChange={(e) => setPagePerItem(e.target.checked)}
            className="rounded border-slate-300 text-[#143627]"
          />
          <span>Nieuwe A4-pagina per standpunt</span>
        </label>
      </div>

      {/* Scaled A4 Page Stack */}
      <div className="p-4 sm:p-8 print:p-0">
        <div className="print-scale-wrapper mx-auto w-fit">
          <div
            ref={pagesContainerRef}
            data-testid="a4-pages-container"
            className="print-scale-inner flex flex-col gap-7"
            style={{ zoom }}
          >
            {/* PAGINA 1: OMSLAG (A1) */}
            <section
              aria-label="Omslagpagina"
              className="a4-sheet a4-cover justify-between"
            >
              {/* Brand header */}
              <div>
                <div className="flex items-center justify-between border-b-2 border-[#143627] pb-4">
                  <div className="text-sm font-bold tracking-wide text-[#143627]">
                    Onafhankelijk Steenwijkerland{' '}
                    <span className="text-[#EAB308] mx-1.5" aria-hidden="true">
                      |
                    </span>{' '}
                    Gemeente Steenwijkerland
                  </div>
                  <div className="dossier-meta-code text-xs font-mono font-semibold text-slate-500">
                    {report.cover.dossierCode || 'OS-2026'}
                  </div>
                </div>
                <div className="h-1 w-24 bg-[#EAB308] mt-0.5" aria-hidden="true" />
              </div>

              {/* Cover Hero Typography */}
              <div className="my-auto py-10 space-y-6">
                <div className="inline-block border-b-2 border-[#EAB308] pb-1 text-sm font-bold tracking-wide text-[#A16207]">
                  {report.cover.chapterLabel || 'Dossier'}
                </div>

                <h1
                  className={`chapter-header-title ${
                    report.cover.title.length > 75
                      ? 'text-[28px] leading-[1.16]'
                      : 'text-[36px] leading-[1.12]'
                  } font-extrabold tracking-tight text-[#143627] text-balance max-w-[94%]`}
                >
                  {report.cover.title}
                </h1>

                {report.cover.subtitle && (
                  <p className="text-lg leading-relaxed font-medium text-slate-600 max-w-[85%]">
                    {report.cover.subtitle}
                  </p>
                )}

                <div className="pt-4 flex items-center gap-3" aria-hidden="true">
                  <div className="h-1.5 w-16 bg-[#143627]" />
                  <div className="h-1.5 w-8 bg-[#EAB308]" />
                </div>
              </div>

              {/* Bottom Cover Metadata Block + Colofon */}
              <div className="space-y-3">
                <div className="border-t-2 border-[#143627] grid grid-cols-[1fr_1.2fr_1.35fr] gap-4 bg-[#F8FAFC] px-5 py-4 border border-[#E2E8F0]">
                  <div>
                    <div className="text-[10.5px] font-semibold text-slate-500 mb-0.5">
                      Auteur
                    </div>
                    <div className="text-[13px] font-bold text-[#143627] whitespace-nowrap">
                      {report.cover.author}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10.5px] font-semibold text-slate-500 mb-0.5">
                      Plaats &amp; Datum
                    </div>
                    <div className="text-[13px] font-semibold text-slate-800 whitespace-nowrap">
                      {report.cover.locationDate}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10.5px] font-semibold text-slate-500 mb-0.5">
                      Publicatie
                    </div>
                    <div className="text-[13px] font-semibold text-[#143627] whitespace-nowrap">
                      {report.cover.website}
                    </div>
                  </div>
                </div>

                {report.cover.colofon && (
                  <p className="text-[10.5px] leading-relaxed text-slate-500">
                    {report.cover.colofon}
                  </p>
                )}
              </div>
            </section>

            {/* INLEIDING (A2_OPENING) — alleen getoond indien het brondocument inleidende inhoud bevat */}
            {showIntro && (
              <section
                id="inleiding"
                aria-label="Inleiding"
                className="a4-sheet print-page-break"
              >
                <RunningHeader chapterTitle={report.cover.chapterLabel || report.cover.title} />

                <div data-sheet-body className="space-y-3.5">
                  <div className="border-b border-[#D9E2DD] pb-2.5 break-after-avoid">
                    <div className="text-xs font-bold tracking-wide text-[#A16207] mb-1">
                      {report.cover.chapterLabel}
                    </div>
                    <h2 className="text-2xl font-extrabold text-[#143627]">
                      {report.introduction.title || 'Inleiding'}
                    </h2>
                    {report.introduction.subtitle && (
                      <p className="text-sm font-medium text-slate-600 mt-1">
                        {report.introduction.subtitle}
                      </p>
                    )}
                  </div>

                  {/* Prioriteiten-samenvattingsbox (A2 Systeem-1 anker) */}
                  {report.introduction.prioritiesBox.length > 0 && (
                    <div className="avoid-break bg-[#F2F6F4] border-l-4 border-[#143627] px-5 py-3 space-y-1.5">
                      <div className="text-[11px] font-bold tracking-wide uppercase text-[#143627]">
                        Kernprioriteiten in dit hoofdstuk
                      </div>
                      <ul className="list-disc pl-4 space-y-1 text-[12.5px] leading-snug text-slate-800 marker:text-[#EAB308]">
                        {report.introduction.prioritiesBox.map((point, idx) => (
                          <li key={idx}>
                            <InlineFormattedText text={point} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <ProseParagraphList
                    paragraphs={report.introduction.paragraphs}
                    measureClass="max-w-[135mm]"
                    leadFirst
                    tables={report.introduction.tables ?? []}
                  />

                  {report.introduction.bullets && report.introduction.bullets.length > 0 && (
                    <BulletList
                      bullets={report.introduction.bullets}
                      measureClass="max-w-[135mm]"
                    />
                  )}

                  {(report.introduction.tables ?? [])
                    .filter(
                      (_, tIdx) =>
                        !report.introduction.paragraphs.some(
                          (p) => p.trim() === `[[OS_TABLE_${tIdx}]]`,
                        ),
                    )
                    .map((table, tIdx) => (
                      <ReportTableFigure key={tIdx} table={table} />
                    ))}
                </div>

                <RunningFooter
                  dossierCode={report.cover.dossierCode}
                  pageNumber={introPageNumber}
                  totalPages={totalPages}
                />
              </section>
            )}

            {/* INHOUDSOPGAVE */}
            <section
              id="inhoudsopgave"
              aria-label="Inhoudsopgave"
              className="a4-sheet print-page-break"
            >
              <RunningHeader chapterTitle="Inhoudsopgave" />

              <div data-sheet-body className="space-y-5">
                <div className="border-b border-[#D9E2DD] pb-3">
                  <h2 className="text-2xl font-extrabold text-[#143627]">Inhoudsopgave</h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Overzicht van alle genummerde beleidspunten{showConclusion ? ', conclusie' : ''}
                    {showBibliography ? ' en bronverantwoording' : ''}
                  </p>
                </div>

                <nav aria-label="Rapport inhoudsopgave">
                  <ol className="divide-y divide-[#EEF3F0]">
                    {toc.map((entry, idx) => {
                      const pageNum =
                        entry.kind === 'conclusion'
                          ? conclusionPageNumber
                          : entry.kind === 'bibliography'
                            ? bibliographyPageNumber
                            : getItemPageNumber(idx);
                      return (
                        <li key={entry.anchorId} className="py-2">
                          <a
                            href={`#${entry.anchorId}`}
                            onClick={(e) => {
                              e.preventDefault();
                              scrollToSection(entry.anchorId);
                            }}
                            className="group flex items-baseline justify-between gap-4 text-[13px] hover:text-[#143627]"
                          >
                            <span className="flex items-baseline gap-2.5 min-w-0">
                              {entry.kind === 'item' ? (
                                <span className="font-mono font-bold text-[#A16207] tabular-nums shrink-0 w-10">
                                  {entry.numberLabel}
                                </span>
                              ) : (
                                <span className="font-mono font-semibold text-slate-400 shrink-0 w-10">
                                  {entry.numberLabel}
                                </span>
                              )}
                              <span
                                className={`font-semibold ${
                                  entry.kind === 'item' ? 'text-slate-800' : 'text-[#143627]'
                                } group-hover:underline`}
                              >
                                {entry.title}
                              </span>
                            </span>
                            <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
                              p. {pageNum}
                            </span>
                          </a>
                        </li>
                      );
                    })}
                  </ol>
                </nav>
              </div>

              <RunningFooter
                dossierCode={report.cover.dossierCode}
                pageNumber={tocPageNumber}
                totalPages={totalPages}
              />
            </section>

            {/* STANDPUNT-SECTIES */}
            {itemSheets.map((sheetGroup, sheetIdx) => {
              const primaryMember = sheetGroup.items[sheetGroup.items.length - 1];
              const headerTitle =
                sheetGroup.items.length === 1
                  ? `${primaryMember.item.number} · ${primaryMember.item.title}`
                  : pagePerItem
                    ? `${sheetGroup.items[0].item.number} · ${sheetGroup.items[0].item.title}`
                    : report.cover.chapterLabel || report.cover.title;
              const sheetPageNumber = getSheetPageNumber(`item:${sheetIdx}`);

              return (
                <section
                  key={`sheet-${sheetIdx}-${sheetGroup.items.map((m) => m.originalIdx).join('-')}`}
                  aria-label={headerTitle}
                  className="a4-sheet print-page-break"
                >
                  <RunningHeader chapterTitle={headerTitle} />
                  <div data-sheet-body className={sheetGroup.items.length > 1 ? 'space-y-7' : ''}>
                    {sheetGroup.items.map(({ item, originalIdx }, memberIdx) => (
                      <div
                        key={`${item.number}-${originalIdx}`}
                        id={`standpunt-${originalIdx + 1}`}
                        className={memberIdx > 0 ? 'pt-6 border-t border-[#E7EEEA]' : ''}
                      >
                        <StandpuntContent item={item} />
                      </div>
                    ))}
                  </div>
                  <RunningFooter
                    dossierCode={report.cover.dossierCode}
                    pageNumber={sheetPageNumber}
                    totalPages={totalPages}
                  />
                </section>
              );
            })}

            {/* CONCLUSIE (alleen getoond indien inhoud aanwezig is) */}
            {showConclusion && (
              <section
                id="conclusie"
                aria-label="Conclusie"
                className="a4-sheet print-page-break"
              >
                <RunningHeader chapterTitle={report.conclusion.title || 'Conclusie'} />

                <div data-sheet-body className="space-y-5">
                  <div className="border-b border-[#D9E2DD] pb-3 break-after-avoid">
                    <div className="text-xs font-bold tracking-wide text-[#A16207] mb-1">
                      Bestuurlijke synthese
                    </div>
                    <h2 className="text-2xl font-extrabold text-[#143627]">
                      {report.conclusion.title || 'Conclusie'}
                    </h2>
                  </div>

                  <ProseParagraphList
                    paragraphs={report.conclusion.paragraphs}
                    measureClass="max-w-[135mm]"
                    tables={report.conclusion.tables ?? []}
                  />

                  {report.conclusion.bullets && report.conclusion.bullets.length > 0 && (
                    <BulletList
                      bullets={report.conclusion.bullets}
                      measureClass="max-w-[135mm]"
                    />
                  )}

                  {(report.conclusion.tables ?? [])
                    .filter(
                      (_, tIdx) =>
                        !report.conclusion.paragraphs.some(
                          (p) => p.trim() === `[[OS_TABLE_${tIdx}]]`,
                        ),
                    )
                    .map((table, tIdx) => (
                      <ReportTableFigure key={tIdx} table={table} />
                    ))}

                  {report.conclusion.concreteAction && (
                    <ConcreteActionCard action={report.conclusion.concreteAction} />
                  )}

                  {report.cover.colofon && (
                    <div className="avoid-break pt-4 border-t border-[#E2E8F0] text-[11px] text-slate-500 max-w-[135mm]">
                      <span className="font-semibold text-[#143627]">Redactionele verantwoording: </span>
                      {report.cover.colofon}
                    </div>
                  )}
                </div>

                <RunningFooter
                  dossierCode={report.cover.dossierCode}
                  pageNumber={conclusionPageNumber}
                  totalPages={totalPages}
                />
              </section>
            )}

            {/* LITERATUURLIJST (alleen getoond indien bronnen aanwezig zijn) */}
            {showBibliography && (
              <section
                id="literatuurlijst"
                aria-label="Literatuurlijst"
                className="a4-sheet print-page-break"
              >
                <RunningHeader chapterTitle="Literatuurlijst" />

                <div data-sheet-body className="space-y-5">
                  <div className="border-b border-[#D9E2DD] pb-3 break-after-avoid">
                    <div className="text-xs font-bold tracking-wide text-[#A16207] mb-1">
                      Bronverantwoording (APA)
                    </div>
                    <h2 className="text-2xl font-extrabold text-[#143627]">Literatuurlijst</h2>
                  </div>

                  <ol
                    data-testid="bibliography-list"
                    className="list-none pl-0 space-y-2 text-[11.5px] leading-[1.52] text-slate-800"
                  >
                    {report.bibliography.map((entry, idx) => (
                      <li
                        key={idx}
                        className="avoid-break flex items-baseline gap-2.5"
                      >
                        <span className="font-mono text-[11px] font-semibold text-[#143627] tabular-nums w-7 shrink-0 text-right select-none">
                          {idx + 1}.
                        </span>
                        <div
                          className={`min-w-0 flex-1 ${
                            hasLongUnbrokenToken(entry)
                              ? '[overflow-wrap:anywhere]'
                              : '[overflow-wrap:break-word]'
                          }`}
                        >
                          <InlineFormattedText text={entry} />
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>

                <RunningFooter
                  dossierCode={report.cover.dossierCode}
                  pageNumber={bibliographyPageNumber}
                  totalPages={totalPages}
                />
              </section>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

function ConcreteActionCard({
  action,
}: {
  action: NonNullable<ReportData['conclusion']['concreteAction']>;
}) {
  return (
    <div className="avoid-break bg-[#FEFCE8] border-l-4 border-[#EAB308] px-5 py-4 space-y-1.5">
      <div className="text-[10.5px] font-bold tracking-wide text-[#A16207]">
        Concreet resultaat / Raadswerk · {action.proposedInstrument}
      </div>
      <h3 className="text-sm font-extrabold text-[#143627]">{action.headline}</h3>
      <p className="text-[12px] leading-relaxed tracking-[0.005em] text-slate-800">
        <InlineFormattedText text={action.summary} />
      </p>
    </div>
  );
}

function StandpuntContent({ item }: { item: ReportData['items'][number] }) {
  const showMeter = item.showConsensusMeter && item.consensusPercentage !== null;
  const meterHeader = getMeterBadgeHeader(item.consensusPercentage, item.consensusContext);
  const barWidth =
    item.consensusPercentage !== null
      ? Math.min(100, Math.max(0, item.consensusPercentage))
      : 0;

  const hasMarginNotes = item.marginNotes.length > 0;
  const isFullWidthReferenceSection = /\bbronnenoverzicht\b/i.test(item.title);
  const isCompactSinglePageMotion =
    (/\bmotie\b/i.test(item.title) || /\bmaximaal\s+1\s*a4\b/i.test(item.title)) &&
    item.tables.length === 0;
  const proseMeasureClass = hasMarginNotes || isFullWidthReferenceSection ? '' : 'max-w-[135mm]';
  const inlineRenderedTableIndices = new Set<number>();
  for (const para of item.proseParagraphs) {
    const m = para.trim().match(/^\[\[OS_TABLE_(\d+)\]\]$/);
    if (m) {
      const idx = Number(m[1]);
      if (item.tables[idx]) inlineRenderedTableIndices.add(idx);
    }
  }
  const trailingTables = item.tables.filter((_, idx) => !inlineRenderedTableIndices.has(idx));

  // Split prose around inline [[OS_TABLE_N]] tokens when margin notes exist so tables get full 172mm width,
  // attaching any immediately preceding lead-in sentence ending in ':' directly to the table figure so it never orphans at a page bottom.
  const proseSegments: Array<
    | { kind: 'prose'; paragraphs: string[] }
    | { kind: 'table'; tableIdx: number; leadInParagraph?: string }
  > = [];
  let currentParaBatch: string[] = [];
  for (const para of item.proseParagraphs) {
    const m = para.trim().match(/^\[\[OS_TABLE_(\d+)\]\]$/);
    if (m && item.tables[Number(m[1])]) {
      let leadInParagraph: string | undefined;
      if (
        currentParaBatch.length > 0 &&
        isTableLeadInParagraph(currentParaBatch[currentParaBatch.length - 1])
      ) {
        leadInParagraph = currentParaBatch.pop();
      }
      if (currentParaBatch.length > 0) {
        proseSegments.push({ kind: 'prose', paragraphs: currentParaBatch });
        currentParaBatch = [];
      }
      proseSegments.push({ kind: 'table', tableIdx: Number(m[1]), leadInParagraph });
    } else {
      currentParaBatch.push(para);
    }
  }
  if (currentParaBatch.length > 0) {
    proseSegments.push({ kind: 'prose', paragraphs: currentParaBatch });
  }
  let marginNotesPlaced = false;

  return (
    <article className={isCompactSinglePageMotion ? 'space-y-2.5' : 'space-y-4'}>
      {/* Genummerde Layer-Cake titel in bosgroen (#143627) */}
      <header
        className={`break-after-avoid border-b-2 border-[#143627] ${
          isCompactSinglePageMotion ? 'pb-1.5' : 'pb-2.5'
        } flex items-baseline gap-3`}
      >
        <span className="text-xl font-extrabold font-mono text-[#EAB308] tabular-nums shrink-0">
          {item.number}
        </span>
        <h2 className="text-xl font-extrabold text-[#143627] leading-snug text-balance">
          {item.title}
        </h2>
      </header>

      {/* Cursief kaderblok met gouden linkerrand (#EAB308) voor het partijstandpunt */}
      {item.partyManifestoQuote.trim() && (
        <blockquote className="avoid-break bg-[#F2F6F4] border-l-4 border-[#EAB308] px-4 py-3 text-[12.5px] leading-relaxed text-[#143627]">
          <div className="text-[11px] font-bold text-[#A16207] mb-1 not-italic">
            Standpunt Verkiezingsprogramma Onafhankelijk Steenwijkerland
          </div>
          <p className="italic">
            <InlineFormattedText text={item.partyManifestoQuote} />
          </p>
        </blockquote>
      )}

      {/* Conditionele datagebonden Consensus- of Kerncijfer-meter */}
      {showMeter && (
        <div
          data-testid={`consensus-meter-${item.number}`}
          className="avoid-break bg-[#F8FAFC] border border-[#E2E8F0] rounded-sm p-3.5 space-y-2"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="text-xs font-bold text-[#143627]">
              {meterHeader.title} ·{' '}
              <span className="font-semibold text-slate-600">{meterHeader.badge}</span>
            </div>
            <div className="text-sm font-extrabold font-mono text-[#143627] tabular-nums">
              {meterHeader.percentageText}
            </div>
          </div>

          <div
            role="progressbar"
            aria-valuenow={item.consensusPercentage ?? 0}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`Kerncijfer voor ${item.title}: ${meterHeader.percentageText}`}
            className="h-2.5 w-full bg-slate-200 rounded-full overflow-hidden"
          >
            <div
              className="h-full rounded-full transition-all duration-200 bg-gradient-to-r from-[#143627] to-[#EAB308]"
              style={{ width: `${barWidth}%` }}
            />
          </div>

          {item.consensusContext && (
            <p className="text-[11.5px] text-slate-600 leading-snug">
              <InlineFormattedText text={item.consensusContext} />
            </p>
          )}
        </div>
      )}

      {/* Asymmetrische analysekolom (114mm hoofdkolom + 50mm rechter margekolom), met inline 172mm-tabellen op exacte brontekstpositie */}
      {proseSegments.map((seg, segIdx) => {
        if (seg.kind === 'table') {
          return (
            <ReportTableFigure
              key={`inline-tbl-${seg.tableIdx}-${segIdx}`}
              table={item.tables[seg.tableIdx]}
              leadInParagraph={seg.leadInParagraph}
              leadInMeasureClass={proseMeasureClass}
            />
          );
        }
        const attachMarginHere = hasMarginNotes && !marginNotesPlaced;
        if (attachMarginHere) marginNotesPlaced = true;
        return (
          <div
            key={`prose-seg-${segIdx}`}
            className={attachMarginHere ? 'asym-flow clearfix' : ''}
          >
            {attachMarginHere &&
              item.marginNotes.map((note, mIdx) => (
                <aside
                  key={mIdx}
                  aria-label="Marge-annotatie"
                  className={`asym-margin-note ${note.kind === 'quote' ? 'note-quote' : ''}`}
                >
                  <div className="text-[9px] font-bold tracking-wider uppercase text-[#A16207] mb-0.5 not-italic">
                    {note.kind === 'quote'
                      ? 'Kernuitspraak'
                      : note.kind === 'begrip'
                        ? 'Begrip'
                        : 'Bronverwijzing'}
                  </div>
                  <p className={note.kind === 'quote' ? 'italic' : ''}>
                    <InlineFormattedText text={note.text} />
                  </p>
                </aside>
              ))}

            <ProseParagraphList
              paragraphs={seg.paragraphs}
              measureClass={attachMarginHere ? '' : proseMeasureClass}
              compact={isCompactSinglePageMotion}
            />
          </div>
        );
      })}

      {item.analysisBullets.length > 0 && (
        <div className="space-y-2 mt-2">
          <h3 className="break-after-avoid text-sm font-bold text-[#143627] tracking-tight">
            Onderbouwing
          </h3>
          <BulletList bullets={item.analysisBullets} measureClass="max-w-[135mm]" />
        </div>
      )}

      {/* Overige tabellen (indien niet al inline geplaatst) op volle zetspiegel (172mm) */}
      {trailingTables.map((table, tIdx) => (
        <ReportTableFigure key={tIdx} table={table} />
      ))}

      {/* Bewijsvoering & APA-verwijzing: splitst netjes over pagina's per afzonderlijk citaatblok */}
      {item.evidenceQuotes.length > 0 && (
        <div className="clear-both bg-[#F2F6F4] border border-[#D9E2DD] rounded-sm p-3.5 space-y-2.5">
          <h3 className="break-after-avoid text-xs font-bold text-[#143627]">
            Bewijsvoering &amp; APA-verwijzing
          </h3>
          <div className="divide-y divide-[#D9E2DD] space-y-2.5">
            {item.evidenceQuotes.map((eq, qIdx) => (
              <div key={qIdx} className={`avoid-break ${qIdx > 0 ? 'pt-2.5' : ''}`}>
                {eq.quote && (
                  <p className="dossier-prose max-w-[135mm] text-[11.5px] italic text-slate-800">
                    &ldquo;<InlineFormattedText text={eq.quote} />&rdquo;
                  </p>
                )}
                {eq.apaCitation && (
                  <p
                    className={`text-[11px] text-slate-600 mt-1 font-medium ${
                      hasLongUnbrokenToken(eq.apaCitation)
                        ? '[overflow-wrap:anywhere]'
                        : '[overflow-wrap:break-word]'
                    }`}
                  >
                    <InlineFormattedText text={eq.apaCitation} />
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Concreet Resultaat / Actie-kader (A5) */}
      {item.concreteAction && (
        <div className="clear-both">
          <ConcreteActionCard action={item.concreteAction} />
        </div>
      )}
    </article>
  );
}

