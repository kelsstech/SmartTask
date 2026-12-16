import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  canAppointInitialTeamLeader,
  canArchiveTeam,
  canChangeTeamMemberRole,
  canLeaveTeam,
  canManageTeamInvitations,
  canRemoveTeamMember,
  canUpdateTeamSettings,
  getTeamRoleSummary,
  TEAM_ROLES,
} from '../src/utils/teamPermissions.js';
import {
  INVITATION_FILTER_OPTIONS,
  loadTeamDetailData,
  parseRouteTeamId,
  submitAppointInitialLeader,
  submitArchiveTeamAction,
  submitChangeMemberRole,
  submitIssueInvitationAction,
  submitLeaveTeamAction,
  submitRemoveMember,
  submitRevokeInvitationAction,
  submitTeamSettingsUpdate,
  validateIssueInvitationForm,
  validateTeamSettingsForm,
} from '../src/utils/teamDetailHelpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '../src');

function readSrc(relativePath) {
  return fs.readFileSync(path.join(SRC_DIR, relativePath), 'utf8');
}

const SAMPLE_OWNER_TEAM = {
  id: 10,
  name: 'Core Team',
  slug: 'core-team',
  ownerUserId: 1,
  timezone: 'UTC',
  status: 'active',
  membership: {
    id: 101,
    userId: 1,
    teamRole: TEAM_ROLES.MEMBER,
    status: 'active',
    isOwner: true,
    isTeamLeader: false,
  },
};

const SAMPLE_LEADER_TEAM = {
  ...SAMPLE_OWNER_TEAM,
  membership: {
    id: 102,
    userId: 2,
    teamRole: TEAM_ROLES.LEADER,
    status: 'active',
    isOwner: false,
    isTeamLeader: true,
  },
};

const SAMPLE_MEMBER_TEAM = {
  ...SAMPLE_OWNER_TEAM,
  membership: {
    id: 103,
    userId: 3,
    teamRole: TEAM_ROLES.MEMBER,
    status: 'active',
    isOwner: false,
    isTeamLeader: false,
  },
};

const MEMBERS_WITH_ONE_LEADER = [
  { membershipId: 101, userId: 1, username: 'owner_u', displayName: 'Owner', teamRole: TEAM_ROLES.MEMBER, status: 'active', isOwner: true, isTeamLeader: false },
  { membershipId: 102, userId: 2, username: 'leader_u', displayName: 'Leader', teamRole: TEAM_ROLES.LEADER, status: 'active', isOwner: false, isTeamLeader: true },
  { membershipId: 103, userId: 3, username: 'member_u', displayName: 'Member', teamRole: TEAM_ROLES.MEMBER, status: 'active', isOwner: false, isTeamLeader: false },
];

test('TeamDetailPage is wired at /teams/:teamId without Activity Feed, fixture data, or token leakage', () => {
  const appSource = readSrc('App.jsx');
  const detailSource = readSrc('pages/TeamDetailPage.jsx');

  assert.match(appSource, /lazy\(\(\)\s*=>\s*import\(['"]\.\/pages\/TeamDetailPage\.jsx['"]\)\)/);
  assert.match(appSource, /<Route\s+path="teams\/:teamId"[\s\S]*?<TeamDetailPage\s*\/>/);

  // Stage 4 boundary: no Activity Feed UI, no fake accept/decline, no direct fetch or token logging
  assert.equal(detailSource.includes('listTeamActivity'), false);
  assert.equal(detailSource.includes('acceptTeamInvitation'), false);
  assert.equal(detailSource.includes('declineTeamInvitation'), false);
  assert.equal(detailSource.includes('/team-invitations/respond'), false);
  assert.equal(detailSource.includes('illustrative'), false);
  assert.equal(/\bfetch\s*\(/.test(detailSource), false);
  assert.equal(/console\.(log|info|debug|warn|error)/.test(detailSource), false);
});

test('loadTeamDetailData validates route ID, handles access errors without exposing data, and gates invitation loading by role', async () => {
  assert.equal(parseRouteTeamId('10'), 10);
  assert.equal(parseRouteTeamId('abc'), null);
  assert.equal(parseRouteTeamId('0'), null);

  const invalidIdRes = await loadTeamDetailData({
    teamId: 'not-an-id',
    getTeamFn: async () => {
      throw new Error('Should not fetch invalid ID');
    },
    listTeamMembersFn: async () => ({ ok: true }),
    listTeamInvitationsFn: async () => ({ ok: true }),
  });
  assert.equal(invalidIdRes.ok, false);
  assert.equal(invalidIdRes.error.status, 404);

  // Access denied 403 -> no team/member/invitation data returned
  const forbiddenRes = await loadTeamDetailData({
    teamId: '10',
    getTeamFn: async () => ({
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Active team membership is required.',
    }),
    listTeamMembersFn: async () => ({
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      message: 'Active team membership is required.',
    }),
    listTeamInvitationsFn: async () => {
      throw new Error('Should not query invitations on denied team');
    },
  });
  assert.equal(forbiddenRes.ok, false);
  assert.equal(forbiddenRes.error.status, 403);
  assert.equal(forbiddenRes.team, undefined);

  // Ordinary member skips listTeamInvitationsFn cleanly
  let invCalledForMember = false;
  const memberRes = await loadTeamDetailData({
    teamId: '10',
    getTeamFn: async () => ({ ok: true, data: { team: SAMPLE_MEMBER_TEAM } }),
    listTeamMembersFn: async () => ({ ok: true, data: { members: MEMBERS_WITH_ONE_LEADER } }),
    listTeamInvitationsFn: async () => {
      invCalledForMember = true;
      return { ok: true, data: { invitations: [] } };
    },
    currentUserId: 3,
  });
  assert.equal(memberRes.ok, true);
  assert.equal(invCalledForMember, false);

  // Owner or Leader loads invitations cleanly
  let capturedFilter = null;
  const ownerRes = await loadTeamDetailData({
    teamId: '10',
    getTeamFn: async () => ({ ok: true, data: { team: SAMPLE_OWNER_TEAM } }),
    listTeamMembersFn: async () => ({ ok: true, data: { members: MEMBERS_WITH_ONE_LEADER } }),
    listTeamInvitationsFn: async (_id, opts) => {
      capturedFilter = opts;
      return {
        ok: true,
        data: {
          invitations: [
            { id: 701, inviteeEmail: 'new@example.test', proposedRole: 'team_member', status: 'pending' },
          ],
        },
      };
    },
    currentUserId: 1,
  });
  assert.equal(ownerRes.ok, true);
  assert.deepEqual(capturedFilter, { status: 'all' });
  assert.equal(ownerRes.invitations.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(ownerRes.invitations[0], 'token'), false);
});

test('Governance role distinction, owner-only settings/archive/initial-leader, and leader-only role/removal protections', async () => {
  const zeroLeaderMembers = [MEMBERS_WITH_ONE_LEADER[0], MEMBERS_WITH_ONE_LEADER[2]];

  assert.equal(getTeamRoleSummary(SAMPLE_OWNER_TEAM, 1).primaryLabel, 'Team Owner · Team Member');
  assert.equal(getTeamRoleSummary(SAMPLE_LEADER_TEAM, 2).primaryLabel, 'Team Leader');
  assert.equal(getTeamRoleSummary(SAMPLE_MEMBER_TEAM, 3).primaryLabel, 'Team Member');

  assert.equal(canUpdateTeamSettings(SAMPLE_OWNER_TEAM, 1), true);
  assert.equal(canArchiveTeam(SAMPLE_OWNER_TEAM, 1), true);
  assert.equal(canAppointInitialTeamLeader(SAMPLE_OWNER_TEAM, { members: zeroLeaderMembers, currentUserId: 1 }), true);
  assert.equal(canManageTeamInvitations(SAMPLE_OWNER_TEAM, 1), true);
  assert.equal(canChangeTeamMemberRole(SAMPLE_OWNER_TEAM, MEMBERS_WITH_ONE_LEADER[2], { members: zeroLeaderMembers, currentUserId: 1 }), false);
  assert.equal(canRemoveTeamMember(SAMPLE_OWNER_TEAM, MEMBERS_WITH_ONE_LEADER[2], { members: zeroLeaderMembers, currentUserId: 1 }), false);

  assert.equal(canUpdateTeamSettings(SAMPLE_LEADER_TEAM, 2), false);
  assert.equal(canArchiveTeam(SAMPLE_LEADER_TEAM, 2), false);
  assert.equal(canManageTeamInvitations(SAMPLE_LEADER_TEAM, 2), true);
  assert.equal(canChangeTeamMemberRole(SAMPLE_LEADER_TEAM, MEMBERS_WITH_ONE_LEADER[2], { members: MEMBERS_WITH_ONE_LEADER, currentUserId: 2 }), true);
  assert.equal(canChangeTeamMemberRole(SAMPLE_LEADER_TEAM, MEMBERS_WITH_ONE_LEADER[0], { members: MEMBERS_WITH_ONE_LEADER, currentUserId: 2 }), false);
  assert.equal(canRemoveTeamMember(SAMPLE_LEADER_TEAM, MEMBERS_WITH_ONE_LEADER[0], { members: MEMBERS_WITH_ONE_LEADER, currentUserId: 2 }), false);
  assert.equal(canLeaveTeam(SAMPLE_LEADER_TEAM, { members: MEMBERS_WITH_ONE_LEADER, currentUserId: 2 }), false);
  assert.equal(canLeaveTeam(SAMPLE_MEMBER_TEAM, { members: MEMBERS_WITH_ONE_LEADER, currentUserId: 3 }), true);

  // Self-appointment as initial Team Leader blocked before calling backend
  const lock = { current: false };
  let appointCalled = false;
  const selfAppoint = await submitAppointInitialLeader({
    teamId: 10,
    ownerUserId: 1,
    targetUserId: '1',
    inFlightLock: lock,
    appointInitialTeamLeaderFn: async () => {
      appointCalled = true;
      return { ok: true };
    },
  });
  assert.equal(appointCalled, false);
  assert.equal(selfAppoint.ok, false);
  assert.match(selfAppoint.validationError, /cannot appoint themselves/i);
});

test('Settings update, archive blockers, role change, handover-blocked member removal, and leave errors preserve backend contracts and prevent duplicates', async () => {
  const lock = { current: false };

  // Settings validation rejects empty name or bad timezone and sends only name/timezone
  assert.ok(validateTeamSettingsForm({ name: 'X', timezone: 'UTC' }).name);
  assert.ok(validateTeamSettingsForm({ name: 'Core', timezone: 'Invalid/Zone' }).timezone);

  let releaseSettings;
  let settingsCalls = 0;
  let capturedSettingsPayload = null;
  const p1 = submitTeamSettingsUpdate({
    teamId: 10,
    formValues: { name: '  Core Updated  ', timezone: 'Asia/Manila' },
    inFlightLock: lock,
    updateTeamFn: (_id, payload) => {
      settingsCalls += 1;
      capturedSettingsPayload = payload;
      return new Promise((resolve) => {
        releaseSettings = resolve;
      });
    },
  });
  const dup = await submitTeamSettingsUpdate({
    teamId: 10,
    formValues: { name: 'Core Updated', timezone: 'Asia/Manila' },
    inFlightLock: lock,
    updateTeamFn: async () => ({ ok: true }),
  });
  assert.equal(dup.ignoredDuplicate, true);
  releaseSettings({ ok: true, data: { team: { ...SAMPLE_OWNER_TEAM, name: 'Core Updated', timezone: 'Asia/Manila' } } });
  const settingsRes = await p1;
  assert.equal(settingsCalls, 1);
  assert.deepEqual(capturedSettingsPayload, { name: 'Core Updated', timezone: 'Asia/Manila' });
  assert.equal(Object.prototype.hasOwnProperty.call(capturedSettingsPayload, 'slug'), false);
  assert.equal(settingsRes.ok, true);

  // Archive blockers explained clearly
  for (const [code, regex] of [
    ['TEAM_HAS_PENDING_REQUESTS', /pending task requests/i],
    ['TEAM_HAS_PENDING_OWNERSHIP_TRANSFER', /pending ownership transfer/i],
  ]) {
    const archiveBlocked = await submitArchiveTeamAction({
      teamId: 10,
      inFlightLock: lock,
      archiveTeamFn: async () => ({ ok: false, status: 409, code, message: 'Blocked.' }),
    });
    assert.equal(archiveBlocked.ok, false);
    assert.equal(archiveBlocked.error.code, code);
    assert.match(archiveBlocked.error.message, regex);
  }

  // Handover blockers on member removal preserve backend error code & do not auto-retry
  for (const code of ['PROJECT_LEADER_REPLACEMENT_REQUIRED', 'TASK_HANDOVER_REQUIRED']) {
    let calls = 0;
    const remRes = await submitRemoveMember({
      teamId: 10,
      userId: 3,
      reason: 'Reorg',
      inFlightLock: lock,
      removeTeamMemberFn: async () => {
        calls += 1;
        return { ok: false, status: 409, code, message: `Backend requires handover (${code}).` };
      },
    });
    assert.equal(calls, 1);
    assert.equal(remRes.ok, false);
    assert.equal(remRes.handoverBlocked.code, code);
    assert.match(remRes.handoverBlocked.backendMessage, new RegExp(code));
  }

  // Leave team restriction preserves backend 409 code
  const leaveBlocked = await submitLeaveTeamAction({
    teamId: 10,
    inFlightLock: lock,
    leaveTeamFn: async () => ({
      ok: false,
      status: 409,
      code: 'HANDOVER_REQUIRED',
      message: 'Handover required before leaving.',
    }),
  });
  assert.equal(leaveBlocked.ok, false);
  assert.equal(leaveBlocked.error.code, 'HANDOVER_REQUIRED');

  // Role change preserves LAST_TEAM_LEADER
  const roleRes = await submitChangeMemberRole({
    teamId: 10,
    userId: 2,
    teamRole: 'team_member',
    inFlightLock: lock,
    changeTeamMemberRoleFn: async () => ({
      ok: false,
      status: 409,
      code: 'LAST_TEAM_LEADER',
      message: 'Cannot demote last leader.',
    }),
  });
  assert.equal(roleRes.ok, false);
  assert.equal(roleRes.error.code, 'LAST_TEAM_LEADER');
});

test('Invitation issue and revoke pass proposedRole and support All/status filters without exposing tokens', async () => {
  assert.equal(INVITATION_FILTER_OPTIONS[0].value, 'all');
  assert.deepEqual(
    INVITATION_FILTER_OPTIONS.map((o) => o.value),
    ['all', 'pending', 'accepted', 'declined', 'revoked', 'expired'],
  );

  assert.ok(validateIssueInvitationForm({ email: 'bad', proposedRole: 'team_member' }).email);
  assert.ok(validateIssueInvitationForm({ email: 'a@b.test', proposedRole: 'owner' }).proposedRole);

  const lock = { current: false };
  let capturedIssuePayload = null;
  const issueRes = await submitIssueInvitationAction({
    teamId: 10,
    formValues: { email: '  teammate@example.test ', proposedRole: 'team_leader' },
    inFlightLock: lock,
    issueTeamInvitationFn: async (_id, payload) => {
      capturedIssuePayload = payload;
      return { ok: true, data: { invitation: { id: 88, proposedRole: 'team_leader', status: 'pending' } } };
    },
  });
  assert.equal(issueRes.ok, true);
  assert.deepEqual(capturedIssuePayload, {
    email: 'teammate@example.test',
    proposedRole: 'team_leader',
  });
  assert.equal(Object.prototype.hasOwnProperty.call(capturedIssuePayload, 'role'), false);

  let revokedId = null;
  const revokeRes = await submitRevokeInvitationAction({
    teamId: 10,
    invitationId: 88,
    inFlightLock: lock,
    revokeTeamInvitationFn: async (_tid, iid) => {
      revokedId = iid;
      return { ok: true, data: { invitation: { id: 88, status: 'revoked' } } };
    },
  });
  assert.equal(revokeRes.ok, true);
  assert.equal(revokedId, 88);
});

test('Stage 6 A1: actionBanner announces results after reloadDetail, avoids duplicate live+focus output, and uses role="alert" on conflicts/errors', () => {
  const detailSource = readSrc('pages/TeamDetailPage.jsx');

  // reloadDetail returns stale marker or load result so callers can announce post-reload
  assert.match(detailSource, /return\s*\{\s*ok:\s*false,\s*stale:\s*true\s*\}/);
  assert.match(detailSource, /applyLoadedData\(res,\s*targetKey\);\s*return res;/);

  // Handlers that invoke reloadDetail must await reloadDetail() BEFORE setting success actionBanner
  for (const fnName of [
    'handleAppointInitialLeader',
    'handleToggleMemberRole',
    'handleConfirmRemoveMember',
  ]) {
    const fnMatch = new RegExp(
      `const ${fnName}[\\s\\S]*?const reloadRes = await reloadDetail\\(\\);[\\s\\S]*?if \\(reloadRes\\?\\.ok\\)[\\s\\S]*?setActionBanner\\(`,
    );
    assert.match(detailSource, fnMatch, `Expected ${fnName} to set success banner only after reloadDetail() completes`);
  }

  // Action banner uses explicit polite/assertive roles and suppresses duplicate live role when focusing banner
  assert.match(detailSource, /role=\{actionBanner\.focusOnShow \? 'group' : actionBanner\.role\}/);
  assert.match(detailSource, /scrollIntoView\?\.\(\{\s*block:\s*'nearest'\s*\}\)/);
  assert.match(detailSource, /title=\{`Removal Blocked \(\$\{removalHandoverBlock\.code\}\)`\}[\s\S]*?role="alert"|role="alert"[\s\S]*?title=\{`Removal Blocked \(\$\{removalHandoverBlock\.code\}\)`\}/);
  assert.match(detailSource, /title:\s*'Role Change Blocked'[\s\S]*?role:\s*'alert'|role:\s*'alert'[\s\S]*?title:\s*'Role Change Blocked'/);
  assert.match(detailSource, /title:\s*'Cannot Archive Team'[\s\S]*?role:\s*'alert'|role:\s*'alert'[\s\S]*?title:\s*'Cannot Archive Team'/);
});
