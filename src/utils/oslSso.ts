import type { ReportData } from '../types/report';

export const OSL_SSO_ISSUER = 'https://onafhankelijksteenwijkerland.nl';
export const OSL_SSO_DEFAULT_CLIENT_ID = 'rapportage-studio';
export const OSL_SSO_SCOPE = 'openid profile email export:csv export:json';
const PKCE_STORAGE_KEY = 'osl_sso_pending_pkce_v1';
const PKCE_TTL_MS = 10 * 60 * 1000;

export interface OslSsoUserClaims {
  sub: string;
  id?: string | number;
  username?: string;
  email?: string;
  name?: string;
  role?: string;
  is_member?: boolean;
  membership_state?: string;
  scope?: string;
  scopes?: string[];
}

export interface OslSsoTokenResponse {
  access_token: string;
  token_type: string;
  expires_in?: number;
  id_token?: string;
  refresh_token?: string;
  scope?: string;
  user?: Partial<OslSsoUserClaims>;
}

export type PendingExportAction = 'csv' | 'json' | 'html' | 'pdf' | null;

export interface PendingPkceFlow {
  codeVerifier: string;
  state: string;
  redirectUri: string;
  clientId: string;
  pendingAction: PendingExportAction;
  createdAt: number;
}

let inMemoryPkceFlow: PendingPkceFlow | null = null;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generateRandomUrlSafeString(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLength; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return toBase64Url(bytes);
}

export async function computePkceS256Challenge(codeVerifier: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(codeVerifier);
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
    return toBase64Url(new Uint8Array(digest));
  }
  const nodeCrypto = await import('crypto');
  const hash = nodeCrypto.createHash('sha256').update(data).digest();
  return toBase64Url(new Uint8Array(hash));
}

export async function createPkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
  state: string;
}> {
  const codeVerifier = generateRandomUrlSafeString(32);
  const codeChallenge = await computePkceS256Challenge(codeVerifier);
  const state = generateRandomUrlSafeString(24);
  return { codeVerifier, codeChallenge, state };
}

export function savePendingPkceFlow(flow: Omit<PendingPkceFlow, 'createdAt'>): PendingPkceFlow {
  const entry: PendingPkceFlow = {
    ...flow,
    createdAt: Date.now(),
  };
  inMemoryPkceFlow = entry;
  try {
    if (typeof globalThis.sessionStorage !== 'undefined') {
      globalThis.sessionStorage.setItem(PKCE_STORAGE_KEY, JSON.stringify(entry));
    }
  } catch {
    // Ignore restricted storage in sandboxed iframes; in-memory fallback remains active
  }
  return entry;
}

export function readPendingPkceFlow(): PendingPkceFlow | null {
  let candidate = inMemoryPkceFlow;
  if (!candidate) {
    try {
      if (typeof globalThis.sessionStorage !== 'undefined') {
        const raw = globalThis.sessionStorage.getItem(PKCE_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<PendingPkceFlow>;
          if (
            typeof parsed.codeVerifier === 'string' &&
            typeof parsed.state === 'string' &&
            typeof parsed.redirectUri === 'string' &&
            typeof parsed.clientId === 'string' &&
            typeof parsed.createdAt === 'number'
          ) {
            candidate = {
              codeVerifier: parsed.codeVerifier,
              state: parsed.state,
              redirectUri: parsed.redirectUri,
              clientId: parsed.clientId,
              pendingAction: parsed.pendingAction ?? null,
              createdAt: parsed.createdAt,
            };
          }
        }
      }
    } catch {
      candidate = null;
    }
  }
  if (!candidate) return null;
  if (Date.now() - candidate.createdAt > PKCE_TTL_MS) {
    clearPendingPkceFlow();
    return null;
  }
  return candidate;
}

export function clearPendingPkceFlow(): void {
  inMemoryPkceFlow = null;
  try {
    if (typeof globalThis.sessionStorage !== 'undefined') {
      globalThis.sessionStorage.removeItem(PKCE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage cleanup errors
  }
}

export function isEmbeddedContext(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('embed') === 'true') return true;
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function resolveOslRedirectUri(fallbackOrigin?: string): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin.replace(/\/+$/, '')}/sso/callback`;
  }
  const base = (fallbackOrigin || OSL_SSO_ISSUER).replace(/\/+$/, '');
  return `${base}/sso/callback`;
}

export function buildOslAuthorizeUrl(params: {
  issuer?: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scope?: string;
  useWebMessageMode?: boolean;
}): string {
  const baseIssuer = (params.issuer || OSL_SSO_ISSUER).replace(/\/+$/, '');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
    scope: params.scope || OSL_SSO_SCOPE,
  });
  if (params.useWebMessageMode) {
    query.set('response_mode', 'web_message');
  }
  return `${baseIssuer}/authorize?${query.toString()}`;
}

export function buildOslLogoutUrl(params: {
  issuer?: string;
  redirectUri: string;
}): string {
  const baseIssuer = (params.issuer || OSL_SSO_ISSUER).replace(/\/+$/, '');
  const query = new URLSearchParams({
    redirect_uri: params.redirectUri,
  });
  return `${baseIssuer}/sso/logout?${query.toString()}`;
}

export function decodeJwtPayloadUnsafe(token: string): Record<string, unknown> | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const jsonStr =
      typeof atob === 'function'
        ? decodeURIComponent(
            Array.from(atob(padded))
              .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
              .join(''),
          )
        : Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(jsonStr);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function normalizeOslUserClaims(
  raw: Record<string, unknown> | null | undefined,
  fallbackUser?: Partial<OslSsoUserClaims> | null,
): OslSsoUserClaims {
  const src = { ...(fallbackUser ?? {}), ...(raw ?? {}) } as Record<string, unknown>;
  const scopeStr =
    typeof src.scope === 'string'
      ? src.scope.trim()
      : Array.isArray(src.scopes)
        ? src.scopes.filter((s): s is string => typeof s === 'string').join(' ')
        : '';
  const scopesList = Array.isArray(src.scopes)
    ? src.scopes.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : scopeStr
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);

  return {
    sub: String(src.sub ?? src.id ?? src.email ?? src.username ?? 'osl-user'),
    id:
      typeof src.id === 'string' || typeof src.id === 'number'
        ? src.id
        : undefined,
    username: typeof src.username === 'string' ? src.username : undefined,
    email: typeof src.email === 'string' ? src.email : undefined,
    name:
      typeof src.name === 'string'
        ? src.name
        : typeof src.username === 'string'
          ? src.username
          : typeof src.email === 'string'
            ? src.email
            : 'OSL Gebruiker',
    role: typeof src.role === 'string' ? src.role : undefined,
    is_member: typeof src.is_member === 'boolean' ? src.is_member : undefined,
    membership_state:
      typeof src.membership_state === 'string' ? src.membership_state : undefined,
    scope: scopeStr,
    scopes: scopesList,
  };
}

function shouldFallbackToDirectOslEndpoint(status: number): boolean {
  return status === 404 || status === 405 || status >= 500;
}

async function postTokenPayloadWithFallback(
  payload: Record<string, string>,
  options?: {
    issuer?: string;
    proxyEndpoint?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<OslSsoTokenResponse> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const baseIssuer = (options?.issuer || OSL_SSO_ISSUER).replace(/\/+$/, '');
  const proxyUrl = options?.proxyEndpoint || '/api/auth/osl/token';
  const directUrl = `${baseIssuer}/api/auth/token`;

  const attempt = async (
    url: string,
  ): Promise<{
    ok: boolean;
    status: number;
    data: Partial<OslSsoTokenResponse> & { error?: string; error_description?: string };
    networkError?: Error;
  }> => {
    try {
      const res = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const rawText = await res.text();
      let data: Partial<OslSsoTokenResponse> & { error?: string; error_description?: string } = {};
      try {
        data = rawText ? (JSON.parse(rawText) as typeof data) : {};
      } catch {
        data = { error: `OSL token-omwisseling mislukt (HTTP ${res.status})` };
      }
      return { ok: res.ok, status: res.status, data };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        data: {},
        networkError: err instanceof Error ? err : new Error('Netwerkfout bij token-omwisseling'),
      };
    }
  };

  const first = await attempt(proxyUrl);
  if (first.ok && typeof first.data.access_token === 'string' && first.data.access_token) {
    return first.data as OslSsoTokenResponse;
  }

  // Genuine 400/401/403 from OSL must not trigger a second attempt (prevents double-spending single-use code)
  if (!first.networkError && !shouldFallbackToDirectOslEndpoint(first.status)) {
    throw new Error(
      first.data.error_description ||
        first.data.error ||
        `OSL token-omwisseling mislukt (HTTP ${first.status})`,
    );
  }

  const fallback = await attempt(directUrl);
  if (fallback.ok && typeof fallback.data.access_token === 'string' && fallback.data.access_token) {
    return fallback.data as OslSsoTokenResponse;
  }

  if (fallback.networkError) {
    throw new Error(
      `Kon geen verbinding maken met het OSL token-endpoint (${fallback.networkError.message}).`,
    );
  }

  throw new Error(
    fallback.data.error_description ||
      fallback.data.error ||
      `OSL token-omwisseling mislukt (HTTP ${fallback.status})`,
  );
}

export async function exchangeOslAuthorizationCode(params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  clientId: string;
  issuer?: string;
  proxyEndpoint?: string;
  fetchImpl?: typeof fetch;
}): Promise<OslSsoTokenResponse> {
  return postTokenPayloadWithFallback(
    {
      grant_type: 'authorization_code',
      code: params.code,
      code_verifier: params.codeVerifier,
      redirect_uri: params.redirectUri,
      client_id: params.clientId,
    },
    {
      issuer: params.issuer,
      proxyEndpoint: params.proxyEndpoint,
      fetchImpl: params.fetchImpl,
    },
  );
}

export async function refreshOslAccessToken(params: {
  refreshToken: string;
  clientId: string;
  issuer?: string;
  proxyEndpoint?: string;
  fetchImpl?: typeof fetch;
}): Promise<OslSsoTokenResponse> {
  return postTokenPayloadWithFallback(
    {
      grant_type: 'refresh_token',
      refresh_token: params.refreshToken,
      client_id: params.clientId,
    },
    {
      issuer: params.issuer,
      proxyEndpoint: params.proxyEndpoint,
      fetchImpl: params.fetchImpl,
    },
  );
}

export async function revokeOslSession(params: {
  accessToken: string;
  issuer?: string;
  proxyEndpoint?: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const fetchFn = params.fetchImpl ?? fetch;
  const baseIssuer = (params.issuer || OSL_SSO_ISSUER).replace(/\/+$/, '');
  const proxyUrl = params.proxyEndpoint || '/api/auth/osl/logout';
  const directUrl = `${baseIssuer}/api/auth/logout`;

  try {
    const res = await fetchFn(proxyUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        Accept: 'application/json',
      },
    });
    if (res.ok || !shouldFallbackToDirectOslEndpoint(res.status)) {
      return;
    }
  } catch {
    // Fallback to direct OSL logout endpoint
  }

  try {
    await fetchFn(directUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        Accept: 'application/json',
      },
    });
  } catch {
    // Best-effort upstream logout
  }
}

function escapeCsvField(value: string): string {
  const cleaned = String(value ?? '')
    .replace(/\r\n/g, ' ')
    .replace(/\n/g, ' ')
    .trim();
  if (/[;"\n\r]/.test(cleaned)) {
    return `"${cleaned.replace(/"/g, '""')}"`;
  }
  return cleaned;
}

/**
 * Serializes all report tables (or section overview rows when no tables exist)
 * into a semicolon-delimited UTF-8 CSV dataset ready for Excel / beleidsanalyse.
 */
export function serializeReportDatasetToCsv(report: ReportData): string {
  const lines: string[] = [];
  let exportedTableRows = 0;

  for (const item of report.items) {
    for (let tIdx = 0; tIdx < item.tables.length; tIdx++) {
      const table = item.tables[tIdx];
      const sectionLabel = `${item.number} ${item.title}`.trim();
      const tableCaption = table.caption || `Tabel ${tIdx + 1}`;
      const headerRow = [
        'Sectie',
        'Tabel',
        ...table.headers.map((h) => h.replace(/\*\*/g, '').trim()),
      ];
      lines.push(headerRow.map(escapeCsvField).join(';'));

      for (const row of table.rows) {
        const csvRow = [
          sectionLabel,
          tableCaption,
          ...table.headers.map((_h, cIdx) => (row[cIdx] ?? '').replace(/\*\*/g, '').trim()),
        ];
        lines.push(csvRow.map(escapeCsvField).join(';'));
        exportedTableRows++;
      }
      lines.push('');
    }
  }

  if (exportedTableRows === 0) {
    lines.push(
      ['Hoofdstuk', 'Titel', 'Archetype', 'Consensus_%', 'Alineas', 'Kernpunten']
        .map(escapeCsvField)
        .join(';'),
    );
    for (const item of report.items) {
      lines.push(
        [
          item.number,
          item.title,
          item.archetype,
          item.consensusPercentage !== null ? String(item.consensusPercentage) : '',
          String(item.proseParagraphs.length),
          String(item.analysisBullets.length),
        ]
          .map(escapeCsvField)
          .join(';'),
      );
    }
  }

  return lines.join('\n').trim() + '\n';
}
