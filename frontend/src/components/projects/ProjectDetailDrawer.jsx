import { useMemo, useState } from 'react';
import {
  canAddProjectMember,
  canManageProjectLeadership,
  canRemoveProjectMember,
  getActiveTasksForMemberInProject,
  getEligibleHandoverReplacements,
  getEligibleProjectLeaderCandidates,
  getEligibleProjectMemberCandidates,
  PROJECT_STATUSES,
} from '../../utils/projectPermissions.js';
import Badge from '../Badge.jsx';
import Button from '../Button.jsx';
import Drawer from '../Drawer.jsx';
import Icon from '../Icon.jsx';
import './ProjectDetailDrawer.css';

function formatTimestamp(isoString) {
  if (!isoString) return 'Unknown';
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return isoString;
  return parsed.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatProjectRoleLabel(role) {
  if (role === 'project_leader') return 'Project Leader';
  if (role === 'project_member') return 'Member';
  return null;
}

function describeMembershipEvent(event) {
  const prevRole = formatProjectRoleLabel(event?.previousRole);
  const nextRole = formatProjectRoleLabel(event?.newRole);

  switch (event?.eventType) {
    case 'added':
      return nextRole ? `Added as ${nextRole}` : 'Added to project';
    case 'role_changed':
      if (prevRole && nextRole) {
        return `Role changed: ${prevRole} → ${nextRole}`;
      }
      return nextRole ? `Role updated to ${nextRole}` : 'Project role updated';
    case 'removed':
      return prevRole
        ? `Removed from project (was ${prevRole})`
        : 'Removed from project';
    default:
      return 'Membership updated';
  }
}

function resolveUserDisplay(usersById, userId) {
  if (!userId) return 'Unknown User';
  return usersById.get(userId)?.displayName || userId;
}

function ProjectDetailDrawer({
  projectRow,
  currentPersona,
  teams = [],
  usersCatalog = [],
  teamMemberships = [],
  projectMemberships = [],
  projectTasks = [],
  taskAssignments = [],
  canViewAuditHistory = false,
  membershipEvents = [],
  onClose,
  onEditProject,
  onAppointLeader,
  onAddMember,
  onRemoveMember,
}) {
  const project = projectRow?.project || null;

  const [drawerFeedback, setDrawerFeedback] = useState(null);

  const [isLeaderFormOpen, setIsLeaderFormOpen] = useState(false);
  const [selectedLeaderUserId, setSelectedLeaderUserId] = useState('');
  const [leaderReason, setLeaderReason] = useState('');
  const [leaderFormError, setLeaderFormError] = useState('');

  const [isAddMemberOpen, setIsAddMemberOpen] = useState(false);
  const [selectedAddUserId, setSelectedAddUserId] = useState('');
  const [addMemberReason, setAddMemberReason] = useState('');
  const [addMemberError, setAddMemberError] = useState('');

  const [removingUserId, setRemovingUserId] = useState(null);
  const [removeReason, setRemoveReason] = useState('');
  const [handoverSelections, setHandoverSelections] = useState({});
  const [removeErrors, setRemoveErrors] = useState({});

  const usersById = useMemo(
    () => new Map(usersCatalog.map((user) => [user.userId, user])),
    [usersCatalog],
  );

  const activeMembers = useMemo(() => {
    if (!project) return [];
    return projectMemberships
      .filter((pm) => pm.projectId === project.id && pm.status === 'active')
      .map((pm) => {
        const catalogUser = usersById.get(pm.userId);
        const activeTasks = getActiveTasksForMemberInProject(
          projectTasks,
          project.id,
          pm.userId,
          taskAssignments,
        );
        return {
          ...pm,
          displayName: catalogUser?.displayName || pm.userId || 'Unknown User',
          roleLabel: catalogUser?.roleLabel || '',
          activeTaskCount: activeTasks.length,
        };
      })
      .sort((a, b) => {
        if (
          a.projectRole === 'project_leader' &&
          b.projectRole !== 'project_leader'
        ) {
          return -1;
        }
        if (
          b.projectRole === 'project_leader' &&
          a.projectRole !== 'project_leader'
        ) {
          return 1;
        }
        return a.displayName.localeCompare(b.displayName);
      });
  }, [project, projectMemberships, usersById, projectTasks, taskAssignments]);

  const eligibleLeaderCandidates = useMemo(() => {
    if (!project) return [];
    return getEligibleProjectLeaderCandidates(
      project.teamId,
      usersCatalog,
      teamMemberships,
    );
  }, [project, usersCatalog, teamMemberships]);

  const eligibleMemberCandidates = useMemo(() => {
    if (!project) return [];
    return getEligibleProjectMemberCandidates(
      project,
      usersCatalog,
      teamMemberships,
      projectMemberships,
    );
  }, [project, usersCatalog, teamMemberships, projectMemberships]);

  const sortedAuditEvents = useMemo(() => {
    if (!canViewAuditHistory || !project || !Array.isArray(membershipEvents)) {
      return [];
    }
    return [...membershipEvents].sort((a, b) =>
      (b.createdAt || '').localeCompare(a.createdAt || ''),
    );
  }, [canViewAuditHistory, project, membershipEvents]);

  if (!projectRow || !project) {
    return null;
  }

  const {
    effectiveTimezone,
    isTimezoneInherited,
    metrics,
    leaderState,
    leaderName,
    canEdit,
  } = projectRow;

  const isArchived = project.status === PROJECT_STATUSES.ARCHIVED;
  const isAllCompleted =
    metrics.taskCount > 0 && metrics.completedCount === metrics.taskCount;

  const allowManageLeadership = canManageProjectLeadership(
    project,
    currentPersona,
    teams,
    teamMemberships,
  );
  const allowAddMember = canAddProjectMember(
    project,
    currentPersona,
    teams,
    teamMemberships,
    projectMemberships,
  );
  const allowRemoveMember = canRemoveProjectMember(
    project,
    currentPersona,
    teams,
    teamMemberships,
  );

  const currentLeaderUserId =
    leaderState.ok && leaderState.leaderMembership
      ? leaderState.leaderMembership.userId
      : '';
  const assignableLeaderCandidates = eligibleLeaderCandidates.filter(
    (user) => user.userId !== currentLeaderUserId,
  );
  const resolvedLeaderCandidateId = assignableLeaderCandidates.some(
    (user) => user.userId === selectedLeaderUserId,
  )
    ? selectedLeaderUserId
    : assignableLeaderCandidates[0]?.userId || '';

  const resolvedAddUserId = eligibleMemberCandidates.some(
    (user) => user.userId === selectedAddUserId,
  )
    ? selectedAddUserId
    : eligibleMemberCandidates[0]?.userId || '';

  const departingTasks = removingUserId
    ? getActiveTasksForMemberInProject(
        projectTasks,
        project.id,
        removingUserId,
        taskAssignments,
      )
    : [];
  const eligibleHandoverReplacements = removingUserId
    ? getEligibleHandoverReplacements(
        project,
        usersCatalog,
        teamMemberships,
        projectMemberships,
        removingUserId,
      )
    : [];

  const handleAppointLeaderSubmit = (event) => {
    event.preventDefault();
    setLeaderFormError('');
    setDrawerFeedback(null);

    if (!resolvedLeaderCandidateId) {
      setLeaderFormError('Select an eligible active parent-team member.');
      return;
    }

    const result = onAppointLeader({
      projectId: project.id,
      userId: resolvedLeaderCandidateId,
      reason: leaderReason.trim() || null,
    });
    if (!result?.ok) {
      setLeaderFormError(
        result?.error || 'Unable to appoint Project Leader in local preview.',
      );
      return;
    }

    const appointedName = resolveUserDisplay(usersById, resolvedLeaderCandidateId);
    setIsLeaderFormOpen(false);
    setSelectedLeaderUserId('');
    setLeaderReason('');
    setDrawerFeedback({
      variant: 'green',
      message: `${appointedName} is now the active Project Leader for ${project.name}.`,
    });
  };

  const handleStepDownLeader = () => {
    setLeaderFormError('');
    setDrawerFeedback(null);

    const result = onAppointLeader({
      projectId: project.id,
      userId: null,
      reason: leaderReason.trim() || null,
    });
    if (!result?.ok) {
      setDrawerFeedback({
        variant: 'red',
        message:
          result?.error || 'Unable to step down Project Leader in local preview.',
      });
      return;
    }

    setIsLeaderFormOpen(false);
    setSelectedLeaderUserId('');
    setLeaderReason('');
    setDrawerFeedback({
      variant: 'green',
      message:
        'Project Leader stepped down to Member (0 active leaders remaining).',
    });
  };

  const handleAddMemberSubmit = (event) => {
    event.preventDefault();
    setAddMemberError('');
    setDrawerFeedback(null);

    if (!resolvedAddUserId) {
      setAddMemberError('Select an eligible active parent-team member to add.');
      return;
    }

    const result = onAddMember({
      projectId: project.id,
      userId: resolvedAddUserId,
      reason: addMemberReason.trim() || null,
    });
    if (!result?.ok) {
      setAddMemberError(
        result?.error || 'Unable to add project member in local preview.',
      );
      return;
    }

    const addedName = resolveUserDisplay(usersById, resolvedAddUserId);
    setIsAddMemberOpen(false);
    setSelectedAddUserId('');
    setAddMemberReason('');
    setDrawerFeedback({
      variant: 'green',
      message: `${addedName} was added as an active project member.`,
    });
  };

  const handleStartRemoveMember = (userId) => {
    if (!allowRemoveMember || userId === currentPersona.userId) {
      return;
    }
    setIsLeaderFormOpen(false);
    setIsAddMemberOpen(false);
    setRemovingUserId(userId);
    setRemoveReason('');
    setHandoverSelections({});
    setRemoveErrors({});
    setDrawerFeedback(null);
  };

  const handleCancelRemoveMember = () => {
    setRemovingUserId(null);
    setRemoveReason('');
    setHandoverSelections({});
    setRemoveErrors({});
  };

  const handleConfirmRemoveMember = (event, member) => {
    event.preventDefault();
    setDrawerFeedback(null);

    if (member.userId === currentPersona.userId) {
      return;
    }

    const nextErrors = {};
    const eligibleIds = new Set(
      eligibleHandoverReplacements.map((user) => user.userId),
    );

    if (departingTasks.length > 0 && eligibleHandoverReplacements.length === 0) {
      nextErrors.submit =
        'Cannot remove this member while no eligible active project replacement exists for their tasks.';
    }

    for (const task of departingTasks) {
      const replacementId = handoverSelections[task.id] || '';
      if (!replacementId || !eligibleIds.has(replacementId)) {
        nextErrors[task.id] =
          'Select an eligible replacement member for this active task.';
      }
    }

    setRemoveErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    const result = onRemoveMember({
      projectId: project.id,
      userId: member.userId,
      reason: removeReason.trim(),
      handovers: departingTasks.length > 0 ? handoverSelections : undefined,
    });
    if (!result?.ok) {
      setRemoveErrors({
        submit:
          result?.error || 'Unable to remove project member in local preview.',
      });
      return;
    }

    setRemovingUserId(null);
    setRemoveReason('');
    setHandoverSelections({});
    setRemoveErrors({});
    setDrawerFeedback({
      variant: 'green',
      message:
        departingTasks.length > 0
          ? `${member.displayName} was removed and ${departingTasks.length} active ${
              departingTasks.length === 1 ? 'task was' : 'tasks were'
            } handed over.`
          : `${member.displayName} was removed from this project.`,
    });
  };

  return (
    <Drawer
      isOpen={Boolean(project)}
      title={project.name}
      subtitle={`${project.id} · ${project.teamName || project.teamId}`}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <span
            className="st-project-drawer__muted"
            style={{ marginRight: 'auto' }}
          >
            Local preview only — changes are not saved to MySQL.
          </span>
          <Button variant="secondary" size="md" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      <div className="st-project-drawer">
        <div className="st-project-drawer__badges">
          <Badge variant={isArchived ? 'neutral' : 'green'} dot>
            {isArchived ? 'Archived · Read-Only' : 'Active'}
          </Badge>
          {!isArchived && metrics.overdueCount > 0 ? (
            <Badge variant="red">{metrics.overdueCount} overdue tasks</Badge>
          ) : null}
          <Badge variant="blue">
            {effectiveTimezone} ({isTimezoneInherited ? 'Inherited' : 'Override'})
          </Badge>
        </div>

        {isArchived ? (
          <div
            className="st-project-drawer__notice st-project-drawer__notice--neutral"
            role="status"
          >
            <Icon name="lock" size={15} />
            <span>
              This project is archived and strictly read-only. Definition edits,
              membership changes, and leadership changes are disabled.
            </span>
          </div>
        ) : null}

        {drawerFeedback ? (
          <div
            className={`st-project-drawer__notice st-project-drawer__notice--${drawerFeedback.variant}`}
            role={drawerFeedback.variant === 'red' ? 'alert' : 'status'}
          >
            <Icon
              name={drawerFeedback.variant === 'green' ? 'check' : 'risk'}
              size={15}
            />
            <span>{drawerFeedback.message}</span>
          </div>
        ) : null}

        <div className="st-project-drawer__meta-grid">
          <div className="st-project-drawer__meta-item">
            <span className="st-project-drawer__meta-label">Parent Team</span>
            <span className="st-project-drawer__meta-value">
              {project.teamName || project.teamId}
            </span>
          </div>

          <div className="st-project-drawer__meta-item">
            <span className="st-project-drawer__meta-label">Project Leader</span>
            <span className="st-project-drawer__meta-value">
              {!leaderState.ok ? (
                <Badge variant="red" title={leaderState.error || undefined}>
                  Invalid Leader State
                </Badge>
              ) : leaderName ? (
                leaderName
              ) : (
                <span className="st-project-drawer__muted">Unassigned</span>
              )}
            </span>
          </div>

          <div className="st-project-drawer__meta-item">
            <span className="st-project-drawer__meta-label">Active Members</span>
            <span className="st-project-drawer__meta-value tabular-nums">
              {metrics.memberCount}{' '}
              {metrics.memberCount === 1 ? 'member' : 'members'}
            </span>
          </div>

          <div className="st-project-drawer__meta-item">
            <span className="st-project-drawer__meta-label">Task Progress</span>
            <span className="st-project-drawer__meta-value tabular-nums">
              {metrics.averageProgress}% ({metrics.completedCount}/
              {metrics.taskCount} done
              {isAllCompleted ? ' · Complete' : ''})
            </span>
          </div>

          <div className="st-project-drawer__meta-item">
            <span className="st-project-drawer__meta-label">Last Updated</span>
            <span className="st-project-drawer__meta-value">
              {formatTimestamp(project.updatedAt)}
            </span>
          </div>

          <div className="st-project-drawer__meta-item">
            <span className="st-project-drawer__meta-label">Viewer Role</span>
            <span className="st-project-drawer__meta-value">
              {currentPersona.displayName} ({currentPersona.label})
            </span>
          </div>
        </div>

        {/* Overview & Full Description */}
        <section className="st-project-drawer__section">
          <div className="st-project-drawer__section-head">
            <h3 className="st-project-drawer__section-title">
              Project Overview
            </h3>
            {canEdit ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onEditProject(project)}
              >
                <Icon name="edit" size={14} />
                <span>Edit Project</span>
              </Button>
            ) : null}
          </div>

          {project.description ? (
            <p className="st-project-drawer__description">
              {project.description}
            </p>
          ) : (
            <p className="st-project-drawer__muted">
              No project description has been recorded.
            </p>
          )}
        </section>

        {/* Project Leadership */}
        <section className="st-project-drawer__section">
          <div className="st-project-drawer__section-head">
            <h3 className="st-project-drawer__section-title">
              Project Leadership
            </h3>
            <div className="st-project-drawer__form-actions">
              <Badge
                variant={
                  !leaderState.ok ? 'red' : leaderName ? 'blue' : 'neutral'
                }
              >
                {!leaderState.ok
                  ? 'Invariant Violation'
                  : leaderName
                    ? '1 Active Leader'
                    : 'Unassigned'}
              </Badge>
              {allowManageLeadership && leaderState.ok && !isLeaderFormOpen ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setIsAddMemberOpen(false);
                    handleCancelRemoveMember();
                    setIsLeaderFormOpen(true);
                    setLeaderFormError('');
                    setDrawerFeedback(null);
                  }}
                >
                  <Icon name="users" size={14} />
                  <span>{leaderName ? 'Change Leader' : 'Appoint Leader'}</span>
                </Button>
              ) : null}
            </div>
          </div>

          {!leaderState.ok ? (
            <div
              className="st-project-drawer__notice st-project-drawer__notice--red"
              role="alert"
            >
              <Icon name="risk" size={15} />
              <span>{leaderState.error}</span>
            </div>
          ) : (
            <p className="st-project-drawer__muted">
              {leaderName
                ? `${leaderName} currently serves as the active Project Leader for this project.`
                : 'No active Project Leader is currently appointed (0 or 1 active Project Leader allowed).'}
            </p>
          )}

          {allowManageLeadership && leaderState.ok && isLeaderFormOpen ? (
            <form
              className="st-project-drawer__form"
              onSubmit={handleAppointLeaderSubmit}
              noValidate
            >
              <div className="st-project-drawer__field">
                <label
                  htmlFor="drawer-appoint-leader-select"
                  className="st-project-drawer__label"
                >
                  Select Active Parent-Team Member
                </label>
                {assignableLeaderCandidates.length > 0 ? (
                  <select
                    id="drawer-appoint-leader-select"
                    className="st-project-drawer__select"
                    value={resolvedLeaderCandidateId}
                    onChange={(event) => {
                      setSelectedLeaderUserId(event.target.value);
                      if (leaderFormError) setLeaderFormError('');
                    }}
                  >
                    {assignableLeaderCandidates.map((candidate) => {
                      const alreadyInProject = activeMembers.some(
                        (member) => member.userId === candidate.userId,
                      );
                      return (
                        <option key={candidate.userId} value={candidate.userId}>
                          {candidate.displayName} ({candidate.roleLabel})
                          {alreadyInProject ? '' : ' — will also join project'}
                        </option>
                      );
                    })}
                  </select>
                ) : (
                  <p className="st-project-drawer__muted">
                    No other active parent-team members are available to appoint.
                  </p>
                )}
              </div>

              <div className="st-project-drawer__field">
                <label
                  htmlFor="drawer-appoint-leader-reason"
                  className="st-project-drawer__label"
                >
                  Reason (Optional)
                </label>
                <input
                  id="drawer-appoint-leader-reason"
                  type="text"
                  className="st-project-drawer__input"
                  value={leaderReason}
                  onChange={(event) => setLeaderReason(event.target.value)}
                  placeholder="Optional note for leadership audit history..."
                  maxLength={300}
                />
              </div>

              {leaderFormError ? (
                <span className="st-project-drawer__error" role="alert">
                  {leaderFormError}
                </span>
              ) : null}

              <div className="st-project-drawer__form-actions">
                {leaderName ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleStepDownLeader}
                  >
                    Step Down Leader
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setIsLeaderFormOpen(false);
                    setLeaderFormError('');
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={assignableLeaderCandidates.length === 0}
                >
                  {leaderName ? 'Confirm Change' : 'Confirm Appointment'}
                </Button>
              </div>
            </form>
          ) : null}
        </section>

        {/* Active Project Members & Onboarding */}
        <section className="st-project-drawer__section">
          <div className="st-project-drawer__section-head">
            <h3 className="st-project-drawer__section-title">
              Active Project Members
            </h3>
            <div className="st-project-drawer__form-actions">
              <Badge variant="neutral" className="tabular-nums">
                {activeMembers.length} active
              </Badge>
              {allowAddMember && !isAddMemberOpen ? (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={eligibleMemberCandidates.length === 0}
                  title={
                    eligibleMemberCandidates.length === 0
                      ? 'All active parent-team members are already in this project.'
                      : undefined
                  }
                  onClick={() => {
                    setIsLeaderFormOpen(false);
                    handleCancelRemoveMember();
                    setIsAddMemberOpen(true);
                    setAddMemberError('');
                    setDrawerFeedback(null);
                  }}
                >
                  <Icon name="plus" size={14} />
                  <span>Add Member</span>
                </Button>
              ) : null}
            </div>
          </div>

          {allowAddMember && isAddMemberOpen ? (
            <form
              className="st-project-drawer__form"
              onSubmit={handleAddMemberSubmit}
              noValidate
            >
              <div className="st-project-drawer__field">
                <label
                  htmlFor="drawer-add-member-select"
                  className="st-project-drawer__label"
                >
                  Eligible Active Parent-Team Member
                </label>
                {eligibleMemberCandidates.length > 0 ? (
                  <select
                    id="drawer-add-member-select"
                    className="st-project-drawer__select"
                    value={resolvedAddUserId}
                    onChange={(event) => {
                      setSelectedAddUserId(event.target.value);
                      if (addMemberError) setAddMemberError('');
                    }}
                  >
                    {eligibleMemberCandidates.map((candidate) => (
                      <option key={candidate.userId} value={candidate.userId}>
                        {candidate.displayName} ({candidate.roleLabel})
                      </option>
                    ))}
                  </select>
                ) : (
                  <p className="st-project-drawer__muted">
                    All active members of the parent team are already active in
                    this project.
                  </p>
                )}
              </div>

              <div className="st-project-drawer__field">
                <label
                  htmlFor="drawer-add-member-reason"
                  className="st-project-drawer__label"
                >
                  Reason (Optional)
                </label>
                <input
                  id="drawer-add-member-reason"
                  type="text"
                  className="st-project-drawer__input"
                  value={addMemberReason}
                  onChange={(event) => setAddMemberReason(event.target.value)}
                  placeholder="Optional onboarding note..."
                  maxLength={300}
                />
              </div>

              {addMemberError ? (
                <span className="st-project-drawer__error" role="alert">
                  {addMemberError}
                </span>
              ) : null}

              <div className="st-project-drawer__form-actions">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setIsAddMemberOpen(false);
                    setAddMemberError('');
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={eligibleMemberCandidates.length === 0}
                >
                  Confirm Add
                </Button>
              </div>
            </form>
          ) : null}

          {activeMembers.length === 0 ? (
            <p className="st-project-drawer__muted">
              No active members are currently assigned to this project.
            </p>
          ) : (
            <ul className="st-project-roster">
              {activeMembers.map((member) => {
                const isProjectLeader = member.projectRole === 'project_leader';
                const isSelf = member.userId === currentPersona.userId;
                const isConfirmingRemoval =
                  allowRemoveMember && removingUserId === member.userId;

                return (
                  <li key={member.id} className="st-project-roster__item">
                    <div className="st-project-roster__row">
                      <div className="st-project-roster__main">
                        <div className="st-project-roster__top">
                          <span className="st-project-roster__name">
                            {member.displayName}
                          </span>
                          <Badge variant={isProjectLeader ? 'blue' : 'neutral'}>
                            {isProjectLeader ? 'Project Leader' : 'Member'}
                          </Badge>
                          {isSelf ? <Badge variant="neutral">You</Badge> : null}
                        </div>
                        <div className="st-project-roster__meta">
                          {member.roleLabel ? (
                            <span>{member.roleLabel}</span>
                          ) : null}
                          <span className="tabular-nums">
                            {member.activeTaskCount} active{' '}
                            {member.activeTaskCount === 1 ? 'task' : 'tasks'}
                          </span>
                          <span>Joined {formatTimestamp(member.joinedAt)}</span>
                        </div>
                      </div>

                      {allowRemoveMember ? (
                        <div className="st-project-roster__actions">
                          {isSelf ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled
                              title="Self-removal is disabled in UI preview."
                            >
                              Remove
                            </Button>
                          ) : !isConfirmingRemoval ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() =>
                                handleStartRemoveMember(member.userId)
                              }
                            >
                              Remove
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {allowRemoveMember && isSelf ? (
                      <p className="st-project-roster__self-note">
                        Self-removal is disabled: removing your project
                        membership would affect your project task assignment and
                        handover eligibility while your Team Leader oversight
                        and management authority remain.
                      </p>
                    ) : null}

                    {isConfirmingRemoval ? (
                      <form
                        className="st-project-handover-box"
                        onSubmit={(event) =>
                          handleConfirmRemoveMember(event, member)
                        }
                        noValidate
                      >
                        <div className="st-project-drawer__section-head">
                          <strong className="st-project-drawer__section-title">
                            Remove {member.displayName}
                          </strong>
                          <Badge
                            variant={
                              departingTasks.length > 0 ? 'amber' : 'neutral'
                            }
                          >
                            {departingTasks.length > 0
                              ? `${departingTasks.length} handover required`
                              : 'No active tasks'}
                          </Badge>
                        </div>

                        {isProjectLeader ? (
                          <div
                            className="st-project-drawer__notice st-project-drawer__notice--amber"
                            role="status"
                          >
                            <Icon name="info" size={15} />
                            <span>
                              This member is the active Project Leader. Removing
                              them will leave the project with no active Project
                              Leader (Unassigned).
                            </span>
                          </div>
                        ) : null}

                        {departingTasks.length > 0 ? (
                          eligibleHandoverReplacements.length === 0 ? (
                            <div
                              className="st-project-drawer__notice st-project-drawer__notice--red"
                              role="alert"
                            >
                              <Icon name="risk" size={15} />
                              <span>
                                {member.displayName} holds{' '}
                                {departingTasks.length} active incomplete{' '}
                                {departingTasks.length === 1 ? 'task' : 'tasks'}
                                , and no other active project member is
                                eligible to receive them. Add another member to
                                this project before removing{' '}
                                {member.displayName}.
                              </span>
                            </div>
                          ) : (
                            <div className="st-project-handover-list">
                              <span className="st-project-drawer__label">
                                Mandatory Task Handover
                              </span>
                              {departingTasks.map((task) => (
                                <div
                                  key={task.id}
                                  className="st-project-handover-item"
                                >
                                  <div className="st-project-handover-item__title">
                                    {task.id}: {task.title}
                                  </div>
                                  <div className="st-project-handover-item__meta">
                                    Status: {task.status}
                                    {task.dueDate
                                      ? ` · Due ${task.dueDate}`
                                      : ' · No Deadline'}
                                  </div>
                                  <select
                                    aria-label={`Replacement assignee for ${task.id}`}
                                    className={`st-project-drawer__select ${
                                      removeErrors[task.id]
                                        ? 'st-project-drawer__input--error'
                                        : ''
                                    }`}
                                    value={handoverSelections[task.id] || ''}
                                    onChange={(event) => {
                                      const nextUserId = event.target.value;
                                      setHandoverSelections((prev) => ({
                                        ...prev,
                                        [task.id]: nextUserId,
                                      }));
                                      if (removeErrors[task.id]) {
                                        setRemoveErrors((prev) => ({
                                          ...prev,
                                          [task.id]: undefined,
                                        }));
                                      }
                                    }}
                                  >
                                    <option value="">
                                      Select eligible replacement member...
                                    </option>
                                    {eligibleHandoverReplacements.map(
                                      (replacement) => (
                                        <option
                                          key={replacement.userId}
                                          value={replacement.userId}
                                        >
                                          {replacement.displayName} (
                                          {replacement.roleLabel})
                                        </option>
                                      ),
                                    )}
                                  </select>
                                  {removeErrors[task.id] ? (
                                    <span
                                      className="st-project-drawer__error"
                                      role="alert"
                                    >
                                      {removeErrors[task.id]}
                                    </span>
                                  ) : null}
                                </div>
                              ))}
                            </div>
                          )
                        ) : (
                          <p className="st-project-drawer__muted">
                            {member.displayName} has no active incomplete tasks
                            in this project.
                          </p>
                        )}

                        <div className="st-project-drawer__field">
                          <label
                            htmlFor={`drawer-remove-reason-${member.id}`}
                            className="st-project-drawer__label"
                          >
                            Removal Reason (Optional)
                          </label>
                          <input
                            id={`drawer-remove-reason-${member.id}`}
                            type="text"
                            className="st-project-drawer__input"
                            value={removeReason}
                            onChange={(event) =>
                              setRemoveReason(event.target.value)
                            }
                            placeholder="Optional note for membership audit history..."
                            maxLength={300}
                          />
                        </div>

                        {removeErrors.submit ? (
                          <span
                            className="st-project-drawer__error"
                            role="alert"
                          >
                            {removeErrors.submit}
                          </span>
                        ) : null}

                        <div className="st-project-drawer__form-actions">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={handleCancelRemoveMember}
                          >
                            Cancel
                          </Button>
                          <Button
                            type="submit"
                            variant="primary"
                            size="sm"
                            disabled={
                              departingTasks.length > 0 &&
                              eligibleHandoverReplacements.length === 0
                            }
                          >
                            {departingTasks.length > 0
                              ? 'Confirm Handover & Remove'
                              : 'Confirm Removal'}
                          </Button>
                        </div>
                      </form>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Membership Audit History (Frontend Preview Restriction: Team Leader Only) */}
        <section className="st-project-drawer__section">
          <div className="st-project-drawer__section-head">
            <h3 className="st-project-drawer__section-title">
              Membership Audit History
            </h3>
            <Badge variant={canViewAuditHistory ? 'blue' : 'neutral'}>
              {canViewAuditHistory ? 'Team Leader View' : 'Restricted'}
            </Badge>
          </div>

          {!canViewAuditHistory ? (
            <div
              className="st-project-drawer__notice st-project-drawer__notice--neutral"
              role="status"
            >
              <Icon name="shield" size={15} />
              <span>
                Complete project membership audit history is visible to the Team
                Leader only in this preview. Server-side audit authorization
                will be enforced by the backend API.
              </span>
            </div>
          ) : sortedAuditEvents.length === 0 ? (
            <p className="st-project-drawer__muted">
              No membership events recorded for this project yet.
            </p>
          ) : (
            <ul className="st-project-history-list">
              {sortedAuditEvents.map((event) => {
                const targetName = resolveUserDisplay(usersById, event.userId);
                const actorName = resolveUserDisplay(
                  usersById,
                  event.actorUserId,
                );
                const eventSummary = describeMembershipEvent(event);

                return (
                  <li key={event.id} className="st-project-history-item">
                    <div className="st-project-history-item__head">
                      <strong>
                        {targetName} · {eventSummary}
                      </strong>
                      <span className="st-project-drawer__muted">
                        {formatTimestamp(event.createdAt)}
                      </span>
                    </div>
                    <div className="st-project-history-item__meta">
                      Recorded by {actorName}
                    </div>
                    {event.reason ? (
                      <p className="st-project-history-item__reason">
                        Reason: {event.reason}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </Drawer>
  );
}

export default ProjectDetailDrawer;
