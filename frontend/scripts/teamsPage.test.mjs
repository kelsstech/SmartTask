import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getTeamRoleSummary } from '../src/utils/teamPermissions.js';
import {
  buildCreateTeamPayload,
  formatInvitationProposedRole,
  formatTeamTimestamp,
  loadTeamsOverview,
  resolvePendingInvitationPresentation,
  submitCreateTeam,
  validateCreateTeamForm,
} from '../src/utils/teamsPageHelpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '../src');

function readSrc(relativePath) {
  return fs.readFileSync(path.join(SRC_DIR, relativePath), 'utf8');
}

test('TeamsPage is wired at /teams, uses teamService and teamPermissions, and contains no fixture data or token leakage', () => {
  const appSource = readSrc('App.jsx');
  const teamsPageSource = readSrc('pages/TeamsPage.jsx');

  assert.match(appSource, /lazy\(\(\)\s*=>\s*import\(['"]\.\/pages\/TeamsPage\.jsx['"]\)\)/);
  assert.match(appSource, /<Route\s+path="teams"[\s\S]*?<TeamsPage\s*\/>/);

  assert.match(teamsPageSource, /listTeams/);
  assert.match(teamsPageSource, /createTeam/);
  assert.match(teamsPageSource, /listPendingInvitations/);
  assert.match(teamsPageSource, /getTeamRoleSummary/);
  assert.match(teamsPageSource, /Empty teams|No teams yet/);
  assert.match(teamsPageSource, /No pending invitations/);
  assert.match(teamsPageSource, /Retry Loading Teams/);

  // Must not import sample/illustrative fixtures or expose raw fetch / console token logs
  assert.equal(teamsPageSource.includes('illustrative'), false);
  assert.equal(/\bfetch\s*\(/.test(teamsPageSource), false);
  assert.equal(/console\.(log|info|debug|warn|error)/.test(teamsPageSource), false);
});

test('loadTeamsOverview returns backend teams/invitations, empty states, and API error/retry states cleanly', async () => {
  const loaded = await loadTeamsOverview({
    listTeamsFn: async () => ({
      ok: true,
      data: {
        teams: [
          {
            id: 10,
            name: 'Core Engineering',
            slug: 'core-engineering',
            ownerUserId: 1,
            timezone: 'UTC',
            status: 'active',
            membership: {
              id: 50,
              teamRole: 'team_member',
              status: 'active',
              isOwner: true,
              isTeamLeader: false,
              joinedAt: '2026-12-10T00:00:00.000Z',
            },
          },
          {
            id: 11,
            name: 'Design Ops',
            slug: 'design-ops',
            ownerUserId: 9,
            timezone: 'UTC',
            status: 'active',
            membership: {
              id: 51,
              teamRole: 'team_leader',
              status: 'active',
              isOwner: false,
              isTeamLeader: true,
              joinedAt: '2026-12-11T00:00:00.000Z',
            },
          },
        ],
      },
    }),
    listPendingInvitationsFn: async () => ({
      ok: true,
      data: {
        invitations: [
          {
            id: 300,
            teamId: 12,
            teamName: 'Product QA',
            proposedRole: 'team_leader',
            status: 'pending',
            expiresAt: '2026-12-22T00:00:00.000Z',
          },
        ],
      },
    }),
  });

  assert.equal(loaded.teamsOk, true);
  assert.equal(loaded.teams.length, 2);
  assert.equal(loaded.teamsError, null);
  assert.equal(loaded.invitationsOk, true);
  assert.equal(loaded.invitations.length, 1);

  // Verify Owner (team_member) vs Team Leader role distinction
  const ownerRole = getTeamRoleSummary(loaded.teams[0], 1);
  assert.equal(ownerRole.isOwner, true);
  assert.equal(ownerRole.isTeamLeader, false);
  assert.equal(ownerRole.primaryLabel, 'Team Owner · Team Member');

  const leaderRole = getTeamRoleSummary(loaded.teams[1], 1);
  assert.equal(leaderRole.isOwner, false);
  assert.equal(leaderRole.isTeamLeader, true);
  assert.equal(leaderRole.primaryLabel, 'Team Leader');

  // Empty state check
  const empty = await loadTeamsOverview({
    listTeamsFn: async () => ({ ok: true, data: { teams: [] } }),
    listPendingInvitationsFn: async () => ({ ok: true, data: { invitations: [] } }),
  });
  assert.equal(empty.teamsOk, true);
  assert.deepEqual(empty.teams, []);
  assert.deepEqual(empty.invitations, []);

  // API failure check (supports retry)
  const failed = await loadTeamsOverview({
    listTeamsFn: async () => ({
      ok: false,
      unavailable: true,
      status: 503,
      code: 'DATABASE_UNAVAILABLE',
      message: 'Service temporarily down.',
    }),
    listPendingInvitationsFn: async () => ({
      ok: false,
      unavailable: false,
      status: 403,
      code: 'EMAIL_VERIFICATION_REQUIRED',
      message: 'Verified email required.',
    }),
  });
  assert.equal(failed.teamsOk, false);
  assert.equal(failed.teamsError.status, 503);
  assert.equal(failed.invitationsError.code, 'EMAIL_VERIFICATION_REQUIRED');
});

test('resolvePendingInvitationPresentation never fabricates tokens or respond links from invitation IDs', () => {
  const invWithoutToken = {
    id: 405,
    teamId: 10,
    teamName: 'Core Team',
    proposedRole: 'team_member',
    status: 'pending',
    expiresAt: '2026-12-20T00:00:00.000Z',
  };

  const withoutToken = resolvePendingInvitationPresentation(invWithoutToken);
  assert.equal(withoutToken.hasAuthorizedToken, false);
  assert.equal(withoutToken.respondPath, null);
  assert.match(withoutToken.instruction, /email address/i);
  assert.equal(formatInvitationProposedRole(invWithoutToken.proposedRole), 'Team Member');
  assert.ok(formatTeamTimestamp(invWithoutToken.expiresAt));

  // Only builds respondPath if an explicit authorized rawToken is provided
  const rawToken = 'AuthorizedRawToken_12345678901234567890';
  const withToken = resolvePendingInvitationPresentation({
    ...invWithoutToken,
    rawToken,
  });
  assert.equal(withToken.hasAuthorizedToken, true);
  assert.equal(
    withToken.respondPath,
    `/team-invitations/respond?token=${encodeURIComponent(rawToken)}`,
  );
  assert.equal(withToken.instruction.includes(rawToken), false);
});

test('validateCreateTeamForm and submitCreateTeam handle validation, success with list refresh, and duplicate submission lock', async () => {
  // Invalid inputs caught cleanly
  assert.ok(validateCreateTeamForm({ name: '' }).name);
  assert.ok(validateCreateTeamForm({ name: 'A' }).name);
  assert.ok(validateCreateTeamForm({ name: 'Valid Team', slug: 'Bad Slug!' }).slug);
  assert.ok(
    validateCreateTeamForm({ name: 'Valid Team', timezone: 'Mars/Olympus' }).timezone,
  );
  assert.deepEqual(
    validateCreateTeamForm({
      name: 'Platform Core',
      slug: 'platform-core',
      timezone: 'Asia/Manila',
    }),
    {},
  );
  assert.deepEqual(
    buildCreateTeamPayload({
      name: '  Platform Core  ',
      slug: '',
      timezone: '   ',
    }),
    { name: 'Platform Core' },
  );

  // Duplicate submission guard + list refresh
  const lock = { current: false };
  let releaseCreate;
  let createCalls = 0;
  let refreshCalls = 0;
  let capturedPayload = null;

  const firstPromise = submitCreateTeam({
    formValues: { name: '  Platform Core ', slug: '', timezone: 'UTC' },
    inFlightLock: lock,
    createTeamFn: (payload) => {
      createCalls += 1;
      capturedPayload = payload;
      return new Promise((resolve) => {
        releaseCreate = resolve;
      });
    },
    listTeamsFn: async () => {
      refreshCalls += 1;
      return {
        ok: true,
        data: {
          teams: [
            {
              id: 77,
              name: 'Platform Core',
              slug: 'platform-core',
              ownerUserId: 1,
              timezone: 'UTC',
              status: 'active',
              membership: {
                id: 500,
                teamRole: 'team_member',
                status: 'active',
                isOwner: true,
                isTeamLeader: false,
              },
            },
          ],
        },
      };
    },
  });

  assert.equal(lock.current, true);
  const dup = await submitCreateTeam({
    formValues: { name: 'Platform Core', slug: '', timezone: 'UTC' },
    inFlightLock: lock,
    createTeamFn: async () => {
      throw new Error('Should not submit duplicate createTeam');
    },
    listTeamsFn: async () => ({ ok: true, data: { teams: [] } }),
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.ignoredDuplicate, true);

  releaseCreate({
    ok: true,
    data: {
      team: {
        id: 77,
        name: 'Platform Core',
        slug: 'platform-core',
        ownerUserId: 1,
        membership: {
          teamRole: 'team_member',
          isOwner: true,
          isTeamLeader: false,
        },
      },
    },
  });

  const res = await firstPromise;
  assert.equal(lock.current, false);
  assert.equal(createCalls, 1);
  assert.equal(refreshCalls, 1);
  assert.deepEqual(capturedPayload, { name: 'Platform Core', timezone: 'UTC' });
  assert.equal(res.ok, true);
  assert.equal(res.createdTeam.id, 77);
  assert.equal(res.refreshedTeams.length, 1);

  // Slug conflict 409 maps to slug field error
  const slugConflict = await submitCreateTeam({
    formValues: { name: 'Alpha', slug: 'alpha', timezone: 'UTC' },
    inFlightLock: lock,
    createTeamFn: async () => ({
      ok: false,
      status: 409,
      code: 'SLUG_TAKEN',
      message: 'Slug already taken.',
    }),
    listTeamsFn: async () => ({ ok: true, data: { teams: [] } }),
  });
  assert.equal(slugConflict.ok, false);
  assert.equal(slugConflict.fieldErrors.slug, 'Slug already taken.');
  assert.equal(slugConflict.error.code, 'SLUG_TAKEN');
});
