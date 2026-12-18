import assert from 'node:assert/strict';
import test from 'node:test';
import { DEMO_REPORT_DATA } from '../data/demoReport';
import {
  buildOslAuthorizeUrl,
  buildOslLogoutUrl,
  clearPendingPkceFlow,
  computePkceS256Challenge,
  createPkcePair,
  exchangeOslAuthorizationCode,
  normalizeOslUserClaims,
  OSL_SSO_ISSUER,
  OSL_SSO_SCOPE,
  readPendingPkceFlow,
  refreshOslAccessToken,
  savePendingPkceFlow,
  serializeReportDatasetToCsv,
} from './oslSso';

test('computePkceS256Challenge produces RFC 7636 S256 base64url challenge', async () => {
  const rfcVerifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const challenge = await computePkceS256Challenge(rfcVerifier);
  assert.equal(challenge, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

test('createPkcePair and buildOslAuthorizeUrl generate valid OSL SSO PKCE S256 URLs for standalone and web_message embed modes', async () => {
  const pkce = await createPkcePair();
  assert.ok(pkce.codeVerifier.length >= 40);
  assert.ok(pkce.codeChallenge.length >= 40);
  assert.ok(pkce.state.length >= 24);

  const standaloneUrl = buildOslAuthorizeUrl({
    clientId: 'rapportage-studio',
    redirectUri: 'https://rapportage.onafhankelijksteenwijkerland.nl/sso/callback',
    state: pkce.state,
    codeChallenge: pkce.codeChallenge,
    useWebMessageMode: false,
  });

  const parsedStandalone = new URL(standaloneUrl);
  assert.equal(parsedStandalone.origin, OSL_SSO_ISSUER);
  assert.equal(parsedStandalone.pathname, '/authorize');
  assert.equal(parsedStandalone.searchParams.get('response_type'), 'code');
  assert.equal(parsedStandalone.searchParams.get('client_id'), 'rapportage-studio');
  assert.equal(parsedStandalone.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(parsedStandalone.searchParams.get('code_challenge'), pkce.codeChallenge);
  assert.equal(parsedStandalone.searchParams.get('state'), pkce.state);
  assert.equal(parsedStandalone.searchParams.get('scope'), OSL_SSO_SCOPE);
  assert.equal(parsedStandalone.searchParams.get('response_mode'), null);

  const embedUrl = buildOslAuthorizeUrl({
    clientId: 'rapportage-studio',
    redirectUri: 'https://rapportage.onafhankelijksteenwijkerland.nl/sso/callback',
    state: pkce.state,
    codeChallenge: pkce.codeChallenge,
    useWebMessageMode: true,
  });
  const parsedEmbed = new URL(embedUrl);
  assert.equal(parsedEmbed.searchParams.get('response_mode'), 'web_message');

  const logoutUrl = buildOslLogoutUrl({
    redirectUri: 'https://rapportage.onafhankelijksteenwijkerland.nl/',
  });
  assert.equal(
    logoutUrl,
    'https://onafhankelijksteenwijkerland.nl/sso/logout?redirect_uri=https%3A%2F%2Frapportage.onafhankelijksteenwijkerland.nl%2F',
  );
});

test('normalizeOslUserClaims extracts OSL token claims and fails closed when scopes are absent', () => {
  const claims = normalizeOslUserClaims({
    sub: 'user-42',
    id: 42,
    username: 'sammy',
    email: 'sammy@onafhankelijksteenwijkerland.nl',
    name: 'Sammy van Andel',
    role: 'fractievoorzitter',
    is_member: true,
    membership_state: 'active',
    scopes: ['openid', 'profile', 'email', 'export:csv', 'export:json'],
  });

  assert.equal(claims.sub, 'user-42');
  assert.equal(claims.name, 'Sammy van Andel');
  assert.equal(claims.is_member, true);
  assert.ok(claims.scopes?.includes('export:csv'));
  assert.ok(claims.scopes?.includes('export:json'));

  const minimalClaims = normalizeOslUserClaims({
    sub: 'guest-1',
    name: 'Gast',
  });
  assert.deepEqual(minimalClaims.scopes, []);
  assert.equal(minimalClaims.scope, '');
  assert.equal(minimalClaims.is_member, undefined);
});

test('exchangeOslAuthorizationCode falls back to direct OSL token endpoint on 404/5xx without losing code', async () => {
  const calledUrls: string[] = [];
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calledUrls.push(url);
    if (url === '/api/auth/osl/token') {
      return new Response('Not Found', { status: 404 });
    }
    if (url === `${OSL_SSO_ISSUER}/api/auth/token`) {
      return new Response(
        JSON.stringify({
          access_token: 'direct-access-token',
          token_type: 'Bearer',
          expires_in: 3600,
          scope: OSL_SSO_SCOPE,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  const result = await exchangeOslAuthorizationCode({
    code: 'auth-code-123',
    codeVerifier: 'verifier-xyz',
    redirectUri: 'https://rapportage.onafhankelijksteenwijkerland.nl/sso/callback',
    clientId: 'rapportage-studio',
    fetchImpl: mockFetch,
  });

  assert.equal(result.access_token, 'direct-access-token');
  assert.deepEqual(calledUrls, ['/api/auth/osl/token', `${OSL_SSO_ISSUER}/api/auth/token`]);
});

test('exchangeOslAuthorizationCode does NOT retry on genuine OSL 400/401 error', async () => {
  const calledUrls: string[] = [];
  const mockFetch = (async (input: string | URL | Request) => {
    calledUrls.push(String(input));
    return new Response(
      JSON.stringify({ error: 'invalid_grant', error_description: 'Code verlopen' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  await assert.rejects(
    () =>
      exchangeOslAuthorizationCode({
        code: 'expired-code',
        codeVerifier: 'verifier-xyz',
        redirectUri: 'https://rapportage.onafhankelijksteenwijkerland.nl/sso/callback',
        clientId: 'rapportage-studio',
        fetchImpl: mockFetch,
      }),
    /Code verlopen/,
  );

  assert.deepEqual(calledUrls, ['/api/auth/osl/token']);
});

test('refreshOslAccessToken falls back to direct OSL token endpoint on 404', async () => {
  const calledUrls: string[] = [];
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calledUrls.push(url);
    if (url === '/api/auth/osl/token') {
      return new Response('Not Found', { status: 404 });
    }
    return new Response(
      JSON.stringify({
        access_token: 'refreshed-access-token',
        token_type: 'Bearer',
        refresh_token: 'next-refresh-token',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  const refreshed = await refreshOslAccessToken({
    refreshToken: 'old-refresh-token',
    clientId: 'rapportage-studio',
    fetchImpl: mockFetch,
  });

  assert.equal(refreshed.access_token, 'refreshed-access-token');
  assert.deepEqual(calledUrls, ['/api/auth/osl/token', `${OSL_SSO_ISSUER}/api/auth/token`]);
});

test('pending PKCE flow can be saved, read, and cleared cleanly', () => {
  clearPendingPkceFlow();
  assert.equal(readPendingPkceFlow(), null);

  savePendingPkceFlow({
    codeVerifier: 'verifier-1',
    state: 'state-1',
    redirectUri: 'https://rapportage.onafhankelijksteenwijkerland.nl/sso/callback',
    clientId: 'rapportage-studio',
    pendingAction: 'csv',
  });

  const restored = readPendingPkceFlow();
  assert.equal(restored?.state, 'state-1');
  assert.equal(restored?.pendingAction, 'csv');

  clearPendingPkceFlow();
  assert.equal(readPendingPkceFlow(), null);
});

test('serializeReportDatasetToCsv serializes report tables into semicolon-separated CSV', () => {
  const csv = serializeReportDatasetToCsv(DEMO_REPORT_DATA);
  assert.ok(csv.includes('Sectie;Tabel;'));
  assert.ok(csv.split('\n').length >= 4);
});
