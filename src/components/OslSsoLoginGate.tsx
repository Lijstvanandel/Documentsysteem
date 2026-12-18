import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  OSL_SSO_DEFAULT_CLIENT_ID,
  OSL_SSO_ISSUER,
  OSL_SSO_SCOPE,
} from '../utils/oslSso';

interface OslSsoLoginGateProps {
  clientId: string;
  redirectUri: string;
  isLoggingIn: boolean;
  errorMessage: string | null;
  onStartLogin: (options?: { forcePopup?: boolean; clientIdOverride?: string }) => void;
}

export function OslSsoLoginGate({
  clientId,
  redirectUri,
  isLoggingIn,
  errorMessage,
  onStartLogin,
}: OslSsoLoginGateProps) {
  const [customClientId, setCustomClientId] = useState(
    clientId || OSL_SSO_DEFAULT_CLIENT_ID,
  );
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);
  const [preflightStatus, setPreflightStatus] = useState<{
    checked: boolean;
    allowed: boolean;
    error: string | null;
  }>({ checked: false, allowed: true, error: null });

  const runPreflightCheck = useCallback(async () => {
    if (!redirectUri) return;
    try {
      const params = new URLSearchParams({
        client_id: customClientId.trim() || OSL_SSO_DEFAULT_CLIENT_ID,
        redirect_uri: redirectUri,
      });
      const res = await fetch(`/api/auth/osl/preflight?${params.toString()}`);
      if (!res.ok) return;
      const data = (await res.json()) as { allowed?: boolean; error?: string | null };
      setPreflightStatus({
        checked: true,
        allowed: Boolean(data.allowed),
        error: data.error ?? null,
      });
    } catch {
      // Ignore network error during diagnostic preflight
    }
  }, [customClientId, redirectUri]);

  useEffect(() => {
    void runPreflightCheck();
  }, [runPreflightCheck]);

  const handleCopyRedirectUri = async () => {
    try {
      await navigator.clipboard.writeText(redirectUri);
      setCopiedUri(true);
      setTimeout(() => setCopiedUri(false), 2000);
    } catch {
      // Fallback ignored
    }
  };

  return (
    <div className="min-h-screen bg-[#F2F6F4] flex flex-col justify-between p-4 sm:p-6">
      <header className="max-w-4xl w-full mx-auto flex items-center justify-between border-b border-[#D9E2DD] pb-3.5 pt-1">
        <div className="flex items-center gap-2.5">
          <span className="inline-block w-3 h-3 rounded-xs bg-[#143627] ring-2 ring-[#EAB308]" />
          <span className="text-sm sm:text-base font-bold tracking-tight text-[#143627]">
            Onafhankelijk Steenwijkerland
          </span>
          <span className="text-[#D9E2DD]" aria-hidden="true">
            |
          </span>
          <span className="text-xs font-medium text-slate-600">
            Onderzoeks- &amp; Rapportage Studio
          </span>
        </div>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold text-[#143627] bg-white border border-[#D9E2DD] rounded">
          <Lock className="w-3 h-3 text-[#EAB308]" />
          <span>OSL Centrale SSO (PKCE S256)</span>
        </span>
      </header>

      <main className="max-w-lg w-full mx-auto my-auto py-8">
        <div className="bg-white border border-[#D9E2DD] border-t-4 border-t-[#143627] rounded-md shadow-md p-6 sm:p-8 space-y-6">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#143627]">
              <ShieldCheck className="w-4 h-4 text-[#EAB308]" />
              <span>Beveiligde Fractie- &amp; Onderzoeksomgeving</span>
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-[#143627] leading-snug">
              Inloggen via Onafhankelijk Steenwijkerland SSO
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              Om gebruik te maken van de Onderzoeks- &amp; Rapportage Studio en datasets of
              A4-rapportages te exporteren, dient u ingelogd te zijn via de centrale Identity
              Provider op{' '}
              <span className="font-semibold text-[#143627]">
                onafhankelijksteenwijkerland.nl
              </span>
              .
            </p>
          </div>

          {preflightStatus.checked && !preflightStatus.allowed && (
            <div
              role="status"
              className="p-3.5 text-xs text-amber-950 bg-amber-50 border border-amber-300 rounded-md space-y-2 leading-relaxed"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div className="space-y-1 min-w-0">
                  <strong className="font-bold block">
                    Domein nog niet vrijgegeven op de OSL SSO-server
                  </strong>
                  <p className="text-amber-900">
                    De centrale SSO op <span className="font-semibold">onafhankelijksteenwijkerland.nl</span>{' '}
                    accepteert deze terugkeer-URL nog niet op haar allowlist. Voeg onderstaande
                    Redirect URI (of het bijbehorende subdomein) toe in de OSL SSO-configuratie,
                    of open de app op een reeds vrijgegeven OSL-domein:
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <code className="flex-1 px-2 py-1 text-[11px] font-mono bg-white border border-amber-300 rounded text-slate-800 break-all">
                  {redirectUri}
                </code>
                <button
                  type="button"
                  onClick={handleCopyRedirectUri}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-amber-950 bg-white border border-amber-300 rounded hover:bg-amber-100 shrink-0 cursor-pointer"
                >
                  {copiedUri ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-700" />
                      <span>Gekopieerd</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Kopieer</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void runPreflightCheck();
                  }}
                  title="Controleer opnieuw bij onafhankelijksteenwijkerland.nl"
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-amber-950 bg-white border border-amber-300 rounded hover:bg-amber-100 shrink-0 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                </button>
              </div>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="p-3.5 text-xs text-red-900 bg-red-50 border border-red-200 rounded-md leading-relaxed"
            >
              <strong className="font-bold block mb-0.5">Authenticatie-melding:</strong>
              <span>{errorMessage}</span>
            </div>
          )}

          <div className="space-y-3">
            <button
              type="button"
              disabled={isLoggingIn}
              onClick={() =>
                onStartLogin({
                  clientIdOverride: customClientId.trim() || OSL_SSO_DEFAULT_CLIENT_ID,
                })
              }
              className="w-full inline-flex items-center justify-center gap-2.5 px-5 py-3 text-sm font-semibold text-white bg-[#143627] rounded-md hover:bg-[#0e281d] disabled:opacity-60 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#EAB308]"
            >
              {isLoggingIn ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-[#EAB308]" />
                  <span>Verbinden met OSL SSO Identity Provider...</span>
                </>
              ) : (
                <>
                  <KeyRound className="w-4 h-4 text-[#EAB308]" />
                  <span>Inloggen met OSL SSO-account</span>
                  <ExternalLink className="w-3.5 h-3.5 opacity-80" />
                </>
              )}
            </button>

            <p className="text-[11px] text-slate-500 text-center leading-normal">
              OAuth 2.0 Authorization Code Flow met PKCE (S256) · Scopes:{' '}
              <code className="font-mono text-[10.5px] text-[#143627] bg-[#F2F6F4] px-1 py-0.5 rounded">
                {OSL_SSO_SCOPE}
              </code>
            </p>
          </div>

          <div className="pt-3 border-t border-[#E2E8F0] space-y-2.5">
            <button
              type="button"
              onClick={() => setShowTechDetails((prev) => !prev)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-[#143627] transition-colors cursor-pointer"
            >
              <Code2 className="w-3.5 h-3.5" />
              <span>
                {showTechDetails
                  ? 'Verberg SSO-configuratie & Redirect URI'
                  : 'Toon SSO-configuratie & Redirect URI'}
              </span>
            </button>

            {showTechDetails && (
              <div className="p-3.5 bg-[#F8FAFC] border border-[#D9E2DD] rounded-md space-y-3 text-xs">
                <div>
                  <label
                    htmlFor="osl-sso-client-id"
                    className="block text-[11px] font-bold text-[#143627] mb-1"
                  >
                    OSL SSO Client ID (dashboard slug)
                  </label>
                  <input
                    id="osl-sso-client-id"
                    type="text"
                    value={customClientId}
                    onChange={(e) => setCustomClientId(e.target.value)}
                    placeholder="rapportage-studio"
                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-[#D9E2DD] rounded bg-white text-slate-800 focus:outline-none focus:border-[#143627]"
                  />
                </div>

                <div>
                  <span className="block text-[11px] font-bold text-[#143627] mb-1">
                    Actieve OAuth 2.0 Redirect URI
                  </span>
                  <div className="flex items-center gap-1.5">
                    <code className="flex-1 px-2.5 py-1.5 text-[11px] font-mono bg-white border border-[#D9E2DD] rounded text-slate-700 break-all">
                      {redirectUri}
                    </code>
                    <button
                      type="button"
                      onClick={handleCopyRedirectUri}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-[#143627] bg-white border border-[#D9E2DD] rounded hover:bg-[#F2F6F4] shrink-0"
                    >
                      {copiedUri ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-700" />
                          <span>Gekopieerd</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Kopieer</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                <div className="text-[11px] text-slate-600 space-y-0.5 font-mono">
                  <div>Issuer: {OSL_SSO_ISSUER}</div>
                  <div>Authorize: {OSL_SSO_ISSUER}/authorize</div>
                  <div>Token: {OSL_SSO_ISSUER}/api/auth/token</div>
                  <div>JWKS: {OSL_SSO_ISSUER}/.well-known/jwks.json</div>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>

      <footer className="max-w-4xl w-full mx-auto text-center text-xs text-slate-500 py-2">
        Onafhankelijk Steenwijkerland · Centrale SSO &amp; Exportbeveiliging (RS256 JWKS + PKCE S256)
      </footer>
    </div>
  );
}
