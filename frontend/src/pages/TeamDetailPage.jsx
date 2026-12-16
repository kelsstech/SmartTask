import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import AuthAlert from '../components/auth/AuthAlert.jsx';
import FormField from '../components/auth/FormField.jsx';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import EmptyState from '../components/EmptyState.jsx';
import Icon from '../components/Icon.jsx';
import SectionCard from '../components/SectionCard.jsx';
import ScopedTaskRequestsPanel from '../components/requests/ScopedTaskRequestsPanel.jsx';
import CoLeaderDelegationsSection from '../components/teams/CoLeaderDelegationsSection.jsx';
import TeamActivityFeed from '../components/teams/TeamActivityFeed.jsx';
import { useAuth } from '../hooks/useAuth.js';
import {
  appointInitialTeamLeader,
  archiveTeam,
  changeTeamMemberRole,
  getTeam,
  issueTeamInvitation,
  leaveTeam,
  listTeamInvitations,
  listTeamMembers,
  removeTeamMember,
  revokeTeamInvitation,
  updateTeam,
} from '../services/teamService.js';
import {
  canChangeTeamMemberRole,
  canRemoveTeamMember,
  countActiveTeamLeaders,
  getTeamCapabilities,
  getTeamRoleSummary,
  TEAM_ROLES,
} from '../utils/teamPermissions.js';
import {
  formatTeamDetailError,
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
} from '../utils/teamDetailHelpers.js';
import {
  formatInvitationProposedRole,
  formatTeamTimestamp,
} from '../utils/teamsPageHelpers.js';
import './TeamDetailPage.css';

function getInvitationBadgeVariant(status) {
  if (status === 'pending') return 'amber';
  if (status === 'accepted') return 'green';
  if (status === 'revoked' || status === 'declined') return 'neutral';
  return 'red';
}

function TeamDetailPage() {
  const { teamId } = useParams();
  const navigate = useNavigate();
  const { user, refreshSession } = useAuth();
  const parsedTeamId = parseRouteTeamId(teamId);
  const routeTeamKey = String(teamId || '');
  const currentLoadKey = `${routeTeamKey}:${user?.id || ''}`;

  const [loadedKey, setLoadedKey] = useState(null);
  const [loadStatus, setLoadStatus] = useState('loading');
  const [loadError, setLoadError] = useState(null);
  const [team, setTeam] = useState(null);
  const [members, setMembers] = useState([]);
  const [invitations, setInvitations] = useState([]);
  const [invitationsError, setInvitationsError] = useState(null);
  const [invitationFilter, setInvitationFilter] = useState('all');
  const [isLoadingInvitations, setIsLoadingInvitations] = useState(false);

  const [tabSelection, setTabSelection] = useState(() => ({
    teamKey: routeTeamKey,
    tab: 'members',
  }));
  const [actionBanner, setActionBanner] = useState(null);

  // Appoint initial leader state
  const [initialLeaderUserId, setInitialLeaderUserId] = useState('');
  const [appointError, setAppointError] = useState('');
  const [isAppointing, setIsAppointing] = useState(false);

  // Role change & removal state
  const [busyMemberId, setBusyMemberId] = useState(null);
  const [pendingRemovalMember, setPendingRemovalMember] = useState(null);
  const [removalReason, setRemovalReason] = useState('');
  const [removalHandoverBlock, setRemovalHandoverBlock] = useState(null);

  // Leave team confirmation state
  const [isConfirmingLeave, setIsConfirmingLeave] = useState(false);
  const [leaveReason, setLeaveReason] = useState('');
  const [isLeaving, setIsLeaving] = useState(false);

  // Invitations create & revoke state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState(TEAM_ROLES.MEMBER);
  const [inviteErrors, setInviteErrors] = useState({});
  const [isInviting, setIsInviting] = useState(false);
  const [revokingInvitationId, setRevokingInvitationId] = useState(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState(null);

  // Owner settings & archive state
  const [settingsName, setSettingsName] = useState('');
  const [settingsTimezone, setSettingsTimezone] = useState('UTC');
  const [settingsErrors, setSettingsErrors] = useState({});
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isConfirmingArchive, setIsConfirmingArchive] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);

  const mutationLockRef = useRef(false);
  const isMountedRef = useRef(true);
  const activeLoadKeyRef = useRef(currentLoadKey);
  const invitationsRequestIdRef = useRef(0);
  const tabRefs = useRef({});
  const tabIdPrefix = useId();
  const actionBannerRef = useRef(null);
  const pageTitleRef = useRef(null);
  const removeTriggerRefs = useRef({});
  const removeReasonInputRef = useRef(null);
  const leaveTriggerRef = useRef(null);
  const leaveReasonInputRef = useRef(null);
  const revokeTriggerRefs = useRef({});
  const revokeCancelButtonRef = useRef(null);
  const archiveTriggerRef = useRef(null);
  const archiveCancelButtonRef = useRef(null);
  const pendingFocusTargetRef = useRef(null);

  const getTabId = (tabKey) => `${tabIdPrefix}-tab-${tabKey}`;
  const getPanelId = (tabKey) => `${tabIdPrefix}-panel-${tabKey}`;

  const applyLoadedData = useCallback(
    (result, targetKey) => {
      if (!result.ok) {
        setTeam(null);
        setMembers([]);
        setInvitations([]);
        setInvitationsError(null);
        setIsLoadingInvitations(false);
        setLoadError(result.error);
        setLoadStatus('error');
        setLoadedKey(targetKey);
        if (result.error?.requiresSessionRefresh) {
          refreshSession();
        }
        return;
      }

      setTeam(result.team);
      setMembers(result.members);
      setInvitations(result.invitations);
      setInvitationsError(result.invitationsError);
      setIsLoadingInvitations(false);
      setLoadError(null);
      setLoadStatus('ready');
      setLoadedKey(targetKey);
      setSettingsName(result.team.name || '');
      setSettingsTimezone(result.team.timezone || 'UTC');
    },
    [
      refreshSession,
      setInvitations,
      setInvitationsError,
      setIsLoadingInvitations,
      setLoadError,
      setLoadStatus,
      setLoadedKey,
      setMembers,
      setSettingsName,
      setSettingsTimezone,
      setTeam,
    ],
  );

  const reloadDetail = useCallback(
    async (filterOverride = invitationFilter) => {
      const targetKey = currentLoadKey;
      invitationsRequestIdRef.current += 1;
      const detailRequestId = invitationsRequestIdRef.current;

      setLoadStatus('loading');
      setLoadError(null);

      const res = await loadTeamDetailData({
        teamId,
        getTeamFn: getTeam,
        listTeamMembersFn: listTeamMembers,
        listTeamInvitationsFn: listTeamInvitations,
        invitationStatus: filterOverride,
        currentUserId: user?.id,
      });

      if (
        !isMountedRef.current ||
        activeLoadKeyRef.current !== targetKey ||
        invitationsRequestIdRef.current !== detailRequestId
      ) {
        return { ok: false, stale: true };
      }

      applyLoadedData(res, targetKey);
      return res;
    },
    [teamId, invitationFilter, user?.id, currentLoadKey, applyLoadedData],
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      invitationsRequestIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    let ignore = false;
    activeLoadKeyRef.current = currentLoadKey;
    invitationsRequestIdRef.current += 1;
    const detailRequestId = invitationsRequestIdRef.current;

    loadTeamDetailData({
      teamId,
      getTeamFn: getTeam,
      listTeamMembersFn: listTeamMembers,
      listTeamInvitationsFn: listTeamInvitations,
      invitationStatus: 'all',
      currentUserId: user?.id,
    }).then((res) => {
      if (
        ignore ||
        !isMountedRef.current ||
        activeLoadKeyRef.current !== currentLoadKey ||
        invitationsRequestIdRef.current !== detailRequestId
      ) {
        return;
      }
      setTabSelection({ teamKey: routeTeamKey, tab: 'members' });
      setInvitationFilter('all');
      pendingFocusTargetRef.current = null;
      setActionBanner(null);
      setPendingRemovalMember(null);
      setRemovalHandoverBlock(null);
      setIsConfirmingArchive(false);
      setIsConfirmingLeave(false);
      setConfirmRevokeId(null);
      applyLoadedData(res, currentLoadKey);
    });

    return () => {
      ignore = true;
      invitationsRequestIdRef.current += 1;
    };
  }, [teamId, routeTeamKey, user?.id, currentLoadKey, applyLoadedData]);

  const activeLeaderCount = useMemo(
    () => countActiveTeamLeaders(members),
    [members],
  );

  const capabilities = useMemo(
    () =>
      getTeamCapabilities(team, {
        members,
        activeLeaderCount,
        currentUserId: user?.id,
      }),
    [team, members, activeLeaderCount, user?.id],
  );

  const availableTabs = useMemo(
    () => [
      'members',
      ...(capabilities.canManageInvitations ? ['invitations'] : []),
      'settings',
      'activity',
    ],
    [capabilities.canManageInvitations],
  );

  const requestedTab =
    tabSelection.teamKey === routeTeamKey ? tabSelection.tab : 'members';
  const activeTab = availableTabs.includes(requestedTab)
    ? requestedTab
    : 'members';

  const setActiveTab = (nextTab) => {
    setTabSelection({ teamKey: routeTeamKey, tab: nextTab });
  };

  const handleTabKeyDown = (event) => {
    if (event.target?.getAttribute?.('role') !== 'tab') {
      return;
    }
    if (availableTabs.length === 0) {
      return;
    }

    const currentKey = event.target?.dataset?.tabKey || activeTab;
    const currentIndex = availableTabs.indexOf(currentKey);
    const safeIndex = currentIndex >= 0 ? currentIndex : 0;
    let nextTab = null;

    if (event.key === 'ArrowRight') {
      nextTab = availableTabs[(safeIndex + 1) % availableTabs.length];
    } else if (event.key === 'ArrowLeft') {
      nextTab =
        availableTabs[
          (safeIndex - 1 + availableTabs.length) % availableTabs.length
        ];
    } else if (event.key === 'Home') {
      nextTab = availableTabs[0];
    } else if (event.key === 'End') {
      nextTab = availableTabs[availableTabs.length - 1];
    }

    if (!nextTab) {
      return;
    }

    event.preventDefault();
    setActiveTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  const roleSummary = useMemo(
    () => (team ? getTeamRoleSummary(team, user?.id) : null),
    [team, user?.id],
  );

  const eligibleInitialLeaderCandidates = useMemo(() => {
    if (!team) {
      return [];
    }
    return members.filter(
      (m) =>
        m.status === 'active' &&
        m.isOwner !== true &&
        Number(m.userId) !== Number(team.ownerUserId) &&
        Number(m.userId) !== Number(user?.id),
    );
  }, [members, team, user?.id]);

  const refreshInvitationsOnly = async (nextStatus = invitationFilter) => {
    if (!parsedTeamId || !capabilities.canManageInvitations) {
      return;
    }

    const targetKey = currentLoadKey;
    const requestId = invitationsRequestIdRef.current + 1;
    invitationsRequestIdRef.current = requestId;

    setIsLoadingInvitations(true);
    setInvitationsError(null);

    const res = await listTeamInvitations(parsedTeamId, { status: nextStatus });

    if (
      !isMountedRef.current ||
      activeLoadKeyRef.current !== targetKey ||
      invitationsRequestIdRef.current !== requestId
    ) {
      return;
    }

    setIsLoadingInvitations(false);
    if (res.ok) {
      setInvitations(
        Array.isArray(res.data?.invitations) ? res.data.invitations : [],
      );
      return;
    }
    const formatted = formatTeamDetailError(
      res,
      'Unable to load team invitations.',
    );
    setInvitationsError(formatted);
    if (formatted.requiresSessionRefresh) {
      refreshSession();
    }
  };

  const handleInvitationFilterChange = async (event) => {
    const nextFilter = event.target.value;
    setInvitationFilter(nextFilter);
    setConfirmRevokeId(null);
    await refreshInvitationsOnly(nextFilter);
  };

  const handleAppointInitialLeader = async (event) => {
    event.preventDefault();
    setAppointError('');
    setActionBanner(null);

    const result = await submitAppointInitialLeader({
      teamId: parsedTeamId,
      ownerUserId: team?.ownerUserId,
      targetUserId: initialLeaderUserId,
      inFlightLock: {
        get current() {
          return mutationLockRef.current;
        },
        set current(val) {
          mutationLockRef.current = val;
          setIsAppointing(val);
        },
      },
      appointInitialTeamLeaderFn: appointInitialTeamLeader,
    });

    if (result.ignoredDuplicate) return;
    if (result.validationError) {
      setAppointError(result.validationError);
      return;
    }
    if (!result.ok) {
      setActionBanner({
        variant: result.error.variant,
        role: 'alert',
        focusOnShow: false,
        title: 'Could Not Appoint Team Leader',
        message: result.error.message,
      });
      if (result.error.requiresSessionRefresh) refreshSession();
      return;
    }

    setInitialLeaderUserId('');
    const reloadRes = await reloadDetail();
    if (!isMountedRef.current || reloadRes?.stale) return;
    if (reloadRes?.ok) {
      pendingFocusTargetRef.current = { type: 'action-banner' };
      setActionBanner({
        variant: 'green',
        role: 'status',
        focusOnShow: true,
        title: 'Initial Team Leader Appointed',
        message: 'The selected member now holds Team Leader operational permissions.',
      });
    }
  };

  const handleToggleMemberRole = async (member) => {
    setActionBanner(null);
    const nextRole =
      member.teamRole === TEAM_ROLES.LEADER
        ? TEAM_ROLES.MEMBER
        : TEAM_ROLES.LEADER;

    const result = await submitChangeMemberRole({
      teamId: parsedTeamId,
      userId: member.userId,
      teamRole: nextRole,
      inFlightLock: {
        get current() {
          return mutationLockRef.current;
        },
        set current(val) {
          mutationLockRef.current = val;
          setBusyMemberId(val ? member.userId : null);
        },
      },
      changeTeamMemberRoleFn: changeTeamMemberRole,
    });

    if (result.ignoredDuplicate) return;
    if (!result.ok) {
      setActionBanner({
        variant: result.error.variant,
        role: 'alert',
        focusOnShow: false,
        title: 'Role Change Blocked',
        message: result.error.message,
      });
      if (result.error.requiresSessionRefresh) refreshSession();
      return;
    }

    const reloadRes = await reloadDetail();
    if (!isMountedRef.current || reloadRes?.stale) return;
    if (reloadRes?.ok) {
      setActionBanner({
        variant: 'green',
        role: 'status',
        focusOnShow: false,
        title: 'Member Role Updated',
        message: `${member.displayName || member.username} is now ${
          nextRole === TEAM_ROLES.LEADER ? 'Team Leader' : 'Team Member'
        }.`,
      });
    }
  };

  const handleConfirmRemoveMember = async (event) => {
    event.preventDefault();
    if (!pendingRemovalMember) return;
    setActionBanner(null);
    setRemovalHandoverBlock(null);

    const target = pendingRemovalMember;
    const result = await submitRemoveMember({
      teamId: parsedTeamId,
      userId: target.userId,
      reason: removalReason,
      inFlightLock: {
        get current() {
          return mutationLockRef.current;
        },
        set current(val) {
          mutationLockRef.current = val;
          setBusyMemberId(val ? target.userId : null);
        },
      },
      removeTeamMemberFn: removeTeamMember,
    });

    if (result.ignoredDuplicate) return;
    if (result.validationError) {
      setActionBanner({
        variant: 'red',
        role: 'alert',
        focusOnShow: false,
        title: 'Invalid Reason',
        message: result.validationError,
      });
      return;
    }

    if (!result.ok) {
      if (result.handoverBlocked) {
        setRemovalHandoverBlock(result.handoverBlocked);
      } else {
        setActionBanner({
          variant: result.error.variant,
          role: 'alert',
          focusOnShow: false,
          title: 'Could Not Remove Member',
          message: result.error.message,
        });
      }
      if (result.error?.requiresSessionRefresh) refreshSession();
      return;
    }

    setPendingRemovalMember(null);
    setRemovalReason('');
    setRemovalHandoverBlock(null);
    const reloadRes = await reloadDetail();
    if (!isMountedRef.current || reloadRes?.stale) return;
    if (reloadRes?.ok) {
      pendingFocusTargetRef.current = { type: 'action-banner' };
      setActionBanner({
        variant: 'green',
        role: 'status',
        focusOnShow: true,
        title: 'Member Removed',
        message: `${target.displayName || target.username} was removed from the team.`,
      });
    }
  };

  const cancelRemoveMember = () => {
    if (
      pendingRemovalMember &&
      busyMemberId === pendingRemovalMember.userId
    ) {
      return;
    }
    const targetUserId = pendingRemovalMember?.userId;
    pendingFocusTargetRef.current = targetUserId
      ? { type: 'remove-trigger', userId: targetUserId }
      : { type: 'action-banner' };
    setPendingRemovalMember(null);
    setRemovalReason('');
    setRemovalHandoverBlock(null);
  };

  const handleConfirmLeaveTeam = async (event) => {
    event.preventDefault();
    setActionBanner(null);

    const result = await submitLeaveTeamAction({
      teamId: parsedTeamId,
      reason: leaveReason,
      inFlightLock: {
        get current() {
          return mutationLockRef.current;
        },
        set current(val) {
          mutationLockRef.current = val;
          setIsLeaving(val);
        },
      },
      leaveTeamFn: leaveTeam,
    });

    if (result.ignoredDuplicate) return;
    if (result.validationError) {
      setActionBanner({
        variant: 'red',
        role: 'alert',
        focusOnShow: false,
        title: 'Invalid Reason',
        message: result.validationError,
      });
      return;
    }
    if (!result.ok) {
      setActionBanner({
        variant: result.error.variant,
        role: 'alert',
        focusOnShow: false,
        title: 'Cannot Leave Team',
        message: result.error.message,
      });
      if (result.error.requiresSessionRefresh) refreshSession();
      return;
    }

    navigate('/teams', { replace: true });
  };

  const cancelLeaveTeam = () => {
    if (isLeaving) {
      return;
    }
    pendingFocusTargetRef.current = { type: 'leave-trigger' };
    setIsConfirmingLeave(false);
    setLeaveReason('');
  };

  const handleIssueInvitation = async (event) => {
    event.preventDefault();
    setActionBanner(null);

    const result = await submitIssueInvitationAction({
      teamId: parsedTeamId,
      formValues: { email: inviteEmail, proposedRole: inviteRole },
      inFlightLock: {
        get current() {
          return mutationLockRef.current;
        },
        set current(val) {
          mutationLockRef.current = val;
          setIsInviting(val);
        },
      },
      issueTeamInvitationFn: issueTeamInvitation,
    });

    if (result.ignoredDuplicate) return;
    if (result.fieldErrors && Object.keys(result.fieldErrors).length > 0) {
      setInviteErrors(result.fieldErrors);
      return;
    }
    if (!result.ok) {
      setInviteErrors({});
      setActionBanner({
        variant: result.error.variant,
        role: 'alert',
        focusOnShow: false,
        title: 'Invitation Not Sent',
        message: result.error.message,
      });
      if (result.error.requiresSessionRefresh) refreshSession();
      return;
    }

    setInviteEmail('');
    setInviteRole(TEAM_ROLES.MEMBER);
    setInviteErrors({});
    setActionBanner({
      variant: 'green',
      role: 'status',
      focusOnShow: false,
      title: 'Invitation Issued',
      message:
        'An email invitation has been queued securely for the invitee.',
    });
    await refreshInvitationsOnly(invitationFilter);
  };

  const handleConfirmRevokeInvitation = async (invitationId) => {
    setActionBanner(null);

    const result = await submitRevokeInvitationAction({
      teamId: parsedTeamId,
      invitationId,
      inFlightLock: {
        get current() {
          return mutationLockRef.current;
        },
        set current(val) {
          mutationLockRef.current = val;
          setRevokingInvitationId(val ? invitationId : null);
        },
      },
      revokeTeamInvitationFn: revokeTeamInvitation,
    });

    if (result.ignoredDuplicate) return;
    if (!result.ok) {
      setActionBanner({
        variant: result.error.variant,
        role: 'alert',
        focusOnShow: false,
        title: 'Could Not Revoke Invitation',
        message: result.error.message,
      });
      if (result.error.requiresSessionRefresh) refreshSession();
      return;
    }

    pendingFocusTargetRef.current = { type: 'action-banner' };
    setConfirmRevokeId(null);
    setActionBanner({
      variant: 'blue',
      role: 'status',
      focusOnShow: true,
      title: 'Invitation Revoked',
      message: 'The pending invitation was revoked.',
    });
    await refreshInvitationsOnly(invitationFilter);
  };

  const cancelRevokeInvitation = (invitationId) => {
    if (revokingInvitationId === invitationId) {
      return;
    }
    pendingFocusTargetRef.current = {
      type: 'revoke-trigger',
      invitationId,
    };
    setConfirmRevokeId(null);
  };

  const handleSaveSettings = async (event) => {
    event.preventDefault();
    setActionBanner(null);

    const result = await submitTeamSettingsUpdate({
      teamId: parsedTeamId,
      formValues: { name: settingsName, timezone: settingsTimezone },
      inFlightLock: {
        get current() {
          return mutationLockRef.current;
        },
        set current(val) {
          mutationLockRef.current = val;
          setIsSavingSettings(val);
        },
      },
      updateTeamFn: updateTeam,
    });

    if (result.ignoredDuplicate) return;
    if (result.fieldErrors && Object.keys(result.fieldErrors).length > 0) {
      setSettingsErrors(result.fieldErrors);
      return;
    }
    if (!result.ok) {
      setSettingsErrors({});
      setActionBanner({
        variant: result.error.variant,
        role: 'alert',
        focusOnShow: false,
        title: 'Settings Update Failed',
        message: result.error.message,
      });
      if (result.error.requiresSessionRefresh) refreshSession();
      return;
    }

    setSettingsErrors({});
    if (result.team) {
      setTeam(result.team);
      setSettingsName(result.team.name || '');
      setSettingsTimezone(result.team.timezone || 'UTC');
    }
    setActionBanner({
      variant: 'green',
      role: 'status',
      focusOnShow: false,
      title: 'Team Settings Saved',
      message: 'Team name and timezone were updated.',
    });
  };

  const handleConfirmArchive = async () => {
    setActionBanner(null);

    const result = await submitArchiveTeamAction({
      teamId: parsedTeamId,
      inFlightLock: {
        get current() {
          return mutationLockRef.current;
        },
        set current(val) {
          mutationLockRef.current = val;
          setIsArchiving(val);
        },
      },
      archiveTeamFn: archiveTeam,
    });

    if (result.ignoredDuplicate) return;
    if (!result.ok) {
      setActionBanner({
        variant: result.error.variant,
        role: 'alert',
        focusOnShow: false,
        title: 'Cannot Archive Team',
        message: result.error.message,
      });
      if (result.error.requiresSessionRefresh) refreshSession();
      return;
    }

    pendingFocusTargetRef.current = { type: 'action-banner' };
    setIsConfirmingArchive(false);
    if (result.team) {
      setTeam(result.team);
    }
    setActionBanner({
      variant: 'amber',
      role: 'status',
      focusOnShow: true,
      title: 'Team Archived',
      message:
        'This team is now archived and read-only. Pending invitations were revoked and historical records remain preserved.',
    });
  };

  const cancelArchiveTeam = () => {
    if (isArchiving) {
      return;
    }
    pendingFocusTargetRef.current = { type: 'archive-trigger' };
    setIsConfirmingArchive(false);
  };

  const effectiveLoadStatus = loadedKey !== currentLoadKey ? 'loading' : loadStatus;

  useEffect(() => {
    if (pendingRemovalMember) {
      removeReasonInputRef.current?.focus();
    }
  }, [pendingRemovalMember]);

  useEffect(() => {
    if (isConfirmingLeave) {
      leaveReasonInputRef.current?.focus();
    }
  }, [isConfirmingLeave]);

  useEffect(() => {
    if (confirmRevokeId !== null) {
      revokeCancelButtonRef.current?.focus();
    }
  }, [confirmRevokeId]);

  useEffect(() => {
    if (isConfirmingArchive) {
      archiveCancelButtonRef.current?.focus();
    }
  }, [isConfirmingArchive]);

  useEffect(() => {
    if (effectiveLoadStatus !== 'ready') {
      return;
    }
    const target = pendingFocusTargetRef.current;
    if (!target) {
      return;
    }
    pendingFocusTargetRef.current = null;

    let node = null;
    if (target.type === 'remove-trigger') {
      node = removeTriggerRefs.current[target.userId];
    } else if (target.type === 'leave-trigger') {
      node = leaveTriggerRef.current;
    } else if (target.type === 'revoke-trigger') {
      node = revokeTriggerRefs.current[target.invitationId];
    } else if (target.type === 'archive-trigger') {
      node = archiveTriggerRef.current;
    } else if (target.type === 'action-banner') {
      node = actionBannerRef.current;
    }

    if (!node) {
      node =
        actionBannerRef.current ||
        tabRefs.current[activeTab] ||
        pageTitleRef.current;
    }

    if (node instanceof HTMLElement) {
      node.scrollIntoView?.({ block: 'nearest' });
      node.focus();
    }
  }, [
    effectiveLoadStatus,
    pendingRemovalMember,
    isConfirmingLeave,
    confirmRevokeId,
    isConfirmingArchive,
    actionBanner,
    activeTab,
  ]);

  useEffect(() => {
    if (effectiveLoadStatus !== 'ready' || !actionBanner) {
      return;
    }
    if (!actionBanner.focusOnShow) {
      actionBannerRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [effectiveLoadStatus, actionBanner]);

  if (effectiveLoadStatus === 'loading') {
    return (
      <div className="st-team-detail" role="status" aria-live="polite">
        <div className="st-team-detail__nav-back">
          <Link to="/teams" className="st-team-detail__back-link">
            Back to Teams
          </Link>
        </div>
        <SectionCard title="Loading Team" subtitle="Fetching team workspace...">
          <p className="st-team-detail__muted">
            Verifying team access and loading member roster...
          </p>
        </SectionCard>
      </div>
    );
  }

  if (effectiveLoadStatus === 'error' || !team) {
    return (
      <div className="st-team-detail">
        <div className="st-team-detail__nav-back">
          <Link to="/teams" className="st-team-detail__back-link">
            Back to Teams
          </Link>
        </div>
        <SectionCard
          title="Team Unavailable"
          subtitle="Unable to display this team workspace"
          action={<Icon name="risk" size={18} />}
        >
          <div className="st-team-detail__stack">
            <AuthAlert
              variant={loadError?.variant || 'red'}
              title={
                loadError?.code === 'TEAM_ARCHIVED'
                  ? 'Team Archived'
                  : loadError?.status === 403
                    ? 'Access Denied'
                    : loadError?.status === 404
                      ? 'Team Not Found'
                      : 'Unable to Load Team'
              }
            >
              <p>
                {loadError?.message ||
                  'This team could not be loaded or you do not have access.'}
              </p>
            </AuthAlert>
            <div className="st-team-detail__actions">
              {loadError?.unavailable ? (
                <Button variant="secondary" size="sm" onClick={() => reloadDetail()}>
                  Retry
                </Button>
              ) : null}
              <Link to="/teams" className="st-team-detail__btn-link">
                Return to Teams
              </Link>
            </div>
          </div>
        </SectionCard>
      </div>
    );
  }

  return (
    <div className="st-team-detail">
      <div className="st-team-detail__nav-back">
        <Link to="/teams" className="st-team-detail__back-link">
          Back to Teams
        </Link>
      </div>

      <div className="st-team-detail__header">
        <div>
          <div className="st-team-detail__title-row">
            <h1 ref={pageTitleRef} tabIndex={-1} className="st-team-detail__title">
              {team.name}
            </h1>
            <Badge
              variant={team.status === 'archived' ? 'amber' : 'green'}
              dot
            >
              {team.status === 'archived' ? 'Archived' : 'Active'}
            </Badge>
          </div>
          <div className="st-team-detail__meta">
            {team.slug ? (
              <span className="st-team-detail__slug">{team.slug}</span>
            ) : null}
            {team.timezone ? <span>Timezone: {team.timezone}</span> : null}
            <span>
              {members.length}{' '}
              {members.length === 1 ? 'Active Member' : 'Active Members'}
            </span>
          </div>
        </div>

        <div className="st-team-detail__header-right">
          <div className="st-team-detail__role-badges">
            {roleSummary?.badges.map((badge) => (
              <Badge key={badge.key} variant={badge.variant}>
                {badge.label}
              </Badge>
            ))}
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => reloadDetail()}
          >
            Refresh
          </Button>
        </div>
      </div>

      {team.status === 'archived' ? (
        <AuthAlert variant="amber" title="Archived Team (Read-Only)">
          <p>
            This team has been archived. Settings edits, invitations, and role
            changes are disabled while historical records remain preserved.
          </p>
        </AuthAlert>
      ) : null}

      {actionBanner ? (
        <div ref={actionBannerRef} tabIndex={-1}>
          <AuthAlert
            variant={actionBanner.variant}
            title={actionBanner.title}
            role={actionBanner.focusOnShow ? 'group' : actionBanner.role}
          >
            <p>{actionBanner.message}</p>
          </AuthAlert>
        </div>
      ) : null}

      <div
        className="st-team-detail__tabs"
        role="tablist"
        aria-label="Team sections"
        onKeyDown={handleTabKeyDown}
      >
        <button
          id={getTabId('members')}
          type="button"
          role="tab"
          data-tab-key="members"
          aria-selected={activeTab === 'members'}
          aria-controls={getPanelId('members')}
          tabIndex={activeTab === 'members' ? 0 : -1}
          ref={(el) => {
            tabRefs.current.members = el;
          }}
          className={`st-team-detail__tab ${
            activeTab === 'members' ? 'st-team-detail__tab--active' : ''
          }`}
          onClick={() => setActiveTab('members')}
        >
          Members &amp; Governance
        </button>

        {capabilities.canManageInvitations ? (
          <button
            id={getTabId('invitations')}
            type="button"
            role="tab"
            data-tab-key="invitations"
            aria-selected={activeTab === 'invitations'}
            aria-controls={getPanelId('invitations')}
            tabIndex={activeTab === 'invitations' ? 0 : -1}
            ref={(el) => {
              tabRefs.current.invitations = el;
            }}
            className={`st-team-detail__tab ${
              activeTab === 'invitations' ? 'st-team-detail__tab--active' : ''
            }`}
            onClick={() => setActiveTab('invitations')}
          >
            Invitations
          </button>
        ) : null}

        <button
          id={getTabId('settings')}
          type="button"
          role="tab"
          data-tab-key="settings"
          aria-selected={activeTab === 'settings'}
          aria-controls={getPanelId('settings')}
          tabIndex={activeTab === 'settings' ? 0 : -1}
          ref={(el) => {
            tabRefs.current.settings = el;
          }}
          className={`st-team-detail__tab ${
            activeTab === 'settings' ? 'st-team-detail__tab--active' : ''
          }`}
          onClick={() => setActiveTab('settings')}
        >
          Settings &amp; Archive
        </button>

        <button
          id={getTabId('activity')}
          type="button"
          role="tab"
          data-tab-key="activity"
          aria-selected={activeTab === 'activity'}
          aria-controls={getPanelId('activity')}
          tabIndex={activeTab === 'activity' ? 0 : -1}
          ref={(el) => {
            tabRefs.current.activity = el;
          }}
          className={`st-team-detail__tab ${
            activeTab === 'activity' ? 'st-team-detail__tab--active' : ''
          }`}
          onClick={() => setActiveTab('activity')}
        >
          Activity Feed
        </button>
      </div>

      {activeTab === 'members' ? (
        <div
          id={getPanelId('members')}
          className="st-team-detail__stack"
          role="tabpanel"
          aria-labelledby={getTabId('members')}
        >
          {capabilities.isOwner && !capabilities.isTeamLeader ? (
            <AuthAlert variant="blue" title="Team Owner Governance">
              <p>
                You are the <strong>Team Owner</strong> (currently holding the{' '}
                <strong>Team Member</strong> operational role). Team Owner controls
                settings, archiving, and initial leader appointment, while{' '}
                <strong>Team Leaders</strong> manage member roles and removals.
              </p>
            </AuthAlert>
          ) : null}

          {capabilities.isOwner && activeLeaderCount === 0 && team.status === 'active' ? (
            <SectionCard
              title="Appoint Initial Team Leader"
              subtitle="Owner-only setup step while the team has zero active Team Leaders"
              action={<Icon name="users" size={18} />}
            >
              {eligibleInitialLeaderCandidates.length === 0 ? (
                <p className="st-team-detail__muted">
                  Invite at least one other member to join this team before
                  appointing an initial Team Leader. The Team Owner cannot
                  appoint themselves via this workflow.
                </p>
              ) : (
                <form
                  className="st-team-detail__inline-form"
                  onSubmit={handleAppointInitialLeader}
                  noValidate
                >
                  <FormField
                    id="appoint-initial-leader"
                    label="Select Active Member"
                    required
                    hint="Team Owner self-appointment is blocked by governance rules."
                    error={appointError}
                  >
                    <select
                      id="appoint-initial-leader"
                      className="st-team-detail__select"
                      value={initialLeaderUserId}
                      disabled={isAppointing}
                      aria-required="true"
                      aria-invalid={appointError ? 'true' : undefined}
                      aria-describedby={
                        appointError
                          ? 'appoint-initial-leader-error'
                          : 'appoint-initial-leader-hint'
                      }
                      onChange={(event) => {
                        setInitialLeaderUserId(event.target.value);
                        if (appointError) setAppointError('');
                      }}
                    >
                      <option value="">Choose a member...</option>
                      {eligibleInitialLeaderCandidates.map((m) => (
                        <option key={m.userId} value={m.userId}>
                          {m.displayName || m.username} (@{m.username})
                        </option>
                      ))}
                    </select>
                  </FormField>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={isAppointing}
                    aria-busy={isAppointing}
                  >
                    {isAppointing ? 'Appointing...' : 'Appoint Initial Leader'}
                  </Button>
                </form>
              )}
            </SectionCard>
          ) : null}

          <SectionCard
            title="Active Team Members"
            subtitle="Roles, status, and governance actions enforced by the backend"
            action={<Badge variant="blue">{members.length} Active</Badge>}
          >
            {members.length === 0 ? (
              <EmptyState
                icon="users"
                title="No active members"
                description="No active members were returned for this team."
              />
            ) : (
              <ul className="st-team-detail__member-list">
                {members.map((member) => {
                  const mSummary = getTeamRoleSummary(member, team.ownerUserId);
                  const joinedLabel = formatTeamTimestamp(member.joinedAt);
                  const allowRoleChange = canChangeTeamMemberRole(team, member, {
                    members,
                    activeLeaderCount,
                    currentUserId: user?.id,
                  });
                  const allowRemove = canRemoveTeamMember(team, member, {
                    members,
                    activeLeaderCount,
                    currentUserId: user?.id,
                  });
                  const isBusy = busyMemberId === member.userId;

                  return (
                    <li key={member.membershipId} className="st-member-row">
                      <div className="st-member-row__info">
                        <div className="st-member-row__top">
                          <span className="st-member-row__name">
                            {member.displayName || member.username}
                          </span>
                          <span className="st-member-row__username">
                            @{member.username}
                          </span>
                          {Number(member.userId) === Number(user?.id) ? (
                            <Badge variant="blue">You</Badge>
                          ) : null}
                        </div>

                        <div className="st-member-row__badges">
                          {mSummary.badges.map((b) => (
                            <Badge key={b.key} variant={b.variant}>
                              {b.label}
                            </Badge>
                          ))}
                          <Badge
                            variant={
                              member.status === 'active' ? 'green' : 'neutral'
                            }
                          >
                            {member.status}
                          </Badge>
                          {joinedLabel ? (
                            <span className="st-member-row__joined">
                              Joined {joinedLabel}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="st-member-row__actions">
                        {allowRoleChange ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => handleToggleMemberRole(member)}
                          >
                            {isBusy
                              ? 'Updating...'
                              : member.teamRole === TEAM_ROLES.LEADER
                                ? 'Demote to Member'
                                : 'Promote to Leader'}
                          </Button>
                        ) : null}

                        {allowRemove ? (
                          <Button
                            ref={(el) => {
                              if (el) {
                                removeTriggerRefs.current[member.userId] = el;
                              } else {
                                delete removeTriggerRefs.current[member.userId];
                              }
                            }}
                            variant="danger"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => {
                              setPendingRemovalMember(member);
                              setRemovalReason('');
                              setRemovalHandoverBlock(null);
                            }}
                          >
                            Remove
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {pendingRemovalMember ? (
              <form
                className="st-team-detail__confirm-box"
                role="region"
                aria-label="Confirm member removal"
                onSubmit={handleConfirmRemoveMember}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') return;
                  event.preventDefault();
                  event.stopPropagation();
                  cancelRemoveMember();
                }}
              >
                <h3 className="st-team-detail__confirm-title">
                  Remove{' '}
                  {pendingRemovalMember.displayName ||
                    pendingRemovalMember.username}
                  ?
                </h3>
                <p className="st-team-detail__muted">
                  Removed members immediately lose access to private team
                  resources. Historical membership events remain preserved.
                </p>

                {removalHandoverBlock ? (
                  <AuthAlert
                    variant="amber"
                    role="alert"
                    title={`Removal Blocked (${removalHandoverBlock.code})`}
                  >
                    <p>{removalHandoverBlock.backendMessage}</p>
                    <p className="st-team-detail__note-spaced">
                      {removalHandoverBlock.explanation}
                    </p>
                  </AuthAlert>
                ) : null}

                <FormField
                  id="remove-member-reason"
                  label="Removal Reason (Optional)"
                  hint="Maximum 500 characters."
                >
                  <input
                    ref={removeReasonInputRef}
                    id="remove-member-reason"
                    type="text"
                    maxLength={500}
                    className="st-team-detail__input"
                    value={removalReason}
                    disabled={busyMemberId === pendingRemovalMember.userId}
                    aria-describedby="remove-member-reason-hint"
                    onChange={(event) => setRemovalReason(event.target.value)}
                    placeholder="Optional reason for audit log"
                  />
                </FormField>

                <div className="st-team-detail__actions">
                  <Button
                    type="submit"
                    variant="danger"
                    size="sm"
                    disabled={busyMemberId === pendingRemovalMember.userId}
                  >
                    {busyMemberId === pendingRemovalMember.userId
                      ? 'Removing...'
                      : 'Confirm Remove Member'}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busyMemberId === pendingRemovalMember.userId}
                    onClick={cancelRemoveMember}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            ) : null}
          </SectionCard>

          <CoLeaderDelegationsSection
            key={`${team.id}:${capabilities.isTeamLeader ? 'leader' : 'member'}:${team.status}`}
            team={team}
            members={members}
            currentUserId={user?.id}
            capabilities={capabilities}
            onSessionRequired={refreshSession}
          />

          <ScopedTaskRequestsPanel
            key={`team:${team.id}:${capabilities.isTeamLeader ? 'leader' : 'member'}:${team.status}`}
            scopeType="team"
            scopeId={team.id}
            teamId={team.id}
            timezone={team.timezone || 'UTC'}
            members={members}
            currentUserId={user?.id}
            isTeamLeader={Boolean(capabilities.isTeamLeader)}
            isProjectLeader={false}
            isScopeActive={Boolean(capabilities.isActive)}
            canAccess={Boolean(capabilities.isActiveMember)}
            onSessionRequired={refreshSession}
          />

          <SectionCard
            title="Leave Team"
            subtitle="Voluntary departure rules for active members"
          >
            {capabilities.isOwner ? (
              <p className="st-team-detail__muted">
                The <strong>Team Owner</strong> cannot leave the team without
                transferring team ownership first.
              </p>
            ) : capabilities.isTeamLeader && activeLeaderCount <= 1 ? (
              <p className="st-team-detail__muted">
                You are currently the <strong>last active Team Leader</strong>{' '}
                and cannot leave until another Team Leader is active.
              </p>
            ) : capabilities.canLeave ? (
              isConfirmingLeave ? (
                <form
                  className="st-team-detail__confirm-box"
                  aria-label="Confirm leaving team"
                  onSubmit={handleConfirmLeaveTeam}
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape') return;
                    event.preventDefault();
                    event.stopPropagation();
                    cancelLeaveTeam();
                  }}
                >
                  <p className="st-team-detail__muted">
                    Confirm leaving <strong>{team.name}</strong>. Leaving is
                    blocked if you lead active projects or hold incomplete task
                    assignments requiring handover.
                  </p>
                  <FormField
                    id="leave-team-reason"
                    label="Reason (Optional)"
                    hint="Maximum 500 characters."
                  >
                    <input
                      ref={leaveReasonInputRef}
                      id="leave-team-reason"
                      type="text"
                      maxLength={500}
                      className="st-team-detail__input"
                      value={leaveReason}
                      disabled={isLeaving}
                      aria-describedby="leave-team-reason-hint"
                      onChange={(event) => setLeaveReason(event.target.value)}
                      placeholder="Optional note"
                    />
                  </FormField>
                  <div className="st-team-detail__actions">
                    <Button
                      type="submit"
                      variant="danger"
                      size="sm"
                      disabled={isLeaving}
                    >
                      {isLeaving ? 'Leaving...' : 'Confirm Leave Team'}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isLeaving}
                      onClick={cancelLeaveTeam}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : (
                <Button
                  ref={leaveTriggerRef}
                  variant="secondary"
                  size="sm"
                  onClick={() => setIsConfirmingLeave(true)}
                >
                  Leave Team
                </Button>
              )
            ) : (
              <p className="st-team-detail__muted">
                Leaving is unavailable for archived teams.
              </p>
            )}
          </SectionCard>
        </div>
      ) : null}

      {activeTab === 'invitations' && capabilities.canManageInvitations ? (
        <div
          id={getPanelId('invitations')}
          className="st-team-detail__stack"
          role="tabpanel"
          aria-labelledby={getTabId('invitations')}
        >
          <SectionCard
            title="Issue Team Invitation"
            subtitle="Team Owner or Team Leader may invite members by email"
            action={<Icon name="users" size={18} />}
          >
            <form
              className="st-team-detail__form"
              onSubmit={handleIssueInvitation}
              noValidate
            >
              <FormField
                id="invite-email"
                label="Invitee Email"
                required
                error={inviteErrors.email}
              >
                <input
                  id="invite-email"
                  type="email"
                  maxLength={255}
                  className="st-team-detail__input"
                  value={inviteEmail}
                  disabled={isInviting}
                  aria-required="true"
                  aria-invalid={inviteErrors.email ? 'true' : undefined}
                  aria-describedby={
                    inviteErrors.email ? 'invite-email-error' : undefined
                  }
                  placeholder="teammate@example.com"
                  onChange={(event) => {
                    const next = event.target.value;
                    setInviteEmail(next);
                    if (Object.keys(inviteErrors).length > 0) {
                      setInviteErrors(
                        validateIssueInvitationForm({
                          email: next,
                          proposedRole: inviteRole,
                        }),
                      );
                    }
                  }}
                />
              </FormField>

              <FormField
                id="invite-proposed-role"
                label="Proposed Team Role"
                required
                error={inviteErrors.proposedRole}
              >
                <select
                  id="invite-proposed-role"
                  className="st-team-detail__select"
                  value={inviteRole}
                  disabled={isInviting}
                  aria-required="true"
                  aria-invalid={inviteErrors.proposedRole ? 'true' : undefined}
                  aria-describedby={
                    inviteErrors.proposedRole
                      ? 'invite-proposed-role-error'
                      : undefined
                  }
                  onChange={(event) => setInviteRole(event.target.value)}
                >
                  <option value={TEAM_ROLES.MEMBER}>Team Member</option>
                  <option value={TEAM_ROLES.LEADER}>Team Leader</option>
                </select>
              </FormField>

              <div>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={isInviting}
                  aria-busy={isInviting}
                >
                  {isInviting ? 'Sending Invitation...' : 'Send Invitation'}
                </Button>
              </div>
            </form>
          </SectionCard>

          <SectionCard
            title="Team Invitations"
            subtitle="Invitation history and pending revocations (raw tokens are never exposed)"
            action={
              <div className="st-team-detail__filter-wrap">
                <label
                  htmlFor="invitation-status-filter"
                  className="st-team-detail__filter-label"
                >
                  Status
                </label>
                <select
                  id="invitation-status-filter"
                  className="st-team-detail__select st-team-detail__select--compact"
                  value={invitationFilter}
                  aria-busy={isLoadingInvitations}
                  onChange={handleInvitationFilterChange}
                >
                  {INVITATION_FILTER_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            }
          >
            {isLoadingInvitations ? (
              <p className="st-team-detail__muted" role="status">
                Loading invitations...
              </p>
            ) : invitationsError ? (
              <AuthAlert
                variant={invitationsError.variant || 'amber'}
                title="Unable to Load Invitations"
              >
                <p>{invitationsError.message}</p>
              </AuthAlert>
            ) : invitations.length === 0 ? (
              <EmptyState
                icon="info"
                title="No invitations found"
                description="No invitations match the selected status filter."
              />
            ) : (
              <ul className="st-team-detail__member-list">
                {invitations.map((inv) => {
                  const expiresLabel = formatTeamTimestamp(inv.expiresAt);
                  const createdLabel = formatTeamTimestamp(inv.createdAt);
                  const isPending = inv.status === 'pending';

                  return (
                    <li key={inv.id} className="st-member-row">
                      <div className="st-member-row__info">
                        <div className="st-member-row__top">
                          <span className="st-member-row__name">
                            {inv.inviteeEmail}
                          </span>
                          <Badge variant={getInvitationBadgeVariant(inv.status)}>
                            {inv.status}
                          </Badge>
                          <Badge variant="neutral">
                            {formatInvitationProposedRole(inv.proposedRole)}
                          </Badge>
                        </div>
                        <div className="st-member-row__badges">
                          {createdLabel ? (
                            <span className="st-member-row__joined">
                              Sent {createdLabel}
                            </span>
                          ) : null}
                          {expiresLabel ? (
                            <span className="st-member-row__joined">
                              Expires {expiresLabel}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="st-member-row__actions">
                        {isPending ? (
                          confirmRevokeId === inv.id ? (
                            <div
                              className="st-team-detail__actions"
                              role="group"
                              aria-label="Confirm invitation revocation"
                              onKeyDown={(event) => {
                                if (event.key !== 'Escape') return;
                                event.preventDefault();
                                event.stopPropagation();
                                cancelRevokeInvitation(inv.id);
                              }}
                            >
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={revokingInvitationId === inv.id}
                                onClick={() =>
                                  handleConfirmRevokeInvitation(inv.id)
                                }
                              >
                                {revokingInvitationId === inv.id
                                  ? 'Revoking...'
                                  : 'Confirm Revoke'}
                              </Button>
                              <Button
                                ref={revokeCancelButtonRef}
                                variant="secondary"
                                size="sm"
                                disabled={revokingInvitationId === inv.id}
                                onClick={() => cancelRevokeInvitation(inv.id)}
                              >
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <Button
                              ref={(el) => {
                                if (el) {
                                  revokeTriggerRefs.current[inv.id] = el;
                                } else {
                                  delete revokeTriggerRefs.current[inv.id];
                                }
                              }}
                              variant="secondary"
                              size="sm"
                              onClick={() => setConfirmRevokeId(inv.id)}
                            >
                              Revoke
                            </Button>
                          )
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </SectionCard>
        </div>
      ) : null}

      {activeTab === 'settings' ? (
        <div
          id={getPanelId('settings')}
          className="st-team-detail__stack"
          role="tabpanel"
          aria-labelledby={getTabId('settings')}
        >
          <SectionCard
            title="Team Settings"
            subtitle="Only the Team Owner can update team name and timezone"
            action={<Icon name="settings" size={18} />}
          >
            {!capabilities.canUpdateSettings ? (
              <div className="st-team-detail__stack">
                <p className="st-team-detail__muted">
                  Only the <strong>Team Owner</strong> may modify settings on an
                  active team.
                </p>
                <dl className="st-team-detail__dl">
                  <div>
                    <dt>Team Name</dt>
                    <dd>{team.name}</dd>
                  </div>
                  <div>
                    <dt>Immutable Slug</dt>
                    <dd className="st-team-detail__mono">{team.slug}</dd>
                  </div>
                  <div>
                    <dt>Timezone</dt>
                    <dd className="st-team-detail__mono">{team.timezone}</dd>
                  </div>
                </dl>
              </div>
            ) : (
              <form
                className="st-team-detail__form"
                onSubmit={handleSaveSettings}
                noValidate
              >
                <FormField
                  id="team-settings-name"
                  label="Team Name"
                  required
                  hint="2–150 characters."
                  error={settingsErrors.name}
                >
                  <input
                    id="team-settings-name"
                    type="text"
                    maxLength={150}
                    className="st-team-detail__input"
                    value={settingsName}
                    disabled={isSavingSettings}
                    aria-required="true"
                    aria-invalid={settingsErrors.name ? 'true' : undefined}
                    aria-describedby={
                      settingsErrors.name
                        ? 'team-settings-name-error'
                        : 'team-settings-name-hint'
                    }
                    onChange={(event) => {
                      const next = event.target.value;
                      setSettingsName(next);
                      if (Object.keys(settingsErrors).length > 0) {
                        setSettingsErrors(
                          validateTeamSettingsForm({
                            name: next,
                            timezone: settingsTimezone,
                          }),
                        );
                      }
                    }}
                  />
                </FormField>

                <FormField
                  id="team-settings-slug"
                  label="Team Slug (Immutable)"
                  hint="Slugs cannot be changed after team creation."
                >
                  <input
                    id="team-settings-slug"
                    type="text"
                    className="st-team-detail__input st-team-detail__mono"
                    value={team.slug || ''}
                    readOnly
                    disabled
                    aria-describedby="team-settings-slug-hint"
                  />
                </FormField>

                <FormField
                  id="team-settings-timezone"
                  label="Team Timezone"
                  required
                  hint="Valid IANA timezone identifier (e.g., UTC or Asia/Manila)."
                  error={settingsErrors.timezone}
                >
                  <input
                    id="team-settings-timezone"
                    type="text"
                    maxLength={64}
                    className="st-team-detail__input st-team-detail__mono"
                    value={settingsTimezone}
                    disabled={isSavingSettings}
                    aria-required="true"
                    aria-invalid={settingsErrors.timezone ? 'true' : undefined}
                    aria-describedby={
                      settingsErrors.timezone
                        ? 'team-settings-timezone-error'
                        : 'team-settings-timezone-hint'
                    }
                    onChange={(event) => {
                      const next = event.target.value;
                      setSettingsTimezone(next);
                      if (Object.keys(settingsErrors).length > 0) {
                        setSettingsErrors(
                          validateTeamSettingsForm({
                            name: settingsName,
                            timezone: next,
                          }),
                        );
                      }
                    }}
                  />
                </FormField>

                <div>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={isSavingSettings}
                    aria-busy={isSavingSettings}
                  >
                    {isSavingSettings ? 'Saving...' : 'Save Settings'}
                  </Button>
                </div>
              </form>
            )}
          </SectionCard>

          <SectionCard
            title="Archive Team"
            subtitle="Owner-only permanent read-only archival preserving historical records"
          >
            {team.status === 'archived' ? (
              <p className="st-team-detail__muted">
                This team was archived
                {team.archivedAt
                  ? ` on ${formatTeamTimestamp(team.archivedAt)}`
                  : ''}
                . Team restoration is not supported.
              </p>
            ) : !capabilities.canArchive ? (
              <p className="st-team-detail__muted">
                Only the <strong>Team Owner</strong> may archive this team.
              </p>
            ) : isConfirmingArchive ? (
              <div
                className="st-team-detail__confirm-box"
                role="region"
                aria-label="Confirm team archival"
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') return;
                  event.preventDefault();
                  event.stopPropagation();
                  cancelArchiveTeam();
                }}
              >
                <h3 className="st-team-detail__confirm-title">
                  Archive {team.name}?
                </h3>
                <p className="st-team-detail__muted">
                  Archiving makes the team read-only, revokes all pending
                  invitations, notifies active members, and preserves existing
                  history. Pending task requests or pending ownership transfers
                  will block archival.
                </p>
                <div className="st-team-detail__actions">
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={isArchiving}
                    onClick={handleConfirmArchive}
                  >
                    {isArchiving ? 'Archiving...' : 'Confirm Archive Team'}
                  </Button>
                  <Button
                    ref={archiveCancelButtonRef}
                    variant="secondary"
                    size="sm"
                    disabled={isArchiving}
                    onClick={cancelArchiveTeam}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div className="st-team-detail__stack">
                <p className="st-team-detail__muted">
                  Archiving revokes pending invitations and freezes team updates
                  while preserving historical memberships, projects, and task
                  records.
                </p>
                <div>
                  <Button
                    ref={archiveTriggerRef}
                    variant="danger"
                    size="sm"
                    onClick={() => setIsConfirmingArchive(true)}
                  >
                    Archive Team
                  </Button>
                </div>
              </div>
            )}
          </SectionCard>
        </div>
      ) : null}

      {activeTab === 'activity' ? (
        <div
          id={getPanelId('activity')}
          className="st-team-detail__stack"
          role="tabpanel"
          aria-labelledby={getTabId('activity')}
        >
          <TeamActivityFeed
            key={team.id}
            team={team}
            members={members}
            capabilities={capabilities}
            onSessionRequired={refreshSession}
          />
        </div>
      ) : null}
    </div>
  );
}

export default TeamDetailPage;
