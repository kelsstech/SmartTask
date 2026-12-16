/*
 * Centralized navigation and route metadata for SmartTask.
 * Drives route registration, sidebar links, topbar titles/breadcrumbs,
 * and module placeholder descriptions.
 */

export const NAVIGATION_GROUPS = [
  {
    label: 'Workspace',
    items: [
      {
        id: 'dashboard',
        path: '/dashboard',
        title: 'Dashboard',
        breadcrumb: 'SmartTask Workspace / Overview',
        icon: 'dashboard',
        isImplemented: true,
        availabilityStatus: 'live',
        statusLabel: 'Live',
        badgeText: 'Solo Workspace Overview',
        badgeVariant: 'blue',
      },
      {
        id: 'tasks',
        path: '/tasks',
        title: 'My Tasks',
        breadcrumb: 'SmartTask Workspace / My Tasks',
        icon: 'tasks',
        isImplemented: true,
        availabilityStatus: 'live',
        statusLabel: 'Live',
        badgeText: 'Solo Tasks Live',
        badgeVariant: 'green',
        dashboardSummary:
          'Create, track, complete, reopen, and archive personal tasks persisted to your account.',
        actionLabel: 'Open My Tasks',
      },
      {
        id: 'teams',
        path: '/teams',
        title: 'Teams',
        breadcrumb: 'SmartTask Workspace / Teams',
        icon: 'users',
        isImplemented: true,
        availabilityStatus: 'live',
        statusLabel: 'Live',
        badgeText: 'Teams Live',
        badgeVariant: 'green',
        dashboardSummary:
          'Team creation, invitations, leader/member roles, and isolated collaborative workspaces.',
        actionLabel: 'Open Teams',
        summary:
          'Team management workspace for creating teams, issuing email invitations, and managing team roles.',
        plannedCapabilities: [
          'Create isolated teams with explicit Team Owner and Team Leader separation',
          'Email-verified team invitations with role assignment and safe revocation',
          'Authorized member role updates and task handover workflows upon removal',
        ],
      },
      {
        id: 'projects',
        path: '/projects',
        title: 'Projects',
        breadcrumb: 'SmartTask Workspace / Projects',
        icon: 'projects',
        isImplemented: true,
        availabilityStatus: 'live',
        statusLabel: 'Live',
        badgeText: 'Projects Live',
        badgeVariant: 'green',
        dashboardSummary:
          'Project directories, project leadership assignment, and scoped team deliverables.',
        actionLabel: 'Open Projects',
        summary:
          'Team-scoped project workspace for organizing deliverables, assigning a Project Leader, and managing project membership.',
        plannedCapabilities: [
          'Active and archived project management under authorized parent teams',
          'Single active Project Leader governance and member-scoped visibility',
          'Project-level task tracking integrated with approval workflows',
        ],
      },
    ],
  },
  {
    label: 'Intelligence & Planning',
    items: [
      {
        id: 'deadline-risks',
        path: '/deadline-risks',
        title: 'AI Deadline Risk',
        breadcrumb: 'SmartTask Workspace / AI Deadline Risk',
        icon: 'risk',
        isImplemented: false,
        availabilityStatus: 'under_development',
        statusLabel: 'Under Dev',
        badgeText: 'Under Development',
        badgeVariant: 'amber',
        dashboardSummary:
          'ML-assisted Low, Medium, and High deadline risk classification with clear contributing factors.',
        actionLabel: 'View Status',
        summary:
          'Machine Learning deadline risk service (Python, scikit-learn, Flask) providing Low, Medium, and High risk classifications separate from user-selected Task Priority.',
        plannedCapabilities: [
          'Predicted Low, Medium, and High deadline risk via a dedicated Flask ML API',
          'Human-readable explanations of contributing workload and schedule factors',
          'Time-aware historical audit telemetry so model evaluations remain free of data leakage',
        ],
      },
      {
        id: 'calendar',
        path: '/calendar',
        title: 'Calendar',
        breadcrumb: 'SmartTask Workspace / Calendar',
        icon: 'calendar',
        isImplemented: false,
        availabilityStatus: 'coming_soon',
        statusLabel: 'Coming Soon',
        badgeText: 'Coming Soon',
        badgeVariant: 'neutral',
        dashboardSummary:
          'Schedule timeline view and authorized Google Calendar synchronization.',
        actionLabel: 'View Status',
        summary:
          'Schedule view and external Google Calendar integration for aligning task deadlines with upcoming availability.',
        plannedCapabilities: [
          'Calendar timeline of upcoming task due dates and project milestones',
          'Authorized Google Calendar API synchronization',
          'Conflict visibility alongside workload planning',
        ],
      },
      {
        id: 'workload',
        path: '/workload',
        title: 'Team Workload',
        breadcrumb: 'SmartTask Workspace / Team Workload',
        icon: 'workload',
        isImplemented: false,
        availabilityStatus: 'coming_soon',
        statusLabel: 'Coming Soon',
        badgeText: 'Coming Soon',
        badgeVariant: 'neutral',
        summary:
          'Workload monitoring workspace to identify potentially overloaded team members and review balanced task allocation.',
        plannedCapabilities: [
          'Member-level task capacity and concurrent deadline visibility',
          'Overload indicators to highlight imbalance before deadlines slip',
          'Task redistribution recommendations requiring explicit Team Leader approval',
        ],
      },
      {
        id: 'analytics',
        path: '/analytics',
        title: 'Analytics & Reports',
        breadcrumb: 'SmartTask Workspace / Analytics & Reports',
        icon: 'analytics',
        isImplemented: false,
        availabilityStatus: 'coming_soon',
        statusLabel: 'Coming Soon',
        badgeText: 'Coming Soon',
        badgeVariant: 'neutral',
        summary:
          'Productivity and delivery reporting module for reviewing completed task trends, schedule adherence, and workload history.',
        plannedCapabilities: [
          'Completion rate and schedule adherence summaries across projects',
          'Historical workload trends grounded in persisted MySQL task records',
          'Exportable project status summaries for team reviews',
        ],
      },
    ],
  },
  {
    label: 'Collaboration & System',
    items: [
      {
        id: 'chat',
        path: '/chat',
        title: 'Chat',
        breadcrumb: 'SmartTask Workspace / Chat',
        icon: 'messages',
        isImplemented: false,
        availabilityStatus: 'coming_soon',
        statusLabel: 'Coming Soon',
        badgeText: 'Coming Soon',
        badgeVariant: 'neutral',
        dashboardSummary:
          'Authorized real-time Global, Team, Project, and Direct messaging via Socket.IO.',
        actionLabel: 'View Status',
        summary:
          'Authorized real-time collaboration workspace supporting Global Chat, Private Team Chat, Project Chat, and Direct Messages.',
        plannedCapabilities: [
          'Socket.IO real-time messaging with server-verified room membership',
          'Strict conversation isolation across teams, projects, and direct participants',
          'Automatic access revocation when a member leaves a team or project',
        ],
      },
      {
        id: 'settings',
        path: '/settings',
        title: 'Settings',
        breadcrumb: 'SmartTask Workspace / Settings',
        icon: 'settings',
        isImplemented: false,
        availabilityStatus: 'coming_soon',
        statusLabel: 'Coming Soon',
        badgeText: 'Coming Soon',
        badgeVariant: 'neutral',
        summary:
          'Account preferences, role information, notification controls, and connected integration settings.',
        plannedCapabilities: [
          'Profile preferences and workspace display settings',
          'Role-aware workspace administration and team membership controls',
          'Connected Google Calendar integration status management',
        ],
      },
    ],
  },
];

export const ALL_NAV_ITEMS = NAVIGATION_GROUPS.flatMap((group) => group.items);

export const CORE_DASHBOARD_MODULE_IDS = [
  'tasks',
  'teams',
  'projects',
  'calendar',
  'chat',
  'deadline-risks',
];

export const CORE_DASHBOARD_MODULES = CORE_DASHBOARD_MODULE_IDS.map((id) =>
  ALL_NAV_ITEMS.find((item) => item.id === id),
).filter(Boolean);

export const PLACEHOLDER_NAV_ITEMS = ALL_NAV_ITEMS.filter(
  (item) => !item.isImplemented,
);

export function isPreviewModulesEnabled(envOverride) {
  if (envOverride !== undefined) {
    return envOverride?.VITE_ENABLE_PREVIEW_MODULES === 'true';
  }
  const raw =
    typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_ENABLE_PREVIEW_MODULES
      : undefined;
  return raw === 'true';
}

export function getVisibleNavigationGroups() {
  return NAVIGATION_GROUPS;
}

export function getRouteMeta(pathname) {
  const cleanPath = String(pathname || '').split(/[?#]/)[0];
  const normalizedPath =
    cleanPath.length > 1 && cleanPath.endsWith('/')
      ? cleanPath.slice(0, -1)
      : cleanPath;

  const matched = ALL_NAV_ITEMS.find((item) => item.path === normalizedPath);

  if (matched) {
    return {
      ...matched,
      isNotFound: false,
    };
  }

  const teamsNav = ALL_NAV_ITEMS.find((item) => item.id === 'teams');
  if (/^\/teams\/[^/]+$/.test(normalizedPath)) {
    return {
      ...(teamsNav || {}),
      id: 'team-detail',
      path: normalizedPath,
      title: 'Team Workspace',
      breadcrumb: 'SmartTask Workspace / Teams / Detail',
      icon: 'users',
      badgeText: 'Teams Live',
      badgeVariant: 'green',
      availabilityStatus: 'live',
      isImplemented: true,
      isNotFound: false,
    };
  }

  if (normalizedPath === '/team-invitations/respond') {
    return {
      id: 'team-invitation-respond',
      path: '/team-invitations/respond',
      title: 'Team Invitation',
      breadcrumb: 'SmartTask Workspace / Teams / Invitation',
      icon: 'users',
      badgeText: 'Invitation Response',
      badgeVariant: 'blue',
      availabilityStatus: 'live',
      isImplemented: true,
      isNotFound: false,
    };
  }

  return {
    id: 'not-found',
    path: pathname,
    title: 'Page Not Found',
    breadcrumb: 'SmartTask Workspace / Not Found',
    badgeText: '404 Route',
    isImplemented: false,
    isNotFound: true,
  };
}
