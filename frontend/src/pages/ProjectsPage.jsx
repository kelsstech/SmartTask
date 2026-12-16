import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import AuthAlert from '../components/auth/AuthAlert.jsx';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import Drawer from '../components/Drawer.jsx';
import EmptyState from '../components/EmptyState.jsx';
import Icon from '../components/Icon.jsx';
import ProjectFormModal from '../components/projects/ProjectFormModal.jsx';
import ScopedTaskRequestsPanel from '../components/requests/ScopedTaskRequestsPanel.jsx';
import SectionCard from '../components/SectionCard.jsx';
import StatCard from '../components/StatCard.jsx';
import { useAuth } from '../hooks/useAuth.js';
import {
  addProjectMember,
  archiveProject,
  changeProjectMemberRole,
  createProject,
  getProject,
  listProjectMembers,
  listProjectTasks,
  listTeamProjects,
  removeProjectMember,
  updateProject,
} from '../services/projectService.js';
import { listTeamMembers, listTeams } from '../services/teamService.js';
import '../components/projects/ProjectList.css';
import '../components/projects/ProjectDetailDrawer.css';
import './ProjectsPage.css';

function formatTimestamp(isoString) {
  if (!isoString) return 'Not available';
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return String(isoString);
  return parsed.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function normalizeApiError(res, fallbackMessage) {
  return {
    status: res?.status ?? 0,
    code: res?.code || null,
    unavailable: Boolean(res?.unavailable),
    message: res?.message || fallbackMessage,
  };
}

function formatArchiveError(res, fallbackMessage) {
  const status = res?.status ?? 0;
  const code = res?.code || null;
  const unavailable = Boolean(res?.unavailable);

  if (status === 409 && code === 'PROJECT_HAS_PENDING_REQUESTS') {
    return {
      status,
      code,
      unavailable: false,
      variant: 'amber',
      title: 'Pending Project Requests Exist',
      message: res?.message
        ? `${res.message} Pending project task requests must be resolved first.`
        : 'Pending project task requests must be resolved first before archiving this project.',
    };
  }

  if (status === 409 && code === 'PROJECT_ARCHIVED') {
    return {
      status,
      code,
      unavailable: false,
      variant: 'amber',
      title: 'Project Already Archived',
      message:
        res?.message ||
        'This project is already archived and read-only. Active directory refreshed.',
    };
  }

  if (status === 409 && code === 'TEAM_ARCHIVED') {
    return {
      status,
      code,
      unavailable: false,
      variant: 'amber',
      title: 'Parent Team Archived',
      message:
        res?.message ||
        'The parent team is archived and read-only. Active directory refreshed.',
    };
  }

  if (status === 403 && code === 'CSRF_EXPIRED') {
    return {
      status,
      code,
      unavailable: false,
      variant: 'blue',
      title: 'Security Token Expired',
      message: res?.message
        ? `${res.message} Please try archiving again.`
        : 'Your security token expired. Please try archiving again.',
    };
  }

  if (status === 403) {
    return {
      status,
      code,
      unavailable: false,
      variant: 'red',
      title: 'Authorization Required',
      message:
        res?.message ||
        'Active Team Leader authority is required to archive this project.',
    };
  }

  if (status === 401) {
    return {
      status,
      code,
      unavailable: false,
      variant: 'red',
      title: 'Session Expired',
      message:
        res?.message ||
        'Your session is no longer active. Please sign in again.',
    };
  }

  if (status === 503 || unavailable) {
    return {
      status,
      code: code || 'SERVICE_UNAVAILABLE',
      unavailable: true,
      variant: 'blue',
      title: 'Service Temporarily Unavailable',
      message:
        res?.message ||
        'Project archival is temporarily unavailable. Please try again.',
    };
  }

  return {
    status,
    code,
    unavailable: false,
    variant: 'red',
    title: 'Unable to Archive Project',
    message: res?.message || fallbackMessage,
  };
}

const MEMBER_REASON_MAX = 500;

function formatMemberDisplayName(member) {
  if (!member) return 'Selected user';
  return member.displayName || member.username || `User #${member.userId}`;
}

function validateMemberReason(rawReason) {
  const trimmed = String(rawReason ?? '').trim();
  if (trimmed.length > MEMBER_REASON_MAX) {
    return {
      ok: false,
      value: trimmed,
      error: `Reason must be ${MEMBER_REASON_MAX} characters or fewer.`,
    };
  }
  return {
    ok: true,
    value: trimmed === '' ? undefined : trimmed,
    error: '',
  };
}

function formatMembershipError(res, fallbackMessage, defaultTitle) {
  const status = res?.status ?? 0;
  const code = res?.code || null;
  const unavailable = Boolean(res?.unavailable);

  const conflictTitles = {
    TEAM_MEMBERSHIP_REQUIRED: 'Team Membership Required',
    ALREADY_PROJECT_MEMBER: 'Already Project Member',
    PROJECT_LEADER_ALREADY_EXISTS: 'Project Leader Already Exists',
    PROJECT_LEADER_REPLACEMENT_REQUIRED: 'Replacement Project Leader Required',
    INELIGIBLE_PROJECT_LEADER_REPLACEMENT: 'Ineligible Replacement Leader',
    TASK_HANDOVER_REQUIRED: 'Task Handover Required',
    INELIGIBLE_TASK_REPLACEMENT: 'Ineligible Task Replacement',
    PROJECT_ARCHIVED: 'Project Archived',
    TEAM_ARCHIVED: 'Parent Team Archived',
    TARGET_MEMBER_NOT_FOUND: 'Member Not Found',
  };

  if (code && conflictTitles[code]) {
    return {
      status,
      code,
      unavailable: false,
      variant: 'amber',
      title: conflictTitles[code],
      message: res?.message || fallbackMessage,
    };
  }

  if (status === 403 && code === 'CSRF_EXPIRED') {
    return {
      status,
      code,
      unavailable: false,
      variant: 'blue',
      title: 'Security Token Expired',
      message: res?.message
        ? `${res.message} Please try again.`
        : 'Your security token expired. Please try again.',
    };
  }

  if (status === 403) {
    return {
      status,
      code,
      unavailable: false,
      variant: 'red',
      title: 'Authorization Required',
      message:
        res?.message ||
        'You do not have permission to perform this membership action.',
    };
  }

  if (status === 401) {
    return {
      status,
      code,
      unavailable: false,
      variant: 'red',
      title: 'Session Expired',
      message:
        res?.message ||
        'Your session is no longer active. Please sign in again.',
    };
  }

  if (status === 422) {
    return {
      status,
      code,
      unavailable: false,
      variant: 'red',
      title: 'Validation Error',
      message: res?.message || fallbackMessage,
    };
  }

  if (status === 503 || unavailable) {
    return {
      status,
      code: code || 'SERVICE_UNAVAILABLE',
      unavailable: true,
      variant: 'blue',
      title: 'Service Temporarily Unavailable',
      message:
        res?.message ||
        'Project membership service is temporarily unavailable. Please try again.',
    };
  }

  return {
    status,
    code,
    unavailable: false,
    variant: 'red',
    title: defaultTitle || 'Membership Request Failed',
    message: res?.message || fallbackMessage,
  };
}

function isTeamOwner(team, userId) {
  if (!team || userId == null) return false;
  if (team.membership?.isOwner === true) return true;
  return Number(team.ownerUserId) === Number(userId);
}

function isTeamLeader(team) {
  return (
    team?.membership?.status === 'active' &&
    (team?.membership?.isTeamLeader === true ||
      team?.membership?.teamRole === 'team_leader')
  );
}

function getTeamRoleLabel(team, userId) {
  const owner = isTeamOwner(team, userId);
  const leader = isTeamLeader(team);
  if (owner && leader) return 'Team Owner · Team Leader';
  if (leader) return 'Team Leader';
  if (owner) return 'Team Owner · Team Member';
  return 'Team Member';
}

function getProjectAccessMeta(project, userIsTeamLeader) {
  const role = project?.membership?.projectRole || null;
  if (role === 'project_leader') {
    return { label: 'Project Leader', variant: 'blue' };
  }
  if (role === 'project_member') {
    return { label: 'Project Member', variant: 'neutral' };
  }
  if (userIsTeamLeader) {
    return {
      label: 'Team Leader View (Not a Member)',
      variant: 'neutral',
    };
  }
  return { label: 'No Direct Membership', variant: 'neutral' };
}

function ProjectsPage() {
  const { user, refreshSession } = useAuth();

  const [teams, setTeams] = useState([]);
  const [teamsStatus, setTeamsStatus] = useState('loading');
  const [teamsError, setTeamsError] = useState(null);
  const [selectedTeamId, setSelectedTeamId] = useState('');

  const [projects, setProjects] = useState([]);
  const [projectsStatus, setProjectsStatus] = useState('idle');
  const [projectsError, setProjectsError] = useState(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [accessFilter, setAccessFilter] = useState('all');

  const [drawerProjectId, setDrawerProjectId] = useState(null);
  const [detailStatus, setDetailStatus] = useState('idle');
  const [detailError, setDetailError] = useState(null);
  const [detailProject, setDetailProject] = useState(null);
  const [membersStatus, setMembersStatus] = useState('idle');
  const [membersError, setMembersError] = useState(null);
  const [projectMembers, setProjectMembers] = useState([]);

  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [createError, setCreateError] = useState(null);
  const [editProject, setEditProject] = useState(null);
  const [isUpdatingProject, setIsUpdatingProject] = useState(false);
  const [updateError, setUpdateError] = useState(null);
  const [isConfirmingArchive, setIsConfirmingArchive] = useState(false);
  const [isArchivingProject, setIsArchivingProject] = useState(false);
  const [archiveError, setArchiveError] = useState(null);

  const [teamMembers, setTeamMembers] = useState([]);
  const [teamMembersStatus, setTeamMembersStatus] = useState('idle');
  const [teamMembersError, setTeamMembersError] = useState(null);

  const [drawerBanner, setDrawerBanner] = useState(null);

  const [isAddMemberOpen, setIsAddMemberOpen] = useState(false);
  const [addMemberUserId, setAddMemberUserId] = useState('');
  const [addMemberRole, setAddMemberRole] = useState('project_member');
  const [addMemberReason, setAddMemberReason] = useState('');
  const [addMemberFieldErrors, setAddMemberFieldErrors] = useState({});
  const [addMemberError, setAddMemberError] = useState(null);
  const [isAddingMember, setIsAddingMember] = useState(false);

  const [roleChangeTarget, setRoleChangeTarget] = useState(null);
  const [roleChangeReason, setRoleChangeReason] = useState('');
  const [roleChangeFieldError, setRoleChangeFieldError] = useState('');
  const [roleChangeError, setRoleChangeError] = useState(null);
  const [isChangingRole, setIsChangingRole] = useState(false);

  const [removeTarget, setRemoveTarget] = useState(null);
  const [removeReason, setRemoveReason] = useState('');
  const [replacementLeaderUserId, setReplacementLeaderUserId] = useState('');
  const [handoverSelections, setHandoverSelections] = useState({});
  const [removeFieldErrors, setRemoveFieldErrors] = useState({});
  const [removeError, setRemoveError] = useState(null);
  const [isRemovingMember, setIsRemovingMember] = useState(false);
  const [removalTasksStatus, setRemovalTasksStatus] = useState('idle');
  const [removalTasks, setRemovalTasks] = useState([]);
  const [removalTasksError, setRemovalTasksError] = useState(null);

  const [actionBanner, setActionBanner] = useState(null);

  const archiveConfirmHeadingId = useId();
  const archiveConfirmDescriptionId = useId();
  const addMemberHeadingId = useId();
  const roleChangeHeadingId = useId();
  const removeMemberHeadingId = useId();

  const isMountedRef = useRef(true);
  const teamsRequestIdRef = useRef(0);
  const projectsRequestIdRef = useRef(0);
  const detailRequestIdRef = useRef(0);
  const teamMembersRequestIdRef = useRef(0);
  const removalTasksRequestIdRef = useRef(0);
  const selectedTeamIdRef = useRef('');
  const drawerProjectIdRef = useRef(null);
  const editProjectRef = useRef(null);
  const isConfirmingArchiveRef = useRef(false);
  const isAddMemberOpenRef = useRef(false);
  const roleChangeTargetRef = useRef(null);
  const removeTargetRef = useRef(null);
  const createLockRef = useRef(false);
  const updateLockRef = useRef(false);
  const archiveLockRef = useRef(false);
  const addMemberLockRef = useRef(false);
  const roleChangeLockRef = useRef(false);
  const removeLockRef = useRef(false);
  const archiveTriggerRef = useRef(null);
  const archiveCancelButtonRef = useRef(null);
  const pendingArchiveFocusRef = useRef(false);
  const addMemberTriggerRef = useRef(null);
  const addMemberUserSelectRef = useRef(null);
  const addMemberCancelButtonRef = useRef(null);
  const pendingAddFocusRef = useRef(false);
  const roleTriggerRefs = useRef({});
  const roleCancelButtonRef = useRef(null);
  const pendingRoleFocusUserIdRef = useRef(null);
  const removeTriggerRefs = useRef({});
  const removeCancelButtonRef = useRef(null);
  const pendingRemoveFocusUserIdRef = useRef(null);

  useEffect(() => {
    selectedTeamIdRef.current = selectedTeamId;
  }, [selectedTeamId]);

  useEffect(() => {
    drawerProjectIdRef.current = drawerProjectId;
  }, [drawerProjectId]);

  useEffect(() => {
    editProjectRef.current = editProject;
  }, [editProject]);

  useEffect(() => {
    isConfirmingArchiveRef.current = isConfirmingArchive;
  }, [isConfirmingArchive]);

  useEffect(() => {
    isAddMemberOpenRef.current = isAddMemberOpen;
  }, [isAddMemberOpen]);

  useEffect(() => {
    roleChangeTargetRef.current = roleChangeTarget;
  }, [roleChangeTarget]);

  useEffect(() => {
    removeTargetRef.current = removeTarget;
  }, [removeTarget]);

  useEffect(() => {
    if (isConfirmingArchive) {
      pendingArchiveFocusRef.current = false;
      archiveCancelButtonRef.current?.scrollIntoView?.({ block: 'nearest' });
      archiveCancelButtonRef.current?.focus();
      return;
    }

    if (pendingArchiveFocusRef.current) {
      pendingArchiveFocusRef.current = false;
      if (archiveTriggerRef.current instanceof HTMLElement) {
        archiveTriggerRef.current.focus();
      }
    }
  }, [isConfirmingArchive]);

  useEffect(() => {
    if (isAddMemberOpen) {
      pendingAddFocusRef.current = false;
      const focusNode =
        addMemberUserSelectRef.current || addMemberCancelButtonRef.current;
      focusNode?.scrollIntoView?.({ block: 'nearest' });
      focusNode?.focus();
      return;
    }

    if (pendingAddFocusRef.current) {
      pendingAddFocusRef.current = false;
      if (addMemberTriggerRef.current instanceof HTMLElement) {
        addMemberTriggerRef.current.focus();
      }
    }
  }, [isAddMemberOpen]);

  useEffect(() => {
    if (roleChangeTarget) {
      pendingRoleFocusUserIdRef.current = null;
      roleCancelButtonRef.current?.scrollIntoView?.({ block: 'nearest' });
      roleCancelButtonRef.current?.focus();
      return;
    }

    const focusUserId = pendingRoleFocusUserIdRef.current;
    if (focusUserId !== null) {
      pendingRoleFocusUserIdRef.current = null;
      const node = roleTriggerRefs.current[focusUserId];
      if (node instanceof HTMLElement) {
        node.focus();
      }
    }
  }, [roleChangeTarget]);

  useEffect(() => {
    if (removeTarget) {
      pendingRemoveFocusUserIdRef.current = null;
      removeCancelButtonRef.current?.scrollIntoView?.({ block: 'nearest' });
      removeCancelButtonRef.current?.focus();
      return;
    }

    const focusUserId = pendingRemoveFocusUserIdRef.current;
    if (focusUserId !== null) {
      pendingRemoveFocusUserIdRef.current = null;
      const node = removeTriggerRefs.current[focusUserId];
      if (node instanceof HTMLElement) {
        node.focus();
      }
    }
  }, [removeTarget]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      createLockRef.current = false;
      updateLockRef.current = false;
      archiveLockRef.current = false;
      addMemberLockRef.current = false;
      roleChangeLockRef.current = false;
      removeLockRef.current = false;
      pendingArchiveFocusRef.current = false;
      pendingAddFocusRef.current = false;
      pendingRoleFocusUserIdRef.current = null;
      pendingRemoveFocusUserIdRef.current = null;
      teamsRequestIdRef.current += 1;
      projectsRequestIdRef.current += 1;
      detailRequestIdRef.current += 1;
      teamMembersRequestIdRef.current += 1;
      removalTasksRequestIdRef.current += 1;
    };
  }, []);

  const applyProjectsResult = useCallback(
    (res, requestId) => {
      if (!isMountedRef.current || projectsRequestIdRef.current !== requestId) {
        return;
      }

      if (res?.ok) {
        const nextProjects = Array.isArray(res.data?.projects)
          ? res.data.projects
          : [];
        setProjects(nextProjects);
        setProjectsError(null);
        setProjectsStatus('ready');
        return;
      }

      setProjects([]);
      setProjectsError(
        normalizeApiError(res, 'Unable to load live projects right now.'),
      );
      setProjectsStatus('error');

      if (res?.status === 401) {
        refreshSession();
      }
    },
    [refreshSession],
  );

  const loadProjectsForTeam = useCallback(
    (teamId) => {
      const requestId = projectsRequestIdRef.current + 1;
      projectsRequestIdRef.current = requestId;

      return listTeamProjects(teamId)
        .then((res) => applyProjectsResult(res, requestId))
        .catch((err) =>
          applyProjectsResult(
            {
              ok: false,
              unavailable: true,
              status: 0,
              code: 'NETWORK_ERROR',
              message:
                err?.message || 'Unable to load live projects right now.',
            },
            requestId,
          ),
        );
    },
    [applyProjectsResult],
  );

  const applyTeamsResult = useCallback(
    (res, requestId) => {
      if (!isMountedRef.current || teamsRequestIdRef.current !== requestId) {
        return;
      }

      if (!res?.ok) {
        setTeams([]);
        setSelectedTeamId('');
        setTeamsError(
          normalizeApiError(res, 'Unable to load your teams right now.'),
        );
        setTeamsStatus('error');
        setProjects([]);
        setProjectsError(null);
        setProjectsStatus('idle');
        if (res?.status === 401) {
          refreshSession();
        }
        return;
      }

      const nextTeams = Array.isArray(res.data?.teams) ? res.data.teams : [];
      setTeams(nextTeams);
      setTeamsError(null);
      setTeamsStatus('ready');

      if (nextTeams.length === 0) {
        projectsRequestIdRef.current += 1;
        setSelectedTeamId('');
        setProjects([]);
        setProjectsError(null);
        setProjectsStatus('idle');
        return;
      }

      const currentSelection = selectedTeamIdRef.current;
      const matchedTeam = nextTeams.find(
        (team) => String(team.id) === String(currentSelection),
      );
      const nextTeamId = String(matchedTeam ? matchedTeam.id : nextTeams[0].id);

      setSelectedTeamId(nextTeamId);
      setProjectsStatus('loading');
      setProjectsError(null);
      loadProjectsForTeam(nextTeamId);
    },
    [loadProjectsForTeam, refreshSession],
  );

  const fetchTeamsAndProjects = useCallback(() => {
    const requestId = teamsRequestIdRef.current + 1;
    teamsRequestIdRef.current = requestId;
    projectsRequestIdRef.current += 1;

    setTeamsStatus('loading');
    setTeamsError(null);

    return listTeams()
      .then((res) => applyTeamsResult(res, requestId))
      .catch((err) =>
        applyTeamsResult(
          {
            ok: false,
            unavailable: true,
            status: 0,
            code: 'NETWORK_ERROR',
            message: err?.message || 'Unable to load your teams right now.',
          },
          requestId,
        ),
      );
  }, [applyTeamsResult]);

  useEffect(() => {
    let ignore = false;
    const requestId = teamsRequestIdRef.current + 1;
    teamsRequestIdRef.current = requestId;

    listTeams()
      .then((res) => {
        if (ignore) return;
        applyTeamsResult(res, requestId);
      })
      .catch((err) => {
        if (ignore) return;
        applyTeamsResult(
          {
            ok: false,
            unavailable: true,
            status: 0,
            code: 'NETWORK_ERROR',
            message: err?.message || 'Unable to load your teams right now.',
          },
          requestId,
        );
      });

    return () => {
      ignore = true;
      teamsRequestIdRef.current += 1;
    };
  }, [applyTeamsResult]);

  const loadProjectDetail = useCallback(
    (projectId) => {
      const requestId = detailRequestIdRef.current + 1;
      detailRequestIdRef.current = requestId;

      return Promise.all([getProject(projectId), listProjectMembers(projectId)])
        .then(([projectRes, membersRes]) => {
          if (!isMountedRef.current || detailRequestIdRef.current !== requestId) {
            return;
          }

          if (!projectRes?.ok) {
            setDetailProject(null);
            setDetailError(
              normalizeApiError(
                projectRes,
                'Unable to load project details right now.',
              ),
            );
            setDetailStatus('error');
            setProjectMembers([]);
            setMembersError(null);
            setMembersStatus('idle');

            if (projectRes?.status === 401 || membersRes?.status === 401) {
              refreshSession();
            }
            return;
          }

          setDetailProject(projectRes.data?.project || null);
          setDetailError(null);
          setDetailStatus('ready');

          if (membersRes?.ok) {
            setProjectMembers(
              Array.isArray(membersRes.data?.members)
                ? membersRes.data.members
                : [],
            );
            setMembersError(null);
            setMembersStatus('ready');
          } else {
            setProjectMembers([]);
            setMembersError(
              normalizeApiError(
                membersRes,
                'Unable to load project members right now.',
              ),
            );
            setMembersStatus('error');
            if (membersRes?.status === 401) {
              refreshSession();
            }
          }
        })
        .catch((err) => {
          if (!isMountedRef.current || detailRequestIdRef.current !== requestId) {
            return;
          }
          setDetailProject(null);
          setDetailError({
            status: 0,
            code: 'NETWORK_ERROR',
            unavailable: true,
            message:
              err?.message || 'Unable to load project details right now.',
          });
          setDetailStatus('error');
          setProjectMembers([]);
          setMembersError(null);
          setMembersStatus('idle');
        });
    },
    [refreshSession],
  );

  const resetMembershipUiState = useCallback(() => {
    pendingAddFocusRef.current = false;
    pendingRoleFocusUserIdRef.current = null;
    pendingRemoveFocusUserIdRef.current = null;
    isAddMemberOpenRef.current = false;
    roleChangeTargetRef.current = null;
    removeTargetRef.current = null;
    setIsAddMemberOpen(false);
    setAddMemberUserId('');
    setAddMemberRole('project_member');
    setAddMemberReason('');
    setAddMemberFieldErrors({});
    setAddMemberError(null);
    setRoleChangeTarget(null);
    setRoleChangeReason('');
    setRoleChangeFieldError('');
    setRoleChangeError(null);
    setRemoveTarget(null);
    setRemoveReason('');
    setReplacementLeaderUserId('');
    setHandoverSelections({});
    setRemoveFieldErrors({});
    setRemoveError(null);
    removalTasksRequestIdRef.current += 1;
    setRemovalTasksStatus('idle');
    setRemovalTasks([]);
    setRemovalTasksError(null);
  }, []);

  const loadTeamMembersForTeam = useCallback(
    (teamId) => {
      if (!teamId) {
        return Promise.resolve({ ok: false, stale: true });
      }
      const targetTeamId = String(teamId);
      const requestId = teamMembersRequestIdRef.current + 1;
      teamMembersRequestIdRef.current = requestId;

      setTeamMembersStatus('loading');
      setTeamMembersError(null);

      return listTeamMembers(targetTeamId)
        .then((res) => {
          if (
            !isMountedRef.current ||
            teamMembersRequestIdRef.current !== requestId ||
            String(selectedTeamIdRef.current) !== targetTeamId
          ) {
            return { ok: false, stale: true };
          }

          if (res?.ok) {
            const membersList = Array.isArray(res.data?.members)
              ? res.data.members
              : [];
            setTeamMembers(membersList);
            setTeamMembersError(null);
            setTeamMembersStatus('ready');
            return { ok: true, members: membersList };
          }

          const formattedErr = formatMembershipError(
            res,
            'Unable to load parent team members right now.',
            'Unable to Load Team Members',
          );
          setTeamMembers([]);
          setTeamMembersError(formattedErr);
          setTeamMembersStatus('error');
          if (res?.status === 401) {
            refreshSession();
          } else if (res?.status === 409 && res?.code === 'TEAM_ARCHIVED') {
            loadProjectsForTeam(targetTeamId);
          }
          return { ok: false, error: formattedErr };
        })
        .catch((err) => {
          if (
            !isMountedRef.current ||
            teamMembersRequestIdRef.current !== requestId ||
            String(selectedTeamIdRef.current) !== targetTeamId
          ) {
            return { ok: false, stale: true };
          }
          const networkErr = formatMembershipError(
            {
              ok: false,
              status: 0,
              code: 'NETWORK_ERROR',
              unavailable: true,
              message:
                err?.message || 'Unable to load parent team members right now.',
            },
            'Unable to load parent team members right now.',
            'Unable to Load Team Members',
          );
          setTeamMembers([]);
          setTeamMembersError(networkErr);
          setTeamMembersStatus('error');
          return { ok: false, error: networkErr };
        });
    },
    [loadProjectsForTeam, refreshSession],
  );

  const loadRemovalTasksForMember = useCallback(
    (projectId, userId, targetTeamId) => {
      if (!projectId || !userId) {
        return Promise.resolve({ ok: false, stale: true });
      }
      const requestId = removalTasksRequestIdRef.current + 1;
      removalTasksRequestIdRef.current = requestId;

      setRemovalTasksStatus('loading');
      setRemovalTasksError(null);

      return listProjectTasks(projectId, { assigneeUserId: userId })
        .then((res) => {
          if (
            !isMountedRef.current ||
            removalTasksRequestIdRef.current !== requestId ||
            Number(drawerProjectIdRef.current) !== Number(projectId) ||
            String(selectedTeamIdRef.current) !== String(targetTeamId)
          ) {
            return { ok: false, stale: true };
          }

          if (res?.ok) {
            const rawTasks = Array.isArray(res.data?.tasks) ? res.data.tasks : [];
            const assignedOpenTasks = rawTasks.filter(
              (task) =>
                !task.isArchived &&
                task.status !== 'completed' &&
                Number(task.assignee?.userId) === Number(userId),
            );
            setRemovalTasks(assignedOpenTasks);
            setRemovalTasksError(null);
            setRemovalTasksStatus('ready');
            return { ok: true, tasks: assignedOpenTasks };
          }

          const formattedErr = formatMembershipError(
            res,
            'Unable to check incomplete project tasks for this member.',
            'Unable to Load Project Tasks',
          );
          setRemovalTasks([]);
          setRemovalTasksError(formattedErr);
          setRemovalTasksStatus('error');
          if (res?.status === 401) {
            refreshSession();
          } else if (
            res?.status === 409 &&
            (res?.code === 'PROJECT_ARCHIVED' || res?.code === 'TEAM_ARCHIVED')
          ) {
            loadProjectsForTeam(targetTeamId);
          }
          return { ok: false, error: formattedErr };
        })
        .catch((err) => {
          if (
            !isMountedRef.current ||
            removalTasksRequestIdRef.current !== requestId ||
            Number(drawerProjectIdRef.current) !== Number(projectId) ||
            String(selectedTeamIdRef.current) !== String(targetTeamId)
          ) {
            return { ok: false, stale: true };
          }
          const networkErr = formatMembershipError(
            {
              ok: false,
              status: 0,
              code: 'NETWORK_ERROR',
              unavailable: true,
              message:
                err?.message ||
                'Unable to check incomplete project tasks for this member.',
            },
            'Unable to check incomplete project tasks for this member.',
            'Unable to Load Project Tasks',
          );
          setRemovalTasks([]);
          setRemovalTasksError(networkErr);
          setRemovalTasksStatus('error');
          return { ok: false, error: networkErr };
        });
    },
    [loadProjectsForTeam, refreshSession],
  );

  const handleCloseDrawer = useCallback(() => {
    if (
      editProjectRef.current ||
      updateLockRef.current ||
      isConfirmingArchiveRef.current ||
      archiveLockRef.current ||
      isAddMemberOpenRef.current ||
      addMemberLockRef.current ||
      roleChangeTargetRef.current ||
      roleChangeLockRef.current ||
      removeTargetRef.current ||
      removeLockRef.current
    ) {
      return;
    }
    pendingArchiveFocusRef.current = false;
    isConfirmingArchiveRef.current = false;
    setIsConfirmingArchive(false);
    setArchiveError(null);
    setDrawerBanner(null);
    resetMembershipUiState();
    detailRequestIdRef.current += 1;
    setDrawerProjectId(null);
    setDetailStatus('idle');
    setDetailError(null);
    setDetailProject(null);
    setMembersStatus('idle');
    setMembersError(null);
    setProjectMembers([]);
  }, [resetMembershipUiState]);

  const handleTeamChange = (event) => {
    if (
      createLockRef.current ||
      updateLockRef.current ||
      archiveLockRef.current ||
      addMemberLockRef.current ||
      roleChangeLockRef.current ||
      removeLockRef.current ||
      isConfirmingArchiveRef.current ||
      roleChangeTargetRef.current ||
      removeTargetRef.current
    ) {
      return;
    }
    const nextTeamId = event.target.value;
    setSelectedTeamId(nextTeamId);
    editProjectRef.current = null;
    setEditProject(null);
    setUpdateError(null);
    pendingArchiveFocusRef.current = false;
    isConfirmingArchiveRef.current = false;
    setIsConfirmingArchive(false);
    setArchiveError(null);
    setDrawerBanner(null);
    resetMembershipUiState();
    teamMembersRequestIdRef.current += 1;
    setTeamMembers([]);
    setTeamMembersStatus('idle');
    setTeamMembersError(null);
    handleCloseDrawer();
    setIsCreateModalOpen(false);
    setCreateError(null);
    setActionBanner(null);
    setSearchQuery('');
    setAccessFilter('all');

    if (!nextTeamId) {
      projectsRequestIdRef.current += 1;
      setProjects([]);
      setProjectsError(null);
      setProjectsStatus('idle');
      return;
    }

    setProjects([]);
    setProjectsError(null);
    setProjectsStatus('loading');
    loadProjectsForTeam(nextTeamId);
  };

  const handleRetryProjects = () => {
    if (!selectedTeamId || projectsStatus === 'loading') {
      return;
    }
    setProjectsError(null);
    setProjectsStatus('loading');
    loadProjectsForTeam(selectedTeamId);
  };

  const handleOpenProject = (projectId) => {
    if (
      updateLockRef.current ||
      archiveLockRef.current ||
      addMemberLockRef.current ||
      roleChangeLockRef.current ||
      removeLockRef.current
    ) {
      return;
    }
    pendingArchiveFocusRef.current = false;
    isConfirmingArchiveRef.current = false;
    setIsConfirmingArchive(false);
    setArchiveError(null);
    setDrawerBanner(null);
    resetMembershipUiState();
    setDrawerProjectId(projectId);
    setDetailStatus('loading');
    setDetailError(null);
    setDetailProject(null);
    setMembersStatus('loading');
    setMembersError(null);
    setProjectMembers([]);
    loadProjectDetail(projectId);
  };

  const selectedTeam = useMemo(
    () =>
      teams.find((team) => String(team.id) === String(selectedTeamId)) || null,
    [teams, selectedTeamId],
  );

  const selectedTeamIsLeader = useMemo(
    () => isTeamLeader(selectedTeam),
    [selectedTeam],
  );

  const isActiveDetailScope = Boolean(
    selectedTeam &&
      selectedTeam.status === 'active' &&
      detailStatus === 'ready' &&
      detailProject &&
      detailProject.status === 'active' &&
      String(detailProject.teamId) === String(selectedTeam.id),
  );

  const detailUserIsProjectLeader = Boolean(
    detailProject?.membership?.status === 'active' &&
      (detailProject?.membership?.isProjectLeader === true ||
        detailProject?.membership?.projectRole === 'project_leader'),
  );

  const activeProjectLeader = useMemo(
    () =>
      projectMembers.find(
        (member) =>
          member.status === 'active' && member.projectRole === 'project_leader',
      ) || null,
    [projectMembers],
  );

  const eligibleAddCandidates = useMemo(() => {
    const activeProjectUserIds = new Set(
      projectMembers.map((member) => Number(member.userId)),
    );
    return teamMembers.filter(
      (member) =>
        member.status === 'active' &&
        !activeProjectUserIds.has(Number(member.userId)),
    );
  }, [teamMembers, projectMembers]);

  const remainingProjectMembersForRemoval = useMemo(() => {
    if (!removeTarget) {
      return [];
    }
    return projectMembers.filter(
      (member) =>
        member.status === 'active' &&
        Number(member.userId) !== Number(removeTarget.userId),
    );
  }, [projectMembers, removeTarget]);

  const canCreateInSelectedTeam = Boolean(
    selectedTeam && selectedTeam.status === 'active' && selectedTeamIsLeader,
  );

  const canEditDetailProject = Boolean(
    isActiveDetailScope && selectedTeamIsLeader,
  );

  const canArchiveDetailProject = Boolean(
    isActiveDetailScope && selectedTeamIsLeader,
  );

  const canAddProjectMember = Boolean(
    isActiveDetailScope &&
      membersStatus === 'ready' &&
      (selectedTeamIsLeader || detailUserIsProjectLeader),
  );

  const canAssignLeaderOnAdd = Boolean(
    canAddProjectMember && selectedTeamIsLeader && !activeProjectLeader,
  );

  const canManageMemberRoles = Boolean(
    isActiveDetailScope && membersStatus === 'ready' && selectedTeamIsLeader,
  );

  const canRemoveProjectMembers = Boolean(
    isActiveDetailScope && membersStatus === 'ready' && selectedTeamIsLeader,
  );

  const handleOpenCreateModal = () => {
    if (
      !canCreateInSelectedTeam ||
      createLockRef.current ||
      updateLockRef.current ||
      archiveLockRef.current ||
      addMemberLockRef.current ||
      roleChangeLockRef.current ||
      removeLockRef.current ||
      isConfirmingArchiveRef.current ||
      isAddMemberOpenRef.current ||
      roleChangeTargetRef.current ||
      removeTargetRef.current ||
      editProjectRef.current
    ) {
      return;
    }
    pendingArchiveFocusRef.current = false;
    isConfirmingArchiveRef.current = false;
    setIsConfirmingArchive(false);
    setArchiveError(null);
    setDrawerBanner(null);
    resetMembershipUiState();
    handleCloseDrawer();
    setCreateError(null);
    setActionBanner(null);
    setIsCreateModalOpen(true);
  };

  const handleCloseCreateModal = useCallback(() => {
    if (createLockRef.current) {
      return;
    }
    setIsCreateModalOpen(false);
    setCreateError(null);
  }, []);

  const handleOpenEditModal = () => {
    if (
      !canEditDetailProject ||
      createLockRef.current ||
      updateLockRef.current ||
      archiveLockRef.current ||
      addMemberLockRef.current ||
      roleChangeLockRef.current ||
      removeLockRef.current ||
      isConfirmingArchiveRef.current ||
      isAddMemberOpenRef.current ||
      roleChangeTargetRef.current ||
      removeTargetRef.current
    ) {
      return;
    }
    pendingArchiveFocusRef.current = false;
    isConfirmingArchiveRef.current = false;
    setIsConfirmingArchive(false);
    setArchiveError(null);
    setUpdateError(null);
    setActionBanner(null);
    editProjectRef.current = detailProject;
    setEditProject(detailProject);
  };

  const handleCloseEditModal = useCallback(() => {
    if (updateLockRef.current) {
      return;
    }
    editProjectRef.current = null;
    setEditProject(null);
    setUpdateError(null);
  }, []);

  const handleOpenArchiveConfirm = () => {
    if (
      !canArchiveDetailProject ||
      createLockRef.current ||
      updateLockRef.current ||
      archiveLockRef.current ||
      addMemberLockRef.current ||
      roleChangeLockRef.current ||
      removeLockRef.current ||
      isAddMemberOpenRef.current ||
      roleChangeTargetRef.current ||
      removeTargetRef.current ||
      editProjectRef.current
    ) {
      return;
    }
    pendingArchiveFocusRef.current = false;
    setArchiveError(null);
    setActionBanner(null);
    setIsConfirmingArchive(true);
  };

  const handleCancelArchiveConfirm = useCallback(() => {
    if (archiveLockRef.current) {
      return;
    }
    pendingArchiveFocusRef.current = true;
    setArchiveError(null);
    setIsConfirmingArchive(false);
  }, []);

  const handleOpenAddMemberForm = () => {
    if (
      !canAddProjectMember ||
      !selectedTeam ||
      createLockRef.current ||
      updateLockRef.current ||
      archiveLockRef.current ||
      addMemberLockRef.current ||
      roleChangeLockRef.current ||
      removeLockRef.current ||
      isConfirmingArchiveRef.current ||
      roleChangeTargetRef.current ||
      removeTargetRef.current
    ) {
      return;
    }
    pendingAddFocusRef.current = false;
    setAddMemberUserId('');
    setAddMemberRole('project_member');
    setAddMemberReason('');
    setAddMemberFieldErrors({});
    setAddMemberError(null);
    setDrawerBanner(null);
    setIsAddMemberOpen(true);
    loadTeamMembersForTeam(selectedTeam.id);
  };

  const handleCancelAddMemberForm = useCallback(() => {
    if (addMemberLockRef.current) {
      return;
    }
    pendingAddFocusRef.current = true;
    setAddMemberFieldErrors({});
    setAddMemberError(null);
    setIsAddMemberOpen(false);
  }, []);

  const handleOpenRoleChangeConfirm = (member) => {
    if (
      !canManageMemberRoles ||
      !member ||
      createLockRef.current ||
      updateLockRef.current ||
      archiveLockRef.current ||
      addMemberLockRef.current ||
      roleChangeLockRef.current ||
      removeLockRef.current ||
      isConfirmingArchiveRef.current ||
      isAddMemberOpenRef.current ||
      removeTargetRef.current
    ) {
      return;
    }
    const nextRole =
      member.projectRole === 'project_leader'
        ? 'project_member'
        : 'project_leader';
    pendingRoleFocusUserIdRef.current = null;
    setRoleChangeReason('');
    setRoleChangeFieldError('');
    setRoleChangeError(null);
    setDrawerBanner(null);
    setRoleChangeTarget({ member, nextRole });
  };

  const handleCancelRoleChangeConfirm = useCallback(() => {
    if (roleChangeLockRef.current) {
      return;
    }
    const targetUserId = roleChangeTargetRef.current?.member?.userId ?? null;
    pendingRoleFocusUserIdRef.current = targetUserId;
    setRoleChangeFieldError('');
    setRoleChangeError(null);
    setRoleChangeTarget(null);
  }, []);

  const handleOpenRemoveConfirm = (member) => {
    if (
      !canRemoveProjectMembers ||
      !member ||
      !detailProject ||
      !selectedTeam ||
      createLockRef.current ||
      updateLockRef.current ||
      archiveLockRef.current ||
      addMemberLockRef.current ||
      roleChangeLockRef.current ||
      removeLockRef.current ||
      isConfirmingArchiveRef.current ||
      isAddMemberOpenRef.current ||
      roleChangeTargetRef.current
    ) {
      return;
    }
    pendingRemoveFocusUserIdRef.current = null;
    setRemoveReason('');
    setReplacementLeaderUserId('');
    setHandoverSelections({});
    setRemoveFieldErrors({});
    setRemoveError(null);
    setDrawerBanner(null);
    setRemoveTarget(member);
    loadRemovalTasksForMember(detailProject.id, member.userId, selectedTeam.id);
  };

  const handleCancelRemoveConfirm = useCallback(() => {
    if (removeLockRef.current) {
      return;
    }
    const targetUserId = removeTargetRef.current?.userId ?? null;
    pendingRemoveFocusUserIdRef.current = targetUserId;
    removalTasksRequestIdRef.current += 1;
    setRemovalTasksStatus('idle');
    setRemovalTasks([]);
    setRemovalTasksError(null);
    setRemoveFieldErrors({});
    setRemoveError(null);
    setRemoveTarget(null);
  }, []);

  const handleCreateProjectSubmit = useCallback(
    async ({ name, description, timezone }) => {
      if (createLockRef.current || !selectedTeam) {
        return { ok: false, ignored: true };
      }

      const targetTeam = selectedTeam;
      const targetTeamId = String(targetTeam.id);

      createLockRef.current = true;
      setIsCreatingProject(true);
      setCreateError(null);

      try {
        const res = await createProject(targetTeamId, {
          name,
          description,
          timezone,
        });

        if (!isMountedRef.current) {
          return { ok: false, stale: true };
        }

        if (!res?.ok) {
          const normalizedErr = normalizeApiError(
            res,
            'Unable to create project right now.',
          );
          setCreateError(normalizedErr);
          if (res?.status === 401) {
            refreshSession();
          }
          return { ok: false, error: normalizedErr };
        }

        const created = res.data?.project || null;
        setIsCreateModalOpen(false);
        setCreateError(null);
        setSearchQuery('');
        setAccessFilter('all');
        setActionBanner({
          variant: 'green',
          title: 'Project Created',
          message: created?.name
            ? `"${created.name}" was created in ${targetTeam.name}.`
            : `Project created in ${targetTeam.name}.`,
        });

        if (String(selectedTeamIdRef.current) === targetTeamId) {
          setProjectsStatus('loading');
          setProjectsError(null);
          await loadProjectsForTeam(targetTeamId);
        }

        return { ok: true, project: created };
      } catch (err) {
        if (!isMountedRef.current) {
          return { ok: false, stale: true };
        }
        const normalizedErr = {
          status: 0,
          code: 'NETWORK_ERROR',
          unavailable: true,
          message: err?.message || 'Unable to create project right now.',
        };
        setCreateError(normalizedErr);
        return { ok: false, error: normalizedErr };
      } finally {
        createLockRef.current = false;
        if (isMountedRef.current) {
          setIsCreatingProject(false);
        }
      }
    },
    [selectedTeam, loadProjectsForTeam, refreshSession],
  );

  const handleUpdateProjectSubmit = useCallback(
    async ({ projectId, name, description, timezone }) => {
      if (updateLockRef.current || !projectId || !selectedTeam) {
        return { ok: false, ignored: true };
      }

      const targetProjectId = projectId;
      const targetTeam = selectedTeam;
      const targetTeamId = String(targetTeam.id);

      updateLockRef.current = true;
      setIsUpdatingProject(true);
      setUpdateError(null);

      try {
        const res = await updateProject(targetProjectId, {
          name,
          description,
          timezone,
        });

        if (!isMountedRef.current) {
          return { ok: false, stale: true };
        }

        if (!res?.ok) {
          const normalizedErr = normalizeApiError(
            res,
            'Unable to update project right now.',
          );
          setUpdateError(normalizedErr);
          if (res?.status === 401) {
            refreshSession();
          }
          return { ok: false, error: normalizedErr };
        }

        const updated = res.data?.project || null;
        editProjectRef.current = null;
        setEditProject(null);
        setUpdateError(null);

        if (
          updated &&
          Number(drawerProjectIdRef.current) === Number(targetProjectId)
        ) {
          setDetailProject(updated);
        }

        setActionBanner({
          variant: 'green',
          title: 'Project Updated',
          message: updated?.name
            ? `"${updated.name}" details were updated.`
            : 'Project details were updated.',
        });

        const refreshTasks = [];
        if (Number(drawerProjectIdRef.current) === Number(targetProjectId)) {
          setDetailStatus('loading');
          setDetailError(null);
          setMembersStatus('loading');
          setMembersError(null);
          refreshTasks.push(loadProjectDetail(targetProjectId));
        }
        if (String(selectedTeamIdRef.current) === targetTeamId) {
          setProjectsStatus('loading');
          setProjectsError(null);
          refreshTasks.push(loadProjectsForTeam(targetTeamId));
        }
        if (refreshTasks.length > 0) {
          await Promise.all(refreshTasks);
        }

        return { ok: true, project: updated };
      } catch (err) {
        if (!isMountedRef.current) {
          return { ok: false, stale: true };
        }
        const normalizedErr = {
          status: 0,
          code: 'NETWORK_ERROR',
          unavailable: true,
          message: err?.message || 'Unable to update project right now.',
        };
        setUpdateError(normalizedErr);
        return { ok: false, error: normalizedErr };
      } finally {
        updateLockRef.current = false;
        if (isMountedRef.current) {
          setIsUpdatingProject(false);
        }
      }
    },
    [selectedTeam, loadProjectDetail, loadProjectsForTeam, refreshSession],
  );

  const handleConfirmArchiveProject = useCallback(async () => {
    if (
      archiveLockRef.current ||
      !detailProject ||
      !selectedTeam ||
      !canArchiveDetailProject
    ) {
      return { ok: false, ignored: true };
    }

    const targetProjectId = detailProject.id;
    const targetProjectName =
      detailProject.name || `Project #${detailProject.id}`;
    const targetTeamId = String(selectedTeam.id);

    archiveLockRef.current = true;
    setIsArchivingProject(true);
    setArchiveError(null);

    try {
      const res = await archiveProject(targetProjectId);

      if (
        !isMountedRef.current ||
        String(selectedTeamIdRef.current) !== targetTeamId
      ) {
        return { ok: false, stale: true };
      }

      if (!res?.ok) {
        const formattedErr = formatArchiveError(
          res,
          'Unable to archive project right now.',
        );
        setArchiveError(formattedErr);

        if (res?.status === 401) {
          refreshSession();
        } else if (
          res?.status === 409 &&
          (res?.code === 'PROJECT_ARCHIVED' || res?.code === 'TEAM_ARCHIVED')
        ) {
          setProjectsStatus('loading');
          setProjectsError(null);
          await loadProjectsForTeam(targetTeamId);
        }

        return { ok: false, error: formattedErr };
      }

      const archivedProject = res.data?.project || null;
      pendingArchiveFocusRef.current = false;
      isConfirmingArchiveRef.current = false;
      setIsConfirmingArchive(false);
      setArchiveError(null);

      // Close drawer cleanly without calling getProject() on the archived project.
      detailRequestIdRef.current += 1;
      setDrawerProjectId(null);
      setDetailStatus('idle');
      setDetailError(null);
      setDetailProject(null);
      setMembersStatus('idle');
      setMembersError(null);
      setProjectMembers([]);

      setActionBanner({
        variant: 'green',
        title: 'Project Archived',
        message: `"${archivedProject?.name || targetProjectName}" was archived and removed from the active directory. Existing project membership history has been preserved.`,
      });

      setProjectsStatus('loading');
      setProjectsError(null);
      await loadProjectsForTeam(targetTeamId);

      return { ok: true, project: archivedProject };
    } catch (err) {
      if (
        !isMountedRef.current ||
        String(selectedTeamIdRef.current) !== targetTeamId
      ) {
        return { ok: false, stale: true };
      }
      const networkErr = formatArchiveError(
        {
          ok: false,
          status: 0,
          code: 'NETWORK_ERROR',
          unavailable: true,
          message: err?.message || 'Unable to archive project right now.',
        },
        'Unable to archive project right now.',
      );
      setArchiveError(networkErr);
      return { ok: false, error: networkErr };
    } finally {
      archiveLockRef.current = false;
      if (isMountedRef.current) {
        setIsArchivingProject(false);
      }
    }
  }, [
    detailProject,
    selectedTeam,
    canArchiveDetailProject,
    loadProjectsForTeam,
    refreshSession,
  ]);

  const handleAddMemberSubmit = useCallback(
    async (event) => {
      event.preventDefault();
      if (
        addMemberLockRef.current ||
        !detailProject ||
        !selectedTeam ||
        !canAddProjectMember
      ) {
        return { ok: false, ignored: true };
      }

      const nextErrors = {};
      const parsedUserId = Number(addMemberUserId);
      if (!Number.isInteger(parsedUserId) || parsedUserId <= 0) {
        nextErrors.userId = 'Select an eligible parent team member to add.';
      }

      const effectiveRole =
        canAssignLeaderOnAdd && addMemberRole === 'project_leader'
          ? 'project_leader'
          : 'project_member';

      const reasonCheck = validateMemberReason(addMemberReason);
      if (!reasonCheck.ok) {
        nextErrors.reason = reasonCheck.error;
      }

      setAddMemberFieldErrors(nextErrors);
      if (Object.keys(nextErrors).length > 0) {
        return { ok: false, validationError: true };
      }

      const targetProjectId = detailProject.id;
      const targetTeamId = String(selectedTeam.id);
      const selectedCandidate =
        eligibleAddCandidates.find((m) => Number(m.userId) === parsedUserId) ||
        null;

      addMemberLockRef.current = true;
      setIsAddingMember(true);
      setAddMemberError(null);

      try {
        const payload = {
          userId: parsedUserId,
          projectRole: effectiveRole,
        };
        if (reasonCheck.value !== undefined) {
          payload.reason = reasonCheck.value;
        }

        const res = await addProjectMember(targetProjectId, payload);

        if (
          !isMountedRef.current ||
          Number(drawerProjectIdRef.current) !== Number(targetProjectId) ||
          String(selectedTeamIdRef.current) !== targetTeamId
        ) {
          return { ok: false, stale: true };
        }

        if (!res?.ok) {
          const formattedErr = formatMembershipError(
            res,
            'Unable to add member to this project right now.',
            'Unable to Add Project Member',
          );
          setAddMemberError(formattedErr);
          if (res?.status === 401) {
            refreshSession();
          } else if (
            res?.status === 409 &&
            (res?.code === 'PROJECT_ARCHIVED' || res?.code === 'TEAM_ARCHIVED')
          ) {
            await loadProjectsForTeam(targetTeamId);
          }
          return { ok: false, error: formattedErr };
        }

        const membership = res.data?.membership || null;
        const addedRoleLabel =
          (membership?.projectRole || effectiveRole) === 'project_leader'
            ? 'Project Leader'
            : 'Project Member';
        const candidateLabel = selectedCandidate
          ? formatMemberDisplayName(selectedCandidate)
          : `User #${parsedUserId}`;

        pendingAddFocusRef.current = false;
        isAddMemberOpenRef.current = false;
        setIsAddMemberOpen(false);
        setAddMemberUserId('');
        setAddMemberRole('project_member');
        setAddMemberReason('');
        setAddMemberFieldErrors({});
        setAddMemberError(null);

        setDrawerBanner({
          variant: 'green',
          role: 'status',
          title: res.data?.readded
            ? 'Project Member Re-added'
            : 'Project Member Added',
          message: `${candidateLabel} was ${res.data?.readded ? 're-added to' : 'added to'} this project as ${addedRoleLabel}.`,
          summaryItems: [],
        });

        await Promise.all([
          loadProjectDetail(targetProjectId),
          loadProjectsForTeam(targetTeamId),
        ]);

        return { ok: true, membership };
      } catch (err) {
        if (
          !isMountedRef.current ||
          Number(drawerProjectIdRef.current) !== Number(targetProjectId) ||
          String(selectedTeamIdRef.current) !== targetTeamId
        ) {
          return { ok: false, stale: true };
        }
        const networkErr = formatMembershipError(
          {
            ok: false,
            status: 0,
            code: 'NETWORK_ERROR',
            unavailable: true,
            message:
              err?.message || 'Unable to add member to this project right now.',
          },
          'Unable to add member to this project right now.',
          'Unable to Add Project Member',
        );
        setAddMemberError(networkErr);
        return { ok: false, error: networkErr };
      } finally {
        addMemberLockRef.current = false;
        if (isMountedRef.current) {
          setIsAddingMember(false);
        }
      }
    },
    [
      detailProject,
      selectedTeam,
      canAddProjectMember,
      canAssignLeaderOnAdd,
      addMemberUserId,
      addMemberRole,
      addMemberReason,
      eligibleAddCandidates,
      loadProjectDetail,
      loadProjectsForTeam,
      refreshSession,
    ],
  );

  const handleConfirmRoleChange = useCallback(
    async (event) => {
      event.preventDefault();
      if (
        roleChangeLockRef.current ||
        !roleChangeTarget ||
        !detailProject ||
        !selectedTeam ||
        !canManageMemberRoles
      ) {
        return { ok: false, ignored: true };
      }

      const reasonCheck = validateMemberReason(roleChangeReason);
      if (!reasonCheck.ok) {
        setRoleChangeFieldError(reasonCheck.error);
        return { ok: false, validationError: true };
      }
      setRoleChangeFieldError('');

      const targetMember = roleChangeTarget.member;
      const nextRole = roleChangeTarget.nextRole;
      const targetProjectId = detailProject.id;
      const targetTeamId = String(selectedTeam.id);

      roleChangeLockRef.current = true;
      setIsChangingRole(true);
      setRoleChangeError(null);

      try {
        const payload = { projectRole: nextRole };
        if (reasonCheck.value !== undefined) {
          payload.reason = reasonCheck.value;
        }

        const res = await changeProjectMemberRole(
          targetProjectId,
          targetMember.userId,
          payload,
        );

        if (
          !isMountedRef.current ||
          Number(drawerProjectIdRef.current) !== Number(targetProjectId) ||
          String(selectedTeamIdRef.current) !== targetTeamId
        ) {
          return { ok: false, stale: true };
        }

        if (!res?.ok) {
          const formattedErr = formatMembershipError(
            res,
            'Unable to update project member role right now.',
            'Unable to Update Member Role',
          );
          setRoleChangeError(formattedErr);
          if (res?.status === 401) {
            refreshSession();
          } else if (
            res?.status === 409 &&
            (res?.code === 'PROJECT_ARCHIVED' || res?.code === 'TEAM_ARCHIVED')
          ) {
            await loadProjectsForTeam(targetTeamId);
          }
          return { ok: false, error: formattedErr };
        }

        const replacedLeaderUserId = res.data?.replacedLeaderUserId ?? null;
        const replacedLeader =
          replacedLeaderUserId !== null
            ? projectMembers.find(
                (m) => Number(m.userId) === Number(replacedLeaderUserId),
              )
            : null;
        const targetLabel = formatMemberDisplayName(targetMember);
        const nextRoleLabel =
          nextRole === 'project_leader' ? 'Project Leader' : 'Project Member';

        let message = `${targetLabel}'s project role was updated to ${nextRoleLabel}.`;
        if (res.data?.changed === false) {
          message = `${targetLabel} already holds the ${nextRoleLabel} role.`;
        } else if (replacedLeaderUserId !== null) {
          const prevLabel = replacedLeader
            ? `${formatMemberDisplayName(replacedLeader)} (User #${replacedLeaderUserId})`
            : `User #${replacedLeaderUserId}`;
          message = `${targetLabel} is now Project Leader; ${prevLabel} was demoted to Project Member.`;
        }

        pendingRoleFocusUserIdRef.current = null;
        roleChangeTargetRef.current = null;
        setRoleChangeTarget(null);
        setRoleChangeReason('');
        setRoleChangeFieldError('');
        setRoleChangeError(null);

        setDrawerBanner({
          variant: 'green',
          role: 'status',
          title:
            res.data?.changed === false
              ? 'Role Unchanged'
              : 'Project Role Updated',
          message,
          summaryItems:
            replacedLeaderUserId !== null
              ? [`Replaced leader user ID: #${replacedLeaderUserId}`]
              : [],
        });

        await Promise.all([
          loadProjectDetail(targetProjectId),
          loadProjectsForTeam(targetTeamId),
        ]);

        return { ok: true, data: res.data };
      } catch (err) {
        if (
          !isMountedRef.current ||
          Number(drawerProjectIdRef.current) !== Number(targetProjectId) ||
          String(selectedTeamIdRef.current) !== targetTeamId
        ) {
          return { ok: false, stale: true };
        }
        const networkErr = formatMembershipError(
          {
            ok: false,
            status: 0,
            code: 'NETWORK_ERROR',
            unavailable: true,
            message:
              err?.message || 'Unable to update project member role right now.',
          },
          'Unable to update project member role right now.',
          'Unable to Update Member Role',
        );
        setRoleChangeError(networkErr);
        return { ok: false, error: networkErr };
      } finally {
        roleChangeLockRef.current = false;
        if (isMountedRef.current) {
          setIsChangingRole(false);
        }
      }
    },
    [
      roleChangeTarget,
      roleChangeReason,
      detailProject,
      selectedTeam,
      canManageMemberRoles,
      projectMembers,
      loadProjectDetail,
      loadProjectsForTeam,
      refreshSession,
    ],
  );

  const handleConfirmRemoveMember = useCallback(
    async (event) => {
      event.preventDefault();
      if (
        removeLockRef.current ||
        !removeTarget ||
        !detailProject ||
        !selectedTeam ||
        !canRemoveProjectMembers ||
        removalTasksStatus !== 'ready'
      ) {
        return { ok: false, ignored: true };
      }

      const nextErrors = {};
      const reasonCheck = validateMemberReason(removeReason);
      if (!reasonCheck.ok) {
        nextErrors.reason = reasonCheck.error;
      }

      const eligibleIds = new Set(
        remainingProjectMembersForRemoval.map((m) => Number(m.userId)),
      );
      const needsLeaderReplacement =
        removeTarget.projectRole === 'project_leader' &&
        remainingProjectMembersForRemoval.length > 0;

      let resolvedReplacementLeaderId;
      if (needsLeaderReplacement) {
        const parsedLeaderId = Number(replacementLeaderUserId);
        if (!Number.isInteger(parsedLeaderId) || !eligibleIds.has(parsedLeaderId)) {
          nextErrors.replacementLeaderUserId =
            'Select an eligible replacement Project Leader from remaining active project members.';
        } else {
          resolvedReplacementLeaderId = parsedLeaderId;
        }
      }

      const handoverPayload = {};
      if (removalTasks.length > 0) {
        if (remainingProjectMembersForRemoval.length === 0) {
          nextErrors.taskHandoversGeneral =
            'Cannot remove the sole project member while incomplete project tasks are assigned to them.';
        } else {
          for (const task of removalTasks) {
            const selectedAssigneeId = Number(handoverSelections[task.id]);
            if (
              !Number.isInteger(selectedAssigneeId) ||
              !eligibleIds.has(selectedAssigneeId)
            ) {
              nextErrors[`task_${task.id}`] =
                'Select an eligible replacement assignee for this task.';
            } else {
              handoverPayload[task.id] = selectedAssigneeId;
            }
          }
        }
      }

      setRemoveFieldErrors(nextErrors);
      if (Object.keys(nextErrors).length > 0) {
        return { ok: false, validationError: true };
      }

      const targetProjectId = detailProject.id;
      const targetTeamId = String(selectedTeam.id);
      const departingMember = removeTarget;

      removeLockRef.current = true;
      setIsRemovingMember(true);
      setRemoveError(null);

      try {
        const payload = {};
        if (reasonCheck.value !== undefined) {
          payload.reason = reasonCheck.value;
        }
        if (resolvedReplacementLeaderId !== undefined) {
          payload.replacementLeaderUserId = resolvedReplacementLeaderId;
        }
        if (removalTasks.length > 0) {
          payload.taskHandovers = handoverPayload;
        }

        const res = await removeProjectMember(
          targetProjectId,
          departingMember.userId,
          payload,
        );

        if (
          !isMountedRef.current ||
          Number(drawerProjectIdRef.current) !== Number(targetProjectId) ||
          String(selectedTeamIdRef.current) !== targetTeamId
        ) {
          return { ok: false, stale: true };
        }

        if (!res?.ok) {
          const formattedErr = formatMembershipError(
            res,
            'Unable to remove member from this project right now.',
            'Unable to Remove Project Member',
          );
          setRemoveError(formattedErr);
          if (res?.status === 401) {
            refreshSession();
          } else if (
            res?.status === 409 &&
            (res?.code === 'PROJECT_ARCHIVED' || res?.code === 'TEAM_ARCHIVED')
          ) {
            await loadProjectsForTeam(targetTeamId);
          } else if (
            res?.status === 409 &&
            (res?.code === 'TASK_HANDOVER_REQUIRED' ||
              res?.code === 'INELIGIBLE_TASK_REPLACEMENT')
          ) {
            await loadRemovalTasksForMember(
              targetProjectId,
              departingMember.userId,
              targetTeamId,
            );
          }
          return { ok: false, error: formattedErr };
        }

        const data = res.data || {};
        const removedId = data.removedUserId ?? departingMember.userId;
        const replacedLeaderId = data.replacedLeaderUserId ?? null;
        const reassignedTaskIds = Array.isArray(data.reassignedTaskIds)
          ? data.reassignedTaskIds
          : [];
        const cancelledRequestIds = Array.isArray(data.cancelledRequestIds)
          ? data.cancelledRequestIds
          : [];

        const replacedLeader =
          replacedLeaderId !== null
            ? projectMembers.find(
                (m) => Number(m.userId) === Number(replacedLeaderId),
              )
            : null;

        const summaryItems = [
          `Removed member: ${formatMemberDisplayName(departingMember)} (User #${removedId})`,
          replacedLeaderId !== null
            ? `Replacement Project Leader: ${
                replacedLeader
                  ? `${formatMemberDisplayName(replacedLeader)} (User #${replacedLeaderId})`
                  : `User #${replacedLeaderId}`
              }`
            : 'Replacement Project Leader: None required',
          `Reassigned tasks (${reassignedTaskIds.length}): ${
            reassignedTaskIds.length > 0
              ? reassignedTaskIds.map((id) => `#${id}`).join(', ')
              : 'None'
          }`,
          `Cancelled pending requests (${cancelledRequestIds.length}): ${
            cancelledRequestIds.length > 0
              ? cancelledRequestIds.map((id) => `#${id}`).join(', ')
              : 'None'
          }`,
        ];

        pendingRemoveFocusUserIdRef.current = null;
        removeTargetRef.current = null;
        removalTasksRequestIdRef.current += 1;
        setRemoveTarget(null);
        setRemoveReason('');
        setReplacementLeaderUserId('');
        setHandoverSelections({});
        setRemoveFieldErrors({});
        setRemoveError(null);
        setRemovalTasksStatus('idle');
        setRemovalTasks([]);
        setRemovalTasksError(null);

        setDrawerBanner({
          variant: 'green',
          role: 'status',
          title: 'Project Member Removed',
          message: `${formatMemberDisplayName(departingMember)} was removed from this project while preserving parent team membership and project audit history.`,
          summaryItems,
        });

        await Promise.all([
          loadProjectDetail(targetProjectId),
          loadProjectsForTeam(targetTeamId),
        ]);

        return { ok: true, data };
      } catch (err) {
        if (
          !isMountedRef.current ||
          Number(drawerProjectIdRef.current) !== Number(targetProjectId) ||
          String(selectedTeamIdRef.current) !== targetTeamId
        ) {
          return { ok: false, stale: true };
        }
        const networkErr = formatMembershipError(
          {
            ok: false,
            status: 0,
            code: 'NETWORK_ERROR',
            unavailable: true,
            message:
              err?.message ||
              'Unable to remove member from this project right now.',
          },
          'Unable to remove member from this project right now.',
          'Unable to Remove Project Member',
        );
        setRemoveError(networkErr);
        return { ok: false, error: networkErr };
      } finally {
        removeLockRef.current = false;
        if (isMountedRef.current) {
          setIsRemovingMember(false);
        }
      }
    },
    [
      removeTarget,
      removeReason,
      replacementLeaderUserId,
      handoverSelections,
      detailProject,
      selectedTeam,
      canRemoveProjectMembers,
      removalTasksStatus,
      removalTasks,
      remainingProjectMembersForRemoval,
      projectMembers,
      loadProjectDetail,
      loadProjectsForTeam,
      loadRemovalTasksForMember,
      refreshSession,
    ],
  );

  const directMembershipCount = useMemo(
    () => projects.filter((project) => Boolean(project.membership)).length,
    [projects],
  );

  const filteredProjects = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return projects.filter((project) => {
      if (query) {
        const matchesName = String(project.name || '')
          .toLowerCase()
          .includes(query);
        const matchesId = String(project.id || '').includes(query);
        if (!matchesName && !matchesId) {
          return false;
        }
      }

      const role = project.membership?.projectRole || null;
      if (accessFilter === 'direct_member' && !project.membership) {
        return false;
      }
      if (accessFilter === 'project_leader' && role !== 'project_leader') {
        return false;
      }
      if (accessFilter === 'leader_view_only' && Boolean(project.membership)) {
        return false;
      }

      return true;
    });
  }, [projects, searchQuery, accessFilter]);

  const hasActiveFilters = searchQuery.trim() !== '' || accessFilter !== 'all';
  const resetFilters = () => {
    setSearchQuery('');
    setAccessFilter('all');
  };

  const isBusy = teamsStatus === 'loading' || projectsStatus === 'loading';
  const isAnyMemberMutationPending =
    isAddingMember || isChangingRole || isRemovingMember;
  const hasAnyInlineConfirmationOpen =
    isConfirmingArchive ||
    isAddMemberOpen ||
    Boolean(roleChangeTarget) ||
    Boolean(removeTarget);
  const drawerHeading = detailProject?.name
    ? detailProject.name
    : drawerProjectId
      ? `Project #${drawerProjectId}`
      : 'Project Details';

  return (
    <div className="st-projects">
      <div className="st-projects__header">
        <div>
          <h1 className="st-projects__title">Projects</h1>
          <p className="st-projects__subtitle">
            Browse live team projects returned by the SmartTask backend and
            inspect authorized project details and memberships.
          </p>
        </div>

        <div className="st-projects__header-actions">
          <Button
            variant="secondary"
            size="sm"
            onClick={fetchTeamsAndProjects}
            disabled={
              isBusy ||
              isCreatingProject ||
              isUpdatingProject ||
              isArchivingProject ||
              isAnyMemberMutationPending ||
              isConfirmingArchive ||
              Boolean(roleChangeTarget) ||
              Boolean(removeTarget)
            }
          >
            <Icon name="refresh" size={14} />
            <span>{isBusy ? 'Refreshing...' : 'Refresh'}</span>
          </Button>
          {teamsStatus === 'ready' && canCreateInSelectedTeam ? (
            <Button
              variant="primary"
              size="sm"
              onClick={handleOpenCreateModal}
              disabled={
                isCreatingProject ||
                isUpdatingProject ||
                isArchivingProject ||
                isAnyMemberMutationPending ||
                hasAnyInlineConfirmationOpen
              }
            >
              <Icon name="plus" size={14} />
              <span>Create Project</span>
            </Button>
          ) : null}
        </div>
      </div>

      <div className="st-projects__notice" role="status">
        <span className="st-projects__notice-icon" aria-hidden="true">
          <Icon name="info" size={16} />
        </span>
        <div>
          <strong>Live Mode (Phase 3C-5):</strong> Active Team Leaders can
          create, update, archive, and manage project memberships and roles
          under their selected team. Active Project Leaders can add parent-team
          members as Project Members.
        </div>
      </div>

      {actionBanner ? (
        <div className="st-projects__banner">
          <AuthAlert
            variant={actionBanner.variant}
            role="status"
            title={actionBanner.title}
          >
            <p>{actionBanner.message}</p>
          </AuthAlert>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setActionBanner(null)}
            aria-label="Dismiss notification"
          >
            Dismiss
          </Button>
        </div>
      ) : null}

      {teamsStatus === 'loading' ? (
        <section
          className="st-projects__team-bar"
          role="status"
          aria-live="polite"
        >
          <p className="st-projects__scope-note">
            Loading your authorized teams...
          </p>
        </section>
      ) : teamsError ? (
        <section className="st-projects__team-bar">
          <AuthAlert
            variant={teamsError.unavailable ? 'blue' : 'red'}
            role="alert"
            title="Unable to Load Teams"
          >
            <p>{teamsError.message}</p>
            {teamsError.code ? (
              <span className="st-projects__error-code">
                Code: {teamsError.code}
              </span>
            ) : null}
          </AuthAlert>
          <div>
            <Button
              variant="secondary"
              size="sm"
              onClick={fetchTeamsAndProjects}
              disabled={teamsStatus === 'loading'}
            >
              Retry
            </Button>
          </div>
        </section>
      ) : teams.length === 0 ? (
        <SectionCard
          title="Team Context Required"
          subtitle="Projects are scoped under active teams"
        >
          <EmptyState
            icon="users"
            title="No active teams"
            description="You do not currently hold an active membership in any team. Join or create a team to view authorized projects."
            action={
              <Link to="/teams" className="st-projects__action-link">
                Open Teams
              </Link>
            }
          />
        </SectionCard>
      ) : (
        <>
          <section
            className="st-projects__team-bar"
            aria-label="Team project scope"
          >
            <div className="st-projects__team-controls">
              <div className="st-projects__team-field">
                <label
                  htmlFor="projects-team-select"
                  className="st-projects__label"
                >
                  Select Team
                </label>
                <select
                  id="projects-team-select"
                  className="st-projects__select"
                  value={selectedTeamId}
                  onChange={handleTeamChange}
                  disabled={
                    isCreatingProject ||
                    isUpdatingProject ||
                    isArchivingProject ||
                    isAnyMemberMutationPending ||
                    isConfirmingArchive ||
                    Boolean(roleChangeTarget) ||
                    Boolean(removeTarget)
                  }
                >
                  {teams.map((team) => (
                    <option key={team.id} value={String(team.id)}>
                      {team.name}
                    </option>
                  ))}
                </select>
              </div>

              {selectedTeam ? (
                <div className="st-projects__team-badges">
                  <Badge variant={selectedTeamIsLeader ? 'blue' : 'neutral'}>
                    {getTeamRoleLabel(selectedTeam, user?.id)}
                  </Badge>
                  <Badge variant="neutral">
                    Timezone: {selectedTeam.timezone || 'UTC'}
                  </Badge>
                </div>
              ) : null}
            </div>

            {selectedTeam ? (
              <p className="st-projects__scope-note">
                {selectedTeamIsLeader
                  ? `Showing all active projects in ${selectedTeam.name}. Holding Team Leader authority grants read access without implying direct project membership.`
                  : `Showing active projects in ${selectedTeam.name} where you hold an active project membership.`}
              </p>
            ) : null}
          </section>

          <section
            className="st-projects__kpi-grid"
            aria-label="Live project summary"
          >
            <StatCard
              label="Active Projects"
              value={projectsStatus === 'ready' ? projects.length : '—'}
              caption={
                projectsStatus === 'loading'
                  ? 'Loading team projects...'
                  : projectsStatus === 'error'
                    ? 'Live count unavailable'
                    : `Visible to you in ${selectedTeam?.name || 'selected team'}`
              }
              status="blue"
              icon="projects"
            />
            <StatCard
              label="My Direct Memberships"
              value={projectsStatus === 'ready' ? directMembershipCount : '—'}
              caption="Projects with an active project membership record"
              status="neutral"
              icon="users"
            />
            <StatCard
              label="Team Timezone"
              value={selectedTeam?.timezone || 'UTC'}
              caption="Inherited when a project timezone is unset"
              status="neutral"
              icon="clock"
            />
          </section>

          <SectionCard
            title="Active Project Directory"
            subtitle={
              selectedTeam
                ? `Live projects in ${selectedTeam.name}`
                : 'Live projects'
            }
            action={
              <Badge variant="blue">
                {projectsStatus === 'loading'
                  ? 'Loading'
                  : projectsStatus === 'error'
                    ? 'Unavailable'
                    : `${projects.length} ${projects.length === 1 ? 'Project' : 'Projects'}`}
              </Badge>
            }
            flushBody
          >
            {projectsStatus === 'loading' ? (
              <div
                className="st-projects__status"
                role="status"
                aria-live="polite"
              >
                Loading projects for {selectedTeam?.name || 'selected team'}...
              </div>
            ) : projectsError ? (
              <div className="st-projects__error-block">
                <AuthAlert
                  variant={projectsError.unavailable ? 'blue' : 'red'}
                  role="alert"
                  title="Unable to Load Projects"
                >
                  <p>{projectsError.message}</p>
                  {projectsError.code ? (
                    <span className="st-projects__error-code">
                      Code: {projectsError.code}
                    </span>
                  ) : null}
                </AuthAlert>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleRetryProjects}
                  disabled={projectsStatus === 'loading'}
                >
                  Retry
                </Button>
              </div>
            ) : projects.length === 0 ? (
              <EmptyState
                icon="projects"
                title="No active projects available"
                description={
                  selectedTeamIsLeader
                    ? `No active projects exist in ${selectedTeam?.name || 'this team'} yet.`
                    : `You do not hold an active project membership in any active project in ${selectedTeam?.name || 'this team'}.`
                }
              />
            ) : (
              <>
                <div
                  className="st-projects__filters"
                  role="region"
                  aria-label="Filter projects"
                >
                  <div className="st-projects__filter-field st-projects__filter-field--search">
                    <label
                      htmlFor="projects-search-input"
                      className="st-projects__label"
                    >
                      Search
                    </label>
                    <input
                      id="projects-search-input"
                      type="text"
                      className="st-projects__input"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                      placeholder="Search by project name or ID..."
                    />
                  </div>

                  <div className="st-projects__filter-field">
                    <label
                      htmlFor="projects-access-filter"
                      className="st-projects__label"
                    >
                      My Project Access
                    </label>
                    <select
                      id="projects-access-filter"
                      className="st-projects__select"
                      value={accessFilter}
                      onChange={(event) => setAccessFilter(event.target.value)}
                    >
                      <option value="all">All visible projects</option>
                      <option value="direct_member">
                        Direct project member
                      </option>
                      <option value="project_leader">Project Leader</option>
                      {selectedTeamIsLeader ? (
                        <option value="leader_view_only">
                          Team Leader view only
                        </option>
                      ) : null}
                    </select>
                  </div>

                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!hasActiveFilters}
                    onClick={resetFilters}
                  >
                    Reset Filters
                  </Button>
                </div>

                {filteredProjects.length === 0 ? (
                  <EmptyState
                    icon="search"
                    title="No projects match your filters"
                    description="Clear your search query or reset the access filter to see all visible projects."
                    action={
                      <Button variant="secondary" size="sm" onClick={resetFilters}>
                        Reset Filters
                      </Button>
                    }
                  />
                ) : (
                  <>
                    <div className="st-projects__result-meta">
                      <span>
                        Showing {filteredProjects.length} of {projects.length}{' '}
                        active projects
                      </span>
                    </div>

                    <div className="st-project-list">
                      <div className="st-project-list__desktop">
                        <table className="st-project-table">
                          <thead>
                            <tr>
                              <th scope="col">Project</th>
                              <th scope="col">Timezone</th>
                              <th scope="col">Your Access</th>
                              <th scope="col">Status</th>
                              <th scope="col">Updated</th>
                              <th scope="col">Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredProjects.map((project) => {
                              const accessMeta = getProjectAccessMeta(
                                project,
                                selectedTeamIsLeader,
                              );
                              const effectiveTimezone =
                                project.timezone ||
                                selectedTeam?.timezone ||
                                'UTC';
                              const isInherited = !project.timezone;

                              return (
                                <tr key={project.id}>
                                  <td>
                                    <div className="st-project-row__title">
                                      <button
                                        type="button"
                                        className="st-project-row__title-btn"
                                        onClick={() =>
                                          handleOpenProject(project.id)
                                        }
                                      >
                                        {project.name}
                                      </button>
                                    </div>
                                    <div className="st-project-row__id">
                                      Project #{project.id}
                                    </div>
                                    {project.description ? (
                                      <div className="st-project-row__desc">
                                        {project.description}
                                      </div>
                                    ) : null}
                                  </td>
                                  <td>
                                    <div className="st-project-row__team">
                                      {effectiveTimezone}
                                    </div>
                                    <div className="st-project-row__tz">
                                      {isInherited
                                        ? 'Inherited from team'
                                        : 'Project override'}
                                    </div>
                                  </td>
                                  <td>
                                    <Badge variant={accessMeta.variant}>
                                      {accessMeta.label}
                                    </Badge>
                                  </td>
                                  <td>
                                    <Badge
                                      variant={
                                        project.status === 'archived'
                                          ? 'neutral'
                                          : 'green'
                                      }
                                      dot
                                    >
                                      {project.status === 'archived'
                                        ? 'Archived'
                                        : 'Active'}
                                    </Badge>
                                  </td>
                                  <td>{formatTimestamp(project.updatedAt)}</td>
                                  <td>
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      onClick={() =>
                                        handleOpenProject(project.id)
                                      }
                                    >
                                      <Icon name="eye" size={14} />
                                      <span>View Details</span>
                                    </Button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      <ul className="st-project-list__mobile">
                        {filteredProjects.map((project) => {
                          const accessMeta = getProjectAccessMeta(
                            project,
                            selectedTeamIsLeader,
                          );
                          const effectiveTimezone =
                            project.timezone || selectedTeam?.timezone || 'UTC';
                          const isInherited = !project.timezone;

                          return (
                            <li
                              key={project.id}
                              className="st-project-mobile-card"
                            >
                              <div className="st-project-mobile-card__top">
                                <div>
                                  <div className="st-project-row__title">
                                    <button
                                      type="button"
                                      className="st-project-row__title-btn"
                                      onClick={() =>
                                        handleOpenProject(project.id)
                                      }
                                    >
                                      {project.name}
                                    </button>
                                  </div>
                                  <div className="st-project-row__id">
                                    Project #{project.id}
                                  </div>
                                </div>
                                <Badge
                                  variant={
                                    project.status === 'archived'
                                      ? 'neutral'
                                      : 'green'
                                  }
                                  dot
                                >
                                  {project.status === 'archived'
                                    ? 'Archived'
                                    : 'Active'}
                                </Badge>
                              </div>

                              {project.description ? (
                                <p className="st-project-row__desc">
                                  {project.description}
                                </p>
                              ) : null}

                              <div className="st-project-mobile-card__meta">
                                <span>
                                  {effectiveTimezone} (
                                  {isInherited ? 'Inherited' : 'Override'})
                                </span>
                                <span>·</span>
                                <Badge variant={accessMeta.variant}>
                                  {accessMeta.label}
                                </Badge>
                              </div>

                              <div className="st-project-mobile-card__bottom">
                                <span className="st-project-row__tz">
                                  Updated {formatTimestamp(project.updatedAt)}
                                </span>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => handleOpenProject(project.id)}
                                >
                                  <Icon name="eye" size={14} />
                                  <span>View Details</span>
                                </Button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  </>
                )}
              </>
            )}
          </SectionCard>
        </>
      )}

      <Drawer
        isOpen={Boolean(drawerProjectId)}
        title={drawerHeading}
        subtitle={
          selectedTeam
            ? `${selectedTeam.name} · Live Project Details`
            : 'Live Project Details'
        }
        size="lg"
        closeOnBackdrop={
          !editProject &&
          !isUpdatingProject &&
          !isConfirmingArchive &&
          !isArchivingProject &&
          !hasAnyInlineConfirmationOpen &&
          !isAnyMemberMutationPending
        }
        onClose={handleCloseDrawer}
        footer={
          <div className="st-projects__drawer-actions">
            {canArchiveDetailProject ? (
              <Button
                ref={archiveTriggerRef}
                variant="danger"
                size="sm"
                onClick={handleOpenArchiveConfirm}
                disabled={
                  isUpdatingProject ||
                  isArchivingProject ||
                  isConfirmingArchive ||
                  isAddMemberOpen ||
                  Boolean(roleChangeTarget) ||
                  Boolean(removeTarget) ||
                  isAnyMemberMutationPending
                }
              >
                Archive Project
              </Button>
            ) : null}
            {canEditDetailProject ? (
              <Button
                variant="primary"
                size="sm"
                onClick={handleOpenEditModal}
                disabled={
                  isUpdatingProject ||
                  isArchivingProject ||
                  isConfirmingArchive ||
                  isAddMemberOpen ||
                  Boolean(roleChangeTarget) ||
                  Boolean(removeTarget) ||
                  isAnyMemberMutationPending
                }
              >
                <Icon name="edit" size={14} />
                <span>Edit Project</span>
              </Button>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              onClick={handleCloseDrawer}
              disabled={
                isUpdatingProject ||
                isArchivingProject ||
                isConfirmingArchive ||
                Boolean(roleChangeTarget) ||
                Boolean(removeTarget) ||
                isAnyMemberMutationPending
              }
            >
              Close
            </Button>
          </div>
        }
      >
        {drawerBanner ? (
          <div className="st-project-drawer__banner">
            <AuthAlert
              variant={drawerBanner.variant || 'green'}
              role={drawerBanner.role || 'status'}
              title={drawerBanner.title}
            >
              <p>{drawerBanner.message}</p>
              {Array.isArray(drawerBanner.summaryItems) &&
              drawerBanner.summaryItems.length > 0 ? (
                <ul className="st-project-drawer__summary-list">
                  {drawerBanner.summaryItems.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              ) : null}
            </AuthAlert>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setDrawerBanner(null)}
              aria-label="Dismiss membership notification"
            >
              Dismiss
            </Button>
          </div>
        ) : null}

        {detailStatus === 'loading' ? (
          <div className="st-project-drawer" role="status" aria-live="polite">
            <p className="st-project-drawer__muted">
              Loading project details and authorized members...
            </p>
          </div>
        ) : detailError ? (
          <div className="st-project-drawer">
            <AuthAlert
              variant={detailError.unavailable ? 'blue' : 'red'}
              role="alert"
              title="Unable to Load Project"
            >
              <p>{detailError.message}</p>
              {detailError.code ? (
                <span className="st-projects__error-code">
                  Code: {detailError.code}
                </span>
              ) : null}
            </AuthAlert>
            {detailError.unavailable && drawerProjectId ? (
              <div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => handleOpenProject(drawerProjectId)}
                >
                  Retry
                </Button>
              </div>
            ) : null}
          </div>
        ) : detailProject ? (
          <div className="st-project-drawer">
            <div className="st-project-drawer__badges">
              <Badge
                variant={detailProject.status === 'archived' ? 'neutral' : 'green'}
                dot
              >
                {detailProject.status === 'archived' ? 'Archived' : 'Active'}
              </Badge>
              <Badge
                variant={
                  getProjectAccessMeta(detailProject, selectedTeamIsLeader).variant
                }
              >
                {getProjectAccessMeta(detailProject, selectedTeamIsLeader).label}
              </Badge>
            </div>

            <div className="st-project-drawer__meta-grid">
              <div className="st-project-drawer__meta-item">
                <span className="st-project-drawer__meta-label">
                  Project ID
                </span>
                <span className="st-project-drawer__meta-value">
                  #{detailProject.id}
                </span>
              </div>
              <div className="st-project-drawer__meta-item">
                <span className="st-project-drawer__meta-label">
                  Effective Timezone
                </span>
                <span className="st-project-drawer__meta-value">
                  {detailProject.timezone || selectedTeam?.timezone || 'UTC'} (
                  {detailProject.timezone ? 'Override' : 'Inherited'})
                </span>
              </div>
              <div className="st-project-drawer__meta-item">
                <span className="st-project-drawer__meta-label">
                  Created At
                </span>
                <span className="st-project-drawer__meta-value">
                  {formatTimestamp(detailProject.createdAt)}
                </span>
              </div>
              <div className="st-project-drawer__meta-item">
                <span className="st-project-drawer__meta-label">
                  Updated At
                </span>
                <span className="st-project-drawer__meta-value">
                  {formatTimestamp(detailProject.updatedAt)}
                </span>
              </div>
            </div>

            <section className="st-project-drawer__section">
              <h3 className="st-project-drawer__section-title">Description</h3>
              {detailProject.description ? (
                <p className="st-project-drawer__description">
                  {detailProject.description}
                </p>
              ) : (
                <p className="st-project-drawer__muted">
                  No description provided.
                </p>
              )}
            </section>

            <section className="st-project-drawer__section">
              <div className="st-project-drawer__section-head">
                <h3 className="st-project-drawer__section-title">
                  Active Project Members
                </h3>
                <div className="st-project-roster__action-buttons">
                  {membersStatus === 'ready' ? (
                    <Badge variant="neutral">
                      {projectMembers.length}{' '}
                      {projectMembers.length === 1 ? 'Member' : 'Members'}
                    </Badge>
                  ) : null}
                  {canAddProjectMember ? (
                    <Button
                      ref={addMemberTriggerRef}
                      variant="primary"
                      size="sm"
                      onClick={handleOpenAddMemberForm}
                      disabled={
                        isAddMemberOpen ||
                        isArchivingProject ||
                        isUpdatingProject ||
                        isConfirmingArchive ||
                        Boolean(roleChangeTarget) ||
                        Boolean(removeTarget) ||
                        isAnyMemberMutationPending
                      }
                    >
                      <Icon name="plus" size={14} />
                      <span>Add Member</span>
                    </Button>
                  ) : null}
                </div>
              </div>

              {canAddProjectMember && isAddMemberOpen ? (
                <form
                  className="st-project-drawer__form"
                  role="region"
                  aria-labelledby={addMemberHeadingId}
                  onSubmit={handleAddMemberSubmit}
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape') {
                      return;
                    }
                    event.preventDefault();
                    event.stopPropagation();
                    event.nativeEvent?.stopPropagation?.();
                    if (!addMemberLockRef.current) {
                      handleCancelAddMemberForm();
                    }
                  }}
                  noValidate
                >
                  <h4
                    id={addMemberHeadingId}
                    className="st-project-drawer__section-title"
                  >
                    Add Project Member
                  </h4>

                  {addMemberError ? (
                    <AuthAlert
                      variant={addMemberError.variant || 'red'}
                      role="alert"
                      title={addMemberError.title}
                    >
                      <p>{addMemberError.message}</p>
                      {addMemberError.code ? (
                        <span className="st-projects__error-code">
                          Code: {addMemberError.code}
                        </span>
                      ) : null}
                    </AuthAlert>
                  ) : null}

                  {teamMembersStatus === 'loading' ? (
                    <p
                      className="st-project-drawer__muted"
                      role="status"
                      aria-live="polite"
                    >
                      Loading eligible parent team members...
                    </p>
                  ) : teamMembersStatus === 'error' ? (
                    <div className="st-project-drawer__field">
                      <AuthAlert
                        variant={teamMembersError?.unavailable ? 'blue' : 'red'}
                        role="alert"
                        title={
                          teamMembersError?.title ||
                          'Unable to Load Team Members'
                        }
                      >
                        <p>
                          {teamMembersError?.message ||
                            'Unable to load parent team members right now.'}
                        </p>
                        {teamMembersError?.code ? (
                          <span className="st-projects__error-code">
                            Code: {teamMembersError.code}
                          </span>
                        ) : null}
                      </AuthAlert>
                      <div className="st-project-drawer__form-actions">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            selectedTeam &&
                            loadTeamMembersForTeam(selectedTeam.id)
                          }
                          disabled={isAddingMember}
                        >
                          Retry
                        </Button>
                      </div>
                    </div>
                  ) : eligibleAddCandidates.length === 0 ? (
                    <p className="st-project-drawer__muted" role="status">
                      All active members of {selectedTeam?.name || 'this team'}{' '}
                      are already active members of this project.
                    </p>
                  ) : (
                    <>
                      <div className="st-project-drawer__field">
                        <label
                          htmlFor="add-project-member-user"
                          className="st-project-drawer__label"
                        >
                          Team Member
                        </label>
                        <select
                          ref={addMemberUserSelectRef}
                          id="add-project-member-user"
                          className="st-project-drawer__select"
                          value={addMemberUserId}
                          onChange={(event) => {
                            setAddMemberUserId(event.target.value);
                            if (addMemberFieldErrors.userId) {
                              setAddMemberFieldErrors((prev) => ({
                                ...prev,
                                userId: undefined,
                              }));
                            }
                          }}
                          disabled={isAddingMember}
                          aria-required="true"
                          aria-invalid={
                            addMemberFieldErrors.userId ? 'true' : undefined
                          }
                          aria-describedby={
                            addMemberFieldErrors.userId
                              ? 'add-project-member-user-error'
                              : undefined
                          }
                        >
                          <option value="">Select a team member...</option>
                          {eligibleAddCandidates.map((candidate) => (
                            <option
                              key={candidate.userId}
                              value={String(candidate.userId)}
                            >
                              {formatMemberDisplayName(candidate)} (@
                              {candidate.username}) —{' '}
                              {candidate.teamRole === 'team_leader'
                                ? 'Team Leader'
                                : 'Team Member'}
                            </option>
                          ))}
                        </select>
                        {addMemberFieldErrors.userId ? (
                          <span
                            id="add-project-member-user-error"
                            className="st-project-drawer__error"
                            role="alert"
                          >
                            {addMemberFieldErrors.userId}
                          </span>
                        ) : null}
                      </div>

                      <div className="st-project-drawer__field">
                        <label
                          htmlFor="add-project-member-role"
                          className="st-project-drawer__label"
                        >
                          Project Role
                        </label>
                        <select
                          id="add-project-member-role"
                          className="st-project-drawer__select"
                          value={
                            canAssignLeaderOnAdd
                              ? addMemberRole
                              : 'project_member'
                          }
                          onChange={(event) =>
                            setAddMemberRole(event.target.value)
                          }
                          disabled={isAddingMember || !canAssignLeaderOnAdd}
                          aria-describedby="add-project-member-role-hint"
                        >
                          <option value="project_member">Project Member</option>
                          {canAssignLeaderOnAdd ? (
                            <option value="project_leader">
                              Project Leader
                            </option>
                          ) : null}
                        </select>
                        <span
                          id="add-project-member-role-hint"
                          className="st-project-drawer__hint"
                        >
                          {!selectedTeamIsLeader
                            ? 'Project Leaders may only add parent-team members as Project Members.'
                            : activeProjectLeader
                              ? `An active Project Leader (${formatMemberDisplayName(activeProjectLeader)}) already exists, so another Project Leader cannot be added here. Add as Project Member first or replace the leader below.`
                              : 'As Team Leader, you may add this member as a Project Member or appoint them as the Project Leader.'}
                        </span>
                      </div>

                      <div className="st-project-drawer__field">
                        <label
                          htmlFor="add-project-member-reason"
                          className="st-project-drawer__label"
                        >
                          Reason (Optional)
                        </label>
                        <input
                          id="add-project-member-reason"
                          type="text"
                          className={`st-project-drawer__input ${
                            addMemberFieldErrors.reason
                              ? 'st-project-drawer__input--error'
                              : ''
                          }`}
                          value={addMemberReason}
                          onChange={(event) => {
                            setAddMemberReason(event.target.value);
                            if (addMemberFieldErrors.reason) {
                              setAddMemberFieldErrors((prev) => ({
                                ...prev,
                                reason: undefined,
                              }));
                            }
                          }}
                          placeholder="Optional reason for audit log (max 500 characters)"
                          disabled={isAddingMember}
                          aria-invalid={
                            addMemberFieldErrors.reason ? 'true' : undefined
                          }
                          aria-describedby={
                            addMemberFieldErrors.reason
                              ? 'add-project-member-reason-error'
                              : 'add-project-member-reason-hint'
                          }
                        />
                        {addMemberFieldErrors.reason ? (
                          <span
                            id="add-project-member-reason-error"
                            className="st-project-drawer__error"
                            role="alert"
                          >
                            {addMemberFieldErrors.reason}
                          </span>
                        ) : (
                          <span
                            id="add-project-member-reason-hint"
                            className="st-project-drawer__hint"
                          >
                            Maximum 500 characters.
                          </span>
                        )}
                      </div>
                    </>
                  )}

                  <div className="st-project-drawer__form-actions">
                    <Button
                      ref={addMemberCancelButtonRef}
                      variant="secondary"
                      size="sm"
                      onClick={handleCancelAddMemberForm}
                      disabled={isAddingMember}
                    >
                      Cancel
                    </Button>
                    {teamMembersStatus === 'ready' &&
                    eligibleAddCandidates.length > 0 ? (
                      <Button
                        type="submit"
                        variant="primary"
                        size="sm"
                        disabled={isAddingMember}
                        aria-busy={isAddingMember}
                      >
                        {isAddingMember ? 'Adding...' : 'Confirm Add Member'}
                      </Button>
                    ) : null}
                  </div>
                </form>
              ) : null}

              {membersStatus === 'loading' ? (
                <p
                  className="st-project-drawer__muted"
                  role="status"
                  aria-live="polite"
                >
                  Loading project members...
                </p>
              ) : membersError ? (
                <AuthAlert
                  variant={membersError.unavailable ? 'blue' : 'red'}
                  role="alert"
                  title="Unable to Load Members"
                >
                  <p>{membersError.message}</p>
                  {membersError.code ? (
                    <span className="st-projects__error-code">
                      Code: {membersError.code}
                    </span>
                  ) : null}
                </AuthAlert>
              ) : projectMembers.length === 0 ? (
                <p className="st-project-drawer__muted">
                  No active members are currently assigned to this project.
                </p>
              ) : (
                <ul className="st-project-roster">
                  {projectMembers.map((member) => {
                    const isRoleTarget =
                      roleChangeTarget &&
                      Number(roleChangeTarget.member.userId) ===
                        Number(member.userId);
                    const isRemoveTarget =
                      removeTarget &&
                      Number(removeTarget.userId) === Number(member.userId);
                    const promoteLabel =
                      member.projectRole === 'project_leader'
                        ? 'Change to Project Member'
                        : 'Promote to Project Leader';
                    const incumbentLeaderBeingReplaced =
                      isRoleTarget &&
                      roleChangeTarget.nextRole === 'project_leader' &&
                      activeProjectLeader &&
                      Number(activeProjectLeader.userId) !==
                        Number(member.userId)
                        ? activeProjectLeader
                        : null;
                    const needsLeaderReplacement =
                      isRemoveTarget &&
                      member.projectRole === 'project_leader' &&
                      remainingProjectMembersForRemoval.length > 0;

                    return (
                      <li
                        key={member.membershipId || member.userId}
                        className="st-project-roster__item"
                      >
                        <div className="st-project-roster__row">
                          <div className="st-project-roster__main">
                            <div className="st-project-roster__top">
                              <span className="st-project-roster__name">
                                {formatMemberDisplayName(member)}
                              </span>
                              <Badge
                                variant={
                                  member.projectRole === 'project_leader'
                                    ? 'blue'
                                    : 'neutral'
                                }
                              >
                                {member.projectRole === 'project_leader'
                                  ? 'Project Leader'
                                  : 'Project Member'}
                              </Badge>
                            </div>
                            <div className="st-project-roster__meta">
                              <span>@{member.username}</span>
                              <span>·</span>
                              <span>
                                Joined {formatTimestamp(member.joinedAt)}
                              </span>
                            </div>
                          </div>

                          {canManageMemberRoles || canRemoveProjectMembers ? (
                            <div className="st-project-roster__actions">
                              <div className="st-project-roster__action-buttons">
                                {canManageMemberRoles ? (
                                  <Button
                                    ref={(el) => {
                                      if (el) {
                                        roleTriggerRefs.current[member.userId] =
                                          el;
                                      } else {
                                        delete roleTriggerRefs.current[
                                          member.userId
                                        ];
                                      }
                                    }}
                                    variant="secondary"
                                    size="sm"
                                    onClick={() =>
                                      handleOpenRoleChangeConfirm(member)
                                    }
                                    disabled={
                                      isUpdatingProject ||
                                      isArchivingProject ||
                                      isConfirmingArchive ||
                                      isAddMemberOpen ||
                                      Boolean(roleChangeTarget) ||
                                      Boolean(removeTarget) ||
                                      isAnyMemberMutationPending
                                    }
                                  >
                                    {promoteLabel}
                                  </Button>
                                ) : null}
                                {canRemoveProjectMembers ? (
                                  <Button
                                    ref={(el) => {
                                      if (el) {
                                        removeTriggerRefs.current[
                                          member.userId
                                        ] = el;
                                      } else {
                                        delete removeTriggerRefs.current[
                                          member.userId
                                        ];
                                      }
                                    }}
                                    variant="danger"
                                    size="sm"
                                    onClick={() =>
                                      handleOpenRemoveConfirm(member)
                                    }
                                    disabled={
                                      isUpdatingProject ||
                                      isArchivingProject ||
                                      isConfirmingArchive ||
                                      isAddMemberOpen ||
                                      Boolean(roleChangeTarget) ||
                                      Boolean(removeTarget) ||
                                      isAnyMemberMutationPending
                                    }
                                  >
                                    Remove
                                  </Button>
                                ) : null}
                              </div>
                            </div>
                          ) : null}
                        </div>

                        {isRoleTarget ? (
                          <form
                            className="st-project-drawer__role-panel"
                            role="region"
                            aria-labelledby={roleChangeHeadingId}
                            onSubmit={handleConfirmRoleChange}
                            onKeyDown={(event) => {
                              if (event.key !== 'Escape') {
                                return;
                              }
                              event.preventDefault();
                              event.stopPropagation();
                              event.nativeEvent?.stopPropagation?.();
                              if (!roleChangeLockRef.current) {
                                handleCancelRoleChangeConfirm();
                              }
                            }}
                            noValidate
                          >
                            <h4
                              id={roleChangeHeadingId}
                              className="st-project-drawer__confirm-title"
                            >
                              {roleChangeTarget.nextRole === 'project_leader'
                                ? `Promote ${formatMemberDisplayName(member)} to Project Leader?`
                                : `Change ${formatMemberDisplayName(member)} to Project Member?`}
                            </h4>
                            <p className="st-project-drawer__confirm-text">
                              {roleChangeTarget.nextRole === 'project_leader'
                                ? `${formatMemberDisplayName(member)} will be promoted from Project Member to Project Leader.`
                                : `${formatMemberDisplayName(member)} will be demoted from Project Leader to Project Member, leaving this project without an active Project Leader until another member is promoted.`}
                            </p>

                            {incumbentLeaderBeingReplaced ? (
                              <AuthAlert
                                variant="amber"
                                role="status"
                                title="Existing Project Leader Will Be Replaced"
                              >
                                <p>
                                  {formatMemberDisplayName(
                                    incumbentLeaderBeingReplaced,
                                  )}{' '}
                                  is currently the active Project Leader and
                                  will be demoted to Project Member atomically.
                                </p>
                              </AuthAlert>
                            ) : null}

                            {roleChangeError ? (
                              <AuthAlert
                                variant={roleChangeError.variant || 'red'}
                                role="alert"
                                title={roleChangeError.title}
                              >
                                <p>{roleChangeError.message}</p>
                                {roleChangeError.code ? (
                                  <span className="st-projects__error-code">
                                    Code: {roleChangeError.code}
                                  </span>
                                ) : null}
                              </AuthAlert>
                            ) : null}

                            <div className="st-project-drawer__field">
                              <label
                                htmlFor={`role-change-reason-${member.userId}`}
                                className="st-project-drawer__label"
                              >
                                Reason (Optional)
                              </label>
                              <input
                                id={`role-change-reason-${member.userId}`}
                                type="text"
                                className={`st-project-drawer__input ${
                                  roleChangeFieldError
                                    ? 'st-project-drawer__input--error'
                                    : ''
                                }`}
                                value={roleChangeReason}
                                onChange={(event) => {
                                  setRoleChangeReason(event.target.value);
                                  if (roleChangeFieldError) {
                                    setRoleChangeFieldError('');
                                  }
                                }}
                                placeholder="Optional reason for audit log (max 500 characters)"
                                disabled={isChangingRole}
                                aria-invalid={
                                  roleChangeFieldError ? 'true' : undefined
                                }
                                aria-describedby={
                                  roleChangeFieldError
                                    ? `role-change-reason-error-${member.userId}`
                                    : `role-change-reason-hint-${member.userId}`
                                }
                              />
                              {roleChangeFieldError ? (
                                <span
                                  id={`role-change-reason-error-${member.userId}`}
                                  className="st-project-drawer__error"
                                  role="alert"
                                >
                                  {roleChangeFieldError}
                                </span>
                              ) : (
                                <span
                                  id={`role-change-reason-hint-${member.userId}`}
                                  className="st-project-drawer__hint"
                                >
                                  Maximum 500 characters.
                                </span>
                              )}
                            </div>

                            <div className="st-project-drawer__confirm-actions">
                              <Button
                                ref={roleCancelButtonRef}
                                variant="secondary"
                                size="sm"
                                onClick={handleCancelRoleChangeConfirm}
                                disabled={isChangingRole}
                              >
                                Cancel
                              </Button>
                              <Button
                                type="submit"
                                variant="primary"
                                size="sm"
                                disabled={isChangingRole}
                                aria-busy={isChangingRole}
                              >
                                {isChangingRole
                                  ? 'Updating Role...'
                                  : 'Confirm Role Change'}
                              </Button>
                            </div>
                          </form>
                        ) : null}

                        {isRemoveTarget ? (
                          <form
                            className="st-project-drawer__confirm"
                            role="region"
                            aria-labelledby={removeMemberHeadingId}
                            onSubmit={handleConfirmRemoveMember}
                            onKeyDown={(event) => {
                              if (event.key !== 'Escape') {
                                return;
                              }
                              event.preventDefault();
                              event.stopPropagation();
                              event.nativeEvent?.stopPropagation?.();
                              if (!removeLockRef.current) {
                                handleCancelRemoveConfirm();
                              }
                            }}
                            noValidate
                          >
                            <h4
                              id={removeMemberHeadingId}
                              className="st-project-drawer__confirm-title"
                            >
                              Remove {formatMemberDisplayName(member)} from{' '}
                              {detailProject.name}?
                            </h4>
                            <p className="st-project-drawer__confirm-text">
                              Removing this member revokes project access while
                              preserving parent team membership and historical
                              audit records. Any pending project task requests
                              submitted by this member will be cancelled.
                            </p>

                            {removeError ? (
                              <AuthAlert
                                variant={removeError.variant || 'red'}
                                role="alert"
                                title={removeError.title}
                              >
                                <p>{removeError.message}</p>
                                {removeError.code ? (
                                  <span className="st-projects__error-code">
                                    Code: {removeError.code}
                                  </span>
                                ) : null}
                              </AuthAlert>
                            ) : null}

                            {needsLeaderReplacement ? (
                              <div className="st-project-drawer__field">
                                <label
                                  htmlFor={`remove-replacement-leader-${member.userId}`}
                                  className="st-project-drawer__label"
                                >
                                  Replacement Project Leader
                                </label>
                                <select
                                  id={`remove-replacement-leader-${member.userId}`}
                                  className="st-project-drawer__select"
                                  value={replacementLeaderUserId}
                                  onChange={(event) => {
                                    setReplacementLeaderUserId(
                                      event.target.value,
                                    );
                                    if (
                                      removeFieldErrors.replacementLeaderUserId
                                    ) {
                                      setRemoveFieldErrors((prev) => ({
                                        ...prev,
                                        replacementLeaderUserId: undefined,
                                      }));
                                    }
                                  }}
                                  disabled={isRemovingMember}
                                  aria-required="true"
                                  aria-invalid={
                                    removeFieldErrors.replacementLeaderUserId
                                      ? 'true'
                                      : undefined
                                  }
                                  aria-describedby={
                                    removeFieldErrors.replacementLeaderUserId
                                      ? `remove-replacement-leader-error-${member.userId}`
                                      : `remove-replacement-leader-hint-${member.userId}`
                                  }
                                >
                                  <option value="">
                                    Select replacement Project Leader...
                                  </option>
                                  {remainingProjectMembersForRemoval.map(
                                    (candidate) => (
                                      <option
                                        key={candidate.userId}
                                        value={String(candidate.userId)}
                                      >
                                        {formatMemberDisplayName(candidate)} (@
                                        {candidate.username})
                                      </option>
                                    ),
                                  )}
                                </select>
                                {removeFieldErrors.replacementLeaderUserId ? (
                                  <span
                                    id={`remove-replacement-leader-error-${member.userId}`}
                                    className="st-project-drawer__error"
                                    role="alert"
                                  >
                                    {removeFieldErrors.replacementLeaderUserId}
                                  </span>
                                ) : (
                                  <span
                                    id={`remove-replacement-leader-hint-${member.userId}`}
                                    className="st-project-drawer__hint"
                                  >
                                    Required because other active project
                                    members remain.
                                  </span>
                                )}
                              </div>
                            ) : member.projectRole === 'project_leader' ? (
                              <p className="st-project-drawer__hint">
                                Removing the sole active project member does not
                                require a replacement Project Leader.
                              </p>
                            ) : null}

                            <div className="st-project-handover-box">
                              <div className="st-project-handover-item__title">
                                Incomplete Project Task Handovers
                              </div>
                              {removalTasksStatus === 'loading' ? (
                                <p
                                  className="st-project-drawer__muted"
                                  role="status"
                                  aria-live="polite"
                                >
                                  Checking incomplete project task assignments...
                                </p>
                              ) : removalTasksStatus === 'error' ? (
                                <div className="st-project-drawer__field">
                                  <AuthAlert
                                    variant={
                                      removalTasksError?.unavailable
                                        ? 'blue'
                                        : 'red'
                                    }
                                    role="alert"
                                    title={
                                      removalTasksError?.title ||
                                      'Unable to Check Task Assignments'
                                    }
                                  >
                                    <p>
                                      {removalTasksError?.message ||
                                        'Unable to load project tasks right now.'}
                                    </p>
                                    {removalTasksError?.code ? (
                                      <span className="st-projects__error-code">
                                        Code: {removalTasksError.code}
                                      </span>
                                    ) : null}
                                  </AuthAlert>
                                  <div className="st-project-drawer__form-actions">
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      onClick={() =>
                                        loadRemovalTasksForMember(
                                          detailProject.id,
                                          member.userId,
                                          selectedTeam?.id,
                                        )
                                      }
                                      disabled={isRemovingMember}
                                    >
                                      Retry Task Check
                                    </Button>
                                  </div>
                                </div>
                              ) : removalTasks.length === 0 ? (
                                <p className="st-project-drawer__muted">
                                  No incomplete project tasks are currently
                                  assigned to this member.
                                </p>
                              ) : remainingProjectMembersForRemoval.length ===
                                0 ? (
                                <AuthAlert
                                  variant="amber"
                                  role="alert"
                                  title="Task Handover Blocked"
                                >
                                  <p>
                                    This member has {removalTasks.length}{' '}
                                    incomplete project{' '}
                                    {removalTasks.length === 1
                                      ? 'task'
                                      : 'tasks'}{' '}
                                    and no other active project members exist to
                                    receive handovers. Add another project
                                    member or complete the tasks first.
                                  </p>
                                </AuthAlert>
                              ) : (
                                <>
                                  <p className="st-project-drawer__hint">
                                    Select an active remaining project member to
                                    take over each assigned incomplete task:
                                  </p>
                                  {removeFieldErrors.taskHandoversGeneral ? (
                                    <span
                                      className="st-project-drawer__error"
                                      role="alert"
                                    >
                                      {removeFieldErrors.taskHandoversGeneral}
                                    </span>
                                  ) : null}
                                  <ul className="st-project-handover-list">
                                    {removalTasks.map((task) => {
                                      const taskError =
                                        removeFieldErrors[`task_${task.id}`];
                                      return (
                                        <li
                                          key={task.id}
                                          className="st-project-handover-item"
                                        >
                                          <div className="st-project-handover-item__header">
                                            <span className="st-project-handover-item__title">
                                              {task.title} (#{task.id})
                                            </span>
                                            <span className="st-project-handover-item__meta">
                                              {task.status} · {task.priority}
                                              {task.dueDate
                                                ? ` · Due ${task.dueDate}`
                                                : ''}
                                            </span>
                                          </div>
                                          <div className="st-project-drawer__field">
                                            <label
                                              htmlFor={`task-handover-${task.id}`}
                                              className="st-project-drawer__label"
                                            >
                                              Handover Assignee for {task.title}
                                            </label>
                                            <select
                                              id={`task-handover-${task.id}`}
                                              className="st-project-drawer__select"
                                              value={
                                                handoverSelections[task.id] ||
                                                ''
                                              }
                                              onChange={(event) => {
                                                const nextVal =
                                                  event.target.value;
                                                setHandoverSelections(
                                                  (prev) => ({
                                                    ...prev,
                                                    [task.id]: nextVal,
                                                  }),
                                                );
                                                if (taskError) {
                                                  setRemoveFieldErrors(
                                                    (prev) => ({
                                                      ...prev,
                                                      [`task_${task.id}`]:
                                                        undefined,
                                                    }),
                                                  );
                                                }
                                              }}
                                              disabled={isRemovingMember}
                                              aria-required="true"
                                              aria-invalid={
                                                taskError ? 'true' : undefined
                                              }
                                              aria-describedby={
                                                taskError
                                                  ? `task-handover-error-${task.id}`
                                                  : undefined
                                              }
                                            >
                                              <option value="">
                                                Select replacement assignee...
                                              </option>
                                              {remainingProjectMembersForRemoval.map(
                                                (candidate) => (
                                                  <option
                                                    key={candidate.userId}
                                                    value={String(
                                                      candidate.userId,
                                                    )}
                                                  >
                                                    {formatMemberDisplayName(
                                                      candidate,
                                                    )}{' '}
                                                    (@{candidate.username})
                                                  </option>
                                                ),
                                              )}
                                            </select>
                                            {taskError ? (
                                              <span
                                                id={`task-handover-error-${task.id}`}
                                                className="st-project-drawer__error"
                                                role="alert"
                                              >
                                                {taskError}
                                              </span>
                                            ) : null}
                                          </div>
                                        </li>
                                      );
                                    })}
                                  </ul>
                                </>
                              )}
                            </div>

                            <div className="st-project-drawer__field">
                              <label
                                htmlFor={`remove-member-reason-${member.userId}`}
                                className="st-project-drawer__label"
                              >
                                Reason (Optional)
                              </label>
                              <input
                                id={`remove-member-reason-${member.userId}`}
                                type="text"
                                className={`st-project-drawer__input ${
                                  removeFieldErrors.reason
                                    ? 'st-project-drawer__input--error'
                                    : ''
                                }`}
                                value={removeReason}
                                onChange={(event) => {
                                  setRemoveReason(event.target.value);
                                  if (removeFieldErrors.reason) {
                                    setRemoveFieldErrors((prev) => ({
                                      ...prev,
                                      reason: undefined,
                                    }));
                                  }
                                }}
                                placeholder="Optional reason for audit log (max 500 characters)"
                                disabled={isRemovingMember}
                                aria-invalid={
                                  removeFieldErrors.reason ? 'true' : undefined
                                }
                                aria-describedby={
                                  removeFieldErrors.reason
                                    ? `remove-member-reason-error-${member.userId}`
                                    : `remove-member-reason-hint-${member.userId}`
                                }
                              />
                              {removeFieldErrors.reason ? (
                                <span
                                  id={`remove-member-reason-error-${member.userId}`}
                                  className="st-project-drawer__error"
                                  role="alert"
                                >
                                  {removeFieldErrors.reason}
                                </span>
                              ) : (
                                <span
                                  id={`remove-member-reason-hint-${member.userId}`}
                                  className="st-project-drawer__hint"
                                >
                                  Maximum 500 characters.
                                </span>
                              )}
                            </div>

                            <div className="st-project-drawer__confirm-actions">
                              <Button
                                ref={removeCancelButtonRef}
                                variant="secondary"
                                size="sm"
                                onClick={handleCancelRemoveConfirm}
                                disabled={isRemovingMember}
                              >
                                Cancel
                              </Button>
                              <Button
                                type="submit"
                                variant="danger"
                                size="sm"
                                disabled={
                                  isRemovingMember ||
                                  removalTasksStatus !== 'ready' ||
                                  (removalTasks.length > 0 &&
                                    remainingProjectMembersForRemoval.length ===
                                      0)
                                }
                                aria-busy={isRemovingMember}
                              >
                                {isRemovingMember
                                  ? 'Removing...'
                                  : 'Confirm Remove Member'}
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

            {selectedTeam ? (
              <ScopedTaskRequestsPanel
                key={`project:${detailProject.id}:team:${selectedTeam.id}:${selectedTeamIsLeader ? 'tl' : 'tm'}:${detailProject.status}:${selectedTeam.status}`}
                scopeType="project"
                scopeId={detailProject.id}
                teamId={selectedTeam.id}
                timezone={detailProject.timezone || selectedTeam.timezone || 'UTC'}
                members={projectMembers}
                currentUserId={user?.id}
                isTeamLeader={Boolean(selectedTeamIsLeader)}
                isProjectLeader={Boolean(
                  (detailProject.membership?.status === 'active' &&
                    detailProject.membership?.projectRole === 'project_leader') ||
                    projectMembers.some(
                      (member) =>
                        Number(member.userId) === Number(user?.id) &&
                        member.projectRole === 'project_leader',
                    ),
                )}
                isActiveProjectMember={Boolean(
                  detailProject.membership?.status === 'active' ||
                    projectMembers.some(
                      (member) => Number(member.userId) === Number(user?.id),
                    ),
                )}
                isScopeActive={Boolean(
                  selectedTeam.status !== 'archived' &&
                    detailProject.status !== 'archived',
                )}
                canAccess={Boolean(
                  selectedTeamIsLeader ||
                    detailProject.membership?.status === 'active' ||
                    projectMembers.some(
                      (member) => Number(member.userId) === Number(user?.id),
                    ),
                )}
                onSessionRequired={refreshSession}
                onRequestsChanged={() => setArchiveError(null)}
              />
            ) : null}

            {canArchiveDetailProject && isConfirmingArchive ? (
              <section
                className="st-project-drawer__confirm"
                role="region"
                aria-labelledby={archiveConfirmHeadingId}
                aria-describedby={archiveConfirmDescriptionId}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') {
                    return;
                  }
                  event.preventDefault();
                  event.stopPropagation();
                  event.nativeEvent?.stopPropagation?.();
                  if (!archiveLockRef.current) {
                    handleCancelArchiveConfirm();
                  }
                }}
              >
                <h3
                  id={archiveConfirmHeadingId}
                  className="st-project-drawer__confirm-title"
                >
                  Archive {detailProject.name}?
                </h3>
                <p
                  id={archiveConfirmDescriptionId}
                  className="st-project-drawer__confirm-text"
                >
                  Archiving makes this project permanently read-only in the
                  current implementation and removes it from the active project
                  directory. Existing project membership history is preserved.
                  Archiving is blocked while pending project task requests
                  exist—any pending requests must be resolved first.
                </p>

                {archiveError ? (
                  <AuthAlert
                    variant={archiveError.variant || 'red'}
                    role="alert"
                    title={archiveError.title}
                  >
                    <p>{archiveError.message}</p>
                    {archiveError.code ? (
                      <span className="st-projects__error-code">
                        Code: {archiveError.code}
                      </span>
                    ) : null}
                  </AuthAlert>
                ) : null}

                <div className="st-project-drawer__confirm-actions">
                  <Button
                    ref={archiveCancelButtonRef}
                    variant="secondary"
                    size="sm"
                    onClick={handleCancelArchiveConfirm}
                    disabled={isArchivingProject}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={handleConfirmArchiveProject}
                    disabled={isArchivingProject}
                    aria-busy={isArchivingProject}
                  >
                    {isArchivingProject ? 'Archiving...' : 'Confirm Archive'}
                  </Button>
                </div>
              </section>
            ) : null}
          </div>
        ) : null}
      </Drawer>

      {isCreateModalOpen && selectedTeam ? (
        <ProjectFormModal
          key={`create-${selectedTeam.id}`}
          isOpen={isCreateModalOpen}
          mode="create"
          parentTeam={selectedTeam}
          isSubmitting={isCreatingProject}
          submitError={createError}
          onClearSubmitError={() => setCreateError(null)}
          onClose={handleCloseCreateModal}
          onSubmitProject={handleCreateProjectSubmit}
        />
      ) : null}

      {editProject && selectedTeam ? (
        <ProjectFormModal
          key={`edit-${editProject.id}-${editProject.updatedAt || ''}`}
          isOpen={Boolean(editProject)}
          mode="edit"
          project={editProject}
          parentTeam={selectedTeam}
          isSubmitting={isUpdatingProject}
          submitError={updateError}
          onClearSubmitError={() => setUpdateError(null)}
          onClose={handleCloseEditModal}
          onSubmitProject={handleUpdateProjectSubmit}
        />
      ) : null}
    </div>
  );
}

export default ProjectsPage;
