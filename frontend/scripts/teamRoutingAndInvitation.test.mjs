import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveSafePostAuthPath } from '../src/utils/authRedirect.js';
import { getRouteMeta } from '../src/utils/navigationConfig.js';
import {
  extractInvitationTokenFromSearch,
  formatProposedTeamRole,
  mapInvitationResponseError,
  resolveInvitationTokenInput,
  submitTeamInvitationAction,
} from '../src/utils/teamInvitationHelpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '../src');

function readSrc(relativePath) {
  return fs.readFileSync(path.join(SRC_DIR, relativePath), 'utf8');
}

test('Teams route activation, /teams/:teamId matching, and /team-invitations/respond metadata', () => {
  const teamsMeta = getRouteMeta('/teams');
  assert.equal(teamsMeta.id, 'teams');
  assert.equal(teamsMeta.isImplemented, true);
  assert.equal(teamsMeta.availabilityStatus, 'live');
  assert.equal(teamsMeta.badgeText, 'Teams Live');
  assert.equal(teamsMeta.isNotFound, false);

  for (const detailPath of ['/teams/42', '/teams/42/', '/teams/core-eng']) {
    const detailMeta = getRouteMeta(detailPath);
    assert.equal(detailMeta.id, 'team-detail');
    assert.equal(detailMeta.title, 'Team Workspace');
    assert.equal(detailMeta.isImplemented, true);
    assert.equal(detailMeta.isNotFound, false);
  }

  const respondMeta = getRouteMeta('/team-invitations/respond');
  assert.equal(respondMeta.id, 'team-invitation-respond');
  assert.equal(respondMeta.title, 'Team Invitation');
  assert.equal(respondMeta.isImplemented, true);
  assert.equal(respondMeta.isNotFound, false);

  const deepInvalid = getRouteMeta('/teams/42/unknown/nested');
  assert.equal(deepInvalid.isNotFound, true);
});

test('Teams routes are protected in App.jsx and invitation token query parameter survives login redirect', () => {
  const appSource = readSrc('App.jsx');
  const protectedRouteSource = readSrc('components/auth/ProtectedRoute.jsx');
  const loginSource = readSrc('pages/auth/LoginPage.jsx');
  const respondPageSource = readSrc('pages/TeamInvitationRespondPage.jsx');

  // Teams & invitation response routes must live under ProtectedRoute
  const protectedMatch =
    /<Route\s+element=\{<ProtectedRoute\s*\/>\}>([\s\S]*?)<\/Routes>/.exec(
      appSource,
    );
  assert.ok(protectedMatch);
  const protectedRoutesBlock = protectedMatch[1];
  assert.match(protectedRoutesBlock, /path="teams"/);
  assert.match(protectedRoutesBlock, /path="teams\/:teamId"/);
  assert.match(protectedRoutesBlock, /path="team-invitations\/respond"/);
  assert.match(protectedRoutesBlock, /<TeamInvitationRespondPage\s*\/>/);

  // Unauthenticated access saves location (`from`), and LoginPage/PublicOnlyRoute restore query string
  assert.match(protectedRouteSource, /state=\{\{\s*from:\s*location\s*\}\}/);
  assert.match(loginSource, /resolveSafePostAuthPath\(location\.state\?\.from\)/);

  const preservedRedirect = resolveSafePostAuthPath({
    pathname: '/team-invitations/respond',
    search: '?token=OpaqueToken_ABC123',
    hash: '',
  });
  assert.equal(
    preservedRedirect,
    '/team-invitations/respond?token=OpaqueToken_ABC123',
  );

  // Unsafe external/auth-loop targets remain blocked
  assert.equal(resolveSafePostAuthPath('https://evil.example/team-invitations/respond?token=x'), '/tasks');
  assert.equal(resolveSafePostAuthPath('//evil.example/teams/10'), '/tasks');
  assert.equal(resolveSafePostAuthPath('/login?next=/teams'), '/tasks');

  // Respond page delegates exclusively to teamService and never logs tokens
  assert.match(respondPageSource, /acceptTeamInvitation/);
  assert.match(respondPageSource, /declineTeamInvitation/);
  assert.equal(/\bfetch\s*\(/.test(respondPageSource), false);
  assert.equal(/console\.(log|info|debug|warn|error)/.test(respondPageSource), false);
});

test('extractInvitationTokenFromSearch extracts raw token cleanly', () => {
  assert.equal(
    extractInvitationTokenFromSearch('?token=RawToken_1234567890'),
    'RawToken_1234567890',
  );
  assert.equal(
    extractInvitationTokenFromSearch('foo=1&token=%20TrimMe_99%20'),
    'TrimMe_99',
  );
  assert.equal(extractInvitationTokenFromSearch('?other=1'), '');
  assert.equal(extractInvitationTokenFromSearch(''), '');
});

test('submitTeamInvitationAction handles accept, decline, missing token, and duplicate submission prevention', async () => {
  const lock = { current: false };
  const rawToken = 'SecretRawToken_123456789012345678901234';

  // 1. Missing token does not call backend API
  let apiCalled = false;
  const missingResult = await submitTeamInvitationAction({
    action: 'accept',
    rawToken: '   ',
    inFlightLock: lock,
    acceptFn: async () => {
      apiCalled = true;
      return { ok: true };
    },
    declineFn: async () => {
      apiCalled = true;
      return { ok: true };
    },
  });
  assert.equal(apiCalled, false);
  assert.equal(missingResult.ok, false);
  assert.ok(missingResult.validationError);

  // 2. Duplicate submission prevention while first request is in flight
  let releaseFirstRequest;
  let acceptCalls = 0;
  let receivedAcceptToken = null;
  const firstPromise = submitTeamInvitationAction({
    action: 'accept',
    rawToken,
    inFlightLock: lock,
    acceptFn: (tok) => {
      acceptCalls += 1;
      receivedAcceptToken = tok;
      return new Promise((resolve) => {
        releaseFirstRequest = resolve;
      });
    },
    declineFn: async () => ({ ok: true }),
  });

  assert.equal(lock.current, true);
  const duplicateResult = await submitTeamInvitationAction({
    action: 'decline',
    rawToken,
    inFlightLock: lock,
    acceptFn: async () => ({ ok: true }),
    declineFn: async () => {
      throw new Error('Decline should not run while accept is in flight');
    },
  });
  assert.equal(duplicateResult.ok, false);
  assert.equal(duplicateResult.ignoredDuplicate, true);

  releaseFirstRequest({
    ok: true,
    data: {
      ok: true,
      invitation: { teamId: 12, teamName: 'Alpha', proposedTeamRole: 'team_leader' },
      membership: { id: 99 },
    },
  });
  const acceptResult = await firstPromise;
  assert.equal(lock.current, false);
  assert.equal(acceptCalls, 1);
  assert.equal(receivedAcceptToken, rawToken);
  assert.equal(acceptResult.ok, true);
  assert.equal(acceptResult.action, 'accept');
  assert.equal(formatProposedTeamRole(acceptResult.data.invitation.proposedTeamRole), 'Team Leader');

  // 3. Decline uses raw token via declineFn
  let declinedToken = null;
  const declineResult = await submitTeamInvitationAction({
    action: 'decline',
    rawToken,
    inFlightLock: lock,
    acceptFn: async () => ({ ok: true }),
    declineFn: async (tok) => {
      declinedToken = tok;
      return {
        ok: true,
        data: { ok: true, invitation: { teamId: 12, teamName: 'Alpha' } },
      };
    },
  });
  assert.equal(declinedToken, rawToken);
  assert.equal(declineResult.ok, true);
  assert.equal(declineResult.action, 'decline');
});

test('mapInvitationResponseError handles expired, revoked, invalid, unauthorized, unverified, and unavailable states without leaking tokens', async () => {
  const cases = [
    { res: { ok: false, status: 400, code: 'INVALID_INVITATION_TOKEN', message: 'Invalid token format.' }, variant: 'red', refresh: false },
    { res: { ok: false, status: 401, code: 'UNAUTHENTICATED', message: 'Auth required.' }, variant: 'amber', refresh: true },
    { res: { ok: false, status: 403, code: 'EMAIL_VERIFICATION_REQUIRED', message: 'Verify email.' }, variant: 'amber', refresh: false },
    { res: { ok: false, status: 404, code: 'INVITATION_NOT_FOUND', message: 'Not found.' }, variant: 'red', refresh: false },
    { res: { ok: false, status: 409, code: 'INVITATION_NOT_PENDING', message: 'Already revoked.' }, variant: 'amber', refresh: false },
    { res: { ok: false, status: 409, code: 'ALREADY_TEAM_MEMBER', message: 'Already active member.' }, variant: 'amber', refresh: false },
    { res: { ok: false, status: 409, code: 'TEAM_ARCHIVED', message: 'Team archived.' }, variant: 'amber', refresh: false },
    { res: { ok: false, status: 410, code: 'INVITATION_EXPIRED', message: 'Expired.' }, variant: 'amber', refresh: false },
    { res: { ok: false, unavailable: true, status: 503, code: 'SERVICE_UNAVAILABLE', message: 'Down.' }, variant: 'blue', refresh: false },
  ];

  const secretTok = 'SUPER_SECRET_RAW_TOKEN_VALUE_987654';
  const lock = { current: false };

  for (const item of cases) {
    const mapped = mapInvitationResponseError(item.res);
    assert.equal(mapped.variant, item.variant);
    assert.equal(mapped.requiresSessionRefresh, item.refresh);
    assert.equal(mapped.message.includes(secretTok), false);

    const actionRes = await submitTeamInvitationAction({
      action: 'accept',
      rawToken: secretTok,
      inFlightLock: lock,
      acceptFn: async () => item.res,
      declineFn: async () => item.res,
    });
    assert.equal(actionRes.ok, false);
    assert.equal(actionRes.feedback.variant, item.variant);
    assert.equal(JSON.stringify(actionRes.feedback).includes(secretTok), false);
  }
});

test('Stage 6 A2: resolveInvitationTokenInput cleanly separates URL and manual token modes without prefill or leakage', async () => {
  const urlToken = 'ExpiredUrlToken_1234567890123456';
  const manualToken = 'FreshManualToken_6543210987654321';

  // 1. Default URL token mode uses only URL token even if manualToken has text
  const urlMode = resolveInvitationTokenInput({
    urlToken,
    manualToken,
    useManualEntry: false,
  });
  assert.equal(urlMode.hasUrlToken, true);
  assert.equal(urlMode.isManualMode, false);
  assert.equal(urlMode.activeToken, urlToken);

  // 2. Switching to manual mode with empty manualToken does not fall back to URL token
  const switchedEmpty = resolveInvitationTokenInput({
    urlToken,
    manualToken: '',
    useManualEntry: true,
  });
  assert.equal(switchedEmpty.hasUrlToken, true);
  assert.equal(switchedEmpty.isManualMode, true);
  assert.equal(switchedEmpty.activeToken, '');

  // 3. Entering a replacement token in manual mode uses only manualToken
  const switchedManual = resolveInvitationTokenInput({
    urlToken,
    manualToken: `  ${manualToken}  `,
    useManualEntry: true,
  });
  assert.equal(switchedManual.isManualMode, true);
  assert.equal(switchedManual.activeToken, manualToken);

  // 4. Switching back restores URL token mode
  const restoredUrl = resolveInvitationTokenInput({
    urlToken,
    manualToken,
    useManualEntry: false,
  });
  assert.equal(restoredUrl.isManualMode, false);
  assert.equal(restoredUrl.activeToken, urlToken);

  // 5. End-to-end replacement of expired URL token + duplicate submission lock
  const lock = { current: false };
  const submittedTokens = [];
  const expiredRes = await submitTeamInvitationAction({
    action: 'accept',
    rawToken: urlMode.activeToken,
    inFlightLock: lock,
    acceptFn: async (tok) => {
      submittedTokens.push(tok);
      return { ok: false, status: 410, code: 'INVITATION_EXPIRED', message: 'Expired.' };
    },
    declineFn: async () => ({ ok: true }),
  });
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.feedback.title, 'Invitation Expired');
  assert.equal(JSON.stringify(expiredRes.feedback).includes(urlToken), false);

  let releaseSecond;
  const acceptedPromise = submitTeamInvitationAction({
    action: 'accept',
    rawToken: switchedManual.activeToken,
    inFlightLock: lock,
    acceptFn: (tok) => {
      submittedTokens.push(tok);
      return new Promise((resolve) => {
        releaseSecond = resolve;
      });
    },
    declineFn: async () => ({ ok: true }),
  });
  const dup = await submitTeamInvitationAction({
    action: 'decline',
    rawToken: switchedManual.activeToken,
    inFlightLock: lock,
    acceptFn: async () => ({ ok: true }),
    declineFn: async () => {
      throw new Error('Duplicate submission should be blocked');
    },
  });
  assert.equal(dup.ignoredDuplicate, true);
  releaseSecond({
    ok: true,
    data: { invitation: { teamId: 22, teamName: 'Beta', proposedTeamRole: 'team_member' } },
  });
  const manualAcceptRes = await acceptedPromise;
  assert.equal(manualAcceptRes.ok, true);
  assert.deepEqual(submittedTokens, [urlToken, manualToken]);
});

test('Stage 6 A2: TeamInvitationRespondPage provides accessible manual fallback controls and aria-describedby wiring without token leakage', () => {
  const respondSource = readSrc('pages/TeamInvitationRespondPage.jsx');

  // Mode switching controls and non-prefill contract
  assert.match(respondSource, /Enter a different token manually/);
  assert.match(respondSource, /Use token from invitation link/);
  assert.match(respondSource, /resolveInvitationTokenInput/);
  assert.equal(/setManualToken\s*\(\s*urlToken/.test(respondSource), false);

  // Input accessibility associations
  assert.match(respondSource, /id="team-invitation-token"/);
  assert.match(respondSource, /aria-required="true"/);
  assert.match(respondSource, /aria-invalid=\{tokenError \? 'true' : undefined\}/);
  assert.match(
    respondSource,
    /aria-describedby=\{[\s\S]*?team-invitation-token-error[\s\S]*?team-invitation-token-hint[\s\S]*?\}/,
  );

  // Privacy: no raw fetch or console logging of tokens
  assert.equal(/\bfetch\s*\(/.test(respondSource), false);
  assert.equal(/console\.(log|info|debug|warn|error)/.test(respondSource), false);
});
