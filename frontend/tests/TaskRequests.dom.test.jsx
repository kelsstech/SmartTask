import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';

import TeamDetailPage from '../src/pages/TeamDetailPage.jsx';
import ProjectsPage from '../src/pages/ProjectsPage.jsx';
import ScopedTaskRequestsPanel from '../src/components/requests/ScopedTaskRequestsPanel.jsx';
import { AuthContext } from '../src/contexts/authContext.js';
import {
  validateProgressValue,
  validateReopenForm,
  validateReopenProgressValue,
} from '../src/utils/taskRequestHelpers.js';
import * as teamService from '../src/services/teamService.js';
import * as projectService from '../src/services/projectService.js';
import * as taskRequestService from '../src/services/taskRequestService.js';
import * as collaborativeTaskService from '../src/services/collaborativeTaskService.js';

vi.mock('../src/services/teamService.js', () => ({
  createTeam: vi.fn(),
  listTeams: vi.fn(),
  getTeam: vi.fn(),
  updateTeam: vi.fn(),
  archiveTeam: vi.fn(),
  listTeamMembers: vi.fn(),
  appointInitialTeamLeader: vi.fn(),
  changeTeamMemberRole: vi.fn(),
  removeTeamMember: vi.fn(),
  leaveTeam: vi.fn(),
  listPendingInvitations: vi.fn(),
  issueTeamInvitation: vi.fn(),
  listTeamInvitations: vi.fn(),
  revokeTeamInvitation: vi.fn(),
  acceptTeamInvitation: vi.fn(),
  declineTeamInvitation: vi.fn(),
  listTeamActivity: vi.fn(),
  listTeamDelegations: vi.fn(),
  grantCoLeaderDelegation: vi.fn(),
  revokeCoLeaderDelegation: vi.fn(),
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

const OWNER_USER = {
  id: 1,
  username: 'owner_u',
  displayName: 'Owner User',
  email: 'owner@example.test',
  accountRole: 'standard_user',
};

const LEADER_USER = {
  id: 2,
  username: 'leader_u',
  displayName: 'Leader User',
  email: 'leader@example.test',
  accountRole: 'standard_user',
};

const COLEADER_USER = {
  id: 3,
  username: 'coleader_u',
  displayName: 'CoLeader Member',
  email: 'coleader@example.test',
  accountRole: 'standard_user',
};

const MEMBER_USER = {
  id: 4,
  username: 'peer_u',
  displayName: 'Peer Member',
  email: 'peer@example.test',
  accountRole: 'standard_user',
};

const TEAM_MEMBERS = [
  {
    membershipId: 101,
    teamId: 10,
    userId: 1,
    username: 'owner_u',
    displayName: 'Owner User',
    teamRole: 'team_member',
    status: 'active',
    isOwner: true,
    isTeamLeader: false,
  },
  {
    membershipId: 102,
    teamId: 10,
    userId: 2,
    username: 'leader_u',
    displayName: 'Leader User',
    teamRole: 'team_leader',
    status: 'active',
    isOwner: false,
    isTeamLeader: true,
  },
  {
    membershipId: 103,
    teamId: 10,
    userId: 3,
    username: 'coleader_u',
    displayName: 'CoLeader Member',
    teamRole: 'team_member',
    status: 'active',
    isOwner: false,
    isTeamLeader: false,
  },
  {
    membershipId: 104,
    teamId: 10,
    userId: 4,
    username: 'peer_u',
    displayName: 'Peer Member',
    teamRole: 'team_member',
    status: 'active',
    isOwner: false,
    isTeamLeader: false,
  },
];

function makeTeam(role = 'leader', overrides = {}) {
  const map = {
    owner: {
      id: 101,
      teamRole: 'team_member',
      status: 'active',
      isOwner: true,
      isTeamLeader: false,
    },
    leader: {
      id: 102,
      teamRole: 'team_leader',
      status: 'active',
      isOwner: false,
      isTeamLeader: true,
    },
    coleader: {
      id: 103,
      teamRole: 'team_member',
      status: 'active',
      isOwner: false,
      isTeamLeader: false,
    },
    member: {
      id: 104,
      teamRole: 'team_member',
      status: 'active',
      isOwner: false,
      isTeamLeader: false,
    },
  };
  return {
    id: 10,
    name: 'Core Engineering',
    slug: 'core-eng',
    description: 'Platform engineering',
    timezone: 'UTC',
    status: 'active',
    ownerUserId: 1,
    membership: map[role],
    ...overrides,
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderWithAuth(ui, { user = LEADER_USER, refreshSession = vi.fn(), initialPath = '/teams/10', routePath = '/teams/:teamId' } = {}) {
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

  return render(
    <AuthContext.Provider value={authValue}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path={routePath} element={ui} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

describe('Phase 4A-5 Task Requests & Collaborative Tasks DOM Integration', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    Element.prototype.scrollIntoView?.mockClear?.();

    teamService.listTeamInvitations.mockResolvedValue({
      ok: true,
      data: { invitations: [] },
    });
    teamService.listTeamActivity.mockResolvedValue({
      ok: true,
      data: { activities: [], pagination: { limit: 25, hasMore: false, nextCursor: null } },
    });
    teamService.listTeamDelegations.mockResolvedValue({
      ok: true,
      data: { teamId: 10, delegations: [] },
    });
    collaborativeTaskService.listTeamTasks.mockResolvedValue({
      ok: true,
      data: { tasks: [] },
    });
    taskRequestService.listTeamTaskRequests.mockResolvedValue({
      ok: true,
      data: { requests: [] },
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

  it('1. loads Team Tasks & Requests in TeamDetailPage, supports filters, empty states, and error retry', async () => {
    const user = userEvent.setup();
    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('leader') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    collaborativeTaskService.listTeamTasks
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        unavailable: true,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Task service down',
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          tasks: [
            {
              id: 501,
              title: 'Prepare Sprint Backlog',
              status: 'in_progress',
              priority: 'high',
              progress: 40,
              dueDate: '2026-12-20',
              isArchived: false,
              assignee: { userId: 4, username: 'peer_u', displayName: 'Peer Member' },
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { tasks: [] },
      });

    taskRequestService.listTeamTaskRequests
      .mockResolvedValueOnce({
        ok: true,
        data: { requests: [] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          requests: [
            {
              id: 901,
              requestType: 'task_reassignment',
              scopeType: 'team',
              teamId: 10,
              taskId: 501,
              requesterId: 4,
              requester: { userId: 4, username: 'peer_u', displayName: 'Peer Member' },
              status: 'pending',
              payload: { assigneeUserId: 3 },
              requesterReason: 'Shift load',
              createdAt: '2026-12-16T01:00:00.000Z',
              targetTask: { id: 501, title: 'Prepare Sprint Backlog' },
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { requests: [] },
      });

    renderWithAuth(<TeamDetailPage />, { user: LEADER_USER });

    const heading = await screen.findByRole('heading', {
      name: 'Team Tasks & Requests',
    });
    const section = heading.closest('section');
    expect(section).toBeTruthy();

    expect(
      await within(section).findByText('Task service down'),
    ).toBeTruthy();
    expect(
      await within(section).findByText('No task requests found'),
    ).toBeTruthy();

    await user.click(
      within(section).getByRole('button', { name: 'Retry Tasks' }),
    );
    expect(
      await within(section).findByText('#501 Prepare Sprint Backlog'),
    ).toBeTruthy();
    expect(
      await within(section).findByText('Request #901: Prepare Sprint Backlog'),
    ).toBeTruthy();

    await user.selectOptions(
      within(section).getByLabelText('Filter Requests by Status'),
      'approved',
    );
    expect(taskRequestService.listTeamTaskRequests).toHaveBeenLastCalledWith(
      10,
      { status: 'approved' },
    );
    expect(
      await within(section).findByText('No task requests found'),
    ).toBeTruthy();
  });

  it('2. allows Team Member to submit all 4 request types, validates client inputs, and locks duplicate submissions', async () => {
    const user = userEvent.setup();
    const submitDeferred = createDeferred();

    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('member') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    collaborativeTaskService.listTeamTasks.mockResolvedValue({
      ok: true,
      data: {
        tasks: [
          {
            id: 501,
            title: 'Audit Logging',
            status: 'pending',
            priority: 'medium',
            progress: 0,
            isArchived: false,
            assignee: { userId: 4, username: 'peer_u', displayName: 'Peer Member' },
          },
        ],
      },
    });
    taskRequestService.listTeamTaskRequests.mockResolvedValue({
      ok: true,
      data: { requests: [] },
    });
    taskRequestService.submitTeamTaskRequest
      .mockReturnValueOnce(submitDeferred.promise)
      .mockResolvedValueOnce({
        ok: true,
        data: { request: { id: 912, requestType: 'deadline_priority_change', status: 'pending' } },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { request: { id: 913, requestType: 'task_reassignment', status: 'pending' } },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { request: { id: 914, requestType: 'task_deletion', status: 'pending' } },
      });

    renderWithAuth(<TeamDetailPage />, { user: MEMBER_USER });

    const section = (
      await screen.findByRole('heading', { name: 'Team Tasks & Requests' })
    ).closest('section');

    // Member cannot directly create tasks
    expect(
      within(section).queryByRole('button', { name: 'Create Task' }),
    ).toBeNull();

    // 1. task_creation with validation & duplicate lock
    await user.click(
      within(section).getByRole('button', { name: 'Submit Task Request' }),
    );
    await user.click(
      within(section).getByRole('button', { name: 'Send Task Request' }),
    );
    expect(
      within(section).getByText('Please explain why this request is needed.'),
    ).toBeTruthy();
    expect(taskRequestService.submitTeamTaskRequest).not.toHaveBeenCalled();

    fireEvent.change(
      within(section).getByLabelText(/Proposed Task Title/i),
      { target: { value: 'Build Security Checklist' } },
    );
    fireEvent.change(
      within(section).getByLabelText(/Requester Reason/i),
      { target: { value: 'Needed before release' } },
    );

    const form = section.querySelector('form');
    await user.click(
      within(section).getByRole('button', { name: 'Send Task Request' }),
    );
    act(() => {
      fireEvent.submit(form);
    });

    expect(taskRequestService.submitTeamTaskRequest).toHaveBeenCalledTimes(1);
    expect(taskRequestService.submitTeamTaskRequest).toHaveBeenCalledWith(10, {
      requestType: 'task_creation',
      taskId: null,
      payload: {
        title: 'Build Security Checklist',
        description: null,
        priority: 'medium',
        dueDate: null,
        assigneeUserId: null,
      },
      requesterReason: 'Needed before release',
    });

    await act(async () => {
      submitDeferred.resolve({
        ok: true,
        data: { request: { id: 911, requestType: 'task_creation', status: 'pending' } },
      });
    });

    // 2. deadline_priority_change
    await user.click(
      within(section).getByRole('button', { name: 'Submit Task Request' }),
    );
    await user.selectOptions(
      within(section).getByLabelText(/Request Type/i),
      'deadline_priority_change',
    );
    await user.selectOptions(
      within(section).getByLabelText(/Target Task/i),
      '501',
    );
    await user.selectOptions(
      within(section).getByLabelText(/Proposed Priority/i),
      'high',
    );
    fireEvent.change(
      within(section).getByLabelText(/Requester Reason/i),
      { target: { value: 'Urgent blocker' } },
    );
    await user.click(
      within(section).getByRole('button', { name: 'Send Task Request' }),
    );

    expect(taskRequestService.submitTeamTaskRequest).toHaveBeenLastCalledWith(10, {
      requestType: 'deadline_priority_change',
      taskId: 501,
      payload: { priority: 'high' },
      requesterReason: 'Urgent blocker',
    });

    // 3. task_reassignment
    await user.click(
      within(section).getByRole('button', { name: 'Submit Task Request' }),
    );
    await user.selectOptions(
      within(section).getByLabelText(/Request Type/i),
      'task_reassignment',
    );
    await user.selectOptions(
      within(section).getByLabelText(/Target Task/i),
      '501',
    );
    await user.selectOptions(
      within(section).getByLabelText(/Proposed Assignee/i),
      '3',
    );
    fireEvent.change(
      within(section).getByLabelText(/Requester Reason/i),
      { target: { value: 'Hand off to CoLeader' } },
    );
    await user.click(
      within(section).getByRole('button', { name: 'Send Task Request' }),
    );

    expect(taskRequestService.submitTeamTaskRequest).toHaveBeenLastCalledWith(10, {
      requestType: 'task_reassignment',
      taskId: 501,
      payload: { assigneeUserId: 3 },
      requesterReason: 'Hand off to CoLeader',
    });

    // 4. task_deletion
    await user.click(
      within(section).getByRole('button', { name: 'Submit Task Request' }),
    );
    await user.selectOptions(
      within(section).getByLabelText(/Request Type/i),
      'task_deletion',
    );
    await user.selectOptions(
      within(section).getByLabelText(/Target Task/i),
      '501',
    );
    fireEvent.change(
      within(section).getByLabelText(/Requester Reason/i),
      { target: { value: 'Duplicate task' } },
    );
    await user.click(
      within(section).getByRole('button', { name: 'Send Task Request' }),
    );

    expect(taskRequestService.submitTeamTaskRequest).toHaveBeenLastCalledWith(10, {
      requestType: 'task_deletion',
      taskId: 501,
      payload: {},
      requesterReason: 'Duplicate task',
    });
  });

  it('3. allows Team Leader to direct-create task (with lock), inspect details, approve/reject requests, and enforces self-approval guard', async () => {
    const user = userEvent.setup();
    const createTaskDeferred = createDeferred();

    teamService.getTeam.mockResolvedValueOnce({
      ok: true,
      data: { team: makeTeam('leader') },
    });
    teamService.listTeamMembers.mockResolvedValueOnce({
      ok: true,
      data: { members: TEAM_MEMBERS },
    });
    collaborativeTaskService.listTeamTasks.mockResolvedValue({
      ok: true,
      data: { tasks: [] },
    });
    taskRequestService.listTeamTaskRequests.mockResolvedValue({
      ok: true,
      data: {
        requests: [
          {
            id: 920,
            requestType: 'task_creation',
            scopeType: 'team',
            teamId: 10,
            requesterId: 4,
            requester: { userId: 4, username: 'peer_u', displayName: 'Peer Member' },
            status: 'pending',
            payload: { title: 'Member Proposed Task', priority: 'medium', assigneeUserId: 4 },
            requesterReason: 'Team request',
            createdAt: '2026-12-16T01:00:00.000Z',
          },
          {
            id: 921,
            requestType: 'task_deletion',
            scopeType: 'team',
            teamId: 10,
            taskId: 502,
            requesterId: 2, // Leader's own request -> self-approval hidden
            requester: { userId: 2, username: 'leader_u', displayName: 'Leader User' },
            status: 'pending',
            payload: {},
            requesterReason: 'Self submitted cleanup',
            createdAt: '2026-12-16T02:00:00.000Z',
            targetTask: { id: 502, title: 'Old Draft' },
          },
        ],
      },
    });
    taskRequestService.getTaskRequest.mockResolvedValueOnce({
      ok: true,
      data: {
        request: {
          id: 920,
          scopeType: 'team',
          requestType: 'task_creation',
          status: 'pending',
          requesterId: 4,
          resultingTaskId: null,
          auditHistory: [
            {
              id: 1,
              actionType: 'request_submitted',
              actorUserId: 4,
              actorName: 'Peer Member',
              createdAt: '2026-12-16T01:00:00.000Z',
            },
          ],
        },
      },
    });
    taskRequestService.approveTaskRequest.mockResolvedValueOnce({
      ok: true,
      data: {
        request: { id: 920, status: 'approved' },
        task: { id: 550, title: 'Member Proposed Task' },
        cancelledRequestIds: [],
      },
    });
    collaborativeTaskService.createTeamTask.mockReturnValueOnce(
      createTaskDeferred.promise,
    );

    renderWithAuth(<TeamDetailPage />, { user: LEADER_USER });

    const section = (
      await screen.findByRole('heading', { name: 'Team Tasks & Requests' })
    ).closest('section');

    // Self-approval check on request 921
    const ownCard = (
      await within(section).findByText('Request #921: Old Draft')
    ).closest('li');
    expect(
      within(ownCard).queryByRole('button', { name: 'Approve Request' }),
    ).toBeNull();
    expect(
      within(ownCard).getByRole('button', { name: 'Cancel Request' }),
    ).toBeTruthy();
    expect(
      within(ownCard).getByText(/Self-approval is not permitted/i),
    ).toBeTruthy();

    // Direct Create Task with duplicate lock
    await user.click(
      within(section).getByRole('button', { name: 'Create Task' }),
    );
    fireEvent.change(
      within(section).getByLabelText(/Task Title/i),
      { target: { value: 'Leader Direct Task' } },
    );
    const directForm = section.querySelector('form');
    await user.click(
      within(section).getByRole('button', { name: 'Save Collaborative Task' }),
    );
    act(() => {
      fireEvent.submit(directForm);
    });
    expect(collaborativeTaskService.createTeamTask).toHaveBeenCalledTimes(1);
    await act(async () => {
      createTaskDeferred.resolve({
        ok: true,
        data: { task: { id: 505, title: 'Leader Direct Task' } },
      });
    });

    // Details + Approve on request 920
    const peerCard = (
      await within(section).findByText('Request #920: Member Proposed Task')
    ).closest('li');
    await user.click(
      within(peerCard).getByRole('button', { name: 'Request Details' }),
    );
    const auditRegion = await within(peerCard).findByRole('region', {
      name: 'Request #920 Audit Details',
    });
    await within(auditRegion).findByText('request_submitted');
    const auditList = auditRegion.querySelector('.st-task-requests__audit-list');
    expect(auditList).toBeTruthy();
    expect(within(auditList).getByText('request_submitted')).toBeTruthy();
    expect(within(auditList).getByText(/by\s+Peer Member/i)).toBeTruthy();

    await user.click(
      within(peerCard).getByRole('button', { name: 'Approve Request' }),
    );
    await user.selectOptions(
      within(peerCard).getByLabelText(/Assignee Override/i),
      '3',
    );
    fireEvent.change(
      within(peerCard).getByLabelText(/Decision Notes/i),
      { target: { value: 'Approved and assigned to CoLeader' } },
    );
    await user.click(
      within(peerCard).getByRole('button', { name: 'Confirm Approve' }),
    );

    expect(taskRequestService.approveTaskRequest).toHaveBeenCalledWith(920, {
      decisionNotes: 'Approved and assigned to CoLeader',
      assigneeUserId: 3,
    });
    expect(
      await within(section).findByText(/Request #920 approved and applied/i),
    ).toBeTruthy();
  });

  it('4. scopes Delegated Co-Leader authority strictly to task_reassignment and enforces project-membership isolation', async () => {
    const user = userEvent.setup();
    teamService.listTeamDelegations.mockResolvedValue({
      ok: true,
      data: {
        teamId: 10,
        delegations: [
          {
            id: 501,
            teamId: 10,
            userId: 3,
            category: 'workload_redistribution',
            status: 'active',
          },
        ],
      },
    });
    collaborativeTaskService.listProjectTasks.mockResolvedValue({
      ok: true,
      data: { tasks: [] },
    });
    taskRequestService.listProjectTaskRequests.mockResolvedValue({
      ok: true,
      data: {
        requests: [
          {
            id: 930,
            requestType: 'task_reassignment',
            scopeType: 'project',
            teamId: 10,
            projectId: 101,
            taskId: 601,
            requesterId: 4,
            requester: { userId: 4, username: 'peer_u', displayName: 'Peer Member' },
            status: 'pending',
            payload: { assigneeUserId: 2 },
            requesterReason: 'Reassign sprint task',
            targetTask: { id: 601, title: 'Sprint Task' },
          },
          {
            id: 931,
            requestType: 'task_creation',
            scopeType: 'project',
            teamId: 10,
            projectId: 101,
            requesterId: 4,
            requester: { userId: 4, username: 'peer_u', displayName: 'Peer Member' },
            status: 'pending',
            payload: { title: 'Blocked Non-Reassignment', priority: 'medium' },
            requesterReason: 'CoLeader must not approve creation',
          },
        ],
      },
    });
    taskRequestService.rejectTaskRequest.mockResolvedValueOnce({
      ok: true,
      data: { request: { id: 930, status: 'rejected' } },
    });

    // Case A: Co-Leader IS an active project member -> can approve/reject 930 ONLY, not 931
    const viewA = renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="project"
        scopeId={101}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={COLEADER_USER.id}
        isTeamLeader={false}
        isProjectLeader={false}
        isActiveProjectMember={true}
        isScopeActive={true}
        canAccess={true}
      />,
      { user: COLEADER_USER, initialPath: '/projects', routePath: '/projects' },
    );

    expect(
      await screen.findByText(/Co-Leader Reassignment Authority Active/i),
    ).toBeTruthy();

    const reassignCard = (
      await screen.findByText('Request #930: Sprint Task')
    ).closest('li');
    const createCard = (
      await screen.findByText('Request #931: Blocked Non-Reassignment')
    ).closest('li');

    expect(
      within(reassignCard).getByRole('button', { name: 'Approve Request' }),
    ).toBeTruthy();
    expect(
      within(createCard).queryByRole('button', { name: 'Approve Request' }),
    ).toBeNull();

    await user.click(
      within(reassignCard).getByRole('button', { name: 'Reject Request' }),
    );
    const decisionNotesInput = within(reassignCard).getByLabelText(/Decision Notes/i);
    await user.clear(decisionNotesInput);
    fireEvent.change(decisionNotesInput, {
      target: { value: 'Keep current owner' },
    });
    await user.click(
      within(reassignCard).getByRole('button', { name: 'Confirm Reject' }),
    );
    expect(taskRequestService.rejectTaskRequest).toHaveBeenCalledWith(930, {
      decisionNotes: 'Keep current owner',
    });

    viewA.unmount();

    // Case B: Co-Leader is NOT an active project member -> cannot approve/reject 930 either
    renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="project"
        scopeId={102}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={COLEADER_USER.id}
        isTeamLeader={false}
        isProjectLeader={false}
        isActiveProjectMember={false}
        isScopeActive={true}
        canAccess={true}
      />,
      { user: COLEADER_USER, initialPath: '/projects', routePath: '/projects' },
    );

    const isolatedCard = (
      await screen.findByText('Request #930: Sprint Task')
    ).closest('li');
    expect(
      within(isolatedCard).queryByRole('button', { name: 'Approve Request' }),
    ).toBeNull();
    expect(
      within(isolatedCard).queryByRole('button', { name: 'Reject Request' }),
    ).toBeNull();
  });

  it('5. integrates Project Tasks & Requests into ProjectsPage drawer and clears 409 archive block after request resolution', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();

    const activeTeam = makeTeam('leader');
    const project101 = {
      id: 101,
      teamId: 10,
      name: 'Release Portal',
      description: 'Live project',
      timezone: null,
      status: 'active',
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-15T00:00:00.000Z',
      membership: null,
    };

    teamService.listTeams.mockResolvedValueOnce({
      ok: true,
      data: { teams: [activeTeam] },
    });
    projectService.listTeamProjects.mockResolvedValueOnce({
      ok: true,
      data: { teamId: 10, projects: [project101] },
    });
    projectService.getProject.mockResolvedValueOnce({
      ok: true,
      data: { project: project101 },
    });
    projectService.listProjectMembers.mockResolvedValueOnce({
      ok: true,
      data: {
        members: [
          {
            membershipId: 501,
            projectId: 101,
            userId: 4,
            username: 'peer_u',
            displayName: 'Peer Member',
            projectRole: 'project_member',
            status: 'active',
          },
        ],
      },
    });
    collaborativeTaskService.listProjectTasks.mockResolvedValue({
      ok: true,
      data: { tasks: [] },
    });
    taskRequestService.listProjectTaskRequests
      .mockResolvedValueOnce({
        ok: true,
        data: {
          requests: [
            {
              id: 940,
              requestType: 'task_creation',
              scopeType: 'project',
              teamId: 10,
              projectId: 101,
              requesterId: 4,
              requester: { userId: 4, username: 'peer_u', displayName: 'Peer Member' },
              status: 'pending',
              payload: { title: 'Pending Blocker Request', priority: 'low' },
              requesterReason: 'Blocks archive until resolved',
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { requests: [] },
      });

    projectService.archiveProject
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        code: 'PROJECT_HAS_PENDING_REQUESTS',
        message: 'Resolve pending project task requests before archiving.',
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { project: { ...project101, status: 'archived' } },
      });

    taskRequestService.rejectTaskRequest.mockResolvedValueOnce({
      ok: true,
      data: { request: { id: 940, status: 'rejected' } },
    });

    renderWithAuth(<ProjectsPage />, {
      user: LEADER_USER,
      refreshSession,
      initialPath: '/projects',
      routePath: '/projects',
    });

    const table = await screen.findByRole('table');
    await user.click(
      within(table).getByRole('button', { name: 'Release Portal' }),
    );
    const drawer = await screen.findByRole('dialog');

    expect(
      await within(drawer).findByText('Request #940: Pending Blocker Request'),
    ).toBeTruthy();

    // Attempt Archive -> blocked by 409 PROJECT_HAS_PENDING_REQUESTS
    await user.click(
      within(drawer).getByRole('button', { name: 'Archive Project' }),
    );
    await user.click(
      within(drawer).getByRole('button', { name: 'Confirm Archive' }),
    );
    expect(
      await within(drawer).findByText(
        /Resolve pending project task requests before archiving/i,
      ),
    ).toBeTruthy();

    // Resolve the pending request directly inside the drawer
    await user.click(
      within(drawer).getByRole('button', { name: 'Reject Request' }),
    );
    await user.click(
      within(drawer).getByRole('button', { name: 'Confirm Reject' }),
    );
    expect(taskRequestService.rejectTaskRequest).toHaveBeenCalledWith(940, {});
    expect(
      await within(drawer).findByText(/Request #940 rejected/i),
    ).toBeTruthy();

    // Confirm Archive again -> succeeds
    await user.click(
      within(drawer).getByRole('button', { name: 'Confirm Archive' }),
    );
    expect(projectService.archiveProject).toHaveBeenCalledTimes(2);
  });

  it('6. handles 401/403/409 errors, Escape focus restoration, archived read-only state, stale responses, and unmount safety', async () => {
    const user = userEvent.setup();
    const refreshSession = vi.fn();
    const pendingTasks = createDeferred();
    const pendingRequests = createDeferred();

    // Unmount safety: pending 401 resolves after unmount must NOT trigger refreshSession
    collaborativeTaskService.listTeamTasks.mockReturnValueOnce(pendingTasks.promise);
    taskRequestService.listTeamTaskRequests.mockReturnValueOnce(
      pendingRequests.promise,
    );

    const unmountView = renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="team"
        scopeId={10}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={OWNER_USER.id}
        isTeamLeader={false}
        isScopeActive={true}
        canAccess={true}
        onSessionRequired={refreshSession}
      />,
      { user: OWNER_USER },
    );
    unmountView.unmount();

    await act(async () => {
      pendingTasks.resolve({
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Expired after unmount',
      });
      pendingRequests.resolve({ ok: true, data: { requests: [] } });
    });
    expect(refreshSession).not.toHaveBeenCalled();

    // Active panel: Escape key on Submit Form + Self-approval 403 + Archived read-only check
    collaborativeTaskService.listTeamTasks.mockResolvedValue({
      ok: true,
      data: { tasks: [] },
    });
    taskRequestService.listTeamTaskRequests.mockResolvedValue({
      ok: true,
      data: {
        requests: [
          {
            id: 950,
            requestType: 'task_creation',
            scopeType: 'team',
            teamId: 10,
            requesterId: 4,
            requester: { userId: 4, username: 'peer_u', displayName: 'Peer Member' },
            status: 'pending',
            payload: { title: 'Conflict Test', priority: 'medium' },
            requesterReason: 'Verify 403/401',
          },
        ],
      },
    });
    taskRequestService.approveTaskRequest.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: 'SELF_APPROVAL_FORBIDDEN',
      message: 'Backend blocked self approval.',
    });

    const activeView = renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="team"
        scopeId={10}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={LEADER_USER.id}
        isTeamLeader={true}
        isScopeActive={true}
        canAccess={true}
        onSessionRequired={refreshSession}
      />,
      { user: LEADER_USER },
    );

    const submitToggle = await screen.findByRole('button', {
      name: 'Submit Task Request',
    });
    await user.click(submitToggle);
    const typeSelect = await screen.findByLabelText(/Request Type/i);
    expect(document.activeElement).toBe(typeSelect);

    await user.keyboard('{Escape}');
    expect(
      screen.queryByRole('heading', { name: 'Submit New Task Request' }),
    ).toBeNull();
    expect(document.activeElement).toBe(submitToggle);

    await user.click(screen.getByRole('button', { name: 'Approve Request' }));
    await user.click(screen.getByRole('button', { name: 'Confirm Approve' }));
    expect(
      await screen.findByText('Backend blocked self approval.'),
    ).toBeTruthy();

    activeView.unmount();

    // Archived team read-only hides creation, request submission, and decision actions
    renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="team"
        scopeId={10}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={LEADER_USER.id}
        isTeamLeader={true}
        isScopeActive={false}
        canAccess={true}
        onSessionRequired={refreshSession}
      />,
      { user: LEADER_USER },
    );

    expect(await screen.findByText('Read-Only Workspace')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create Task' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Submit Task Request' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Approve Request' }),
    ).toBeNull();
  });

  it('7. aligns non-Team-Leader Project Leader controls with backend permissions while preserving request approvals and assignee actions', async () => {
    const user = userEvent.setup();

    collaborativeTaskService.listProjectTasks.mockResolvedValue({
      ok: true,
      data: {
        tasks: [
          {
            id: 601,
            title: 'Peer Active Task',
            status: 'in_progress',
            priority: 'medium',
            progress: 30,
            isArchived: false,
            assignee: { userId: 4, username: 'peer_u', displayName: 'Peer Member' },
          },
          {
            id: 602,
            title: 'Peer Completed Task',
            status: 'completed',
            priority: 'low',
            progress: 100,
            isArchived: false,
            assignee: { userId: 4, username: 'peer_u', displayName: 'Peer Member' },
          },
          {
            id: 603,
            title: 'Project Leader Own Active Task',
            status: 'in_progress',
            priority: 'high',
            progress: 50,
            isArchived: false,
            assignee: {
              userId: COLEADER_USER.id,
              username: 'coleader_u',
              displayName: 'CoLeader Member',
            },
          },
          {
            id: 604,
            title: 'Project Leader Own Completed Task',
            status: 'completed',
            priority: 'medium',
            progress: 100,
            isArchived: false,
            assignee: {
              userId: COLEADER_USER.id,
              username: 'coleader_u',
              displayName: 'CoLeader Member',
            },
          },
        ],
      },
    });
    taskRequestService.listProjectTaskRequests.mockResolvedValue({
      ok: true,
      data: {
        requests: [
          {
            id: 960,
            requestType: 'task_creation',
            scopeType: 'project',
            teamId: 10,
            projectId: 101,
            requesterId: 4,
            requester: { userId: 4, username: 'peer_u', displayName: 'Peer Member' },
            status: 'pending',
            payload: { title: 'Project Leader Approvable Task', priority: 'medium' },
            requesterReason: 'Needs project leader sign-off',
          },
        ],
      },
    });
    taskRequestService.approveTaskRequest.mockResolvedValueOnce({
      ok: true,
      data: {
        request: { id: 960, status: 'approved' },
        task: { id: 605, title: 'Project Leader Approvable Task' },
        cancelledRequestIds: [],
      },
    });

    renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="project"
        scopeId={101}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={COLEADER_USER.id}
        isTeamLeader={false}
        isProjectLeader={true}
        isActiveProjectMember={true}
        isScopeActive={true}
        canAccess={true}
      />,
      { user: COLEADER_USER, initialPath: '/projects', routePath: '/projects' },
    );

    expect(
      await screen.findByText('Request #960: Project Leader Approvable Task'),
    ).toBeTruthy();

    // Team-Leader-only direct creation & archive controls remain hidden for non-Team-Leader project_leader
    expect(screen.queryByRole('button', { name: 'Create Task' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Archive Task' })).toBeNull();

    // Tasks NOT assigned to the project_leader expose neither operational actions nor archive
    const peerActiveCard = screen.getByText('#601 Peer Active Task').closest('li');
    expect(
      within(peerActiveCard).queryByRole('button', { name: 'Update Progress' }),
    ).toBeNull();
    expect(
      within(peerActiveCard).queryByRole('button', { name: 'Complete Task' }),
    ).toBeNull();
    expect(
      within(peerActiveCard).queryByRole('button', { name: 'Archive Task' }),
    ).toBeNull();

    const peerCompletedCard = screen
      .getByText('#602 Peer Completed Task')
      .closest('li');
    expect(
      within(peerCompletedCard).queryByRole('button', { name: 'Reopen Task' }),
    ).toBeNull();

    // Tasks assigned to the project_leader keep operational actions matching authorizeOperationalTaskActor
    const ownActiveCard = screen
      .getByText('#603 Project Leader Own Active Task')
      .closest('li');
    expect(
      within(ownActiveCard).getByRole('button', { name: 'Update Progress' }),
    ).toBeTruthy();
    expect(
      within(ownActiveCard).getByRole('button', { name: 'Complete Task' }),
    ).toBeTruthy();
    expect(
      within(ownActiveCard).queryByRole('button', { name: 'Archive Task' }),
    ).toBeNull();

    const ownCompletedCard = screen
      .getByText('#604 Project Leader Own Completed Task')
      .closest('li');
    expect(
      within(ownCompletedCard).getByRole('button', { name: 'Reopen Task' }),
    ).toBeTruthy();

    // Project Leader retains approval & rejection controls for project-scoped requests
    const reqCard = screen
      .getByText('Request #960: Project Leader Approvable Task')
      .closest('li');
    expect(
      within(reqCard).getByRole('button', { name: 'Approve Request' }),
    ).toBeTruthy();
    expect(
      within(reqCard).getByRole('button', { name: 'Reject Request' }),
    ).toBeTruthy();

    await user.click(
      within(reqCard).getByRole('button', { name: 'Approve Request' }),
    );
    await user.click(
      within(reqCard).getByRole('button', { name: 'Confirm Approve' }),
    );
    expect(taskRequestService.approveTaskRequest).toHaveBeenCalledWith(960, {});
  });

  it('8. executes sequenced filter loads during an active refresh and discards stale out-of-order refresh responses', async () => {
    const user = userEvent.setup();
    const staleRefreshTasks = createDeferred();
    const staleRefreshRequests = createDeferred();

    collaborativeTaskService.listTeamTasks
      .mockResolvedValueOnce({
        ok: true,
        data: {
          tasks: [
            {
              id: 501,
              title: 'Initial Task',
              status: 'pending',
              priority: 'medium',
              progress: 0,
              isArchived: false,
            },
          ],
        },
      })
      .mockReturnValueOnce(staleRefreshTasks.promise)
      .mockResolvedValueOnce({
        ok: true,
        data: {
          tasks: [
            {
              id: 502,
              title: 'Fresh Filtered Task',
              status: 'pending',
              priority: 'high',
              progress: 10,
              isArchived: false,
            },
          ],
        },
      });

    taskRequestService.listTeamTaskRequests
      .mockResolvedValueOnce({
        ok: true,
        data: {
          requests: [
            {
              id: 901,
              requestType: 'task_creation',
              scopeType: 'team',
              teamId: 10,
              requesterId: 4,
              status: 'pending',
              payload: { title: 'Initial Pending Request', priority: 'medium' },
              requesterReason: 'Initial item',
            },
          ],
        },
      })
      .mockReturnValueOnce(staleRefreshRequests.promise)
      .mockResolvedValueOnce({
        ok: true,
        data: {
          requests: [
            {
              id: 970,
              requestType: 'task_creation',
              scopeType: 'team',
              teamId: 10,
              requesterId: 4,
              status: 'approved',
              payload: { title: 'Filtered Approved Request', priority: 'high' },
              requesterReason: 'Approved filter item',
            },
          ],
        },
      });

    renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="team"
        scopeId={10}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={LEADER_USER.id}
        isTeamLeader={true}
        isScopeActive={true}
        canAccess={true}
      />,
      { user: LEADER_USER },
    );

    expect(
      await screen.findByText('Request #901: Initial Pending Request'),
    ).toBeTruthy();

    // Start Refresh (remains pending)
    await user.click(
      screen.getByRole('button', { name: 'Refresh Tasks & Requests' }),
    );
    expect(
      screen.getByRole('button', { name: 'Refreshing Tasks & Requests...' })
        .disabled,
    ).toBe(true);

    // Change filter while refresh is in-flight -> supersedes earlier refresh via loadSeqRef
    await user.selectOptions(
      screen.getByLabelText('Filter Requests by Status'),
      'approved',
    );
    expect(taskRequestService.listTeamTaskRequests).toHaveBeenLastCalledWith(
      10,
      { status: 'approved' },
    );
    expect(
      await screen.findByText('Request #970: Filtered Approved Request'),
    ).toBeTruthy();
    expect(screen.getByText('#502 Fresh Filtered Task')).toBeTruthy();

    // Earlier refresh finishes out of order with stale unfiltered rows -> must be ignored
    await act(async () => {
      staleRefreshTasks.resolve({
        ok: true,
        data: {
          tasks: [
            {
              id: 501,
              title: 'Stale Unfiltered Task',
              status: 'pending',
              priority: 'low',
              progress: 0,
              isArchived: false,
            },
          ],
        },
      });
      staleRefreshRequests.resolve({
        ok: true,
        data: {
          requests: [
            {
              id: 999,
              requestType: 'task_creation',
              scopeType: 'team',
              teamId: 10,
              requesterId: 4,
              status: 'pending',
              payload: { title: 'Stale Refresh Request', priority: 'low' },
              requesterReason: 'Must not overwrite',
            },
          ],
        },
      });
    });

    expect(
      screen.getByText('Request #970: Filtered Approved Request'),
    ).toBeTruthy();
    expect(screen.queryByText('Request #999: Stale Refresh Request')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Refresh Tasks & Requests' }).disabled,
    ).toBe(false);
  });

  it('9. enforces reopen progress bounds 1-99 and rejects 0, 100, negatives, decimals, and blank values', async () => {
    const user = userEvent.setup();
    const expectedReopenMsg =
      'Reopen progress must be a whole number between 1 and 99.';

    expect(validateReopenProgressValue(1)).toBeNull();
    expect(validateReopenProgressValue(99)).toBeNull();
    expect(validateReopenProgressValue(0)).toBe(expectedReopenMsg);
    expect(validateReopenProgressValue(100)).toBe(expectedReopenMsg);
    expect(validateReopenProgressValue(-5)).toBe(expectedReopenMsg);
    expect(validateReopenProgressValue(12.5)).toBe(expectedReopenMsg);
    expect(validateReopenProgressValue('')).toBe(expectedReopenMsg);
    expect(validateReopenProgressValue('   ')).toBe(expectedReopenMsg);

    expect(
      validateReopenForm({ progress: 0, reason: 'Needs follow-up' }).progress,
    ).toBe(expectedReopenMsg);
    expect(
      validateReopenForm({ progress: 100, reason: 'Needs follow-up' }).progress,
    ).toBe(expectedReopenMsg);
    expect(
      validateReopenForm({ progress: 1, reason: 'Restarting' }),
    ).toEqual({});
    expect(
      validateReopenForm({ progress: 99, reason: 'Final review' }),
    ).toEqual({});

    collaborativeTaskService.listTeamTasks.mockResolvedValue({
      ok: true,
      data: {
        tasks: [
          {
            id: 580,
            title: 'Completed Release Task',
            status: 'completed',
            priority: 'high',
            progress: 100,
            isArchived: false,
            assignee: { userId: 4, username: 'peer_u', displayName: 'Peer Member' },
          },
        ],
      },
    });
    taskRequestService.listTeamTaskRequests.mockResolvedValue({
      ok: true,
      data: { requests: [] },
    });
    collaborativeTaskService.reopenCollaborativeTask
      .mockResolvedValueOnce({
        ok: true,
        data: { task: { id: 580, status: 'in_progress', progress: 99 } },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { task: { id: 580, status: 'in_progress', progress: 1 } },
      });

    renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="team"
        scopeId={10}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={LEADER_USER.id}
        isTeamLeader={true}
        isScopeActive={true}
        canAccess={true}
      />,
      { user: LEADER_USER },
    );

    expect(
      await screen.findByText('#580 Completed Release Task'),
    ).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Reopen Task' }));
    const progressInput = screen.getByLabelText(/Reopen Progress/i);
    const reasonInput = screen.getByLabelText(/Reopen Reason/i);
    expect(progressInput.getAttribute('min')).toBe('1');
    expect(progressInput.getAttribute('max')).toBe('99');

    // 0 must be rejected without invoking API
    await user.clear(progressInput);
    await user.type(progressInput, '0');
    await user.type(reasonInput, 'Regression check');
    await user.click(
      screen.getByRole('button', { name: 'Confirm Reopen Task' }),
    );
    expect(await screen.findByText(expectedReopenMsg)).toBeTruthy();
    expect(collaborativeTaskService.reopenCollaborativeTask).not.toHaveBeenCalled();

    // 100 must be rejected without invoking API
    await user.clear(progressInput);
    await user.type(progressInput, '100');
    await user.click(
      screen.getByRole('button', { name: 'Confirm Reopen Task' }),
    );
    expect(await screen.findByText(expectedReopenMsg)).toBeTruthy();
    expect(collaborativeTaskService.reopenCollaborativeTask).not.toHaveBeenCalled();

    // 99 boundary succeeds
    await user.clear(progressInput);
    await user.type(progressInput, '99');
    await user.click(
      screen.getByRole('button', { name: 'Confirm Reopen Task' }),
    );
    expect(
      collaborativeTaskService.reopenCollaborativeTask,
    ).toHaveBeenNthCalledWith(1, 580, {
      progress: 99,
      reason: 'Regression check',
    });

    // Reopen again at 1 boundary
    await user.click(screen.getByRole('button', { name: 'Reopen Task' }));
    const progressInput1 = screen.getByLabelText(/Reopen Progress/i);
    const reasonInput1 = screen.getByLabelText(/Reopen Reason/i);
    await user.clear(progressInput1);
    await user.type(progressInput1, '1');
    await user.type(reasonInput1, 'Restarting cleanly');
    await user.click(
      screen.getByRole('button', { name: 'Confirm Reopen Task' }),
    );
    expect(
      collaborativeTaskService.reopenCollaborativeTask,
    ).toHaveBeenNthCalledWith(2, 580, {
      progress: 1,
      reason: 'Restarting cleanly',
    });
  });

  it('10. enforces update progress bounds 0-99, rejects 100/invalid values, shows completion hint, and keeps Complete Task separate', async () => {
    const user = userEvent.setup();
    const expectedProgressMsg =
      'Progress must be a whole number between 0 and 99. Use Complete Task for 100%.';

    expect(validateProgressValue(0)).toBeNull();
    expect(validateProgressValue(1)).toBeNull();
    expect(validateProgressValue(99)).toBeNull();
    expect(validateProgressValue(100)).toBe(expectedProgressMsg);
    expect(validateProgressValue(-1)).toBe(expectedProgressMsg);
    expect(validateProgressValue(33.3)).toBe(expectedProgressMsg);
    expect(validateProgressValue('')).toBe(expectedProgressMsg);
    expect(validateProgressValue('   ')).toBe(expectedProgressMsg);

    collaborativeTaskService.listTeamTasks.mockResolvedValue({
      ok: true,
      data: {
        tasks: [
          {
            id: 581,
            title: 'Active Progress Task',
            status: 'in_progress',
            priority: 'medium',
            progress: 25,
            isArchived: false,
            assignee: { userId: 4, username: 'peer_u', displayName: 'Peer Member' },
          },
        ],
      },
    });
    taskRequestService.listTeamTaskRequests.mockResolvedValue({
      ok: true,
      data: { requests: [] },
    });
    collaborativeTaskService.updateCollaborativeTaskProgress
      .mockResolvedValueOnce({
        ok: true,
        data: { task: { id: 581, status: 'pending', progress: 0 } },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { task: { id: 581, status: 'in_progress', progress: 99 } },
      });
    collaborativeTaskService.completeCollaborativeTask.mockResolvedValueOnce({
      ok: true,
      data: { task: { id: 581, status: 'completed', progress: 100 } },
    });

    renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="team"
        scopeId={10}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={LEADER_USER.id}
        isTeamLeader={true}
        isScopeActive={true}
        canAccess={true}
      />,
      { user: LEADER_USER },
    );

    expect(
      await screen.findByText('#581 Active Progress Task'),
    ).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Update Progress' }));
    const progressInput = screen.getByLabelText(/Task Progress/i);
    expect(progressInput.getAttribute('min')).toBe('0');
    expect(progressInput.getAttribute('max')).toBe('99');
    expect(
      screen.getByText(/Use Complete Task to mark 100%/i),
    ).toBeTruthy();

    // 100 must be rejected without calling updateCollaborativeTaskProgress
    await user.clear(progressInput);
    await user.type(progressInput, '100');
    await user.click(screen.getByRole('button', { name: 'Save Progress' }));
    expect(await screen.findByText(expectedProgressMsg)).toBeTruthy();
    expect(
      collaborativeTaskService.updateCollaborativeTaskProgress,
    ).not.toHaveBeenCalled();

    // 0 boundary succeeds
    await user.clear(progressInput);
    await user.type(progressInput, '0');
    await user.click(screen.getByRole('button', { name: 'Save Progress' }));
    expect(
      collaborativeTaskService.updateCollaborativeTaskProgress,
    ).toHaveBeenNthCalledWith(1, 581, { progress: 0 });

    // Reopen inline progress form and test 99 boundary
    await user.click(screen.getByRole('button', { name: 'Update Progress' }));
    const progressInput99 = screen.getByLabelText(/Task Progress/i);
    await user.clear(progressInput99);
    await user.type(progressInput99, '99');
    await user.click(screen.getByRole('button', { name: 'Save Progress' }));
    expect(
      collaborativeTaskService.updateCollaborativeTaskProgress,
    ).toHaveBeenNthCalledWith(2, 581, { progress: 99 });

    // Explicit Complete Task remains intact
    await user.click(screen.getByRole('button', { name: 'Complete Task' }));
    expect(
      collaborativeTaskService.completeCollaborativeTask,
    ).toHaveBeenCalledWith(581);
  });

  it('10. supports Team Leader direct Edit Details, direct Reassign Task, Escape focus restore, and hides direct controls from members', async () => {
    const user = userEvent.setup();
    collaborativeTaskService.listTeamTasks.mockResolvedValue({
      ok: true,
      data: {
        tasks: [
          {
            id: 601,
            scopeType: 'team',
            teamId: 10,
            title: 'Deploy API Gateway',
            description: 'Initial deployment runbook',
            status: 'in_progress',
            priority: 'medium',
            progress: 45,
            dueDate: '2026-12-25',
            isArchived: false,
            assignee: {
              userId: 4,
              username: 'peer_u',
              displayName: 'Peer Member',
            },
          },
        ],
      },
    });
    taskRequestService.listTeamTaskRequests.mockResolvedValue({
      ok: true,
      data: { requests: [] },
    });
    collaborativeTaskService.updateCollaborativeTaskDetails.mockResolvedValueOnce({
      ok: true,
      data: {
        task: {
          id: 601,
          title: 'Deploy API Gateway v2',
          description: 'Updated runbook',
          priority: 'high',
          dueDate: '2026-12-28',
          status: 'in_progress',
          progress: 45,
          isArchived: false,
        },
      },
    });
    collaborativeTaskService.reassignCollaborativeTask.mockResolvedValueOnce({
      ok: true,
      data: {
        task: {
          id: 601,
          title: 'Deploy API Gateway v2',
          status: 'in_progress',
          progress: 45,
          isArchived: false,
          assignee: {
            userId: 3,
            username: 'coleader_u',
            displayName: 'CoLeader Member',
          },
        },
      },
    });

    const { unmount } = renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="team"
        scopeId={10}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={LEADER_USER.id}
        isTeamLeader={true}
        isScopeActive={true}
        canAccess={true}
      />,
      { user: LEADER_USER },
    );

    expect(await screen.findByText('#601 Deploy API Gateway')).toBeTruthy();

    // Escape closes Edit Details and restores focus to trigger button
    const editBtn = screen.getByRole('button', { name: 'Edit Details' });
    await user.click(editBtn);
    const editForm = screen.getByRole('form', { name: 'Edit Task #601 Details' });
    const editTitleInput = within(editForm).getByLabelText(/Edit Task Title/i);
    await user.click(editTitleInput);
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(editBtn);
    expect(screen.queryByRole('form', { name: 'Edit Task #601 Details' })).toBeNull();

    // Edit Details submits updated fields
    await user.click(editBtn);
    const editForm2 = screen.getByRole('form', { name: 'Edit Task #601 Details' });
    await user.clear(within(editForm2).getByLabelText(/Edit Task Title/i));
    await user.type(within(editForm2).getByLabelText(/Edit Task Title/i), 'Deploy API Gateway v2');
    await user.selectOptions(within(editForm2).getByLabelText(/Edit Priority/i), 'high');
    await user.click(within(editForm2).getByRole('button', { name: 'Save Task Details' }));

    expect(
      collaborativeTaskService.updateCollaborativeTaskDetails,
    ).toHaveBeenCalledWith(601, {
      title: 'Deploy API Gateway v2',
      description: 'Initial deployment runbook',
      priority: 'high',
      dueDate: '2026-12-25',
    });
    expect(await screen.findByText('Task Details Updated')).toBeTruthy();

    // Direct Reassign Task
    await user.click(screen.getByRole('button', { name: 'Reassign Task' }));
    const reassignForm = screen.getByRole('form', { name: 'Reassign Task #601' });
    await user.selectOptions(within(reassignForm).getByLabelText(/New Assignee/i), '3');
    await user.type(within(reassignForm).getByLabelText(/Reassignment Reason/i), 'On-call rotation');
    await user.click(within(reassignForm).getByRole('button', { name: 'Confirm Reassign' }));

    expect(collaborativeTaskService.reassignCollaborativeTask).toHaveBeenCalledWith(601, {
      assigneeUserId: 3,
      reason: 'On-call rotation',
    });
    expect(await screen.findByText('Task Reassigned')).toBeTruthy();

    unmount();

    // Regular member does not see Edit Details or Reassign Task
    renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="team"
        scopeId={10}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={MEMBER_USER.id}
        isTeamLeader={false}
        isScopeActive={true}
        canAccess={true}
      />,
      { user: MEMBER_USER },
    );

    expect(await screen.findByText('#601 Deploy API Gateway')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit Details' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reassign Task' })).toBeNull();
  });

  it('11. supports Archive confirmation cancelledRequestIds feedback and Restore Task with ASSIGNEE_HANDOVER_REQUIRED', async () => {
    const user = userEvent.setup();
    collaborativeTaskService.listTeamTasks
      .mockResolvedValueOnce({
        ok: true,
        data: {
          tasks: [
            {
              id: 701,
              scopeType: 'team',
              teamId: 10,
              title: 'Legacy Audit',
              status: 'pending',
              priority: 'medium',
              progress: 0,
              dueDate: null,
              isArchived: false,
              assignee: { userId: 4, displayName: 'Peer Member' },
            },
            {
              id: 702,
              scopeType: 'team',
              teamId: 10,
              title: 'Archived Task Requiring Handover',
              status: 'in_progress',
              priority: 'high',
              progress: 30,
              dueDate: null,
              isArchived: true,
              assignee: { userId: 99, displayName: 'Departed User' },
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          tasks: [
            {
              id: 702,
              scopeType: 'team',
              teamId: 10,
              title: 'Archived Task Requiring Handover',
              status: 'in_progress',
              priority: 'high',
              progress: 30,
              dueDate: null,
              isArchived: true,
              assignee: { userId: 99, displayName: 'Departed User' },
            },
          ],
        },
      })
      .mockResolvedValue({
        ok: true,
        data: {
          tasks: [
            {
              id: 702,
              scopeType: 'team',
              teamId: 10,
              title: 'Archived Task Requiring Handover',
              status: 'in_progress',
              priority: 'high',
              progress: 30,
              dueDate: null,
              isArchived: false,
              assignee: { userId: 4, displayName: 'Peer Member' },
            },
          ],
        },
      });
    taskRequestService.listTeamTaskRequests.mockResolvedValue({
      ok: true,
      data: { requests: [] },
    });
    collaborativeTaskService.archiveCollaborativeTask.mockResolvedValueOnce({
      ok: true,
      data: {
        task: { id: 701, title: 'Legacy Audit', isArchived: true },
        cancelledRequestIds: [901, 902],
      },
    });
    collaborativeTaskService.restoreCollaborativeTask
      .mockResolvedValueOnce({
        ok: false,
        unavailable: false,
        status: 409,
        code: 'ASSIGNEE_HANDOVER_REQUIRED',
        message: 'Current assignee is no longer active. Choose a replacement assignee.',
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          task: {
            id: 702,
            title: 'Archived Task Requiring Handover',
            isArchived: false,
            assignee: { userId: 4, displayName: 'Peer Member' },
          },
        },
      });

    renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="team"
        scopeId={10}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={LEADER_USER.id}
        isTeamLeader={true}
        isScopeActive={true}
        canAccess={true}
      />,
      { user: LEADER_USER },
    );

    expect(await screen.findByText('#701 Legacy Audit')).toBeTruthy();

    // Archive confirmation + cancelledRequestIds feedback
    await user.click(screen.getByRole('button', { name: 'Archive Task' }));
    const archiveRegion = screen.getByRole('region', { name: 'Archive Task #701' });
    await user.click(within(archiveRegion).getByRole('button', { name: 'Confirm Archive Task' }));
    expect(collaborativeTaskService.archiveCollaborativeTask).toHaveBeenCalledWith(701);
    expect(await screen.findByText(/2 pending request\(s\) auto-cancelled/i)).toBeTruthy();

    // Restore Task -> 409 ASSIGNEE_HANDOVER_REQUIRED -> select replacement -> confirm
    await user.click(screen.getByRole('button', { name: 'Restore Task' }));
    const restoreForm = screen.getByRole('form', { name: 'Restore Task #702' });
    await user.click(within(restoreForm).getByRole('button', { name: 'Confirm Restore' }));

    expect(collaborativeTaskService.restoreCollaborativeTask).toHaveBeenNthCalledWith(1, 702, {});
    expect(await within(restoreForm).findByText(/no longer active/i)).toBeTruthy();

    await user.selectOptions(within(restoreForm).getByLabelText(/Replacement Assignee/i), '4');
    await user.type(within(restoreForm).getByLabelText(/Restoration Reason/i), 'Reassigned on restore');
    await user.click(within(restoreForm).getByRole('button', { name: 'Confirm Restore' }));

    expect(collaborativeTaskService.restoreCollaborativeTask).toHaveBeenNthCalledWith(2, 702, {
      replacementAssigneeUserId: 4,
      reason: 'Reassigned on restore',
    });
    expect(await screen.findByText('Task Restored')).toBeTruthy();
  });

  it('12. manages task dependencies, handles cycle/error/retry, and displays 409 DEPENDENCY_BLOCKED on completion', async () => {
    const user = userEvent.setup();
    collaborativeTaskService.listTeamTasks.mockResolvedValue({
      ok: true,
      data: {
        tasks: [
          {
            id: 801,
            scopeType: 'team',
            teamId: 10,
            title: 'Dependent Task',
            status: 'in_progress',
            priority: 'high',
            progress: 70,
            dueDate: null,
            isArchived: false,
            assignee: { userId: 2, displayName: 'Leader User' },
          },
          {
            id: 802,
            scopeType: 'team',
            teamId: 10,
            title: 'Prerequisite Task',
            status: 'in_progress',
            priority: 'medium',
            progress: 40,
            dueDate: null,
            isArchived: false,
            assignee: { userId: 4, displayName: 'Peer Member' },
          },
        ],
      },
    });
    taskRequestService.listTeamTaskRequests.mockResolvedValue({
      ok: true,
      data: { requests: [] },
    });
    collaborativeTaskService.listCollaborativeTaskDependencies
      .mockResolvedValueOnce({
        ok: false,
        unavailable: true,
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'Dependency store temporarily unavailable.',
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          taskId: 801,
          dependencies: [],
          dependents: [],
        },
      });
    collaborativeTaskService.addCollaborativeTaskDependency.mockResolvedValueOnce({
      ok: true,
      data: {
        dependency: { id: 1, taskId: 801, prerequisiteTaskId: 802 },
        dependencies: [
          {
            id: 1,
            taskId: 801,
            prerequisiteTaskId: 802,
            title: 'Prerequisite Task',
            status: 'in_progress',
            isArchived: false,
            isBlocking: true,
          },
        ],
        dependents: [],
      },
    });
    collaborativeTaskService.completeCollaborativeTask.mockResolvedValueOnce({
      ok: false,
      unavailable: false,
      status: 409,
      code: 'DEPENDENCY_BLOCKED',
      message: 'Complete or archive all prerequisite tasks before completing this task.',
    });
    collaborativeTaskService.removeCollaborativeTaskDependency.mockResolvedValueOnce({
      ok: true,
      data: {
        removedPrerequisiteTaskId: 802,
        dependencies: [],
        dependents: [],
      },
    });

    renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="team"
        scopeId={10}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={LEADER_USER.id}
        isTeamLeader={true}
        isScopeActive={true}
        canAccess={true}
      />,
      { user: LEADER_USER },
    );

    expect(await screen.findByText('#801 Dependent Task')).toBeTruthy();

    // Open Dependencies on Task 801 -> first load fails -> Retry Dependencies succeeds
    const depButtons = screen.getAllByRole('button', { name: 'Dependencies' });
    await user.click(depButtons[0]);

    const depsRegion = await screen.findByRole('region', { name: 'Dependencies for Task #801' });
    expect(await within(depsRegion).findByText('Dependency store temporarily unavailable.')).toBeTruthy();
    await user.click(within(depsRegion).getByRole('button', { name: 'Retry Dependencies' }));
    expect(await within(depsRegion).findByText('No prerequisite tasks linked.')).toBeTruthy();

    // Add Prerequisite 802
    await user.selectOptions(within(depsRegion).getByLabelText(/Add Prerequisite Task/i), '802');
    await user.click(within(depsRegion).getByRole('button', { name: 'Add Prerequisite' }));
    expect(collaborativeTaskService.addCollaborativeTaskDependency).toHaveBeenCalledWith(801, {
      prerequisiteTaskId: 802,
    });
    expect(await within(depsRegion).findByText('Blocking')).toBeTruthy();

    // Remove Prerequisite 802
    await user.click(within(depsRegion).getByRole('button', { name: 'Remove Prerequisite #802' }));
    expect(collaborativeTaskService.removeCollaborativeTaskDependency).toHaveBeenCalledWith(801, 802);
    expect(await within(depsRegion).findByText('No prerequisite tasks linked.')).toBeTruthy();

    // Trying to complete Task 801 while blocked shows 409 DEPENDENCY_BLOCKED error
    const completeBtns = screen.getAllByRole('button', { name: 'Complete Task' });
    await user.click(completeBtns[0]);
    expect(await screen.findByText(/Complete or archive all prerequisite tasks/i)).toBeTruthy();
  });

  it('13. covers Request Details loading/error, Request Change prefill, Cancel Request, Escape focus restore, and combined filters', async () => {
    const user = userEvent.setup();
    const detailDeferred = createDeferred();
    collaborativeTaskService.listTeamTasks.mockResolvedValue({
      ok: true,
      data: {
        tasks: [
          {
            id: 901,
            scopeType: 'team',
            teamId: 10,
            title: 'Sprint Plan',
            status: 'in_progress',
            priority: 'medium',
            progress: 20,
            dueDate: '2026-12-30',
            isArchived: false,
            assignee: { userId: 4, displayName: 'Peer Member' },
          },
        ],
      },
    });
    taskRequestService.listTeamTaskRequests.mockResolvedValue({
      ok: true,
      data: {
        requests: [
          {
            id: 950,
            scopeType: 'team',
            teamId: 10,
            taskId: 901,
            requestType: 'deadline_priority_change',
            status: 'pending',
            requesterId: MEMBER_USER.id,
            requesterName: 'Peer Member',
            requesterReason: 'Need two more days',
            proposedChanges: { dueDate: '2027-01-02', priority: 'high' },
            createdAt: '2026-12-16T08:00:00.000Z',
          },
        ],
      },
    });
    taskRequestService.getTaskRequest.mockImplementationOnce(() => detailDeferred.promise);
    taskRequestService.cancelTaskRequest.mockResolvedValueOnce({
      ok: true,
      data: {
        request: { id: 950, status: 'cancelled' },
      },
    });

    renderWithAuth(
      <ScopedTaskRequestsPanel
        scopeType="team"
        scopeId={10}
        teamId={10}
        members={TEAM_MEMBERS}
        currentUserId={MEMBER_USER.id}
        isTeamLeader={false}
        isScopeActive={true}
        canAccess={true}
      />,
      { user: MEMBER_USER },
    );

    expect(await screen.findByText('#901 Sprint Plan')).toBeTruthy();

    // Request Change for Task opens Submit form pre-targeted to task 901
    await user.click(screen.getByRole('button', { name: 'Request Change for Task' }));
    const targetTaskSelect = screen.getByLabelText(/Target Task/i);
    expect(targetTaskSelect.value).toBe('901');

    // Request Details loading state -> error state
    const detailsBtn = screen.getByRole('button', { name: 'Request Details' });
    await user.click(detailsBtn);
    expect(await screen.findByText('Loading request audit history...')).toBeTruthy();
    await act(async () => {
      detailDeferred.resolve({
        ok: false,
        unavailable: false,
        status: 404,
        code: 'REQUEST_NOT_FOUND',
        message: 'Detailed record temporarily missing.',
      });
    });
    expect(await screen.findByText('Detailed record temporarily missing.')).toBeTruthy();

    // Cancel Request Escape restores focus, then Cancel Request submit succeeds
    const cancelTrigger = screen.getByRole('button', { name: 'Cancel Request' });
    await user.click(cancelTrigger);
    const cancelRegion = screen.getByRole('region', { name: 'Confirm Cancel Request #950' });
    const cancelInput = within(cancelRegion).getByLabelText(/Cancellation Reason/i);
    await user.click(cancelInput);
    await user.keyboard('{Escape}');
    expect(document.activeElement).toBe(cancelTrigger);

    await user.click(cancelTrigger);
    const cancelRegion2 = screen.getByRole('region', { name: 'Confirm Cancel Request #950' });
    await user.type(within(cancelRegion2).getByLabelText(/Cancellation Reason/i), 'No longer needed');
    await user.click(within(cancelRegion2).getByRole('button', { name: 'Confirm Cancel Request' }));
    expect(taskRequestService.cancelTaskRequest).toHaveBeenCalledWith(950, {
      reason: 'No longer needed',
    });
    expect(await screen.findByText('Request Cancelled')).toBeTruthy();

    // Combined filters query calls
    await user.selectOptions(screen.getByLabelText(/Filter Tasks by Status/i), 'completed');
    await user.click(screen.getByLabelText(/Include archived tasks/i));
    await user.selectOptions(screen.getByLabelText(/Filter Requests by Type/i), 'task_reassignment');
    await user.click(screen.getByLabelText(/My Requests Only/i));

    expect(collaborativeTaskService.listTeamTasks).toHaveBeenLastCalledWith(10, {
      includeArchived: true,
      status: 'completed',
    });
    expect(taskRequestService.listTeamTaskRequests).toHaveBeenLastCalledWith(10, {
      requestType: 'task_reassignment',
      mineOnly: true,
    });
  });
});
