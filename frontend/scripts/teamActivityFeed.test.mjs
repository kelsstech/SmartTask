import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  canViewTeamActivity,
  TEAM_ROLES,
} from '../src/utils/teamPermissions.js';
import {
  ACTIVITY_CATEGORY_OPTIONS,
  ACTIVITY_PAGE_LIMIT,
  collectAvailableActorOptions,
  collectDiscoveredProjectOptions,
  extractSafeActivityMetadataChips,
  fetchTeamActivityPage,
  formatActivityTimestamp,
  formatActorDisplay,
  getActivityCategoryBadge,
  mergeUniqueActivities,
  resolveSafeTimezone,
  toFilterBoundaryIso,
  validateAndBuildActivityParams,
} from '../src/utils/teamActivityHelpers.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, '../src');

function readSrc(relativePath) {
  return fs.readFileSync(path.join(SRC_DIR, relativePath), 'utf8');
}

test('Stage 5 wiring: TeamDetailPage renders TeamActivityFeed and preserves Stage 4 boundary', () => {
  const detailSource = readSrc('pages/TeamDetailPage.jsx');
  const feedSource = readSrc('components/teams/TeamActivityFeed.jsx');

  // TeamDetailPage delegates to TeamActivityFeed without directly importing listTeamActivity
  assert.equal(detailSource.includes('listTeamActivity'), false);
  assert.match(detailSource, /import TeamActivityFeed from '\.\.\/components\/teams\/TeamActivityFeed\.jsx'/);
  assert.match(detailSource, /aria-selected=\{activeTab === 'activity'\}/);
  assert.match(detailSource, /<TeamActivityFeed[\s\S]*?key=\{team\.id\}/);

  // TeamActivityFeed uses Stage 1 listTeamActivity
  assert.match(feedSource, /import \{ listTeamActivity \} from '\.\.\/\.\.\/services\/teamService\.js'/);
  assert.match(feedSource, /listTeamActivityFn:\s*listTeamActivity/);
});

test('TeamActivityFeed UI handles loading, empty, error/retry, refresh, and scope notices cleanly', () => {
  const feedSource = readSrc('components/teams/TeamActivityFeed.jsx');

  // Loading, empty, error + retry states
  assert.match(feedSource, /loadStatus === 'loading'/);
  assert.match(feedSource, /loadStatus === 'error'/);
  assert.match(feedSource, /Retry/);
  assert.match(feedSource, /<EmptyState/);
  assert.match(feedSource, /<AuthAlert/);

  // Filter reset & refresh reset page 1 cleanly before fetching
  assert.match(feedSource, /setActivities\(\[\]\)/);
  assert.match(feedSource, /handleRefresh/);
  assert.match(feedSource, /handleClearFilters/);

  // Role-accurate visibility notices (Owner/Leader vs Member)
  assert.match(feedSource, /capabilities\?\.isOwner \|\| capabilities\?\.isTeamLeader/);
  assert.match(feedSource, /Team Owner \/ Team Leader visibility/);
  assert.match(feedSource, /Project visibility/);
});

test('No hardcoded events, tokens, or PII leakage exist in Stage 5 source files', () => {
  const feedSource = readSrc('components/teams/TeamActivityFeed.jsx');
  const helperSource = readSrc('utils/teamActivityHelpers.js');

  for (const src of [feedSource, helperSource]) {
    assert.equal(/\bfetch\s*\(/.test(src), false);
    assert.equal(src.includes('localStorage'), false);
    assert.equal(src.includes('sessionStorage'), false);
    assert.equal(src.includes('gmail'), false);
    assert.equal(/\bemail\b/.test(src), false);
    assert.equal(/\bpassword\b/.test(src), false);
  }
});

test('validateAndBuildActivityParams validates category, IDs, and date boundaries cleanly', () => {
  const empty = validateAndBuildActivityParams({});
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.params, { limit: ACTIVITY_PAGE_LIMIT });

  const full = validateAndBuildActivityParams({
    category: 'task',
    projectId: '14',
    actorUserId: '7',
    fromDate: '2026-06-01',
    toDate: '2026-06-15',
    limit: 50,
  });
  assert.equal(full.ok, true);
  assert.deepEqual(full.params, {
    limit: 50,
    category: 'task',
    projectId: 14,
    actorUserId: 7,
    from: '2026-06-01T00:00:00.000Z',
    to: '2026-06-15T23:59:59.999Z',
  });

  const invalid = validateAndBuildActivityParams({
    category: 'unknown_cat',
    projectId: '-3',
    actorUserId: 'abc',
    fromDate: '2026-06-20',
    toDate: '2026-06-10',
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.params, null);
  assert.ok(invalid.errors.category);
  assert.ok(invalid.errors.projectId);
  assert.ok(invalid.errors.actorUserId);
  assert.match(invalid.errors.fromDate, /before To date/);

  const badCalendar = toFilterBoundaryIso('2026-02-30', 'start');
  assert.equal(badCalendar.ok, false);
});

test('mergeUniqueActivities preserves order and deduplicates overlapping cursor pages', () => {
  const page1 = [
    { id: 'task_audit_log:10', summary: 'First' },
    { id: 'task_audit_log:9', summary: 'Second' },
  ];
  const page2 = [
    { id: 'task_audit_log:9', summary: 'Duplicate second' },
    { id: 'team_membership_event:4', summary: 'Third' },
    null,
    { summary: 'Missing ID' },
  ];

  const merged = mergeUniqueActivities(page1, page2);
  assert.deepEqual(
    merged.map((item) => item.id),
    ['task_audit_log:10', 'task_audit_log:9', 'team_membership_event:4'],
  );
  assert.equal(merged[1].summary, 'Second');
});

test('fetchTeamActivityPage handles cursor pagination and disables nextCursor when hasMore is false', async () => {
  const calls = [];
  const latestRequestRef = { current: 1 };
  const inFlightRef = { current: false };

  const mockList = async (teamId, query) => {
    calls.push({ teamId, query });
    if (!query.cursor) {
      return {
        ok: true,
        data: {
          activities: [{ id: 'a1' }],
          pagination: { limit: 25, hasMore: true, nextCursor: 'cur_2' },
        },
      };
    }
    return {
      ok: true,
      data: {
        activities: [{ id: 'a2' }],
        pagination: { limit: 25, hasMore: false, nextCursor: 'ignored_when_false' },
      },
    };
  };

  const page1 = await fetchTeamActivityPage({
    teamId: 10,
    params: { limit: 25, category: 'task' },
    cursor: null,
    requestId: 1,
    latestRequestRef,
    inFlightRef,
    listTeamActivityFn: mockList,
  });

  assert.equal(page1.ok, true);
  assert.equal(page1.pagination.hasMore, true);
  assert.equal(page1.pagination.nextCursor, 'cur_2');
  assert.equal(inFlightRef.current, false);

  const page2 = await fetchTeamActivityPage({
    teamId: 10,
    params: { limit: 25, category: 'task' },
    cursor: page1.pagination.nextCursor,
    requestId: 1,
    latestRequestRef,
    inFlightRef,
    listTeamActivityFn: mockList,
  });

  assert.equal(page2.ok, true);
  assert.equal(page2.pagination.hasMore, false);
  assert.equal(page2.pagination.nextCursor, null);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].query.cursor, 'cur_2');
});

test('fetchTeamActivityPage prevents duplicate concurrent Load More calls', async () => {
  let called = false;
  const inFlightRef = { current: true };
  const latestRequestRef = { current: 1 };

  const res = await fetchTeamActivityPage({
    teamId: 10,
    params: { limit: 25 },
    cursor: 'cur_2',
    requestId: 1,
    latestRequestRef,
    inFlightRef,
    listTeamActivityFn: async () => {
      called = true;
      return { ok: true, data: { activities: [] } };
    },
  });

  assert.equal(res.ok, false);
  assert.equal(res.ignoredDuplicate, true);
  assert.equal(called, false);
});

test('fetchTeamActivityPage drops stale responses when request ID advances during filter change', async () => {
  const latestRequestRef = { current: 1 };
  const inFlightRef = { current: false };

  const res = await fetchTeamActivityPage({
    teamId: 10,
    params: { limit: 25 },
    cursor: null,
    requestId: 1,
    latestRequestRef,
    inFlightRef,
    listTeamActivityFn: async () => {
      // Simulate user changing filter while request 1 was in flight
      latestRequestRef.current = 2;
      return { ok: true, data: { activities: [{ id: 'stale_1' }] } };
    },
  });

  assert.equal(res.ok, false);
  assert.equal(res.stale, true);
  assert.equal(inFlightRef.current, false);
});

test('fetchTeamActivityPage formats 401, 403, 404, and 409 TEAM_ARCHIVED errors accurately', async () => {
  const latestRequestRef = { current: 1 };

  const unauthorized = await fetchTeamActivityPage({
    teamId: 10,
    params: { limit: 25 },
    requestId: 1,
    latestRequestRef,
    inFlightRef: null,
    listTeamActivityFn: async () => ({
      ok: false,
      status: 401,
      error: { code: 'UNAUTHORIZED', message: 'Expired session' },
    }),
  });
  assert.equal(unauthorized.ok, false);
  assert.equal(unauthorized.error.requiresSessionRefresh, true);

  const forbidden = await fetchTeamActivityPage({
    teamId: 10,
    params: { limit: 25 },
    requestId: 1,
    latestRequestRef,
    inFlightRef: null,
    listTeamActivityFn: async () => ({
      ok: false,
      status: 403,
      error: { code: 'FORBIDDEN', message: 'Not a team member' },
    }),
  });
  assert.equal(forbidden.ok, false);
  assert.equal(forbidden.error.isForbidden, true);

  const archived = await fetchTeamActivityPage({
    teamId: 10,
    params: { limit: 25 },
    requestId: 1,
    latestRequestRef,
    inFlightRef: null,
    listTeamActivityFn: async () => ({
      ok: false,
      status: 409,
      error: { code: 'TEAM_ARCHIVED', message: 'Archived team' },
    }),
  });
  assert.equal(archived.ok, false);
  assert.equal(archived.error.isArchived, true);

  const notFound = await fetchTeamActivityPage({
    teamId: 10,
    params: { limit: 25 },
    requestId: 1,
    latestRequestRef,
    inFlightRef: null,
    listTeamActivityFn: async () => ({
      ok: false,
      status: 404,
      error: { code: 'TEAM_NOT_FOUND', message: 'Missing' },
    }),
  });
  assert.equal(notFound.ok, false);
  assert.equal(notFound.error.isNotFound, true);
});

test('collectAvailableActorOptions and collectDiscoveredProjectOptions derive only real data', () => {
  const members = [
    { userId: 2, username: 'leader_u', displayName: 'Team Lead' },
    { userId: 1, username: 'owner_u', displayName: 'Owner' },
  ];
  const activities = [
    {
      id: '1',
      actor: { userId: 5, username: 'former_u', displayName: 'Former Member' },
      scope: { scopeType: 'project', projectId: 22, projectName: 'Alpha API' },
    },
    {
      id: '2',
      actor: { userId: 2, username: 'leader_u', displayName: 'Team Lead' },
      scope: { scopeType: 'team', projectId: null, projectName: null },
    },
  ];

  const actors = collectAvailableActorOptions(members, activities);
  assert.deepEqual(
    actors.map((a) => a.userId),
    [5, 1, 2],
  );

  const projects = collectDiscoveredProjectOptions(activities);
  assert.deepEqual(projects, [
    { projectId: 22, label: 'Alpha API (#22)' },
  ]);
});

test('Formatting helpers render safe actor names, timestamps, category badges, and metadata chips', () => {
  assert.equal(formatActorDisplay(null), null);
  assert.equal(formatActorDisplay({ userId: 9, username: 'alice', displayName: 'Alice' }), 'Alice (@alice)');
  assert.equal(formatActorDisplay({ userId: 9, username: 'alice', displayName: null }), '@alice');

  assert.equal(resolveSafeTimezone('Asia/Manila'), 'Asia/Manila');
  assert.equal(resolveSafeTimezone('Not/A_Zone'), 'UTC');
  assert.equal(formatActivityTimestamp('', 'UTC'), 'Unknown time');
  assert.match(formatActivityTimestamp('2026-06-01T10:30:00.000Z', 'UTC'), /UTC/);

  assert.equal(getActivityCategoryBadge('team_membership').variant, 'blue');
  assert.equal(getActivityCategoryBadge('project_membership').variant, 'green');
  assert.equal(getActivityCategoryBadge('delegation').variant, 'amber');
  assert.equal(getActivityCategoryBadge('task').variant, 'neutral');

  assert.equal(ACTIVITY_CATEGORY_OPTIONS.length, 5);

  const chips = extractSafeActivityMetadataChips({
    scope: { scopeType: 'project', projectName: 'Portal' },
    metadata: {
      changedFields: ['title', 'dueAt'],
      priority: 'high',
      workflowStatus: 'in_progress',
      progressPercent: 60,
      reason: 'Scope change',
      internalToken: 'should_never_render',
    },
  });
  assert.deepEqual(chips, [
    'Project: Portal',
    'Updated: title, dueAt',
    'Priority: high',
    'Status: in_progress',
    'Progress: 60%',
    'Reason: Scope change',
  ]);
});

test('canViewTeamActivity preserves active member vs archived vs removed rules', () => {
  const activeMemberTeam = {
    id: 10,
    status: 'active',
    membership: { status: 'active', teamRole: TEAM_ROLES.MEMBER, isOwner: false, isTeamLeader: false },
  };
  const archivedTeam = { ...activeMemberTeam, status: 'archived' };
  const removedMemberTeam = {
    id: 10,
    status: 'active',
    membership: { status: 'removed', teamRole: TEAM_ROLES.MEMBER, isOwner: false, isTeamLeader: false },
  };

  assert.equal(canViewTeamActivity(activeMemberTeam), true);
  assert.equal(canViewTeamActivity(archivedTeam), false);
  assert.equal(canViewTeamActivity(removedMemberTeam), false);
});
