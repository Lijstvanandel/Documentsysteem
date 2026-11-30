import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import type { CitationBlockReason, IntegrityCheckResult } from '../types/report';

interface QualityControlPanelProps {
  integrityCheck: IntegrityCheckResult;
  pipelineMode?: 'multipass' | 'verbatim' | 'local';
  isRepairing: boolean;
  onRepairReport: () => Promise<void>;
  compact?: boolean;
  onOpenRefineTab?: () => void;
}

const REASON_LABELS: Record<CitationBlockReason, string> = {
  no_source_match: 'Geen letterlijke dekking in brontekst',
  meta_narrative: 'Meta-narratieve zelfbeschrijving (geen broncitaat)',
  self_citation: 'Verboden zelfverwijzing (fractie/auteur)',
  invented_year: 'Jaartal in APA ontbreekt in brontekst',
  missing_source: 'Geen verifieerbare externe bron',
};

export function getBlockingIssuesCount(
  integrity: IntegrityCheckResult,
  pipelineMode: 'multipass' | 'verbatim' | 'local' = 'multipass',
): number {
  let count = 0;
  if (integrity.missingNumbers.length > 0) count++;
  if (pipelineMode === 'multipass' && integrity.blacklistHits.length > 0) count++;
  if (integrity.unverifiedPriorities.length > 0) count++;
  if (!integrity.sectionOrderValid) count++;
  if (integrity.overflowDetected) count++;
  return count;
}

export function QualityControlPanel({
  integrityCheck,
  pipelineMode = 'multipass',
  isRepairing,
  onRepairReport,
  compact = false,
  onOpenRefineTab,
}: QualityControlPanelProps) {
  const [showBlockedDetails, setShowBlockedDetails] = useState<boolean>(false);

  const blockingCount = getBlockingIssuesCount(integrityCheck, pipelineMode);
  const groundedNumbers = Math.max(
    0,
    integrityCheck.totalSourceNumbers - integrityCheck.missingNumbers.length,
  );
  const hasAnyWarning =
    blockingCount > 0 ||
    integrityCheck.uniformBurstinessParagraphs > 0 ||
    integrityCheck.blockedCitations.length > 0 ||
    integrityCheck.repairedPriorities ||
    integrityCheck.captionFixesCount > 0 ||
    integrityCheck.strippedLeakMarkers.length > 0;

  if (compact) {
    return (
      <div
        data-testid="quality-compact-strip"
        className="border border-[#D9E2DD] rounded-md bg-[#F8FAFC] px-3 py-2.5 space-y-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                blockingCount > 0
                  ? 'bg-red-600'
                  : integrityCheck.blockedCitations.length > 0
                    ? 'bg-amber-500'
                    : 'bg-emerald-600'
              }`}
              aria-hidden="true"
            />
            <span className="text-xs font-bold text-[#143627] truncate">
              Kwaliteitscontrole:{' '}
              {blockingCount > 0
                ? `${blockingCount} blokkerend(e) knelpunt(en)`
                : integrityCheck.blockedCitations.length > 0
                  ? `Brongebonden (${integrityCheck.blockedCitations.length} verzinsel(s) geblokkeerd)`
                  : 'Gereed voor export'}
            </span>
          </div>
          {onOpenRefineTab && (
            <button
              type="button"
              onClick={onOpenRefineTab}
              className="text-[11px] font-semibold text-[#143627] hover:underline shrink-0"
            >
              Details →
            </button>
          )}
        </div>

        <div className="grid grid-cols-3 gap-2 text-[11px] text-slate-600 tabular-nums border-t border-[#E7EEEA] pt-2">
          <div>
            <span className="text-slate-500 block">Broncijfers</span>
            <span className="font-mono font-semibold text-[#143627]">
              {groundedNumbers}/{integrityCheck.totalSourceNumbers}
            </span>
          </div>
          <div>
            <span className="text-slate-500 block">Citaten</span>
            <span className="font-mono font-semibold text-[#143627]">
              {integrityCheck.verifiedQuoteCount} ok · {integrityCheck.blockedCitations.length} blok
            </span>
          </div>
          <div>
            <span className="text-slate-500 block">Tabellen</span>
            <span className="font-mono font-semibold text-[#143627]">
              {integrityCheck.intactTableCount}/{integrityCheck.lockedTableCount} intact
            </span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <section
      aria-label="Kwaliteitscontrole en herstelstatus"
      data-testid="quality-control-panel"
      className="border border-[#D9E2DD] rounded-md bg-white overflow-hidden"
    >
      {/* Card Header */}
      <div className="px-3.5 py-2.5 bg-[#F8FAFC] border-b border-[#D9E2DD] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {blockingCount > 0 ? (
            <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
          ) : hasAnyWarning ? (
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          )}
          <div className="min-w-0">
            <h3 className="text-xs font-bold text-[#143627] truncate">
              Kwaliteitscontrole &amp; Herstelstatus
            </h3>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void onRepairReport()}
          disabled={isRepairing}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold text-white bg-[#143627] rounded hover:bg-[#0e281d] disabled:opacity-60 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
        >
          {isRepairing ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin text-[#EAB308]" />
              <span>Herstellen...</span>
            </>
          ) : (
            <>
              <Wrench className="w-3 h-3 text-[#EAB308]" />
              <span>Herstel knelpunten</span>
            </>
          )}
        </button>
      </div>

      {/* Checklist Rows */}
      <div className="divide-y divide-[#EEF3F0] text-xs">
        {/* 1. Broncijfers */}
        <div className="px-3.5 py-2 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-700">Broncijfers &amp; jaartallen</span>
            <span
              className={`font-mono text-[11px] font-semibold tabular-nums ${
                integrityCheck.missingNumbers.length > 0 ? 'text-red-700' : 'text-emerald-700'
              }`}
            >
              {groundedNumbers}/{integrityCheck.totalSourceNumbers} afgedekt
            </span>
          </div>
          {integrityCheck.missingNumbers.length > 0 && (
            <p className="text-[11px] text-red-800 leading-snug">
              Ontbrekend uit rapport:{' '}
              <span className="font-mono font-semibold">
                {integrityCheck.missingNumbers.slice(0, 8).join(', ')}
              </span>
            </p>
          )}
        </div>

        {/* 2. Citaten, Blokkades & Kernprioriteiten */}
        <div className="px-3.5 py-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-700">Citaten &amp; Kernprioriteiten</span>
            <span className="font-mono text-[11px] font-semibold tabular-nums text-[#143627]">
              {integrityCheck.verifiedQuoteCount} geverifieerd ·{' '}
              <span
                className={
                  integrityCheck.blockedCitations.length > 0 ? 'text-amber-700' : 'text-slate-500'
                }
              >
                {integrityCheck.blockedCitations.length} geblokkeerd
              </span>
            </span>
          </div>

          {integrityCheck.unverifiedPriorities.length > 0 && (
            <p className="text-[11px] text-red-800 leading-snug">
              {integrityCheck.unverifiedPriorities.length} niet-brongebonden punt(en) in
              Kernprioriteiten gedetecteerd. Klik op &lsquo;Herstel knelpunten&rsquo;.
            </p>
          )}

          {integrityCheck.repairedPriorities && integrityCheck.unverifiedPriorities.length === 0 && (
            <p className="text-[11px] text-amber-800 leading-snug">
              Kernprioriteiten hersteld naar letterlijk controleerbare bronfeiten.
            </p>
          )}

          {integrityCheck.blockedCitations.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowBlockedDetails((prev) => !prev)}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#143627] hover:underline"
              >
                {showBlockedDetails ? (
                  <>
                    <ChevronUp className="w-3 h-3" />
                    <span>Verberg geblokkeerde citaten</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-3 h-3" />
                    <span>
                      Toon {integrityCheck.blockedCitations.length} geblokkeerde/geweerde citaatvermelding(en)
                    </span>
                  </>
                )}
              </button>

              {showBlockedDetails && (
                <ul className="mt-1.5 space-y-1.5 border-t border-[#EEF3F0] pt-1.5">
                  {integrityCheck.blockedCitations.map((item, idx) => (
                    <li
                      key={`${item.sectionNumber}-${idx}`}
                      className="text-[11px] bg-[#F8FAFC] border border-[#E2E8F0] rounded px-2 py-1.5 space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold text-[#143627]">
                          §{item.sectionNumber}
                        </span>
                        <span className="text-[10.5px] font-semibold text-red-700">
                          {REASON_LABELS[item.reason] || item.reason}
                        </span>
                      </div>
                      {item.quote && (
                        <p className="text-slate-700 italic line-clamp-2">&ldquo;{item.quote}&rdquo;</p>
                      )}
                      {item.apaCitation && (
                        <p className="text-slate-500 font-mono text-[10px] truncate">
                          {item.apaCitation}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* 3. Structuur & Tabellen */}
        <div className="px-3.5 py-2 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-700">Structuur &amp; Tabellen</span>
            <span
              className={`font-mono text-[11px] font-semibold tabular-nums ${
                !integrityCheck.sectionOrderValid ? 'text-red-700' : 'text-emerald-700'
              }`}
            >
              {integrityCheck.sectionOrderValid ? 'Oplopend vergrendeld' : 'Volgorde afwijkend'} ·{' '}
              {integrityCheck.intactTableCount}/{integrityCheck.lockedTableCount} tabellen
            </span>
          </div>
          {integrityCheck.sectionOrderIssues.length > 0 && (
            <p className="text-[11px] text-red-800 leading-snug">
              {integrityCheck.sectionOrderIssues[0]}
            </p>
          )}
          {(integrityCheck.captionFixesCount > 0 ||
            integrityCheck.strippedLeakMarkers.length > 0) && (
            <p className="text-[11px] text-slate-600 leading-snug">
              {integrityCheck.captionFixesCount > 0
                ? `${integrityCheck.captionFixesCount} tabeltitel(s) hersteld. `
                : ''}
              {integrityCheck.strippedLeakMarkers.length > 0
                ? `Interne chunk-markering verwijderd (${integrityCheck.strippedLeakMarkers.join(', ')}).`
                : ''}
            </p>
          )}
        </div>

        {/* 4. Stijl & De-AI */}
        <div className="px-3.5 py-2 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-700">Stijl &amp; De-AI-ficatie</span>
            <span
              className={`font-mono text-[11px] font-semibold tabular-nums ${
                pipelineMode === 'multipass' && integrityCheck.blacklistHits.length > 0
                  ? 'text-red-700'
                  : integrityCheck.blacklistHits.length > 0 ||
                      integrityCheck.uniformBurstinessParagraphs > 0
                    ? 'text-amber-700'
                    : 'text-emerald-700'
              }`}
            >
              {integrityCheck.blacklistHits.length} clichés ·{' '}
              {integrityCheck.uniformBurstinessParagraphs} monotoon
            </span>
          </div>
          {integrityCheck.blacklistHits.length > 0 && (
            <p
              className={`text-[11px] leading-snug ${
                pipelineMode === 'multipass' ? 'text-red-800' : 'text-slate-600'
              }`}
            >
              {pipelineMode === 'multipass'
                ? 'Verboden termen: '
                : 'Aanwezig in originele brontekst (woordelijk behouden): '}
              <span className="font-mono font-semibold">
                {integrityCheck.blacklistHits.join(', ')}
              </span>
            </p>
          )}
          {integrityCheck.autoRepairedClichesCount > 0 && (
            <p className="text-[11px] text-slate-600 leading-snug">
              {integrityCheck.autoRepairedClichesCount} alinea(&apos;s) automatisch hersteld tijdens
              Pass 2.
            </p>
          )}
        </div>

        {/* 5. A4-Paginatie & Overloop */}
        <div className="px-3.5 py-2 flex items-center justify-between gap-2">
          <span className="font-semibold text-slate-700">A4-Paginatie &amp; Printbreedte</span>
          <span
            className={`font-mono text-[11px] font-semibold tabular-nums ${
              integrityCheck.overflowDetected ? 'text-red-700' : 'text-emerald-700'
            }`}
          >
            {integrityCheck.measuredTotalPages ?? '—'} p. ·{' '}
            {integrityCheck.overflowDetected ? 'Breedte-overloop' : 'Inhoudsopgave synchroon'}
          </span>
        </div>
      </div>
    </section>
  );
}
