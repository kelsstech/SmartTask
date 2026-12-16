/*
 * Illustrative local preview fixtures for SmartTask Projects v1.0 (Stage 2).
 *
 * IMPORTANT: All teams, memberships, delegations, projects, and assignments
 * below are static local UI preview data only. They do NOT represent live
 * MySQL records, production users, or server-side authorization.
 *
 * Reuses existing task and persona baselines from illustrativeTasksData.js and
 * taskPermissions.js without duplicating task arrays or renaming existing IDs.
 */

import {
  ILLUSTRATIVE_ASSIGNEE_POOL,
  ILLUSTRATIVE_PROJECT_CATALOG,
  ILLUSTRATIVE_TEAM_TASKS,
} from './illustrativeTasksData.js';
import { PREVIEW_ROLES } from './taskPermissions.js';

export const ILLUSTRATIVE_TEAMS = [
  {
    id: 'team-core',
    name: 'Product Delivery Team',
    slug: 'product-delivery-team',
    ownerUserId: 'u-tl-rivera',
    timezone: 'Asia/Manila',
    status: 'active',
    createdBy: 'u-tl-rivera',
    createdAt: '2026-11-01T08:00:00Z',
  },
  {
    // Unrelated external team fixture to verify strict tenant/team isolation.
    id: 'team-other',
    name: 'External Operations Team',
    slug: 'external-operations-team',
    ownerUserId: 'u-other',
    timezone: 'UTC',
    status: 'active',
    createdBy: 'u-other',
    createdAt: '2026-11-02T08:00:00Z',
  },
];

const EXTRA_CATALOG_USERS = [
  {
    userId: 'u-tm-bautista',
    displayName: 'N. Bautista',
    roleLabel: 'Team Member',
    accountRole: 'standard_user',
    personaId: null,
  },
  {
    userId: 'u-other',
    displayName: 'R. Gomez',
    roleLabel: 'Team Leader (External)',
    accountRole: 'standard_user',
    personaId: null,
  },
];

const ROLE_BY_USER_ID = Object.fromEntries(
  PREVIEW_ROLES.map((persona) => [persona.userId, persona]),
);

const ASSIGNEE_BY_USER_ID = Object.fromEntries(
  ILLUSTRATIVE_ASSIGNEE_POOL.map((member) => [member.userId, member]),
);

export const ILLUSTRATIVE_USERS_CATALOG = [
  ...PREVIEW_ROLES.map((persona) => ({
    userId: persona.userId,
    displayName: persona.displayName,
    roleLabel: ASSIGNEE_BY_USER_ID[persona.userId]?.roleLabel || persona.label,
    accountRole: 'standard_user',
    personaId: persona.id,
  })),
  ...EXTRA_CATALOG_USERS.filter((user) => !ROLE_BY_USER_ID[user.userId]),
];

export const ILLUSTRATIVE_TEAM_MEMBERSHIPS = [
  {
    id: 'tm-rivera',
    teamId: 'team-core',
    userId: 'u-tl-rivera',
    teamRole: 'team_leader',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-01T08:00:00Z',
    removedAt: null,
    removedBy: null,
  },
  {
    id: 'tm-santos',
    teamId: 'team-core',
    userId: 'u-tm-santos',
    teamRole: 'team_member',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-01T08:15:00Z',
    removedAt: null,
    removedBy: null,
  },
  {
    id: 'tm-patel',
    teamId: 'team-core',
    userId: 'u-pm-patel',
    teamRole: 'team_member',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-01T08:20:00Z',
    removedAt: null,
    removedBy: null,
  },
  {
    id: 'tm-chen',
    teamId: 'team-core',
    userId: 'u-pl-chen',
    teamRole: 'team_member',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-01T08:25:00Z',
    removedAt: null,
    removedBy: null,
  },
  {
    id: 'tm-reyes',
    teamId: 'team-core',
    userId: 'u-cl-reyes',
    teamRole: 'team_member',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-01T08:30:00Z',
    removedAt: null,
    removedBy: null,
  },
  {
    // Active team member available for project onboarding / leader appointment tests.
    id: 'tm-bautista',
    teamId: 'team-core',
    userId: 'u-tm-bautista',
    teamRole: 'team_member',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-03T09:00:00Z',
    removedAt: null,
    removedBy: null,
  },
  {
    id: 'tm-other',
    teamId: 'team-other',
    userId: 'u-other',
    teamRole: 'team_leader',
    status: 'active',
    addedBy: 'u-other',
    joinedAt: '2026-11-02T08:00:00Z',
    removedAt: null,
    removedBy: null,
  },
];

export const ILLUSTRATIVE_CO_LEADER_DELEGATIONS = [
  {
    id: 'del-reyes-workload',
    teamMembershipId: 'tm-reyes',
    teamId: 'team-core',
    userId: 'u-cl-reyes',
    category: 'workload_redistribution',
    status: 'active',
    grantedBy: 'u-tl-rivera',
    grantedAt: '2026-11-10T08:00:00Z',
    revokedBy: null,
    revokedAt: null,
    revokeReason: null,
  },
];

const PROJECT_DETAILS_BY_ID = {
  'proj-core': {
    description:
      'Authentication API contracts, session cookies, and core workspace infrastructure.',
    timezone: null, // Inherits Asia/Manila from team-core
    status: 'active',
    createdBy: 'u-tl-rivera',
    createdAt: '2026-11-02T09:00:00Z',
    updatedAt: '2026-11-27T09:00:00Z',
    archivedAt: null,
  },
  'proj-data': {
    description:
      'MySQL 8 relational schema design, Knex migration safety, and test seed fixtures.',
    timezone: 'UTC', // Explicit IANA timezone override
    status: 'active',
    createdBy: 'u-tl-rivera',
    createdAt: '2026-11-03T10:00:00Z',
    updatedAt: '2026-11-27T10:30:00Z',
    archivedAt: null,
  },
  'proj-collab': {
    description:
      'Real-time Socket.IO room authorization and privacy notice standardization.',
    timezone: null, // Inherits Asia/Manila from team-core
    status: 'active',
    createdBy: 'u-tl-rivera',
    createdAt: '2026-11-04T11:00:00Z',
    updatedAt: '2026-11-27T08:00:00Z',
    archivedAt: null,
  },
};

export const ILLUSTRATIVE_PROJECTS = [
  ...ILLUSTRATIVE_PROJECT_CATALOG.map((catalogItem) => {
    const details = PROJECT_DETAILS_BY_ID[catalogItem.id] || {};
    return {
      id: catalogItem.id,
      teamId: catalogItem.teamId,
      name: catalogItem.name,
      description: details.description || '',
      timezone: details.timezone ?? null,
      status: details.status || 'active',
      createdBy: details.createdBy || 'u-tl-rivera',
      createdAt: details.createdAt || '2026-11-02T09:00:00Z',
      updatedAt: details.updatedAt || '2026-11-27T09:00:00Z',
      archivedAt: details.archivedAt || null,
    };
  }),
  {
    // Archived fixture for read-only lifecycle & task-creation exclusion checks.
    id: 'proj-legacy',
    teamId: 'team-core',
    name: 'Legacy Auth Archive',
    description:
      'Retired authentication prototype preserved for historical reference only.',
    timezone: null,
    status: 'archived',
    createdBy: 'u-tl-rivera',
    createdAt: '2026-10-12T08:00:00Z',
    updatedAt: '2026-11-15T10:00:00Z',
    archivedAt: '2026-11-15T10:00:00Z',
  },
  {
    // Isolated external project — must never appear to team-core personas.
    id: 'proj-external',
    teamId: 'team-other',
    name: 'External Ops',
    description: 'Confidential external team project.',
    timezone: 'UTC',
    status: 'active',
    createdBy: 'u-other',
    createdAt: '2026-11-02T09:00:00Z',
    updatedAt: '2026-11-27T06:00:00Z',
    archivedAt: null,
  },
];

export const ILLUSTRATIVE_PROJECT_MEMBERSHIPS = [
  // proj-core (0 initial project_leader — demonstrates optional Project Leader)
  {
    id: 'pm-core-rivera',
    projectId: 'proj-core',
    teamId: 'team-core',
    teamMembershipId: 'tm-rivera',
    userId: 'u-tl-rivera',
    projectRole: 'project_member',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-02T09:00:00Z',
    removedAt: null,
    removedBy: null,
    removalReason: null,
  },
  {
    id: 'pm-core-santos',
    projectId: 'proj-core',
    teamId: 'team-core',
    teamMembershipId: 'tm-santos',
    userId: 'u-tm-santos',
    projectRole: 'project_member',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-02T09:10:00Z',
    removedAt: null,
    removedBy: null,
    removalReason: null,
  },
  {
    id: 'pm-core-reyes',
    projectId: 'proj-core',
    teamId: 'team-core',
    teamMembershipId: 'tm-reyes',
    userId: 'u-cl-reyes',
    projectRole: 'project_member',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-02T09:15:00Z',
    removedAt: null,
    removedBy: null,
    removalReason: null,
  },

  // proj-data (1 active project_leader: u-pl-chen)
  {
    id: 'pm-data-rivera',
    projectId: 'proj-data',
    teamId: 'team-core',
    teamMembershipId: 'tm-rivera',
    userId: 'u-tl-rivera',
    projectRole: 'project_member',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-03T10:00:00Z',
    removedAt: null,
    removedBy: null,
    removalReason: null,
  },
  {
    id: 'pm-data-chen',
    projectId: 'proj-data',
    teamId: 'team-core',
    teamMembershipId: 'tm-chen',
    userId: 'u-pl-chen',
    projectRole: 'project_leader',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-03T10:05:00Z',
    removedAt: null,
    removedBy: null,
    removalReason: null,
  },
  {
    id: 'pm-data-patel',
    projectId: 'proj-data',
    teamId: 'team-core',
    teamMembershipId: 'tm-patel',
    userId: 'u-pm-patel',
    projectRole: 'project_member',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-03T10:10:00Z',
    removedAt: null,
    removedBy: null,
    removalReason: null,
  },

  // proj-collab (1 active project_leader: u-pl-chen)
  {
    id: 'pm-collab-rivera',
    projectId: 'proj-collab',
    teamId: 'team-core',
    teamMembershipId: 'tm-rivera',
    userId: 'u-tl-rivera',
    projectRole: 'project_member',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-04T11:00:00Z',
    removedAt: null,
    removedBy: null,
    removalReason: null,
  },
  {
    id: 'pm-collab-chen',
    projectId: 'proj-collab',
    teamId: 'team-core',
    teamMembershipId: 'tm-chen',
    userId: 'u-pl-chen',
    projectRole: 'project_leader',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-11-04T11:05:00Z',
    removedAt: null,
    removedBy: null,
    removalReason: null,
  },
  {
    id: 'pm-collab-santos',
    projectId: 'proj-collab',
    teamId: 'team-core',
    teamMembershipId: 'tm-santos',
    userId: 'u-tm-santos',
    projectRole: 'project_member',
    status: 'active',
    addedBy: 'u-pl-chen',
    joinedAt: '2026-11-04T11:10:00Z',
    removedAt: null,
    removedBy: null,
    removalReason: null,
  },
  {
    id: 'pm-collab-reyes',
    projectId: 'proj-collab',
    teamId: 'team-core',
    teamMembershipId: 'tm-reyes',
    userId: 'u-cl-reyes',
    projectRole: 'project_member',
    status: 'active',
    addedBy: 'u-pl-chen',
    joinedAt: '2026-11-04T11:15:00Z',
    removedAt: null,
    removedBy: null,
    removalReason: null,
  },

  // proj-legacy (archived project with preserved historical removed membership)
  {
    id: 'pm-legacy-rivera',
    projectId: 'proj-legacy',
    teamId: 'team-core',
    teamMembershipId: 'tm-rivera',
    userId: 'u-tl-rivera',
    projectRole: 'project_member',
    status: 'active',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-10-12T08:00:00Z',
    removedAt: null,
    removedBy: null,
    removalReason: null,
  },
  {
    id: 'pm-legacy-patel',
    projectId: 'proj-legacy',
    teamId: 'team-core',
    teamMembershipId: 'tm-patel',
    userId: 'u-pm-patel',
    projectRole: 'project_member',
    status: 'removed',
    addedBy: 'u-tl-rivera',
    joinedAt: '2026-10-12T08:10:00Z',
    removedAt: '2026-11-10T14:00:00Z',
    removedBy: 'u-tl-rivera',
    removalReason: 'Reallocated to Data Layer project before archival',
  },

  // proj-external (team-other isolation)
  {
    id: 'pm-external-other',
    projectId: 'proj-external',
    teamId: 'team-other',
    teamMembershipId: 'tm-other',
    userId: 'u-other',
    projectRole: 'project_leader',
    status: 'active',
    addedBy: 'u-other',
    joinedAt: '2026-11-02T09:00:00Z',
    removedAt: null,
    removedBy: null,
    removalReason: null,
  },
];

export const ILLUSTRATIVE_PROJECT_MEMBERSHIP_EVENTS = [
  ...ILLUSTRATIVE_PROJECT_MEMBERSHIPS.map((membership, index) => ({
    id: `pme-${index + 1}`,
    projectMembershipId: membership.id,
    projectId: membership.projectId,
    teamId: membership.teamId,
    userId: membership.userId,
    eventType: 'added',
    previousRole: null,
    newRole: membership.projectRole,
    previousStatus: null,
    newStatus: 'active',
    actorUserId: membership.addedBy,
    reason: null,
    createdAt: membership.joinedAt,
  })),
  {
    id: `pme-${ILLUSTRATIVE_PROJECT_MEMBERSHIPS.length + 1}`,
    projectMembershipId: 'pm-legacy-patel',
    projectId: 'proj-legacy',
    teamId: 'team-core',
    userId: 'u-pm-patel',
    eventType: 'removed',
    previousRole: 'project_member',
    newRole: 'project_member',
    previousStatus: 'active',
    newStatus: 'removed',
    actorUserId: 'u-tl-rivera',
    reason: 'Reallocated to Data Layer project before archival',
    createdAt: '2026-11-10T14:00:00Z',
  },
];

export const ILLUSTRATIVE_ADDITIONAL_PROJECT_REQUESTS = [
  {
    // Sample pending task_reassignment request on proj-collab for Co-Leader
    // (workload_redistribution delegation) & Team Leader visibility testing.
    id: 'REQ-307',
    requestType: 'task_reassignment',
    status: 'pending',
    teamId: 'team-core',
    projectId: 'proj-collab',
    scopeLabel: 'Team Collaboration (Project)',
    taskId: 'TSK-121',
    taskTitle: 'Standardize project chat privacy notice copy',
    requesterId: 'u-tm-santos',
    requesterName: 'M. Santos',
    proposedPriority: null,
    proposedDueDate: null,
    proposedAssigneeId: 'u-cl-reyes',
    proposedAssigneeName: 'J. Reyes',
    summary:
      'Requesting reassignment to J. Reyes due to overlapping authentication API contract work.',
    requesterReason:
      'Need to focus on TSK-104 API contract revisions while keeping Team Collaboration banner copy on schedule.',
    submittedAt: '2026-11-27T11:30:00Z',
  },
];

export function createInitialTaskAssignments(
  collaborativeTasks = ILLUSTRATIVE_TEAM_TASKS,
) {
  return collaborativeTasks.map((task, index) => ({
    id: `ta-init-${index + 1}`,
    taskId: task.id,
    taskScopeType: task.scopeType,
    assigneeUserId: task.assigneeId,
    assignedBy: task.ownerId || 'u-tl-rivera',
    isCurrent: 1,
    assignmentReason: 'initial_assignment',
    assignedAt: task.updatedAt || '2026-11-27T08:00:00Z',
    unassignedAt: null,
    unassignedBy: null,
  }));
}

export function cloneInitialProjectsState() {
  return {
    teams: ILLUSTRATIVE_TEAMS.map((team) => ({ ...team })),
    usersCatalog: ILLUSTRATIVE_USERS_CATALOG.map((user) => ({ ...user })),
    teamMemberships: ILLUSTRATIVE_TEAM_MEMBERSHIPS.map((tm) => ({ ...tm })),
    coLeaderDelegations: ILLUSTRATIVE_CO_LEADER_DELEGATIONS.map((del) => ({
      ...del,
    })),
    projects: ILLUSTRATIVE_PROJECTS.map((project) => ({ ...project })),
    projectMemberships: ILLUSTRATIVE_PROJECT_MEMBERSHIPS.map((pm) => ({
      ...pm,
    })),
    projectMembershipEvents: ILLUSTRATIVE_PROJECT_MEMBERSHIP_EVENTS.map(
      (event) => ({ ...event }),
    ),
    taskAssignments: createInitialTaskAssignments(ILLUSTRATIVE_TEAM_TASKS),
  };
}
