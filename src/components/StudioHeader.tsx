import {
  Check,
  Code2,
  Database,
  ExternalLink,
  FileJson,
  Loader2,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Printer,
  ShieldCheck,
} from 'lucide-react';
import type { OslSsoUserClaims } from '../utils/oslSso';

interface StudioHeaderProps {
  zoom: number;
  onZoomChange: (zoom: number) => void;
  showEditor: boolean;
  onToggleEditor: () => void;
  onPrintPdf: () => void;
  onCopyWebHtml: () => void;
  onExportCsv: () => void;
  onExportJson: () => void;
  isExportingDataset?: 'csv' | 'json' | null;
  copiedHtml: boolean;
  qualityIssueCount?: number;
  ssoUser?: OslSsoUserClaims | null;
  onLogout?: () => void;
  onCentralLogout?: () => void;
}

const ZOOM_OPTIONS = [0.5, 0.65, 0.75, 0.85, 1];

export function StudioHeader({
  zoom,
  onZoomChange,
  showEditor,
  onToggleEditor,
  onPrintPdf,
  onCopyWebHtml,
  onExportCsv,
  onExportJson,
  isExportingDataset = null,
  copiedHtml,
  qualityIssueCount = 0,
  ssoUser,
  onLogout,
  onCentralLogout,
}: StudioHeaderProps) {
  return (
    <header className="print:hidden h-14 bg-white border-b border-[#D9E2DD] px-3 lg:px-5 flex items-center justify-between gap-2 shrink-0 z-20">
      <div className="flex items-center gap-2.5 min-w-0">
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

      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <button
          type="button"
          onClick={onToggleEditor}
          aria-pressed={!showEditor}
          aria-label={showEditor ? 'Verberg redactie' : 'Toon redactie'}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-[#D9E2DD] rounded-md hover:bg-[#F2F6F4] hover:text-[#143627] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#143627]"
        >
          {showEditor ? (
            <PanelLeftClose className="w-3.5 h-3.5" />
          ) : (
            <PanelLeftOpen className="w-3.5 h-3.5" />
          )}
          <span className="hidden lg:inline">
            {showEditor ? 'Verberg redactie' : 'Toon redactie'}
          </span>
        </button>

        <div className="hidden sm:flex items-center gap-1.5 bg-[#F8FAFC] border border-[#D9E2DD] rounded-md px-2 py-1">
          <label
            htmlFor="zoom-select"
            className="text-xs font-medium text-slate-600 whitespace-nowrap"
          >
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
          className="hidden 2xl:inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap shrink-0 tabular-nums"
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
            {qualityIssueCount > 0
              ? `${qualityIssueCount} aandachtspunten`
              : 'Kwaliteit ok'}
          </span>
        </span>

        <button
          type="button"
          onClick={onExportCsv}
          disabled={isExportingDataset === 'csv'}
          title="Exporteer tabellen en cijfers als .CSV (beveiligd met OSL SSO Bearer token · export:csv)"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-[#143627] bg-[#F8FAFC] border border-[#D9E2DD] rounded-md hover:bg-[#F2F6F4] hover:border-[#143627] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#143627]"
        >
          {isExportingDataset === 'csv' ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#143627]" />
          ) : (
            <Database className="w-3.5 h-3.5 text-[#143627]" />
          )}
          <span>Exporteer .CSV</span>
        </button>

        <button
          type="button"
          onClick={onExportJson}
          disabled={isExportingDataset === 'json'}
          title="Exporteer rapportdataset als .JSON (beveiligd met OSL SSO Bearer token · export:json)"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-[#143627] bg-[#F8FAFC] border border-[#D9E2DD] rounded-md hover:bg-[#F2F6F4] hover:border-[#143627] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#143627]"
        >
          {isExportingDataset === 'json' ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#143627]" />
          ) : (
            <FileJson className="w-3.5 h-3.5 text-[#143627]" />
          )}
          <span>Exporteer .JSON</span>
        </button>

        <button
          type="button"
          onClick={onCopyWebHtml}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-[#143627] bg-white border border-[#143627] rounded-md hover:bg-[#F2F6F4] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#143627]"
        >
          {copiedHtml ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-700" />
              <span className="hidden md:inline">Web-HTML gekopieerd</span>
            </>
          ) : (
            <>
              <Code2 className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Kopieer Web-HTML</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onPrintPdf}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#143627] rounded-md hover:bg-[#0e281d] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#EAB308]"
        >
          <Printer className="w-3.5 h-3.5 text-[#EAB308]" />
          <span>Exporteer als A4 PDF</span>
        </button>

        {ssoUser && (
          <div className="flex items-center gap-1.5 pl-2 ml-1 border-l border-[#D9E2DD]">
            <span
              className="hidden md:inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-[#143627] bg-[#F2F6F4] border border-[#D9E2DD] rounded"
              title={`Ingelogd via OSL SSO (${ssoUser.email || ssoUser.sub})${ssoUser.role ? ` · Rol: ${ssoUser.role}` : ''}`}
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[#EAB308] shrink-0" />
              <span className="max-w-[115px] truncate">
                {ssoUser.name || ssoUser.username || ssoUser.email}
              </span>
              {ssoUser.role && (
                <span className="hidden 2xl:inline text-[10px] font-medium text-slate-600 pl-1 border-l border-[#D9E2DD]">
                  {ssoUser.role}
                </span>
              )}
            </span>
            {onLogout && (
              <button
                type="button"
                onClick={onLogout}
                title="Lokale sessie beëindigen (POST /api/auth/logout)"
                aria-label="Uitloggen"
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-red-700 hover:bg-red-50 border border-transparent hover:border-red-200 rounded transition-colors cursor-pointer whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">Uitloggen</span>
              </button>
            )}
            {onCentralLogout && (
              <button
                type="button"
                onClick={onCentralLogout}
                title="Centrale OSL SSO-uitlog via onafhankelijksteenwijkerland.nl/sso/logout"
                aria-label="Centrale uitlog"
                className="hidden lg:inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-[#143627] hover:bg-[#F2F6F4] border border-transparent hover:border-[#D9E2DD] rounded transition-colors cursor-pointer whitespace-nowrap"
              >
                <ExternalLink className="w-3 h-3" />
                <span className="hidden 2xl:inline">Centrale uitlog</span>
              </button>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
