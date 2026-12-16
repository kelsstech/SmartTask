import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';

import ProjectsPage from '../src/pages/ProjectsPage.jsx';
import { AuthContext } from '../src/contexts/authContext.js';
import * as teamService from '../src/services/teamService.js';
import * as projectService from '../src/services/projectService.js';
import * as taskRequestService from '../src/services/taskRequestService.js';
import * as collaborativeTaskService from '../src/services/collaborativeTaskService.js';

vi.mock('../src/services/teamService.js', () => ({
  listTeams: vi.fn(),
  listTeamMembers: vi.fn(),
  listTeamDelegations: vi.fn(),
}));

vi.mock('../src/services/projectService.js', () => ({
  listTeamProjects: vi.fn(),
  createProject: vi.fn(),
  getProject: vi.fn(),
  updateProject: vi.fn(),
  archiveProject: vi.fn(),
  listProjectMembers: vi.fn(),
  listProjectTasks: vi.fn(),
  addProjectMember: vi.fn(),
  changeProjectMemberRole: vi.fn(),
  removeProjectMember: vi.fn(),
}));

vi.mock('../src/services/taskRequestService.js', () => ({
  listTeamTaskRequests: vi.fn(),
  submitTeamTaskRequest: vi.fn(),
  listProjectTaskRequests: vi.fn(),
  submitProjectTaskRequest: vi.fn(),
  getTaskRequest: vi.fn(),
  approveTaskRequest: vi.fn(),
  rejectTaskRequest: vi.fn(),
  cancelTaskRequest: vi.fn(),
}));

vi.mock('../src/services/collaborativeTaskService.js', () => ({
  listTeamTasks: vi.fn(),
  createTeamTask: vi.fn(),
  listProjectTasks: vi.fn(),
  createProjectTask: vi.fn(),
  getCollaborativeTask: vi.fn(),
  updateCollaborativeTaskDetails: vi.fn(),
  reassignCollaborativeTask: vi.fn(),
  updateCollaborativeTaskProgress: vi.fn(),
  completeCollaborativeTask: vi.fn(),
  reopenCollaborativeTask: vi.fn(),
  archiveCollaborativeTask: vi.fn(),
  restoreCollaborativeTask: vi.fn(),
  listCollaborativeTaskDependencies: vi.fn(),
  addCollaborativeTaskDependency: vi.fn(),
  removeCollaborativeTaskDependency: vi.fn(),
}));

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_JSX_PATH = path.resolve(__dirname, '../src/App.jsx');

const SAMPLE_USER = {
  id: 2,
  username: 'leader_two',
  displayName: 'Leader Two',
  email: 'leader2@example.test',
  timezone: 'Asia/Manila',
  accountRole: 'standard_user',
};

const TEAM_ALPHA = {
  id: 10,
  name: 'Core Engineering',
  slug: 'core-eng',
  ownerUserId: 1,
  timezone: 'Asia/Manila',
  status: 'active',
  membership: {
    id: 22,
    teamRole: 'team_leader',
    status: 'active',
    isOwner: false,
    isTeamLeader: true,
    joinedAt: '2026-12-10T00:00:00.000Z',
  },
};

const TEAM_BETA = {
  id: 11,
  name: 'Product QA',
  slug: 'product-qa',
  ownerUserId: 9,
  timezone: 'UTC',
  status: 'active',
  membership: {
    id: 29,
    teamRole: 'team_member',
    status: 'active',
    isOwner: false,
    isTeamLeader: false,
    joinedAt: '2026-12-11T00:00:00.000Z',
  },
};

const ALPHA_PROJECTS = [
  {
    id: 101,
    teamId: 10,
    name: 'Auth Hardening',
    description: 'Security controls and CSRF verification.',
    timezone: 'UTC',
    status: 'active',
    createdBy: 2,
    createdAt: '2026-12-10T01:00:00.000Z',
    updatedAt: '2026-12-12T08:00:00.000Z',
    archivedAt: null,
    membership: null,
  },
  {
    id: 102,
    teamId: 10,
    name: 'Mobile Rollout',
    description: null,
    timezone: null,
    status: 'active',
    createdBy: 2,
    createdAt: '2026-12-11T01:00:00.000Z',
    updatedAt: '2026-12-13T09:00:00.000Z',
    archivedAt: null,
    membership: {
      id: 205,
      projectRole: 'project_leader',
      status: 'active',
      joinedAt: '2026-12-11T01:05:00.000Z',
    },
  },
];

const BETA_PROJECTS = [
  {
    id: 201,
    teamId: 11,
    name: 'Regression Suite',
    description: 'End-to-end verification',
    timezone: null,
    status: 'active',
    createdBy: 9,
    createdAt: '2026-12-12T01:00:00.000Z',
    updatedAt: '2026-12-14T10:00:00.000Z',
    archivedAt: null,
    membership: {
      id: 301,
      projectRole: 'project_member',
      status: 'active',
      joinedAt: '2026-12-12T01:05:00.000Z',
    },
  },
];

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderProjectsPage({
  user = SAMPLE_USER,
  refreshSession = vi.fn(),
} = {}) {
  const authValue = {
    authStatus: 'authenticated',
    user,
    needsOnboarding: false,
    authError: '',
    refreshSession,
    confirmSession: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
  };

  return {
    refreshSession,
    ...render(
      <AuthContext.Provider value={authValue}>
        <MemoryRouter initialEntries={['/projects']}>
          <Routes>
            <Route path="/projects" element={<ProjectsPage />} />
            <Route path="/teams" element={<div>Teams Route</div>} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    ),
  };
}

describe('ProjectsPage Phase 3C-2 Live Read Integration', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    teamService.listTeamDelegations.mockResolvedValue({
      ok: true,
      data: { delegations: [] },
    });
    collaborativeTaskService.listProjectTasks.mockResolvedValue({
      ok: true,
      data: { tasks: [] },
    });
    taskRequestService.listProjectTaskRequests.mockResolvedValue({
      ok: true,
      data: { requests: [] },
    });
  });

  it('separates /projects outside PreviewWorkspaceLayout and registers it unconditionally while keeping /tasks inside it', () => {
    const appSource = fs.readFileSync(APP_JSX_PATH, 'utf8');
    const previewMatch =
      /<Route\s+element=\{<PreviewWorkspaceLayout\s*\/>\}>([\s\S]*?)<\/Route>/.exec(
        appSource,
      );
    expect(previewMatch).toBeTruthy();
    expect(previewMatch[1]).toMatch(/<Route\s+path="tasks"\s+element=\{<MyTasksPage\s*\/>\}\s*\/>/);
    expect(previewMatch[1].includes('path="projects"')).toBe(false);
    expect(appSource).toMatch(/path="projects"/);
    expect(appSource).not.toMatch(/previewModulesEnabled/);
  });

  it('loads authenticated teams, selects initial team, renders live projects honestly without fabricated metrics', async () => {
    const teamsDeferred = createDeferred();
    teamService.listTeams.mockReturnValueOnce(teamsDeferred.promise);
    projectService.listTeamProjects.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projects: ALPHA_PROJECTS },
    });

    const { container } = renderProjectsPage();

    expect(screen.getByText('Loading your authorized teams...')).toBeTruthy();

    await act(async () => {
      teamsDeferred.resolve({
        ok: true,
        data: { teams: [TEAM_ALPHA, TEAM_BETA] },
      });
    });

    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(1);
    expect(projectService.listTeamProjects).toHaveBeenCalledWith('10');

    const table = await screen.findByRole('table');
    expect(within(table).getByText('Auth Hardening')).toBeTruthy();
    expect(within(table).getByText('Mobile Rollout')).toBeTruthy();
    expect(
      within(table).getByText('Team Leader View (Not a Member)'),
    ).toBeTruthy();
    expect(within(table).getByText('Project Leader')).toBeTruthy();
    expect(within(table).getByText('Inherited from team')).toBeTruthy();
    expect(within(table).getByText('Project override')).toBeTruthy();

    // No preview switcher or fabricated task progress/overdue cards
    expect(container.querySelector('.st-projects-switcher')).toBeNull();
    expect(screen.queryByText(/UI Preview Role Switcher/i)).toBeNull();
    expect(screen.queryByText(/Overdue Project Tasks/i)).toBeNull();
    expect(screen.queryByText(/Assigned Leaders/i)).toBeNull();
  });

  it('reloads live projects when selected team changes and protects against stale responses', async () => {
    const user = userEvent.setup();
    const alphaDeferred = createDeferred();
    const betaDeferred = createDeferred();
    const refreshSession = vi.fn();

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA, TEAM_BETA] },
    });
    projectService.listTeamProjects
      .mockReturnValueOnce(alphaDeferred.promise)
      .mockReturnValueOnce(betaDeferred.promise);

    renderProjectsPage({ refreshSession });

    const teamSelect = await screen.findByLabelText('Select Team');
    expect(projectService.listTeamProjects).toHaveBeenCalledWith('10');

    // Switch to Team Beta before Team Alpha projects resolve
    await user.selectOptions(teamSelect, '11');
    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(2);
    expect(projectService.listTeamProjects).toHaveBeenLastCalledWith('11');

    // Team Beta resolves first
    await act(async () => {
      betaDeferred.resolve({
        ok: true,
        data: { teamId: 11, projects: BETA_PROJECTS },
      });
    });

    const table = await screen.findByRole('table');
    expect(within(table).getByText('Regression Suite')).toBeTruthy();

    // Stale Team Alpha 401 arrives late -> must NOT overwrite Team Beta or call refreshSession
    await act(async () => {
      alphaDeferred.resolve({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Stale unauthorized response',
      });
    });

    expect(within(screen.getByRole('table')).getByText('Regression Suite')).toBeTruthy();
    expect(screen.queryByText('Auth Hardening')).toBeNull();
    expect(refreshSession).not.toHaveBeenCalled();
  });

  it('handles empty teams, empty projects, team/project errors with retry, and 401 recovery', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();

    // 1. Teams API 401 -> calls refreshSession, renders alert + Retry, then recovers to empty teams
    teamService.listTeams
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Session expired.',
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teams: [] },
      });

    const firstView = renderProjectsPage({ refreshSession });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Session expired.');
    expect(alert.textContent).toContain('UNAUTHENTICATED');
    expect(refreshSession).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No active teams')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Teams' }).getAttribute('href')).toBe('/teams');
    firstView.unmount();

    // 2. Team loaded, projects error -> preserves backend code + Retry -> recovers to empty projects
    const refresh2 = vi.fn();
    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'TEAM_ARCHIVED',
        message: 'This team is archived and read-only.',
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: [] },
      });

    renderProjectsPage({ refreshSession: refresh2 });

    const projAlert = await screen.findByRole('alert');
    expect(projAlert.textContent).toContain('This team is archived and read-only.');
    expect(projAlert.textContent).toContain('TEAM_ARCHIVED');

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No active projects available')).toBeTruthy();
  });

  it('loads project details and real members via getProject and listProjectMembers and respects 404/409 responses', async () => {
    const user = userEvent.setup();

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projects: ALPHA_PROJECTS },
    });
    projectService.getProject
      .mockResolvedValueOnce({
        ok: true,
        data: { project: ALPHA_PROJECTS[0] },
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'PROJECT_ARCHIVED',
        message: 'This project is archived and read-only.',
      });
    projectService.listProjectMembers
      .mockResolvedValueOnce({
        ok: true,
        data: {
          teamId: 10,
          projectId: 101,
          members: [
            {
              membershipId: 88,
              projectId: 101,
              teamId: 10,
              userId: 3,
              username: 'alice_lead',
              displayName: 'Alice Lead',
              projectRole: 'project_leader',
              status: 'active',
              isProjectLeader: true,
              joinedAt: '2026-12-10T02:00:00.000Z',
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'PROJECT_ARCHIVED',
        message: 'This project is archived and read-only.',
      });

    renderProjectsPage();

    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: 'Auth Hardening' }));

    expect(projectService.getProject).toHaveBeenCalledWith(101);
    expect(projectService.listProjectMembers).toHaveBeenCalledWith(101);

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Alice Lead')).toBeTruthy();
    expect(within(dialog).getByText('@alice_lead')).toBeTruthy();
    expect(
      within(dialog).getByText('Team Leader View (Not a Member)'),
    ).toBeTruthy();
    expect(
      within(dialog).getByText('Security controls and CSRF verification.'),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/Membership Audit/i)).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Close' }));

    // Open second project -> 409 PROJECT_ARCHIVED from backend
    await user.click(within(table).getByRole('button', { name: 'Mobile Rollout' }));
    const errorDialog = await screen.findByRole('dialog');
    const dialogAlert = await within(errorDialog).findByRole('alert');
    expect(dialogAlert.textContent).toContain(
      'This project is archived and read-only.',
    );
    expect(dialogAlert.textContent).toContain('PROJECT_ARCHIVED');
  });

  it('ignores pending responses safely after unmount without calling refreshSession', async () => {
    const refreshSession = vi.fn();
    const pendingTeams = createDeferred();
    teamService.listTeams.mockReturnValueOnce(pendingTeams.promise);

    const view = renderProjectsPage({ refreshSession });
    view.unmount();

    await act(async () => {
      pendingTeams.resolve({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Expired after unmount',
      });
    });

    expect(refreshSession).not.toHaveBeenCalled();
  });

  it('shows Create Project only for active teams where the user holds active team_leader authority', async () => {
    const user = userEvent.setup();
    const ownerMemberTeam = {
      id: 12,
      name: 'Owner Only Team',
      slug: 'owner-only',
      ownerUserId: 2,
      timezone: 'UTC',
      status: 'active',
      membership: {
        id: 35,
        teamRole: 'team_member',
        status: 'active',
        isOwner: true,
        isTeamLeader: false,
        joinedAt: '2026-12-10T00:00:00.000Z',
      },
    };
    const archivedLeaderTeam = {
      ...TEAM_ALPHA,
      id: 13,
      name: 'Archived Leader Team',
      status: 'archived',
    };

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA, TEAM_BETA, ownerMemberTeam, archivedLeaderTeam] },
    });
    projectService.listTeamProjects.mockResolvedValue({
      ok: true,
      data: { teamId: 10, projects: [] },
    });

    renderProjectsPage();

    expect(await screen.findByRole('button', { name: 'Create Project' })).toBeTruthy();

    const teamSelect = screen.getByLabelText('Select Team');

    await user.selectOptions(teamSelect, '11');
    expect(screen.queryByRole('button', { name: 'Create Project' })).toBeNull();

    await user.selectOptions(teamSelect, '12');
    expect(screen.queryByRole('button', { name: 'Create Project' })).toBeNull();

    await user.selectOptions(teamSelect, '13');
    expect(screen.queryByRole('button', { name: 'Create Project' })).toBeNull();

    await user.selectOptions(teamSelect, '10');
    expect(await screen.findByRole('button', { name: 'Create Project' })).toBeTruthy();
  });

  it('validates Create Project inputs consistently with backend rules and prevents duplicate submission', async () => {
    const user = userEvent.setup();
    const createRequest = createDeferred();
    const refreshAfterCreateDeferred = createDeferred();

    const createdProject = {
      id: 109,
      teamId: 10,
      name: 'X',
      description: null,
      timezone: null,
      status: 'active',
      createdBy: 2,
      createdAt: '2026-12-16T04:00:00.000Z',
      updatedAt: '2026-12-16T04:00:00.000Z',
      archivedAt: null,
      membership: null,
    };

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA, TEAM_BETA] },
    });
    projectService.listTeamProjects
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: ALPHA_PROJECTS },
      })
      .mockReturnValueOnce(refreshAfterCreateDeferred.promise);
    projectService.createProject.mockReturnValueOnce(createRequest.promise);

    renderProjectsPage();

    await user.click(await screen.findByRole('button', { name: 'Create Project' }));
    const dialog = await screen.findByRole('dialog');

    // Empty name + invalid timezone rejected locally without calling API
    await user.type(
      within(dialog).getByLabelText(/Timezone Override/i),
      'Mars/Olympus',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Create Project' }));

    expect(projectService.createProject).not.toHaveBeenCalled();
    expect(within(dialog).getByText('Project name is required.')).toBeTruthy();
    expect(
      within(dialog).getByText(/valid IANA timezone identifier/i),
    ).toBeTruthy();

    // Valid 1-character name (matches backend PROJECT_NAME_MIN=1) + cleared timezone -> submits
    await user.type(within(dialog).getByLabelText(/Project Name/i), ' X ');
    await user.click(within(dialog).getByRole('button', { name: 'Inherit team timezone' }));

    const form = dialog.querySelector('#st-project-form');
    const submitBtn = within(dialog).getByRole('button', { name: 'Create Project' });

    await user.click(submitBtn);
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });

    expect(form).toBeTruthy();
    expect(projectService.createProject).toHaveBeenCalledTimes(1);
    expect(projectService.createProject).toHaveBeenCalledWith('10', {
      name: 'X',
      description: null,
      timezone: null,
    });
    expect(
      within(dialog).getByRole('button', { name: 'Creating Project...' }).disabled,
    ).toBe(true);
    expect(within(dialog).getByRole('button', { name: 'Cancel' }).disabled).toBe(
      true,
    );

    await act(async () => {
      createRequest.resolve({
        ok: true,
        status: 201,
        data: { ok: true, project: createdProject },
      });
    });

    // Modal closed, current team remains 10, success banner shown, list refresh started
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByLabelText('Select Team').value).toBe('10');
    expect(screen.getByText('Project Created')).toBeTruthy();
    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(2);
    expect(projectService.listTeamProjects).toHaveBeenLastCalledWith('10');

    await act(async () => {
      refreshAfterCreateDeferred.resolve({
        ok: true,
        data: { teamId: 10, projects: [...ALPHA_PROJECTS, createdProject] },
      });
    });

    const table = await screen.findByRole('table');
    expect(within(table).getByRole('button', { name: 'X' })).toBeTruthy();
  });

  it('preserves backend validation/server errors on create, handles 401 refreshSession, and retries cleanly', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: ALPHA_PROJECTS },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          teamId: 10,
          projects: [
            ...ALPHA_PROJECTS,
            {
              id: 110,
              teamId: 10,
              name: 'Recovered Project',
              description: 'Retry worked',
              timezone: 'UTC',
              status: 'active',
              createdBy: 2,
              createdAt: '2026-12-16T04:05:00.000Z',
              updatedAt: '2026-12-16T04:05:00.000Z',
              archivedAt: null,
              membership: null,
            },
          ],
        },
      });

    projectService.createProject
      .mockResolvedValueOnce({
        ok: false,
        unavailable: false,
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Project timezone must be a valid IANA timezone identifier.',
      })
      .mockResolvedValueOnce({
        ok: false,
        unavailable: true,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Projects service is currently unavailable. Please try again shortly.',
      })
      .mockResolvedValueOnce({
        ok: false,
        unavailable: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Authentication required.',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        data: {
          ok: true,
          project: {
            id: 110,
            teamId: 10,
            name: 'Recovered Project',
            description: 'Retry worked',
            timezone: 'UTC',
            status: 'active',
            createdBy: 2,
            createdAt: '2026-12-16T04:05:00.000Z',
            updatedAt: '2026-12-16T04:05:00.000Z',
            archivedAt: null,
            membership: null,
          },
        },
      });

    renderProjectsPage({ refreshSession });

    await user.click(await screen.findByRole('button', { name: 'Create Project' }));
    const dialog = await screen.findByRole('dialog');

    await user.type(within(dialog).getByLabelText(/Project Name/i), 'Recovered Project');
    const descriptionField = dialog.querySelector('#project-form-description');
    const descriptionLabel = dialog.querySelector(
      'label[for="project-form-description"]',
    );
    expect(descriptionField).toBeTruthy();
    expect(descriptionField.tagName).toBe('TEXTAREA');
    expect(descriptionField.id).toBe('project-form-description');
    expect(descriptionLabel).toBeTruthy();
    expect(descriptionLabel.textContent).toBe('Description');
    expect(descriptionField.getAttribute('aria-labelledby')).toBe(
      descriptionLabel.id,
    );
    await user.type(descriptionField, 'Retry worked');
    const timezoneField = dialog.querySelector('#project-form-timezone');
    const timezoneLabel = dialog.querySelector(
      'label[for="project-form-timezone"]',
    );
    expect(timezoneField).toBeTruthy();
    expect(timezoneField.tagName).toBe('INPUT');
    expect(timezoneLabel).toBeTruthy();
    expect(timezoneLabel.htmlFor).toBe(timezoneField.id);
    await user.type(timezoneField, 'UTC');

    // 1. 422 backend error keeps modal open with code & message
    await user.click(within(dialog).getByRole('button', { name: 'Create Project' }));
    const alert1 = await within(dialog).findByRole('alert');
    expect(alert1.textContent).toContain('VALIDATION_ERROR');
    expect(alert1.textContent).toContain('valid IANA timezone identifier');

    // 2. 503 service unavailable -> retry possible
    await user.click(within(dialog).getByRole('button', { name: 'Create Project' }));
    const alert2 = await within(dialog).findByRole('alert');
    expect(alert2.textContent).toContain('SERVICE_UNAVAILABLE');

    // 3. 401 triggers refreshSession()
    await user.click(within(dialog).getByRole('button', { name: 'Create Project' }));
    const alert3 = await within(dialog).findByRole('alert');
    expect(alert3.textContent).toContain('UNAUTHENTICATED');
    expect(refreshSession).toHaveBeenCalledTimes(1);

    // 4. Retry succeeds -> closes modal and refreshes list
    await user.click(within(dialog).getByRole('button', { name: 'Create Project' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const table = await screen.findByRole('table');
    expect(within(table).getByText('Recovered Project')).toBeTruthy();
  });

  it('ignores pending createProject 200 and 401 responses after unmount without calling refreshSession or refreshing list', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();
    const pendingCreate401 = createDeferred();

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projects: ALPHA_PROJECTS },
    });
    projectService.createProject.mockReturnValueOnce(pendingCreate401.promise);

    const view = renderProjectsPage({ refreshSession });
    await user.click(await screen.findByRole('button', { name: 'Create Project' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Project Name/i), 'Unmount Safe');
    await user.click(within(dialog).getByRole('button', { name: 'Create Project' }));

    view.unmount();

    await act(async () => {
      pendingCreate401.resolve({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Expired after unmount',
      });
    });

    expect(refreshSession).not.toHaveBeenCalled();
    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(1);
  });
});

describe('ProjectsPage Phase 3C-3B Live Update Integration', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    teamService.listTeamDelegations.mockResolvedValue({
      ok: true,
      data: { delegations: [] },
    });
    collaborativeTaskService.listProjectTasks.mockResolvedValue({
      ok: true,
      data: { tasks: [] },
    });
    taskRequestService.listProjectTaskRequests.mockResolvedValue({
      ok: true,
      data: { requests: [] },
    });
  });

  it('shows Edit Project only for active projects under an active team where user is active team_leader', async () => {
    const user = userEvent.setup();
    const ownerMemberTeam = {
      id: 12,
      name: 'Owner Only Team',
      slug: 'owner-only',
      ownerUserId: 2,
      timezone: 'UTC',
      status: 'active',
      membership: {
        id: 35,
        teamRole: 'team_member',
        status: 'active',
        isOwner: true,
        isTeamLeader: false,
        joinedAt: '2026-12-10T00:00:00.000Z',
      },
    };
    const betaProjectLeaderProject = {
      ...BETA_PROJECTS[0],
      membership: {
        id: 301,
        projectRole: 'project_leader',
        status: 'active',
        joinedAt: '2026-12-12T01:05:00.000Z',
      },
    };
    const ownerProject = {
      id: 301,
      teamId: 12,
      name: 'Owner Scoped Project',
      description: 'Read only for owner without team_leader',
      timezone: null,
      status: 'active',
      createdBy: 1,
      createdAt: '2026-12-12T01:00:00.000Z',
      updatedAt: '2026-12-14T10:00:00.000Z',
      archivedAt: null,
      membership: {
        id: 401,
        projectRole: 'project_leader',
        status: 'active',
        joinedAt: '2026-12-12T01:05:00.000Z',
      },
    };

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA, TEAM_BETA, ownerMemberTeam] },
    });
    projectService.listTeamProjects
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: ALPHA_PROJECTS },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 11, projects: [betaProjectLeaderProject] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 12, projects: [ownerProject] },
      });

    projectService.getProject
      .mockResolvedValueOnce({
        ok: true,
        data: { project: ALPHA_PROJECTS[0] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { project: betaProjectLeaderProject },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { project: ownerProject },
      });
    projectService.listProjectMembers.mockResolvedValue({
      ok: true,
      data: { members: [] },
    });

    renderProjectsPage();

    // 1. Active team_leader on Team Alpha -> sees Edit Project
    const tableAlpha = await screen.findByRole('table');
    await user.click(
      within(tableAlpha).getByRole('button', { name: 'Auth Hardening' }),
    );
    const alphaDrawer = await screen.findByRole('dialog');
    expect(
      await within(alphaDrawer).findByRole('button', { name: 'Edit Project' }),
    ).toBeTruthy();
    await user.click(within(alphaDrawer).getByRole('button', { name: 'Close' }));

    // 2. Team Beta (team_member, even with project_leader) -> Edit Project hidden
    const teamSelect = screen.getByLabelText('Select Team');
    await user.selectOptions(teamSelect, '11');
    const tableBeta = await screen.findByRole('table');
    await user.click(
      within(tableBeta).getByRole('button', { name: 'Regression Suite' }),
    );
    const betaDrawer = await screen.findByRole('dialog');
    await within(betaDrawer).findByText('End-to-end verification');
    expect(
      within(betaDrawer).queryByRole('button', { name: 'Edit Project' }),
    ).toBeNull();
    await user.click(within(betaDrawer).getByRole('button', { name: 'Close' }));

    // 3. Owner Only Team (isOwner true, teamRole team_member) -> Edit Project hidden
    await user.selectOptions(teamSelect, '12');
    const tableOwner = await screen.findByRole('table');
    await user.click(
      within(tableOwner).getByRole('button', { name: 'Owner Scoped Project' }),
    );
    const ownerDrawer = await screen.findByRole('dialog');
    await within(ownerDrawer).findByText('Read only for owner without team_leader');
    expect(
      within(ownerDrawer).queryByRole('button', { name: 'Edit Project' }),
    ).toBeNull();
  });

  it('prepopulates edit form, prevents duplicate submission, disables controls while saving, and refreshes details and list without losing team', async () => {
    const user = userEvent.setup();
    const updateRequest = createDeferred();
    const refreshDetailDeferred = createDeferred();
    const refreshListDeferred = createDeferred();

    const updatedProject = {
      ...ALPHA_PROJECTS[0],
      name: 'Auth Hardening v2',
      description: 'Updated CSRF & RBAC checks.',
      timezone: null,
      updatedAt: '2026-12-16T06:30:00.000Z',
    };

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_BETA, TEAM_ALPHA] },
    });
    projectService.listTeamProjects
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 11, projects: BETA_PROJECTS },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: ALPHA_PROJECTS },
      })
      .mockReturnValueOnce(refreshListDeferred.promise);

    projectService.getProject
      .mockResolvedValueOnce({
        ok: true,
        data: { project: ALPHA_PROJECTS[0] },
      })
      .mockReturnValueOnce(refreshDetailDeferred.promise);

    projectService.listProjectMembers.mockResolvedValue({
      ok: true,
      data: { teamId: 10, projectId: 101, members: [] },
    });
    projectService.updateProject.mockReturnValueOnce(updateRequest.promise);

    renderProjectsPage();

    const teamSelect = await screen.findByLabelText('Select Team');
    await user.selectOptions(teamSelect, '10');

    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: 'Auth Hardening' }));

    const drawer = await screen.findByRole('dialog');
    const editBtn = await within(drawer).findByRole('button', {
      name: 'Edit Project',
    });
    await user.click(editBtn);

    const dialogs = await screen.findAllByRole('dialog');
    const editModal = dialogs[dialogs.length - 1];
    expect(
      within(editModal).getByRole('heading', {
        name: /Edit Project — Auth Hardening/i,
      }),
    ).toBeTruthy();

    const nameInput = editModal.querySelector('#project-form-name');
    const descriptionInput = editModal.querySelector('#project-form-description');
    const timezoneInput = editModal.querySelector('#project-form-timezone');

    expect(nameInput.value).toBe('Auth Hardening');
    expect(descriptionInput.value).toBe(
      'Security controls and CSRF verification.',
    );
    expect(timezoneInput.value).toBe('UTC');

    await user.clear(nameInput);
    await user.type(nameInput, ' Auth Hardening v2 ');
    await user.clear(descriptionInput);
    await user.type(descriptionInput, 'Updated CSRF & RBAC checks.');
    await user.click(
      within(editModal).getByRole('button', { name: 'Inherit team timezone' }),
    );

    const form = editModal.querySelector('#st-project-form');
    const saveBtn = within(editModal).getByRole('button', {
      name: 'Save Changes',
    });

    await user.click(saveBtn);
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });

    expect(projectService.updateProject).toHaveBeenCalledTimes(1);
    expect(projectService.updateProject).toHaveBeenCalledWith(101, {
      name: 'Auth Hardening v2',
      description: 'Updated CSRF & RBAC checks.',
      timezone: null,
    });
    expect(
      within(editModal).getByRole('button', { name: 'Saving Changes...' })
        .disabled,
    ).toBe(true);
    expect(
      within(editModal).getByRole('button', { name: 'Cancel' }).disabled,
    ).toBe(true);
    expect(
      within(drawer).getByRole('button', { name: 'Close' }).disabled,
    ).toBe(true);

    await act(async () => {
      updateRequest.resolve({
        ok: true,
        status: 200,
        data: { ok: true, project: updatedProject },
      });
    });

    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByLabelText('Select Team').value).toBe('10');
    expect(screen.getByText('Project Updated')).toBeTruthy();
    expect(projectService.getProject).toHaveBeenCalledTimes(2);
    expect(projectService.getProject).toHaveBeenLastCalledWith(101);
    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(3);
    expect(projectService.listTeamProjects).toHaveBeenLastCalledWith('10');

    await act(async () => {
      refreshDetailDeferred.resolve({
        ok: true,
        data: { project: updatedProject },
      });
      refreshListDeferred.resolve({
        ok: true,
        data: {
          teamId: 10,
          projects: [updatedProject, ALPHA_PROJECTS[1]],
        },
      });
    });

    expect(
      within(drawer).getByRole('heading', { name: 'Auth Hardening v2' }),
    ).toBeTruthy();
    expect(
      within(drawer).getByText('Updated CSRF & RBAC checks.'),
    ).toBeTruthy();
    expect(within(drawer).getByText(/Asia\/Manila \(Inherited\)/)).toBeTruthy();
    expect(
      within(await screen.findByRole('table')).getByRole('button', {
        name: 'Auth Hardening v2',
      }),
    ).toBeTruthy();
  });

  it('validates edit fields, displays backend/401 errors with refreshSession, and retries cleanly', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();

    const updatedProject = {
      ...ALPHA_PROJECTS[0],
      name: 'Auth Hardening Recovered',
      timezone: 'Asia/Manila',
      updatedAt: '2026-12-16T07:00:00.000Z',
    };

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: ALPHA_PROJECTS },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: [updatedProject, ALPHA_PROJECTS[1]] },
      });
    projectService.getProject
      .mockResolvedValueOnce({
        ok: true,
        data: { project: ALPHA_PROJECTS[0] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { project: updatedProject },
      });
    projectService.listProjectMembers.mockResolvedValue({
      ok: true,
      data: { teamId: 10, projectId: 101, members: [] },
    });
    projectService.updateProject
      .mockResolvedValueOnce({
        ok: false,
        unavailable: false,
        status: 403,
        code: 'TEAM_LEADER_REQUIRED',
        message: 'Active Team Leader membership is required to update project definitions.',
      })
      .mockResolvedValueOnce({
        ok: false,
        unavailable: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Authentication required.',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { ok: true, project: updatedProject },
      });

    renderProjectsPage({ refreshSession });

    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: 'Auth Hardening' }));
    const drawer = await screen.findByRole('dialog');
    await user.click(
      await within(drawer).findByRole('button', { name: 'Edit Project' }),
    );

    const dialogs = await screen.findAllByRole('dialog');
    const editModal = dialogs[dialogs.length - 1];
    const nameInput = editModal.querySelector('#project-form-name');
    const timezoneInput = editModal.querySelector('#project-form-timezone');

    // Client validation blocks empty name / invalid timezone
    await user.clear(nameInput);
    await user.clear(timezoneInput);
    await user.type(timezoneInput, 'Mars/Olympus');
    await user.click(
      within(editModal).getByRole('button', { name: 'Save Changes' }),
    );
    expect(projectService.updateProject).not.toHaveBeenCalled();
    expect(within(editModal).getByText('Project name is required.')).toBeTruthy();
    expect(
      within(editModal).getByText(/valid IANA timezone identifier/i),
    ).toBeTruthy();

    await user.type(nameInput, 'Auth Hardening Recovered');
    await user.clear(timezoneInput);
    await user.type(timezoneInput, 'Asia/Manila');

    // 1. 403 TEAM_LEADER_REQUIRED
    await user.click(
      within(editModal).getByRole('button', { name: 'Save Changes' }),
    );
    const alert1 = await within(editModal).findByRole('alert');
    expect(alert1.textContent).toContain('TEAM_LEADER_REQUIRED');

    // 2. 401 UNAUTHENTICATED triggers refreshSession()
    await user.click(
      within(editModal).getByRole('button', { name: 'Save Changes' }),
    );
    const alert2 = await within(editModal).findByRole('alert');
    expect(alert2.textContent).toContain('UNAUTHENTICATED');
    expect(refreshSession).toHaveBeenCalledTimes(1);

    // 3. Retry succeeds and refreshes details & list
    await user.click(
      within(editModal).getByRole('button', { name: 'Save Changes' }),
    );
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(
      await within(drawer).findByRole('heading', {
        name: 'Auth Hardening Recovered',
      }),
    ).toBeTruthy();
  });

  it('ignores pending updateProject responses after unmount without calling refreshSession or reloading', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();
    const pendingUpdate = createDeferred();

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projects: ALPHA_PROJECTS },
    });
    projectService.getProject.mockResolvedValueOnce({
      ok: true,
      data: { project: ALPHA_PROJECTS[0] },
    });
    projectService.listProjectMembers.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projectId: 101, members: [] },
    });
    projectService.updateProject.mockReturnValueOnce(pendingUpdate.promise);

    const view = renderProjectsPage({ refreshSession });

    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: 'Auth Hardening' }));
    const drawer = await screen.findByRole('dialog');
    await user.click(
      await within(drawer).findByRole('button', { name: 'Edit Project' }),
    );

    const dialogs = await screen.findAllByRole('dialog');
    const editModal = dialogs[dialogs.length - 1];
    await user.click(
      within(editModal).getByRole('button', { name: 'Save Changes' }),
    );

    expect(projectService.updateProject).toHaveBeenCalledTimes(1);
    view.unmount();

    await act(async () => {
      pendingUpdate.resolve({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Expired after unmount',
      });
    });

    expect(refreshSession).not.toHaveBeenCalled();
    expect(projectService.getProject).toHaveBeenCalledTimes(1);
    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(1);
  });
});

describe('ProjectsPage Phase 3C-4 Live Archive Integration', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    teamService.listTeamDelegations.mockResolvedValue({
      ok: true,
      data: { delegations: [] },
    });
    collaborativeTaskService.listProjectTasks.mockResolvedValue({
      ok: true,
      data: { tasks: [] },
    });
    taskRequestService.listProjectTaskRequests.mockResolvedValue({
      ok: true,
      data: { requests: [] },
    });
  });

  it('updates Live Mode notice copy so archival and membership management are shown as live', async () => {
    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projects: ALPHA_PROJECTS },
    });

    renderProjectsPage();

    const liveBanner = await screen.findByText(/Live Mode \(Phase 3C-5\):/i);
    const noticeText = liveBanner.parentElement?.textContent || '';
    expect(noticeText).toMatch(/create, update, archive/i);
    expect(noticeText).toMatch(/manage project memberships and roles/i);
    expect(noticeText).not.toMatch(/remains staged/i);
  });

  it('shows Archive Project only for active Team Leader on active team and active project, hiding it for project leader, team owner, ordinary member, archived team, and archived project', async () => {
    const user = userEvent.setup();
    const ownerMemberTeam = {
      id: 12,
      name: 'Owner Only Team',
      slug: 'owner-only',
      ownerUserId: 2,
      timezone: 'UTC',
      status: 'active',
      membership: {
        id: 35,
        teamRole: 'team_member',
        status: 'active',
        isOwner: true,
        isTeamLeader: false,
        joinedAt: '2026-12-10T00:00:00.000Z',
      },
    };
    const archivedTeam = {
      id: 13,
      name: 'Archived Legacy Team',
      slug: 'archived-legacy',
      ownerUserId: 1,
      timezone: 'UTC',
      status: 'archived',
      membership: {
        id: 36,
        teamRole: 'team_leader',
        status: 'active',
        isOwner: false,
        isTeamLeader: true,
        joinedAt: '2026-12-10T00:00:00.000Z',
      },
    };
    const betaProjectLeaderProject = {
      ...BETA_PROJECTS[0],
      id: 201,
      name: 'Beta Leader Project',
      membership: {
        id: 301,
        projectRole: 'project_leader',
        status: 'active',
        joinedAt: '2026-12-12T01:05:00.000Z',
      },
    };
    const betaMemberProject = {
      ...BETA_PROJECTS[0],
      id: 202,
      name: 'Beta Member Project',
    };
    const ownerProject = {
      id: 301,
      teamId: 12,
      name: 'Owner Scoped Project',
      description: 'Owner without team_leader cannot archive.',
      timezone: null,
      status: 'active',
      createdBy: 1,
      createdAt: '2026-12-12T01:00:00.000Z',
      updatedAt: '2026-12-14T10:00:00.000Z',
      archivedAt: null,
      membership: {
        id: 401,
        projectRole: 'project_leader',
        status: 'active',
        joinedAt: '2026-12-12T01:05:00.000Z',
      },
    };
    const archivedTeamProject = {
      id: 401,
      teamId: 13,
      name: 'Legacy Team Project',
      description: 'Under archived team.',
      timezone: null,
      status: 'active',
      createdBy: 2,
      createdAt: '2026-12-12T01:00:00.000Z',
      updatedAt: '2026-12-14T10:00:00.000Z',
      archivedAt: null,
      membership: null,
    };
    const alreadyArchivedAlphaProject = {
      ...ALPHA_PROJECTS[0],
      id: 103,
      name: 'Already Archived Alpha',
      status: 'archived',
      archivedAt: '2026-12-15T12:00:00.000Z',
    };

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA, TEAM_BETA, ownerMemberTeam, archivedTeam] },
    });
    projectService.listTeamProjects
      .mockResolvedValueOnce({
        ok: true,
        data: {
          teamId: 10,
          projects: [ALPHA_PROJECTS[0], alreadyArchivedAlphaProject],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          teamId: 11,
          projects: [betaProjectLeaderProject, betaMemberProject],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 12, projects: [ownerProject] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 13, projects: [archivedTeamProject] },
      });

    projectService.getProject
      .mockResolvedValueOnce({
        ok: true,
        data: { project: ALPHA_PROJECTS[0] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { project: alreadyArchivedAlphaProject },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { project: betaProjectLeaderProject },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { project: betaMemberProject },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { project: ownerProject },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { project: archivedTeamProject },
      });
    projectService.listProjectMembers.mockResolvedValue({
      ok: true,
      data: { members: [] },
    });

    renderProjectsPage();

    // 1. Active team_leader on active project -> Archive Project visible
    const tableAlpha = await screen.findByRole('table');
    await user.click(
      within(tableAlpha).getByRole('button', { name: 'Auth Hardening' }),
    );
    const drawer1 = await screen.findByRole('dialog');
    expect(
      await within(drawer1).findByRole('button', { name: 'Archive Project' }),
    ).toBeTruthy();
    await user.click(within(drawer1).getByRole('button', { name: 'Close' }));

    // 2. Archived project -> Archive Project hidden
    await user.click(
      within(tableAlpha).getByRole('button', { name: 'Already Archived Alpha' }),
    );
    const drawer2 = await screen.findByRole('dialog');
    await within(drawer2).findByRole('heading', {
      name: 'Already Archived Alpha',
    });
    await within(drawer2).findByText('#103');
    expect(
      within(drawer2).queryByRole('button', { name: 'Archive Project' }),
    ).toBeNull();
    await user.click(within(drawer2).getByRole('button', { name: 'Close' }));

    // 3. Project leader without team_leader + ordinary member -> Archive Project hidden
    const teamSelect = screen.getByLabelText('Select Team');
    await user.selectOptions(teamSelect, '11');
    const tableBeta = await screen.findByRole('table');
    await user.click(
      within(tableBeta).getByRole('button', { name: 'Beta Leader Project' }),
    );
    const drawer3 = await screen.findByRole('dialog');
    await within(drawer3).findByText('End-to-end verification');
    expect(
      within(drawer3).queryByRole('button', { name: 'Archive Project' }),
    ).toBeNull();
    await user.click(within(drawer3).getByRole('button', { name: 'Close' }));

    await user.click(
      within(tableBeta).getByRole('button', { name: 'Beta Member Project' }),
    );
    const drawer4 = await screen.findByRole('dialog');
    await within(drawer4).findByRole('heading', {
      name: 'Beta Member Project',
    });
    await within(drawer4).findByText('#202');
    expect(
      within(drawer4).queryByRole('button', { name: 'Archive Project' }),
    ).toBeNull();
    await user.click(within(drawer4).getByRole('button', { name: 'Close' }));

    // 4. Team Owner without team_leader -> Archive Project hidden
    await user.selectOptions(teamSelect, '12');
    const tableOwner = await screen.findByRole('table');
    await user.click(
      within(tableOwner).getByRole('button', { name: 'Owner Scoped Project' }),
    );
    const drawer5 = await screen.findByRole('dialog');
    await within(drawer5).findByText('Owner without team_leader cannot archive.');
    expect(
      within(drawer5).queryByRole('button', { name: 'Archive Project' }),
    ).toBeNull();
    await user.click(within(drawer5).getByRole('button', { name: 'Close' }));

    // 5. Archived parent team even with team_leader -> Archive Project hidden
    await user.selectOptions(teamSelect, '13');
    const tableArchivedTeam = await screen.findByRole('table');
    await user.click(
      within(tableArchivedTeam).getByRole('button', {
        name: 'Legacy Team Project',
      }),
    );
    const drawer6 = await screen.findByRole('dialog');
    await within(drawer6).findByText('Under archived team.');
    expect(
      within(drawer6).queryByRole('button', { name: 'Archive Project' }),
    ).toBeNull();
  });

  it('opens inline confirmation without calling API, prevents drawer Escape/backdrop close while confirming, and restores focus on Cancel and Escape', async () => {
    const user = userEvent.setup();
    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projects: ALPHA_PROJECTS },
    });
    projectService.getProject.mockResolvedValueOnce({
      ok: true,
      data: { project: ALPHA_PROJECTS[0] },
    });
    projectService.listProjectMembers.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projectId: 101, members: [] },
    });

    const { container } = renderProjectsPage();

    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: 'Auth Hardening' }));

    const drawer = await screen.findByRole('dialog');
    const archiveTrigger = await within(drawer).findByRole('button', {
      name: 'Archive Project',
    });

    await user.click(archiveTrigger);
    expect(projectService.archiveProject).not.toHaveBeenCalled();

    const confirmRegion = await within(drawer).findByRole('region', {
      name: /Archive Auth Hardening\?/i,
    });
    expect(confirmRegion.textContent).toMatch(/permanently read-only/i);
    expect(confirmRegion.textContent).toMatch(/active project directory/i);
    expect(confirmRegion.textContent).toMatch(/membership history is preserved/i);
    expect(confirmRegion.textContent).toMatch(/pending project task requests/i);
    expect(confirmRegion.textContent).toMatch(/must be resolved first/i);

    const cancelBtn = within(confirmRegion).getByRole('button', {
      name: 'Cancel',
    });
    expect(document.activeElement).toBe(cancelBtn);

    // Backdrop click and Escape while confirming must not close drawer
    const backdrop = container.querySelector('.st-drawer-backdrop');
    expect(backdrop).toBeTruthy();
    fireEvent.click(backdrop);
    expect(screen.getByRole('dialog')).toBeTruthy();

    // Cancel closes confirmation without calling API and restores focus to Archive Project trigger
    await user.click(cancelBtn);
    expect(
      within(drawer).queryByRole('region', { name: /Archive Auth Hardening\?/i }),
    ).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.activeElement).toBe(archiveTrigger);
    expect(projectService.archiveProject).not.toHaveBeenCalled();

    // Reopen confirmation and press Escape: closes confirmation, keeps drawer open, restores focus
    await user.click(archiveTrigger);
    expect(
      await within(drawer).findByRole('region', {
        name: /Archive Auth Hardening\?/i,
      }),
    ).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(
      within(drawer).queryByRole('region', { name: /Archive Auth Hardening\?/i }),
    ).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.activeElement).toBe(archiveTrigger);
    expect(projectService.archiveProject).not.toHaveBeenCalled();
  });

  it('archives successfully, closes drawer, shows green status banner, reloads active list, prevents duplicate submits, blocks closing while pending, and never calls getProject for archived project', async () => {
    const user = userEvent.setup();
    const archiveDeferred = createDeferred();
    const refreshListDeferred = createDeferred();

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA, TEAM_BETA] },
    });
    projectService.listTeamProjects
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: ALPHA_PROJECTS },
      })
      .mockReturnValueOnce(refreshListDeferred.promise);
    projectService.getProject.mockResolvedValueOnce({
      ok: true,
      data: { project: ALPHA_PROJECTS[0] },
    });
    projectService.listProjectMembers.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projectId: 101, members: [] },
    });
    projectService.archiveProject.mockReturnValueOnce(archiveDeferred.promise);

    const { container } = renderProjectsPage();

    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: 'Auth Hardening' }));

    const drawer = await screen.findByRole('dialog');
    await user.click(
      await within(drawer).findByRole('button', { name: 'Archive Project' }),
    );
    const confirmRegion = await within(drawer).findByRole('region', {
      name: /Archive Auth Hardening\?/i,
    });
    const confirmBtn = within(confirmRegion).getByRole('button', {
      name: 'Confirm Archive',
    });

    // Rapid duplicate triggers before archive settles
    act(() => {
      confirmBtn.click();
      confirmBtn.click();
    });

    expect(projectService.archiveProject).toHaveBeenCalledTimes(1);
    expect(projectService.archiveProject).toHaveBeenCalledWith(101);

    // Controls disabled while archiving
    const archivingBtn = within(confirmRegion).getByRole('button', {
      name: 'Archiving...',
    });
    expect(archivingBtn.disabled).toBe(true);
    expect(within(confirmRegion).getByRole('button', { name: 'Cancel' }).disabled).toBe(
      true,
    );
    expect(
      within(drawer).getByRole('button', { name: 'Edit Project' }).disabled,
    ).toBe(true);
    expect(within(drawer).getByRole('button', { name: 'Close' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Create Project' }).disabled).toBe(
      true,
    );
    expect(screen.getByRole('button', { name: 'Refresh' }).disabled).toBe(true);
    expect(screen.getByLabelText('Select Team').disabled).toBe(true);

    // Escape and backdrop cannot close drawer or confirmation while archiving
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(container.querySelector('.st-drawer-backdrop'));
    expect(screen.getByRole('dialog')).toBeTruthy();

    await act(async () => {
      archiveDeferred.resolve({
        ok: true,
        status: 200,
        data: {
          project: {
            ...ALPHA_PROJECTS[0],
            status: 'archived',
            archivedAt: '2026-12-16T15:00:00.000Z',
          },
        },
      });
    });

    // Drawer closed cleanly without calling getProject() again
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(projectService.getProject).toHaveBeenCalledTimes(1);

    // Green role="status" banner announces archive + history preservation
    const statusAlerts = screen.getAllByRole('status');
    const archiveBanner = statusAlerts.find((el) =>
      el.textContent?.includes('Project Archived'),
    );
    expect(archiveBanner).toBeTruthy();
    expect(archiveBanner.className).toContain('st-auth-alert--green');
    expect(archiveBanner.textContent).toMatch(/membership history/i);

    await act(async () => {
      refreshListDeferred.resolve({
        ok: true,
        data: { teamId: 10, projects: [ALPHA_PROJECTS[1]] },
      });
    });

    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(2);
    expect(projectService.listTeamProjects).toHaveBeenLastCalledWith('10');
    const updatedTable = await screen.findByRole('table');
    expect(within(updatedTable).queryByText('Auth Hardening')).toBeNull();
    expect(within(updatedTable).getByText('Mobile Rollout')).toBeTruthy();
    expect(projectService.getProject).toHaveBeenCalledTimes(1);
  });

  it('handles 409 PROJECT_HAS_PENDING_REQUESTS, PROJECT_ARCHIVED, TEAM_ARCHIVED, 403, CSRF_EXPIRED, 503/network errors, and 401 session recovery without closing drawer', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: ALPHA_PROJECTS },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: [ALPHA_PROJECTS[1]] },
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'TEAM_ARCHIVED',
        message: 'Team is archived.',
      });
    projectService.getProject.mockResolvedValueOnce({
      ok: true,
      data: { project: ALPHA_PROJECTS[0] },
    });
    projectService.listProjectMembers.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projectId: 101, members: [] },
    });

    projectService.archiveProject
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'PROJECT_HAS_PENDING_REQUESTS',
        message: 'Cannot archive a project while pending project task requests exist.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        code: 'TEAM_LEADER_REQUIRED',
        message: 'Active Team Leader membership is required to archive a project.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        code: 'CSRF_EXPIRED',
        message: 'CSRF token expired.',
      })
      .mockResolvedValueOnce({
        ok: false,
        unavailable: true,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Database temporarily unavailable.',
      })
      .mockRejectedValueOnce(new Error('Network connection lost'))
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Authentication required.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'PROJECT_ARCHIVED',
        message: 'This project is archived and read-only.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'TEAM_ARCHIVED',
        message: 'This team is archived and read-only.',
      });

    renderProjectsPage({ refreshSession });

    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: 'Auth Hardening' }));
    const drawer = await screen.findByRole('dialog');
    await user.click(
      await within(drawer).findByRole('button', { name: 'Archive Project' }),
    );
    const confirmRegion = await within(drawer).findByRole('region', {
      name: /Archive Auth Hardening\?/i,
    });
    const confirmBtn = within(confirmRegion).getByRole('button', {
      name: 'Confirm Archive',
    });

    // 1. 409 PROJECT_HAS_PENDING_REQUESTS -> keeps drawer + confirmation open
    await user.click(confirmBtn);
    const pendingAlert = await within(confirmRegion).findByRole('alert');
    expect(pendingAlert.textContent).toMatch(/must be resolved first/i);
    expect(pendingAlert.textContent).toMatch(/PROJECT_HAS_PENDING_REQUESTS/);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(1);

    // 2. 403 TEAM_LEADER_REQUIRED
    await user.click(confirmBtn);
    const forbiddenAlert = await within(confirmRegion).findByRole('alert');
    expect(forbiddenAlert.textContent).toMatch(
      /Active Team Leader membership is required/i,
    );
    expect(forbiddenAlert.textContent).toMatch(/TEAM_LEADER_REQUIRED/);
    expect(screen.getByRole('dialog')).toBeTruthy();

    // 3. 403 CSRF_EXPIRED
    await user.click(confirmBtn);
    const csrfAlert = await within(confirmRegion).findByRole('alert');
    expect(csrfAlert.textContent).toMatch(/CSRF_EXPIRED/);
    expect(csrfAlert.textContent).toMatch(/try archiving again/i);

    // 4. 503 Service Unavailable
    await user.click(confirmBtn);
    const outageAlert = await within(confirmRegion).findByRole('alert');
    expect(outageAlert.textContent).toMatch(/Database temporarily unavailable/i);
    expect(outageAlert.textContent).toMatch(/SERVICE_UNAVAILABLE/);

    // 5. Rejected network error
    await user.click(confirmBtn);
    const netAlert = await within(confirmRegion).findByRole('alert');
    expect(netAlert.textContent).toMatch(/Network connection lost/i);

    // 6. 401 UNAUTHENTICATED -> calls refreshSession while mounted
    await user.click(confirmBtn);
    const unauthAlert = await within(confirmRegion).findByRole('alert');
    expect(unauthAlert.textContent).toMatch(/UNAUTHENTICATED/);
    expect(refreshSession).toHaveBeenCalledTimes(1);

    // 7. 409 PROJECT_ARCHIVED -> keeps drawer open, refreshes active directory
    await user.click(confirmBtn);
    const archivedAlert = await within(confirmRegion).findByRole('alert');
    expect(archivedAlert.textContent).toMatch(/PROJECT_ARCHIVED/);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(2);

    // 8. 409 TEAM_ARCHIVED -> keeps drawer open, refreshes directory
    await user.click(confirmBtn);
    const teamArchivedAlert = await within(confirmRegion).findByRole('alert');
    expect(teamArchivedAlert.textContent).toMatch(/TEAM_ARCHIVED/);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(3);
  });

  it('ignores deferred 200 and 401 archiveProject responses after unmount without calling refreshSession or reloading', async () => {
    const user = userEvent.setup();

    // Case A: deferred 200 after unmount
    const refreshA = vi.fn();
    const pending200 = createDeferred();
    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projects: ALPHA_PROJECTS },
    });
    projectService.getProject.mockResolvedValueOnce({
      ok: true,
      data: { project: ALPHA_PROJECTS[0] },
    });
    projectService.listProjectMembers.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projectId: 101, members: [] },
    });
    projectService.archiveProject.mockReturnValueOnce(pending200.promise);

    const viewA = renderProjectsPage({ refreshSession: refreshA });
    const tableA = await screen.findByRole('table');
    await user.click(within(tableA).getByRole('button', { name: 'Auth Hardening' }));
    const drawerA = await screen.findByRole('dialog');
    await user.click(
      await within(drawerA).findByRole('button', { name: 'Archive Project' }),
    );
    await user.click(
      within(drawerA).getByRole('button', { name: 'Confirm Archive' }),
    );
    expect(projectService.archiveProject).toHaveBeenCalledTimes(1);

    viewA.unmount();

    await act(async () => {
      pending200.resolve({
        ok: true,
        status: 200,
        data: {
          project: {
            ...ALPHA_PROJECTS[0],
            status: 'archived',
            archivedAt: '2026-12-16T15:00:00.000Z',
          },
        },
      });
    });

    expect(refreshA).not.toHaveBeenCalled();
    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(1);
    expect(projectService.getProject).toHaveBeenCalledTimes(1);

    // Case B: deferred 401 after unmount
    vi.resetAllMocks();
    const refreshB = vi.fn();
    const pending401 = createDeferred();
    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projects: ALPHA_PROJECTS },
    });
    projectService.getProject.mockResolvedValueOnce({
      ok: true,
      data: { project: ALPHA_PROJECTS[0] },
    });
    projectService.listProjectMembers.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projectId: 101, members: [] },
    });
    projectService.archiveProject.mockReturnValueOnce(pending401.promise);

    const viewB = renderProjectsPage({ refreshSession: refreshB });
    const tableB = await screen.findByRole('table');
    await user.click(within(tableB).getByRole('button', { name: 'Auth Hardening' }));
    const drawerB = await screen.findByRole('dialog');
    await user.click(
      await within(drawerB).findByRole('button', { name: 'Archive Project' }),
    );
    await user.click(
      within(drawerB).getByRole('button', { name: 'Confirm Archive' }),
    );
    expect(projectService.archiveProject).toHaveBeenCalledTimes(1);

    viewB.unmount();

    await act(async () => {
      pending401.resolve({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Expired after unmount',
      });
    });

    expect(refreshB).not.toHaveBeenCalled();
    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(1);
    expect(projectService.getProject).toHaveBeenCalledTimes(1);
  });
});

describe('ProjectsPage Phase 3C-5 Live Project Membership Management', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    teamService.listTeamDelegations.mockResolvedValue({
      ok: true,
      data: { delegations: [] },
    });
    collaborativeTaskService.listProjectTasks.mockResolvedValue({
      ok: true,
      data: { tasks: [] },
    });
    taskRequestService.listProjectTaskRequests.mockResolvedValue({
      ok: true,
      data: { requests: [] },
    });
  });

  const ACTIVE_TEAM_MEMBERS = [
    {
      membershipId: 22,
      teamId: 10,
      userId: 2,
      username: 'leader_two',
      displayName: 'Leader Two',
      teamRole: 'team_leader',
      status: 'active',
      isOwner: false,
      isTeamLeader: true,
      joinedAt: '2026-12-10T00:00:00.000Z',
    },
    {
      membershipId: 23,
      teamId: 10,
      userId: 3,
      username: 'alice_dev',
      displayName: 'Alice Dev',
      teamRole: 'team_member',
      status: 'active',
      isOwner: false,
      isTeamLeader: false,
      joinedAt: '2026-12-10T01:00:00.000Z',
    },
    {
      membershipId: 24,
      teamId: 10,
      userId: 4,
      username: 'bob_qa',
      displayName: 'Bob QA',
      teamRole: 'team_member',
      status: 'active',
      isOwner: false,
      isTeamLeader: false,
      joinedAt: '2026-12-10T02:00:00.000Z',
    },
    {
      membershipId: 25,
      teamId: 10,
      userId: 5,
      username: 'carol_ops',
      displayName: 'Carol Ops',
      teamRole: 'team_member',
      status: 'active',
      isOwner: false,
      isTeamLeader: false,
      joinedAt: '2026-12-10T03:00:00.000Z',
    },
  ];

  const PROJECT_ROSTER = [
    {
      membershipId: 501,
      projectId: 101,
      teamId: 10,
      teamMembershipId: 23,
      userId: 3,
      username: 'alice_dev',
      displayName: 'Alice Dev',
      projectRole: 'project_leader',
      status: 'active',
      isProjectLeader: true,
      joinedAt: '2026-12-11T00:00:00.000Z',
    },
    {
      membershipId: 502,
      projectId: 101,
      teamId: 10,
      teamMembershipId: 24,
      userId: 4,
      username: 'bob_qa',
      displayName: 'Bob QA',
      projectRole: 'project_member',
      status: 'active',
      isProjectLeader: false,
      joinedAt: '2026-12-11T01:00:00.000Z',
    },
  ];

  it('enforces role-based visibility for Add Member, role change, and removal controls across Team Leader, Project Leader, Project Member, Team Owner, archived team, and archived project', async () => {
    const user = userEvent.setup();
    const ownerMemberTeam = {
      id: 12,
      name: 'Owner Only Team',
      slug: 'owner-only',
      ownerUserId: 2,
      timezone: 'UTC',
      status: 'active',
      membership: {
        id: 35,
        teamRole: 'team_member',
        status: 'active',
        isOwner: true,
        isTeamLeader: false,
        joinedAt: '2026-12-10T00:00:00.000Z',
      },
    };
    const archivedTeam = {
      id: 13,
      name: 'Archived Team',
      slug: 'archived-team',
      ownerUserId: 1,
      timezone: 'UTC',
      status: 'archived',
      membership: {
        id: 36,
        teamRole: 'team_leader',
        status: 'active',
        isOwner: false,
        isTeamLeader: true,
        joinedAt: '2026-12-10T00:00:00.000Z',
      },
    };
    const betaLeaderProj = {
      ...BETA_PROJECTS[0],
      id: 201,
      name: 'Beta Project Leader Scope',
      membership: {
        id: 301,
        projectRole: 'project_leader',
        status: 'active',
        isProjectLeader: true,
        joinedAt: '2026-12-12T01:05:00.000Z',
      },
    };
    const betaMemberProj = {
      ...BETA_PROJECTS[0],
      id: 202,
      name: 'Beta Ordinary Member Scope',
    };
    const ownerProj = {
      id: 301,
      teamId: 12,
      name: 'Owner Member Only Project',
      description: 'Owner without team_leader',
      timezone: null,
      status: 'active',
      createdBy: 1,
      createdAt: '2026-12-12T01:00:00.000Z',
      updatedAt: '2026-12-14T10:00:00.000Z',
      archivedAt: null,
      membership: {
        id: 401,
        projectRole: 'project_member',
        status: 'active',
        joinedAt: '2026-12-12T01:05:00.000Z',
      },
    };
    const archivedAlphaProj = {
      ...ALPHA_PROJECTS[0],
      id: 103,
      name: 'Archived Alpha Project',
      status: 'archived',
      archivedAt: '2026-12-15T12:00:00.000Z',
    };
    const archivedTeamProj = {
      id: 401,
      teamId: 13,
      name: 'Legacy Archived Team Proj',
      description: 'Archived parent team',
      timezone: null,
      status: 'active',
      createdBy: 2,
      createdAt: '2026-12-12T01:00:00.000Z',
      updatedAt: '2026-12-14T10:00:00.000Z',
      archivedAt: null,
      membership: null,
    };

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA, TEAM_BETA, ownerMemberTeam, archivedTeam] },
    });
    projectService.listTeamProjects
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: [ALPHA_PROJECTS[0], archivedAlphaProj] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 11, projects: [betaLeaderProj, betaMemberProj] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 12, projects: [ownerProj] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 13, projects: [archivedTeamProj] },
      });

    projectService.getProject
      .mockResolvedValueOnce({ ok: true, data: { project: ALPHA_PROJECTS[0] } })
      .mockResolvedValueOnce({ ok: true, data: { project: archivedAlphaProj } })
      .mockResolvedValueOnce({ ok: true, data: { project: betaLeaderProj } })
      .mockResolvedValueOnce({ ok: true, data: { project: betaMemberProj } })
      .mockResolvedValueOnce({ ok: true, data: { project: ownerProj } })
      .mockResolvedValueOnce({ ok: true, data: { project: archivedTeamProj } });

    projectService.listProjectMembers.mockResolvedValue({
      ok: true,
      data: { members: PROJECT_ROSTER },
    });

    renderProjectsPage();

    // 1. Active Team Leader -> sees Add Member, Change Role, and Remove buttons
    const tableAlpha = await screen.findByRole('table');
    await user.click(
      within(tableAlpha).getByRole('button', { name: 'Auth Hardening' }),
    );
    const d1 = await screen.findByRole('dialog');
    expect(
      await within(d1).findByRole('button', { name: 'Add Member' }),
    ).toBeTruthy();
    expect(
      within(d1).getByRole('button', { name: 'Change to Project Member' }),
    ).toBeTruthy();
    expect(
      within(d1).getByRole('button', { name: 'Promote to Project Leader' }),
    ).toBeTruthy();
    expect(within(d1).getAllByRole('button', { name: 'Remove' }).length).toBe(2);
    await user.click(within(d1).getByRole('button', { name: 'Close' }));

    // 2. Archived project -> all member write buttons hidden
    await user.click(
      within(tableAlpha).getByRole('button', { name: 'Archived Alpha Project' }),
    );
    const d2 = await screen.findByRole('dialog');
    await within(d2).findByRole('heading', { name: 'Archived Alpha Project' });
    expect(within(d2).queryByRole('button', { name: 'Add Member' })).toBeNull();
    expect(within(d2).queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(
      within(d2).queryByRole('button', { name: /Promote|Change to Project/i }),
    ).toBeNull();
    await user.click(within(d2).getByRole('button', { name: 'Close' }));

    // 3. Project Leader without Team Leader -> Add Member ONLY (no Role/Remove)
    const teamSelect = screen.getByLabelText('Select Team');
    await user.selectOptions(teamSelect, '11');
    const tableBeta = await screen.findByRole('table');
    await user.click(
      within(tableBeta).getByRole('button', {
        name: 'Beta Project Leader Scope',
      }),
    );
    const d3 = await screen.findByRole('dialog');
    expect(
      await within(d3).findByRole('button', { name: 'Add Member' }),
    ).toBeTruthy();
    expect(within(d3).queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(
      within(d3).queryByRole('button', { name: /Promote|Change to Project/i }),
    ).toBeNull();
    await user.click(within(d3).getByRole('button', { name: 'Close' }));

    // 4. Ordinary Project Member -> read-only member list
    await user.click(
      within(tableBeta).getByRole('button', {
        name: 'Beta Ordinary Member Scope',
      }),
    );
    const d4 = await screen.findByRole('dialog');
    await within(d4).findByRole('heading', { name: 'Beta Ordinary Member Scope' });
    expect(within(d4).queryByRole('button', { name: 'Add Member' })).toBeNull();
    expect(within(d4).queryByRole('button', { name: 'Remove' })).toBeNull();
    await user.click(within(d4).getByRole('button', { name: 'Close' }));

    // 5. Team Owner without Team Leader -> read-only member list
    await user.selectOptions(teamSelect, '12');
    const tableOwner = await screen.findByRole('table');
    await user.click(
      within(tableOwner).getByRole('button', {
        name: 'Owner Member Only Project',
      }),
    );
    const d5 = await screen.findByRole('dialog');
    await within(d5).findByRole('heading', { name: 'Owner Member Only Project' });
    expect(within(d5).queryByRole('button', { name: 'Add Member' })).toBeNull();
    expect(within(d5).queryByRole('button', { name: 'Remove' })).toBeNull();
    await user.click(within(d5).getByRole('button', { name: 'Close' }));

    // 6. Archived Team even with Team Leader -> read-only member list
    await user.selectOptions(teamSelect, '13');
    const tableArchived = await screen.findByRole('table');
    await user.click(
      within(tableArchived).getByRole('button', {
        name: 'Legacy Archived Team Proj',
      }),
    );
    const d6 = await screen.findByRole('dialog');
    await within(d6).findByRole('heading', { name: 'Legacy Archived Team Proj' });
    expect(within(d6).queryByRole('button', { name: 'Add Member' })).toBeNull();
    expect(within(d6).queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('handles Add Member candidate loading, error/retry, empty candidates, role restrictions, validation, duplicate lock, and 201 refresh', async () => {
    const user = userEvent.setup();
    const candidatesDeferred = createDeferred();
    const addDeferred = createDeferred();

    const updatedRosterAfterAdd = [
      ...PROJECT_ROSTER,
      {
        membershipId: 503,
        projectId: 101,
        teamId: 10,
        teamMembershipId: 25,
        userId: 5,
        username: 'carol_ops',
        displayName: 'Carol Ops',
        projectRole: 'project_member',
        status: 'active',
        isProjectLeader: false,
        joinedAt: '2026-12-16T08:00:00.000Z',
      },
    ];

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    teamService.listTeamMembers
      .mockReturnValueOnce(candidatesDeferred.promise)
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, members: ACTIVE_TEAM_MEMBERS.slice(1, 3) }, // Only Alice + Bob, already in project -> empty candidates
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, members: ACTIVE_TEAM_MEMBERS },
      });

    projectService.listTeamProjects
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: ALPHA_PROJECTS },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: ALPHA_PROJECTS },
      });

    projectService.getProject
      .mockResolvedValueOnce({ ok: true, data: { project: ALPHA_PROJECTS[0] } })
      .mockResolvedValueOnce({ ok: true, data: { project: ALPHA_PROJECTS[0] } });

    projectService.listProjectMembers
      .mockResolvedValueOnce({ ok: true, data: { members: PROJECT_ROSTER } })
      .mockResolvedValueOnce({ ok: true, data: { members: updatedRosterAfterAdd } });

    projectService.addProjectMember.mockReturnValueOnce(addDeferred.promise);

    renderProjectsPage();

    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: 'Auth Hardening' }));
    const drawer = await screen.findByRole('dialog');

    const addTrigger = await within(drawer).findByRole('button', {
      name: 'Add Member',
    });
    await user.click(addTrigger);

    // Loading state for candidates
    const addRegion = await within(drawer).findByRole('region', {
      name: 'Add Project Member',
    });
    expect(
      within(addRegion).getByText('Loading eligible parent team members...'),
    ).toBeTruthy();

    // Candidate load fails -> error + Retry
    await act(async () => {
      candidatesDeferred.resolve({
        ok: false,
        unavailable: true,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Team roster unavailable.',
      });
    });

    expect(await within(addRegion).findByRole('alert')).toBeTruthy();
    await user.click(within(addRegion).getByRole('button', { name: 'Retry' }));

    // Second fetch returns only existing project members -> empty eligible state
    expect(
      await within(addRegion).findByText(
        /All active members of Core Engineering are already active members/i,
      ),
    ).toBeTruthy();

    // Cancel restores focus to Add Member trigger without API call
    await user.click(within(addRegion).getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(addTrigger);

    // Open again with eligible candidates (Leader Two #2 and Carol Ops #5)
    await user.click(addTrigger);
    const addRegion2 = await within(drawer).findByRole('region', {
      name: 'Add Project Member',
    });
    const userSelect = await within(addRegion2).findByLabelText('Team Member');
    const optionsText = Array.from(userSelect.options).map((o) => o.textContent);
    expect(optionsText.some((t) => t.includes('Alice Dev'))).toBe(false);
    expect(optionsText.some((t) => t.includes('Bob QA'))).toBe(false);
    expect(optionsText.some((t) => t.includes('Carol Ops'))).toBe(true);

    // Existing Project Leader prevents adding another Project Leader
    const roleSelect = within(addRegion2).getByLabelText('Project Role');
    expect(roleSelect.disabled).toBe(true);
    expect(addRegion2.textContent).toMatch(
      /active Project Leader \(Alice Dev\) already exists/i,
    );

    // Empty candidate validation & > 500 reason validation
    const confirmBtn = within(addRegion2).getByRole('button', {
      name: 'Confirm Add Member',
    });
    await user.click(confirmBtn);
    expect(
      await within(addRegion2).findByText(
        'Select an eligible parent team member to add.',
      ),
    ).toBeTruthy();

    await user.selectOptions(userSelect, '5');
    const reasonInput = within(addRegion2).getByLabelText('Reason (Optional)');
    fireEvent.change(reasonInput, { target: { value: 'a'.repeat(501) } });
    await user.click(confirmBtn);
    expect(
      await within(addRegion2).findByText(
        'Reason must be 500 characters or fewer.',
      ),
    ).toBeTruthy();
    expect(projectService.addProjectMember).not.toHaveBeenCalled();

    // Valid submit with duplicate-click protection
    fireEvent.change(reasonInput, { target: { value: '  Backend sprint coverage  ' } });
    act(() => {
      confirmBtn.click();
      confirmBtn.click();
    });

    expect(projectService.addProjectMember).toHaveBeenCalledTimes(1);
    expect(projectService.addProjectMember).toHaveBeenCalledWith(101, {
      userId: 5,
      projectRole: 'project_member',
      reason: 'Backend sprint coverage',
    });
    expect(
      within(addRegion2).getByRole('button', { name: 'Adding...' }).disabled,
    ).toBe(true);

    await act(async () => {
      addDeferred.resolve({
        ok: true,
        status: 201,
        data: {
          ok: true,
          readded: false,
          membership: {
            id: 503,
            projectId: 101,
            teamId: 10,
            userId: 5,
            projectRole: 'project_member',
            status: 'active',
          },
        },
      });
    });

    // Drawer stays open, green banner shown, detail & list refreshed
    expect(screen.getByRole('dialog')).toBeTruthy();
    const banner = await within(drawer).findByText(/Project Member Added/i);
    expect(banner.closest('[role="status"]').textContent).toMatch(/Carol Ops/i);
    expect(await within(drawer).findByText('Carol Ops')).toBeTruthy();
    expect(projectService.getProject).toHaveBeenCalledTimes(2);
    expect(projectService.listProjectMembers).toHaveBeenCalledTimes(2);
    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(2);
  });

  it('restricts Project Leader (non-Team Leader) to adding project_member only, allows Team Leader to add project_leader when none active, and handles add errors and unmount safety', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();

    // 1. Project Leader without Team Leader
    const betaLeaderProj = {
      ...BETA_PROJECTS[0],
      id: 201,
      name: 'Beta Leader Proj',
      membership: {
        id: 301,
        projectRole: 'project_leader',
        status: 'active',
        isProjectLeader: true,
        joinedAt: '2026-12-12T01:05:00.000Z',
      },
    };
    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_BETA, TEAM_ALPHA] },
    });
    projectService.listTeamProjects
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 11, projects: [betaLeaderProj] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: ALPHA_PROJECTS },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { teamId: 10, projects: [ALPHA_PROJECTS[1]] },
      });

    teamService.listTeamMembers
      .mockResolvedValueOnce({ ok: true, data: { teamId: 11, members: ACTIVE_TEAM_MEMBERS } })
      .mockResolvedValueOnce({ ok: true, data: { teamId: 10, members: ACTIVE_TEAM_MEMBERS } });

    projectService.getProject
      .mockResolvedValueOnce({ ok: true, data: { project: betaLeaderProj } })
      .mockResolvedValueOnce({ ok: true, data: { project: ALPHA_PROJECTS[0] } });
    projectService.listProjectMembers
      .mockResolvedValueOnce({ ok: true, data: { members: [PROJECT_ROSTER[0]] } })
      .mockResolvedValueOnce({ ok: true, data: { members: [] } }); // No active leader yet on Team Alpha

    projectService.addProjectMember
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'TEAM_MEMBERSHIP_REQUIRED',
        message: 'Target user must hold an active team membership.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'ALREADY_PROJECT_MEMBER',
        message: 'Already a project member.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'PROJECT_LEADER_ALREADY_EXISTS',
        message: 'Project already has an active Project Leader.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        code: 'TEAM_LEADER_REQUIRED',
        message: 'Only active Team Leader can appoint leader.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        code: 'CSRF_EXPIRED',
        message: 'CSRF token expired.',
      })
      .mockResolvedValueOnce({
        ok: false,
        unavailable: true,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Service busy.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Session expired.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'PROJECT_ARCHIVED',
        message: 'Project is archived.',
      });

    const view1 = renderProjectsPage({ refreshSession });
    const tableBeta = await screen.findByRole('table');
    await user.click(
      within(tableBeta).getByRole('button', { name: 'Beta Leader Proj' }),
    );
    const drawerBeta = await screen.findByRole('dialog');
    await user.click(
      await within(drawerBeta).findByRole('button', { name: 'Add Member' }),
    );
    const betaAddRegion = await within(drawerBeta).findByRole('region', {
      name: 'Add Project Member',
    });
    const betaRoleSelect = within(betaAddRegion).getByLabelText('Project Role');
    expect(betaRoleSelect.disabled).toBe(true);
    expect(Array.from(betaRoleSelect.options).map((o) => o.value)).toEqual([
      'project_member',
    ]);
    await user.click(within(betaAddRegion).getByRole('button', { name: 'Cancel' }));
    await user.click(within(drawerBeta).getByRole('button', { name: 'Close' }));

    // 2. Switch to Team Alpha (Team Leader + 0 existing project members -> Project Leader option enabled)
    await user.selectOptions(screen.getByLabelText('Select Team'), '10');
    const tableAlpha = await screen.findByRole('table');
    await user.click(
      within(tableAlpha).getByRole('button', { name: 'Auth Hardening' }),
    );
    const drawerAlpha = await screen.findByRole('dialog');
    await user.click(
      await within(drawerAlpha).findByRole('button', { name: 'Add Member' }),
    );
    const alphaAddRegion = await within(drawerAlpha).findByRole('region', {
      name: 'Add Project Member',
    });
    const alphaRoleSelect = within(alphaAddRegion).getByLabelText('Project Role');
    expect(alphaRoleSelect.disabled).toBe(false);
    expect(Array.from(alphaRoleSelect.options).map((o) => o.value)).toEqual([
      'project_member',
      'project_leader',
    ]);
    await user.selectOptions(
      within(alphaAddRegion).getByLabelText('Team Member'),
      '5',
    );
    await user.selectOptions(alphaRoleSelect, 'project_leader');

    const submitAdd = within(alphaAddRegion).getByRole('button', {
      name: 'Confirm Add Member',
    });
    for (const expectedCode of [
      'TEAM_MEMBERSHIP_REQUIRED',
      'ALREADY_PROJECT_MEMBER',
      'PROJECT_LEADER_ALREADY_EXISTS',
      'TEAM_LEADER_REQUIRED',
      'CSRF_EXPIRED',
      'SERVICE_UNAVAILABLE',
      'UNAUTHENTICATED',
      'PROJECT_ARCHIVED',
    ]) {
      await user.click(submitAdd);
      const errorMatch = await within(alphaAddRegion).findByText(
        new RegExp(expectedCode),
      );
      expect(errorMatch.closest('[role="alert"]')).toBeTruthy();
    }
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(3); // 1 initial beta + 1 alpha + 1 PROJECT_ARCHIVED refresh
    expect(projectService.getProject).toHaveBeenCalledTimes(2); // Never called getProject again for archived project

    // 3. Unmount safety during deferred addProjectMember
    const pendingUnmountAdd = createDeferred();
    projectService.addProjectMember.mockReturnValueOnce(pendingUnmountAdd.promise);
    await user.click(submitAdd);
    expect(projectService.addProjectMember).toHaveBeenCalledTimes(9);
    view1.unmount();

    await act(async () => {
      pendingUnmountAdd.resolve({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Late 401',
      });
    });
    expect(refreshSession).toHaveBeenCalledTimes(1);
  });

  it('handles Change Project Member Role promotion, demotion, incumbent leader replacement notice, replacedLeaderUserId banner, validation, duplicate lock, errors, and unmount safety', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();
    const roleDeferred = createDeferred();

    const updatedRosterPromoted = [
      { ...PROJECT_ROSTER[0], projectRole: 'project_member', isProjectLeader: false },
      { ...PROJECT_ROSTER[1], projectRole: 'project_leader', isProjectLeader: true },
    ];

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects
      .mockResolvedValueOnce({ ok: true, data: { teamId: 10, projects: ALPHA_PROJECTS } })
      .mockResolvedValueOnce({ ok: true, data: { teamId: 10, projects: ALPHA_PROJECTS } });
    projectService.getProject
      .mockResolvedValueOnce({ ok: true, data: { project: ALPHA_PROJECTS[0] } })
      .mockResolvedValueOnce({ ok: true, data: { project: ALPHA_PROJECTS[0] } });
    projectService.listProjectMembers
      .mockResolvedValueOnce({ ok: true, data: { members: PROJECT_ROSTER } })
      .mockResolvedValueOnce({ ok: true, data: { members: updatedRosterPromoted } });

    projectService.changeProjectMemberRole
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'TEAM_ARCHIVED',
        message: 'Parent team is archived.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Session expired.',
      })
      .mockReturnValueOnce(roleDeferred.promise);

    const view = renderProjectsPage({ refreshSession });
    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: 'Auth Hardening' }));
    const drawer = await screen.findByRole('dialog');

    const promoteBtn = await within(drawer).findByRole('button', {
      name: 'Promote to Project Leader',
    });
    await user.click(promoteBtn);

    const roleRegion = await within(drawer).findByRole('region', {
      name: /Promote Bob QA to Project Leader\?/i,
    });
    // Shows incumbent Project Leader atomic demotion warning
    expect(roleRegion.textContent).toMatch(
      /Alice Dev is currently the active Project Leader and will be demoted/i,
    );

    // Escape closes confirmation, keeps drawer open, restores focus to Promote trigger
    await user.keyboard('{Escape}');
    expect(
      within(drawer).queryByRole('region', {
        name: /Promote Bob QA to Project Leader\?/i,
      }),
    ).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.activeElement).toBe(promoteBtn);

    // Reopen and validate > 500 char reason
    await user.click(promoteBtn);
    const roleRegion2 = await within(drawer).findByRole('region', {
      name: /Promote Bob QA to Project Leader\?/i,
    });
    const reasonInput = within(roleRegion2).getByLabelText('Reason (Optional)');
    fireEvent.change(reasonInput, { target: { value: 'r'.repeat(501) } });
    const confirmBtn = within(roleRegion2).getByRole('button', {
      name: 'Confirm Role Change',
    });
    await user.click(confirmBtn);
    expect(
      await within(roleRegion2).findByText(
        'Reason must be 500 characters or fewer.',
      ),
    ).toBeTruthy();
    expect(projectService.changeProjectMemberRole).not.toHaveBeenCalled();

    // Error handling: 409 TEAM_ARCHIVED + 401 UNAUTHENTICATED
    fireEvent.change(reasonInput, { target: { value: 'Lead handoff' } });
    await user.click(confirmBtn);
    expect(
      (await within(roleRegion2).findByText(/TEAM_ARCHIVED/)).closest('[role="alert"]'),
    ).toBeTruthy();
    await user.click(confirmBtn);
    expect(
      (await within(roleRegion2).findByText(/UNAUTHENTICATED/)).closest('[role="alert"]'),
    ).toBeTruthy();
    expect(refreshSession).toHaveBeenCalledTimes(1);

    // Duplicate lock & deferred 200 success with replacedLeaderUserId
    act(() => {
      confirmBtn.click();
      confirmBtn.click();
    });
    expect(projectService.changeProjectMemberRole).toHaveBeenCalledTimes(3);
    expect(projectService.changeProjectMemberRole).toHaveBeenLastCalledWith(
      101,
      4,
      { projectRole: 'project_leader', reason: 'Lead handoff' },
    );

    await act(async () => {
      roleDeferred.resolve({
        ok: true,
        status: 200,
        data: {
          ok: true,
          projectId: 101,
          changed: true,
          replacedLeaderUserId: 3,
          membership: {
            id: 502,
            projectId: 101,
            teamId: 10,
            userId: 4,
            projectRole: 'project_leader',
            status: 'active',
          },
        },
      });
    });

    const banner = await within(drawer).findByText(/Project Role Updated/i);
    const statusBox = banner.closest('[role="status"]');
    expect(statusBox.textContent).toMatch(/Bob QA is now Project Leader/i);
    expect(statusBox.textContent).toMatch(/Alice Dev \(User #3\) was demoted/i);
    expect(statusBox.textContent).toMatch(/Replaced leader user ID: #3/i);

    // Also verify demotion flow & unmount safety
    const demoteBtn = await within(drawer).findByRole('button', {
      name: 'Change to Project Member',
    });
    const pendingUnmountRole = createDeferred();
    projectService.changeProjectMemberRole.mockReturnValueOnce(
      pendingUnmountRole.promise,
    );
    await user.click(demoteBtn);
    const demoteRegion = await within(drawer).findByRole('region', {
      name: /Change Bob QA to Project Member\?/i,
    });
    await user.click(
      within(demoteRegion).getByRole('button', { name: 'Confirm Role Change' }),
    );
    expect(projectService.changeProjectMemberRole).toHaveBeenCalledTimes(4);
    view.unmount();

    await act(async () => {
      pendingUnmountRole.resolve({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Expired',
      });
    });
    expect(refreshSession).toHaveBeenCalledTimes(1);
  });

  it('handles Remove Project Member with Project Leader replacement, interactive task handover, sole-member removal without replacementLeaderUserId, validation, duplicate lock, 409 conflicts, and unmount safety', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();
    const tasksDeferred = createDeferred();
    const removeDeferred = createDeferred();

    const aliceOpenTasks = [
      {
        id: 701,
        title: 'Finalize API rate limits',
        status: 'in_progress',
        priority: 'high',
        dueDate: '2026-12-20',
        isArchived: false,
        assignee: { userId: 3, username: 'alice_dev', displayName: 'Alice Dev' },
      },
      {
        id: 702,
        title: 'Already completed audit',
        status: 'completed',
        priority: 'low',
        dueDate: null,
        isArchived: false,
        assignee: { userId: 3, username: 'alice_dev', displayName: 'Alice Dev' },
      },
      {
        id: 703,
        title: 'Someone else task',
        status: 'pending',
        priority: 'medium',
        dueDate: null,
        isArchived: false,
        assignee: { userId: 4, username: 'bob_qa', displayName: 'Bob QA' },
      },
    ];

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects
      .mockResolvedValueOnce({ ok: true, data: { teamId: 10, projects: ALPHA_PROJECTS } })
      .mockResolvedValueOnce({ ok: true, data: { teamId: 10, projects: ALPHA_PROJECTS } })
      .mockResolvedValueOnce({ ok: true, data: { teamId: 10, projects: ALPHA_PROJECTS } });
    projectService.getProject
      .mockResolvedValueOnce({ ok: true, data: { project: ALPHA_PROJECTS[0] } })
      .mockResolvedValueOnce({ ok: true, data: { project: ALPHA_PROJECTS[0] } })
      .mockResolvedValueOnce({ ok: true, data: { project: ALPHA_PROJECTS[0] } });
    projectService.listProjectMembers
      .mockResolvedValueOnce({ ok: true, data: { members: PROJECT_ROSTER } })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          members: [
            {
              ...PROJECT_ROSTER[1],
              projectRole: 'project_leader',
              isProjectLeader: true,
            },
          ],
        },
      })
      .mockResolvedValueOnce({ ok: true, data: { members: [] } });

    projectService.listProjectTasks
      .mockReturnValueOnce(tasksDeferred.promise)
      .mockResolvedValueOnce({
        ok: false,
        unavailable: true,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Task service down.',
      })
      .mockResolvedValueOnce({ ok: true, data: { tasks: aliceOpenTasks } })
      .mockResolvedValueOnce({ ok: true, data: { tasks: aliceOpenTasks } })
      .mockResolvedValueOnce({ ok: true, data: { tasks: [] } });

    projectService.removeProjectMember
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'TASK_HANDOVER_REQUIRED',
        message: 'Incomplete task handover missing.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'PROJECT_LEADER_REPLACEMENT_REQUIRED',
        message: 'Replacement leader required.',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Auth required.',
      })
      .mockReturnValueOnce(removeDeferred.promise)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: {
          ok: true,
          teamId: 10,
          projectId: 101,
          removedUserId: 4,
          replacedLeaderUserId: null,
          reassignedTaskIds: [],
          cancelledRequestIds: [],
        },
      });

    const { container } = renderProjectsPage({ refreshSession });
    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: 'Auth Hardening' }));
    const drawer = await screen.findByRole('dialog');

    const aliceRow = (await within(drawer).findByText('Alice Dev')).closest('li');
    const removeAliceBtn = within(aliceRow).getByRole('button', { name: 'Remove' });
    await user.click(removeAliceBtn);

    const removeRegion = await within(drawer).findByRole('region', {
      name: /Remove Alice Dev from Auth Hardening\?/i,
    });
    expect(
      within(removeRegion).getByText(
        'Checking incomplete project task assignments...',
      ),
    ).toBeTruthy();

    // Drawer Escape & backdrop blocked while removal confirmation open
    fireEvent.click(container.querySelector('.st-drawer-backdrop'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(
      within(drawer).queryByRole('region', {
        name: /Remove Alice Dev from Auth Hardening\?/i,
      }),
    ).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.activeElement).toBe(removeAliceBtn);

    // Resolving the cancelled first task check must remain ignored
    await act(async () => {
      tasksDeferred.resolve({
        ok: false,
        unavailable: true,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Cancelled stale task check.',
      });
    });

    // Reopen Alice removal: second task fetch fails with 503 -> Retry -> loads tasks
    await user.click(removeAliceBtn);
    const removeRegion2 = await within(drawer).findByRole('region', {
      name: /Remove Alice Dev from Auth Hardening\?/i,
    });
    const taskCheckAlert = await within(removeRegion2).findByRole('alert');
    expect(taskCheckAlert.textContent).toMatch(/Task service down/i);
    await user.click(
      within(removeRegion2).getByRole('button', { name: 'Retry Task Check' }),
    );

    // Only incomplete assigned task (#701) renders; #702 completed & #703 Bob's excluded
    expect(
      await within(removeRegion2).findByText('Finalize API rate limits (#701)'),
    ).toBeTruthy();
    expect(within(removeRegion2).queryByText(/Already completed audit/)).toBeNull();
    expect(within(removeRegion2).queryByText(/Someone else task/)).toBeNull();

    // Required replacement leader + handover validation before submission
    const confirmRemoveBtn = within(removeRegion2).getByRole('button', {
      name: 'Confirm Remove Member',
    });
    await user.click(confirmRemoveBtn);
    expect(
      await within(removeRegion2).findByText(
        /Select an eligible replacement Project Leader/i,
      ),
    ).toBeTruthy();
    expect(
      within(removeRegion2).getByText(
        /Select an eligible replacement assignee for this task/i,
      ),
    ).toBeTruthy();
    expect(projectService.removeProjectMember).not.toHaveBeenCalled();

    // Select replacement leader (Bob #4), handover assignee (Bob #4), and reason
    const leaderSelect = within(removeRegion2).getByLabelText(
      'Replacement Project Leader',
    );
    const handoverSelect = within(removeRegion2).getByLabelText(
      'Handover Assignee for Finalize API rate limits',
    );
    const reasonInput = within(removeRegion2).getByLabelText('Reason (Optional)');
    await user.selectOptions(leaderSelect, '4');
    await user.selectOptions(handoverSelect, '4');
    fireEvent.change(reasonInput, { target: { value: 'Reassigned squad' } });

    // Simulate 409 TASK_HANDOVER_REQUIRED -> preserves selections, reloads task check
    await user.click(confirmRemoveBtn);
    expect(
      (
        await within(removeRegion2).findByText(/TASK_HANDOVER_REQUIRED/)
      ).closest('[role="alert"]'),
    ).toBeTruthy();
    expect(leaderSelect.value).toBe('4');
    expect(handoverSelect.value).toBe('4');
    expect(reasonInput.value).toBe('Reassigned squad');

    // Simulate 409 PROJECT_LEADER_REPLACEMENT_REQUIRED and 401 UNAUTHENTICATED
    await user.click(confirmRemoveBtn);
    expect(
      (
        await within(removeRegion2).findByText(
          /PROJECT_LEADER_REPLACEMENT_REQUIRED/,
        )
      ).closest('[role="alert"]'),
    ).toBeTruthy();
    await user.click(confirmRemoveBtn);
    expect(
      (await within(removeRegion2).findByText(/UNAUTHENTICATED/)).closest(
        '[role="alert"]',
      ),
    ).toBeTruthy();
    expect(refreshSession).toHaveBeenCalledTimes(1);

    // Duplicate lock & deferred 200 success with full response summary
    act(() => {
      confirmRemoveBtn.click();
      confirmRemoveBtn.click();
    });
    expect(projectService.removeProjectMember).toHaveBeenCalledTimes(4);
    expect(projectService.removeProjectMember).toHaveBeenLastCalledWith(
      101,
      3,
      {
        reason: 'Reassigned squad',
        replacementLeaderUserId: 4,
        taskHandovers: { 701: 4 },
      },
    );

    await act(async () => {
      removeDeferred.resolve({
        ok: true,
        status: 200,
        data: {
          ok: true,
          teamId: 10,
          projectId: 101,
          removedUserId: 3,
          replacedLeaderUserId: 4,
          reassignedTaskIds: [701],
          cancelledRequestIds: [901],
        },
      });
    });

    const summaryTitle = await within(drawer).findByText(
      'Project Member Removed',
    );
    const summaryBox = summaryTitle.closest('[role="status"]');
    expect(summaryBox.textContent).toMatch(/Removed member: Alice Dev \(User #3\)/i);
    expect(summaryBox.textContent).toMatch(/Replacement Project Leader: Bob QA \(User #4\)/i);
    expect(summaryBox.textContent).toMatch(/Reassigned tasks \(1\): #701/i);
    expect(summaryBox.textContent).toMatch(/Cancelled pending requests \(1\): #901/i);

    // Sole remaining member removal (Bob) does NOT send replacementLeaderUserId
    const bobRow = (await within(drawer).findByText('Bob QA')).closest('li');
    await user.click(within(bobRow).getByRole('button', { name: 'Remove' }));
    const removeBobRegion = await within(drawer).findByRole('region', {
      name: /Remove Bob QA from Auth Hardening\?/i,
    });
    expect(
      await within(removeBobRegion).findByText(
        /sole active project member does not require a replacement Project Leader/i,
      ),
    ).toBeTruthy();
    expect(
      await within(removeBobRegion).findByText(
        /No incomplete project tasks are currently assigned/i,
      ),
    ).toBeTruthy();
    expect(
      within(removeBobRegion).queryByLabelText('Replacement Project Leader'),
    ).toBeNull();

    await user.click(
      within(removeBobRegion).getByRole('button', {
        name: 'Confirm Remove Member',
      }),
    );
    expect(projectService.removeProjectMember).toHaveBeenCalledTimes(5);
    const solePayload = projectService.removeProjectMember.mock.calls[4][2];
    expect(
      Object.prototype.hasOwnProperty.call(solePayload, 'replacementLeaderUserId'),
    ).toBe(false);
    expect(
      Object.prototype.hasOwnProperty.call(solePayload, 'taskHandovers'),
    ).toBe(false);
  });

  it('ignores deferred removeProjectMember 401/200 responses after unmount without calling refreshSession or reloading', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();
    const pendingRemove = createDeferred();

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [TEAM_ALPHA] },
    });
    projectService.listTeamProjects.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projects: ALPHA_PROJECTS },
    });
    projectService.getProject.mockResolvedValueOnce({
      ok: true,
      data: { project: ALPHA_PROJECTS[0] },
    });
    projectService.listProjectMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: [PROJECT_ROSTER[1]] },
    });
    projectService.listProjectTasks.mockResolvedValueOnce({
      ok: true,
      data: { tasks: [] },
    });
    projectService.removeProjectMember.mockReturnValueOnce(pendingRemove.promise);

    const view = renderProjectsPage({ refreshSession });
    const table = await screen.findByRole('table');
    await user.click(within(table).getByRole('button', { name: 'Auth Hardening' }));
    const drawer = await screen.findByRole('dialog');

    await user.click(await within(drawer).findByRole('button', { name: 'Remove' }));
    const removeRegion = await within(drawer).findByRole('region', {
      name: /Remove Bob QA from Auth Hardening\?/i,
    });
    await within(removeRegion).findByText(
      /No incomplete project tasks are currently assigned/i,
    );
    await user.click(
      within(removeRegion).getByRole('button', { name: 'Confirm Remove Member' }),
    );
    expect(projectService.removeProjectMember).toHaveBeenCalledTimes(1);

    view.unmount();

    await act(async () => {
      pendingRemove.resolve({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Expired after unmount',
      });
    });

    expect(refreshSession).not.toHaveBeenCalled();
    expect(projectService.listTeamProjects).toHaveBeenCalledTimes(1);
    expect(projectService.getProject).toHaveBeenCalledTimes(1);
  });
});
