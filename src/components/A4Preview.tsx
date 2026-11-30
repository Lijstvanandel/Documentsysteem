import { useLayoutEffect, useRef, useState } from 'react';
import type { ReportData } from '../types/report';
import { parseInlineFormattingSegments } from '../utils/editorialPipeline';
import {
  buildTableOfContents,
  computeSectionPageStarts,
  computeTableColumnWidths,
  getMeterBadgeHeader,
  groupItemsIntoSheets,
  isNumericCell,
} from '../utils/reportHelpers';

interface A4PreviewProps {
  report: ReportData;
  zoom: number;
  onPaginationMeasured?: (sync: { totalPages: number; overflowDetected: boolean }) => void;
}

function InlineFormattedText({ text }: { text: string }) {
  const segments = parseInlineFormattingSegments(text);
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
        ) : (
          <span key={idx}>{seg.value}</span>
        ),
      )}
    </>
  );
}

function RunningHeader({
  chapterTitle,
}: {
  chapterTitle: string;
}) {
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

  const toc = buildTableOfContents(report);
  const { sheets: itemSheets, itemToSheetOffset } = groupItemsIntoSheets(report.items, pagePerItem);
  const fallbackConclusionPage = 4 + itemSheets.length;
  const fallbackTotalPages = fallbackConclusionPage + 1;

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
  }, [report, pagePerItem]);

  const totalPages = pageLayout?.totalPages ?? fallbackTotalPages;
  const introPageNumber = pageLayout?.starts[1] ?? 2;
  const tocPageNumber = pageLayout?.starts[2] ?? 3;
  const getItemPageNumber = (idx: number) => {
    const sheetOffset = itemToSheetOffset[idx] ?? 0;
    return pageLayout?.starts[3 + sheetOffset] ?? 4 + sheetOffset;
  };
  const conclusionPageNumber =
    pageLayout?.starts[3 + itemSheets.length] ?? fallbackConclusionPage;
  const bibliographyPageNumber =
    pageLayout?.starts[4 + itemSheets.length] ?? fallbackTotalPages;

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

                <h1 className="chapter-header-title text-[36px] leading-[1.12] font-extrabold tracking-tight text-[#143627] text-balance max-w-[92%]">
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

            {/* PAGINA 2: INLEIDING (A2_OPENING) */}
            <section
              id="inleiding"
              aria-label="Inleiding"
              className="a4-sheet print-page-break"
            >
              <RunningHeader chapterTitle={report.cover.chapterLabel || report.cover.title} />

              <div data-sheet-body className="space-y-3.5">
                <div className="border-b border-[#D9E2DD] pb-2.5">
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

                <div className="dossier-prose max-w-[132mm]">
                  {report.introduction.paragraphs.length > 0 ? (
                    report.introduction.paragraphs.map((paragraph, idx) => (
                      <p key={idx} className={idx === 0 ? 'text-[11pt] leading-[1.45] text-slate-900' : ''}>
                        <InlineFormattedText text={paragraph} />
                      </p>
                    ))
                  ) : (
                    <p className="italic text-slate-400">
                      Nog geen inleidende tekst beschikbaar.
                    </p>
                  )}
                </div>
              </div>

              <RunningFooter
                dossierCode={report.cover.dossierCode}
                pageNumber={introPageNumber}
                totalPages={totalPages}
              />
            </section>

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
                    Overzicht van alle genummerde beleidspunten, conclusie en bronverantwoording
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
              const sheetPageNumber = pageLayout?.starts[3 + sheetIdx] ?? 4 + sheetIdx;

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

            {/* CONCLUSIE (op nieuwe pagina, A5_DECISION_ACTION) */}
            <section
              id="conclusie"
              aria-label="Conclusie"
              className="a4-sheet print-page-break"
            >
              <RunningHeader chapterTitle={report.conclusion.title || 'Conclusie'} />

              <div data-sheet-body className="space-y-6">
                <div className="border-b border-[#D9E2DD] pb-3">
                  <div className="text-xs font-bold tracking-wide text-[#A16207] mb-1">
                    Bestuurlijke synthese
                  </div>
                  <h2 className="text-2xl font-extrabold text-[#143627]">
                    {report.conclusion.title || 'Conclusie'}
                  </h2>
                </div>

                <div className="dossier-prose max-w-[132mm]">
                  {report.conclusion.paragraphs.length > 0 ? (
                    report.conclusion.paragraphs.map((paragraph, idx) => (
                      <p key={idx}>
                        <InlineFormattedText text={paragraph} />
                      </p>
                    ))
                  ) : (
                    <p className="italic text-slate-400">Nog geen conclusie ingevuld.</p>
                  )}
                </div>

                {report.conclusion.concreteAction && (
                  <ConcreteActionCard action={report.conclusion.concreteAction} />
                )}

                {report.cover.colofon && (
                  <div className="avoid-break pt-4 border-t border-[#E2E8F0] text-[11px] text-slate-500">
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

            {/* LITERATUURLIJST (op nieuwe pagina) */}
            <section
              id="literatuurlijst"
              aria-label="Literatuurlijst"
              className="a4-sheet print-page-break"
            >
              <RunningHeader chapterTitle="Literatuurlijst" />

              <div data-sheet-body className="space-y-5">
                <div className="border-b border-[#D9E2DD] pb-3">
                  <div className="text-xs font-bold tracking-wide text-[#A16207] mb-1">
                    Bronverantwoording (APA)
                  </div>
                  <h2 className="text-2xl font-extrabold text-[#143627]">Literatuurlijst</h2>
                </div>

                {report.bibliography.length > 0 ? (
                  <ol
                    data-testid="bibliography-list"
                    className="list-decimal pl-10 space-y-2.5 text-[11.5px] leading-[1.55] text-slate-800 [overflow-wrap:anywhere]"
                  >
                    {report.bibliography.map((entry, idx) => (
                      <li key={idx} className="pl-1.5">
                        <InlineFormattedText text={entry} />
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-sm italic text-slate-400">
                    Geen APA-verwijzingen opgenomen.
                  </p>
                )}
              </div>

              <RunningFooter
                dossierCode={report.cover.dossierCode}
                pageNumber={bibliographyPageNumber}
                totalPages={totalPages}
              />
            </section>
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

  return (
    <article className="space-y-5">
      {/* Genummerde Layer-Cake titel in bosgroen (#143627) */}
      <header className="border-b-2 border-[#143627] pb-2.5 flex items-baseline gap-3">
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

      {/* Asymmetrische analysekolom (114mm hoofdkolom + 50mm rechter margekolom) */}
      {(item.proseParagraphs.length > 0 || item.analysisBullets.length > 0) && (
        <div className={hasMarginNotes ? 'asym-flow clearfix' : ''}>
          {hasMarginNotes &&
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

          {item.proseParagraphs.length > 0 && (
            <div className="dossier-prose">
              {item.proseParagraphs.map((paragraph, pIdx) => (
                <p key={pIdx}>
                  <InlineFormattedText text={paragraph} />
                </p>
              ))}
            </div>
          )}

          {item.analysisBullets.length > 0 && (
            <div className="space-y-2 mt-3">
              <h3 className="text-sm font-bold text-[#143627] tracking-tight">
                Onderbouwing
              </h3>
              <ul className="list-disc pl-5 space-y-2 text-[12.5px] leading-[1.6] text-slate-800 marker:text-[#EAB308]">
                {item.analysisBullets.map((bullet, bIdx) => (
                  <li key={bIdx}>
                    {bullet.boldLead && (
                      <strong className="font-bold text-[#143627]">
                        <InlineFormattedText text={bullet.boldLead} />{' '}
                      </strong>
                    )}
                    <span>
                      <InlineFormattedText text={bullet.text} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Volle zetspiegel (172mm) voor rustig Tufte/Few tabelontwerp */}
      {item.tables.map((table, tIdx) => {
        const colWidths = computeTableColumnWidths(table.headers, table.rows);
        return (
          <figure
            key={tIdx}
            className={`${table.rows.length <= 3 ? 'avoid-break' : ''} min-w-0 max-w-full space-y-1.5 pt-1 clear-both`}
          >
            {table.caption && (
              <figcaption className="text-[11.5px] font-bold text-[#143627] [overflow-wrap:anywhere]">
                <InlineFormattedText text={table.caption} />
              </figcaption>
            )}
            <table className="tufte-table">
              {colWidths.length > 0 && (
                <colgroup>
                  {colWidths.map((width, cIdx) => (
                    <col key={cIdx} style={{ width }} />
                  ))}
                </colgroup>
              )}
              <thead>
                <tr>
                  {table.headers.map((header, hIdx) => {
                    const colIsNum = table.rows.some((r) => isNumericCell(r[hIdx] ?? ''));
                    return (
                      <th key={hIdx} className={colIsNum ? 'num' : '[overflow-wrap:anywhere]'}>
                        <InlineFormattedText text={header} />
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => {
                      const numCell = isNumericCell(cell);
                      return (
                        <td
                          key={cIdx}
                          className={numCell ? 'num' : '[overflow-wrap:anywhere]'}
                        >
                          <InlineFormattedText text={cell} />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            {table.unitAndSource && (
              <div className="text-[10.5px] text-slate-500 pt-0.5 [overflow-wrap:anywhere]">
                <InlineFormattedText text={table.unitAndSource} />
              </div>
            )}
          </figure>
        );
      })}

      {/* Bewijsvoering & APA-verwijzing */}
      {item.evidenceQuotes.length > 0 && (
        <div className="avoid-break clear-both bg-[#F2F6F4] border border-[#D9E2DD] rounded-sm p-3.5 space-y-2.5">
          <h3 className="text-xs font-bold text-[#143627]">
            Bewijsvoering &amp; APA-verwijzing
          </h3>
          <div className="divide-y divide-[#D9E2DD] space-y-2.5">
            {item.evidenceQuotes.map((eq, qIdx) => (
              <div key={qIdx} className={qIdx > 0 ? 'pt-2.5' : ''}>
                {eq.quote && (
                  <p className="dossier-prose text-[11.5px] italic text-slate-800">
                    &ldquo;<InlineFormattedText text={eq.quote} />&rdquo;
                  </p>
                )}
                {eq.apaCitation && (
                  <p className="text-[11px] text-slate-600 mt-1 font-medium [overflow-wrap:anywhere]">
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

