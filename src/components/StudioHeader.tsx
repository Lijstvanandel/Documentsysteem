import { Check, Code2, PanelLeftClose, PanelLeftOpen, Printer } from 'lucide-react';

interface StudioHeaderProps {
  zoom: number;
  onZoomChange: (zoom: number) => void;
  showEditor: boolean;
  onToggleEditor: () => void;
  onPrintPdf: () => void;
  onCopyWebHtml: () => void;
  copiedHtml: boolean;
  qualityIssueCount?: number;
}

const ZOOM_OPTIONS = [0.5, 0.65, 0.75, 0.85, 1];

export function StudioHeader({
  zoom,
  onZoomChange,
  showEditor,
  onToggleEditor,
  onPrintPdf,
  onCopyWebHtml,
  copiedHtml,
  qualityIssueCount = 0,
}: StudioHeaderProps) {
  return (
    <header className="print:hidden h-14 bg-white border-b border-[#D9E2DD] px-4 lg:px-6 flex items-center justify-between gap-4 shrink-0 z-20">
      <div className="flex items-center gap-3 min-w-0">
        <span className="text-sm sm:text-base font-bold tracking-tight text-[#143627] whitespace-nowrap shrink-0">
          Onafhankelijk Steenwijkerland
        </span>
        <span className="hidden md:inline text-[#D9E2DD]" aria-hidden="true">
          |
        </span>
        <span className="hidden md:inline text-xs font-medium text-slate-600 truncate">
          Onderzoeks- &amp; Rapportage Studio
        </span>
      </div>

      <div className="flex items-center gap-2 sm:gap-3 shrink-0">
        <button
          type="button"
          onClick={onToggleEditor}
          aria-pressed={!showEditor}
          aria-label={showEditor ? 'Verberg redactie' : 'Toon redactie'}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-[#D9E2DD] rounded-md hover:bg-[#F2F6F4] hover:text-[#143627] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#143627]"
        >
          {showEditor ? <PanelLeftClose className="w-3.5 h-3.5" /> : <PanelLeftOpen className="w-3.5 h-3.5" />}
          <span className="hidden sm:inline">{showEditor ? 'Verberg redactie' : 'Toon redactie'}</span>
        </button>

        <div className="hidden sm:flex items-center gap-1.5 bg-[#F8FAFC] border border-[#D9E2DD] rounded-md px-2 py-1">
          <label htmlFor="zoom-select" className="text-xs font-medium text-slate-600 whitespace-nowrap">
            Zoom
          </label>
          <select
            id="zoom-select"
            value={zoom}
            onChange={(e) => onZoomChange(Number(e.target.value))}
            className="text-xs font-mono font-semibold text-[#143627] bg-transparent focus:outline-none cursor-pointer tabular-nums"
          >
            {ZOOM_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {Math.round(opt * 100)}%
              </option>
            ))}
          </select>
        </div>

        <span
          className="hidden xl:inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap shrink-0 tabular-nums"
          title={
            qualityIssueCount > 0
              ? `${qualityIssueCount} blokkerend(e) kwaliteitspunt(en) gevonden`
              : 'Alle bron- en structuurcontroles voldaan'
          }
        >
          <span
            className={`w-2 h-2 rounded-full ${
              qualityIssueCount > 0 ? 'bg-red-600' : 'bg-emerald-600'
            }`}
            aria-hidden="true"
          />
          <span>
            {qualityIssueCount > 0 ? `${qualityIssueCount} aandachtspunten` : 'Kwaliteit ok'}
          </span>
        </span>

        <button
          type="button"
          onClick={onCopyWebHtml}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#143627] bg-white border border-[#143627] rounded-md hover:bg-[#F2F6F4] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#143627]"
        >
          {copiedHtml ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-700" />
              <span>Web-HTML gekopieerd</span>
            </>
          ) : (
            <>
              <Code2 className="w-3.5 h-3.5" />
              <span>Kopieer Web-HTML</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onPrintPdf}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-[#143627] rounded-md hover:bg-[#0e281d] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#EAB308]"
        >
          <Printer className="w-3.5 h-3.5 text-[#EAB308]" />
          <span>Exporteer als A4 PDF</span>
        </button>
      </div>
    </header>
  );
}
